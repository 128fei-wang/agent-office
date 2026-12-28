import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentContextLedger, AgentContextLedgerTurn } from '../../api/types';
import type { SessionContextView } from './quickAskUtils';
import { ContextBudgetModal } from './ContextBudgetModal';
import {
  contextSourceLabel,
  formatCostUsd,
  formatDurationMs,
  formatTokens,
  formatUsagePercent,
  quickAskErrorMessage
} from './quickAskUtils';
import './quickAsk.css';

type ContextLevel = 'ok' | 'warn' | 'critical';
type RecommendedAction = 'none' | 'consider_handoff' | 'handoff_now';

export interface ContextMeterContext extends SessionContextView {
  level?: ContextLevel;
  warnRatio?: number;
  criticalRatio?: number;
  recommendedAction?: RecommendedAction;
  ledger?: AgentContextLedger | null;
}

interface NormalizedContext extends SessionContextView {
  level: ContextLevel;
  warnRatio: number;
  criticalRatio: number;
  recommendedAction: RecommendedAction;
  ledger: AgentContextLedger | null;
}

export interface ContextMeterProps {
  sessionId: string;
  loadContext: (sessionId: string) => Promise<ContextMeterContext>;
  onOpenHandoff?: () => void;
  refreshKey?: number;
}

const DEFAULT_WARN_RATIO = 0.7;
const DEFAULT_CRITICAL_RATIO = 0.9;

function toFiniteNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function toOptionalNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function normalizeLedgerTurn(value: unknown, index: number): AgentContextLedgerTurn | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const input = toOptionalNumber(row.inputTokens);
  const output = toOptionalNumber(row.outputTokens);
  const totalRaw = toOptionalNumber(row.totalTokens);
  const total =
    totalRaw !== null ? Math.max(0, totalRaw) : Math.max(0, input ?? 0) + Math.max(0, output ?? 0);
  const seq = toOptionalNumber(row.seq);
  return {
    seq: seq !== null ? Math.trunc(seq) : index + 1,
    inputTokens: input !== null ? Math.max(0, input) : null,
    outputTokens: output !== null ? Math.max(0, output) : null,
    totalTokens: total,
    costUsd: toOptionalNumber(row.costUsd),
    durationMs: toOptionalNumber(row.durationMs)
  };
}

function normalizeLedger(value: unknown): AgentContextLedger | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const historyRaw = Array.isArray(row.history) ? row.history : [];
  const history = historyRaw
    .map(normalizeLedgerTurn)
    .filter((turn): turn is AgentContextLedgerTurn => turn !== null);
  return {
    turns: Math.max(0, Math.trunc(toFiniteNumber(row.turns, 0))),
    inputTokens: Math.max(0, toFiniteNumber(row.inputTokens, 0)),
    outputTokens: Math.max(0, toFiniteNumber(row.outputTokens, 0)),
    totalTokens: Math.max(0, toFiniteNumber(row.totalTokens, 0)),
    costUsd: Math.max(0, toFiniteNumber(row.costUsd, 0)),
    peakInputTokens: Math.max(0, toFiniteNumber(row.peakInputTokens, 0)),
    avgInputTokens: Math.max(0, toFiniteNumber(row.avgInputTokens, 0)),
    lastInputTokens: Math.max(0, toFiniteNumber(row.lastInputTokens, 0)),
    history
  };
}

function deriveLevel(ratio: number, warnRatio: number, criticalRatio: number): ContextLevel {
  if (ratio >= criticalRatio) return 'critical';
  if (ratio >= warnRatio) return 'warn';
  return 'ok';
}

function deriveAction(level: ContextLevel): RecommendedAction {
  if (level === 'critical') return 'handoff_now';
  if (level === 'warn') return 'consider_handoff';
  return 'none';
}

function normalizeContext(input: ContextMeterContext | SessionContextView): NormalizedContext {
  const raw: Record<string, unknown> =
    input && typeof input === 'object' ? (input as unknown as Record<string, unknown>) : {};
  const estimatedTokens = Math.max(0, toFiniteNumber(raw.estimatedTokens, 0));
  const budgetTokens = Math.max(0, toFiniteNumber(raw.budgetTokens, 0));
  const fallbackRatio = budgetTokens > 0 ? estimatedTokens / budgetTokens : 0;
  const usageRatio = Math.max(0, toFiniteNumber(raw.usageRatio, fallbackRatio));
  const source = raw.source === 'provider' ? 'provider' : 'estimate';
  const lastTurn =
    raw.lastTurn && typeof raw.lastTurn === 'object'
      ? (raw.lastTurn as SessionContextView['lastTurn'])
      : null;

  let warnRatio = toFiniteNumber(raw.warnRatio, DEFAULT_WARN_RATIO);
  if (warnRatio <= 0 || warnRatio > 1) warnRatio = DEFAULT_WARN_RATIO;
  let criticalRatio = toFiniteNumber(raw.criticalRatio, DEFAULT_CRITICAL_RATIO);
  if (criticalRatio <= 0 || criticalRatio > 1) criticalRatio = DEFAULT_CRITICAL_RATIO;
  if (criticalRatio <= warnRatio) criticalRatio = Math.min(1, warnRatio + 0.05);

  const rawLevel = raw.level;
  const level: ContextLevel =
    rawLevel === 'ok' || rawLevel === 'warn' || rawLevel === 'critical'
      ? rawLevel
      : deriveLevel(usageRatio, warnRatio, criticalRatio);

  const rawAction = raw.recommendedAction;
  const recommendedAction: RecommendedAction =
    rawAction === 'none' || rawAction === 'consider_handoff' || rawAction === 'handoff_now'
      ? rawAction
      : deriveAction(level);

  return {
    estimatedTokens,
    budgetTokens,
    usageRatio,
    source,
    lastTurn,
    eventCount: Math.max(0, toFiniteNumber(raw.eventCount, 0)),
    scannedEvents: Math.max(0, toFiniteNumber(raw.scannedEvents, 0)),
    level,
    warnRatio,
    criticalRatio,
    recommendedAction,
    ledger: normalizeLedger(raw.ledger)
  };
}

function levelLabel(level: ContextLevel): string {
  if (level === 'critical') return '上下文接近上限';
  if (level === 'warn') return '上下文偏高';
  return '';
}

function adviceText(tone: 'warn' | 'critical'): string {
  return tone === 'critical' ? '上下文接近上限，建议立即交接' : '上下文偏高，建议准备交接';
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

  const [context, setContext] = useState<NormalizedContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [detailOpen, setDetailOpen] = useState(false);
  const [budgetOpen, setBudgetOpen] = useState(false);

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

  const currentLevel = ready && context ? context.level : null;
  const levelText = currentLevel ? levelLabel(currentLevel) : '';
  const showAdvice =
    ready &&
    context !== null &&
    (context.recommendedAction !== 'none' ||
      context.level === 'warn' ||
      context.level === 'critical');
  const adviceTone: 'warn' | 'critical' =
    context && (context.level === 'critical' || context.recommendedAction === 'handoff_now')
      ? 'critical'
      : 'warn';
  const ledger = context?.ledger ?? null;
  const ledgerTurns = ledger ? Math.max(0, Math.trunc(ledger.turns ?? 0)) : 0;
  const ledgerHistory = ledger?.history ?? [];
  const ledgerMaxTotal = ledgerHistory.reduce(
    (max, turn) => Math.max(max, Math.max(0, turn.totalTokens ?? 0)),
    0
  );

  return (
    <div className="ao-context-meter" ref={rootRef}>
      <button
        type="button"
        className={`ao-context-meter__button${error ? ' is-error' : ''}`}
        data-testid="context-meter"
        data-level={currentLevel ?? undefined}
        aria-haspopup="true"
        aria-expanded={detailOpen}
        aria-busy={loading || undefined}
        onClick={() => setDetailOpen((current) => !current)}
      >
        <span className="ao-context-meter__text">{capsuleText}</span>
        {ready && levelText ? (
          <span
            className={`ao-context-meter__level is-${currentLevel}`}
            data-testid="context-meter-level"
          >
            {levelText}
          </span>
        ) : null}
        {ready && context ? (
          <span className="ao-context-meter__bar" aria-hidden="true">
            <span
              className="ao-context-meter__fill"
              data-level={context.level}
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
            <>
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

              {ledger && ledgerTurns > 0 ? (
                <div className="ao-context-meter__ledger" data-testid="context-ledger">
                  <div className="ao-context-meter__ledger-line">
                    回合 {ledgerTurns} · 输入 {formatTokens(ledger.inputTokens ?? 0)} · 输出{' '}
                    {formatTokens(ledger.outputTokens ?? 0)} · 累计费用{' '}
                    {formatCostUsd(ledger.costUsd ?? 0)}
                  </div>
                  <div className="ao-context-meter__ledger-line">
                    峰值输入 {formatTokens(ledger.peakInputTokens ?? 0)} · 平均输入{' '}
                    {formatTokens(ledger.avgInputTokens ?? 0)}
                  </div>
                  {ledgerHistory.length > 0 ? (
                    <div
                      className="ao-context-meter__ledger-history"
                      data-testid="context-ledger-history"
                    >
                      {ledgerHistory.map((turn, index) => {
                        const total = Math.max(0, turn.totalTokens ?? 0);
                        const width =
                          ledgerMaxTotal > 0
                            ? Math.max(0, Math.min(100, Math.round((total / ledgerMaxTotal) * 100)))
                            : 0;
                        const seq = turn.seq ?? index + 1;
                        const title = `第 ${seq} 回合 · ${formatTokens(total)}（${Math.round(
                          total
                        )} tokens）`;
                        return (
                          <span key={`${seq}-${index}`} className="ao-context-meter__ledger-track">
                            <span
                              className="ao-context-meter__ledger-bar"
                              data-testid="context-ledger-history-item"
                              title={title}
                              style={{ width: `${width}%` }}
                            />
                          </span>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="ao-context-meter__status" data-testid="context-ledger-empty">
                  暂无用量账本（等待首个回合上报 usage）
                </p>
              )}

              {showAdvice ? (
                <div
                  className={`ao-context-meter__advice is-${adviceTone}`}
                  data-testid="context-meter-advice"
                  role="status"
                >
                  <span className="ao-context-meter__advice-text">{adviceText(adviceTone)}</span>
                  <button
                    type="button"
                    className="ao-context-meter__action is-primary"
                    data-testid="context-meter-handoff-cta"
                    onClick={handleOpenHandoff}
                  >
                    立即交接
                  </button>
                </div>
              ) : null}
            </>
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
              className="ao-context-meter__action"
              data-testid="context-budget-open"
              onClick={() => {
                setDetailOpen(false);
                setBudgetOpen(true);
              }}
            >
              预算设置
            </button>
            <button
              type="button"
              className={`ao-context-meter__action is-primary${
                showAdvice ? ' is-highlighted' : ''
              }`}
              data-testid="context-meter-handoff"
              onClick={handleOpenHandoff}
            >
              生成交接
            </button>
          </div>
        </div>
      ) : null}

      <ContextBudgetModal
        open={budgetOpen}
        onClose={() => setBudgetOpen(false)}
        onSaved={() => {
          setBudgetOpen(false);
          void load(sessionId);
        }}
      />
    </div>
  );
}
