import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextMeter } from './ContextMeter';
import type { SessionContextView } from './quickAskUtils';

function makeContext(overrides: Partial<SessionContextView> = {}): SessionContextView {
  return {
    estimatedTokens: 12300,
    budgetTokens: 16000,
    usageRatio: 0.769,
    source: 'estimate',
    lastTurn: { costUsd: 0.08, durationMs: 1250, usage: { input_tokens: 12300 } },
    eventCount: 42,
    scannedEvents: 50,
    ...overrides
  };
}

function deferred<T>() {
  let resolveValue!: (value: T) => void;
  let rejectValue!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    resolveValue = resolve;
    rejectValue = reject;
  });
  return { promise, resolve: resolveValue, reject: rejectValue };
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('ContextMeter', () => {
  it('挂载即加载，加载中显示「上下文 …」，完成后显示估算占用', async () => {
    const pending = deferred<SessionContextView>();
    const loadContext = vi.fn().mockReturnValue(pending.promise);
    render(<ContextMeter sessionId="sess-1" loadContext={loadContext} />);

    expect(loadContext).toHaveBeenCalledTimes(1);
    expect(loadContext).toHaveBeenCalledWith('sess-1');
    const meter = screen.getByTestId('context-meter');
    expect(meter).toHaveTextContent('上下文 …');
    expect(meter).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      pending.resolve(makeContext());
      await Promise.resolve();
    });

    expect(meter).toHaveTextContent('上下文 ≈ 12.3k / 16k · 估算');
    expect(meter).not.toHaveAttribute('aria-busy');
  });

  it('provider 来源显示「最近一轮」', async () => {
    const loadContext = vi.fn().mockResolvedValue(
      makeContext({
        estimatedTokens: 2000,
        budgetTokens: 16000,
        usageRatio: 0.125,
        source: 'provider'
      })
    );
    render(<ContextMeter sessionId="sess-1" loadContext={loadContext} />);

    expect(await screen.findByText('上下文 ≈ 2k / 16k · 最近一轮')).toBeInTheDocument();
  });

  it('加载失败显示「上下文 ?」，展开后可查看错误并重试', async () => {
    const retryPending = deferred<SessionContextView>();
    const loadContext = vi
      .fn()
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockReturnValueOnce(retryPending.promise);
    render(<ContextMeter sessionId="sess-1" loadContext={loadContext} />);

    const meter = screen.getByTestId('context-meter');
    await waitFor(() => expect(meter).toHaveTextContent('上下文 ?'));

    fireEvent.click(meter);
    const detail = await screen.findByTestId('context-meter-detail');
    expect(detail).toHaveTextContent('上下文加载失败，请重试');
    expect(detail).not.toHaveTextContent('network unavailable');

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(loadContext).toHaveBeenCalledTimes(2);
    expect(loadContext).toHaveBeenLastCalledWith('sess-1');

    await act(async () => {
      retryPending.resolve(makeContext());
      await Promise.resolve();
    });

    expect(meter).toHaveTextContent('上下文 ≈ 12.3k / 16k · 估算');
    expect(screen.getByTestId('context-meter-detail')).toHaveTextContent('12.3k');
  });

  it('展开详情展示字段与最近一轮信息，刷新重新加载，生成交接触发回调', async () => {
    const loadContext = vi.fn().mockResolvedValue(makeContext());
    const onOpenHandoff = vi.fn();
    render(
      <ContextMeter sessionId="sess-1" loadContext={loadContext} onOpenHandoff={onOpenHandoff} />
    );

    await screen.findByText('上下文 ≈ 12.3k / 16k · 估算');
    fireEvent.click(screen.getByTestId('context-meter'));

    const detail = screen.getByTestId('context-meter-detail');
    expect(detail).toHaveTextContent('12.3k');
    expect(detail).toHaveTextContent('12300');
    expect(detail).toHaveTextContent('16k');
    expect(detail).toHaveTextContent('16000');
    expect(detail).toHaveTextContent('76.9%');
    expect(detail).toHaveTextContent('估算');
    expect(detail).toHaveTextContent('42');
    expect(detail).toHaveTextContent('50');
    expect(detail).toHaveTextContent('$0.08');
    expect(detail).toHaveTextContent('1250ms');

    fireEvent.click(detail);
    expect(screen.getByTestId('context-meter-detail')).toBeInTheDocument();

    const refresh = screen.getByTestId('context-meter-refresh');
    expect(refresh).toHaveTextContent('刷新');
    fireEvent.click(refresh);
    expect(loadContext).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(screen.getByTestId('context-meter')).toHaveTextContent('上下文 ≈ 12.3k / 16k · 估算')
    );

    fireEvent.click(screen.getByTestId('context-meter-handoff'));
    expect(onOpenHandoff).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('context-meter-detail')).not.toBeInTheDocument();
  });

  it('Escape 或点击外部收起详情，点击内部不收起', async () => {
    const loadContext = vi.fn().mockResolvedValue(makeContext());
    render(<ContextMeter sessionId="sess-1" loadContext={loadContext} />);
    await screen.findByText('上下文 ≈ 12.3k / 16k · 估算');

    const meter = screen.getByTestId('context-meter');
    fireEvent.click(meter);
    expect(screen.getByTestId('context-meter-detail')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('context-meter-detail')).not.toBeInTheDocument();

    fireEvent.click(meter);
    const detail = screen.getByTestId('context-meter-detail');
    fireEvent.mouseDown(detail);
    fireEvent.click(detail);
    expect(screen.getByTestId('context-meter-detail')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('context-meter-detail')).not.toBeInTheDocument();

    fireEvent.click(meter);
    expect(screen.getByTestId('context-meter-detail')).toBeInTheDocument();
    fireEvent.click(document.body);
    expect(screen.queryByTestId('context-meter-detail')).not.toBeInTheDocument();
  });

  it('没有最近一轮 cost/duration 时不显示对应行', async () => {
    const loadContext = vi.fn().mockResolvedValue(makeContext({ lastTurn: null }));
    render(<ContextMeter sessionId="sess-1" loadContext={loadContext} />);
    await screen.findByText('上下文 ≈ 12.3k / 16k · 估算');
    fireEvent.click(screen.getByTestId('context-meter'));
    const detail = screen.getByTestId('context-meter-detail');
    expect(detail).not.toHaveTextContent('最近一轮费用');
    expect(detail).not.toHaveTextContent('最近一轮耗时');
  });

  it('refreshKey 变化重新加载', async () => {
    const loadContext = vi
      .fn()
      .mockResolvedValueOnce(
        makeContext({ estimatedTokens: 1200, budgetTokens: 16000, usageRatio: 0.075 })
      )
      .mockResolvedValueOnce(makeContext());
    const { rerender } = render(
      <ContextMeter sessionId="sess-1" loadContext={loadContext} refreshKey={0} />
    );

    expect(await screen.findByText('上下文 ≈ 1.2k / 16k · 估算')).toBeInTheDocument();
    expect(loadContext).toHaveBeenCalledTimes(1);

    rerender(<ContextMeter sessionId="sess-1" loadContext={loadContext} refreshKey={1} />);
    expect(await screen.findByText('上下文 ≈ 12.3k / 16k · 估算')).toBeInTheDocument();
    expect(loadContext).toHaveBeenCalledTimes(2);
    expect(loadContext).toHaveBeenNthCalledWith(2, 'sess-1');
  });

  it('切换 sessionId 时忽略过期结果', async () => {
    const first = deferred<SessionContextView>();
    const second = deferred<SessionContextView>();
    const loadContext = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { rerender } = render(<ContextMeter sessionId="sess-1" loadContext={loadContext} />);

    rerender(<ContextMeter sessionId="sess-2" loadContext={loadContext} />);
    expect(loadContext).toHaveBeenNthCalledWith(1, 'sess-1');
    expect(loadContext).toHaveBeenNthCalledWith(2, 'sess-2');

    await act(async () => {
      second.resolve(
        makeContext({ estimatedTokens: 2000, budgetTokens: 16000, usageRatio: 0.125 })
      );
      await Promise.resolve();
    });
    expect(await screen.findByText('上下文 ≈ 2k / 16k · 估算')).toBeInTheDocument();

    await act(async () => {
      first.resolve(makeContext());
      await Promise.resolve();
    });
    expect(screen.getByTestId('context-meter')).toHaveTextContent('上下文 ≈ 2k / 16k · 估算');
    expect(screen.getByTestId('context-meter')).not.toHaveTextContent('12.3k');
  });
});
