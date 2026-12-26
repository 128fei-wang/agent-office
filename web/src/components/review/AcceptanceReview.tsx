import { useEffect, useId, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { Transcript } from '../../api/types';
import { formatTime } from '../../utils/format';
import {
  buildPendingAcceptanceItems,
  mapAcceptanceError,
  mapAcceptanceResult,
  type AcceptanceCandidate,
  type AcceptanceResult,
  type AcceptanceResultView,
  type AcceptanceTarget,
  type DivergenceField,
  type PendingAcceptanceItem
} from './acceptanceUtils';
import './review.css';

export interface AcceptanceReviewProps {
  transcript: Transcript | null | undefined;
  busyTaskId?: string;
  lastResult?: AcceptanceResult | Record<string, unknown> | null;
  error?: string;
  onAccept: (taskId: string, dispatchId: string) => Promise<void> | void;
  onOpenDiff?: (taskId: string, dispatchId: string) => void;
}

const DIVERGENCE_LABELS: Record<DivergenceField, string> = {
  branch: '分支',
  diffStat: '改动',
  tests: '测试',
  outcome: '结果'
};

const RESULT_BADGES: Record<AcceptanceResultView['kind'], string> = {
  merged: '已合入',
  'not-merged': '未合入',
  failed: '失败'
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function failedResultFor(value: unknown): boolean {
  const record = asRecord(value);
  if (!record) return false;
  if (record.ok === false) return true;
  return Boolean(textValue(record.error) || textValue(record.code)) && record.ok !== true;
}

function activeCandidate(
  item: PendingAcceptanceItem,
  selectedDispatchId: string
): AcceptanceCandidate | null {
  if (!item.candidates.length) return null;
  return (
    item.candidates.find((candidate) => candidate.dispatchId === selectedDispatchId) ||
    item.candidates[0]
  );
}

function differenceSummary(fields: DivergenceField[]): string {
  return fields.map((field) => DIVERGENCE_LABELS[field]).join('、');
}

export function AcceptanceReview({
  transcript,
  busyTaskId = '',
  lastResult = null,
  error = '',
  onAccept,
  onOpenDiff
}: AcceptanceReviewProps) {
  const baseId = useId();
  const headingId = `${baseId}-heading`;
  const mountedRef = useRef(true);
  const inFlightRef = useRef<Set<string>>(new Set());
  const externalErrorRef = useRef(error);
  const lastResultRef = useRef(lastResult);
  const [localBusyTaskIds, setLocalBusyTaskIds] = useState<Set<string>>(() => new Set());
  const [localError, setLocalError] = useState<unknown>(null);
  const [lastAttempt, setLastAttempt] = useState<AcceptanceTarget>({});
  const [expandedTaskIds, setExpandedTaskIds] = useState<Set<string>>(() => new Set());
  const [selectedDispatchByTask, setSelectedDispatchByTask] = useState<Record<string, string>>({});

  externalErrorRef.current = error;
  lastResultRef.current = lastResult;

  useEffect(() => {
    mountedRef.current = true;
    const inFlight = inFlightRef.current;
    return () => {
      mountedRef.current = false;
      inFlight.clear();
    };
  }, []);

  useEffect(() => {
    if (!textValue(error) && !failedResultFor(lastResult)) return;
    setLocalError(null);
  }, [error, lastResult]);

  const items = useMemo(() => buildPendingAcceptanceItems(transcript), [transcript]);
  const externalBusyTaskId = textValue(busyTaskId);

  function selectedDispatchFor(item: PendingAcceptanceItem): string {
    const selected = selectedDispatchByTask[item.taskId] || item.dispatchId;
    if (selected && item.candidates.some((candidate) => candidate.dispatchId === selected)) {
      return selected;
    }
    return item.candidates[0]?.dispatchId || item.dispatchId;
  }

  function fallbackTarget(): AcceptanceTarget {
    const resultRecord = asRecord(lastResult);
    const resultTaskId = textValue(resultRecord?.taskId);
    const resultDispatchId = textValue(resultRecord?.dispatchId);
    if (resultTaskId) {
      const item = items.find((candidate) => candidate.taskId === resultTaskId);
      return {
        taskId: resultTaskId,
        dispatchId:
          resultDispatchId ||
          (lastAttempt.taskId === resultTaskId ? textValue(lastAttempt.dispatchId) : '') ||
          (item ? selectedDispatchFor(item) : '')
      };
    }
    if (lastAttempt.taskId) return { ...lastAttempt };
    const first = items[0];
    return first
      ? { taskId: first.taskId, dispatchId: selectedDispatchFor(first) }
      : { taskId: '', dispatchId: '' };
  }

  const targetFallback = fallbackTarget();
  const trimmedError = textValue(error);
  let resultView: AcceptanceResultView | null = null;
  if (trimmedError) {
    resultView = mapAcceptanceError(trimmedError, targetFallback);
  } else if (localError) {
    resultView = mapAcceptanceError(localError, targetFallback);
  } else {
    resultView = mapAcceptanceResult(lastResult, targetFallback);
  }

  const acceptedTaskId =
    resultView && (resultView.kind === 'merged' || resultView.kind === 'not-merged')
      ? resultView.taskId
      : '';
  const visibleItems = acceptedTaskId
    ? items.filter((item) => item.taskId !== acceptedTaskId)
    : items;
  const busyTaskIds = useMemo(() => {
    const next = new Set(localBusyTaskIds);
    if (externalBusyTaskId) next.add(externalBusyTaskId);
    return next;
  }, [externalBusyTaskId, localBusyTaskIds]);

  const retryTarget: AcceptanceTarget | null = resultView?.retryable
    ? {
        taskId: resultView.taskId || targetFallback.taskId || '',
        dispatchId:
          resultView.dispatchId ||
          (resultView.taskId === lastAttempt.taskId ? textValue(lastAttempt.dispatchId) : '') ||
          targetFallback.dispatchId ||
          ''
      }
    : null;
  const retryBusy = Boolean(retryTarget?.taskId && busyTaskIds.has(retryTarget.taskId));

  function submitAcceptance(taskId: string, dispatchId: string): void {
    const normalizedTaskId = taskId.trim();
    if (!normalizedTaskId || inFlightRef.current.has(normalizedTaskId)) return;
    const normalizedDispatchId = dispatchId.trim();
    inFlightRef.current.add(normalizedTaskId);
    setLocalBusyTaskIds((previous) => {
      const next = new Set(previous);
      next.add(normalizedTaskId);
      return next;
    });
    setLocalError(null);
    setLastAttempt({ taskId: normalizedTaskId, dispatchId: normalizedDispatchId });

    const clearBusy = (): void => {
      inFlightRef.current.delete(normalizedTaskId);
      if (!mountedRef.current) return;
      setLocalBusyTaskIds((previous) => {
        if (!previous.has(normalizedTaskId)) return previous;
        const next = new Set(previous);
        next.delete(normalizedTaskId);
        return next;
      });
    };
    const captureError = (err: unknown): void => {
      if (!mountedRef.current) return;
      if (!textValue(externalErrorRef.current) && !failedResultFor(lastResultRef.current)) {
        setLocalError(err);
      }
    };

    let operation: Promise<void> | void;
    try {
      operation = onAccept(normalizedTaskId, normalizedDispatchId);
    } catch (err: unknown) {
      captureError(err);
      clearBusy();
      return;
    }

    Promise.resolve(operation)
      .catch((err: unknown) => {
        captureError(err);
      })
      .finally(clearBusy);
  }

  function handleAcceptClick(
    event: MouseEvent<HTMLButtonElement>,
    taskId: string,
    dispatchId: string
  ): void {
    event.preventDefault();
    submitAcceptance(taskId, dispatchId);
  }

  function toggleDetails(taskId: string): void {
    setExpandedTaskIds((previous) => {
      const next = new Set(previous);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  }

  function chooseCandidate(taskId: string, dispatchId: string): void {
    setSelectedDispatchByTask((previous) => ({
      ...previous,
      [taskId]: dispatchId
    }));
  }

  return (
    <section
      className="ao-acceptance"
      aria-labelledby={headingId}
      aria-busy={busyTaskIds.size > 0 || undefined}
      data-testid="acceptance-review"
    >
      <header className="ao-acceptance__head">
        <div className="ao-acceptance__title">
          <h2 id={headingId}>待验收</h2>
          <span className="ao-count-pill" data-testid="acceptance-count">
            {visibleItems.length}
          </span>
        </div>
      </header>

      {resultView ? (
        <div
          className="ao-acceptance-result"
          data-tone={resultView.tone}
          data-kind={resultView.kind}
          data-testid="acceptance-result"
          role={resultView.tone === 'success' ? 'status' : 'alert'}
          aria-label="验收结果"
          aria-live={resultView.tone === 'success' ? 'polite' : 'assertive'}
        >
          <div className="ao-acceptance-result__head">
            <span className="ao-badge" data-tone={resultView.tone}>
              {RESULT_BADGES[resultView.kind]}
            </span>
            <strong>{resultView.headline}</strong>
            {resultView.code ? (
              <code className="ao-acceptance-result__code" data-testid="acceptance-result-code">
                {resultView.code}
              </code>
            ) : null}
          </div>
          {resultView.kind !== 'merged' && resultView.reason ? (
            <p className="ao-acceptance-result__reason">原因：{resultView.reason}</p>
          ) : null}
          {resultView.advice ? (
            <p className="ao-acceptance-result__advice">建议：{resultView.advice}</p>
          ) : null}
          {resultView.detail ? (
            <p className="ao-acceptance-result__detail">
              诊断：<code>{resultView.detail}</code>
            </p>
          ) : null}
          {resultView.retryable ? (
            <div className="ao-acceptance-result__actions">
              <button
                type="button"
                className="ao-btn ao-btn--secondary"
                disabled={retryBusy || !retryTarget?.taskId}
                aria-busy={retryBusy || undefined}
                onClick={(event) =>
                  handleAcceptClick(event, retryTarget?.taskId || '', retryTarget?.dispatchId || '')
                }
                data-testid="acceptance-retry"
              >
                {retryBusy ? (
                  <>
                    <span className="ao-spinner" aria-hidden="true" />
                    处理中…
                  </>
                ) : resultView.kind === 'failed' ? (
                  '重试'
                ) : (
                  '重新验收'
                )}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {visibleItems.length === 0 ? (
        <div className="ao-acceptance__empty" data-testid="acceptance-empty" role="status">
          <span className="ao-acceptance__star" aria-hidden="true">
            ✦
          </span>
          暂无待验收任务
        </div>
      ) : (
        <div className="ao-acceptance__list">
          {visibleItems.map((item, index) => {
            const headingTaskId = `${baseId}-task-${index}`;
            const detailsId = `${baseId}-details-${index}`;
            const selectedDispatchId = selectedDispatchFor(item);
            const candidate = activeCandidate(item, selectedDispatchId);
            const agentName = candidate?.agentName || item.agentName;
            const workspace = candidate?.workspace || item.workspace;
            const branch = candidate?.branch || item.branch;
            const diffStat = candidate?.diffStat || item.diffStat;
            const tests = candidate?.tests || item.tests;
            const testsSummary = candidate?.testsSummary || item.testsSummary;
            const changeStats = candidate?.changeStats || item.changeStats;
            const completedAt = candidate?.completedAt || item.completedAt;
            const durationLabel = candidate?.durationLabel || item.durationLabel;
            const dispatchId = candidate?.dispatchId || item.dispatchId;
            const isBusy = busyTaskIds.has(item.taskId);
            const isExpanded = expandedTaskIds.has(item.taskId);
            const hasChangeStats =
              changeStats.files !== null ||
              changeStats.additions !== null ||
              changeStats.deletions !== null;
            const canOpenDiff = Boolean(onOpenDiff && dispatchId);

            return (
              <article
                key={item.taskId}
                className="ao-acceptance-card"
                data-testid={`acceptance-item-${item.taskId}`}
                aria-labelledby={headingTaskId}
              >
                <header className="ao-acceptance-card__head">
                  <h3 id={headingTaskId}>{item.title}</h3>
                  <div className="ao-acceptance-card__badges">
                    <span className="ao-badge" data-tone="warning">
                      待验收
                    </span>
                    {item.candidates.length > 1 ? (
                      <span
                        className="ao-badge"
                        data-tone={item.hasDisagreement ? 'warning' : 'neutral'}
                      >
                        {item.hasDisagreement
                          ? `${item.candidates.length} 个候选有分歧`
                          : `${item.candidates.length} 个候选`}
                      </span>
                    ) : null}
                    {item.reviewCommentCount > 0 ? (
                      <span className="ao-badge" data-tone="neutral">
                        审阅意见 {item.reviewCommentCount}
                      </span>
                    ) : null}
                  </div>
                </header>

                <dl className="ao-acceptance-meta">
                  <div>
                    <dt>Agent</dt>
                    <dd>{agentName}</dd>
                  </div>
                  <div>
                    <dt>工作区</dt>
                    <dd title={workspace}>{workspace}</dd>
                  </div>
                  <div>
                    <dt>分支</dt>
                    <dd title={branch}>
                      <code>{branch}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>完成</dt>
                    <dd>{completedAt ? formatTime(completedAt) : '—'}</dd>
                  </div>
                  <div>
                    <dt>耗时</dt>
                    <dd>{durationLabel}</dd>
                  </div>
                </dl>

                <div className="ao-acceptance-summary">
                  <div className="ao-acceptance-summary__row">
                    <span className="ao-acceptance-summary__label">改动</span>
                    <code className="ao-acceptance-summary__value" title={diffStat}>
                      {diffStat}
                    </code>
                  </div>
                  {hasChangeStats ? (
                    <div className="ao-acceptance-stats" aria-label="改动统计">
                      {changeStats.files !== null ? (
                        <span className="ao-acceptance-stat">{changeStats.files} 个文件</span>
                      ) : null}
                      {changeStats.additions !== null ? (
                        <span className="ao-acceptance-stat" data-tone="add">
                          +{changeStats.additions}
                        </span>
                      ) : null}
                      {changeStats.deletions !== null ? (
                        <span className="ao-acceptance-stat" data-tone="delete">
                          -{changeStats.deletions}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {testsSummary ? (
                    <div className="ao-acceptance-summary__row">
                      <span className="ao-acceptance-summary__label">测试</span>
                      <code className="ao-acceptance-summary__value" title={tests}>
                        {testsSummary}
                      </code>
                    </div>
                  ) : null}
                </div>

                {item.candidates.length > 1 ? (
                  <fieldset
                    className="ao-acceptance-candidates"
                    data-testid={`acceptance-candidates-${item.taskId}`}
                    disabled={isBusy}
                  >
                    <legend>选择验收结果</legend>
                    {item.hasDisagreement ? (
                      <p className="ao-acceptance-candidates__divergence" role="status">
                        候选在{differenceSummary(item.disagreementFields)}上存在分歧
                      </p>
                    ) : null}
                    <div className="ao-acceptance-candidates__list">
                      {item.candidates.map((option) => {
                        const checked = option.dispatchId === selectedDispatchId;
                        return (
                          <label
                            key={option.dispatchId}
                            className="ao-acceptance-candidate"
                            data-selected={checked ? 'true' : 'false'}
                          >
                            <input
                              type="radio"
                              name={`${baseId}-candidate-${index}`}
                              value={option.dispatchId}
                              checked={checked}
                              onChange={() => chooseCandidate(item.taskId, option.dispatchId)}
                            />
                            <span className="ao-acceptance-candidate__body">
                              <strong>{option.agentName}</strong>
                              <span>
                                <code>{option.branch}</code> · {option.diffStat}
                              </span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                ) : null}

                <div className="ao-acceptance-card__actions">
                  <button
                    type="button"
                    className="ao-btn ao-btn--primary"
                    disabled={isBusy}
                    aria-busy={isBusy || undefined}
                    onClick={(event) => handleAcceptClick(event, item.taskId, selectedDispatchId)}
                    data-testid={`acceptance-accept-${item.taskId}`}
                  >
                    {isBusy ? (
                      <>
                        <span className="ao-spinner" aria-hidden="true" />
                        处理中…
                      </>
                    ) : (
                      '验收'
                    )}
                  </button>
                  {canOpenDiff ? (
                    <button
                      type="button"
                      className="ao-btn ao-btn--secondary"
                      onClick={() => onOpenDiff?.(item.taskId, dispatchId)}
                      data-testid={`acceptance-diff-${item.taskId}`}
                    >
                      查看改动
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="ao-btn ao-btn--ghost"
                    aria-expanded={isExpanded}
                    aria-controls={detailsId}
                    onClick={() => toggleDetails(item.taskId)}
                    data-testid={`acceptance-toggle-${item.taskId}`}
                  >
                    {isExpanded ? '收起详情' : '展开详情'}
                  </button>
                </div>

                {isExpanded ? (
                  <section
                    id={detailsId}
                    className="ao-acceptance-details"
                    aria-label={`${item.title} 验收详情`}
                    data-testid={`acceptance-details-${item.taskId}`}
                  >
                    <dl>
                      <div>
                        <dt>任务 ID</dt>
                        <dd>
                          <code>{item.taskId}</code>
                        </dd>
                      </div>
                      <div>
                        <dt>Worker ID</dt>
                        <dd>
                          <code>{dispatchId || '—'}</code>
                        </dd>
                      </div>
                      <div>
                        <dt>完整改动统计</dt>
                        <dd>
                          <pre>{diffStat}</pre>
                        </dd>
                      </div>
                      <div>
                        <dt>完整测试信息</dt>
                        <dd>{tests ? <pre>{tests}</pre> : <span>—</span>}</dd>
                      </div>
                    </dl>
                  </section>
                ) : null}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
