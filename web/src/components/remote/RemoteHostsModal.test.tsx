import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Workspace } from '../../api/types';
import { RemoteHostsModal } from './RemoteHostsModal';

const apiMocks = vi.hoisted(() => ({
  getHosts: vi.fn(),
  getRemoteConfig: vi.fn(),
  saveRemoteConfig: vi.fn(),
  createPairingCode: vi.fn(),
  getRemoteDevices: vi.fn(),
  deviceAction: vi.fn(),
  listProjectSetups: vi.fn(),
  listRemoteHosts: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

const workspaces: Workspace[] = [
  { id: 'ws-1', name: 'Alpha', path: '/tmp/alpha' },
  { id: 'ws-2', name: 'Beta', path: '/tmp/beta' }
];

const serverConfig = {
  enabled: true,
  hostId: 'host-local',
  name: 'Build Mac',
  environment: 'build',
  transports: [
    {
      kind: 'lan',
      endpoint: 'http://127.0.0.1:8787',
      enabled: true,
      configured: true
    }
  ],
  pairingEnabled: true,
  createdAt: '2026-12-16T08:00:00Z',
  updatedAt: '2026-12-16T08:01:00Z'
};

const localHost = {
  id: 'local',
  name: 'This machine',
  environment: 'local',
  kind: 'local',
  transport: 'local',
  endpoint: 'local://bridge',
  status: 'online',
  scope: 'full',
  scopes: ['read', 'supervised', 'full'],
  authorized: true,
  isLocal: true,
  enabled: true,
  lastSeenAt: '',
  lastCheckedAt: '',
  lastError: '',
  createdAt: '',
  updatedAt: ''
};

const remoteHost = {
  id: 'host-office',
  name: 'Office Mac',
  environment: 'office',
  kind: 'paired',
  transport: 'lan',
  endpoint: 'https://office.example.ts.net',
  status: 'online',
  scope: 'supervised',
  scopes: ['read', 'supervised', 'full'],
  authorized: true,
  isLocal: false,
  enabled: true,
  lastSeenAt: '2026-12-16T08:02:00Z',
  lastCheckedAt: '2026-12-16T08:03:00Z',
  lastError: '',
  createdAt: '2026-12-16T07:00:00Z',
  updatedAt: '2026-12-16T08:01:00Z'
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderModal(overrides: Partial<{ workspaces: Workspace[] }> = {}) {
  const onClose = vi.fn();
  const view = render(
    <RemoteHostsModal open workspaces={overrides.workspaces ?? workspaces} onClose={onClose} />
  );
  return { ...view, onClose };
}

function installClipboard(writeText: (value: string) => Promise<void>) {
  Object.defineProperty(window.navigator, 'clipboard', {
    value: { writeText },
    configurable: true
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  apiMocks.getHosts.mockResolvedValue({
    ok: true,
    hosts: [localHost, remoteHost],
    remoteServer: serverConfig,
    pendingPairings: []
  });
  apiMocks.getRemoteConfig.mockResolvedValue({
    ok: true,
    server: serverConfig,
    pendingPairings: []
  });
  apiMocks.saveRemoteConfig.mockResolvedValue({
    ok: true,
    server: serverConfig
  });
  apiMocks.createPairingCode.mockResolvedValue({
    ok: true,
    code: 'ao_pair_TEST_ONLY_FAKE_123456',
    qrPayload: 'agent-office://pair?code=ao_pair_TEST_ONLY_FAKE_123456',
    pairingUri: 'agent-office://pair?code=ao_pair_TEST_ONLY_FAKE_123456',
    scopes: ['read', 'supervised'],
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
    host: {
      id: 'host-local',
      name: 'Build Mac',
      environment: 'build',
      transport: 'lan'
    }
  });
  apiMocks.getRemoteDevices.mockResolvedValue({ ok: true, devices: [] });
  apiMocks.deviceAction.mockResolvedValue({ ok: true });
  apiMocks.listProjectSetups.mockResolvedValue({ ok: true, setups: [] });
  apiMocks.listRemoteHosts.mockResolvedValue({ hosts: [remoteHost] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('RemoteHostsModal', () => {
  it('open=false 时返回 null', () => {
    render(<RemoteHostsModal open={false} workspaces={workspaces} onClose={vi.fn()} />);
    expect(screen.queryByTestId('remote-hosts-modal')).not.toBeInTheDocument();
  });

  it('打开后具备可访问对话框、加载主机，并支持遮罩/关闭按钮/Escape 与焦点归还', async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            打开远程面板
          </button>
          <RemoteHostsModal open={open} workspaces={workspaces} onClose={() => setOpen(false)} />
        </>
      );
    }

    render(<Harness />);
    const trigger = screen.getByRole('button', { name: '打开远程面板' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: '主机、配对与放置' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('remote-hosts-close')).toHaveAttribute(
      'aria-label',
      '关闭主机与配对面板'
    );
    expect(screen.getByTestId('remote-hosts-close')).toHaveAttribute('title', '关闭主机与配对面板');
    expect(screen.getByTestId('remote-hosts-close')).toHaveFocus();

    await waitFor(() => expect(apiMocks.getHosts).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Office Mac')).toBeInTheDocument();
    expect(screen.getByText('This machine')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '本机与已配对主机' })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('remote-hosts-overlay'));
    expect(screen.queryByTestId('remote-hosts-modal')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    expect(screen.getByTestId('remote-hosts-close')).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('remote-hosts-modal')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('关闭按钮可关闭弹窗，重新打开后不保留一次性配对码', async () => {
    const onClose = vi.fn();
    const view = render(<RemoteHostsModal open workspaces={workspaces} onClose={onClose} />);
    fireEvent.click(screen.getByRole('tab', { name: '配对与设备' }));
    expect(await screen.findByText('还没有设备配对记录。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '生成配对码' }));
    expect(await screen.findByTestId('pairing-code')).toHaveTextContent(
      'ao_pair_TEST_ONLY_FAKE_123456'
    );

    fireEvent.click(screen.getByTestId('remote-hosts-close'));
    expect(onClose).toHaveBeenCalledTimes(1);

    view.rerender(<RemoteHostsModal open={false} workspaces={workspaces} onClose={onClose} />);
    expect(screen.queryByTestId('remote-hosts-modal')).not.toBeInTheDocument();

    view.rerender(<RemoteHostsModal open workspaces={workspaces} onClose={onClose} />);
    expect(screen.queryByTestId('pairing-code')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('ao_pair_TEST_ONLY_FAKE_123456');
    expect(await screen.findByText('还没有设备配对记录。')).toBeInTheDocument();
  });

  it('提供四个可访问 Tab，并支持点击与方向键切换', async () => {
    renderModal();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      '主机',
      '配对与设备',
      '项目 Setup',
      'Worker 放置'
    ]);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[0]).toHaveAttribute('tabindex', '0');
    expect(tabs[1]).toHaveAttribute('tabindex', '-1');
    expect(tabs[0]).toHaveAttribute('aria-controls');
    expect(screen.getByRole('tabpanel', { name: '主机' })).toBeVisible();

    fireEvent.click(tabs[1]);
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: '配对与设备' })).toBeVisible();
    await waitFor(() => expect(apiMocks.getRemoteDevices).toHaveBeenCalledTimes(1));

    tabs[1].focus();
    fireEvent.keyDown(tabs[1], { key: 'ArrowRight' });
    expect(tabs[2]).toHaveFocus();
    expect(tabs[2]).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(apiMocks.listProjectSetups).toHaveBeenCalledWith('ws-1'));

    fireEvent.keyDown(tabs[2], { key: 'End' });
    expect(tabs[3]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Worker 放置' })).toBeVisible();
    await screen.findByLabelText('查看 Worker 目标');

    fireEvent.keyDown(tabs[3], { key: 'Home' });
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[0]).toHaveFocus();
  });

  it('/hosts 失败时回退显示配对服务信息，并可重试恢复主机列表', async () => {
    apiMocks.getHosts.mockRejectedValueOnce(new Error('HTTP 503'));
    renderModal();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/已回退显示配对服务信息/);
    expect(apiMocks.getRemoteConfig).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Build Mac')).toBeInTheDocument();

    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(apiMocks.getHosts).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('article', { name: 'Office Mac 主机' })).toBeInTheDocument();
  });

  it('展示主机前递归脱敏 token 与凭据字段', async () => {
    apiMocks.getHosts.mockResolvedValueOnce({
      ok: true,
      hosts: [
        localHost,
        {
          ...remoteHost,
          name: 'Office ao_pair_TEST_ONLY_FAKE_123456',
          endpoint: 'https://office.example.ts.net/?token=ao_sess_TEST_ONLY_FAKE_654321',
          sessionToken: 'ao_sess_TEST_ONLY_FAKE_654321',
          tokenHash: 'stored-hash-must-not-render',
          lastError: 'Bearer TEST_ONLY_FAKE_BEARER_123456789'
        }
      ],
      remoteServer: serverConfig
    });
    renderModal();

    await waitFor(() => expect(apiMocks.getHosts).toHaveBeenCalledTimes(1));
    const bodyText = document.body.textContent || '';
    expect(bodyText).toContain('[已脱敏]');
    expect(bodyText).not.toContain('ao_pair_TEST_ONLY_FAKE_123456');
    expect(bodyText).not.toContain('ao_sess_TEST_ONLY_FAKE_654321');
    expect(bodyText).not.toContain('TEST_ONLY_FAKE_BEARER_123456789');
    expect(bodyText).not.toContain('stored-hash-must-not-render');
  });

  it('生成配对码时展示 busy、防重复提交、支持复制与清除脱敏', async () => {
    const writeText = vi.fn(async (_value: string) => undefined);
    installClipboard(writeText);
    const pending = deferred<Record<string, unknown>>();
    apiMocks.createPairingCode.mockReturnValueOnce(pending.promise);
    renderModal();

    fireEvent.click(screen.getByRole('tab', { name: '配对与设备' }));
    const generate = screen.getByRole('button', { name: '生成配对码' });
    fireEvent.click(generate);
    fireEvent.click(generate);

    expect(apiMocks.createPairingCode).toHaveBeenCalledTimes(1);
    expect(generate).toBeDisabled();
    expect(generate).toHaveTextContent('生成中…');
    expect(generate).toHaveAttribute('aria-busy', 'true');
    expect(apiMocks.createPairingCode).toHaveBeenCalledWith({
      scopes: ['read', 'supervised'],
      ttl: 300,
      ttlSeconds: 300
    });

    const expiresAt = new Date(Date.now() + 300_000).toISOString();
    await act(async () => {
      pending.resolve({
        ok: true,
        code: 'ao_pair_TEST_ONLY_PAIR_CODE_123456',
        qrPayload: 'agent-office://pair?code=ao_pair_TEST_ONLY_PAIR_CODE_123456',
        scopes: ['read', 'supervised'],
        expiresAt,
        host: {
          name: 'Build Mac',
          environment: 'build',
          transport: 'lan'
        }
      });
      await Promise.resolve();
    });

    expect(await screen.findByTestId('pairing-code')).toHaveTextContent(
      'ao_pair_TEST_ONLY_PAIR_CODE_123456'
    );
    expect(screen.getByTestId('pairing-payload')).toHaveTextContent(
      'agent-office://pair?code=ao_pair_TEST_ONLY_PAIR_CODE_123456'
    );
    expect(screen.getByText(/剩余 \d{2}:\d{2}/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新生成' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '复制配对码' }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('ao_pair_TEST_ONLY_PAIR_CODE_123456')
    );
    expect(await screen.findByText(/配对码已复制到剪贴板/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '清除并脱敏' }));
    expect(screen.queryByTestId('pairing-code')).not.toBeInTheDocument();
    expect(screen.queryByTestId('pairing-payload')).not.toBeInTheDocument();
    expect(
      screen.getByText('配对码与 QR 载荷已从界面清除并脱敏；需要时请重新生成。')
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('ao_pair_TEST_ONLY_PAIR_CODE_123456');
  });

  it('配对码到期后自动从 state 与 DOM 清除，并展示过期提示', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'));
    apiMocks.createPairingCode.mockResolvedValueOnce({
      ok: true,
      code: 'ao_pair_TEST_ONLY_EXPIRING_123456',
      qrPayload: 'agent-office://pair?code=ao_pair_TEST_ONLY_EXPIRING_123456',
      expiresAt: '2026-12-16T12:00:05Z',
      scopes: ['read', 'supervised'],
      host: { name: 'Build Mac', environment: 'build', transport: 'lan' }
    });
    renderModal();

    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: '配对与设备' }));
      await Promise.resolve();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '生成配对码' }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByTestId('pairing-code')).toHaveTextContent(
      'ao_pair_TEST_ONLY_EXPIRING_123456'
    );

    await act(async () => {
      vi.advanceTimersByTime(6000);
    });

    expect(screen.queryByTestId('pairing-code')).not.toBeInTheDocument();
    expect(screen.queryByTestId('pairing-payload')).not.toBeInTheDocument();
    expect(screen.getByText('配对码已过期并已清除。')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('ao_pair_TEST_ONLY_EXPIRING_123456');
  });

  it('配对码错误按 code 映射中文，并可点击重试成功', async () => {
    apiMocks.createPairingCode
      .mockRejectedValueOnce({
        name: 'ApiError',
        message: 'pairing_code_used (410)：pairing code has already been used',
        code: 'pairing_code_used',
        status: 410,
        payload: {
          code: 'pairing_code_used',
          error: 'pairing code has already been used'
        }
      })
      .mockResolvedValueOnce({
        ok: true,
        code: 'ao_pair_TEST_ONLY_RETRY_OK_123456',
        qrPayload: 'agent-office://pair?code=ao_pair_TEST_ONLY_RETRY_OK_123456',
        scopes: ['read', 'supervised'],
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        host: { name: 'Build Mac', environment: 'build', transport: 'lan' }
      });
    renderModal();

    fireEvent.click(screen.getByRole('tab', { name: '配对与设备' }));
    fireEvent.click(screen.getByRole('button', { name: '生成配对码' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/配对码已使用；一次性配对码不能复用/);
    expect(alert).toHaveTextContent(/pairing_code_used · HTTP 410/);
    expect(alert).toHaveTextContent(/pairing code has already been used/);
    expect(apiMocks.createPairingCode).toHaveBeenCalledTimes(1);

    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    expect(await screen.findByTestId('pairing-code')).toHaveTextContent(
      'ao_pair_TEST_ONLY_RETRY_OK_123456'
    );
    expect(apiMocks.createPairingCode).toHaveBeenCalledTimes(2);
  });

  it('设备批准/拒绝/撤销时禁用当前行、成功后刷新并展示 notice', async () => {
    let currentDevices: Array<Record<string, unknown>> = [
      {
        id: 'device-pixel',
        name: 'Pixel 9',
        status: 'pending',
        requestedScope: 'supervised',
        allowedScopes: ['read', 'supervised'],
        createdAt: '2026-12-16T09:00:00Z',
        claimExpiresAt: '2026-12-16T09:15:00Z'
      },
      {
        id: 'device-tablet',
        name: 'Tablet',
        status: 'pending',
        requestedScope: 'read',
        allowedScopes: ['read'],
        createdAt: '2026-12-16T09:01:00Z'
      },
      {
        id: 'device-old',
        name: 'Old Phone',
        status: 'revoked',
        requestedScope: 'read',
        allowedScopes: ['read'],
        createdAt: '2026-12-15T09:00:00Z',
        revokedAt: '2026-12-15T10:00:00Z'
      }
    ];
    apiMocks.getRemoteDevices.mockImplementation(async () => ({
      ok: true,
      devices: currentDevices.map((device) => ({ ...device }))
    }));
    apiMocks.deviceAction.mockImplementation(
      async (
        deviceId: string,
        action: 'approve' | 'reject' | 'revoke',
        body: Record<string, unknown>
      ) => {
        const target = currentDevices.find((device) => device.id === deviceId);
        if (!target) throw new Error('device not found');
        const next: Record<string, unknown> = { ...target };
        if (action === 'approve') {
          next.status = 'approved';
          next.grantedScope = body.scope;
          next.approvedAt = '2026-12-16T09:05:00Z';
        } else {
          next.status = 'revoked';
          next.revokedAt = '2026-12-16T09:06:00Z';
        }
        currentDevices = currentDevices.map((device) => (device.id === deviceId ? next : device));
        return { ok: true, device: next };
      }
    );
    const approveDeferred = deferred<{ ok: boolean; device: Record<string, unknown> }>();
    apiMocks.deviceAction.mockImplementationOnce(() => approveDeferred.promise);
    renderModal();

    fireEvent.click(screen.getByRole('tab', { name: '配对与设备' }));
    const pixelRow = await screen.findByRole('article', { name: 'Pixel 9 设备' });
    const approveButton = within(pixelRow).getByRole('button', { name: '批准设备' });
    const rejectButton = within(pixelRow).getByRole('button', { name: '拒绝' });
    const scopeSelect = within(pixelRow).getByLabelText('批准 Pixel 9 的 scope');
    expect(scopeSelect).toHaveValue('supervised');

    fireEvent.click(approveButton);
    fireEvent.click(approveButton);
    expect(apiMocks.deviceAction).toHaveBeenCalledTimes(1);
    expect(apiMocks.deviceAction).toHaveBeenCalledWith('device-pixel', 'approve', {
      scope: 'supervised'
    });
    expect(approveButton).toBeDisabled();
    expect(approveButton).toHaveTextContent('批准中…');
    expect(rejectButton).toBeDisabled();
    expect(scopeSelect).toBeDisabled();
    expect(pixelRow).toHaveAttribute('aria-busy', 'true');

    currentDevices = currentDevices.map((device) =>
      device.id === 'device-pixel'
        ? { ...device, status: 'approved', grantedScope: 'supervised' }
        : device
    );
    await act(async () => {
      approveDeferred.resolve({
        ok: true,
        device: currentDevices[0]
      });
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.getByText(/已批准设备 Pixel 9 · scope supervised/)).toBeInTheDocument()
    );
    await waitFor(() => expect(apiMocks.getRemoteDevices).toHaveBeenCalledTimes(2));
    expect(within(pixelRow).getByText('已批准')).toBeInTheDocument();
    const revokeButton = within(pixelRow).getByRole('button', { name: '撤销设备' });

    const revokeDeferred = deferred<{ ok: boolean; device: Record<string, unknown> }>();
    apiMocks.deviceAction.mockImplementationOnce(() => revokeDeferred.promise);
    fireEvent.click(revokeButton);
    expect(revokeButton).toBeDisabled();
    expect(revokeButton).toHaveTextContent('撤销中…');
    currentDevices = currentDevices.map((device) =>
      device.id === 'device-pixel'
        ? { ...device, status: 'revoked', revokedAt: '2026-12-16T09:06:00Z' }
        : device
    );
    await act(async () => {
      revokeDeferred.resolve({ ok: true, device: currentDevices[0] });
      await Promise.resolve();
    });

    await waitFor(() => expect(screen.getByText(/已撤销设备 Pixel 9 的访问/)).toBeInTheDocument());
    await waitFor(() => expect(apiMocks.getRemoteDevices).toHaveBeenCalledTimes(3));
    expect(within(pixelRow).getByText('已撤销')).toBeInTheDocument();
    expect(within(pixelRow).queryByRole('button', { name: '撤销设备' })).not.toBeInTheDocument();

    const tabletRow = screen.getByRole('article', { name: 'Tablet 设备' });
    fireEvent.click(within(tabletRow).getByRole('button', { name: '拒绝' }));
    await waitFor(() => expect(screen.getByText(/已拒绝设备 Tablet/)).toBeInTheDocument());
    expect(apiMocks.deviceAction).toHaveBeenCalledWith('device-tablet', 'reject', {
      reason: expect.stringContaining('拒绝')
    });
    await waitFor(() => expect(apiMocks.getRemoteDevices).toHaveBeenCalledTimes(4));
  });

  it('设备操作失败时显示映射后的 ApiError、恢复按钮并保留列表', async () => {
    apiMocks.getRemoteDevices.mockResolvedValue({
      ok: true,
      devices: [
        {
          id: 'device-1',
          name: 'Phone',
          status: 'pending',
          requestedScope: 'read',
          allowedScopes: ['read'],
          createdAt: '2026-12-16T09:00:00Z'
        }
      ]
    });
    apiMocks.deviceAction.mockRejectedValueOnce({
      name: 'ApiError',
      message: 'device_revoked (409)：revoked device cannot be approved',
      code: 'device_revoked',
      status: 409,
      payload: {
        code: 'device_revoked',
        error: 'revoked device cannot be approved'
      }
    });
    renderModal();

    fireEvent.click(screen.getByRole('tab', { name: '配对与设备' }));
    const row = await screen.findByRole('article', { name: 'Phone 设备' });
    const approve = within(row).getByRole('button', { name: '批准设备' });
    fireEvent.click(approve);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/设备已撤销，不能继续使用/);
    expect(alert).toHaveTextContent(/device_revoked · HTTP 409/);
    expect(approve).toBeEnabled();
    expect(approve).toHaveTextContent('批准设备');
    expect(row).not.toHaveAttribute('aria-busy');
    expect(apiMocks.getRemoteDevices).toHaveBeenCalledTimes(1);
  });

  it('项目 Setup 列表展示真实字段并脱敏命令，切换项目后显示空态', async () => {
    apiMocks.listProjectSetups.mockImplementation(async (projectId: string) =>
      projectId === 'ws-1'
        ? {
            ok: true,
            projectId,
            setups: [
              {
                projectId: 'ws-1',
                hostId: 'host-office',
                hostName: 'Office Mac',
                environment: 'office',
                transport: 'lan',
                command: 'pnpm install --token=ao_pair_TEST_ONLY_SETUP_123456',
                mode: 'run',
                path: '/srv/alpha',
                enabled: true,
                updatedAt: '2026-12-16T09:30:00Z',
                lastRun: {
                  status: 'succeeded',
                  exitCode: 0,
                  executed: true,
                  dispatchId: 'dispatch-1',
                  endedAt: '2026-12-16T09:31:00Z',
                  output: 'installed',
                  error: ''
                }
              }
            ]
          }
        : { ok: true, projectId, setups: [] }
    );
    renderModal();

    fireEvent.click(screen.getByRole('tab', { name: '项目 Setup' }));
    await waitFor(() => expect(apiMocks.listProjectSetups).toHaveBeenCalledWith('ws-1'));
    const panel = screen.getByTestId('remote-panel-setups');
    expect(await within(panel).findByText('Office Mac')).toBeInTheDocument();
    expect(within(panel).getByText('mode run')).toBeInTheDocument();
    expect(within(panel).getByText('/srv/alpha')).toBeInTheDocument();
    const lastRun = within(panel).getByText('成功');
    expect(lastRun).toHaveAttribute('data-status', 'succeeded');
    expect(lastRun).toHaveAttribute('title', 'succeeded');
    expect(panel.textContent).not.toContain('succeeded');
    expect(within(panel).getByLabelText('Setup 命令')).toHaveTextContent('[已脱敏]');
    expect(panel.textContent).not.toContain('ao_pair_TEST_ONLY_SETUP_123456');

    fireEvent.change(within(panel).getByLabelText('Setup 项目'), {
      target: { value: 'ws-2' }
    });
    await waitFor(() => expect(apiMocks.listProjectSetups).toHaveBeenCalledWith('ws-2'));
    expect(await within(panel).findByText('这个项目还没有配置 Setup。')).toBeInTheDocument();
  });

  it('workspaces 为空时允许手输 projectId，错误后重试并加载 Setup', async () => {
    apiMocks.listProjectSetups
      .mockRejectedValueOnce({
        name: 'ApiError',
        message: 'bad_project_path (400)：project setup path must be absolute',
        code: 'bad_project_path',
        status: 400,
        payload: {
          code: 'bad_project_path',
          error: 'project setup path must be absolute'
        }
      })
      .mockResolvedValueOnce({
        ok: true,
        projectId: 'ws-manual',
        setups: [
          {
            projectId: 'ws-manual',
            hostId: 'local',
            hostName: 'This machine',
            environment: 'local',
            transport: 'local',
            command: 'python3 -m unittest',
            mode: 'run',
            path: '',
            enabled: true,
            lastRun: {}
          }
        ]
      });
    renderModal({ workspaces: [] });

    fireEvent.click(screen.getByRole('tab', { name: '项目 Setup' }));
    const panel = screen.getByTestId('remote-panel-setups');
    expect(panel).toBeVisible();
    expect(within(panel).getByText('先选择项目或输入项目 ID 后读取 Setup。')).toBeInTheDocument();
    expect(apiMocks.listProjectSetups).not.toHaveBeenCalled();

    fireEvent.change(within(panel).getByLabelText('项目 ID'), {
      target: { value: 'ws-manual' }
    });
    fireEvent.click(within(panel).getByRole('button', { name: '读取 Setup' }));

    const alert = await within(panel).findByRole('alert');
    expect(alert).toHaveTextContent(/项目 setup 路径必须是绝对路径/);
    expect(alert).toHaveTextContent(/bad_project_path · HTTP 400/);
    expect(apiMocks.listProjectSetups).toHaveBeenNthCalledWith(1, 'ws-manual');

    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    expect(await within(panel).findByText('python3 -m unittest')).toBeInTheDocument();
    expect(apiMocks.listProjectSetups).toHaveBeenNthCalledWith(2, 'ws-manual');
  });

  it('切换项目时忽略过期 Setup 响应', async () => {
    const alphaRequest = deferred<{ ok: boolean; setups: Record<string, unknown>[] }>();
    const betaRequest = deferred<{ ok: boolean; setups: Record<string, unknown>[] }>();
    apiMocks.listProjectSetups
      .mockImplementationOnce(() => alphaRequest.promise)
      .mockImplementationOnce(() => betaRequest.promise);
    renderModal();

    fireEvent.click(screen.getByRole('tab', { name: '项目 Setup' }));
    await waitFor(() => expect(apiMocks.listProjectSetups).toHaveBeenCalledWith('ws-1'));
    const panel = screen.getByTestId('remote-panel-setups');
    fireEvent.change(within(panel).getByLabelText('Setup 项目'), {
      target: { value: 'ws-2' }
    });
    await waitFor(() => expect(apiMocks.listProjectSetups).toHaveBeenCalledWith('ws-2'));

    await act(async () => {
      betaRequest.resolve({
        ok: true,
        setups: [
          {
            projectId: 'ws-2',
            hostId: 'beta',
            hostName: 'Beta Runner',
            command: 'echo beta',
            mode: 'run'
          }
        ]
      });
      await Promise.resolve();
    });
    expect(await within(panel).findByText('Beta Runner')).toBeInTheDocument();

    await act(async () => {
      alphaRequest.resolve({
        ok: true,
        setups: [
          {
            projectId: 'ws-1',
            hostId: 'alpha',
            hostName: 'Alpha Runner',
            command: 'echo alpha',
            mode: 'run'
          }
        ]
      });
      await Promise.resolve();
    });
    expect(within(panel).queryByText('Alpha Runner')).not.toBeInTheDocument();
    expect(within(panel).getByText('Beta Runner')).toBeInTheDocument();
  });

  it('Worker 放置展示目标能力、校验 Endpoint/SSH，并只保存实际支持字段', async () => {
    const saveDeferred = deferred<{ ok: boolean; server: Record<string, unknown> }>();
    apiMocks.saveRemoteConfig.mockReturnValueOnce(saveDeferred.promise);
    renderModal();

    fireEvent.click(screen.getByRole('tab', { name: 'Worker 放置' }));
    await waitFor(() => expect(apiMocks.getRemoteConfig).toHaveBeenCalledTimes(1));
    const targetSelect = await screen.findByLabelText('查看 Worker 目标');
    fireEvent.change(targetSelect, { target: { value: 'host-office' } });
    expect(screen.getByText('可查看 / 可准备')).toBeInTheDocument();
    const dispatch = screen.getByRole('button', { name: '派发 Worker' });
    expect(dispatch).toBeDisabled();
    expect(dispatch).toHaveAttribute('title', expect.stringContaining('不保存 Worker 放置结果'));

    expect(screen.getByLabelText('远程服务主机名')).toHaveValue('Build Mac');
    expect(screen.getByLabelText('远程服务环境标签')).toHaveValue('build');
    expect(screen.getByLabelText('配对服务 Transport')).toHaveValue('lan');
    expect(screen.getByLabelText('配对服务 Endpoint')).toHaveValue('http://127.0.0.1:8787');

    fireEvent.change(screen.getByLabelText('配对服务 Endpoint'), {
      target: { value: 'http://example.com' }
    });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /明文 HTTP 仅允许私有 LAN、Tailscale 或 loopback 地址/
    );
    expect(apiMocks.saveRemoteConfig).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('配对服务 Transport'), {
      target: { value: 'ssh' }
    });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/SSH 传输需要填写命令/);
    expect(apiMocks.saveRemoteConfig).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('配对服务 Transport'), {
      target: { value: 'lan' }
    });
    fireEvent.change(screen.getByLabelText('配对服务 Endpoint'), {
      target: { value: 'https://build.example.ts.net' }
    });
    const save = screen.getByRole('button', { name: '保存配置' });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(apiMocks.saveRemoteConfig).toHaveBeenCalledTimes(1);
    expect(apiMocks.saveRemoteConfig).toHaveBeenCalledWith({
      enabled: true,
      name: 'Build Mac',
      environment: 'build',
      transport: 'lan',
      endpoint: 'https://build.example.ts.net'
    });
    expect(save).toBeDisabled();
    expect(save).toHaveTextContent('保存中…');
    expect(save).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      saveDeferred.resolve({
        ok: true,
        server: {
          ...serverConfig,
          transports: [
            {
              kind: 'lan',
              endpoint: 'https://build.example.ts.net',
              enabled: true,
              configured: true
            }
          ]
        }
      });
      await Promise.resolve();
    });
    expect(
      await screen.findByText('远程配对服务配置已保存；实际 Worker 派发仍需在运行中选择任务。')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存配置' })).toBeEnabled();
  });

  it('Worker 配置保存失败时映射中文错误并保留表单', async () => {
    apiMocks.saveRemoteConfig.mockRejectedValueOnce({
      name: 'ApiError',
      message: 'environment_conflict (409)：environment deploy is already assigned',
      code: 'environment_conflict',
      status: 409,
      payload: {
        code: 'environment_conflict',
        error: 'environment deploy is already assigned'
      }
    });
    renderModal();

    fireEvent.click(screen.getByRole('tab', { name: 'Worker 放置' }));
    const envInput = await screen.findByLabelText('远程服务环境标签');
    fireEvent.change(envInput, { target: { value: 'deploy' } });
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/环境标签已被其他主机占用/);
    expect(alert).toHaveTextContent(/environment_conflict · HTTP 409/);
    expect(envInput).toHaveValue('deploy');
    expect(screen.getByLabelText('远程服务主机名')).toHaveValue('Build Mac');
    expect(screen.getByRole('button', { name: '重试保存' })).toBeEnabled();
  });
});
