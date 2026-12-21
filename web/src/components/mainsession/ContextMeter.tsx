import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionContextView } from './quickAskUtils';
import {
  contextSourceLabel,
  formatCostUsd,
  formatDurationMs,
  formatTokens,
  formatUsagePercent,
  quickAskErrorMessage
} from './quickAskUtils';
import './quickAsk.css';

export interface ContextMeterProps {
  sessionId: string;
  loadContext: (sessionId: string) => Promise<SessionContextView>;
  onOpenHandoff?: () => void;
  refreshKey?: number;
}

function toFiniteNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function normalizeContext(input: SessionContextView): SessionContextView {
  const raw: Partial<SessionContextView> = input && typeof input === 'object' ? input : {};
  const estimatedTokens = Math.max(0, toFiniteNumber(raw.estimatedTokens, 0));
  const budgetTokens = Math.max(0, toFiniteNumber(raw.budgetTokens, 0));
  const fallbackRatio = budgetTokens > 0 ? estimatedTokens / budgetTokens : 0;
  const usageRatio = Math.max(0, toFiniteNumber(raw.usageRatio, fallbackRatio));
  const source = raw.source === 'provider' ? 'provider' : 'estimate';
  const lastTurn = raw.lastTurn && typeof raw.lastTurn === 'object' ? (raw.lastTurn ?? null) : null;
  return {
    estimatedTokens,
    budgetTokens,
    usageRatio,
    source,
    lastTurn,
    eventCount: Math.max(0, toFiniteNumber(raw.eventCount, 0)),
    scannedEvents: Math.max(0, toFiniteNumber(raw.scannedEvents, 0))
  };
}

function usageLevel(ratio: number): 'normal' | 'warn' | 'danger' {
  if (ratio >= 0.9) return 'danger';
  if (ratio >= 0.75) return 'warn';
  return 'normal';
}

export function ContextMeter({
  sessionId,
  loadContext,
  onOpenHandoff,
  refreshKey
}: ContextMeterProps): JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null);
  const loadContextRef = useRef(loadContext);
  const onOpenHandoffRef = useRef(onOpenHandoff);
  const mountedRef = useRef(true);
  const sequenceRef = useRef(0);

  loadContextRef.current = loadContext;
  onOpenHandoffRef.current = onOpenHandoff;

  const [context, setContext] = useState<SessionContextView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [detailOpen, setDetailOpen] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sequenceRef.current += 1;
    };
  }, []);

  const load = useCallback(async (targetSessionId: string): Promise<void> => {
    const seq = ++sequenceRef.current;
    setLoading(true);
    setError('');
    setContext(null);
    try {
      const result = await loadContextRef.current(targetSessionId);
      if (!mountedRef.current || seq !== sequenceRef.current) return;
      setContext(normalizeContext(result));
    } catch (err) {
      if (!mountedRef.current || seq !== sequenceRef.current) return;
      setContext(null);
      setError(quickAskErrorMessage(err, '上下文加载失败，请重试'));
    } finally {
      if (mountedRef.current && seq === sequenceRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void load(sessionId);
    return () => {
      sequenceRef.current += 1;
    };
  }, [load, sessionId, refreshKey]);

  useEffect(() => {
    if (!detailOpen) return;

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setDetailOpen(false);
    }

    function handleOutside(event: Event): void {
      const root = rootRef.current;
      const target = event.target;
      if (root && target instanceof Node && root.contains(target)) return;
      setDetailOpen(false);
    }

    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handleOutside);
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('click', handleOutside);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handleOutside);
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('click', handleOutside);
    };
  }, [detailOpen]);

  function handleOpenHandoff(): void {
    setDetailOpen(false);
    onOpenHandoffRef.current?.();
  }

  const ready = !loading && !error && context !== null;
  const capsuleText = loading
    ? '上下文 …'
    : error
      ? '上下文 ?'
      : context
        ? `上下文 ≈ ${formatTokens(context.estimatedTokens)} / ${formatTokens(
            context.budgetTokens
          )} · ${contextSourceLabel(context.source)}`
        : '上下文 ?';

  const progressPercent = context
    ? Math.min(100, Math.max(0, Math.round(context.usageRatio * 100)))
    : 0;
  const costText = context?.lastTurn ? formatCostUsd(context.lastTurn.costUsd) : '';
  const durationText = context?.lastTurn ? formatDurationMs(context.lastTurn.durationMs) : '';

  return (
    <div className="ao-context-meter" ref={rootRef}>
      <button
        type="button"
        className={`ao-context-meter__button${error ? ' is-error' : ''}`}
        data-testid="context-meter"
        aria-haspopup="true"
        aria-expanded={detailOpen}
        aria-busy={loading || undefined}
        onClick={() => setDetailOpen((current) => !current)}
      >
        <span className="ao-context-meter__text">{capsuleText}</span>
        {ready && context ? (
          <span className="ao-context-meter__bar" aria-hidden="true">
            <span
              className="ao-context-meter__fill"
              data-level={usageLevel(context.usageRatio)}
              style={{ width: `${progressPercent}%` }}
            />
          </span>
        ) : null}
      </button>

      {detailOpen ? (
        <div
          className="ao-context-meter__detail"
          data-testid="context-meter-detail"
          role="region"
          aria-label="上下文详情"
        >
          <div className="ao-context-meter__detail-head">
            <h3 className="ao-context-meter__detail-title">上下文详情</h3>
            {ready && context ? (
              <span className="ao-context-meter__badge">{contextSourceLabel(context.source)}</span>
            ) : null}
          </div>

          {loading ? (
            <p className="ao-context-meter__status" role="status">
              正在读取上下文…
            </p>
          ) : null}

          {!loading && error ? (
            <div className="ao-context-meter__error" role="alert">
              <p>{error}</p>
              <button
                type="button"
                className="ao-context-meter__action"
                data-testid="context-meter-retry"
                onClick={() => void load(sessionId)}
              >
                重试
              </button>
            </div>
          ) : null}

          {!loading && !error && context ? (
            <div className="ao-context-meter__rows">
              <div className="ao-context-meter__row">
                <span className="ao-context-meter__label">估算占用</span>
                <span className="ao-context-meter__value">
                  {formatTokens(context.estimatedTokens)}
                  <span className="ao-context-meter__exact">
                    （{Math.round(context.estimatedTokens)} tokens）
                  </span>
                </span>
              </div>
              <div className="ao-context-meter__row">
                <span className="ao-context-meter__label">上下文预算</span>
                <span className="ao-context-meter__value">
                  {formatTokens(context.budgetTokens)}
                  <span className="ao-context-meter__exact">
                    （{Math.round(context.budgetTokens)} tokens）
                  </span>
                </span>
              </div>
              <div className="ao-context-meter__row">
                <span className="ao-context-meter__label">使用占比</span>
                <span className="ao-context-meter__value">
                  {formatUsagePercent(context.usageRatio)}
                </span>
              </div>
              <div className="ao-context-meter__row">
                <span className="ao-context-meter__label">数据来源</span>
                <span className="ao-context-meter__value">
                  {contextSourceLabel(context.source)}
                </span>
              </div>
              <div className="ao-context-meter__row">
                <span className="ao-context-meter__label">事件统计</span>
                <span className="ao-context-meter__value">
                  {Math.round(context.eventCount)} 条（已扫描 {Math.round(context.scannedEvents)}{' '}
                  条）
                </span>
              </div>
              {costText ? (
                <div className="ao-context-meter__row">
                  <span className="ao-context-meter__label">最近一轮费用</span>
                  <span className="ao-context-meter__value">{costText}</span>
                </div>
              ) : null}
              {durationText ? (
                <div className="ao-context-meter__row">
                  <span className="ao-context-meter__label">最近一轮耗时</span>
                  <span className="ao-context-meter__value">{durationText}</span>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="ao-context-meter__actions">
            <button
              type="button"
              className="ao-context-meter__action"
              data-testid="context-meter-refresh"
              aria-busy={loading || undefined}
              onClick={() => void load(sessionId)}
            >
              刷新
            </button>
            <button
              type="button"
              className="ao-context-meter__action is-primary"
              data-testid="context-meter-handoff"
              onClick={handleOpenHandoff}
            >
              生成交接
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
