import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QuickAskPanel } from './QuickAskPanel';
import type { QuickAskResultView } from './quickAskUtils';

const baseResult: QuickAskResultView = {
  answer: '当前已完成接口联调，下一步补测试。',
  model: 'claude-sonnet',
  provider: 'anthropic',
  tokensIn: 420,
  tokensOut: 88,
  durationMs: 1250,
  pack: { estimatedTokens: 1200, eventCount: 7 }
};

function deferred<T>() {
  let resolveValue!: (value: T) => void;
  let rejectValue!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolveValue = resolve;
    rejectValue = reject;
  });
  return { promise, resolve: resolveValue, reject: rejectValue };
}

function renderPanel(overrides: Partial<Parameters<typeof QuickAskPanel>[0]> = {}) {
  const props = {
    open: true,
    sessionId: 'sess-1',
    sessionTitle: '修复登录',
    ask: vi.fn().mockResolvedValue(baseResult),
    onClose: vi.fn(),
    ...overrides
  };
  return { props, ...render(<QuickAskPanel {...props} />) };
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('QuickAskPanel', () => {
  it('open=false 时不渲染面板', () => {
    const { container } = renderPanel({ open: false });
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('quick-ask-panel')).not.toBeInTheDocument();
  });

  it('打开后渲染对话框、标题、提示与输入控件', () => {
    renderPanel();

    const dialog = screen.getByRole('dialog', { name: '快问快答' });
    expect(dialog).toBe(screen.getByTestId('quick-ask-panel'));
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('quick-ask-notice')).toHaveTextContent(
      '只读取状态摘要，不读取完整历史，不写入主对话'
    );
    expect(screen.getByText(/修复登录/)).toBeInTheDocument();

    const input = screen.getByTestId('quick-ask-input');
    expect(input).toHaveAttribute('maxlength', '2000');
    expect(input).toHaveFocus();
    expect(screen.getByTestId('quick-ask-submit')).toBeDisabled();
    expect(screen.getByTestId('quick-ask-close')).toBeInTheDocument();
  });

  it('提交调用 ask(sessionId, question)，发送中显示状态并展示回答与元信息', async () => {
    const pending = deferred<QuickAskResultView>();
    const ask = vi.fn().mockReturnValue(pending.promise);
    renderPanel({ ask });

    const input = screen.getByTestId('quick-ask-input');
    const submit = screen.getByTestId('quick-ask-submit');
    fireEvent.change(input, { target: { value: '  现在进展如何？  ' } });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith('sess-1', '现在进展如何？');
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('正在思考…');
    expect(input).toBeDisabled();

    await act(async () => {
      pending.resolve(baseResult);
      await Promise.resolve();
    });

    const answer = await screen.findByTestId('quick-ask-answer');
    expect(answer).toHaveTextContent('当前已完成接口联调，下一步补测试。');
    expect(answer).toHaveTextContent('1250ms');
    expect(answer).toHaveTextContent('anthropic');
    expect(answer).toHaveTextContent('claude-sonnet');
    expect(answer).toHaveTextContent('输入 420');
    expect(answer).toHaveTextContent('输出 88');
    expect(answer).toHaveTextContent('1.2k');
    expect(answer).toHaveTextContent('7 条事件');
    expect(screen.queryByTestId('quick-ask-error')).not.toBeInTheDocument();
    expect(input).toHaveValue('');
    expect(screen.getByTestId('quick-ask-submit')).toBeDisabled();
  });

  it('空问题不调用 ask', () => {
    const ask = vi.fn().mockResolvedValue(baseResult);
    renderPanel({ ask });

    const input = screen.getByTestId('quick-ask-input');
    const submit = screen.getByTestId('quick-ask-submit');
    fireEvent.click(submit);
    expect(ask).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '   ' } });
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    const form = input.closest('form');
    if (form) fireEvent.submit(form);
    expect(ask).not.toHaveBeenCalled();
  });

  it('失败时显示中文错误、保留问题，并可重试成功', async () => {
    const firstAttempt = deferred<QuickAskResultView>();
    const retryAttempt = deferred<QuickAskResultView>();
    const ask = vi
      .fn()
      .mockReturnValueOnce(firstAttempt.promise)
      .mockReturnValueOnce(retryAttempt.promise);
    renderPanel({ ask });

    const input = screen.getByTestId('quick-ask-input');
    fireEvent.change(input, { target: { value: '卡在哪里？' } });
    fireEvent.click(screen.getByTestId('quick-ask-submit'));

    await act(async () => {
      firstAttempt.reject(new Error('upstream timeout'));
      await Promise.resolve();
    });

    const error = await screen.findByTestId('quick-ask-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('快问快答失败，请重试');
    expect(error).not.toHaveTextContent('upstream timeout');
    expect(input).toHaveValue('卡在哪里？');
    expect(input).toBeEnabled();
    expect(screen.queryByTestId('quick-ask-answer')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask).toHaveBeenLastCalledWith('sess-1', '卡在哪里？');
    expect(screen.getByTestId('quick-ask-submit')).toHaveTextContent('正在思考…');

    await act(async () => {
      retryAttempt.resolve(baseResult);
      await Promise.resolve();
    });

    expect(await screen.findByTestId('quick-ask-answer')).toHaveTextContent(
      '当前已完成接口联调，下一步补测试。'
    );
    expect(screen.queryByTestId('quick-ask-error')).not.toBeInTheDocument();
  });

  it('关闭按钮与 Escape 调用 onClose', () => {
    const onClose = vi.fn();
    renderPanel({ onClose });

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('quick-ask-close'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('样式仅使用设计令牌，对话框最大宽度与高度符合 390px 约束', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/components/mainsession/quickAsk.css'),
      'utf8'
    );
    expect(css).toContain('max-width: min(560px, 100%)');
    expect(css).toContain('max-height: 80vh');
    expect(css).toContain('@media (max-width: 640px)');
    expect(css).toContain('overflow-x: hidden');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  });
});
