import type { ComponentProps } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionHandoffDialog } from './SessionHandoffDialog';
import type { HandoffSessionInfo, HandoffView } from './handoffUtils';

type DialogProps = ComponentProps<typeof SessionHandoffDialog>;

const baseSession: HandoffSessionInfo = {
  workspaceId: 'ws-1',
  agentKind: 'claude',
  title: '修复登录问题',
  model: 'claude-sonnet',
  effort: 'high',
  permissionMode: 'auto-edits',
  providerId: 'prov-1'
};

function makeHandoff(overrides: Partial<HandoffView> = {}): HandoffView {
  return {
    text: '# 交接\n原请求：修复登录问题\n最近轮次：已定位到 token 过期。',
    estimatedTokens: 1234,
    budgetTokens: 16000,
    included: { userMessages: 3, assistantMessages: 2, toolResults: 1 },
    omitted: { userMessages: 1, assistantMessages: 4, toolResults: 5 },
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

function makeProps(overrides: Partial<DialogProps> = {}): DialogProps {
  return {
    open: true,
    sessionId: 'sess-1',
    session: baseSession,
    buildHandoff: vi.fn<DialogProps['buildHandoff']>().mockResolvedValue(makeHandoff()),
    newSession: vi.fn<DialogProps['newSession']>().mockResolvedValue({ sessionId: 'sess-new' }),
    onClose: vi.fn<() => void>(),
    onCreated: vi.fn<(sessionId: string) => void>(),
    ...overrides
  };
}

function renderDialog(overrides: Partial<DialogProps> = {}) {
  const props = makeProps(overrides);
  return { props, ...render(<SessionHandoffDialog {...props} />) };
}

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value
  });
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
  if (originalClipboard) {
    Object.defineProperty(navigator, 'clipboard', originalClipboard);
  } else {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

describe('SessionHandoffDialog', () => {
  it('open=false 时不渲染且不调用 buildHandoff', () => {
    const { props } = renderDialog({ open: false });
    expect(screen.queryByTestId('handoff-dialog')).not.toBeInTheDocument();
    expect(props.buildHandoff).not.toHaveBeenCalled();
  });

  it('打开时自动以 16000 预算生成，加载中显示状态并展示文本与统计', async () => {
    const pending = deferred<HandoffView>();
    const buildHandoff = vi.fn<DialogProps['buildHandoff']>().mockReturnValue(pending.promise);
    renderDialog({ buildHandoff });

    expect(buildHandoff).toHaveBeenCalledTimes(1);
    expect(buildHandoff).toHaveBeenCalledWith('sess-1', 16000);

    const dialog = screen.getByTestId('handoff-dialog');
    expect(dialog).toHaveAttribute('role', 'dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('handoff-budget')).toHaveValue(16000);
    expect(screen.getByTestId('handoff-close')).toHaveFocus();
    expect(screen.getByTestId('handoff-loading')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('handoff-loading')).toHaveTextContent('正在生成交接文本');
    expect(screen.queryByTestId('handoff-text')).not.toBeInTheDocument();

    const handoff = makeHandoff();
    await act(async () => {
      pending.resolve(handoff);
      await Promise.resolve();
    });

    const textarea = await screen.findByTestId('handoff-text');
    expect(textarea.tagName).toBe('TEXTAREA');
    expect(textarea).toHaveAttribute('readonly');
    expect(textarea).toHaveValue(handoff.text);

    const stats = screen.getByTestId('handoff-stats');
    expect(stats).toHaveTextContent('估算 1234 / 16000 tokens');
    expect(stats).toHaveTextContent('用户消息 3');
    expect(stats).toHaveTextContent('助手消息 2');
    expect(stats).toHaveTextContent('工具结果 1');
    expect(stats).toHaveTextContent('用户消息 1');
    expect(stats).toHaveTextContent('助手消息 4');
    expect(stats).toHaveTextContent('工具结果 5');
    expect(screen.getByText('原请求已保留，省略内容留引用')).toBeInTheDocument();
    expect(screen.getByTestId('handoff-copy')).toHaveTextContent('复制');
    expect(screen.getByTestId('handoff-create-session')).toHaveTextContent('用此交接新建会话');
    expect(screen.queryByTestId('handoff-loading')).not.toBeInTheDocument();
  });

  it('sessionId 变化时重置预算并以默认预算重新生成', async () => {
    const buildHandoff = vi
      .fn<DialogProps['buildHandoff']>()
      .mockResolvedValueOnce(makeHandoff())
      .mockResolvedValueOnce(makeHandoff({ text: '第二个会话的交接' }));
    const props = makeProps({ buildHandoff });
    const view = render(<SessionHandoffDialog {...props} />);
    await screen.findByTestId('handoff-text');

    fireEvent.change(screen.getByTestId('handoff-budget'), { target: { value: '32000' } });
    expect(screen.getByTestId('handoff-budget')).toHaveValue(32000);

    view.rerender(<SessionHandoffDialog {...props} sessionId="sess-2" />);

    expect(buildHandoff).toHaveBeenLastCalledWith('sess-2', 16000);
    expect(screen.getByTestId('handoff-budget')).toHaveValue(16000);
    await waitFor(() => {
      expect(screen.getByTestId('handoff-text')).toHaveValue('第二个会话的交接');
    });
  });

  it('修改预算后重新生成会传入新预算并更新结果', async () => {
    const second = deferred<HandoffView>();
    const buildHandoff = vi
      .fn<DialogProps['buildHandoff']>()
      .mockResolvedValueOnce(makeHandoff())
      .mockReturnValueOnce(second.promise);
    renderDialog({ buildHandoff });
    await screen.findByTestId('handoff-text');

    const budget = screen.getByTestId('handoff-budget');
    fireEvent.change(budget, { target: { value: '32000' } });
    expect(budget).toHaveValue(32000);
    fireEvent.click(screen.getByTestId('handoff-generate'));

    expect(buildHandoff).toHaveBeenCalledTimes(2);
    expect(buildHandoff).toHaveBeenLastCalledWith('sess-1', 32000);
    expect(screen.getByTestId('handoff-generate')).toHaveTextContent('生成交接');
    expect(screen.getByTestId('handoff-loading')).toBeInTheDocument();

    await act(async () => {
      second.resolve(
        makeHandoff({
          text: '预算 32000 的交接',
          estimatedTokens: 2048,
          budgetTokens: 32000
        })
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByTestId('handoff-text')).toHaveValue('预算 32000 的交接');
    });
    expect(screen.getByTestId('handoff-stats')).toHaveTextContent('估算 2048 / 32000 tokens');
    expect(screen.queryByTestId('handoff-loading')).not.toBeInTheDocument();
  });

  it('预算非法时提示范围并禁用生成，恢复合法值后重新可用', async () => {
    renderDialog();
    await screen.findByTestId('handoff-text');

    const budget = screen.getByTestId('handoff-budget');
    const generate = screen.getByTestId('handoff-generate');

    fireEvent.change(budget, { target: { value: '1023' } });
    expect(generate).toBeDisabled();
    expect(budget).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('预算需在 1024–64000 之间')).toBeInTheDocument();

    fireEvent.change(budget, { target: { value: '64001' } });
    expect(generate).toBeDisabled();
    expect(screen.getByText('预算需在 1024–64000 之间')).toBeInTheDocument();

    fireEvent.change(budget, { target: { value: '' } });
    expect(generate).toBeDisabled();
    expect(screen.getByText('预算需在 1024–64000 之间')).toBeInTheDocument();

    fireEvent.change(budget, { target: { value: '1024' } });
    expect(generate).toBeEnabled();
    expect(screen.queryByText('预算需在 1024–64000 之间')).not.toBeInTheDocument();

    fireEvent.change(budget, { target: { value: '64000' } });
    expect(generate).toBeEnabled();
  });

  it('buildHandoff 失败显示中文错误并可重试', async () => {
    const buildHandoff = vi
      .fn<DialogProps['buildHandoff']>()
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValueOnce(makeHandoff());
    renderDialog({ buildHandoff });

    const error = await screen.findByTestId('handoff-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('生成交接失败，请重试');
    expect(error).not.toHaveTextContent('network unavailable');
    expect(screen.queryByTestId('handoff-text')).not.toBeInTheDocument();
    expect(buildHandoff).toHaveBeenCalledTimes(1);

    const retry = screen.getByText('重试');
    fireEvent.click(retry);

    expect(buildHandoff).toHaveBeenCalledTimes(2);
    expect(buildHandoff).toHaveBeenLastCalledWith('sess-1', 16000);
    await screen.findByTestId('handoff-text');
    expect(screen.queryByTestId('handoff-error')).not.toBeInTheDocument();
  });

  it('复制成功提示已复制交接文本', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    setClipboard({ writeText });
    const handoff = makeHandoff();
    renderDialog({
      buildHandoff: vi.fn<DialogProps['buildHandoff']>().mockResolvedValue(handoff)
    });
    await screen.findByTestId('handoff-text');

    fireEvent.click(screen.getByTestId('handoff-copy'));

    await waitFor(() => {
      expect(screen.getByTestId('handoff-notice')).toHaveTextContent('已复制交接文本');
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(handoff.text);
  });

  it('复制失败时提示手动选择文本', async () => {
    const writeText = vi
      .fn<(text: string) => Promise<void>>()
      .mockRejectedValue(new Error('clipboard denied'));
    setClipboard({ writeText });
    renderDialog();
    await screen.findByTestId('handoff-text');

    fireEvent.click(screen.getByTestId('handoff-copy'));

    await waitFor(() => {
      expect(screen.getByTestId('handoff-notice')).toHaveTextContent('复制失败，请手动选择文本');
    });
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  it('剪贴板不可用时提示手动选择文本', async () => {
    setClipboard(undefined);
    renderDialog();
    await screen.findByTestId('handoff-text');

    fireEvent.click(screen.getByTestId('handoff-copy'));

    expect(screen.getByTestId('handoff-notice')).toHaveTextContent('复制失败，请手动选择文本');
  });

  it('点击新建会话传入 handoffText 与原 session 信息，并回调 onCreated', async () => {
    const pending = deferred<{ sessionId: string }>();
    const newSession = vi.fn<DialogProps['newSession']>().mockReturnValue(pending.promise);
    const onCreated = vi.fn<(sessionId: string) => void>();
    const handoff = makeHandoff();
    renderDialog({
      buildHandoff: vi.fn<DialogProps['buildHandoff']>().mockResolvedValue(handoff),
      newSession,
      onCreated
    });
    await screen.findByTestId('handoff-text');

    const createButton = screen.getByTestId('handoff-create-session');
    fireEvent.click(createButton);

    expect(newSession).toHaveBeenCalledTimes(1);
    expect(newSession).toHaveBeenCalledWith({
      ...baseSession,
      title: '修复登录问题 · 续',
      handoffText: handoff.text
    });
    expect(createButton).toBeDisabled();
    expect(createButton).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      pending.resolve({ sessionId: 'sess-new' });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByTestId('handoff-notice')).toHaveTextContent('已创建新会话 sess-new');
    });
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith('sess-new');
    expect(createButton).toBeEnabled();
    expect(screen.getByTestId('handoff-text')).toHaveValue(handoff.text);
  });

  it('会话没有标题时使用兜底标题新建会话', async () => {
    const newSession = vi
      .fn<DialogProps['newSession']>()
      .mockResolvedValue({ sessionId: 'sess-fallback' });
    renderDialog({
      session: { ...baseSession, title: undefined },
      newSession
    });
    await screen.findByTestId('handoff-text');

    fireEvent.click(screen.getByTestId('handoff-create-session'));

    await waitFor(() => {
      expect(screen.getByTestId('handoff-notice')).toHaveTextContent('已创建新会话 sess-fallback');
    });
    expect(newSession).toHaveBeenCalledTimes(1);
    expect(newSession.mock.calls[0][0].title).toBe('新会话 · 续');
  });

  it('newSession 失败显示中文错误并保留已生成的交接文本', async () => {
    const newSession = vi
      .fn<DialogProps['newSession']>()
      .mockRejectedValue(new Error('create failed'));
    const onCreated = vi.fn<(sessionId: string) => void>();
    const handoff = makeHandoff();
    renderDialog({
      buildHandoff: vi.fn<DialogProps['buildHandoff']>().mockResolvedValue(handoff),
      newSession,
      onCreated
    });
    await screen.findByTestId('handoff-text');

    fireEvent.click(screen.getByTestId('handoff-create-session'));

    const error = await screen.findByTestId('handoff-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('新建会话失败，请重试');
    expect(error).not.toHaveTextContent('create failed');
    expect(screen.queryByTestId('handoff-retry')).not.toBeInTheDocument();
    expect(screen.getByTestId('handoff-text')).toHaveValue(handoff.text);
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByTestId('handoff-create-session')).toBeEnabled();
  });

  it('发送中禁用按钮且 Escape 不关闭，完成后 Escape 调用 onClose', async () => {
    const pending = deferred<{ sessionId: string }>();
    const newSession = vi.fn<DialogProps['newSession']>().mockReturnValue(pending.promise);
    const onClose = vi.fn<() => void>();
    renderDialog({
      buildHandoff: vi.fn<DialogProps['buildHandoff']>().mockResolvedValue(makeHandoff()),
      newSession,
      onClose
    });
    await screen.findByTestId('handoff-text');

    fireEvent.click(screen.getByTestId('handoff-create-session'));

    expect(screen.getByTestId('handoff-create-session')).toBeDisabled();
    expect(screen.getByTestId('handoff-copy')).toBeDisabled();
    expect(screen.getByTestId('handoff-generate')).toBeDisabled();
    expect(screen.getByTestId('handoff-close')).toBeDisabled();
    expect(screen.getByTestId('handoff-budget')).toBeDisabled();

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByTestId('handoff-close'));
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve({ sessionId: 'sess-new' });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByTestId('handoff-notice')).toHaveTextContent('已创建新会话 sess-new');
    });

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('关闭按钮与 Escape 调用 onClose', async () => {
    const onClose = vi.fn<() => void>();
    renderDialog({ onClose });
    await screen.findByTestId('handoff-text');

    fireEvent.click(screen.getByTestId('handoff-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('390px 布局与样式仅使用共享 token，不硬编码颜色或字号', async () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/components/mainsession/SessionHandoffDialog.tsx'),
      'utf8'
    );
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    const fontSizes = Array.from(source.matchAll(/fontSize\s*:\s*'([^']+)'/g), (match) => match[1]);
    expect(fontSizes.length).toBeGreaterThan(0);
    expect(fontSizes.every((value) => value.startsWith('var(--ao-') && value.endsWith(')'))).toBe(
      true
    );
    expect(source).toContain('minWidth: 0');
    expect(source).toContain("maxWidth: '100%'");
    expect(source).toContain("overflowX: 'hidden'");
    expect(source).toContain("flexWrap: 'wrap'");
    expect(source).not.toContain("from '../../api/client'");

    renderDialog();
    const dialog = await screen.findByTestId('handoff-dialog');
    expect(dialog).toHaveClass('ao-modal--md');
    expect(dialog).toHaveAttribute('role', 'dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('handoff-text').style.maxWidth).toBe('100%');
  });
});
