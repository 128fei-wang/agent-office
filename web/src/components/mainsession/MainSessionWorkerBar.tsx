import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent
} from 'react';
import { api } from '../../api/client';
import type {
  AgentSessionWorkerGate,
  AgentSessionWorkerSummary,
  AgentSessionWorkersResponse,
  AgentSessionWorkerSummaryCounts
} from '../../api/types';
import {
  formatWorkerDuration,
  normalizeSessionWorkers,
  sortWorkers,
  truncateWorkerText,
  workerActionHint,
  workerCountItems,
  workerLatestActivity,
  workerNeedsYou,
  workerReviewReady,
  workerStatusLabel,
  workerTone
} from './workerUtils';
import './workerBar.css';

export interface MainSessionWorkerBarProps {
  sessionId: string;
  refreshKey?: number;
  pollMs?: number;
  onOpenWorker: (worker: AgentSessionWorkerSummary) => void;
  onOpenDispatch?: () => void;
  onOpenBoard?: (runId: string) => void;
  onChanged?: () => void;
}

interface WorkerSnapshot {
  sessionId: string;
  response: AgentSessionWorkersResponse;
}

const EMPTY_SUMMARY: AgentSessionWorkerSummaryCounts = {
  total: 0,
  active: 0,
  waiting: 0,
  review: 0,
  failed: 0,
  done: 0
};

type LoadMode = 'foreground' | 'background';

function extractErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message.trim()) return record.message.trim();
    if (typeof record.error === 'string' && record.error.trim()) return record.error.trim();
  }
  return '加载 Worker 失败，请重试';
}

function pickGate(worker: AgentSessionWorkerSummary): AgentSessionWorkerGate | null {
  if (worker.gates.length === 0) return null;
  const openGate = worker.gates.find((gate) => {
    const status = gate.status.trim().toLowerCase();
    return !status || status === 'open';
  });
  if (openGate) return openGate;
  return worker.openGateCount > 0 ? worker.gates[0] : null;
}

function isFailedWorker(worker: AgentSessionWorkerSummary): boolean {
  return worker.status.trim().toLowerCase() === 'failed';
}

function formatChangesSummary(worker: AgentSessionWorkerSummary): string {
  const fileCount = worker.changedFiles.length;
  const diffStat = worker.diffStat.trim();
  if (fileCount > 0 && diffStat) return `改动 ${fileCount} 个文件 · ${diffStat}`;
  if (fileCount > 0) return `改动 ${fileCount} 个文件`;
  if (diffStat) return `改动 ${diffStat}`;
  return '暂无改动';
}

export function MainSessionWorkerBar({
  sessionId,
  refreshKey = 0,
  pollMs = 3000,
  onOpenWorker,
  onOpenDispatch,
  onOpenBoard,
  onChanged
}: MainSessionWorkerBarProps): JSX.Element | null {
  const mountedRef = useRef(true);
  const sessionIdRef = useRef(sessionId);
  const loadSequenceRef = useRef(0);
  const [snapshot, setSnapshot] = useState<WorkerSnapshot | null>(null);
  const [loading, setLoading] = useState(() => Boolean(sessionId.trim()));
  const [error, setError] = useState('');
  const [collapsed, setCollapsed] = useState(false);

  sessionIdRef.current = sessionId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSequenceRef.current += 1;
    };
  }, []);

  const loadWorkers = useCallback(
    async (targetSessionId: string, mode: LoadMode): Promise<void> => {
      if (!targetSessionId || !mountedRef.current) return;
      const token = ++loadSequenceRef.current;
      if (mode === 'foreground') {
        setLoading(true);
        setError('');
      }

      const isCurrent = () =>
        mountedRef.current &&
        loadSequenceRef.current === token &&
        sessionIdRef.current === targetSessionId;

      try {
        const raw = await api.listAgentSessionWorkers(targetSessionId);
        if (!isCurrent()) return;
        const normalized = normalizeSessionWorkers(raw);
        if (!normalized) {
          setError('加载 Worker 返回格式异常，请重试');
          return;
        }
        if (normalized.ok === false) {
          setError(extractErrorMessage(raw));
          return;
        }
        setError('');
        setSnapshot({ sessionId: targetSessionId, response: normalized });
      } catch (loadError: unknown) {
        if (isCurrent()) setError(extractErrorMessage(loadError));
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!sessionId.trim()) {
      loadSequenceRef.current += 1;
      setLoading(false);
      setError('');
      return;
    }
    void loadWorkers(sessionId, 'foreground');
    return () => {
      loadSequenceRef.current += 1;
    };
  }, [loadWorkers, refreshKey, sessionId]);

  useEffect(() => {
    if (!sessionId.trim() || !Number.isFinite(pollMs) || pollMs <= 0) return;

    let timer: number | null = null;
    const clearTimer = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };
    const syncTimer = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
        clearTimer();
        return;
      }
      if (timer === null) {
        timer = window.setInterval(() => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
            void loadWorkers(sessionId, 'background');
          }
        }, pollMs);
      }
    };

    syncTimer();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', syncTimer);
    }
    return () => {
      clearTimer();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', syncTimer);
      }
    };
  }, [loadWorkers, pollMs, sessionId]);

  const response = snapshot && snapshot.sessionId === sessionId ? snapshot.response : null;
  const summary = response?.summary ?? EMPTY_SUMMARY;
  const normalizedError = error.trim();
  const showInitialLoading = !response && loading && !normalizedError;
  const hasSummaryWorkers = Boolean(response && response.summary.total > 0);
  const sortedWorkers = useMemo(() => (response ? sortWorkers(response.workers) : []), [response]);
  const countItems = useMemo(() => workerCountItems(summary), [summary]);

  if (!hasSummaryWorkers && !normalizedError && !showInitialLoading) return null;

  function activateWorker(worker: AgentSessionWorkerSummary): void {
    if (worker.dispatchId) {
      onOpenWorker(worker);
      return;
    }
    if (worker.runId && onOpenBoard) {
      onOpenBoard(worker.runId);
    }
  }

  function handleCardKeyDown(
    event: ReactKeyboardEvent<HTMLElement>,
    worker: AgentSessionWorkerSummary
  ): void {
    if (event.target !== event.currentTarget) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    activateWorker(worker);
  }

  function handleQuickAction(
    event: ReactMouseEvent<HTMLButtonElement>,
    worker: AgentSessionWorkerSummary
  ): void {
    event.stopPropagation();
    onOpenWorker(worker);
    onChanged?.();
    void loadWorkers(sessionId, 'background');
  }

  const summaryLabel = countItems.length
    ? `Worker 摘要：${countItems.map((item) => item.text).join('，')}`
    : 'Worker 摘要';

  return (
    <section
      className="ao-worker-bar"
      aria-label="主会话 Worker"
      aria-busy={loading || undefined}
      data-testid="main-session-worker-bar"
    >
      <header className="ao-worker-bar-header">
        <div className="ao-worker-bar-heading">
          <h2 className="ao-worker-bar-title">Worker</h2>
          <div
            className="ao-worker-bar-summary"
            aria-label={summaryLabel}
            data-testid="main-session-worker-summary"
          >
            {countItems.map((item) => (
              <span key={item.key} className="ao-worker-bar-chip" data-tone={item.tone}>
                {item.text}
              </span>
            ))}
          </div>
          {loading && response && !normalizedError ? (
            <span className="ao-worker-bar-syncing" role="status">
              刷新中…
            </span>
          ) : null}
        </div>
        <div className="ao-worker-bar-actions">
          {onOpenDispatch ? (
            <button
              type="button"
              className="ao-worker-bar-button"
              data-variant="primary"
              data-testid="main-session-worker-dispatch-open"
              onClick={onOpenDispatch}
            >
              派 Worker
            </button>
          ) : null}
          <button
            type="button"
            className="ao-worker-bar-button"
            aria-expanded={!collapsed}
            data-testid="main-session-worker-collapse"
            onClick={() => setCollapsed((current) => !current)}
          >
            {collapsed ? '展开' : '折叠'}
          </button>
        </div>
      </header>

      {normalizedError ? (
        <div className="ao-worker-bar-error" role="alert" data-testid="main-session-worker-error">
          <span className="ao-worker-bar-error-text">{normalizedError}</span>
          <button
            type="button"
            className="ao-worker-bar-button"
            disabled={loading}
            aria-busy={loading || undefined}
            data-testid="main-session-worker-retry"
            onClick={() => void loadWorkers(sessionId, 'foreground')}
          >
            重试
          </button>
        </div>
      ) : null}

      {showInitialLoading ? (
        <div
          className="ao-worker-bar-loading"
          role="status"
          aria-busy="true"
          data-testid="main-session-worker-loading"
        >
          <span className="ao-worker-bar-loading-dot" aria-hidden="true" />
          <span>正在加载 Worker…</span>
        </div>
      ) : null}

      {!collapsed && sortedWorkers.length > 0 ? (
        <div className="ao-worker-bar-cards">
          {sortedWorkers.map((worker, index) => {
            const workerKey = worker.dispatchId || worker.taskId;
            const attention = workerNeedsYou(worker);
            const review = workerReviewReady(worker);
            const tone = workerTone(worker);
            const gate = attention ? pickGate(worker) : null;
            const activity = workerLatestActivity(worker);
            const failed = isFailedWorker(worker);
            const canActivate = Boolean(worker.dispatchId || (worker.runId && onOpenBoard));

            return (
              <article
                key={`${workerKey}-${index}`}
                className="ao-worker-card"
                role="button"
                tabIndex={0}
                aria-label={`${worker.agentName || 'Worker'}：${worker.title || '未命名任务'}（${workerStatusLabel(worker.status)}）`}
                aria-disabled={!canActivate || undefined}
                title={workerActionHint(worker)}
                data-testid={`worker-card-${workerKey}`}
                data-worker-status={worker.status}
                data-attention={attention ? 'true' : undefined}
                data-tone={tone}
                onClick={() => activateWorker(worker)}
                onKeyDown={(event) => handleCardKeyDown(event, worker)}
              >
                <div className="ao-worker-card-head">
                  <div className="ao-worker-card-identity">
                    <span className="ao-worker-card-agent">{worker.agentName || 'Worker'}</span>
                    <strong className="ao-worker-card-title">{worker.title || '未命名任务'}</strong>
                  </div>
                  <span
                    className="ao-worker-bar-status ao-worker-card-status"
                    data-tone={tone}
                    data-testid={`worker-card-status-${workerKey}`}
                  >
                    {workerStatusLabel(worker.status)}
                  </span>
                </div>

                <div className="ao-worker-card-activity">
                  <span className="ao-worker-card-activity-label">最近活动</span>
                  <span
                    className="ao-worker-card-activity-text"
                    data-testid={`worker-card-tool-${workerKey}`}
                  >
                    {activity || '暂无活动'}
                  </span>
                </div>

                {gate ? (
                  <div className="ao-worker-card-gate">
                    <span
                      className="ao-worker-card-gate-question"
                      data-testid={`worker-card-gate-${workerKey}`}
                    >
                      {truncateWorkerText(gate.question || 'Worker 正在等待你的回答', 90)}
                    </span>
                    <button
                      type="button"
                      className="ao-worker-card-action"
                      data-tone="waiting"
                      data-testid={`worker-card-answer-${workerKey}`}
                      onClick={(event) => handleQuickAction(event, worker)}
                    >
                      回答
                    </button>
                  </div>
                ) : null}

                <div className="ao-worker-card-foot">
                  <span
                    className="ao-worker-card-changes"
                    data-testid={`worker-card-changes-${workerKey}`}
                  >
                    {formatChangesSummary(worker)}
                  </span>
                  <div className="ao-worker-card-foot-end">
                    <span className="ao-worker-card-duration">
                      {`耗时 ${formatWorkerDuration(worker.elapsedMs)}`}
                    </span>
                    {review ? (
                      <button
                        type="button"
                        className="ao-worker-card-action"
                        data-tone="review"
                        data-testid={`worker-card-review-${workerKey}`}
                        onClick={(event) => handleQuickAction(event, worker)}
                      >
                        验收
                      </button>
                    ) : null}
                  </div>
                </div>

                {failed ? (
                  <div
                    className="ao-worker-card-error"
                    data-testid={`worker-card-error-${workerKey}`}
                  >
                    <span className="ao-worker-card-error-label">失败原因</span>
                    <span className="ao-worker-card-error-text">
                      {truncateWorkerText(worker.error || '未提供错误信息', 100)}
                    </span>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
