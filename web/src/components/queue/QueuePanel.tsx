import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { api } from '../../api/client';
import type { QueueMessage, Transcript } from '../../api/types';
import { useWorkspaceStore } from '../../store/workspaceStore';
import { errorMessage, formatTime } from '../../utils/format';
import type { QueuePanelProps } from '../contracts';
import './queue.css';

type QueueAction = 'edit' | 'cancel' | 'send-now';

interface QueueFilters {
  target: string;
  status: string;
  priority: string;
  threadId: string;
  unreadOnly: boolean;
}

interface QueueFeedback {
  tone: 'status' | 'error';
  text: string;
}

type QueueFocusTarget = 'edit' | 'cancel' | 'dismiss' | 'confirm' | 'send' | 'row';

interface TargetOption {
  id: string;
  label: string;
}

interface RefreshState {
  refreshTranscript?: (force?: boolean) => Promise<void> | void;
  refreshAll?: () => Promise<void> | void;
}

const EMPTY_FILTERS: QueueFilters = {
  target: '',
  status: '',
  priority: '',
  threadId: '',
  unreadOnly: false
};

const MODE_LABELS: Record<string, string> = {
  queue: '排队投递',
  immediate: '立即投递',
  interrupt: '打断重派'
};

const STATUS_LABELS: Record<string, string> = {
  queued: '待投递',
  delivering: '投递中',
  delivered: '已投递',
  cancelled: '已取消',
  failed: '失败'
};

const PRIORITY_META: Record<string, { label: string; rank: number }> = {
  urgent: { label: '紧急', rank: 3 },
  high: { label: '高', rank: 2 },
  normal: { label: '普通', rank: 1 },
  low: { label: '低', rank: 0 }
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function normalizeText(value: unknown): string {
  return String(value ?? '').trim();
}

function normalizedStatus(row: QueueMessage): string {
  return normalizeText(row.status).toLowerCase() || 'queued';
}

function normalizedPriority(row: QueueMessage): string {
  const raw = normalizeText(row.priority).toLowerCase();
  return raw && PRIORITY_META[raw] ? raw : 'normal';
}

function queueTargetKey(row: QueueMessage): string {
  return normalizeText(row.target) || 'coordinator';
}

function isCoordinatorRow(row: QueueMessage): boolean {
  return (
    queueTargetKey(row) === 'coordinator' ||
    normalizeText(row.targetType).toLowerCase() === 'coordinator'
  );
}

function resolveTargetLabel(row: QueueMessage, transcript: Transcript): string {
  if (isCoordinatorRow(row)) return '协调者';
  const target = queueTargetKey(row);
  const worker =
    (transcript.workers || []).find((candidate) => candidate.id === target) ||
    (transcript.dispatches || []).find((candidate) => candidate.id === target);
  const label =
    normalizeText(worker?.agentName) ||
    normalizeText(row.targetLabel) ||
    normalizeText(row.target) ||
    target;
  return label === target ? `Worker · ${target}` : `Worker · ${label}`;
}

function selectQueueRows(transcript: Transcript | null): QueueMessage[] {
  if (!transcript) return [];
  const candidates: unknown[] = [
    transcript.queue,
    transcript.messageQueue,
    transcript.run?.messageQueue
  ];
  const selected =
    candidates.find(
      (candidate) => Array.isArray(candidate) && candidate.some((row) => isRecord(row))
    ) ||
    candidates.find((candidate) => Array.isArray(candidate)) ||
    [];

  return (selected as unknown[])
    .filter(isRecord)
    .map(
      (row) =>
        ({
          ...row,
          id: typeof row.id === 'string' ? row.id : normalizeText(row.id)
        }) as QueueMessage
    )
    .sort((left, right) => {
      const orderDiff = (Number(left.order) || 0) - (Number(right.order) || 0);
      if (orderDiff) return orderDiff;
      const createdDiff = normalizeText(left.createdAt).localeCompare(
        normalizeText(right.createdAt)
      );
      if (createdDiff) return createdDiff;
      return normalizeText(left.id).localeCompare(normalizeText(right.id));
    });
}

function refreshQueueContext(): void {
  try {
    const state = useWorkspaceStore.getState?.() as unknown as RefreshState | undefined;
    if (!state) return;
    const pending =
      typeof state.refreshTranscript === 'function'
        ? state.refreshTranscript(true)
        : typeof state.refreshAll === 'function'
          ? state.refreshAll()
          : undefined;
    if (pending && typeof pending.catch === 'function') {
      void pending.catch(() => undefined);
    }
  } catch {
    // Refresh is best effort; the authoritative action result is already visible.
  }
}

function deliveryActionLabel(value: string): string {
  if (value === 'followup') return 'keep-open 续作已启动';
  if (value === 'steered') return '已停止旧 Worker 并重派';
  if (value === 'coordinator_turn') return '协调者本轮已读取';
  return value;
}

function setRefEntry<T extends HTMLElement>(
  store: Record<string, T | null>,
  id: string,
  node: T | null
): void {
  if (node) store[id] = node;
  else delete store[id];
}

export function QueuePanel({ transcript }: QueuePanelProps) {
  const sourceRows = useMemo(() => selectQueueRows(transcript), [transcript]);
  const runId = normalizeText(transcript?.run?.id);
  const panelId = useId();

  const [expanded, setExpanded] = useState(
    () => typeof window === 'undefined' || window.innerWidth > 640
  );
  const [filters, setFilters] = useState<QueueFilters>(EMPTY_FILTERS);
  const [optimistic, setOptimistic] = useState<Record<string, QueueMessage>>({});
  const [editDrafts, setEditDrafts] = useState<Record<string, string>>({});
  const [confirmCancel, setConfirmCancel] = useState<Record<string, boolean>>({});
  const [busyById, setBusyById] = useState<Record<string, QueueAction | undefined>>({});
  const [feedbackById, setFeedbackById] = useState<Record<string, QueueFeedback | undefined>>({});

  const mountedRef = useRef(true);
  const runIdRef = useRef(runId);
  const busyRef = useRef(new Map<string, QueueAction>());
  const editInputRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const focusEditIdRef = useRef('');
  const editButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const cancelButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const dismissCancelRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const confirmCancelRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const sendButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const rowRefs = useRef<Record<string, HTMLElement | null>>({});
  const [focusRequest, setFocusRequest] = useState<{ id: string; target: QueueFocusTarget } | null>(
    null
  );
  runIdRef.current = runId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setOptimistic({});
  }, [transcript]);

  useEffect(() => {
    busyRef.current.clear();
    setExpanded(typeof window === 'undefined' || window.innerWidth > 640);
    setFilters(EMPTY_FILTERS);
    setEditDrafts({});
    setConfirmCancel({});
    setBusyById({});
    setFeedbackById({});
    focusEditIdRef.current = '';
    setFocusRequest(null);
  }, [runId]);

  useEffect(() => {
    const focusId = focusEditIdRef.current;
    if (!focusId || !hasOwn(editDrafts, focusId) || busyById[focusId]) return;
    const input = editInputRefs.current[focusId];
    if (!input) return;
    focusEditIdRef.current = '';
    input.focus();
    const end = input.value.length;
    try {
      input.setSelectionRange(end, end);
    } catch {
      // Selection APIs are best effort for non-text inputs in test environments.
    }
  }, [editDrafts, busyById]);

  useEffect(() => {
    if (!focusRequest) return;
    const { id, target } = focusRequest;
    let element: HTMLElement | null = null;
    if (target === 'edit') element = editButtonRefs.current[id] || null;
    else if (target === 'cancel') element = cancelButtonRefs.current[id] || null;
    else if (target === 'dismiss') element = dismissCancelRefs.current[id] || null;
    else if (target === 'confirm') element = confirmCancelRefs.current[id] || null;
    else if (target === 'send') element = sendButtonRefs.current[id] || null;
    else element = rowRefs.current[id] || null;

    if (!element) return;
    if ('disabled' in element && (element as HTMLButtonElement).disabled) return;
    element.focus();
    setFocusRequest(null);
  }, [busyById, confirmCancel, editDrafts, focusRequest]);

  const rows = useMemo(() => {
    return sourceRows.map((row) =>
      row.id && optimistic[row.id] ? { ...row, ...optimistic[row.id] } : row
    );
  }, [sourceRows, optimistic]);

  const targets = useMemo<TargetOption[]>(() => {
    if (!transcript) return [];
    const map = new Map<string, string>();
    for (const row of rows) {
      const id = queueTargetKey(row);
      if (!map.has(id)) map.set(id, resolveTargetLabel(row, transcript));
    }
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }));
  }, [rows, transcript]);

  const threads = useMemo(() => {
    const values = new Set<string>();
    for (const row of rows) {
      const value = normalizeText(row.threadId || row.thread_id);
      if (value) values.add(value);
    }
    return Array.from(values);
  }, [rows]);

  const hasAnyReadState = useMemo(
    () => rows.some((row) => hasOwn(row, 'read') || hasOwn(row, 'unread')),
    [rows]
  );

  const filteredRows = useMemo(() => {
    return rows.filter((row) => {
      const target = queueTargetKey(row);
      const status = normalizedStatus(row);
      const priority = normalizedPriority(row);
      const threadId = normalizeText(row.threadId || row.thread_id);
      const hasReadState = hasOwn(row, 'read') || hasOwn(row, 'unread');
      const unread = hasOwn(row, 'unread') ? Boolean(row.unread) : !row.read;

      if (filters.target && target !== filters.target) return false;
      if (filters.status === 'undelivered') {
        if (status === 'delivered' || status === 'cancelled') return false;
      } else if (filters.status && status !== filters.status) {
        return false;
      }
      if (filters.priority && priority !== filters.priority) return false;
      if (filters.threadId && threadId !== filters.threadId) return false;
      if (filters.unreadOnly && hasReadState && !unread) return false;
      return true;
    });
  }, [rows, filters]);

  const activeFilterCount = [
    filters.target,
    filters.status,
    filters.priority,
    filters.threadId,
    filters.unreadOnly ? 'unread' : ''
  ].filter(Boolean).length;

  const pendingCount = rows.filter((row) => {
    const status = normalizedStatus(row);
    return status === 'queued' || status === 'delivering';
  }).length;
  const deliveredCount = rows.filter((row) => normalizedStatus(row) === 'delivered').length;

  function clearFeedback(id: string) {
    setFeedbackById((previous) => {
      if (!previous[id]) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }

  function setFeedback(id: string, tone: QueueFeedback['tone'], text: string) {
    setFeedbackById((previous) => ({ ...previous, [id]: { tone, text } }));
  }

  function acquireBusy(id: string, action: QueueAction): boolean {
    if (!id || busyRef.current.has(id)) return false;
    busyRef.current.set(id, action);
    setBusyById((previous) => ({ ...previous, [id]: action }));
    clearFeedback(id);
    return true;
  }

  function releaseBusy(id: string) {
    busyRef.current.delete(id);
    if (!mountedRef.current) return;
    setBusyById((previous) => {
      if (!previous[id]) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }

  function applyReturnedMessage(
    id: string,
    data: Record<string, unknown>,
    fallback: Partial<QueueMessage>
  ) {
    const returned = isRecord(data.message)
      ? data.message
      : isRecord(data.queueMessage)
        ? data.queueMessage
        : {};
    setOptimistic((previous) => ({
      ...previous,
      [id]: {
        ...(previous[id] || {}),
        ...fallback,
        ...returned,
        id
      } as QueueMessage
    }));
  }

  function startEdit(row: QueueMessage) {
    const id = row.id;
    if (!id || normalizedStatus(row) !== 'queued' || busyRef.current.has(id)) return;
    focusEditIdRef.current = id;
    setConfirmCancel((previous) => ({ ...previous, [id]: false }));
    setEditDrafts((previous) => ({ ...previous, [id]: String(row.text ?? '') }));
    clearFeedback(id);
  }

  function cancelEdit(id: string) {
    if (busyRef.current.has(id)) return;
    setEditDrafts((previous) => {
      if (!hasOwn(previous, id)) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
    clearFeedback(id);
    setFocusRequest({ id, target: 'edit' });
  }

  async function saveEdit(row: QueueMessage) {
    const id = row.id;
    if (!id || normalizedStatus(row) !== 'queued' || busyRef.current.has(id)) return;
    const draft = editDrafts[id] ?? String(row.text ?? '');
    const trimmed = draft.trim();
    if (!trimmed) {
      setFeedback(id, 'error', '消息内容不能为空。');
      editInputRefs.current[id]?.focus();
      return;
    }
    if (trimmed === String(row.text ?? '').trim()) {
      setFeedback(id, 'error', '消息内容未变化。');
      editInputRefs.current[id]?.focus();
      return;
    }

    const requestRunId = runIdRef.current;
    if (!requestRunId || !acquireBusy(id, 'edit')) return;
    let saved = false;
    try {
      const data = await api.editQueueMessage(requestRunId, id, trimmed);
      if (!mountedRef.current || runIdRef.current !== requestRunId) return;
      applyReturnedMessage(id, data, { text: trimmed, status: 'queued' });
      setEditDrafts((previous) => {
        if (!hasOwn(previous, id)) return previous;
        const next = { ...previous };
        delete next[id];
        return next;
      });
      setFeedback(id, 'status', '已保存修改');
      saved = true;
      refreshQueueContext();
    } catch (err) {
      if (!mountedRef.current || runIdRef.current !== requestRunId) return;
      focusEditIdRef.current = id;
      setFeedback(id, 'error', errorMessage(err));
    } finally {
      releaseBusy(id);
      if (mountedRef.current && saved) setFocusRequest({ id, target: 'edit' });
    }
  }

  function requestCancel(row: QueueMessage) {
    const id = row.id;
    if (!id || normalizedStatus(row) !== 'queued' || busyRef.current.has(id)) return;
    clearFeedback(id);
    setConfirmCancel((previous) => ({ ...previous, [id]: true }));
    setFocusRequest({ id, target: 'dismiss' });
  }

  function dismissCancel(id: string) {
    if (busyRef.current.has(id)) return;
    setConfirmCancel((previous) => ({ ...previous, [id]: false }));
    setFocusRequest({ id, target: 'cancel' });
  }

  async function confirmCancelMessage(row: QueueMessage) {
    const id = row.id;
    if (!id || normalizedStatus(row) !== 'queued' || busyRef.current.has(id)) return;
    const requestRunId = runIdRef.current;
    if (!requestRunId || !acquireBusy(id, 'cancel')) return;
    let cancelled = false;
    try {
      const data = await api.cancelQueueMessage(requestRunId, id);
      if (!mountedRef.current || runIdRef.current !== requestRunId) return;
      applyReturnedMessage(id, data, { status: 'cancelled' });
      setConfirmCancel((previous) => ({ ...previous, [id]: false }));
      setEditDrafts((previous) => {
        if (!hasOwn(previous, id)) return previous;
        const next = { ...previous };
        delete next[id];
        return next;
      });
      setFeedback(id, 'status', '已取消消息');
      cancelled = true;
      refreshQueueContext();
    } catch (err) {
      if (!mountedRef.current || runIdRef.current !== requestRunId) return;
      setFeedback(id, 'error', errorMessage(err));
    } finally {
      releaseBusy(id);
      if (mountedRef.current && runIdRef.current === requestRunId) {
        setFocusRequest({ id, target: cancelled ? 'row' : 'confirm' });
      }
    }
  }

  async function sendNow(row: QueueMessage) {
    const id = row.id;
    if (!id || normalizedStatus(row) !== 'queued' || busyRef.current.has(id)) return;
    const requestRunId = runIdRef.current;
    if (!requestRunId || !acquireBusy(id, 'send-now')) return;
    let delivered = false;
    let succeeded = false;
    try {
      const data = await api.sendQueueMessageNow(requestRunId, id);
      if (!mountedRef.current || runIdRef.current !== requestRunId) return;
      const returned = isRecord(data.message)
        ? data.message
        : isRecord(data.queueMessage)
          ? data.queueMessage
          : {};
      delivered =
        data.delivered === true ||
        (!hasOwn(data, 'delivered') && normalizeText(returned.status) === 'delivered');
      const note = normalizeText(data.note);
      applyReturnedMessage(id, data, delivered ? { status: 'delivered' } : {});
      setConfirmCancel((previous) => ({ ...previous, [id]: false }));
      setFeedback(
        id,
        'status',
        delivered
          ? note
            ? `已投递 · ${note}`
            : '已投递'
          : `已请求立即发送${note ? ` · ${note}` : ' · 等待当前轮次结束'}`
      );
      succeeded = true;
      refreshQueueContext();
    } catch (err) {
      if (!mountedRef.current || runIdRef.current !== requestRunId) return;
      setFeedback(id, 'error', errorMessage(err));
    } finally {
      releaseBusy(id);
      if (mountedRef.current && runIdRef.current === requestRunId) {
        setFocusRequest({
          id,
          target: !succeeded ? 'send' : delivered ? 'row' : 'send'
        });
      }
    }
  }

  function handleEditorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>, row: QueueMessage) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelEdit(row.id);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      void saveEdit(row);
    }
  }

  if (!rows.length) return null;

  return (
    <section
      className="ao-queue-panel"
      aria-label="消息队列"
      data-testid="queue-panel"
      data-run-id={runId}
    >
      <header className="ao-queue-header">
        <h2 className="ao-queue-heading">
          <button
            type="button"
            className="ao-queue-toggle"
            aria-expanded={expanded}
            aria-controls={panelId}
            aria-label={`${expanded ? '收起' : '展开'}消息队列`}
            onClick={() => setExpanded((value) => !value)}
          >
            <span className="ao-queue-chevron" aria-hidden="true">
              {expanded ? '▾' : '▸'}
            </span>
            <span>消息队列</span>
          </button>
        </h2>
        <div className="ao-queue-summary" aria-label="队列概况">
          <span className="ao-queue-count">{rows.length} 条</span>
          {pendingCount ? <span>待处理 {pendingCount}</span> : null}
          {deliveredCount ? <span>已投递 {deliveredCount}</span> : null}
          {activeFilterCount ? (
            <span>
              显示 {filteredRows.length} / {rows.length}
            </span>
          ) : null}
        </div>
      </header>

      <div id={panelId} className="ao-queue-body" hidden={!expanded}>
        <div className="ao-queue-filters" role="group" aria-label="队列筛选">
          <label className="ao-queue-filter">
            <span>目标</span>
            <select
              aria-label="按目标筛选"
              value={filters.target}
              onChange={(event) =>
                setFilters((previous) => ({ ...previous, target: event.target.value }))
              }
            >
              <option value="">全部目标</option>
              {targets.map((target) => (
                <option key={target.id} value={target.id}>
                  {target.label}
                </option>
              ))}
            </select>
          </label>

          <label className="ao-queue-filter">
            <span>状态</span>
            <select
              aria-label="按状态筛选"
              value={filters.status}
              onChange={(event) =>
                setFilters((previous) => ({ ...previous, status: event.target.value }))
              }
            >
              <option value="">全部状态</option>
              <option value="undelivered">仅未投递</option>
              <option value="queued">待投递</option>
              <option value="delivering">投递中</option>
              <option value="delivered">已投递</option>
              <option value="cancelled">已取消</option>
              <option value="failed">失败</option>
            </select>
          </label>

          <label className="ao-queue-filter">
            <span>优先级</span>
            <select
              aria-label="按优先级筛选"
              value={filters.priority}
              onChange={(event) =>
                setFilters((previous) => ({ ...previous, priority: event.target.value }))
              }
            >
              <option value="">全部优先级</option>
              {(['urgent', 'high', 'normal', 'low'] as const).map((priority) => (
                <option key={priority} value={priority}>
                  {PRIORITY_META[priority].label} · {priority}
                </option>
              ))}
            </select>
          </label>

          {threads.length ? (
            <label className="ao-queue-filter">
              <span>线程</span>
              <select
                aria-label="按线程筛选"
                value={filters.threadId}
                onChange={(event) =>
                  setFilters((previous) => ({ ...previous, threadId: event.target.value }))
                }
              >
                <option value="">全部线程</option>
                {threads.map((threadId) => (
                  <option key={threadId} value={threadId}>
                    {threadId}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {hasAnyReadState ? (
            <label className="ao-queue-unread">
              <input
                type="checkbox"
                checked={filters.unreadOnly}
                onChange={(event) =>
                  setFilters((previous) => ({ ...previous, unreadOnly: event.target.checked }))
                }
              />
              <span>仅未读</span>
            </label>
          ) : null}

          {activeFilterCount ? (
            <button
              type="button"
              className="ao-queue-clear-filter"
              onClick={() => setFilters(EMPTY_FILTERS)}
            >
              清除筛选
            </button>
          ) : null}
        </div>

        {filteredRows.length ? (
          <div className="ao-queue-list" aria-live="polite">
            {filteredRows.map((row, index) => {
              const id = row.id;
              const key = id || `queue-row-${index}`;
              const status = normalizedStatus(row);
              const queued = status === 'queued';
              const mode = normalizeText(row.mode).toLowerCase() || 'queue';
              const modeLabel = MODE_LABELS[mode] || mode;
              const statusLabel = STATUS_LABELS[status] || status || '未知';
              const priority = normalizedPriority(row);
              const priorityMeta = PRIORITY_META[priority];
              const orderNumber = Number(row.order);
              const orderLabel =
                Number.isFinite(orderNumber) && orderNumber > 0 ? String(orderNumber) : '—';
              const targetLabel = resolveTargetLabel(row, transcript as Transcript);
              const threadId = normalizeText(row.threadId || row.thread_id);
              const hasReadState = hasOwn(row, 'read') || hasOwn(row, 'unread');
              const unread = hasOwn(row, 'unread') ? Boolean(row.unread) : !row.read;
              const routeBits = [
                normalizeText(row.providerId) ? `Provider ${normalizeText(row.providerId)}` : '',
                normalizeText(row.model) ? `模型 ${normalizeText(row.model)}` : '',
                normalizeText(row.effort) ? `Effort ${normalizeText(row.effort)}` : ''
              ].filter(Boolean);
              const deliveryBits = [
                normalizeText(row.deliveredAt)
                  ? `投递时间 ${formatTime(normalizeText(row.deliveredAt))}`
                  : '',
                normalizeText(row.deliveryAction)
                  ? deliveryActionLabel(normalizeText(row.deliveryAction))
                  : '',
                normalizeText(row.deliveredToDispatchId)
                  ? `已投递 dispatch ${normalizeText(row.deliveredToDispatchId)}`
                  : '',
                normalizeText(row.deliveryNote) ? `回执：${normalizeText(row.deliveryNote)}` : ''
              ].filter(Boolean);
              const creator = normalizeText(row.createdBy) || normalizeText(row.source);
              const busyAction = busyById[id];
              const editing = queued && Boolean(id) && hasOwn(editDrafts, id);
              const draft = editing ? editDrafts[id] : '';
              const confirming = queued && Boolean(id) && Boolean(confirmCancel[id]);
              const feedback = feedbackById[id];
              const itemBusy = Boolean(busyAction);

              return (
                <article
                  key={key}
                  ref={id ? (node) => setRefEntry(rowRefs.current, id, node) : undefined}
                  className={`ao-queue-item is-${status}`}
                  data-testid="queue-item"
                  data-queue-id={id}
                  data-queue-target={queueTargetKey(row)}
                  data-queue-mode={mode}
                  data-queue-status={status}
                  data-queue-priority={priority}
                  data-queue-order={orderNumber > 0 ? orderNumber : ''}
                  aria-busy={itemBusy ? true : undefined}
                  tabIndex={id ? -1 : undefined}
                >
                  <header className="ao-queue-item-head">
                    <span className="ao-queue-order">#{orderLabel}</span>
                    <span className={`ao-queue-chip is-mode-${mode}`}>{modeLabel}</span>
                    <span className={`ao-queue-chip is-status-${status}`}>{statusLabel}</span>
                    <span className={`ao-queue-chip is-priority-${priority}`}>
                      {priorityMeta.label} · {priority}
                    </span>
                    <span className="ao-queue-target">目标 {targetLabel}</span>
                    {threadId ? (
                      <span className="ao-queue-meta-chip" title={threadId}>
                        线程 {threadId}
                      </span>
                    ) : null}
                    {hasReadState ? (
                      <span className={`ao-queue-meta-chip ${unread ? 'is-unread' : 'is-read'}`}>
                        {unread ? '未读' : '已读'}
                      </span>
                    ) : null}
                    {row.keepOpen ? <span className="ao-queue-meta-chip">keep-open</span> : null}
                  </header>

                  {editing ? (
                    <div className="ao-queue-editor">
                      <textarea
                        ref={(node) => {
                          editInputRefs.current[id] = node;
                        }}
                        rows={3}
                        value={draft}
                        disabled={itemBusy}
                        aria-label={`编辑第 ${orderLabel} 条发给${targetLabel}的消息`}
                        aria-describedby={
                          feedback?.tone === 'error' ? `${panelId}-${id}-error` : undefined
                        }
                        onChange={(event) =>
                          setEditDrafts((previous) => ({
                            ...previous,
                            [id]: event.target.value
                          }))
                        }
                        onKeyDown={(event) => handleEditorKeyDown(event, row)}
                      />
                      <div className="ao-queue-actions">
                        <button
                          type="button"
                          className="ao-queue-button is-primary"
                          disabled={itemBusy}
                          aria-busy={busyAction === 'edit' ? true : undefined}
                          aria-label={`保存第 ${orderLabel} 条发给${targetLabel}的消息`}
                          onClick={() => void saveEdit(row)}
                        >
                          {busyAction === 'edit' ? '保存中…' : '保存'}
                        </button>
                        <button
                          type="button"
                          className="ao-queue-button"
                          disabled={itemBusy}
                          aria-label={`取消编辑第 ${orderLabel} 条发给${targetLabel}的消息`}
                          onClick={() => cancelEdit(id)}
                        >
                          取消编辑
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="ao-queue-text">{String(row.text ?? '') || '（无正文）'}</p>
                  )}

                  {creator ||
                  row.createdAt ||
                  row.editedAt ||
                  row.parentMessageId ||
                  row.forwardedFromTarget ? (
                    <div className="ao-queue-item-meta">
                      {creator ? <span>来自 {creator}</span> : null}
                      {row.createdAt ? (
                        <time dateTime={String(row.createdAt)}>
                          {formatTime(String(row.createdAt))}
                        </time>
                      ) : null}
                      {row.editedAt ? <span>已编辑 {formatTime(String(row.editedAt))}</span> : null}
                      {row.parentMessageId ? <span>回复 {String(row.parentMessageId)}</span> : null}
                      {row.forwardedFromTarget ? (
                        <span>由 {String(row.forwardedFromTarget)} 顺序转交</span>
                      ) : null}
                    </div>
                  ) : null}

                  {routeBits.length ? (
                    <p className="ao-queue-detail">请求路由：{routeBits.join(' · ')}</p>
                  ) : null}
                  {queued && normalizeText(row.deferredReason) ? (
                    <p className="ao-queue-detail">延迟原因：{normalizeText(row.deferredReason)}</p>
                  ) : null}
                  {normalizeText(row.blockedReason) ? (
                    <p className="ao-queue-detail is-warning">
                      阻断条件：{normalizeText(row.blockedReason)}
                    </p>
                  ) : null}
                  {deliveryBits.length ? (
                    <p className="ao-queue-detail">{deliveryBits.join(' · ')}</p>
                  ) : null}
                  {normalizeText(row.error) ? (
                    <p className="ao-queue-detail is-error" role="alert">
                      {normalizeText(row.error)}
                    </p>
                  ) : null}

                  {itemBusy ? (
                    <p className="ao-queue-feedback" role="status">
                      {busyAction === 'edit'
                        ? '正在保存修改…'
                        : busyAction === 'cancel'
                          ? '正在取消消息…'
                          : '正在立即发送…'}
                    </p>
                  ) : null}
                  {feedback ? (
                    <p
                      id={feedback.tone === 'error' ? `${panelId}-${id}-error` : undefined}
                      className={`ao-queue-feedback ${
                        feedback.tone === 'error' ? 'is-error' : 'is-status'
                      }`}
                      role={feedback.tone === 'error' ? 'alert' : 'status'}
                    >
                      {feedback.text}
                    </p>
                  ) : null}

                  {queued && id && !editing ? (
                    confirming ? (
                      <div
                        className="ao-queue-actions"
                        role="group"
                        aria-label={`确认取消第 ${orderLabel} 条发给${targetLabel}的消息`}
                        onKeyDown={(event) => {
                          if (event.key !== 'Escape') return;
                          event.preventDefault();
                          event.stopPropagation();
                          if (itemBusy) return;
                          dismissCancel(id);
                        }}
                      >
                        <button
                          ref={(node) => setRefEntry(confirmCancelRefs.current, id, node)}
                          type="button"
                          className="ao-queue-button is-danger"
                          disabled={itemBusy}
                          aria-busy={busyAction === 'cancel' ? true : undefined}
                          aria-label={`确认取消第 ${orderLabel} 条发给${targetLabel}的消息`}
                          onClick={() => void confirmCancelMessage(row)}
                        >
                          {busyAction === 'cancel' ? '取消中…' : '确认取消'}
                        </button>
                        <button
                          ref={(node) => setRefEntry(dismissCancelRefs.current, id, node)}
                          type="button"
                          className="ao-queue-button"
                          disabled={itemBusy}
                          aria-label={`暂不取消第 ${orderLabel} 条发给${targetLabel}的消息`}
                          onClick={() => dismissCancel(id)}
                        >
                          返回
                        </button>
                      </div>
                    ) : (
                      <div className="ao-queue-actions">
                        <button
                          ref={(node) => setRefEntry(editButtonRefs.current, id, node)}
                          type="button"
                          className="ao-queue-button"
                          disabled={itemBusy}
                          aria-label={`编辑第 ${orderLabel} 条发给${targetLabel}的消息`}
                          onClick={() => startEdit(row)}
                        >
                          编辑
                        </button>
                        <button
                          ref={(node) => setRefEntry(cancelButtonRefs.current, id, node)}
                          type="button"
                          className="ao-queue-button is-danger"
                          disabled={itemBusy}
                          aria-label={`取消第 ${orderLabel} 条发给${targetLabel}的消息`}
                          onClick={() => requestCancel(row)}
                        >
                          取消
                        </button>
                        <button
                          ref={(node) => setRefEntry(sendButtonRefs.current, id, node)}
                          type="button"
                          className="ao-queue-button is-primary"
                          disabled={itemBusy}
                          aria-busy={busyAction === 'send-now' ? true : undefined}
                          aria-label={`立即发送第 ${orderLabel} 条发给${targetLabel}的消息`}
                          onClick={() => void sendNow(row)}
                        >
                          {busyAction === 'send-now' ? '发送中…' : '立即发送'}
                        </button>
                      </div>
                    )
                  ) : null}
                </article>
              );
            })}
          </div>
        ) : (
          <div className="ao-queue-empty" role="status">
            当前筛选没有匹配的队列消息。
          </div>
        )}
      </div>
    </section>
  );
}
