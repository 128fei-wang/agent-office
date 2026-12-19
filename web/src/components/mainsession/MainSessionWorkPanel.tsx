import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent
} from 'react';
import type { AgentSessionWorkResponse } from '../../api/types';
import { statusLabel } from '../../utils/format';
import { formatRelativeOrLocalTime } from './sessionUtils';
import { activityKindLabel, activityTone, normalizeSessionWork } from './sessionWorkUtils';
import './workPanel.css';

export interface MainSessionWorkPanelProps {
  open: boolean;
  sessionId: string;
  work: AgentSessionWorkResponse | null;
  loading?: boolean;
  error?: string | null;
  onClose: () => void;
  onRetry: () => void;
  onOpenRun: (runId: string) => void;
  onCreateRun?: () => void;
}

const EMPTY_SUMMARY = {
  activeRuns: 0,
  activeWorkers: 0,
  waitingGates: 0,
  failedWorkers: 0
};

function isToolActivityKind(kind: string): boolean {
  const normalized = kind
    .trim()
    .toLowerCase()
    .replace(/[\s./-]+/g, '_');
  return (
    normalized === 'tool' ||
    normalized === 'tool_call' ||
    normalized === 'tool_use' ||
    normalized === 'tool_result' ||
    normalized === 'worker_tool' ||
    normalized.endsWith('_tool') ||
    normalized.startsWith('tool_')
  );
}

function displayTime(value: string): string {
  return formatRelativeOrLocalTime(value) || value;
}

export function MainSessionWorkPanel({
  open,
  sessionId,
  work,
  loading = false,
  error = null,
  onClose,
  onRetry,
  onOpenRun,
  onCreateRun
}: MainSessionWorkPanelProps): JSX.Element | null {
  const baseId = useId();
  const headingId = `${baseId}-heading`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);
  const onCloseRef = useRef(onClose);
  const [lastSnapshot, setLastSnapshot] = useState<{
    sessionId: string;
    work: AgentSessionWorkResponse;
  } | null>(null);
  const [expandedActivityIds, setExpandedActivityIds] = useState<Set<string>>(() => new Set());

  onCloseRef.current = onClose;

  const normalizedPropWork = useMemo(() => (work ? normalizeSessionWork(work) : null), [work]);
  const usablePropWork = useMemo(() => {
    if (!normalizedPropWork || !normalizedPropWork.ok) return null;
    if (normalizedPropWork.sessionId && normalizedPropWork.sessionId !== sessionId) return null;
    return normalizedPropWork;
  }, [normalizedPropWork, sessionId]);

  useEffect(() => {
    if (!sessionId) {
      setLastSnapshot(null);
      return;
    }
    if (usablePropWork) {
      setLastSnapshot((current) => {
        if (current && current.sessionId === sessionId && current.work === usablePropWork) {
          return current;
        }
        return { sessionId, work: usablePropWork };
      });
      return;
    }
    setLastSnapshot((current) => (current && current.sessionId === sessionId ? current : null));
  }, [sessionId, usablePropWork]);

  useEffect(() => {
    setExpandedActivityIds(new Set());
  }, [sessionId]);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      closeButtonRef.current?.focus();
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.key !== 'Escape') return;
      event.preventDefault();
      onCloseRef.current();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  if (!open) return null;

  const currentSnapshot =
    lastSnapshot && lastSnapshot.sessionId === sessionId ? lastSnapshot.work : null;
  const displayWork = usablePropWork ?? currentSnapshot;
  const runs = displayWork?.runs ?? [];
  const activities = displayWork?.activity ?? [];
  const summary = displayWork?.summary ?? EMPTY_SUMMARY;
  const normalizedError = typeof error === 'string' ? error.trim() : '';
  const failedResponseMessage =
    normalizedPropWork && !normalizedPropWork.ok ? '加载任务与活动失败，请重试' : '';
  const errorText = loading ? '' : normalizedError || failedResponseMessage;
  const initialLoading = loading && !displayWork;
  const initialError = Boolean(errorText) && !displayWork;
  const empty = !initialLoading && !initialError && runs.length === 0 && activities.length === 0;

  function handleLayerClick(event: ReactMouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget) onClose();
  }

  function toggleActivity(activityKey: string) {
    setExpandedActivityIds((current) => {
      const next = new Set(current);
      if (next.has(activityKey)) next.delete(activityKey);
      else next.add(activityKey);
      return next;
    });
  }

  function renderRetryButton() {
    return (
      <button
        type="button"
        className="ao-work-panel-button ao-work-panel-button-primary"
        disabled={loading}
        aria-busy={loading || undefined}
        data-testid="main-session-work-retry"
        onClick={onRetry}
      >
        重试
      </button>
    );
  }

  return (
    <div className="ao-work-panel-layer" onClick={handleLayerClick}>
      <aside
        className="ao-work-panel"
        role="dialog"
        aria-labelledby={headingId}
        aria-busy={loading || undefined}
        data-testid="main-session-work-panel"
        tabIndex={-1}
      >
        <header className="ao-work-panel-header">
          <div className="ao-work-panel-title-row">
            <h2 id={headingId} className="ao-work-panel-title">
              任务与活动
            </h2>
            <button
              ref={closeButtonRef}
              type="button"
              className="ao-work-panel-close"
              aria-label="关闭任务与活动"
              title="关闭任务与活动"
              data-testid="main-session-work-close"
              onClick={onClose}
            >
              关闭
            </button>
          </div>
          <div
            className="ao-work-panel-summary"
            aria-label={`运行中 ${summary.activeRuns}，待处理 ${summary.waitingGates}，失败 ${summary.failedWorkers}，活跃 Worker ${summary.activeWorkers}`}
            data-testid="main-session-work-summary"
          >
            <span
              className="ao-work-panel-chip"
              data-tone="active"
              title={`活跃 Worker ${summary.activeWorkers}`}
            >
              {`运行中 ${summary.activeRuns}`}
            </span>
            <span className="ao-work-panel-chip" data-tone="waiting">
              {`待处理 ${summary.waitingGates}`}
            </span>
            <span className="ao-work-panel-chip" data-tone="failed">
              {`失败 ${summary.failedWorkers}`}
            </span>
          </div>
        </header>

        <div className="ao-work-panel-body">
          {initialLoading ? (
            <div
              className="ao-work-panel-state"
              role="status"
              aria-busy="true"
              data-testid="main-session-work-loading"
            >
              <span className="ao-work-panel-spinner" aria-hidden="true" />
              <span>正在加载任务与活动…</span>
            </div>
          ) : null}

          {initialError ? (
            <div
              className="ao-work-panel-state ao-work-panel-state-error"
              role="alert"
              data-testid="main-session-work-error"
            >
              <strong>无法加载任务与活动</strong>
              <p>{errorText}</p>
              {renderRetryButton()}
            </div>
          ) : null}

          {!initialLoading && !initialError && loading && displayWork ? (
            <div
              className="ao-work-panel-inline-status"
              role="status"
              aria-busy="true"
              data-testid="main-session-work-refreshing"
            >
              <span className="ao-work-panel-spinner" aria-hidden="true" />
              <span>正在刷新任务与活动…</span>
            </div>
          ) : null}

          {!loading && errorText && displayWork ? (
            <div
              className="ao-work-panel-banner"
              role="alert"
              data-testid="main-session-work-error"
            >
              <span>{errorText}</span>
              {renderRetryButton()}
            </div>
          ) : null}

          {empty ? (
            <div className="ao-work-panel-empty" data-testid="main-session-work-empty">
              <strong>暂无绑定的任务与活动</strong>
              <p>当前主会话尚未关联 Run</p>
            </div>
          ) : null}

          {!initialLoading && !initialError && !empty ? (
            <>
              <section className="ao-work-panel-section" aria-labelledby={`${baseId}-runs-heading`}>
                <div className="ao-work-panel-section-head">
                  <h3 id={`${baseId}-runs-heading`} className="ao-work-panel-section-title">
                    绑定的 Run
                  </h3>
                  <span className="ao-work-panel-section-count">{`${runs.length} 个`}</span>
                </div>
                {runs.length > 0 ? (
                  <ul className="ao-work-panel-run-list">
                    {runs.map((run) => (
                      <li key={run.id} className="ao-work-panel-run">
                        <button
                          type="button"
                          className="ao-work-panel-run-main"
                          data-testid={`main-session-work-run-${run.id}`}
                          onClick={() => onOpenRun(run.id)}
                        >
                          <span className="ao-work-panel-run-head">
                            <span className="ao-work-panel-run-objective">
                              {run.objective || '未命名 Run'}
                            </span>
                            <span
                              className="ao-work-panel-status"
                              data-tone={activityTone(run.status)}
                            >
                              {statusLabel(run.status)}
                            </span>
                          </span>
                          <span className="ao-work-panel-run-meta">
                            <span className="ao-work-panel-meta-item">
                              {`Task 完成 ${run.taskCount}`}
                            </span>
                            <span className="ao-work-panel-meta-item">
                              {`活跃 Worker ${run.activeCount}`}
                            </span>
                            <span className="ao-work-panel-meta-item">
                              {`待验收 ${run.reviewCount}`}
                            </span>
                          </span>
                        </button>
                        <div className="ao-work-panel-run-footer">
                          {run.updatedAt ? (
                            <time
                              className="ao-work-panel-time"
                              dateTime={run.updatedAt}
                              title={run.updatedAt}
                            >
                              {displayTime(run.updatedAt)}
                            </time>
                          ) : (
                            <span className="ao-work-panel-run-footer-spacer" aria-hidden="true" />
                          )}
                          <button
                            type="button"
                            className="ao-work-panel-button"
                            data-testid={`main-session-work-open-run-${run.id}`}
                            onClick={() => onOpenRun(run.id)}
                          >
                            在任务板打开
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="ao-work-panel-section-empty">暂无绑定的 Run</div>
                )}
              </section>

              <section
                className="ao-work-panel-section"
                aria-labelledby={`${baseId}-activity-heading`}
              >
                <div className="ao-work-panel-section-head">
                  <h3 id={`${baseId}-activity-heading`} className="ao-work-panel-section-title">
                    最近活动
                  </h3>
                  <span className="ao-work-panel-section-count">{`${activities.length} 条`}</span>
                </div>
                {activities.length > 0 ? (
                  <ol className="ao-work-panel-activity-list">
                    {activities.map((activity, index) => {
                      const activityKey = `${activity.id}:${index}`;
                      const kindLabel = activityKindLabel(activity.kind);
                      const canExpand =
                        isToolActivityKind(activity.kind) && Boolean(activity.detail);
                      const expanded = canExpand && expandedActivityIds.has(activityKey);
                      const tone = activityTone(activity.status || activity.kind);
                      const statusText = activity.status ? statusLabel(activity.status) : '';
                      const runId = activity.runId;
                      const detailId = `${baseId}-activity-detail-${index}`;
                      const content = (
                        <>
                          <span className="ao-work-panel-activity-head">
                            <span
                              className="ao-work-panel-dot"
                              data-tone={tone}
                              aria-hidden="true"
                            />
                            <span className="ao-work-panel-kind">{kindLabel}</span>
                            {activity.label ? (
                              <span className="ao-work-panel-activity-label">{activity.label}</span>
                            ) : null}
                            {activity.at ? (
                              <time
                                className="ao-work-panel-time"
                                dateTime={activity.at}
                                title={activity.at}
                              >
                                {displayTime(activity.at)}
                              </time>
                            ) : null}
                          </span>
                          {statusText ? (
                            <span className="ao-work-panel-activity-meta">{statusText}</span>
                          ) : null}
                          {expanded ? (
                            <span id={detailId} className="ao-work-panel-activity-detail">
                              {activity.detail}
                            </span>
                          ) : null}
                        </>
                      );

                      return (
                        <li key={activityKey} className="ao-work-panel-activity" data-tone={tone}>
                          {canExpand ? (
                            <button
                              type="button"
                              className="ao-work-panel-activity-main ao-work-panel-activity-main-interactive"
                              aria-expanded={expanded}
                              aria-controls={detailId}
                              title={expanded ? '收起详情' : '展开详情'}
                              data-testid={`main-session-work-activity-${activity.id}`}
                              onClick={() => toggleActivity(activityKey)}
                            >
                              {content}
                            </button>
                          ) : runId ? (
                            <button
                              type="button"
                              className="ao-work-panel-activity-main ao-work-panel-activity-main-interactive"
                              aria-label={`查看 Run ${runId}`}
                              data-testid={`main-session-work-activity-${activity.id}`}
                              onClick={() => onOpenRun(runId)}
                            >
                              {content}
                            </button>
                          ) : (
                            <div
                              className="ao-work-panel-activity-main"
                              data-testid={`main-session-work-activity-${activity.id}`}
                            >
                              {content}
                            </div>
                          )}
                          {canExpand && runId ? (
                            <div className="ao-work-panel-activity-actions">
                              <button
                                type="button"
                                className="ao-work-panel-button"
                                onClick={() => onOpenRun(runId)}
                              >
                                查看 Run
                              </button>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <div className="ao-work-panel-section-empty">暂无最近活动</div>
                )}
              </section>
            </>
          ) : null}
        </div>

        {onCreateRun ? (
          <footer className="ao-work-panel-footer">
            <button
              type="button"
              className="ao-work-panel-button ao-work-panel-button-primary"
              data-testid="main-session-work-create-run"
              onClick={onCreateRun}
            >
              新建 Run
            </button>
          </footer>
        ) : null}
      </aside>
    </div>
  );
}
