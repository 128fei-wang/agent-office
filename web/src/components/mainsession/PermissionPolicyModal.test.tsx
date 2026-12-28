import type { ComponentProps } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentPermissionForecast,
  AgentPermissionSettingsBody,
  AgentTrustReceipt
} from '../../api/types';
import type { PermissionRule } from './permissionPanelsUtils';
import { PermissionPolicyModal } from './PermissionPolicyModal';

const apiMocks = vi.hoisted(() => ({
  listPermissionRules: vi.fn(),
  revokePermissionRule: vi.fn(),
  getPermissionSettings: vi.fn(),
  setPermissionSettings: vi.fn(),
  getPermissionForecast: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

function makeRule(overrides: Partial<PermissionRule> = {}): PermissionRule {
  return {
    id: 'rule-1',
    scope: 'session',
    action: 'allow',
    toolKey: 'Bash',
    resourceKey: 'cmd:ls',
    resourceLabel: '列出工作区文件',
    risk: 'low',
    createdAt: '2026-12-19T09:30:00',
    version: 1,
    ...overrides
  };
}

function makeForecast(overrides: Partial<AgentPermissionForecast> = {}): AgentPermissionForecast {
  return {
    windowDays: 7,
    scopeUsed: 'session',
    sampleSize: 0,
    confidence: 'none',
    requests: 0,
    highRisk: 0,
    allowed: 0,
    denied: 0,
    autoAllowed: 0,
    autoAllowedHighRisk: 0,
    avgDecisionSeconds: null,
    byTool: [],
    predicted: {
      ifAutoAllowAll: { autoAllowed: 0, autoAllowedHighRisk: 0 },
      ifSafeOnly: { autoAllowed: 0, stillAsk: 0 }
    },
    generatedAt: '2026-12-28T10:00:00Z',
    ...overrides
  };
}

function makeReceipt(overrides: Partial<AgentTrustReceipt> = {}): AgentTrustReceipt {
  return {
    startedAt: '2026-12-28T10:00:00Z',
    endedAt: '2026-12-28T10:12:00Z',
    durationSeconds: 720,
    predictedRequests: 3,
    predictedHighRisk: 1,
    actualAutoAllowed: 2,
    actualHighRisk: 1,
    byTool: [{ toolKey: 'Bash', count: 2, highRisk: 1 }],
    reason: 'user',
    ...overrides
  };
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  await act(async () => {
    for (let index = 0; index < rounds; index += 1) {
      await Promise.resolve();
    }
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderModal(overrides: Partial<ComponentProps<typeof PermissionPolicyModal>> = {}) {
  const props: ComponentProps<typeof PermissionPolicyModal> = {
    open: true,
    onClose: vi.fn(),
    sessionId: 'sess-1',
    workspaceId: 'ws-1',
    ...overrides
  };
  return {
    props,
    ...render(<PermissionPolicyModal {...props} />)
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  apiMocks.listPermissionRules.mockResolvedValue({ ok: true, rules: [] });
  apiMocks.revokePermissionRule.mockResolvedValue({ ok: true });
  apiMocks.getPermissionSettings.mockResolvedValue({
    ok: true,
    settings: { autoAllowAll: false }
  });
  apiMocks.getPermissionForecast.mockResolvedValue({ ok: true, forecast: makeForecast() });
  apiMocks.setPermissionSettings.mockImplementation((body: AgentPermissionSettingsBody) => {
    if (!body.autoAllowAll) {
      return Promise.resolve({
        ok: true,
        settings: {
          autoAllowAll: false,
          autoAllowHighRisk: body.autoAllowHighRisk !== false,
          trustUntil: null,
          trustRemainingSeconds: null,
          trustExpired: false,
          lastReceipt: null
        }
      });
    }
    const ttl = typeof body.ttlMinutes === 'number' ? body.ttlMinutes : 0;
    const trustUntil = ttl > 0 ? new Date(Date.now() + ttl * 60000).toISOString() : null;
    return Promise.resolve({
      ok: true,
      settings: {
        autoAllowAll: true,
        autoAllowHighRisk: body.autoAllowHighRisk !== false,
        trustUntil,
        trustRemainingSeconds: ttl > 0 ? ttl * 60 : null,
        trustExpired: false,
        lastReceipt: null
      }
    });
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('PermissionPolicyModal', () => {
  it('open=false 时不渲染且不请求规则', () => {
    const view = renderModal({ open: false });
    expect(view.container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('permission-policy-modal')).not.toBeInTheDocument();
    expect(apiMocks.listPermissionRules).not.toHaveBeenCalled();
  });

  it('打开后立即显示 loading，并按本会话/本项目/用户分组展示规则字段', async () => {
    const pending = deferred<unknown>();
    apiMocks.listPermissionRules.mockReturnValue(pending.promise);

    renderModal();

    expect(apiMocks.listPermissionRules).toHaveBeenCalledWith({
      sessionId: 'sess-1',
      workspaceId: 'ws-1'
    });
    expect(screen.getByTestId('permission-policy-modal')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('permission-policy-loading')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('permission-policy-close')).toHaveFocus();
    expect(screen.getByText('自动放行的规则会在这里生效，可随时撤销')).toBeInTheDocument();

    await act(async () => {
      pending.resolve({
        ok: true,
        rules: [
          makeRule({
            id: 'rule-session',
            scope: 'session',
            action: 'allow',
            toolKey: 'Bash',
            resourceLabel: '列出工作区文件',
            risk: 'low'
          }),
          makeRule({
            id: 'rule-project',
            scope: 'project',
            action: 'deny',
            toolKey: 'Edit',
            resourceLabel: '修改生产配置',
            risk: 'high'
          }),
          makeRule({
            id: 'rule-user',
            scope: 'user',
            action: 'allow',
            toolKey: 'Read',
            resourceLabel: '读取文档',
            risk: 'medium'
          })
        ]
      });
      await Promise.resolve();
    });

    const list = await screen.findByTestId('permission-policy-list');
    expect(
      within(list)
        .getAllByRole('heading', { level: 3 })
        .map((node) => node.textContent)
    ).toEqual(['本会话', '本项目', '用户']);

    const sessionRule = screen.getByTestId('permission-rule-rule-session');
    expect(sessionRule).toHaveTextContent('Bash');
    expect(sessionRule).toHaveTextContent('列出工作区文件');
    expect(sessionRule).toHaveTextContent('允许');
    expect(sessionRule).toHaveTextContent('低风险');
    expect(sessionRule).toHaveTextContent('本会话');
    expect(sessionRule).toHaveTextContent('2026-12-19 09:30:00');

    const projectRule = screen.getByTestId('permission-rule-rule-project');
    expect(projectRule).toHaveTextContent('Edit');
    expect(projectRule).toHaveTextContent('拒绝');
    expect(projectRule).toHaveTextContent('高风险');
    expect(projectRule).toHaveTextContent('本项目');

    const userRule = screen.getByTestId('permission-rule-rule-user');
    expect(userRule).toHaveTextContent('Read');
    expect(userRule).toHaveTextContent('中风险');
    expect(userRule).toHaveTextContent('用户');
    expect(screen.queryByTestId('permission-policy-empty')).not.toBeInTheDocument();
    expect(screen.getByTestId('permission-policy-modal')).not.toHaveAttribute('aria-busy');
  });

  it('规则为空时展示空态', async () => {
    apiMocks.listPermissionRules.mockResolvedValueOnce({ ok: true, rules: [] });
    renderModal();

    const empty = await screen.findByTestId('permission-policy-empty');
    expect(empty).toHaveTextContent('暂无权限规则');
    expect(screen.queryByTestId('permission-policy-list')).not.toBeInTheDocument();
  });

  it('加载失败展示中文错误，重试时立即进入 loading 并恢复列表', async () => {
    const retryPending = deferred<unknown>();
    apiMocks.listPermissionRules
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockReturnValueOnce(retryPending.promise);

    renderModal();

    const error = await screen.findByTestId('permission-policy-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('权限规则加载失败，请重试');
    expect(error).not.toHaveTextContent('network unavailable');

    fireEvent.click(screen.getByTestId('permission-policy-retry'));
    expect(screen.getByTestId('permission-policy-loading')).toHaveAttribute('aria-busy', 'true');
    expect(apiMocks.listPermissionRules).toHaveBeenCalledTimes(2);

    await act(async () => {
      retryPending.resolve({ ok: true, rules: [makeRule()] });
      await Promise.resolve();
    });

    expect(await screen.findByTestId('permission-rule-rule-1')).toBeInTheDocument();
    expect(screen.queryByTestId('permission-policy-error')).not.toBeInTheDocument();
  });

  it('撤销中立即禁用并防重复，失败保留规则且可重试，成功移除并提示', async () => {
    const firstAttempt = deferred<unknown>();
    const retryAttempt = deferred<unknown>();
    apiMocks.listPermissionRules.mockResolvedValueOnce({
      ok: true,
      rules: [makeRule({ id: 'rule-1' }), makeRule({ id: 'rule-2', toolKey: 'Read' })]
    });
    apiMocks.revokePermissionRule
      .mockReturnValueOnce(firstAttempt.promise)
      .mockReturnValueOnce(retryAttempt.promise)
      .mockResolvedValue({ ok: true });

    renderModal();
    await screen.findByTestId('permission-rule-rule-1');

    const revokeButton = screen.getByTestId('permission-rule-revoke-rule-1');
    fireEvent.click(revokeButton);

    expect(apiMocks.revokePermissionRule).toHaveBeenCalledTimes(1);
    expect(apiMocks.revokePermissionRule).toHaveBeenCalledWith('rule-1');
    expect(revokeButton).toBeDisabled();
    expect(revokeButton).toHaveAttribute('aria-busy', 'true');
    expect(revokeButton).toHaveTextContent('撤销中…');

    fireEvent.click(revokeButton);
    fireEvent.click(revokeButton);
    expect(apiMocks.revokePermissionRule).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstAttempt.reject(new Error('revoke failed'));
      await Promise.resolve();
    });

    expect(await screen.findByTestId('permission-rule-revoke-error-rule-1')).toHaveTextContent(
      '撤销失败，请重试'
    );
    expect(screen.getByTestId('permission-rule-rule-1')).toBeInTheDocument();
    expect(revokeButton).toBeEnabled();

    fireEvent.click(revokeButton);
    expect(revokeButton).toBeDisabled();
    expect(revokeButton).toHaveAttribute('aria-busy', 'true');
    expect(apiMocks.revokePermissionRule).toHaveBeenCalledTimes(2);

    await act(async () => {
      retryAttempt.resolve({ ok: true, rule: makeRule({ id: 'rule-1' }) });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.queryByTestId('permission-rule-rule-1')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('permission-policy-notice')).toHaveTextContent('规则已撤销');
    expect(screen.getByTestId('permission-rule-rule-2')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('permission-rule-revoke-rule-2'));
    expect(await screen.findByTestId('permission-policy-empty')).toHaveTextContent('暂无权限规则');
    expect(screen.queryByTestId('permission-policy-list')).not.toBeInTheDocument();
  });

  it('关闭按钮与 Escape 调用 onClose', async () => {
    const onClose = vi.fn();
    renderModal({ onClose });
    await screen.findByTestId('permission-policy-empty');

    fireEvent.click(screen.getByTestId('permission-policy-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('总开关默认关闭：显示开关卡片且无警示文案', async () => {
    renderModal();

    const card = await screen.findByTestId('permission-auto-allow');
    expect(card).toHaveAttribute('aria-label', '自动允许总开关');
    expect(card).toHaveTextContent('自动允许所有权限请求');
    const toggle = screen.getByTestId('permission-auto-allow-switch');
    expect(toggle).toHaveAttribute('role', 'switch');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveAttribute('aria-label', '自动允许所有权限请求');
    expect(screen.getByTestId('permission-auto-allow-state')).toHaveTextContent('已关闭');
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(apiMocks.getPermissionSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/已开启：所有工具请求/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('permission-auto-allow-error')).not.toBeInTheDocument();
  });

  it('点击总开关开启/关闭并调用设置接口，开启时显示琥珀警示', async () => {
    const saving = deferred<unknown>();
    apiMocks.setPermissionSettings
      .mockReturnValueOnce(saving.promise)
      .mockImplementationOnce((body: { autoAllowAll: boolean }) =>
        Promise.resolve({ ok: true, settings: { autoAllowAll: body.autoAllowAll } })
      );
    const onAutoAllowAllChange = vi.fn();
    renderModal({ onAutoAllowAllChange });

    const toggle = await screen.findByTestId('permission-auto-allow-switch');
    await waitFor(() => expect(toggle).toBeEnabled());

    fireEvent.click(toggle);
    expect(apiMocks.setPermissionSettings).toHaveBeenCalledWith({
      autoAllowAll: true,
      autoAllowHighRisk: true,
      ttlMinutes: 0,
      sessionId: 'sess-1'
    });
    expect(toggle).toBeDisabled();

    await act(async () => {
      saving.resolve({ ok: true, settings: { autoAllowAll: true } });
      await Promise.resolve();
    });

    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(toggle).toHaveClass('is-on');
    expect(toggle).toBeEnabled();
    expect(screen.getByTestId('permission-auto-allow-state')).toHaveTextContent('已开启');
    expect(screen.getByText(/已开启：所有工具请求/)).toBeInTheDocument();
    expect(onAutoAllowAllChange).toHaveBeenCalledWith(true);

    fireEvent.click(toggle);
    expect(apiMocks.setPermissionSettings).toHaveBeenLastCalledWith({ autoAllowAll: false });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
    expect(screen.getByTestId('permission-auto-allow-state')).toHaveTextContent('已关闭');
    expect(screen.queryByText(/已开启：所有工具请求/)).not.toBeInTheDocument();
    expect(onAutoAllowAllChange).toHaveBeenLastCalledWith(false);
  });

  it('保存总开关失败时保持原状态并显示错误', async () => {
    apiMocks.setPermissionSettings.mockRejectedValueOnce(new Error('network unavailable'));
    renderModal();

    const toggle = await screen.findByTestId('permission-auto-allow-switch');
    await waitFor(() => expect(toggle).toBeEnabled());
    fireEvent.click(toggle);

    const error = await screen.findByTestId('permission-auto-allow-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('切换失败，请重试');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toBeEnabled();
    expect(screen.queryByText(/已开启：所有工具请求/)).not.toBeInTheDocument();
  });

  it('加载总开关设置失败不阻塞规则列表，开关默认关闭', async () => {
    apiMocks.getPermissionSettings.mockRejectedValueOnce(new Error('settings unavailable'));
    apiMocks.listPermissionRules.mockResolvedValueOnce({ ok: true, rules: [makeRule()] });
    renderModal();

    expect(await screen.findByTestId('permission-rule-rule-1')).toBeInTheDocument();
    const toggle = screen.getByTestId('permission-auto-allow-switch');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(screen.queryByTestId('permission-policy-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('permission-auto-allow-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('permission-auto-allow-state')).toHaveTextContent('已关闭');
  });

  it('传入 autoAllowAll 作为受控值来源并随 prop 同步', async () => {
    const view = renderModal({ autoAllowAll: true });
    const toggle = await screen.findByTestId('permission-auto-allow-switch');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/已开启：所有工具请求/)).toBeInTheDocument();
    expect(apiMocks.getPermissionSettings).not.toHaveBeenCalled();

    view.rerender(
      <PermissionPolicyModal
        open
        onClose={view.props.onClose}
        sessionId="sess-1"
        workspaceId="ws-1"
        autoAllowAll={false}
      />
    );
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
    expect(screen.queryByText(/已开启：所有工具请求/)).not.toBeInTheDocument();
  });

  it('打开时加载推演并展示摘要、置信度与工具分布，切到安全档时文案随档位变化', async () => {
    apiMocks.getPermissionForecast.mockResolvedValue({
      ok: true,
      forecast: makeForecast({
        scopeUsed: 'session',
        sampleSize: 5,
        confidence: 'medium',
        requests: 5,
        highRisk: 2,
        allowed: 4,
        denied: 1,
        autoAllowed: 1,
        autoAllowedHighRisk: 0,
        avgDecisionSeconds: 12.5,
        byTool: [
          { toolKey: 'Bash', count: 3, highRisk: 2, allowed: 2, denied: 1, autoAllowed: 1 },
          { toolKey: 'Edit', count: 2, highRisk: 0, allowed: 2, denied: 0, autoAllowed: 0 }
        ],
        predicted: {
          ifAutoAllowAll: { autoAllowed: 5, autoAllowedHighRisk: 2 },
          ifSafeOnly: { autoAllowed: 3, stillAsk: 2 }
        }
      })
    });
    renderModal();
    await screen.findByTestId('permission-forecast');
    expect(apiMocks.getPermissionForecast).toHaveBeenCalledWith({ sessionId: 'sess-1' });
    const summary = await screen.findByTestId('permission-forecast-summary');
    expect(summary).toHaveTextContent(
      '按过去 7 天（本会话）5 次请求推演：开启后约自动放行 5 次，其中高风险 2 次；过去人工平均等待 12.5 秒。'
    );
    expect(screen.getByTestId('permission-forecast-confidence')).toHaveTextContent('置信度：中');
    expect(
      screen.getAllByTestId('permission-forecast-tool').map((node) => node.textContent)
    ).toEqual(['Bash ×3（高风险 2）', 'Edit ×2（高风险 0）']);

    apiMocks.getPermissionForecast.mockClear();
    const toggle = screen.getByTestId('permission-auto-allow-switch');
    await waitFor(() => expect(toggle).toBeEnabled());
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(summary).toHaveTextContent('开启后约自动放行 5 次，其中高风险 2 次');

    fireEvent.click(screen.getByTestId('permission-auto-allow-scope-safe'));
    await waitFor(() =>
      expect(screen.getByTestId('permission-auto-allow-scope-safe')).toHaveAttribute(
        'aria-pressed',
        'true'
      )
    );
    expect(apiMocks.setPermissionSettings).toHaveBeenCalledWith({
      autoAllowAll: true,
      autoAllowHighRisk: false,
      sessionId: 'sess-1'
    });
    const safeCall = apiMocks.setPermissionSettings.mock.calls.at(-1)?.[0];
    expect(safeCall).not.toHaveProperty('ttlMinutes');
    expect(screen.getByTestId('permission-auto-allow-warning')).toHaveTextContent(
      '已开启：低 / 中风险工具请求自动放行，高风险仍需你确认。'
    );
    await waitFor(() =>
      expect(screen.getByTestId('permission-forecast-summary')).toHaveTextContent(
        '按过去 7 天（本会话）5 次请求推演：仅低 / 中风险约自动放行 3 次，仍有 2 次高风险需你确认；过去人工平均等待 12.5 秒。'
      )
    );
    expect(apiMocks.getPermissionForecast).not.toHaveBeenCalled();
  });

  it('sampleSize 为 0 时推演展示无样本文案与无样本置信度', async () => {
    renderModal();
    const summary = await screen.findByTestId('permission-forecast-summary');
    expect(summary).toHaveTextContent('过去 7 天暂无权限请求记录，暂无可推演的样本。');
    expect(screen.getByTestId('permission-forecast-confidence')).toHaveTextContent(
      '置信度：无样本'
    );
    expect(screen.queryByTestId('permission-forecast-tool')).not.toBeInTheDocument();
  });

  it('推演请求失败静默，不影响总开关开启', async () => {
    apiMocks.getPermissionForecast.mockRejectedValueOnce(new Error('forecast unavailable'));
    renderModal();
    const toggle = await screen.findByTestId('permission-auto-allow-switch');
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(screen.queryByTestId('permission-auto-allow-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('permission-forecast')).toBeInTheDocument();

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(screen.queryByTestId('permission-auto-allow-error')).not.toBeInTheDocument();
  });

  it('关闭状态下选择 30 分钟只记录待用选择，开启时 body 带 ttlMinutes:30', async () => {
    renderModal();
    const toggle = await screen.findByTestId('permission-auto-allow-switch');
    await waitFor(() => expect(toggle).toBeEnabled());

    const ttl30 = screen.getByTestId('permission-auto-allow-ttl-30');
    fireEvent.click(ttl30);
    expect(apiMocks.setPermissionSettings).not.toHaveBeenCalled();
    expect(ttl30).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('permission-auto-allow-ttl-none')).toHaveAttribute(
      'aria-pressed',
      'false'
    );

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(apiMocks.setPermissionSettings).toHaveBeenCalledWith({
        autoAllowAll: true,
        autoAllowHighRisk: true,
        ttlMinutes: 30,
        sessionId: 'sess-1'
      })
    );
    await waitFor(() =>
      expect(screen.getByTestId('permission-auto-allow-countdown')).toHaveTextContent(
        /信任剩余 \d{2}:\d{2}（到期自动恢复逐项确认）/
      )
    );
  });

  it('开启状态下切换时限会以当前 autoAllowAll 提交 ttlMinutes', async () => {
    renderModal();
    const toggle = await screen.findByTestId('permission-auto-allow-switch');
    await waitFor(() => expect(toggle).toBeEnabled());
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    apiMocks.setPermissionSettings.mockClear();

    fireEvent.click(screen.getByTestId('permission-auto-allow-ttl-60'));
    await waitFor(() =>
      expect(apiMocks.setPermissionSettings).toHaveBeenCalledWith({
        autoAllowAll: true,
        ttlMinutes: 60,
        sessionId: 'sess-1'
      })
    );
    const call = apiMocks.setPermissionSettings.mock.calls.at(-1)?.[0];
    expect(call).not.toHaveProperty('autoAllowHighRisk');
    expect(screen.getByTestId('permission-auto-allow-ttl-60')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('信任倒计时按秒递减，到期后自动关闭、刷新设置并通知父组件', async () => {
    vi.useFakeTimers();
    const now = new Date('2026-12-28T10:00:00Z');
    vi.setSystemTime(now);
    const receipt = makeReceipt({ reason: 'expired', durationSeconds: 3 });
    apiMocks.getPermissionSettings
      .mockResolvedValueOnce({
        ok: true,
        settings: {
          autoAllowAll: true,
          autoAllowHighRisk: true,
          trustUntil: '2026-12-28T10:00:03Z',
          trustRemainingSeconds: 3,
          trustExpired: false,
          lastReceipt: null
        }
      })
      .mockResolvedValue({
        ok: true,
        settings: {
          autoAllowAll: false,
          autoAllowHighRisk: true,
          trustUntil: null,
          trustRemainingSeconds: 0,
          trustExpired: true,
          lastReceipt: receipt
        }
      });
    const onAutoAllowAllChange = vi.fn();
    const onSettingsChange = vi.fn();
    renderModal({ onAutoAllowAllChange, onSettingsChange });
    await flushMicrotasks(8);

    const countdown = screen.getByTestId('permission-auto-allow-countdown');
    expect(countdown).toHaveTextContent('信任剩余 00:03（到期自动恢复逐项确认）');
    expect(screen.getByTestId('permission-auto-allow-ttl-30')).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(screen.getByTestId('permission-auto-allow-countdown')).toHaveTextContent(
      '信任剩余 00:02（到期自动恢复逐项确认）'
    );

    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });
    await flushMicrotasks(8);

    expect(screen.getByTestId('permission-auto-allow-switch')).toHaveAttribute(
      'aria-checked',
      'false'
    );
    expect(screen.getByTestId('permission-auto-allow-state')).toHaveTextContent('已关闭');
    expect(screen.queryByTestId('permission-auto-allow-countdown')).not.toBeInTheDocument();
    expect(screen.getByTestId('permission-auto-allow-expired')).toHaveTextContent(
      '上次信任已到期，已恢复逐项确认。'
    );
    expect(onAutoAllowAllChange).toHaveBeenCalledWith(false);
    expect(apiMocks.getPermissionSettings).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('permission-trust-receipt')).toHaveTextContent(
      '信任到期自动收回 · 上次信任回执：推演 3 次（高风险 1）· 实际自动放行 2 次（高风险 1）· 持续 3 秒'
    );
    expect(onSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        autoAllowAll: false,
        trustExpired: true,
        lastReceipt: expect.objectContaining({ reason: 'expired' })
      })
    );
  });

  it('关闭响应带 receipt 时展示信任回执并同步 lastReceipt', async () => {
    const receipt = makeReceipt();
    apiMocks.setPermissionSettings
      .mockResolvedValueOnce({
        ok: true,
        settings: {
          autoAllowAll: true,
          autoAllowHighRisk: true,
          trustUntil: null,
          trustExpired: false,
          lastReceipt: null
        }
      })
      .mockResolvedValueOnce({
        ok: true,
        settings: { autoAllowAll: false, lastReceipt: receipt },
        receipt
      });
    const onSettingsChange = vi.fn();
    renderModal({ onSettingsChange });
    const toggle = await screen.findByTestId('permission-auto-allow-switch');
    await waitFor(() => expect(toggle).toBeEnabled());
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));

    fireEvent.click(toggle);
    const card = await screen.findByTestId('permission-trust-receipt');
    expect(card).toHaveTextContent(
      '上次信任回执：推演 3 次（高风险 1）· 实际自动放行 2 次（高风险 1）· 持续 12 分钟'
    );
    expect(onSettingsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        autoAllowAll: false,
        lastReceipt: expect.objectContaining({
          predictedRequests: 3,
          actualAutoAllowed: 2
        })
      })
    );
  });

  it('设置加载时 lastReceipt 为到期回执会显示回执卡片并带到期前缀', async () => {
    const receipt = makeReceipt({ reason: 'expired', durationSeconds: 3720 });
    apiMocks.getPermissionSettings.mockResolvedValue({
      ok: true,
      settings: {
        autoAllowAll: false,
        autoAllowHighRisk: false,
        trustUntil: null,
        trustRemainingSeconds: 0,
        trustExpired: true,
        lastReceipt: receipt
      }
    });
    renderModal();
    const card = await screen.findByTestId('permission-trust-receipt');
    expect(card).toHaveTextContent(
      '信任到期自动收回 · 上次信任回执：推演 3 次（高风险 1）· 实际自动放行 2 次（高风险 1）· 持续 1 小时 2 分钟'
    );
    expect(screen.getByTestId('permission-auto-allow-expired')).toBeInTheDocument();
    expect(screen.getByTestId('permission-auto-allow-switch')).toHaveAttribute(
      'aria-checked',
      'false'
    );
  });

  it('390px 响应式与颜色约束仅由共享 token 样式完成', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/components/mainsession/permissionPanels.css'),
      'utf8'
    );
    expect(css).toContain('@media (max-width: 640px)');
    expect(css).toContain('overflow-x: hidden');
    expect(css).toMatch(/\.ao-permission-panel\s*\{[\s\S]*min-width: 0/);
    expect(css).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  });
});
