import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent
} from 'react';
import { api } from '../../api/client';
import type { Message, RunSummary } from '../../api/types';
import { useWorkspaceStore } from '../../store/workspaceStore';
import { formatTime } from '../../utils/format';
import type { MailboxModalProps } from '../contracts';
import {
  EMPTY_MAILBOX_FILTERS,
  MAILBOX_PRIORITIES,
  buildMailboxParams,
  buildThreadOptions,
  deliveryModeLabel,
  emptyMailboxForRun,
  formatMailboxError,
  isMessageUnread,
  isNoCurrentRunError,
  messageRecipientLabel,
  messageSenderLabel,
  messageStatusLabel,
  messageText,
  messageTypeLabel,
  normalizePriority,
  normalizeThreadRows,
  normalizeUnreadCount,
  parseCurrentRun,
  parseUseRunResult,
  priorityLabel,
  runStatusText,
  runTitle,
  runUnreadCount,
  type MailboxFilters,
  type MailboxViewState,
  type ReadFailure
} from './mailboxModel';
import './mailbox.css';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'select:not([disabled])',
  'input:not([disabled])',
  'textarea:not([disabled])',
  'a[href]',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

const MESSAGE_PREVIEW_LIMIT = 320;
const MESSAGE_PREVIEW_CHARS = 280;

interface MailboxMessageProps {
  message: Message;
  index: number;
  baseId: string;
  expanded: boolean;
  readBusy: string;
  onToggleExpanded: (key: string) => void;
  onMarkRead: (payload: Record<string, unknown>, busyKey: string, label: string) => Promise<void>;
}

function MailboxMessage({
  message,
  index,
  baseId,
  expanded,
  readBusy,
  onToggleExpanded,
  onMarkRead
}: MailboxMessageProps) {
  const messageId = String(message.id || '').trim();
  const key = messageId || `message-${index}`;
  const unread = isMessageUnread(message);
  const priority = normalizePriority(message.priority);
  const text = messageText(message);
  const subject = String(message.subject || '').trim();
  const threadId = String(message.threadId || '').trim();
  const parentId = String(message.parentMessageId || '').trim();
  const taskId = String(message.taskId || '').trim();
  const dispatchId = String(message.dispatchId || '').trim();
  const deliveredTo = String(
    message.deliveredToDispatchId || message.deliveryDispatchId || ''
  ).trim();
  const status = messageStatusLabel(message.status);
  const mode = deliveryModeLabel(message.mode);
  const typeLabel = messageTypeLabel(message);
  const createdAt = String(message.createdAt || '').trim();
  const readAt = String(message.readAt || '').trim();
  const readBy = String(message.readBy || '').trim();
  const longText = text.length > MESSAGE_PREVIEW_LIMIT;
  const bodyId = `${baseId}-message-body-${index}`;
  const busy = readBusy === `msg:${messageId}`;
  const anyReadBusy = Boolean(readBusy);
  const displayText =
    longText && !expanded ? `${text.slice(0, MESSAGE_PREVIEW_CHARS).trimEnd()}…` : text;

  return (
    <article
      className={`ao-mailbox-message${unread ? ' is-unread' : ' is-read'}`}
      aria-labelledby={`${baseId}-message-title-${index}`}
      aria-busy={busy || undefined}
      data-testid={`mailbox-message-${key}`}
      data-mail-thread={threadId}
      data-mail-priority={priority}
      data-mail-read={unread ? 'unread' : 'read'}
    >
      <header className="ao-mailbox-message-head">
        <h4 id={`${baseId}-message-title-${index}`}>
          <span>发件人 {messageSenderLabel(message)}</span>
          <span aria-hidden="true">·</span>
          <span>目标 {messageRecipientLabel(message)}</span>
        </h4>
        <span className={`ao-mailbox-read-state${unread ? ' is-unread' : ' is-read'}`}>
          {unread ? '未读' : '已读'}
        </span>
      </header>

      <div className="ao-mailbox-message-chips">
        {typeLabel ? <span className="ao-mailbox-chip">{typeLabel}</span> : null}
        {status ? (
          <span className={`ao-mailbox-chip is-status-${String(message.status || '')}`}>
            {status}
          </span>
        ) : null}
        <span className={`ao-mailbox-chip is-priority-${priority}`}>{priorityLabel(priority)}</span>
        {mode ? <span className="ao-mailbox-chip">{mode}</span> : null}
        {createdAt ? (
          <time className="ao-mailbox-message-time" dateTime={createdAt}>
            {formatTime(createdAt)}
          </time>
        ) : null}
      </div>

      {subject ? <p className="ao-mailbox-message-subject">{subject}</p> : null}
      <p className="ao-mailbox-message-text" id={bodyId}>
        {displayText || '（无正文）'}
      </p>

      <div className="ao-mailbox-message-meta">
        {threadId ? (
          <span>
            线程 <code>{threadId}</code>
          </span>
        ) : null}
        {parentId ? (
          <span>
            父消息 <code>{parentId}</code>
          </span>
        ) : null}
        {taskId ? (
          <span>
            任务 <code>{taskId}</code>
          </span>
        ) : null}
        {dispatchId ? (
          <span>
            派发 <code>{dispatchId}</code>
          </span>
        ) : null}
        {deliveredTo ? (
          <span>
            投递 <code>{deliveredTo}</code>
          </span>
        ) : null}
        {!unread && readAt ? (
          <span>
            已读于 <time dateTime={readAt}>{formatTime(readAt)}</time>
          </span>
        ) : null}
        {!unread && readBy ? <span>由 {readBy}</span> : null}
      </div>

      <div className="ao-mailbox-message-actions">
        {longText ? (
          <button
            type="button"
            className="ao-mailbox-button is-quiet"
            aria-expanded={expanded}
            aria-controls={bodyId}
            onClick={() => onToggleExpanded(key)}
          >
            {expanded ? '收起正文' : '展开正文'}
          </button>
        ) : null}
        {unread && messageId ? (
          <button
            type="button"
            className="ao-mailbox-button is-primary"
            aria-label={`将消息 ${messageId} 标记为已读`}
            aria-busy={busy || undefined}
            disabled={anyReadBusy}
            onClick={() => void onMarkRead({ messageId }, `msg:${messageId}`, '已标记 1 条为已读')}
          >
            {busy ? '标记中…' : '标记为已读'}
          </button>
        ) : (
          <span className="ao-mailbox-message-state">
            {unread ? '未读 · 缺少消息 ID，无法单独标记' : '已读'}
          </span>
        )}
      </div>
    </article>
  );
}

export function MailboxModal(props: MailboxModalProps) {
  const { open, runs, selectedRunId, onSelectRun, onClose } = props;
  const refreshRuns = useWorkspaceStore((state) => state.refreshRuns);

  const [mailbox, setMailbox] = useState<MailboxViewState>(() => emptyMailboxForRun(selectedRunId));
  const [filters, setFilters] = useState<MailboxFilters>({ ...EMPTY_MAILBOX_FILTERS });
  const [bridgeRun, setBridgeRun] = useState<RunSummary | null>(null);
  const [bridgeCurrentRunId, setBridgeCurrentRunId] = useState('');
  const [bridgeLoading, setBridgeLoading] = useState(false);
  const [bridgeError, setBridgeError] = useState('');
  const [refreshingRuns, setRefreshingRuns] = useState(false);
  const [runRefreshError, setRunRefreshError] = useState('');
  const [runNotice, setRunNotice] = useState('');
  const [switchingRunId, setSwitchingRunId] = useState('');
  const [runSwitchError, setRunSwitchError] = useState('');
  const [failedRunId, setFailedRunId] = useState('');
  const [unreadByRun, setUnreadByRun] = useState<Record<string, number>>({});
  const [readBusy, setReadBusy] = useState('');
  const [readError, setReadError] = useState('');
  const [readNotice, setReadNotice] = useState('');
  const [readFailure, setReadFailure] = useState<ReadFailure | null>(null);
  const [expandedMessages, setExpandedMessages] = useState<Set<string>>(new Set());

  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descId = `${baseId}-desc`;
  const runsHeadingId = `${baseId}-runs-title`;
  const mailboxHeadingId = `${baseId}-mailbox-title`;

  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const selectedRunIdRef = useRef(selectedRunId);
  const filtersRef = useRef<MailboxFilters>({ ...EMPTY_MAILBOX_FILTERS });
  const onCloseRef = useRef(onClose);
  const onSelectRunRef = useRef(onSelectRun);
  const mountedRef = useRef(true);
  const wasOpenRef = useRef(false);
  const sessionKeyRef = useRef('');
  const sessionSeqRef = useRef(0);
  const mailboxSeqRef = useRef(0);
  const currentSeqRef = useRef(0);
  const switchingRunRef = useRef('');
  const refreshingRunsRef = useRef(false);
  const readBusyRef = useRef('');

  selectedRunIdRef.current = selectedRunId;
  onCloseRef.current = onClose;
  onSelectRunRef.current = onSelectRun;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      mailboxSeqRef.current += 1;
      currentSeqRef.current += 1;
      sessionSeqRef.current += 1;
    };
  }, []);

  const loadMailbox = useCallback(
    async (runId: string, requestedFilters: MailboxFilters): Promise<void> => {
      const seq = mailboxSeqRef.current + 1;
      mailboxSeqRef.current = seq;

      if (!runId) {
        setMailbox({
          ...emptyMailboxForRun(''),
          loading: false,
          loaded: true
        });
        return;
      }

      setMailbox((previous) => {
        const sameRun = previous.runId === runId;
        return {
          runId,
          messages: sameRun ? previous.messages : [],
          threads: sameRun ? previous.threads : [],
          unreadCount: sameRun ? previous.unreadCount : 0,
          filteredUnreadCount: sameRun ? previous.filteredUnreadCount : 0,
          loading: true,
          loaded: sameRun ? previous.loaded : false,
          error: ''
        };
      });

      try {
        const data = await api.getMailbox(runId, buildMailboxParams(requestedFilters));
        if (!mountedRef.current || seq !== mailboxSeqRef.current) return;
        const messages = Array.isArray(data.messages) ? data.messages : [];
        const threads = normalizeThreadRows(data.threads);
        const derivedUnread = messages.filter(isMessageUnread).length;
        const unreadCount = normalizeUnreadCount(data.unreadCount, derivedUnread) ?? derivedUnread;
        const filteredUnreadCount =
          normalizeUnreadCount(data.filteredUnreadCount, derivedUnread) ?? derivedUnread;

        setMailbox({
          runId,
          messages,
          threads,
          unreadCount,
          filteredUnreadCount,
          loading: false,
          loaded: true,
          error: ''
        });
        setUnreadByRun((previous) => ({ ...previous, [runId]: unreadCount }));
      } catch (err) {
        if (!mountedRef.current || seq !== mailboxSeqRef.current) return;
        const message = formatMailboxError(err);
        setMailbox((previous) => {
          if (previous.runId === runId) {
            return { ...previous, loading: false, error: message };
          }
          return { ...emptyMailboxForRun(runId), loading: false, error: message };
        });
      }
    },
    []
  );

  const loadCurrentRun = useCallback(async (): Promise<boolean> => {
    const seq = currentSeqRef.current + 1;
    currentSeqRef.current = seq;
    setBridgeLoading(true);
    setBridgeError('');
    try {
      const data = await api.getCurrentRun();
      if (!mountedRef.current || seq !== currentSeqRef.current) return false;
      const result = parseCurrentRun(data);
      setBridgeRun(result.run);
      setBridgeCurrentRunId(result.currentRunId);
      return true;
    } catch (err) {
      if (!mountedRef.current || seq !== currentSeqRef.current) return false;
      if (isNoCurrentRunError(err)) {
        setBridgeRun(null);
        setBridgeCurrentRunId('');
        return true;
      } else {
        setBridgeError(formatMailboxError(err));
        return false;
      }
    } finally {
      if (mountedRef.current && seq === currentSeqRef.current) {
        setBridgeLoading(false);
      }
    }
  }, []);

  useLayoutEffect(() => {
    selectedRunIdRef.current = selectedRunId;

    if (!open) {
      wasOpenRef.current = false;
      sessionKeyRef.current = '';
      sessionSeqRef.current += 1;
      mailboxSeqRef.current += 1;
      currentSeqRef.current += 1;
      return;
    }

    const sessionKey = selectedRunId || '__no_run__';
    if (wasOpenRef.current && sessionKeyRef.current === sessionKey) return;

    wasOpenRef.current = true;
    sessionKeyRef.current = sessionKey;
    sessionSeqRef.current += 1;
    mailboxSeqRef.current += 1;
    currentSeqRef.current += 1;

    const nextFilters = { ...EMPTY_MAILBOX_FILTERS };
    filtersRef.current = nextFilters;
    setFilters(nextFilters);
    setExpandedMessages(new Set());
    setUnreadByRun({});
    setRunRefreshError('');
    setRunNotice('');
    setSwitchingRunId('');
    setRunSwitchError('');
    setFailedRunId('');
    setReadBusy('');
    setReadError('');
    setReadNotice('');
    setReadFailure(null);
    setBridgeRun(null);
    setBridgeCurrentRunId('');
    setBridgeError('');
    setBridgeLoading(true);
    switchingRunRef.current = '';
    refreshingRunsRef.current = false;
    setRefreshingRuns(false);
    readBusyRef.current = '';
    setMailbox(emptyMailboxForRun(selectedRunId));

    void loadMailbox(selectedRunId, nextFilters);
    void loadCurrentRun();
  }, [loadCurrentRun, loadMailbox, open, selectedRunId]);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();
    return () => {
      const previous = previousFocusRef.current;
      previousFocusRef.current = null;
      if (previous?.isConnected) previous.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (!focusable.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [open]);

  const selectedRun = runs.find((run) => run.id === selectedRunId) || null;
  const bridgeDisplayRun = bridgeRun || runs.find((run) => run.id === bridgeCurrentRunId) || null;

  const selectedRunUnread = useMemo(() => {
    if (!selectedRunId) return 0;
    if (typeof unreadByRun[selectedRunId] === 'number') return unreadByRun[selectedRunId];
    if (mailbox.runId === selectedRunId && mailbox.loaded && !mailbox.loading && !mailbox.error) {
      return mailbox.unreadCount;
    }
    return selectedRun ? (runUnreadCount(selectedRun) ?? 0) : 0;
  }, [
    mailbox.error,
    mailbox.loaded,
    mailbox.loading,
    mailbox.runId,
    mailbox.unreadCount,
    selectedRun,
    selectedRunId,
    unreadByRun
  ]);

  const threadOptions = useMemo(
    () => buildThreadOptions(mailbox.threads, mailbox.messages, filters.threadId),
    [filters.threadId, mailbox.messages, mailbox.threads]
  );

  const hasFilters = Boolean(filters.threadId || filters.priority || filters.unreadOnly);
  const totalUnread = mailbox.loaded ? mailbox.unreadCount : selectedRunUnread;
  const filteredUnread = mailbox.loaded ? mailbox.filteredUnreadCount : 0;
  const filteredSummary = [
    filters.threadId ? `线程 ${filters.threadId}` : '',
    filters.unreadOnly ? '仅未读' : '',
    filters.priority ? `优先级 ${filters.priority}` : ''
  ].filter(Boolean);

  function unreadCountForRun(run: RunSummary): number | null {
    if (typeof unreadByRun[run.id] === 'number') return unreadByRun[run.id];
    return runUnreadCount(run);
  }

  function updateFilters(next: MailboxFilters): void {
    filtersRef.current = next;
    setFilters(next);
    setReadError('');
    setReadNotice('');
    setReadFailure(null);
    void loadMailbox(selectedRunIdRef.current, next);
  }

  function clearFilters(): void {
    updateFilters({ ...EMPTY_MAILBOX_FILTERS });
  }

  function refreshMailbox(): void {
    if (mailbox.loading || readBusyRef.current) return;
    setReadError('');
    setReadFailure(null);
    void loadMailbox(selectedRunIdRef.current, filtersRef.current);
  }

  async function refreshRunList(): Promise<void> {
    if (refreshingRunsRef.current || switchingRunRef.current) return;
    refreshingRunsRef.current = true;
    setRefreshingRuns(true);
    setRunRefreshError('');
    setRunNotice('');
    try {
      const [, currentOk] = await Promise.all([refreshRuns(), loadCurrentRun()]);
      if (mountedRef.current) {
        setRunNotice(
          currentOk
            ? 'Run 列表与 bridge 当前 Run 已刷新'
            : 'Run 列表已刷新，bridge 当前 Run 读取失败，可单独重试'
        );
      }
    } catch (err) {
      if (mountedRef.current) setRunRefreshError(formatMailboxError(err));
    } finally {
      refreshingRunsRef.current = false;
      if (mountedRef.current) setRefreshingRuns(false);
    }
  }

  async function switchRun(run: RunSummary): Promise<void> {
    if (switchingRunRef.current || refreshingRunsRef.current || !run.id) return;
    if (run.id === selectedRunIdRef.current && run.id === bridgeCurrentRunId) {
      setRunSwitchError('');
      setFailedRunId('');
      setRunNotice(`已是当前 Run：${run.id}`);
      return;
    }

    const runId = run.id;
    switchingRunRef.current = runId;
    currentSeqRef.current += 1;
    setBridgeLoading(false);
    setSwitchingRunId(runId);
    setRunSwitchError('');
    setFailedRunId('');
    setRunNotice('');

    try {
      const data = await api.useRun(runId);
      if (!mountedRef.current) return;
      const result = parseUseRunResult(data, run);
      setBridgeRun(result.run || run);
      setBridgeCurrentRunId(result.currentRunId || runId);
      setBridgeError('');
      setRunNotice(`已切换到 Run ${runId}，并已同步 bridge 当前 Run`);
      switchingRunRef.current = '';
      setSwitchingRunId('');
      onSelectRunRef.current(runId);
    } catch (err) {
      if (!mountedRef.current) return;
      switchingRunRef.current = '';
      setSwitchingRunId('');
      setFailedRunId(runId);
      setRunSwitchError(`切换失败：${formatMailboxError(err)}。当前 Run 保持不变。`);
    }
  }

  async function markRead(
    payload: Record<string, unknown>,
    busyKey: string,
    label: string
  ): Promise<void> {
    if (readBusyRef.current) return;
    const runId = selectedRunIdRef.current;
    if (!runId) return;
    const sessionSeq = sessionSeqRef.current;

    readBusyRef.current = busyKey;
    setReadBusy(busyKey);
    setReadError('');
    setReadNotice('');
    setReadFailure(null);

    try {
      const data = await api.markRunRead(runId, payload);
      if (!mountedRef.current || sessionSeq !== sessionSeqRef.current) return;

      const unreadCount = normalizeUnreadCount(data.unreadCount, null);
      if (unreadCount !== null) {
        setUnreadByRun((previous) => ({ ...previous, [runId]: unreadCount }));
        setMailbox((previous) =>
          previous.runId === runId ? { ...previous, unreadCount } : previous
        );
      }
      const updated = normalizeUnreadCount(data.updated, null);
      const notice = [
        label,
        updated === null ? '' : `更新 ${updated} 条`,
        unreadCount === null ? '' : `Run 未读 ${unreadCount}`
      ]
        .filter(Boolean)
        .join(' · ');

      await loadMailbox(runId, filtersRef.current);
      if (!mountedRef.current || sessionSeq !== sessionSeqRef.current) return;
      setReadNotice(notice);
    } catch (err) {
      if (!mountedRef.current || sessionSeq !== sessionSeqRef.current) return;
      setReadError(formatMailboxError(err));
      setReadFailure({ runId, payload, busyKey, label });
    } finally {
      if (mountedRef.current && sessionSeq === sessionSeqRef.current) {
        readBusyRef.current = '';
        setReadBusy('');
      }
    }
  }

  function retryRead(): void {
    if (!readFailure || readBusyRef.current) return;
    void markRead(readFailure.payload, readFailure.busyKey, readFailure.label);
  }

  function toggleExpanded(key: string): void {
    setExpandedMessages((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function handleOverlayClick(event: MouseEvent<HTMLDivElement>): void {
    if (event.target === event.currentTarget) onClose();
  }

  if (!open) return null;

  const markAllDisabled =
    mailbox.loading || Boolean(readBusy) || totalUnread <= 0 || !selectedRunId;
  const filteredEmpty = hasFilters;
  const showMailboxEmpty =
    !mailbox.loading &&
    !mailbox.error &&
    mailbox.loaded &&
    mailbox.messages.length === 0 &&
    Boolean(selectedRunId);
  const showNoRun = !selectedRunId && !mailbox.loading && !mailbox.error;

  return (
    <div className="ao-mailbox-overlay" data-testid="mailbox-overlay" onClick={handleOverlayClick}>
      <section
        ref={dialogRef}
        className="ao-mailbox-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        data-testid="mailbox-modal"
        tabIndex={-1}
      >
        <header className="ao-mailbox-header">
          <div className="ao-mailbox-heading">
            <span className="ao-mailbox-kicker">RUN MAILBOX</span>
            <h2 id={titleId}>邮箱、线程与多 Run</h2>
            <p id={descId}>每个 Run 的消息、队列和已读状态独立保存；切换 Run 会先同步到 bridge。</p>
          </div>
          <div className="ao-mailbox-stats" aria-live="polite">
            <span>
              总未读 <b data-testid="mailbox-unread-total">{totalUnread}</b>
            </span>
            <span>
              当前筛选未读{' '}
              <b data-testid="mailbox-unread-filtered">{mailbox.loaded ? filteredUnread : '—'}</b>
            </span>
            <span>
              显示 <b>{mailbox.messages.length}</b>
            </span>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="ao-mailbox-close"
            aria-label="关闭邮箱"
            title="关闭邮箱"
            data-testid="mailbox-close"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="ao-mailbox-scroll">
          <section className="ao-mailbox-current" aria-label="当前 Run 信息">
            <div className="ao-mailbox-current-item" data-testid="mailbox-current-selected">
              <span className="ao-mailbox-current-label">当前选中</span>
              <strong>{selectedRun ? runTitle(selectedRun) : selectedRunId || '未选择 Run'}</strong>
              <div className="ao-mailbox-current-meta">
                {selectedRun ? <span>{runStatusText(selectedRun)}</span> : null}
                {selectedRunId ? <code>{selectedRunId}</code> : null}
                <span>未读 {selectedRunUnread}</span>
              </div>
            </div>

            <div className="ao-mailbox-current-item" data-testid="mailbox-current-bridge">
              <span className="ao-mailbox-current-label">当前 bridge Run</span>
              {bridgeError ? (
                <div className="ao-mailbox-current-error" role="alert">
                  <span>读取失败：{bridgeError}</span>
                  <button
                    type="button"
                    className="ao-mailbox-button is-small"
                    aria-label="重试读取当前 bridge Run"
                    disabled={bridgeLoading}
                    aria-busy={bridgeLoading || undefined}
                    onClick={() => void loadCurrentRun()}
                  >
                    {bridgeLoading ? '读取中…' : '重试'}
                  </button>
                </div>
              ) : bridgeLoading && !bridgeDisplayRun ? (
                <span className="ao-mailbox-loading-text" role="status">
                  正在读取…
                </span>
              ) : bridgeDisplayRun ? (
                <>
                  <strong>{runTitle(bridgeDisplayRun)}</strong>
                  <div className="ao-mailbox-current-meta">
                    <span>{runStatusText(bridgeDisplayRun)}</span>
                    <code>{bridgeDisplayRun.id}</code>
                  </div>
                  {bridgeLoading ? (
                    <span className="ao-mailbox-loading-text" role="status">
                      正在刷新…
                    </span>
                  ) : null}
                </>
              ) : (
                <strong>未绑定当前 Run</strong>
              )}
            </div>
          </section>

          <section className="ao-mailbox-section" aria-labelledby={runsHeadingId}>
            <div className="ao-mailbox-section-head">
              <div>
                <h3 id={runsHeadingId}>多 Run 管理</h3>
                <span role={refreshingRuns ? 'status' : undefined}>
                  {refreshingRuns
                    ? '正在刷新 Run…'
                    : `${runs.length} 个活动 Run${
                        bridgeCurrentRunId ? ` · bridge 当前 ${bridgeCurrentRunId}` : ''
                      }`}
                </span>
              </div>
              <button
                type="button"
                className="ao-mailbox-button"
                aria-label="刷新 Run 列表与当前 bridge Run"
                aria-busy={refreshingRuns || undefined}
                disabled={refreshingRuns || Boolean(switchingRunId)}
                onClick={() => void refreshRunList()}
              >
                {refreshingRuns ? '刷新中…' : '刷新 Run'}
              </button>
            </div>

            {runRefreshError ? (
              <div className="ao-mailbox-alert" role="alert">
                <span>刷新 Run 失败：{runRefreshError}</span>
                <button
                  type="button"
                  className="ao-mailbox-button is-danger is-small"
                  onClick={() => void refreshRunList()}
                  disabled={refreshingRuns}
                >
                  重试刷新
                </button>
              </div>
            ) : null}

            {runSwitchError ? (
              <div className="ao-mailbox-alert" role="alert" data-testid="mailbox-run-error">
                <span>{runSwitchError}</span>
                {failedRunId ? (
                  <button
                    type="button"
                    className="ao-mailbox-button is-danger is-small"
                    disabled={Boolean(switchingRunId)}
                    aria-busy={Boolean(switchingRunId) || undefined}
                    onClick={() => {
                      const failed = runs.find((run) => run.id === failedRunId);
                      if (failed) void switchRun(failed);
                    }}
                  >
                    {switchingRunId === failedRunId ? '重试中…' : '重试切换'}
                  </button>
                ) : null}
              </div>
            ) : null}

            {runNotice ? (
              <p className="ao-mailbox-notice" role="status">
                {runNotice}
              </p>
            ) : null}

            {runs.length ? (
              <div
                className="ao-mailbox-run-list"
                aria-live="polite"
                aria-busy={switchingRunId ? true : undefined}
              >
                {runs.map((run) => {
                  const selected = run.id === selectedRunId;
                  const bridgeCurrent = run.id === bridgeCurrentRunId;
                  const switching = switchingRunId === run.id;
                  const unread = unreadCountForRun(run);
                  return (
                    <button
                      key={run.id}
                      type="button"
                      className={`ao-mailbox-run${selected ? ' is-selected' : ''}`}
                      data-testid={`mailbox-run-${run.id}`}
                      aria-current={selected ? 'true' : undefined}
                      aria-busy={switching || undefined}
                      disabled={Boolean(switchingRunId) || refreshingRuns}
                      onClick={() => void switchRun(run)}
                    >
                      <span className="ao-mailbox-run-title">{runTitle(run)}</span>
                      <span className="ao-mailbox-run-meta">
                        <span>{runStatusText(run)}</span>
                        <code>{run.id}</code>
                        {typeof run.taskCount === 'number' ? (
                          <span>{run.taskCount} 任务</span>
                        ) : null}
                        {unread !== null ? <span>未读 {unread}</span> : null}
                      </span>
                      <span className="ao-mailbox-run-badges">
                        {selected ? (
                          <span className="ao-mailbox-chip is-accent">已选中</span>
                        ) : null}
                        {bridgeCurrent ? (
                          <span className="ao-mailbox-chip is-success">bridge 当前</span>
                        ) : null}
                        {switching ? (
                          <span className="ao-mailbox-chip is-warning">切换中…</span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="ao-mailbox-empty is-compact">还没有活动 Run。</div>
            )}
          </section>

          <section
            className="ao-mailbox-section"
            aria-labelledby={mailboxHeadingId}
            aria-busy={mailbox.loading || undefined}
          >
            <div className="ao-mailbox-section-head">
              <div>
                <h3 id={mailboxHeadingId}>邮箱与线程</h3>
                <span>{filteredSummary.length ? filteredSummary.join(' · ') : '全部消息'}</span>
              </div>
              <button
                type="button"
                className="ao-mailbox-button"
                aria-label="刷新当前 Run 邮箱"
                aria-busy={mailbox.loading || undefined}
                disabled={mailbox.loading || Boolean(readBusy) || !selectedRunId}
                onClick={refreshMailbox}
              >
                {mailbox.loading ? '读取中…' : '刷新邮箱'}
              </button>
            </div>

            <div className="ao-mailbox-filters">
              <label className="ao-mailbox-field" htmlFor={`${baseId}-thread`}>
                <span>线程</span>
                <select
                  id={`${baseId}-thread`}
                  data-testid="mailbox-filter-thread"
                  value={filters.threadId}
                  disabled={Boolean(readBusy)}
                  onChange={(event) =>
                    updateFilters({ ...filtersRef.current, threadId: event.target.value })
                  }
                >
                  <option value="">全部线程</option>
                  {threadOptions.map((option) => (
                    <option key={option.threadId} value={option.threadId}>
                      {option.threadId}
                      {option.count !== null ? ` · ${option.count} 条` : ''}
                      {option.unreadCount !== null ? ` · 未读 ${option.unreadCount}` : ''}
                    </option>
                  ))}
                </select>
              </label>

              <label className="ao-mailbox-field" htmlFor={`${baseId}-priority`}>
                <span>优先级</span>
                <select
                  id={`${baseId}-priority`}
                  data-testid="mailbox-filter-priority"
                  value={filters.priority}
                  disabled={Boolean(readBusy)}
                  onChange={(event) =>
                    updateFilters({ ...filtersRef.current, priority: event.target.value })
                  }
                >
                  <option value="">全部</option>
                  {MAILBOX_PRIORITIES.map((priority) => (
                    <option key={priority} value={priority}>
                      {priorityLabel(priority)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="ao-mailbox-checkbox" htmlFor={`${baseId}-unread`}>
                <input
                  id={`${baseId}-unread`}
                  type="checkbox"
                  data-testid="mailbox-filter-unread"
                  checked={filters.unreadOnly}
                  disabled={Boolean(readBusy)}
                  onChange={(event) =>
                    updateFilters({
                      ...filtersRef.current,
                      unreadOnly: event.target.checked
                    })
                  }
                />
                <span>仅未读</span>
              </label>

              <button
                type="button"
                className="ao-mailbox-button is-quiet"
                disabled={!hasFilters || Boolean(readBusy)}
                onClick={clearFilters}
              >
                清除筛选
              </button>
            </div>

            <div className="ao-mailbox-summary-row">
              <span>
                {mailbox.loading
                  ? '正在读取邮箱…'
                  : `显示 ${mailbox.messages.length} 条 · 筛选未读 ${filteredUnread} · Run 未读 ${totalUnread}`}
              </span>
              <button
                type="button"
                className="ao-mailbox-button is-primary"
                aria-label="将当前 Run 全部消息标为已读"
                aria-busy={readBusy === 'all' || undefined}
                disabled={markAllDisabled}
                onClick={() => void markRead({ all: true }, 'all', '全部标记为已读')}
              >
                {readBusy === 'all' ? '标记中…' : '全部标为已读'}
              </button>
            </div>

            {mailbox.error ? (
              <div className="ao-mailbox-alert" role="alert" data-testid="mailbox-error">
                <span>读取邮箱失败：{mailbox.error}</span>
                <button
                  type="button"
                  className="ao-mailbox-button is-danger is-small"
                  disabled={mailbox.loading || Boolean(readBusy)}
                  onClick={refreshMailbox}
                >
                  重新加载
                </button>
              </div>
            ) : null}

            {readError ? (
              <div className="ao-mailbox-alert" role="alert" data-testid="mailbox-read-error">
                <span>标记已读失败：{readError}</span>
                {readFailure ? (
                  <button
                    type="button"
                    className="ao-mailbox-button is-danger is-small"
                    disabled={Boolean(readBusy)}
                    onClick={retryRead}
                  >
                    重试已读
                  </button>
                ) : null}
              </div>
            ) : null}

            {readNotice ? (
              <p className="ao-mailbox-notice" role="status">
                {readNotice}
              </p>
            ) : null}

            {mailbox.threads.length ? (
              <div className="ao-mailbox-thread-list" aria-label="线程汇总">
                {mailbox.threads.map((thread) => {
                  const activeThread = filters.threadId === thread.threadId;
                  const busy = readBusy === `thread:${thread.threadId}`;
                  return (
                    <article
                      key={thread.threadId}
                      className={`ao-mailbox-thread${thread.unreadCount > 0 ? ' is-unread' : ''}`}
                      data-testid={`mailbox-thread-${thread.threadId}`}
                    >
                      <header>
                        <code>{thread.threadId}</code>
                        <span>共 {thread.count} 条</span>
                        <span className={thread.unreadCount > 0 ? 'is-unread-text' : undefined}>
                          未读 {thread.unreadCount}
                        </span>
                      </header>
                      <p>
                        {thread.priorities.length
                          ? thread.priorities.map(priorityLabel).join(' / ')
                          : '无优先级标记'}
                        {thread.latestAt ? ` · ${formatTime(thread.latestAt)}` : ''}
                      </p>
                      <div className="ao-mailbox-thread-actions">
                        <button
                          type="button"
                          className="ao-mailbox-button is-quiet is-small"
                          aria-label={
                            activeThread
                              ? `取消筛选线程 ${thread.threadId}`
                              : `仅查看线程 ${thread.threadId}`
                          }
                          disabled={Boolean(readBusy)}
                          onClick={() =>
                            updateFilters({
                              ...filtersRef.current,
                              threadId: activeThread ? '' : thread.threadId
                            })
                          }
                        >
                          {activeThread ? '取消线程筛选' : '查看线程'}
                        </button>
                        {thread.unreadCount > 0 ? (
                          <button
                            type="button"
                            className="ao-mailbox-button is-primary is-small"
                            aria-label={`将线程 ${thread.threadId} 标记为已读`}
                            aria-busy={busy || undefined}
                            disabled={Boolean(readBusy)}
                            onClick={() =>
                              void markRead(
                                { threadId: thread.threadId },
                                `thread:${thread.threadId}`,
                                '已标记整个线程为已读'
                              )
                            }
                          >
                            {busy ? '标记中…' : '整线程已读'}
                          </button>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : null}

            <div className="ao-mailbox-body" aria-live="polite">
              {mailbox.loading && mailbox.messages.length > 0 ? (
                <div className="ao-mailbox-loading-bar" role="status">
                  正在刷新邮箱，暂留当前内容…
                </div>
              ) : null}

              {mailbox.loading && mailbox.messages.length === 0 ? (
                <div className="ao-mailbox-empty" role="status" data-testid="mailbox-loading">
                  <span className="ao-mailbox-spinner" aria-hidden="true" />
                  正在读取邮箱…
                </div>
              ) : null}

              {showNoRun ? (
                <div className="ao-mailbox-empty" data-testid="mailbox-empty">
                  请选择一个 Run 后查看邮箱。
                </div>
              ) : null}

              {showMailboxEmpty ? (
                <div className="ao-mailbox-empty" data-testid="mailbox-empty">
                  <span>
                    {filteredEmpty ? '当前筛选没有邮箱消息。' : '这个 Run 还没有邮箱消息。'}
                  </span>
                  {filteredEmpty ? (
                    <button
                      type="button"
                      className="ao-mailbox-button is-small"
                      onClick={clearFilters}
                    >
                      清除筛选
                    </button>
                  ) : null}
                </div>
              ) : null}

              {mailbox.messages.length > 0 ? (
                <div className="ao-mailbox-message-list" data-testid="mailbox-message-list">
                  {mailbox.messages.map((message, index) => {
                    const key = String(message.id || `message-${index}`);
                    return (
                      <MailboxMessage
                        key={key}
                        message={message}
                        index={index}
                        baseId={baseId}
                        expanded={expandedMessages.has(key)}
                        readBusy={readBusy}
                        onToggleExpanded={toggleExpanded}
                        onMarkRead={markRead}
                      />
                    );
                  })}
                </div>
              ) : null}
            </div>
          </section>
        </div>
      </section>
    </div>
  );
}
