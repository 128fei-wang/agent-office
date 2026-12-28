import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContextMeter, type ContextMeterContext } from './ContextMeter';
import type { SessionContextView } from './quickAskUtils';

const apiMocks = vi.hoisted(() => ({
  getContextSettings: vi.fn(),
  setContextSettings: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

function makeContext(overrides: Partial<ContextMeterContext> = {}): ContextMeterContext {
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

beforeEach(() => {
  vi.resetAllMocks();
  apiMocks.getContextSettings.mockResolvedValue({
    ok: true,
    settings: {
      version: 1,
      budgetTokens: 32000,
      handoffBudgetTokens: 16000,
      warnRatio: 0.7,
      criticalRatio: 0.9
    }
  });
  apiMocks.setContextSettings.mockImplementation(async (settings) => ({
    ok: true,
    settings: { version: 1, ...settings }
  }));
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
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

  it('warn/critical 等级设置 data-level 并显示等级徽标，旧数据缺 level 时按阈值推导', async () => {
    const loadContext = vi
      .fn()
      .mockResolvedValueOnce(
        makeContext({
          usageRatio: 0.75,
          level: undefined
        })
      )
      .mockResolvedValueOnce(makeContext({ usageRatio: 0.91, level: undefined }));
    const { rerender } = render(<ContextMeter sessionId="sess-1" loadContext={loadContext} />);

    const meter = await screen.findByTestId('context-meter');
    await waitFor(() => expect(meter).toHaveAttribute('data-level', 'warn'));
    expect(screen.getByTestId('context-meter-level')).toHaveTextContent('上下文偏高');
    const fill = meter.querySelector('.ao-context-meter__fill');
    expect(fill).toHaveAttribute('data-level', 'warn');

    rerender(<ContextMeter sessionId="sess-2" loadContext={loadContext} />);
    await waitFor(() =>
      expect(screen.getByTestId('context-meter')).toHaveAttribute('data-level', 'critical')
    );
    expect(screen.getByTestId('context-meter-level')).toHaveTextContent('上下文接近上限');
  });

  it('根据推荐动作显示建议文案，critical 建议立即交接，交接 CTA 沿用原回调', async () => {
    const loadContext = vi.fn().mockResolvedValue(
      makeContext({
        usageRatio: 0.92,
        level: 'critical',
        recommendedAction: 'handoff_now'
      })
    );
    const onOpenHandoff = vi.fn();
    render(
      <ContextMeter sessionId="sess-1" loadContext={loadContext} onOpenHandoff={onOpenHandoff} />
    );
    await screen.findByText('上下文 ≈ 12.3k / 16k · 估算');
    fireEvent.click(screen.getByTestId('context-meter'));
    expect(screen.getByTestId('context-meter-advice')).toHaveTextContent(
      '上下文接近上限，建议立即交接'
    );
    expect(screen.getByTestId('context-meter-handoff')).toHaveClass('is-highlighted');
    fireEvent.click(screen.getByTestId('context-meter-handoff-cta'));
    expect(onOpenHandoff).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('context-meter-detail')).not.toBeInTheDocument();
  });

  it('warn 等级显示建议准备交接，level 为 ok 且无推荐动作时不显示建议', async () => {
    const loadContext = vi
      .fn()
      .mockResolvedValueOnce(
        makeContext({
          usageRatio: 0.72,
          level: 'warn',
          recommendedAction: 'consider_handoff'
        })
      )
      .mockResolvedValueOnce(
        makeContext({ usageRatio: 0.2, level: 'ok', recommendedAction: 'none' })
      );
    const { rerender } = render(<ContextMeter sessionId="sess-1" loadContext={loadContext} />);
    await screen.findByText('上下文 ≈ 12.3k / 16k · 估算');
    fireEvent.click(screen.getByTestId('context-meter'));
    expect(screen.getByTestId('context-meter-advice')).toHaveTextContent(
      '上下文偏高，建议准备交接'
    );

    rerender(<ContextMeter sessionId="sess-2" loadContext={loadContext} />);
    await waitFor(() =>
      expect(screen.getByTestId('context-meter')).toHaveAttribute('data-level', 'ok')
    );
    expect(screen.getByTestId('context-meter-detail')).toBeInTheDocument();
    expect(screen.queryByTestId('context-meter-advice')).not.toBeInTheDocument();
    expect(screen.queryByTestId('context-meter-level')).not.toBeInTheDocument();
  });

  it('展示用量账本数字与历史 mini bar', async () => {
    const loadContext = vi.fn().mockResolvedValue(
      makeContext({
        usageRatio: 0.2,
        level: 'ok',
        recommendedAction: 'none',
        ledger: {
          turns: 3,
          inputTokens: 12300,
          outputTokens: 456,
          totalTokens: 12756,
          costUsd: 0.12,
          peakInputTokens: 5000,
          avgInputTokens: 4100,
          lastInputTokens: 5000,
          history: [
            {
              seq: 1,
              inputTokens: 4000,
              outputTokens: 200,
              totalTokens: 1200,
              costUsd: 0.04,
              durationMs: 800
            },
            {
              seq: 2,
              inputTokens: 1000,
              outputTokens: 100,
              totalTokens: 600,
              costUsd: 0.02,
              durationMs: 400
            }
          ]
        }
      })
    );
    render(<ContextMeter sessionId="sess-1" loadContext={loadContext} />);
    await screen.findByText('上下文 ≈ 12.3k / 16k · 估算');
    fireEvent.click(screen.getByTestId('context-meter'));

    const ledger = screen.getByTestId('context-ledger');
    expect(ledger).toHaveTextContent('回合 3');
    expect(ledger).toHaveTextContent('输入 12.3k');
    expect(ledger).toHaveTextContent('输出 456');
    expect(ledger).toHaveTextContent('累计费用 $0.12');
    expect(ledger).toHaveTextContent('峰值输入 5k');
    expect(ledger).toHaveTextContent('平均输入 4.1k');
    expect(screen.queryByTestId('context-ledger-empty')).not.toBeInTheDocument();

    const history = screen.getByTestId('context-ledger-history');
    const bars = within(history).getAllByTestId('context-ledger-history-item');
    expect(bars).toHaveLength(2);
    expect(bars[0]).toHaveStyle({ width: '100%' });
    expect(bars[1]).toHaveStyle({ width: '50%' });
    expect(bars[0]).toHaveAttribute('title', expect.stringContaining('1200'));
    expect(bars[1]).toHaveAttribute('title', expect.stringContaining('600'));
  });

  it('缺少 ledger 或 turns 为 0 时显示无账本文案', async () => {
    const loadContext = vi
      .fn()
      .mockResolvedValueOnce(makeContext({ usageRatio: 0.2, level: 'ok', ledger: undefined }))
      .mockResolvedValueOnce(
        makeContext({
          estimatedTokens: 2000,
          usageRatio: 0.125,
          level: 'ok',
          ledger: { turns: 0, history: [] }
        })
      );
    const { rerender } = render(<ContextMeter sessionId="sess-1" loadContext={loadContext} />);
    await screen.findByText('上下文 ≈ 12.3k / 16k · 估算');
    fireEvent.click(screen.getByTestId('context-meter'));
    expect(screen.getByTestId('context-ledger-empty')).toHaveTextContent(
      '暂无用量账本（等待首个回合上报 usage）'
    );
    expect(screen.queryByTestId('context-ledger')).not.toBeInTheDocument();

    rerender(<ContextMeter sessionId="sess-2" loadContext={loadContext} />);
    await waitFor(() =>
      expect(screen.getByTestId('context-meter')).toHaveTextContent('上下文 ≈ 2k / 16k · 估算')
    );
    expect(screen.getByTestId('context-meter-detail')).toBeInTheDocument();
    expect(screen.getByTestId('context-ledger-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('context-ledger')).not.toBeInTheDocument();
  });

  it('预算弹窗保存成功后重新拉取 context 并刷新预算', async () => {
    const loadContext = vi
      .fn()
      .mockResolvedValueOnce(makeContext({ budgetTokens: 16000, usageRatio: 0.2, level: 'ok' }))
      .mockResolvedValueOnce(
        makeContext({ budgetTokens: 32000, usageRatio: 0.1, level: 'ok', ledger: undefined })
      );
    render(<ContextMeter sessionId="sess-1" loadContext={loadContext} />);
    await screen.findByText('上下文 ≈ 12.3k / 16k · 估算');
    fireEvent.click(screen.getByTestId('context-meter'));
    fireEvent.click(screen.getByTestId('context-budget-open'));

    const modal = await screen.findByTestId('context-budget-modal');
    expect(modal).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('context-budget-tokens')).toHaveValue(32000));
    fireEvent.click(screen.getByTestId('context-budget-save'));
    await waitFor(() => expect(apiMocks.setContextSettings).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(loadContext).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('上下文 ≈ 12.3k / 32k · 估算')).toBeInTheDocument();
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
