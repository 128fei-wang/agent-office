import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import type { DeliveryMode, Transcript, Worker } from '../../api/types';
import { useWorkspaceStore } from '../../store/workspaceStore';
import { errorMessage, excerpt, permissionLabel, statusLabel } from '../../utils/format';
import './threads.css';

const MAX_FALLBACK_LOG_CHARS = 6000;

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

  const [text, setText] = useState('');
  const [mode, setMode] = useState<DeliveryMode>('immediate');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const sendingRef = useRef(false);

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

  function handleKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.key === 'Escape' && onClose) {
      event.preventDefault();
      event.stopPropagation();
      onClose();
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
      id={id || generatedId}
      className="ao-thread-panel"
      data-testid="child-thread-panel"
      data-worker-id={currentWorker.id}
      aria-labelledby={headingId}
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
