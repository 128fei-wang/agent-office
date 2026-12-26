import type { ComponentProps } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionRule } from './permissionPanelsUtils';
import { PermissionPolicyModal } from './PermissionPolicyModal';

const apiMocks = vi.hoisted(() => ({
  listPermissionRules: vi.fn(),
  revokePermissionRule: vi.fn(),
  getPermissionSettings: vi.fn(),
  setPermissionSettings: vi.fn()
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
  apiMocks.setPermissionSettings.mockResolvedValue({
    ok: true,
    settings: { autoAllowAll: true }
  });
});

afterEach(() => {
  cleanup();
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
    expect(apiMocks.setPermissionSettings).toHaveBeenCalledWith({ autoAllowAll: true });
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
