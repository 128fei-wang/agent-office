import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent as ReactMouseEvent
} from 'react';
import { api } from '../../api/client';
import { Modal } from '../modal/Modal';
import { DeliveryCard } from '../worktrees/DeliveryCard';
import { normalizeDelivery, type DeliveryData } from '../worktrees/deliveryUtils';
import type {
  AcceptTaskResult,
  AgentSessionWorkerDetail,
  AgentSessionWorkerDetailResponse,
  AgentSessionWorkerEvent,
  AgentSessionWorkerLiveness,
  AgentSessionWorkerObservation,
  AgentSessionWorkerSummary
} from '../../api/types';
import {
  canFollowUp,
  canRelease,
  canRetry,
  canStop,
  describeAcceptResult,
  describeWorkerError,
  eventKindLabel,
  eventTextSummary,
  filterWorkerEvents,
  followupMode,
  formatLogForCopy,
  formatWorkerDuration,
  gateKindLabel,
  isWorkerToolEvent,
  mergeWorkerEvents,
  normalizeWorkerDetailResponse,
  normalizeWorkerEventsResponse,
  summarizeToolInput,
  toolEventTitle,
  workerStatusLabel,
  workerStatusTone,
  type AcceptResultTone
} from './workerDetailUtils';
import './workerDetail.css';

const PAGE_LIMIT = 100;
const MAX_INITIAL_PAGES = 10;
const MAX_STORED_EVENTS = 1000;
const MAX_VISIBLE_EVENTS = 500;
const CONFIRM_TIMEOUT_MS = 4000;
const COPY_FEEDBACK_MS = 2000;

type BusyAction = 'stop' | 'retry' | 'release' | 'accept' | 'followup' | `gate:${string}`;

const FOLLOWUP_STATUS_LABELS: Record<string, string> = {
  queued: '已排队',
  queue: '已排队',
  delivering: '投递中',
  delivered: '已投递',
  sent: '已发送',
  accepted: '已接收',
  immediate: '已发送',
  interrupt: '已发送并打断',
  interrupted: '已发送并打断',
  ok: '已发送'
};

export interface WorkerDetailDrawerProps {
  open: boolean;
  sessionId: string;
  dispatchId: string | null;
  initialTitle?: string;
  focusGateId?: string;
  pollMs?: number;
  onClose: () => void;
  onChanged?: () => void;
  onOpenBoard?: (runId: string) => void;
}

interface ActionContext {
  viewToken: number;
  targetSessionId: string;
  targetDispatchId: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function textValue(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function responseFailed(value: unknown): boolean {
  return isRecord(value) && value.ok === false;
}

function followupStatusText(response: unknown): string {
  const rawStatus = isRecord(response) ? textValue(response.status) : '';
  if (/[\u4e00-\u9fff]/.test(rawStatus)) return rawStatus;
  const status = rawStatus.toLowerCase();
  if (!status) return '已发送';
  return FOLLOWUP_STATUS_LABELS[status] || `已发送（${textValue(status)}）`;
}

function formatToolValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    try {
      return String(value);
    } catch {
      return '无法显示该参数';
    }
  }
}

function truncateForHint(value: string, maxChars = 160): string {
  const chars = Array.from(value.trim());
  if (chars.length <= maxChars) return chars.join('');
  return `${chars.slice(0, maxChars).join('')}…`;
}

function permissionModeLabel(mode: string): string {
  const labels: Record<string, string> = {
    supervised: '每次确认',
    'auto-edits': '自动编辑',
    auto: '自动',
    full: '完全访问'
  };
  return labels[mode] || mode || '—';
}

function uniqueFiles(
  detail: AgentSessionWorkerDetail | null,
  worker: AgentSessionWorkerSummary | null
) {
  const source = detail && detail.files.length > 0 ? detail.files : (worker?.changedFiles ?? []);
  const seen = new Set<string>();
  const files: string[] = [];
  for (const item of source) {
    const file = textValue(item);
    if (!file || seen.has(file)) continue;
    seen.add(file);
    files.push(file);
  }
  return files;
}

export function WorkerDetailDrawer({
  open,
  sessionId,
  dispatchId,
  initialTitle,
  focusGateId,
  pollMs = 3000,
  onClose,
  onChanged,
  onOpenBoard
}: WorkerDetailDrawerProps): JSX.Element | null {
  const baseId = useId();
  const headingId = `${baseId}-heading`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  const logListRef = useRef<HTMLDivElement>(null);
  const gateRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const sessionIdRef = useRef(sessionId);
  const dispatchIdRef = useRef(dispatchId);
  const viewTokenRef = useRef(0);
  const loadTokenRef = useRef(0);
  const dataRequestSeqRef = useRef(0);
  const pollLockRef = useRef(false);
  const actionLockRef = useRef(false);
  const refreshingRef = useRef(false);
  const cursorRef = useRef(0);
  const stickToBottomRef = useRef(true);
  const previousEventCountRef = useRef(0);
  const previousFilteredCountRef = useRef(0);
  const previousSearchRef = useRef('');
  const copyTimerRef = useRef<number | null>(null);
  const deliverySequenceRef = useRef(0);

  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const [worker, setWorker] = useState<AgentSessionWorkerSummary | null>(null);
  const [detail, setDetail] = useState<AgentSessionWorkerDetail | null>(null);
  const [events, setEvents] = useState<AgentSessionWorkerEvent[]>([]);
  const [cursor, setCursor] = useState(0);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [total, setTotal] = useState(0);
  const [liveness, setLiveness] = useState<AgentSessionWorkerLiveness>({});
  const [observation, setObservation] = useState<AgentSessionWorkerObservation>({});
  const [refreshing, setRefreshing] = useState(false);
  const [busyAction, setBusyAction] = useState<BusyAction | null>(null);
  const [actionError, setActionError] = useState('');
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [confirmingRelease, setConfirmingRelease] = useState(false);
  const [gateAnswers, setGateAnswers] = useState<Record<string, string>>({});
  const [gateError, setGateError] = useState('');
  const [gateSuccess, setGateSuccess] = useState('');
  const [acceptResult, setAcceptResult] = useState<{
    tone: AcceptResultTone;
    message: string;
  } | null>(null);
  const [acceptError, setAcceptError] = useState('');
  const [followupText, setFollowupText] = useState('');
  const [followupStatus, setFollowupStatus] = useState('');
  const [followupError, setFollowupError] = useState('');
  const [logQuery, setLogQuery] = useState('');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [delivery, setDelivery] = useState<DeliveryData | null>(null);
  const [deliveryLoading, setDeliveryLoading] = useState(false);
  const [deliveryError, setDeliveryError] = useState('');

  onCloseRef.current = onClose;
  openRef.current = open;
  sessionIdRef.current = sessionId;
  dispatchIdRef.current = dispatchId;
  cursorRef.current = cursor;

  const isCurrentView = useCallback(
    (viewToken: number, targetSessionId: string, targetDispatchId: string): boolean => {
      return (
        mountedRef.current &&
        openRef.current &&
        sessionIdRef.current === targetSessionId &&
        dispatchIdRef.current === targetDispatchId &&
        viewTokenRef.current === viewToken
      );
    },
    []
  );

  const applyLatestResponse = useCallback((response: AgentSessionWorkerDetailResponse): void => {
    setWorker(response.worker);
    setDetail(response.detail);
    setEvents((current) => {
      const merged = mergeWorkerEvents(current, response.events);
      return merged.length > MAX_STORED_EVENTS ? merged.slice(-MAX_STORED_EVENTS) : merged;
    });
    cursorRef.current = response.cursor;
    setCursor(response.cursor);
    setNextCursor(response.nextCursor);
    setTotal(response.total);
    setLiveness(response.liveness);
    setObservation(response.observation);
    setRefreshError('');
    setLoadError('');
  }, []);

  const loadInitial = useCallback(
    async (targetSessionId: string, targetDispatchId: string, viewToken: number): Promise<void> => {
      const token = ++loadTokenRef.current;
      setLoading(true);
      setHasLoaded(false);
      setLoadError('');
      setRefreshError('');
      setWorker(null);
      setDetail(null);
      setEvents([]);
      setCursor(0);
      cursorRef.current = 0;
      setNextCursor(null);
      setTotal(0);
      setLiveness({});
      setObservation({});
      stickToBottomRef.current = true;
      previousEventCountRef.current = 0;
      previousFilteredCountRef.current = 0;

      const isLive = (): boolean =>
        isCurrentView(viewToken, targetSessionId, targetDispatchId) &&
        loadTokenRef.current === token;

      try {
        const firstRaw = await api.getAgentSessionWorker(targetSessionId, targetDispatchId, {
          cursor: 0,
          limit: PAGE_LIMIT
        });
        if (!isLive()) return;
        const first = normalizeWorkerDetailResponse(firstRaw);
        if (!first || first.ok === false) {
          throw first ?? new Error('empty worker detail response');
        }

        let mergedEvents = first.events.slice(-MAX_STORED_EVENTS);
        let latestCursor = first.cursor;
        let currentNextCursor = first.nextCursor;
        let currentTotal = first.total;
        let currentLiveness = first.liveness;
        let currentObservation = first.observation;
        let pagesLoaded = 1;
        const requestedCursors = new Set<number>();

        while (currentNextCursor !== null && pagesLoaded < MAX_INITIAL_PAGES) {
          const requestedCursor = currentNextCursor;
          if (requestedCursors.has(requestedCursor)) break;
          requestedCursors.add(requestedCursor);

          const pageRaw = await api.getAgentSessionWorkerEvents(targetSessionId, targetDispatchId, {
            cursor: requestedCursor,
            limit: PAGE_LIMIT
          });
          if (!isLive()) return;
          const page = normalizeWorkerEventsResponse(pageRaw);
          if (!page || page.ok === false) {
            throw page ?? new Error('empty worker events response');
          }

          mergedEvents = mergeWorkerEvents(mergedEvents, page.events);
          if (mergedEvents.length > MAX_STORED_EVENTS) {
            mergedEvents = mergedEvents.slice(-MAX_STORED_EVENTS);
          }
          latestCursor = page.cursor;
          currentNextCursor = page.nextCursor;
          currentTotal = page.total;
          if (Object.keys(page.liveness).length > 0) currentLiveness = page.liveness;
          currentObservation = page.observation;
          pagesLoaded += 1;

          if (currentNextCursor !== null && currentNextCursor <= requestedCursor) break;
        }

        if (!isLive()) return;
        setWorker(first.worker);
        setDetail(first.detail);
        setEvents(mergedEvents);
        cursorRef.current = latestCursor;
        setCursor(latestCursor);
        setNextCursor(currentNextCursor);
        setTotal(currentTotal);
        setLiveness(currentLiveness);
        setObservation(currentObservation);
        setHasLoaded(true);
      } catch (error: unknown) {
        if (!isLive()) return;
        setHasLoaded(false);
        setLoadError(describeWorkerError(error, '加载 Worker 详情失败，请重试'));
      } finally {
        if (isLive()) setLoading(false);
      }
    },
    [isCurrentView]
  );

  const fetchLatest = useCallback(
    async (
      mode: 'poll' | 'manual' | 'action',
      targetSessionId: string,
      targetDispatchId: string,
      viewToken: number
    ): Promise<boolean> => {
      if (mode === 'poll') {
        if (pollLockRef.current) return false;
        pollLockRef.current = true;
      }
      const sequence = ++dataRequestSeqRef.current;
      try {
        const raw = await api.getAgentSessionWorker(targetSessionId, targetDispatchId, {
          cursor: cursorRef.current,
          limit: PAGE_LIMIT
        });
        if (
          !isCurrentView(viewToken, targetSessionId, targetDispatchId) ||
          dataRequestSeqRef.current !== sequence
        ) {
          return false;
        }
        const response = normalizeWorkerDetailResponse(raw);
        if (!response || response.ok === false) {
          throw response ?? new Error('empty worker detail response');
        }
        applyLatestResponse(response);
        return true;
      } catch (error: unknown) {
        if (
          !isCurrentView(viewToken, targetSessionId, targetDispatchId) ||
          dataRequestSeqRef.current !== sequence
        ) {
          return false;
        }
        throw error;
      } finally {
        if (mode === 'poll' && viewTokenRef.current === viewToken) {
          pollLockRef.current = false;
        }
      }
    },
    [applyLatestResponse, isCurrentView]
  );

  const refreshAfterAction = useCallback(
    async (context: ActionContext): Promise<void> => {
      try {
        await fetchLatest(
          'action',
          context.targetSessionId,
          context.targetDispatchId,
          context.viewToken
        );
      } catch (error: unknown) {
        if (isCurrentView(context.viewToken, context.targetSessionId, context.targetDispatchId)) {
          setRefreshError(
            describeWorkerError(error, '操作已完成，但刷新 Worker 详情失败，请手动刷新')
          );
        }
      }
    },
    [fetchLatest, isCurrentView]
  );

  const beginAction = useCallback((kind: BusyAction): ActionContext | null => {
    if (
      !mountedRef.current ||
      !openRef.current ||
      !sessionIdRef.current ||
      !dispatchIdRef.current ||
      actionLockRef.current
    ) {
      return null;
    }
    actionLockRef.current = true;
    setBusyAction(kind);
    setActionError('');
    return {
      viewToken: viewTokenRef.current,
      targetSessionId: sessionIdRef.current,
      targetDispatchId: dispatchIdRef.current
    };
  }, []);

  const isActionLive = useCallback(
    (context: ActionContext): boolean =>
      isCurrentView(context.viewToken, context.targetSessionId, context.targetDispatchId),
    [isCurrentView]
  );

  const finishAction = useCallback((kind: BusyAction, context: ActionContext): void => {
    if (viewTokenRef.current !== context.viewToken) return;
    actionLockRef.current = false;
    setBusyAction((current) => (current === kind ? null : current));
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      viewTokenRef.current += 1;
      loadTokenRef.current += 1;
      dataRequestSeqRef.current += 1;
      pollLockRef.current = false;
      actionLockRef.current = false;
      refreshingRef.current = false;
      deliverySequenceRef.current += 1;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const loadDelivery = useCallback(async (targetCodeRunId: string): Promise<void> => {
    if (!targetCodeRunId) return;
    const viewToken = viewTokenRef.current;
    const token = ++deliverySequenceRef.current;
    const isLive = (): boolean =>
      mountedRef.current &&
      openRef.current &&
      viewTokenRef.current === viewToken &&
      deliverySequenceRef.current === token;

    setDeliveryLoading(true);
    setDeliveryError('');
    try {
      const response = await api.getWorkbenchDelivery(targetCodeRunId);
      if (!isLive()) return;
      if (responseFailed(response)) throw response;
      setDelivery(normalizeDelivery(response?.delivery ?? response));
    } catch (error: unknown) {
      if (!isLive()) return;
      setDeliveryError(describeWorkerError(error, '加载交付卡失败，请重试'));
    } finally {
      if (isLive()) setDeliveryLoading(false);
    }
  }, []);

  useEffect(() => {
    const viewToken = ++viewTokenRef.current;
    loadTokenRef.current += 1;
    dataRequestSeqRef.current += 1;
    pollLockRef.current = false;
    actionLockRef.current = false;
    refreshingRef.current = false;
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }

    setLoading(Boolean(open && dispatchId && sessionId));
    setHasLoaded(false);
    setLoadError('');
    setRefreshError('');
    setWorker(null);
    setDetail(null);
    setEvents([]);
    setCursor(0);
    cursorRef.current = 0;
    setNextCursor(null);
    setTotal(0);
    setLiveness({});
    setObservation({});
    setRefreshing(false);
    setBusyAction(null);
    setActionError('');
    setConfirmingStop(false);
    setConfirmingRelease(false);
    setGateAnswers({});
    setGateError('');
    setGateSuccess('');
    setAcceptResult(null);
    setAcceptError('');
    setFollowupText('');
    setFollowupStatus('');
    setFollowupError('');
    setLogQuery('');
    setCopyState('idle');
    deliverySequenceRef.current += 1;
    setDeliveryOpen(false);
    setDelivery(null);
    setDeliveryLoading(false);
    setDeliveryError('');
    stickToBottomRef.current = true;
    previousEventCountRef.current = 0;
    previousFilteredCountRef.current = 0;
    previousSearchRef.current = '';

    if (!open || !dispatchId || !sessionId) {
      setLoading(false);
      return;
    }

    const targetSessionId = sessionId;
    const targetDispatchId = dispatchId;
    void loadInitial(targetSessionId, targetDispatchId, viewToken);

    return () => {
      if (viewTokenRef.current === viewToken) {
        viewTokenRef.current += 1;
        loadTokenRef.current += 1;
        dataRequestSeqRef.current += 1;
        pollLockRef.current = false;
        actionLockRef.current = false;
        refreshingRef.current = false;
      }
    };
  }, [dispatchId, loadInitial, open, sessionId]);

  useEffect(() => {
    if (open && dispatchId) closeButtonRef.current?.focus();
  }, [dispatchId, open]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.key !== 'Escape') return;
      event.preventDefault();
      onCloseRef.current();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open]);

  useEffect(() => {
    if (!confirmingStop || busyAction === 'stop') return;
    const timer = window.setTimeout(() => setConfirmingStop(false), CONFIRM_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [busyAction, confirmingStop]);

  useEffect(() => {
    if (!confirmingRelease || busyAction === 'release') return;
    const timer = window.setTimeout(() => setConfirmingRelease(false), CONFIRM_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [busyAction, confirmingRelease]);

  const isActive = Boolean(worker && canStop(worker));
  const wasActiveRef = useRef(false);
  useEffect(() => {
    const wasActive = wasActiveRef.current;
    wasActiveRef.current = isActive;
    if (!wasActive || isActive) return;
    if (!open || !dispatchId || !sessionId) return;
    const timer = window.setTimeout(() => {
      if (
        !mountedRef.current ||
        !openRef.current ||
        sessionIdRef.current !== sessionId ||
        dispatchIdRef.current !== dispatchId
      ) {
        return;
      }
      void fetchLatest('manual', sessionId, dispatchId, viewTokenRef.current).catch(() => {});
    }, 700);
    return () => window.clearTimeout(timer);
  }, [dispatchId, fetchLatest, isActive, open, sessionId]);
  useEffect(() => {
    if (!open) wasActiveRef.current = false;
  }, [dispatchId, open]);
  const runPoll = useCallback(async (): Promise<void> => {
    const targetSessionId = sessionIdRef.current;
    const targetDispatchId = dispatchIdRef.current;
    if (!mountedRef.current || !openRef.current || !targetSessionId || !targetDispatchId) {
      return;
    }
    const viewToken = viewTokenRef.current;
    try {
      await fetchLatest('poll', targetSessionId, targetDispatchId, viewToken);
    } catch (error: unknown) {
      if (isCurrentView(viewToken, targetSessionId, targetDispatchId)) {
        setRefreshError(describeWorkerError(error, '自动刷新 Worker 详情失败，请手动刷新'));
      }
    }
  }, [fetchLatest, isCurrentView]);

  useEffect(() => {
    if (!open || !dispatchId || !isActive || pollMs <= 0) return;
    let timer: number | null = null;

    function clearTimer(): void {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    }

    function syncTimer(): void {
      clearTimer();
      if (
        !mountedRef.current ||
        !openRef.current ||
        typeof document === 'undefined' ||
        document.visibilityState === 'hidden'
      ) {
        return;
      }
      timer = window.setInterval(() => {
        void runPoll();
      }, pollMs);
    }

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
  }, [dispatchId, isActive, open, pollMs, runPoll]);

  const openGates = useMemo(
    () => (worker?.gates ?? []).filter((gate) => gate.status === 'open'),
    [worker]
  );
  const openGateKey = openGates.map((gate) => gate.id).join(',');

  useEffect(() => {
    if (!open || loading || !focusGateId) return;
    const target = gateRefs.current[focusGateId];
    if (!target) return;
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest' });
    }
    target.focus();
  }, [focusGateId, loading, open, openGateKey]);

  const filteredEvents = useMemo(() => filterWorkerEvents(events, logQuery), [events, logQuery]);
  const visibleEvents =
    filteredEvents.length > MAX_VISIBLE_EVENTS
      ? filteredEvents.slice(-MAX_VISIBLE_EVENTS)
      : filteredEvents;
  const logTruncated = filteredEvents.length > MAX_VISIBLE_EVENTS;

  useEffect(() => {
    const list = logListRef.current;
    if (!list) return;
    const appended =
      events.length > previousEventCountRef.current && previousSearchRef.current === logQuery;
    const wasEmpty = previousFilteredCountRef.current === 0;
    if (appended && (stickToBottomRef.current || wasEmpty)) {
      list.scrollTop = list.scrollHeight;
    }
    previousEventCountRef.current = events.length;
    previousFilteredCountRef.current = visibleEvents.length;
    previousSearchRef.current = logQuery;
  }, [events.length, logQuery, visibleEvents.length]);

  const changeFiles = useMemo(() => uniqueFiles(detail, worker), [detail, worker]);
  const diffText = detail && typeof detail.dispatch.diff === 'string' ? detail.dispatch.diff : '';
  const dispatchTests =
    detail && typeof detail.dispatch.tests === 'string' ? detail.dispatch.tests : '';
  const testsText = worker?.tests || dispatchTests;
  const outputTail = detail?.outputTail || worker?.outputTail || '';
  const branch = textValue(detail?.codeRun?.branch) || textValue(detail?.dispatch.branch) || '';
  const worktree = textValue(detail?.dispatch.worktree);
  const codeRunId =
    worker?.codeRunId || textValue(detail?.codeRun?.id) || textValue(detail?.dispatch.codeRunId);
  const livenessState = textValue(liveness.state) || textValue(worker?.liveness?.state);
  const livenessProof = textValue(liveness.proof) || textValue(worker?.liveness?.proof);
  const taskStatus = worker?.taskStatus || textValue(detail?.dispatch.taskStatus);
  const showAcceptPanel = Boolean(
    worker && (worker.reviewReady || taskStatus === 'review') && dispatchId
  );
  const acceptCompleted = acceptResult?.tone === 'success';
  const waitingOnHuman = observation.waitingOnHuman ?? worker?.waitingOnHuman ?? false;
  const waitingHint = truncateForHint(observation.reason || 'Worker 正在等待人工输入');
  const title = worker?.title || initialTitle || 'Worker';
  const anyActionBusy = busyAction !== null;
  const drawerBusy = loading || refreshing || anyActionBusy;
  const running = worker?.status === 'running';

  if (!open || !dispatchId) return null;

  function handleLayerClick(event: ReactMouseEvent<HTMLDivElement>): void {
    if (event.target === event.currentTarget && !anyActionBusy) onClose();
  }

  function handleRetryLoad(): void {
    if (!dispatchId || !sessionId || loading) return;
    void loadInitial(sessionId, dispatchId, viewTokenRef.current);
  }

  async function handleRefreshClick(): Promise<void> {
    if (loading || refreshingRef.current || actionLockRef.current || !sessionId || !dispatchId) {
      return;
    }
    const targetSessionId = sessionId;
    const targetDispatchId = dispatchId;
    const viewToken = viewTokenRef.current;
    refreshingRef.current = true;
    setRefreshing(true);
    setRefreshError('');
    try {
      await fetchLatest('manual', targetSessionId, targetDispatchId, viewToken);
    } catch (error: unknown) {
      if (isCurrentView(viewToken, targetSessionId, targetDispatchId)) {
        setRefreshError(describeWorkerError(error, '刷新 Worker 详情失败，请重试'));
      }
    } finally {
      if (viewTokenRef.current === viewToken) {
        refreshingRef.current = false;
        setRefreshing(false);
      }
    }
  }

  async function handleConfirmStop(): Promise<void> {
    if (!worker || !canStop(worker)) return;
    const context = beginAction('stop');
    if (!context) return;
    try {
      const response = await api.stopDispatch(context.targetDispatchId);
      if (!isActionLive(context)) return;
      if (responseFailed(response)) throw response;
      setConfirmingStop(false);
      onChanged?.();
      await refreshAfterAction(context);
    } catch (error: unknown) {
      if (isActionLive(context)) {
        setActionError(describeWorkerError(error, '停止 Worker 失败，请重试'));
        setConfirmingStop(false);
      }
    } finally {
      finishAction('stop', context);
    }
  }

  async function handleRetry(): Promise<void> {
    if (!worker || !canRetry(worker)) return;
    setConfirmingStop(false);
    setConfirmingRelease(false);
    const context = beginAction('retry');
    if (!context) return;
    try {
      const response = await api.retryDispatch(context.targetDispatchId, {});
      if (!isActionLive(context)) return;
      if (responseFailed(response)) throw response;
      onChanged?.();
      await refreshAfterAction(context);
    } catch (error: unknown) {
      if (isActionLive(context)) {
        setActionError(describeWorkerError(error, '重试 Worker 失败，请重试'));
      }
    } finally {
      finishAction('retry', context);
    }
  }

  async function handleConfirmRelease(): Promise<void> {
    if (!worker || !canRelease(worker)) return;
    const context = beginAction('release');
    if (!context) return;
    try {
      const response = await api.releaseOrchestrationWorker(context.targetDispatchId);
      if (!isActionLive(context)) return;
      if (responseFailed(response)) throw response;
      setConfirmingRelease(false);
      onChanged?.();
      await refreshAfterAction(context);
    } catch (error: unknown) {
      if (isActionLive(context)) {
        setActionError(describeWorkerError(error, '释放 Worker 失败，请重试'));
        setConfirmingRelease(false);
      }
    } finally {
      finishAction('release', context);
    }
  }

  async function handleGateSubmit(
    event: FormEvent<HTMLFormElement>,
    gateId: string
  ): Promise<void> {
    event.preventDefault();
    const answer = gateAnswers[gateId]?.trim() || '';
    if (!answer) return;
    const kind: BusyAction = `gate:${gateId}`;
    setConfirmingStop(false);
    setConfirmingRelease(false);
    const context = beginAction(kind);
    if (!context) return;
    setGateError('');
    setGateSuccess('');
    try {
      const response = await api.resolveGate(gateId, answer);
      if (!isActionLive(context)) return;
      if (responseFailed(response)) throw response;
      setGateAnswers((current) => {
        const next = { ...current };
        delete next[gateId];
        return next;
      });
      setGateSuccess('回答已提交');
      onChanged?.();
      await refreshAfterAction(context);
    } catch (error: unknown) {
      if (isActionLive(context)) {
        setGateError(describeWorkerError(error, '提交回答失败，请重试'));
      }
    } finally {
      finishAction(kind, context);
    }
  }

  async function handleAccept(): Promise<void> {
    if (!worker || !worker.taskId || actionLockRef.current) return;
    setConfirmingStop(false);
    setConfirmingRelease(false);
    const context = beginAction('accept');
    if (!context) return;
    setAcceptError('');
    setAcceptResult(null);
    try {
      const response = await api.acceptTask(
        worker.taskId,
        worker.dispatchId || context.targetDispatchId
      );
      if (!isActionLive(context)) return;
      setAcceptResult(describeAcceptResult((response || {}) as AcceptTaskResult));
      onChanged?.();
      await refreshAfterAction(context);
    } catch (error: unknown) {
      if (isActionLive(context)) {
        setAcceptError(describeWorkerError(error, '验收失败，请重试'));
      }
    } finally {
      finishAction('accept', context);
    }
  }

  async function handleFollowupSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!worker || !worker.runId || !canFollowUp(worker, followupText) || actionLockRef.current) {
      return;
    }
    setConfirmingStop(false);
    setConfirmingRelease(false);
    const context = beginAction('followup');
    if (!context) return;
    const text = followupText.trim();
    const target = worker.dispatchId || context.targetDispatchId;
    const mode = followupMode(worker);
    setFollowupError('');
    setFollowupStatus('');
    try {
      const response = await api.sendMessage(worker.runId, { text, target, mode });
      if (!isActionLive(context)) return;
      if (responseFailed(response)) throw response;
      setFollowupText('');
      setFollowupStatus(followupStatusText(response));
      onChanged?.();
    } catch (error: unknown) {
      if (isActionLive(context)) {
        setFollowupError(describeWorkerError(error, '发送追问失败，请重试'));
      }
    } finally {
      finishAction('followup', context);
    }
  }

  function handleSelectGateOption(gateId: string, option: string): void {
    setGateAnswers((current) => ({ ...current, [gateId]: option }));
  }

  function handleOpenDelivery(): void {
    if (!codeRunId) return;
    setDeliveryOpen(true);
    void loadDelivery(codeRunId);
  }

  function handleCloseDelivery(): void {
    deliverySequenceRef.current += 1;
    setDeliveryOpen(false);
    setDeliveryLoading(false);
    setDeliveryError('');
  }

  async function handleCopyLogs(): Promise<void> {
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clipboard || typeof clipboard.writeText !== 'function') {
      setCopyState('error');
      copyTimerRef.current = window.setTimeout(() => {
        setCopyState('idle');
        copyTimerRef.current = null;
      }, COPY_FEEDBACK_MS);
      return;
    }
    try {
      await clipboard.writeText(formatLogForCopy(filteredEvents));
      if (!mountedRef.current) return;
      setCopyState('copied');
    } catch {
      if (!mountedRef.current) return;
      setCopyState('error');
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopyState('idle');
      copyTimerRef.current = null;
    }, COPY_FEEDBACK_MS);
  }

  return (
    <div className="ao-worker-detail-layer" onClick={handleLayerClick}>
      <aside
        className="ao-worker-detail-drawer"
        role="dialog"
        aria-modal="false"
        aria-labelledby={headingId}
        aria-busy={drawerBusy || undefined}
        data-testid="worker-detail-drawer"
        data-cursor={cursor}
        data-next-cursor={nextCursor === null ? '' : nextCursor}
        data-total={total}
        tabIndex={-1}
      >
        <header className="ao-worker-detail-header">
          <div className="ao-worker-detail-title-row">
            <div className="ao-worker-detail-title-copy">
              <span className="ao-worker-detail-eyebrow">Worker 详情</span>
              <h2 id={headingId} className="ao-worker-detail-title">
                {title}
              </h2>
            </div>
            <div className="ao-worker-detail-header-actions">
              {codeRunId ? (
                <button
                  type="button"
                  className="ao-worker-detail-button"
                  data-testid="worker-detail-delivery-open"
                  onClick={handleOpenDelivery}
                >
                  交付卡
                </button>
              ) : null}
              <button
                ref={closeButtonRef}
                type="button"
                className="ao-worker-detail-button ao-worker-detail-close"
                aria-label="关闭 Worker 详情"
                data-testid="worker-detail-close"
                onClick={onClose}
              >
                关闭
              </button>
            </div>
          </div>

          {worker ? (
            <div className="ao-worker-detail-summary">
              <span
                className="ao-worker-detail-status"
                data-tone={workerStatusTone(worker.status)}
                data-testid="worker-detail-status"
              >
                {workerStatusLabel(worker.status)}
              </span>
              {worker.agentName ? (
                <span className="ao-worker-detail-chip">{worker.agentName}</span>
              ) : null}
              <span className="ao-worker-detail-chip">
                {formatWorkerDuration(worker.elapsedMs)}
              </span>
            </div>
          ) : null}

          <div className="ao-worker-detail-toolbar">
            <button
              type="button"
              className="ao-worker-detail-button"
              disabled={!worker?.runId || !onOpenBoard}
              data-testid="worker-detail-open-board"
              onClick={() => {
                if (worker?.runId) onOpenBoard?.(worker.runId);
              }}
            >
              在任务板打开
            </button>
            <button
              type="button"
              className="ao-worker-detail-button"
              disabled={!hasLoaded || drawerBusy}
              aria-busy={refreshing || undefined}
              data-testid="worker-detail-refresh"
              onClick={() => {
                void handleRefreshClick();
              }}
            >
              {refreshing ? '刷新中…' : '刷新'}
            </button>
          </div>
        </header>

        <div className="ao-worker-detail-body">
          {loading ? (
            <div
              className="ao-worker-detail-state"
              role="status"
              aria-busy="true"
              data-testid="worker-detail-loading"
            >
              <span className="ao-worker-detail-spinner" aria-hidden="true" />
              <span>正在加载 Worker 详情…</span>
            </div>
          ) : null}

          {!loading && !hasLoaded && loadError ? (
            <div
              className="ao-worker-detail-state ao-worker-detail-state-error"
              role="alert"
              data-testid="worker-detail-error"
            >
              <strong>无法加载 Worker 详情</strong>
              <p>{loadError}</p>
              <button
                type="button"
                className="ao-worker-detail-button"
                data-testid="worker-detail-retry-load"
                onClick={handleRetryLoad}
              >
                重试
              </button>
            </div>
          ) : null}

          {hasLoaded && worker && detail ? (
            <>
              {refreshError ? (
                <div
                  className="ao-worker-detail-banner ao-worker-detail-banner-error"
                  role="alert"
                  data-testid="worker-detail-refresh-error"
                >
                  <span>{refreshError}</span>
                  <button
                    type="button"
                    className="ao-worker-detail-button"
                    disabled={refreshing || anyActionBusy}
                    onClick={() => {
                      void handleRefreshClick();
                    }}
                  >
                    重试刷新
                  </button>
                </div>
              ) : null}

              {canStop(worker) || canRetry(worker) || canRelease(worker) ? (
                <section className="ao-worker-detail-actions" aria-label="Worker 操作">
                  {canStop(worker) ? (
                    confirmingStop ? (
                      <>
                        <button
                          type="button"
                          className="ao-worker-detail-button ao-worker-detail-button-danger"
                          disabled={anyActionBusy}
                          aria-busy={busyAction === 'stop' || undefined}
                          data-testid="worker-detail-stop-confirm"
                          onClick={() => {
                            void handleConfirmStop();
                          }}
                        >
                          {busyAction === 'stop' ? '停止中…' : '确认停止'}
                        </button>
                        <button
                          type="button"
                          className="ao-worker-detail-button"
                          disabled={anyActionBusy}
                          data-testid="worker-detail-stop-cancel"
                          onClick={() => setConfirmingStop(false)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="ao-worker-detail-button ao-worker-detail-button-danger"
                        disabled={anyActionBusy}
                        data-testid="worker-detail-stop"
                        onClick={() => {
                          setConfirmingRelease(false);
                          setConfirmingStop(true);
                        }}
                      >
                        停止
                      </button>
                    )
                  ) : null}

                  {canRetry(worker) ? (
                    <button
                      type="button"
                      className="ao-worker-detail-button"
                      disabled={anyActionBusy}
                      aria-busy={busyAction === 'retry' || undefined}
                      data-testid="worker-detail-retry"
                      onClick={() => {
                        void handleRetry();
                      }}
                    >
                      {busyAction === 'retry' ? '重试中…' : '重试'}
                    </button>
                  ) : null}

                  {canRelease(worker) ? (
                    confirmingRelease ? (
                      <>
                        <button
                          type="button"
                          className="ao-worker-detail-button ao-worker-detail-button-danger"
                          disabled={anyActionBusy}
                          aria-busy={busyAction === 'release' || undefined}
                          data-testid="worker-detail-release-confirm"
                          onClick={() => {
                            void handleConfirmRelease();
                          }}
                        >
                          {busyAction === 'release' ? '释放中…' : '确认释放并清理 worktree'}
                        </button>
                        <button
                          type="button"
                          className="ao-worker-detail-button"
                          disabled={anyActionBusy}
                          data-testid="worker-detail-release-cancel"
                          onClick={() => setConfirmingRelease(false)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="ao-worker-detail-button ao-worker-detail-button-danger"
                        disabled={anyActionBusy}
                        data-testid="worker-detail-release"
                        onClick={() => {
                          setConfirmingStop(false);
                          setConfirmingRelease(true);
                        }}
                      >
                        释放
                      </button>
                    )
                  ) : null}
                </section>
              ) : null}

              {actionError ? (
                <div
                  className="ao-worker-detail-banner ao-worker-detail-banner-error"
                  role="alert"
                  data-testid="worker-detail-action-error"
                >
                  {actionError}
                </div>
              ) : null}

              {openGates.length > 0 ||
              gateSuccess ||
              gateError ||
              (waitingOnHuman && openGates.length === 0) ? (
                <section
                  className="ao-worker-detail-section ao-worker-detail-needs-you"
                  aria-labelledby={`${baseId}-gates-heading`}
                >
                  <div className="ao-worker-detail-section-head">
                    <h3 id={`${baseId}-gates-heading`} className="ao-worker-detail-section-title">
                      Needs You
                    </h3>
                    {openGates.length > 0 ? (
                      <span className="ao-worker-detail-count">{`${openGates.length} 个待回答`}</span>
                    ) : null}
                  </div>

                  {gateSuccess ? (
                    <div
                      className="ao-worker-detail-notice ao-worker-detail-notice-success"
                      role="status"
                      data-testid="worker-gate-success"
                    >
                      {gateSuccess}
                    </div>
                  ) : null}
                  {gateError ? (
                    <div
                      className="ao-worker-detail-notice ao-worker-detail-notice-error"
                      role="alert"
                      data-testid="worker-gate-error"
                    >
                      {gateError}
                    </div>
                  ) : null}

                  {openGates.map((gate) => {
                    const answer = gateAnswers[gate.id] || '';
                    const submitting = busyAction === `gate:${gate.id}`;
                    const focused = focusGateId === gate.id;
                    return (
                      <div
                        key={gate.id}
                        ref={(node) => {
                          gateRefs.current[gate.id] = node;
                        }}
                        className={`ao-worker-detail-gate${focused ? ' is-focused' : ''}`}
                        data-testid={`worker-gate-${gate.id}`}
                        data-focused={focused ? 'true' : undefined}
                        tabIndex={-1}
                      >
                        <div className="ao-worker-detail-gate-head">
                          <span className="ao-worker-detail-gate-kind">
                            {gateKindLabel(gate.kind)}
                          </span>
                          <p className="ao-worker-detail-gate-question">
                            {gate.question || 'Worker 需要你的确认'}
                          </p>
                        </div>

                        {gate.options.length > 0 ? (
                          <div className="ao-worker-detail-gate-options">
                            {gate.options.map((option, optionIndex) => {
                              const selected = answer === option;
                              return (
                                <button
                                  key={`${gate.id}-option-${optionIndex}`}
                                  type="button"
                                  className={`ao-worker-detail-option${
                                    selected ? ' is-selected' : ''
                                  }`}
                                  aria-pressed={selected}
                                  disabled={submitting}
                                  onClick={() => handleSelectGateOption(gate.id, option)}
                                >
                                  {option}
                                </button>
                              );
                            })}
                          </div>
                        ) : null}

                        <form
                          className="ao-worker-detail-gate-form"
                          onSubmit={(event) => {
                            void handleGateSubmit(event, gate.id);
                          }}
                        >
                          <textarea
                            className="ao-worker-detail-textarea"
                            rows={2}
                            value={answer}
                            disabled={submitting}
                            aria-label={`回答 ${gate.question || gate.id}`}
                            placeholder="输入回答…"
                            data-testid={`worker-gate-answer-${gate.id}`}
                            onChange={(event) => {
                              const value = event.target.value;
                              setGateAnswers((current) => ({
                                ...current,
                                [gate.id]: value
                              }));
                            }}
                          />
                          <button
                            type="submit"
                            className="ao-worker-detail-button ao-worker-detail-button-primary"
                            disabled={!answer.trim() || anyActionBusy}
                            aria-busy={submitting || undefined}
                            data-testid={`worker-gate-submit-${gate.id}`}
                          >
                            {submitting ? '提交中…' : '提交回答'}
                          </button>
                        </form>
                      </div>
                    );
                  })}

                  {waitingOnHuman && openGates.length === 0 ? (
                    <div
                      className="ao-worker-detail-waiting-hint"
                      role="status"
                      data-testid="worker-detail-waiting-hint"
                    >
                      <strong>等待你处理</strong>
                      <span title={observation.reason || undefined}>{waitingHint}</span>
                    </div>
                  ) : null}
                </section>
              ) : null}

              {showAcceptPanel || acceptResult || acceptError ? (
                <section
                  className="ao-worker-detail-section"
                  aria-labelledby={`${baseId}-accept-heading`}
                  data-testid="worker-accept-panel"
                >
                  <div className="ao-worker-detail-section-head">
                    <h3 id={`${baseId}-accept-heading`} className="ao-worker-detail-section-title">
                      验收与合入
                    </h3>
                    <span className="ao-worker-detail-count">{`${changeFiles.length} 个改动文件`}</span>
                  </div>

                  {worker.diffStat ? (
                    <pre className="ao-worker-detail-diffstat">{worker.diffStat}</pre>
                  ) : null}

                  {changeFiles.length > 0 ? (
                    <ul className="ao-worker-detail-file-list ao-worker-detail-file-list-compact">
                      {changeFiles.slice(0, 10).map((file) => (
                        <li key={file} className="ao-worker-detail-file">
                          {file}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="ao-worker-detail-muted">暂无改动文件</p>
                  )}

                  {changeFiles.length > 10 ? (
                    <p className="ao-worker-detail-muted">
                      {`另有 ${changeFiles.length - 10} 个文件未展示`}
                    </p>
                  ) : null}

                  {testsText ? (
                    <div className="ao-worker-detail-inline-output">
                      <span className="ao-worker-detail-label">测试摘要</span>
                      <pre>{testsText}</pre>
                    </div>
                  ) : null}

                  {showAcceptPanel ? (
                    <div className="ao-worker-detail-accept-actions">
                      <button
                        type="button"
                        className="ao-worker-detail-button ao-worker-detail-button-primary"
                        disabled={anyActionBusy || !worker.taskId || acceptCompleted}
                        aria-busy={busyAction === 'accept' || undefined}
                        data-testid="worker-accept-submit"
                        onClick={() => {
                          void handleAccept();
                        }}
                      >
                        {busyAction === 'accept'
                          ? '验收中…'
                          : acceptCompleted
                            ? '已验收并合入'
                            : '验收并合入'}
                      </button>
                    </div>
                  ) : null}

                  {acceptError ? (
                    <div
                      className="ao-worker-detail-notice ao-worker-detail-notice-error"
                      role="alert"
                      data-testid="worker-accept-error"
                    >
                      {acceptError}
                    </div>
                  ) : null}

                  {acceptResult ? (
                    <div
                      className={`ao-worker-detail-notice ao-worker-detail-notice-${acceptResult.tone}`}
                      data-tone={acceptResult.tone}
                      role={acceptResult.tone === 'error' ? 'alert' : 'status'}
                      data-testid="worker-accept-result"
                    >
                      {acceptResult.message}
                    </div>
                  ) : null}
                </section>
              ) : null}

              <section
                className="ao-worker-detail-section"
                aria-labelledby={`${baseId}-followup-heading`}
              >
                <div className="ao-worker-detail-section-head">
                  <h3 id={`${baseId}-followup-heading`} className="ao-worker-detail-section-title">
                    追问与指令
                  </h3>
                </div>
                {running ? (
                  <p className="ao-worker-detail-guidance">发送将打断 Worker 当前回合。</p>
                ) : null}
                <form
                  className="ao-worker-detail-followup"
                  data-testid="worker-followup-form"
                  onSubmit={(event) => {
                    void handleFollowupSubmit(event);
                  }}
                >
                  <textarea
                    className="ao-worker-detail-textarea"
                    rows={3}
                    value={followupText}
                    disabled={busyAction === 'followup'}
                    placeholder={
                      running
                        ? 'Worker 运行中：发送会打断当前回合并执行新指令…'
                        : '给 Worker 发送追问或补充说明…'
                    }
                    data-testid="worker-followup-input"
                    onChange={(event) => setFollowupText(event.target.value)}
                  />
                  <div className="ao-worker-detail-form-actions">
                    <button
                      type="submit"
                      className="ao-worker-detail-button ao-worker-detail-button-primary"
                      disabled={
                        !worker.runId || !canFollowUp(worker, followupText) || anyActionBusy
                      }
                      aria-busy={busyAction === 'followup' || undefined}
                      data-testid="worker-followup-send"
                    >
                      {busyAction === 'followup' ? '发送中…' : '发送'}
                    </button>
                  </div>
                </form>
                {followupStatus ? (
                  <div
                    className="ao-worker-detail-notice ao-worker-detail-notice-success"
                    role="status"
                    data-testid="worker-followup-status"
                  >
                    {followupStatus}
                  </div>
                ) : null}
                {followupError ? (
                  <div
                    className="ao-worker-detail-notice ao-worker-detail-notice-error"
                    role="alert"
                    data-testid="worker-followup-error"
                  >
                    {followupError}
                  </div>
                ) : null}
              </section>

              <section
                className="ao-worker-detail-section"
                aria-labelledby={`${baseId}-log-heading`}
              >
                <div className="ao-worker-detail-section-head">
                  <h3 id={`${baseId}-log-heading`} className="ao-worker-detail-section-title">
                    日志
                  </h3>
                  <span className="ao-worker-detail-count">{`共 ${total} 条`}</span>
                </div>
                <div className="ao-worker-detail-log-tools">
                  <input
                    type="search"
                    className="ao-worker-detail-input"
                    value={logQuery}
                    placeholder="搜索日志/工具调用…"
                    aria-label="搜索日志或工具调用"
                    data-testid="worker-log-search"
                    onChange={(event) => setLogQuery(event.target.value)}
                  />
                  <button
                    type="button"
                    className="ao-worker-detail-button"
                    disabled={filteredEvents.length === 0}
                    data-testid="worker-log-copy"
                    onClick={() => {
                      void handleCopyLogs();
                    }}
                  >
                    {copyState === 'copied' ? '已复制' : '复制'}
                  </button>
                </div>
                {copyState === 'error' ? (
                  <div
                    className="ao-worker-detail-notice ao-worker-detail-notice-error"
                    role="alert"
                    data-testid="worker-log-copy-error"
                  >
                    无法访问剪贴板，请手动复制日志。
                  </div>
                ) : null}
                {logTruncated ? (
                  <div className="ao-worker-detail-muted" data-testid="worker-log-truncation">
                    仅显示最近 500 条
                  </div>
                ) : null}
                <div
                  ref={logListRef}
                  className="ao-worker-detail-log-list"
                  data-testid="worker-log-list"
                  onScroll={(event) => {
                    const node = event.currentTarget;
                    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
                    stickToBottomRef.current = distance <= 40;
                  }}
                >
                  {events.length === 0 ? (
                    <div className="ao-worker-detail-log-empty" data-testid="worker-log-empty">
                      暂无日志
                    </div>
                  ) : filteredEvents.length === 0 ? (
                    <div className="ao-worker-detail-log-empty" data-testid="worker-log-no-match">
                      没有匹配的日志
                    </div>
                  ) : (
                    visibleEvents.map((event, index) => {
                      const isTool = isWorkerToolEvent(event);
                      const errorTone =
                        event.ok === false || textValue(event.kind).toLowerCase() === 'error';
                      const input =
                        event.input !== undefined
                          ? event.input
                          : (event as AgentSessionWorkerEvent & { args?: unknown }).args;
                      return (
                        <div
                          key={`${event.at || ''}:${event.kind || ''}:${event.tool || ''}:${index}`}
                          className={`ao-worker-detail-log-event${errorTone ? ' is-error' : ''}`}
                          data-tone={errorTone ? 'error' : 'normal'}
                          data-testid="worker-log-event"
                        >
                          {isTool ? (
                            <details className="ao-worker-detail-tool">
                              <summary className="ao-worker-detail-tool-summary">
                                <span className="ao-worker-detail-kind-badge">
                                  {eventKindLabel(event.kind || 'tool')}
                                </span>
                                <strong>{toolEventTitle(event)}</strong>
                                {summarizeToolInput(input) ? (
                                  <span className="ao-worker-detail-tool-preview">
                                    {summarizeToolInput(input)}
                                  </span>
                                ) : null}
                              </summary>
                              <div className="ao-worker-detail-tool-body">
                                {input !== undefined ? (
                                  <div className="ao-worker-detail-tool-field">
                                    <span className="ao-worker-detail-label">输入</span>
                                    <pre>{formatToolValue(input)}</pre>
                                  </div>
                                ) : null}
                                {event.output ? (
                                  <div className="ao-worker-detail-tool-field">
                                    <span className="ao-worker-detail-label">输出</span>
                                    <pre>{event.output}</pre>
                                  </div>
                                ) : null}
                                {input === undefined && !event.output ? (
                                  <p className="ao-worker-detail-muted">
                                    {eventTextSummary(event)}
                                  </p>
                                ) : null}
                              </div>
                            </details>
                          ) : (
                            <div className="ao-worker-detail-log-text">
                              <div className="ao-worker-detail-log-meta">
                                <span className="ao-worker-detail-kind-badge">
                                  {eventKindLabel(event.kind)}
                                </span>
                                {event.at ? (
                                  <time dateTime={event.at} title={event.at}>
                                    {event.at}
                                  </time>
                                ) : null}
                              </div>
                              <p>{eventTextSummary(event)}</p>
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              <section
                className="ao-worker-detail-section ao-worker-detail-changes"
                aria-labelledby={`${baseId}-changes-heading`}
                data-testid="worker-changes-section"
              >
                <div className="ao-worker-detail-section-head">
                  <h3 id={`${baseId}-changes-heading`} className="ao-worker-detail-section-title">
                    改动与测试
                  </h3>
                  <span className="ao-worker-detail-count">{`${changeFiles.length} 个文件`}</span>
                </div>

                {changeFiles.length > 0 ? (
                  <ul className="ao-worker-detail-file-list">
                    {changeFiles.map((file) => (
                      <li
                        key={file}
                        className="ao-worker-detail-file"
                        data-testid="worker-changes-file"
                      >
                        {file}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="ao-worker-detail-muted">暂无改动文件</p>
                )}

                <div className="ao-worker-detail-code-block">
                  <span className="ao-worker-detail-label">Diff</span>
                  <pre data-testid="worker-diff">{diffText || '暂无改动'}</pre>
                </div>

                <div className="ao-worker-detail-code-block">
                  <span className="ao-worker-detail-label">测试</span>
                  <pre data-testid="worker-tests-output">{testsText || '暂无测试输出'}</pre>
                </div>

                <div className="ao-worker-detail-code-block">
                  <span className="ao-worker-detail-label">输出尾部</span>
                  <pre data-testid="worker-output-tail">{outputTail || '暂无输出'}</pre>
                </div>

                <div className="ao-worker-detail-meta">
                  <h4 className="ao-worker-detail-subtitle">元信息</h4>
                  <dl className="ao-worker-detail-meta-grid">
                    <dt>分支</dt>
                    <dd>{branch || '—'}</dd>
                    <dt>Worktree</dt>
                    <dd>{worktree || '—'}</dd>
                    <dt>CodeRun</dt>
                    <dd>{codeRunId || '—'}</dd>
                    <dt>存活状态</dt>
                    <dd>
                      {livenessState || '—'}
                      {livenessProof ? ` · ${livenessProof}` : ''}
                    </dd>
                    <dt>重试链</dt>
                    <dd>
                      {worker.retryOf
                        ? `${worker.retryOf} · 第 ${worker.attempt || 1} 次`
                        : `第 ${worker.attempt || 1} 次`}
                    </dd>
                    <dt>权限模式</dt>
                    <dd>{permissionModeLabel(worker.permissionMode)}</dd>
                    <dt>模型</dt>
                    <dd>{[worker.model, worker.effort].filter(Boolean).join(' · ') || '—'}</dd>
                  </dl>
                </div>
              </section>
            </>
          ) : null}
        </div>
      </aside>
      {deliveryOpen ? (
        <Modal
          open
          onClose={handleCloseDelivery}
          label="交付卡"
          dialogClassName="ao-modal--md"
          busy={deliveryLoading}
          testId="worker-delivery-modal"
        >
          <DeliveryCard
            delivery={delivery}
            loading={deliveryLoading}
            error={deliveryError}
            onRetry={() => {
              if (codeRunId) void loadDelivery(codeRunId);
            }}
            onClose={handleCloseDelivery}
          />
        </Modal>
      ) : null}
    </div>
  );
}
