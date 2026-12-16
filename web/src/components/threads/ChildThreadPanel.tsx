import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { DeliveryMode, Transcript, Worker } from '../../api/types';
import { api } from '../../api/client';
import { useWorkspaceStore } from '../../store/workspaceStore';
import { errorMessage, excerpt, permissionLabel, statusLabel } from '../../utils/format';
import './threads.css';

const MAX_FALLBACK_LOG_CHARS = 6000;
const ACTIVE_WORKER_STATUSES = new Set(['queued', 'starting', 'running', 'dispatched']);

const PROOF_FIELDS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'confirmed', label: 'confirmed' },
  { key: 'signaled', label: 'signaled' },
  { key: 'reason', label: 'reason' },
  { key: 'signalSequence', label: 'signalSequence' },
  { key: 'signals', label: 'signals' },
  { key: 'signal', label: 'signal' },
  { key: 'already_settled', label: 'already_settled' },
  { key: 'alreadySettled', label: 'alreadySettled' },
  { key: 'alreadyGone', label: 'alreadyGone' },
  { key: 'runnerStatus', label: 'runnerStatus' },
  { key: 'remote', label: 'remote' },
  { key: 'remoteHostId', label: 'remoteHostId' },
  { key: 'remoteJobId', label: 'remoteJobId' },
  { key: 'remoteProof', label: 'remoteProof' },
  { key: 'code', label: 'code' },
  { key: 'detail', label: 'detail' }
];

const MODE_OPTIONS: Array<{ value: DeliveryMode; label: string; hint: string }> = [
  { value: 'queue', label: '排队', hint: '当前轮结束后按序继续' },
  { value: 'immediate', label: '立即', hint: '不打断当前运行，尽快投递' },
  { value: 'interrupt', label: '打断', hint: '打断当前运行并带着追问继续' }
];

const MODE_NOTICES: Record<DeliveryMode, string> = {
  queue: '已加入队列',
  immediate: '已投递',
  interrupt: '已投递并打断'
};

interface StopFailedChild {
  dispatchId: string;
  code: string;
  status: string;
  proof: Record<string, unknown> | null;
}

interface StopFeedback {
  tone: 'success' | 'error';
  message: string;
  proof?: Record<string, unknown>;
  failedChildren?: StopFailedChild[];
}

export interface ChildThreadPanelProps {
  worker: Worker;
  workers?: Worker[];
  transcript?: Transcript | null;
  id?: string;
  open?: boolean;
  onClose?: () => void;
}

function collectWorkers(
  workers: Worker[] | undefined,
  transcript: Transcript | null | undefined
): Worker[] {
  const byId = new Map<string, Worker>();
  for (const dispatch of transcript?.dispatches || []) {
    if (dispatch?.id) byId.set(dispatch.id, dispatch);
  }
  for (const worker of transcript?.workers || []) {
    if (!worker?.id) continue;
    byId.set(worker.id, { ...(byId.get(worker.id) || {}), ...worker });
  }
  for (const worker of workers || []) {
    if (!worker?.id) continue;
    byId.set(worker.id, { ...(byId.get(worker.id) || {}), ...worker });
  }
  return Array.from(byId.values());
}

function buildLineage(worker: Worker, allWorkers: Worker[]): string[] {
  const path: string[] = [];
  const seen = new Set<string>();
  let cursor: Worker | undefined = worker;
  while (cursor?.id && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    path.unshift(cursor.id);
    const parentId = String(cursor.parentDispatchId || '').trim();
    cursor = parentId ? allWorkers.find((item) => item.id === parentId) : undefined;
  }
  return path;
}

function fallbackLog(log?: string): { text: string; truncated: boolean } {
  const value = String(log || '').trim();
  if (value.length <= MAX_FALLBACK_LOG_CHARS) return { text: value, truncated: false };
  return {
    text: value.slice(-MAX_FALLBACK_LOG_CHARS),
    truncated: true
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function formatProofValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value
      .map((item) => String(item ?? ''))
      .filter(Boolean)
      .join(' → ');
  }
  if (value && typeof value === 'object') {
    try {
      const encoded = JSON.stringify(value);
      return encoded.length > 320 ? `${encoded.slice(0, 320)}…` : encoded;
    } catch {
      return '';
    }
  }
  return String(value ?? '');
}

function proofEntries(proof: Record<string, unknown>): Array<{ key: string; value: string }> {
  const entries: Array<{ key: string; value: string }> = [];
  for (const field of PROOF_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(proof, field.key)) continue;
    const raw = proof[field.key];
    if (raw === undefined || raw === null || raw === '') continue;
    const value = formatProofValue(raw);
    if (value) entries.push({ key: field.label, value });
  }
  return entries;
}

function parseFailedChildren(value: unknown): StopFailedChild[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      const row = asRecord(entry);
      if (!row) return null;
      return {
        dispatchId: textValue(row.dispatchId) || textValue(row.id),
        code: textValue(row.code),
        status: textValue(row.status),
        proof: asRecord(row.stopProof)
      };
    })
    .filter((row): row is StopFailedChild => Boolean(row));
}

function stopFailureMessage(err: unknown): StopFeedback {
  const payload = asRecord((err as { payload?: unknown } | null)?.payload) || {};
  const proof = asRecord(payload.stopProof) || undefined;
  const failedChildren = parseFailedChildren(payload.failedChildren);
  const code = textValue(payload.code) || textValue((err as { code?: unknown } | null)?.code);
  const detail = textValue(payload.error) || textValue(payload.message) || errorMessage(err);
  return {
    tone: 'error',
    message: code ? `停止未确认（${code}）：${detail}` : `停止失败：${detail}`,
    proof,
    failedChildren
  };
}

function stopSuccessMessage(proof: Record<string, unknown>): string {
  const reason = textValue(proof.reason);
  if (reason === 'already_settled') return '已确认子线程已结束（already_settled）';
  if (reason === 'no_code_run' || reason === 'no_runner') {
    return '已停止子线程（无本地运行进程）';
  }
  if (reason === 'already_exited' || reason === 'already_not_running') {
    return '已停止子线程（进程已退出）';
  }
  if (proof.signaled === true) {
    const sequence = formatProofValue(proof.signalSequence ?? proof.signals ?? proof.signal ?? '');
    return sequence
      ? `已停止子线程并验证进程退出（信号 ${sequence}）`
      : '已停止子线程并验证进程退出（已发送停止信号）';
  }
  return '已停止子线程并验证进程退出';
}

function StopProofDetails({
  proof,
  testId,
  contextLabel
}: {
  proof: Record<string, unknown>;
  testId: string;
  contextLabel?: string;
}) {
  const entries = proofEntries(proof);
  if (!entries.length) return null;
  const confirmed = typeof proof.confirmed === 'boolean' ? proof.confirmed : null;
  const defaultLabel =
    confirmed === true
      ? '停止证明 · 已确认'
      : confirmed === false
        ? '停止证明 · 未确认'
        : '停止证明';
  const label = contextLabel
    ? `${contextLabel} · ${confirmed === true ? '已确认' : confirmed === false ? '未确认' : '摘要'}`
    : defaultLabel;
  return (
    <div
      className={`ao-thread-proof${confirmed === false ? ' is-unconfirmed' : ''}`}
      data-testid={testId}
      data-confirmed={confirmed === null ? undefined : String(confirmed)}
    >
      <strong>{label}</strong>
      <dl className="ao-thread-proof-list">
        {entries.map((entry) => (
          <div key={entry.key}>
            <dt>{entry.key}</dt>
            <dd>
              <code>{entry.value}</code>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function ChildThreadPanel({
  worker,
  workers,
  transcript,
  id,
  open = true,
  onClose
}: ChildThreadPanelProps) {
  const generatedId = useId();
  const headingId = `ao-thread-title-${worker.id.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const allWorkers = collectWorkers(workers, transcript);
  const currentWorker = { ...(allWorkers.find((item) => item.id === worker.id) || {}), ...worker };
  const parentId = String(currentWorker.parentDispatchId || '').trim();
  const parent = parentId ? allWorkers.find((item) => item.id === parentId) : undefined;
  const lineage = buildLineage(currentWorker, allWorkers);
  const depth = Math.max(0, Number(currentWorker.depth) || 0);
  let inheritedPermissionMode = parent?.permissionMode;
  let ancestor = parent;
  const visitedAncestors = new Set<string>();
  while (
    ancestor?.parentDispatchId &&
    !inheritedPermissionMode &&
    !visitedAncestors.has(ancestor.id)
  ) {
    visitedAncestors.add(ancestor.id);
    ancestor = allWorkers.find((item) => item.id === ancestor?.parentDispatchId);
    inheritedPermissionMode = ancestor?.permissionMode || inheritedPermissionMode;
  }
  const effectivePermissionMode =
    currentWorker.permissionMode || inheritedPermissionMode || transcript?.run?.permissionMode;
  const events = Array.isArray(currentWorker.events) ? currentWorker.events : [];
  const summary = String(currentWorker.summary || currentWorker.workerSummary || '').trim();
  const log = fallbackLog(currentWorker.log);
  const workerName = String(currentWorker.agentName || 'Worker').trim() || 'Worker';
  const normalizedStatus = String(currentWorker.status || '')
    .trim()
    .toLowerCase();
  const canStop = ACTIVE_WORKER_STATUSES.has(normalizedStatus);
  const stoppedByDispatchId = String(currentWorker.stoppedByDispatchId || '').trim();
  const existingProof = asRecord(currentWorker.stopProof);
  const hasExistingProof = Boolean(existingProof && Object.keys(existingProof).length);
  const workerError = String(currentWorker.error || '').trim();

  const [text, setText] = useState('');
  const [mode, setMode] = useState<DeliveryMode>('immediate');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopFeedback, setStopFeedback] = useState<StopFeedback | null>(null);
  const [stopConfirmedLocally, setStopConfirmedLocally] = useState(false);
  const sendingRef = useRef(false);
  const stoppingRef = useRef(false);
  const panelRef = useRef<HTMLElement>(null);
  const stopButtonRef = useRef<HTMLButtonElement>(null);
  const cancelStopButtonRef = useRef<HTMLButtonElement>(null);
  const confirmStopButtonRef = useRef<HTMLButtonElement>(null);
  const wasConfirmingStopRef = useRef(false);
  const restoreStopFocusRef = useRef(false);
  const focusConfirmAfterFailureRef = useRef(false);
  const focusPanelAfterSuccessRef = useRef(false);
  const localStopSuccess = stopFeedback?.tone === 'success';
  const showStopInfo =
    Boolean(stoppedByDispatchId) ||
    Boolean(currentWorker.cascadeStopped) ||
    (hasExistingProof && !localStopSuccess) ||
    Boolean(currentWorker.cascadeIncomplete) ||
    Boolean(currentWorker.stopReason) ||
    (normalizedStatus === 'stopped' && !localStopSuccess) ||
    Boolean(workerError);

  useEffect(() => {
    stoppingRef.current = false;
    setConfirmingStop(false);
    setStopping(false);
    setStopFeedback(null);
    setStopConfirmedLocally(false);
    wasConfirmingStopRef.current = false;
    restoreStopFocusRef.current = false;
    focusConfirmAfterFailureRef.current = false;
    focusPanelAfterSuccessRef.current = false;
  }, [currentWorker.id]);

  useEffect(() => {
    const wasConfirming = wasConfirmingStopRef.current;
    wasConfirmingStopRef.current = confirmingStop;

    if (confirmingStop && !wasConfirming) {
      cancelStopButtonRef.current?.focus();
      return;
    }
    if (!confirmingStop && wasConfirming && restoreStopFocusRef.current) {
      restoreStopFocusRef.current = false;
      stopButtonRef.current?.focus();
    }
  }, [confirmingStop]);

  useEffect(() => {
    if (stopping) return;
    if (confirmingStop && focusConfirmAfterFailureRef.current) {
      focusConfirmAfterFailureRef.current = false;
      confirmStopButtonRef.current?.focus();
      return;
    }
    if (stopFeedback?.tone === 'success' && focusPanelAfterSuccessRef.current) {
      focusPanelAfterSuccessRef.current = false;
      panelRef.current?.focus();
    }
  }, [confirmingStop, stopFeedback, stopping]);

  async function submitFollowUp(): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError('');
    setNotice('');
    try {
      const store = useWorkspaceStore.getState();
      await store.sendMessage({
        text: trimmed,
        target: currentWorker.id,
        mode
      });
      const latestNotice = useWorkspaceStore.getState()?.composerNotice;
      setNotice(String(latestNotice || '').trim() || MODE_NOTICES[mode]);
      setText('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void submitFollowUp();
  }

  function refreshThreadTranscript(): void {
    try {
      const store = useWorkspaceStore.getState();
      const refresh = store?.refreshTranscript;
      if (typeof refresh === 'function') {
        void Promise.resolve(refresh(true)).catch(() => undefined);
      }
    } catch {
      // The stop response already carries the verified state.
    }
  }

  async function confirmStop(): Promise<void> {
    if (stoppingRef.current || !canStop) return;
    stoppingRef.current = true;
    setStopping(true);
    setStopFeedback(null);
    try {
      const result = await api.stopDispatch(currentWorker.id);
      const proof = asRecord(result?.stopProof) || undefined;
      const failedChildren = parseFailedChildren(result?.failedChildren);
      const responseCode = textValue(result?.code);
      const responseError = textValue(result?.error);
      if (responseError || responseCode || failedChildren.length || proof?.confirmed !== true) {
        setStopFeedback({
          tone: 'error',
          message:
            responseError || responseCode
              ? responseCode && responseError
                ? `停止未确认（${responseCode}）：${responseError}`
                : `停止未确认：${responseError || responseCode}`
              : '停止未确认：响应未提供已确认的停止证明',
          proof,
          failedChildren
        });
        focusConfirmAfterFailureRef.current = true;
      } else {
        setStopFeedback({
          tone: 'success',
          message: stopSuccessMessage(proof),
          proof
        });
        setStopConfirmedLocally(true);
        restoreStopFocusRef.current = false;
        focusPanelAfterSuccessRef.current = true;
        setConfirmingStop(false);
        refreshThreadTranscript();
      }
    } catch (err) {
      setStopFeedback(stopFailureMessage(err));
      focusConfirmAfterFailureRef.current = true;
    } finally {
      stoppingRef.current = false;
      setStopping(false);
    }
  }

  function cancelStopConfirmation(): void {
    if (stoppingRef.current) return;
    restoreStopFocusRef.current = true;
    setConfirmingStop(false);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape') {
      if (confirmingStop) {
        event.preventDefault();
        event.stopPropagation();
        cancelStopConfirmation();
        return;
      }
      if (onClose) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
      return;
    }
    if (
      event.key === 'Enter' &&
      (event.metaKey || event.ctrlKey) &&
      event.target instanceof HTMLTextAreaElement
    ) {
      event.preventDefault();
      void submitFollowUp();
    }
  }

  if (!open) return null;

  return (
    <section
      ref={panelRef}
      id={id || generatedId}
      className="ao-thread-panel"
      data-testid="child-thread-panel"
      data-worker-id={currentWorker.id}
      aria-labelledby={headingId}
      aria-busy={sending || stopping || undefined}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <header className="ao-thread-head">
        <div className="ao-thread-title-row">
          <div>
            <p className="ao-thread-eyebrow">子线程时间线</p>
            <h3 id={headingId}>
              {currentWorker.agentName || 'Worker'}
              <span className="ao-thread-id">{currentWorker.id}</span>
            </h3>
          </div>
          <div className="ao-thread-head-actions">
            <span className={`ao-thread-chip is-status-${currentWorker.status || 'unknown'}`}>
              {statusLabel(currentWorker.status)}
            </span>
            {onClose ? (
              <button
                type="button"
                className="ao-thread-close"
                aria-label="关闭子线程面板"
                onClick={onClose}
              >
                关闭
              </button>
            ) : null}
          </div>
        </div>
      </header>

      {canStop && !stopConfirmedLocally ? (
        <div className="ao-thread-stop-controls">
          {confirmingStop ? (
            <div className="ao-thread-stop-confirm" role="group" aria-label="确认停止子线程">
              <span className="ao-thread-stop-prompt">
                确认停止 {workerName}？将终止当前轮及其子线程。
              </span>
              <button
                ref={confirmStopButtonRef}
                type="button"
                className="ao-thread-stop-confirm-button"
                data-testid="confirm-stop-thread"
                aria-label={
                  stopping ? '停止中…' : `确认停止子线程：${workerName}（${currentWorker.id}）`
                }
                aria-busy={stopping || undefined}
                disabled={stopping}
                onClick={() => {
                  void confirmStop();
                }}
              >
                {stopping ? '停止中…' : '确认停止'}
              </button>
              <button
                ref={cancelStopButtonRef}
                type="button"
                className="ao-thread-stop-cancel"
                data-testid="cancel-stop-thread"
                disabled={stopping}
                onClick={cancelStopConfirmation}
              >
                取消
              </button>
            </div>
          ) : (
            <button
              ref={stopButtonRef}
              type="button"
              className="ao-thread-stop"
              data-testid="stop-thread-button"
              aria-label={`停止此子线程：${workerName}（${currentWorker.id}）`}
              title="停止当前子线程并校验退出证明"
              onClick={() => {
                setStopFeedback(null);
                setConfirmingStop(true);
              }}
            >
              停止此子线程
            </button>
          )}
        </div>
      ) : null}

      {stopFeedback ? (
        <div
          className={`ao-thread-stop-feedback is-${stopFeedback.tone}`}
          role={stopFeedback.tone === 'error' ? 'alert' : 'status'}
          data-testid="stop-thread-feedback"
        >
          <p>{stopFeedback.message}</p>
          {stopFeedback.proof ? (
            <StopProofDetails
              proof={stopFeedback.proof}
              testId={stopFeedback.tone === 'error' ? 'stop-error-proof' : 'stop-proof'}
              contextLabel={stopFeedback.tone === 'error' ? '当前子线程停止证明' : undefined}
            />
          ) : null}
          {stopFeedback.failedChildren?.length ? (
            <div className="ao-thread-failed-children">
              <strong>未确认子线程</strong>
              <ul>
                {stopFeedback.failedChildren.map((child, index) => (
                  <li key={`${child.dispatchId || 'failed-child'}-${index}`}>
                    <div className="ao-thread-failed-child-head">
                      <code>{child.dispatchId || '未提供 ID'}</code>
                      {child.status ? (
                        <span data-status={child.status} title={child.status}>
                          状态 {statusLabel(child.status)}
                        </span>
                      ) : null}
                      {child.code ? <code>{child.code}</code> : null}
                    </div>
                    {child.proof ? (
                      <StopProofDetails
                        proof={child.proof}
                        testId={`failed-child-proof-${index}`}
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      {showStopInfo ? (
        <div className="ao-thread-stop-info" data-testid="thread-stop-info">
          {stoppedByDispatchId ? (
            <p>
              {currentWorker.cascadeStopped ? '由父线程级联停止' : '由其他线程停止'} · 来源{' '}
              <code>{stoppedByDispatchId}</code>
            </p>
          ) : currentWorker.cascadeStopped ? (
            <p>随父线程级联停止</p>
          ) : normalizedStatus === 'stopped' && !localStopSuccess ? (
            <p>子线程已停止</p>
          ) : null}
          {currentWorker.stopReason ? (
            <p>
              停止原因 <code>{String(currentWorker.stopReason)}</code>
            </p>
          ) : null}
          {currentWorker.cascadeIncomplete ? (
            <p className="ao-thread-stop-warning">级联停止未完全确认，请检查子线程状态。</p>
          ) : null}
          {existingProof && !localStopSuccess ? (
            <StopProofDetails proof={existingProof} testId="thread-stop-proof" />
          ) : null}
          {workerError ? (
            <p className="ao-thread-worker-error" role="alert">
              {workerError}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="ao-thread-lineage">
        <span className="ao-thread-chip is-accent">子 Worker</span>
        {parentId ? (
          <span className="ao-thread-parent">
            父级{' '}
            {parent ? (
              <a href={`#worker-${parent.id}`} onClick={() => onClose?.()}>
                {parent.agentName || 'Worker'} · <code>{parent.id}</code>
              </a>
            ) : (
              <code>{parentId}</code>
            )}
          </span>
        ) : depth > 0 ? (
          <span className="ao-thread-parent">父级标识未提供</span>
        ) : (
          <span className="ao-thread-parent">根 Worker</span>
        )}
        {parentId || depth > 0 ? <span>depth {depth}</span> : null}
        {lineage.length > 1 ? (
          <span className="ao-thread-path" title={lineage.join(' → ')}>
            谱系 <code>{lineage.join(' → ')}</code>
          </span>
        ) : null}
      </div>

      <div className="ao-thread-effective-permission">
        <span>有效权限</span>
        <strong>{permissionLabel(effectivePermissionMode)}</strong>
        {parent?.permissionMode ? (
          <span>父级上限 {permissionLabel(parent.permissionMode)}</span>
        ) : null}
      </div>

      <div className="ao-thread-timeline" aria-label="子线程事件时间线">
        {events.length ? (
          events.map((event, index) => {
            const key = event.id || `thread-event-${index}`;
            if (event.kind === 'tool') {
              return (
                <details key={key} className="ao-thread-tool" data-event-kind="tool">
                  <summary>
                    <span className="ao-thread-event-label">工具</span>
                    <strong>{event.name || 'Tool'}</strong>
                    {event.command ? (
                      <span className="ao-thread-command-preview" title={event.command}>
                        {excerpt(event.command, 96)}
                      </span>
                    ) : null}
                    {event.status ? (
                      <span className="ao-thread-event-meta">{statusLabel(event.status)}</span>
                    ) : null}
                    {event.duration ? (
                      <span className="ao-thread-event-meta">耗时 {event.duration}</span>
                    ) : null}
                  </summary>
                  <div className="ao-thread-tool-body">
                    <pre className="ao-thread-output">{event.output || '（无工具输出）'}</pre>
                  </div>
                </details>
              );
            }
            if (event.kind === 'meta') {
              const lines = Array.isArray(event.lines) ? event.lines : [];
              const metaText = lines.length ? lines.join('\n') : String(event.text || '');
              if (!metaText) return null;
              return (
                <div key={key} className="ao-thread-meta" data-event-kind="meta">
                  {metaText}
                </div>
              );
            }
            const body = String(event.text || '');
            if (!body) return null;
            return (
              <p key={key} className="ao-thread-text" data-event-kind="text">
                {body}
              </p>
            );
          })
        ) : (
          <>
            {summary ? <p className="ao-thread-text">{summary}</p> : null}
            {log.text ? (
              <details className="ao-thread-log">
                <summary>
                  运行日志
                  {log.truncated ? `（仅末尾 ${MAX_FALLBACK_LOG_CHARS} 字符）` : ''}
                </summary>
                {log.truncated ? (
                  <p className="ao-thread-log-note">日志过长，已省略较早内容。</p>
                ) : null}
                <pre>{log.text}</pre>
              </details>
            ) : null}
            {!summary && !log.text ? (
              <p className="ao-thread-empty">这个子线程暂时没有可显示的文本或工具事件。</p>
            ) : null}
          </>
        )}
      </div>

      <form className="ao-thread-followup" onSubmit={handleSubmit}>
        <label htmlFor={`${id || generatedId}-followup`}>追问子线程</label>
        <div className="ao-thread-modes" role="group" aria-label="追问投递方式">
          {MODE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`ao-thread-mode ${mode === option.value ? 'is-active' : ''}`}
              aria-pressed={mode === option.value}
              title={option.hint}
              disabled={sending}
              onClick={() => setMode(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <textarea
          id={`${id || generatedId}-followup`}
          value={text}
          rows={3}
          maxLength={4000}
          placeholder="给这个子线程追加指令或追问…"
          aria-label="给子线程发送追问或指令"
          disabled={sending}
          onChange={(event) => {
            setText(event.target.value);
            if (error) setError('');
          }}
        />
        <div className="ao-thread-followup-foot">
          <div className="ao-thread-feedback" aria-live="polite">
            {error ? (
              <p className="ao-thread-error" role="alert">
                {error}
              </p>
            ) : null}
            {notice ? (
              <p className="ao-thread-notice" role="status">
                {notice}
              </p>
            ) : null}
          </div>
          <button
            type="submit"
            className="ao-thread-send"
            disabled={sending || !text.trim()}
            aria-busy={sending ? true : undefined}
          >
            {sending ? '发送中…' : '发送追问'}
          </button>
        </div>
      </form>
    </section>
  );
}
