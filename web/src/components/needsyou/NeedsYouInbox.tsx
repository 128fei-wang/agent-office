/**
 * Needs You 收件箱弹窗。
 *
 * 上层接入：在 Header/工具栏中维护 `open` 状态，传入当前 `transcript` 与
 * store 的 `resolveGate`。外部提交状态可通过 `busyGateId` / `error` 传入。
 * 组件不会自行从 transcript 移除 Gate：resolve 成功后只清空该条草稿并锁定
 * 为“等待状态刷新”，由上层刷新 transcript 后自然收敛。
 */
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import type { Dispatch, Gate, Task, Transcript, Worker, WorkflowAsk } from '../../api/types';
import { errorMessage, formatTime, statusLabel } from '../../utils/format';
import { Modal } from '../modal/Modal';
import { isEditableTarget } from '../shell/shortcuts';
import { failedStageLabel, redactSensitiveText } from '../stream/workerDetails';
import {
  collectAttention,
  countAttention,
  findLinkedOpenGate,
  isStoppableWaitingWorker
} from './attention';
import {
  actionLabel,
  countNeedsYouKinds,
  filterNeedsYouItems,
  groupNeedsYouItems,
  isSeen,
  kindBadge,
  kindTone,
  loadNeedsYouKindFilter,
  NEEDS_YOU_KIND_FILTERS,
  riskLabel,
  saveNeedsYouKindFilter,
  unseenCount,
  type NeedsYouItem,
  type NeedsYouKindFilter
} from './needsYouCenterUtils';
import './needsyou.css';

const MAX_ANSWER_LENGTH = 4000;
const REJECT_RESOLUTION = '拒绝';

type GateKind = 'question' | 'approval' | 'push';
type DispatchActionKind = 'retry' | 'stop';

const GATE_KIND_LABELS: Record<GateKind, string> = {
  question: '提问',
  approval: '审批',
  push: '推送确认'
};

interface LocalGateError {
  gateId: string;
  message: string;
}

interface LocalDispatchError {
  kind: DispatchActionKind;
  message: string;
}

interface WorkerTime {
  iso: string;
  label: string;
}

interface WorkflowAskDraft {
  selected: string;
  custom: string;
  reason: string;
}

const EMPTY_WORKFLOW_ASK_DRAFT: WorkflowAskDraft = {
  selected: '',
  custom: '',
  reason: ''
};

export interface NeedsYouInboxProps {
  open: boolean;
  transcript: Transcript | null;
  busyGateId?: string;
  error?: string;
  onResolveGate: (gateId: string, resolution: string) => Promise<void> | void;
  onRetryDispatch?: (dispatchId: string) => Promise<void> | void;
  onStopDispatch?: (dispatchId: string) => Promise<void> | void;
  workflowAsks?: WorkflowAsk[];
  onResolveWorkflowAsk?: (
    ask: WorkflowAsk,
    body: { answer: string; reason: string }
  ) => Promise<void> | void;
  items?: NeedsYouItem[];
  loading?: boolean;
  seenIds?: string[];
  muted?: boolean;
  onRefresh?: () => void;
  onMarkAllRead?: () => void;
  onToggleMute?: () => void;
  onJump?: (item: NeedsYouItem) => void;
  onClose: () => void;
}

function normalizeGateKind(kind: unknown): GateKind {
  if (kind === 'approval' || kind === 'push') return kind;
  return 'question';
}

function normalizeOptions(options: unknown): string[] {
  if (!Array.isArray(options)) return [];
  return Array.from(
    new Set(
      options
        .map((option) => String(option ?? '').trim())
        .filter(Boolean)
        .filter((option) => option !== REJECT_RESOLUTION)
    )
  );
}

function gateAgentName(gate: Gate): string {
  return String(gate.agentName ?? '').trim() || '未知 Worker';
}

function gateQuestion(gate: Gate): string {
  return String(gate.question ?? '').trim() || '（无说明）';
}

function workerAgentName(worker: Worker | Dispatch): string {
  return String(worker.agentName ?? '').trim() || '未知 Worker';
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function taskTitleFor(worker: Worker | Dispatch, taskById: Map<string, Task>): string {
  const taskId = String(worker.taskId ?? '').trim();
  const task = taskId ? taskById.get(taskId) : undefined;
  const title = firstText(task?.title);
  if (title) return title;
  return taskId ? `任务 ${taskId}` : '未关联任务';
}

function workerWaitReason(worker: Worker, linkedGate?: Gate): string {
  const observationReason = firstText(worker.observation?.reason);
  const reason =
    observationReason || firstText(linkedGate?.question) || 'Worker 正在等待人工处理。';
  return redactSensitiveText(reason).trim();
}

function failureSummary(worker: Dispatch): string {
  const raw = firstText(worker.error, worker.workerSummary, worker.summary);
  if (!raw) return '未提供错误摘要';
  return redactSensitiveText(raw).trim() || '未提供错误摘要';
}

function workerTime(worker: Dispatch, preferEnded = false): WorkerTime | null {
  const candidates = preferEnded
    ? [worker.endedAt, worker.startedAt]
    : [worker.startedAt, worker.endedAt];
  for (const candidate of candidates) {
    const iso = firstText(candidate);
    if (!iso) continue;
    return {
      iso,
      label: `${preferEnded ? '结束于' : '开始于'} ${formatTime(iso)}`
    };
  }
  return null;
}

function pruneDrafts(
  drafts: Record<string, string>,
  allowedGateIds: Set<string>
): Record<string, string> {
  const entries = Object.entries(drafts);
  if (!entries.some(([gateId]) => !allowedGateIds.has(gateId))) return drafts;
  const next: Record<string, string> = {};
  for (const [gateId, value] of entries) {
    if (allowedGateIds.has(gateId)) next[gateId] = value;
  }
  return next;
}

function omitEntry<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!Object.prototype.hasOwnProperty.call(record, key)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function pruneRecord<T>(record: Record<string, T>, allowedKeys: Set<string>): Record<string, T> {
  const entries = Object.entries(record);
  if (!entries.some(([key]) => !allowedKeys.has(key))) return record;
  const next: Record<string, T> = {};
  for (const [key, value] of entries) {
    if (allowedKeys.has(key)) next[key] = value;
  }
  return next;
}

function removeSetValue(current: Set<string>, value: string): Set<string> {
  if (!current.has(value)) return current;
  const next = new Set(current);
  next.delete(value);
  return next;
}

function pruneSet(current: Set<string>, allowedValues: Set<string>): Set<string> {
  if (!Array.from(current).some((value) => !allowedValues.has(value))) return current;
  return new Set(Array.from(current).filter((value) => allowedValues.has(value)));
}

function dispatchErrorText(kind: DispatchActionKind, err: unknown): string {
  const detail = redactSensitiveText(errorMessage(err)).trim();
  if (!detail) {
    return kind === 'retry' ? '重试失败，请稍后重试。' : '停止未确认，请稍后重试。';
  }
  if (kind === 'retry') {
    return detail.startsWith('重试失败') ? detail : `重试失败：${detail}`;
  }
  return detail.startsWith('停止未确认') || detail.startsWith('停止失败')
    ? detail
    : `停止未确认：${detail}`;
}

export function NeedsYouInbox({
  open,
  transcript,
  busyGateId,
  error,
  onResolveGate,
  onRetryDispatch,
  onStopDispatch,
  workflowAsks = [],
  onResolveWorkflowAsk,
  items,
  loading,
  seenIds,
  muted,
  onRefresh,
  onMarkAllRead,
  onToggleMute,
  onJump,
  onClose
}: NeedsYouInboxProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const rejectConfirmRef = useRef<HTMLButtonElement>(null);
  const inFlightGateRef = useRef('');
  const openGateIdsRef = useRef<Set<string>>(new Set());
  const submittedGateIdsRef = useRef<Set<string>>(new Set());
  const inFlightDispatchActionsRef = useRef<Map<string, DispatchActionKind>>(new Map());
  const submittedRetryIdsRef = useRef<Set<string>>(new Set());
  const submittedStopIdsRef = useRef<Set<string>>(new Set());
  const failedDispatchIdsRef = useRef<Set<string>>(new Set());
  const stoppableWorkerIdsRef = useRef<Set<string>>(new Set());
  const stopCancelRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const stopButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const stopFocusRef = useRef<{ dispatchId: string; target: 'cancel' | 'stop' } | null>(null);
  const unifiedBodyRef = useRef<HTMLDivElement | null>(null);

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [localBusyGateId, setLocalBusyGateId] = useState('');
  const [submittedGateIds, setSubmittedGateIds] = useState<Set<string>>(() => new Set());
  const [pendingRejectGateId, setPendingRejectGateId] = useState('');
  const [localError, setLocalError] = useState<LocalGateError | null>(null);
  const [busyDispatchActions, setBusyDispatchActions] = useState<
    Record<string, DispatchActionKind>
  >({});
  const [submittedRetryIds, setSubmittedRetryIds] = useState<Set<string>>(() => new Set());
  const [submittedStopIds, setSubmittedStopIds] = useState<Set<string>>(() => new Set());
  const [pendingStopIds, setPendingStopIds] = useState<Set<string>>(() => new Set());
  const [localDispatchErrors, setLocalDispatchErrors] = useState<
    Record<string, LocalDispatchError>
  >({});
  const [workflowDrafts, setWorkflowDrafts] = useState<Record<string, WorkflowAskDraft>>({});
  const [workflowLocalBusy, setWorkflowLocalBusy] = useState<Record<string, boolean>>({});
  const [workflowLocalErrors, setWorkflowLocalErrors] = useState<Record<string, string>>({});
  const [kindFilter, setKindFilter] = useState<NeedsYouKindFilter>(() => loadNeedsYouKindFilter());
  const workflowBusyRef = useRef<Set<string>>(new Set());

  const attention = useMemo(() => collectAttention(transcript), [transcript]);
  const pendingWorkflowAsks = Array.isArray(workflowAsks) ? workflowAsks : [];
  const openGateIds = useMemo(
    () => new Set(attention.openGates.map((gate) => String(gate.id).trim())),
    [attention.openGates]
  );
  const waitingWorkerIds = useMemo(
    () => new Set(attention.waitingWorkers.map((worker) => String(worker.id).trim())),
    [attention.waitingWorkers]
  );
  const stoppableWorkerIds = useMemo(
    () =>
      new Set(
        attention.waitingWorkers
          .filter(isStoppableWaitingWorker)
          .map((worker) => String(worker.id).trim())
      ),
    [attention.waitingWorkers]
  );
  const failedDispatchIds = useMemo(
    () => new Set(attention.failedDispatches.map((worker) => String(worker.id).trim())),
    [attention.failedDispatches]
  );
  const taskById = useMemo(() => {
    const map = new Map<string, Task>();
    if (!Array.isArray(transcript?.tasks)) return map;
    for (const task of transcript.tasks) {
      const taskId = String(task?.id ?? '').trim();
      if (taskId) map.set(taskId, task);
    }
    return map;
  }, [transcript?.tasks]);

  const externalBusyGateId = String(busyGateId ?? '').trim();
  const effectiveBusyGateId = localBusyGateId || externalBusyGateId;
  const anyBusy = Boolean(effectiveBusyGateId);
  const anyDispatchBusy = Object.keys(busyDispatchActions).length > 0;
  const modalBusy = anyBusy || anyDispatchBusy;
  const total = countAttention(attention) + pendingWorkflowAsks.length;
  const linkedWaitingCount = attention.waitingWorkers.filter((worker) =>
    findLinkedOpenGate(worker, attention.openGates)
  ).length;
  const isEmpty =
    attention.openGates.length === 0 &&
    attention.waitingWorkers.length === 0 &&
    attention.failedDispatches.length === 0 &&
    pendingWorkflowAsks.length === 0;

  const unifiedMode = items !== undefined;
  const unifiedItems = useMemo(() => (Array.isArray(items) ? items : []), [items]);
  const unifiedKindCounts = useMemo(() => countNeedsYouKinds(unifiedItems), [unifiedItems]);
  const visibleItems = useMemo(
    () => filterNeedsYouItems(unifiedItems, kindFilter),
    [unifiedItems, kindFilter]
  );
  const unifiedGroups = useMemo(() => groupNeedsYouItems(visibleItems), [visibleItems]);
  const unifiedUnseen = useMemo(() => unseenCount(unifiedItems, seenIds), [unifiedItems, seenIds]);
  const unifiedError = typeof error === 'string' ? redactSensitiveText(error).trim() : '';

  failedDispatchIdsRef.current = failedDispatchIds;
  stoppableWorkerIdsRef.current = stoppableWorkerIds;

  useEffect(() => {
    openGateIdsRef.current = openGateIds;
    const nextSubmitted = new Set(
      Array.from(submittedGateIdsRef.current).filter((gateId) => openGateIds.has(gateId))
    );
    if (nextSubmitted.size !== submittedGateIdsRef.current.size) {
      submittedGateIdsRef.current = nextSubmitted;
      setSubmittedGateIds(nextSubmitted);
    }
    setDrafts((current) => pruneDrafts(current, openGateIds));
    setPendingRejectGateId((current) => (current && !openGateIds.has(current) ? '' : current));
    setLocalError((current) => (current && !openGateIds.has(current.gateId) ? null : current));
  }, [openGateIds]);

  useEffect(() => {
    const nextSubmittedRetry = pruneSet(submittedRetryIdsRef.current, failedDispatchIds);
    if (nextSubmittedRetry !== submittedRetryIdsRef.current) {
      submittedRetryIdsRef.current = nextSubmittedRetry;
      setSubmittedRetryIds(nextSubmittedRetry);
    }
    const nextSubmittedStop = pruneSet(submittedStopIdsRef.current, stoppableWorkerIds);
    if (nextSubmittedStop !== submittedStopIdsRef.current) {
      submittedStopIdsRef.current = nextSubmittedStop;
      setSubmittedStopIds(nextSubmittedStop);
    }
    setPendingStopIds((current) => pruneSet(current, stoppableWorkerIds));
    setLocalDispatchErrors((current) =>
      pruneRecord(current, new Set([...failedDispatchIds, ...waitingWorkerIds]))
    );
  }, [failedDispatchIds, stoppableWorkerIds, waitingWorkerIds]);

  useEffect(() => {
    if (!open) {
      setLocalError(null);
      setPendingRejectGateId('');
      setPendingStopIds(new Set());
      setLocalDispatchErrors({});
      stopFocusRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    saveNeedsYouKindFilter(kindFilter);
  }, [kindFilter]);

  useEffect(() => {
    if (pendingRejectGateId) rejectConfirmRef.current?.focus();
  }, [pendingRejectGateId]);

  useEffect(() => {
    const focusTarget = stopFocusRef.current;
    if (!focusTarget) return;
    if (focusTarget.target === 'cancel' && pendingStopIds.has(focusTarget.dispatchId)) {
      stopFocusRef.current = null;
      stopCancelRefs.current.get(focusTarget.dispatchId)?.focus();
    } else if (focusTarget.target === 'stop' && !pendingStopIds.has(focusTarget.dispatchId)) {
      stopFocusRef.current = null;
      stopButtonRefs.current.get(focusTarget.dispatchId)?.focus();
    }
  }, [pendingStopIds]);

  async function submitResolution(gate: Gate, resolution: string): Promise<void> {
    const gateId = String(gate.id).trim();
    const answer = resolution.trim();
    if (
      !gateId ||
      !answer ||
      inFlightGateRef.current ||
      effectiveBusyGateId ||
      submittedGateIdsRef.current.has(gateId)
    ) {
      return;
    }

    inFlightGateRef.current = gateId;
    setLocalBusyGateId(gateId);
    setLocalError(null);

    try {
      await onResolveGate(gateId, answer);
      setDrafts((current) => ({ ...current, [gateId]: '' }));
      setPendingRejectGateId((current) => (current === gateId ? '' : current));
      if (openGateIdsRef.current.has(gateId)) {
        submittedGateIdsRef.current = new Set(submittedGateIdsRef.current);
        submittedGateIdsRef.current.add(gateId);
        setSubmittedGateIds(new Set(submittedGateIdsRef.current));
      }
    } catch (err) {
      const message = redactSensitiveText(errorMessage(err)).trim() || '提交失败，请重试。';
      setLocalError({ gateId, message });
    } finally {
      if (inFlightGateRef.current === gateId) inFlightGateRef.current = '';
      setLocalBusyGateId((current) => (current === gateId ? '' : current));
    }
  }

  function gateIsBusy(gateId: string): boolean {
    return effectiveBusyGateId === gateId;
  }

  function gateIsSubmitted(gateId: string): boolean {
    return submittedGateIds.has(gateId);
  }

  function chooseOption(gate: Gate, option: string): void {
    const gateId = String(gate.id).trim();
    if (anyBusy || gateIsSubmitted(gateId) || pendingRejectGateId === gateId) return;
    setPendingRejectGateId('');
    setLocalError(null);
    void submitResolution(gate, option);
  }

  function submitCustomAnswer(event: FormEvent<HTMLFormElement>, gate: Gate): void {
    event.preventDefault();
    const gateId = String(gate.id).trim();
    if (anyBusy || gateIsSubmitted(gateId) || pendingRejectGateId === gateId) return;
    const answer = String(drafts[gateId] ?? '').trim();
    if (!answer) {
      setLocalError({ gateId, message: '请先填写回答后再提交。' });
      return;
    }
    setPendingRejectGateId('');
    setLocalError(null);
    void submitResolution(gate, answer);
  }

  function requestReject(gate: Gate): void {
    const gateId = String(gate.id).trim();
    if (anyBusy || gateIsSubmitted(gateId) || pendingRejectGateId === gateId) return;
    setLocalError(null);
    if (normalizeGateKind(gate.kind) === 'push') {
      setPendingRejectGateId(gateId);
      return;
    }
    setPendingRejectGateId('');
    void submitResolution(gate, REJECT_RESOLUTION);
  }

  function confirmReject(gate: Gate): void {
    const gateId = String(gate.id).trim();
    if (anyBusy || gateIsSubmitted(gateId)) return;
    setLocalError(null);
    void submitResolution(gate, REJECT_RESOLUTION);
  }

  function cancelReject(gateId: string): void {
    if (anyBusy) return;
    setPendingRejectGateId((current) => (current === gateId ? '' : current));
    setLocalError(null);
  }

  function clearDispatchError(dispatchId: string): void {
    setLocalDispatchErrors((current) => omitEntry(current, dispatchId));
  }

  async function retryFailedWorker(worker: Dispatch): Promise<void> {
    const dispatchId = String(worker.id).trim();
    if (
      !dispatchId ||
      !onRetryDispatch ||
      inFlightDispatchActionsRef.current.has(dispatchId) ||
      submittedRetryIdsRef.current.has(dispatchId)
    ) {
      return;
    }

    inFlightDispatchActionsRef.current.set(dispatchId, 'retry');
    setBusyDispatchActions((current) => ({ ...current, [dispatchId]: 'retry' }));
    clearDispatchError(dispatchId);
    try {
      await onRetryDispatch(dispatchId);
      if (failedDispatchIdsRef.current.has(dispatchId)) {
        const nextSubmitted = new Set(submittedRetryIdsRef.current);
        nextSubmitted.add(dispatchId);
        submittedRetryIdsRef.current = nextSubmitted;
        setSubmittedRetryIds(nextSubmitted);
      }
    } catch (err) {
      setLocalDispatchErrors((current) => ({
        ...current,
        [dispatchId]: { kind: 'retry', message: dispatchErrorText('retry', err) }
      }));
    } finally {
      if (inFlightDispatchActionsRef.current.get(dispatchId) === 'retry') {
        inFlightDispatchActionsRef.current.delete(dispatchId);
      }
      setBusyDispatchActions((current) =>
        current[dispatchId] === 'retry' ? omitEntry(current, dispatchId) : current
      );
    }
  }

  function requestStopWorker(worker: Worker): void {
    const dispatchId = String(worker.id).trim();
    if (
      !dispatchId ||
      !onStopDispatch ||
      !isStoppableWaitingWorker(worker) ||
      inFlightDispatchActionsRef.current.has(dispatchId) ||
      submittedStopIdsRef.current.has(dispatchId)
    ) {
      return;
    }
    clearDispatchError(dispatchId);
    stopFocusRef.current = { dispatchId, target: 'cancel' };
    setPendingStopIds((current) => {
      if (current.has(dispatchId)) return current;
      const next = new Set(current);
      next.add(dispatchId);
      return next;
    });
  }

  function cancelStopWorker(dispatchId: string): void {
    if (inFlightDispatchActionsRef.current.has(dispatchId)) return;
    stopFocusRef.current = { dispatchId, target: 'stop' };
    setPendingStopIds((current) => removeSetValue(current, dispatchId));
    clearDispatchError(dispatchId);
  }

  async function confirmStopWorker(worker: Worker): Promise<void> {
    const dispatchId = String(worker.id).trim();
    if (
      !dispatchId ||
      !onStopDispatch ||
      !isStoppableWaitingWorker(worker) ||
      inFlightDispatchActionsRef.current.has(dispatchId) ||
      submittedStopIdsRef.current.has(dispatchId)
    ) {
      return;
    }

    inFlightDispatchActionsRef.current.set(dispatchId, 'stop');
    setBusyDispatchActions((current) => ({ ...current, [dispatchId]: 'stop' }));
    clearDispatchError(dispatchId);
    try {
      await onStopDispatch(dispatchId);
      setPendingStopIds((current) => removeSetValue(current, dispatchId));
      if (stoppableWorkerIdsRef.current.has(dispatchId)) {
        const nextSubmitted = new Set(submittedStopIdsRef.current);
        nextSubmitted.add(dispatchId);
        submittedStopIdsRef.current = nextSubmitted;
        setSubmittedStopIds(nextSubmitted);
      }
    } catch (err) {
      setLocalDispatchErrors((current) => ({
        ...current,
        [dispatchId]: { kind: 'stop', message: dispatchErrorText('stop', err) }
      }));
    } finally {
      if (inFlightDispatchActionsRef.current.get(dispatchId) === 'stop') {
        inFlightDispatchActionsRef.current.delete(dispatchId);
      }
      setBusyDispatchActions((current) =>
        current[dispatchId] === 'stop' ? omitEntry(current, dispatchId) : current
      );
    }
  }

  function handleDraftChange(gateId: string, value: string): void {
    const bounded = value.slice(0, MAX_ANSWER_LENGTH);
    setDrafts((current) => ({ ...current, [gateId]: bounded }));
    if (localError?.gateId === gateId) setLocalError(null);
  }

  function workflowDraft(askId: string): WorkflowAskDraft {
    return workflowDrafts[askId] || EMPTY_WORKFLOW_ASK_DRAFT;
  }

  function updateWorkflowDraft(askId: string, field: keyof WorkflowAskDraft, value: string): void {
    setWorkflowDrafts((current) => ({
      ...current,
      [askId]: {
        ...(current[askId] || EMPTY_WORKFLOW_ASK_DRAFT),
        [field]: value.slice(0, MAX_ANSWER_LENGTH)
      }
    }));
    if (workflowLocalErrors[askId]) {
      setWorkflowLocalErrors((current) => {
        const next = { ...current };
        delete next[askId];
        return next;
      });
    }
  }

  async function submitWorkflowAsk(ask: WorkflowAsk): Promise<void> {
    if (!onResolveWorkflowAsk) return;
    const busyKey = `${ask.runId}:${ask.stepId}`;
    if (workflowBusyRef.current.has(busyKey)) return;
    const draft = workflowDraft(ask.id);
    const answer = (draft.custom.trim() || draft.selected.trim()).trim();
    const reason = draft.reason.trim();
    if (!answer) {
      setWorkflowLocalErrors((current) => ({
        ...current,
        [ask.id]: '请选择一个选项或填写回答'
      }));
      return;
    }
    if (ask.requiredReason && !reason) {
      setWorkflowLocalErrors((current) => ({
        ...current,
        [ask.id]: '这次审批必须填写理由'
      }));
      return;
    }
    workflowBusyRef.current.add(busyKey);
    setWorkflowLocalBusy((current) => ({ ...current, [ask.id]: true }));
    setWorkflowLocalErrors((current) => {
      if (!(ask.id in current)) return current;
      const next = { ...current };
      delete next[ask.id];
      return next;
    });
    try {
      await onResolveWorkflowAsk(ask, { answer, reason });
      setWorkflowDrafts((current) => {
        if (!(ask.id in current)) return current;
        const next = { ...current };
        delete next[ask.id];
        return next;
      });
    } catch (err) {
      const detail = redactSensitiveText(errorMessage(err)).trim();
      setWorkflowLocalErrors((current) => ({
        ...current,
        [ask.id]: detail || '提交审批失败，请重试'
      }));
    } finally {
      workflowBusyRef.current.delete(busyKey);
      setWorkflowLocalBusy((current) => {
        if (!(ask.id in current)) return current;
        const next = { ...current };
        delete next[ask.id];
        return next;
      });
    }
  }

  const errorGate = localError
    ? attention.openGates.find((gate) => String(gate.id).trim() === localError.gateId)
    : undefined;
  const visibleError = localError
    ? `${errorGate ? gateAgentName(errorGate) : 'Gate'}：${localError.message}`
    : error
      ? redactSensitiveText(error).trim()
      : '';

  function handleUnifiedBodyKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (!unifiedMode) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;
    const key = event.key;
    let delta = 0;
    let jump: 'first' | 'last' | null = null;
    if (key === 'j' || key === 'J' || key === 'ArrowDown') {
      delta = 1;
    } else if (key === 'k' || key === 'K' || key === 'ArrowUp') {
      delta = -1;
    } else if (key === 'Home') {
      jump = 'first';
    } else if (key === 'End') {
      jump = 'last';
    } else {
      return;
    }

    const buttons = Array.from(
      unifiedBodyRef.current?.querySelectorAll<HTMLButtonElement>(
        '[data-testid^="needs-you-item-action-"]'
      ) ?? []
    ).filter((el) => !el.disabled && el.isConnected);
    if (buttons.length === 0) return;

    const active = document.activeElement;
    const current = buttons.indexOf(active as HTMLButtonElement);
    let nextIndex: number;
    if (jump === 'first') {
      nextIndex = 0;
    } else if (jump === 'last') {
      nextIndex = buttons.length - 1;
    } else if (delta > 0) {
      nextIndex = current < 0 ? 0 : Math.min(buttons.length - 1, current + 1);
    } else {
      nextIndex = current < 0 ? buttons.length - 1 : Math.max(0, current - 1);
    }

    event.preventDefault();
    const target = buttons[nextIndex];
    target.focus();
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest' });
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      dialogClassName="ao-modal--md ao-needsyou-dialog"
      overlayClassName="ao-needsyou-overlay"
      testId="needsyou-modal"
      busy={modalBusy}
    >
      <div className="ao-needsyou-shell" onKeyDown={handleUnifiedBodyKeyDown}>
        <header className="ao-needsyou-head">
          <div className="ao-needsyou-heading">
            <h2 id={titleId}>需要你处理</h2>
            <p id={descriptionId}>未决 Gate、等待人工的 Worker 与失败记录集中在这里。</p>
          </div>
          <button
            type="button"
            className="ao-needsyou-close"
            aria-label="关闭需要你处理"
            title="关闭需要你处理"
            data-testid="needsyou-close"
            disabled={modalBusy}
            onClick={onClose}
          >
            ×
          </button>
        </header>

        {unifiedMode ? (
          <>
            <div className="ao-needsyou-toolbar" data-testid="needs-you-toolbar">
              <span className="ao-needsyou-toolbar-summary">
                共 {unifiedItems.length} 项 · {unifiedUnseen} 项未读
              </span>
              <div className="ao-needsyou-toolbar-actions">
                <button
                  type="button"
                  className="ao-needsyou-button"
                  data-testid="needs-you-refresh"
                  disabled={!onRefresh}
                  onClick={() => onRefresh?.()}
                >
                  刷新
                </button>
                <button
                  type="button"
                  className="ao-needsyou-button"
                  data-testid="needs-you-mark-all-read"
                  disabled={!onMarkAllRead || unifiedUnseen === 0}
                  onClick={() => onMarkAllRead?.()}
                >
                  全部已读
                </button>
                <button
                  type="button"
                  className="ao-needsyou-button"
                  data-testid="needs-you-mute-toggle"
                  aria-pressed={!!muted}
                  disabled={!onToggleMute}
                  onClick={() => onToggleMute?.()}
                >
                  {muted ? '已静音' : '静音通知'}
                </button>
              </div>
            </div>

            <div className="ao-needsyou-kind-chips" data-testid="needs-you-kind-chips">
              {NEEDS_YOU_KIND_FILTERS.map(({ id, label }) => {
                const active = kindFilter === id;
                return (
                  <button
                    key={id}
                    type="button"
                    className="ao-needsyou-kind-chip"
                    aria-pressed={active}
                    data-testid={`needs-you-kind-chip-${id}`}
                    onClick={() => setKindFilter(id)}
                  >
                    {label} {unifiedKindCounts[id]}
                  </button>
                );
              })}
            </div>

            <div className="ao-needsyou-body" data-testid="needs-you-body" ref={unifiedBodyRef}>
              {loading && unifiedItems.length === 0 ? (
                <div className="ao-needsyou-empty" data-testid="needs-you-loading" role="status">
                  <strong>正在加载需要你处理的事项…</strong>
                </div>
              ) : (
                <>
                  {unifiedError ? (
                    <div
                      className="ao-needsyou-unified-error"
                      role="alert"
                      data-testid="needs-you-error"
                    >
                      <span>{unifiedError}</span>
                      <button
                        type="button"
                        className="ao-needsyou-button is-retry"
                        data-testid="needs-you-retry"
                        disabled={!onRefresh}
                        onClick={() => onRefresh?.()}
                      >
                        重试
                      </button>
                    </div>
                  ) : null}
                  {unifiedItems.length === 0 ? (
                    <div className="ao-needsyou-empty" data-testid="needs-you-empty">
                      <span className="ao-empty-star" aria-hidden="true">
                        ✦
                      </span>
                      <strong>现在没有需要你处理的事项</strong>
                      <p className="ao-empty-poem" aria-hidden="true">
                        星辰记录过去，而我推倒重演。
                      </p>
                    </div>
                  ) : visibleItems.length === 0 ? (
                    <div className="ao-needsyou-empty" data-testid="needs-you-filter-empty">
                      <span className="ao-empty-star" aria-hidden="true">
                        ✦
                      </span>
                      <strong>没有该类型的待处理项</strong>
                      <button
                        type="button"
                        className="ao-needsyou-button"
                        data-testid="needs-you-filter-empty-clear"
                        onClick={() => setKindFilter('all')}
                      >
                        查看全部
                      </button>
                    </div>
                  ) : (
                    unifiedGroups.map((group) => (
                      <section
                        key={group.kind}
                        className="ao-needsyou-section ao-needsyou-unified-group"
                        data-testid={`needs-you-group-${group.kind}`}
                        aria-labelledby={`${baseId}-unified-${group.kind}-heading`}
                      >
                        <div className="ao-needsyou-section-head">
                          <h3 id={`${baseId}-unified-${group.kind}-heading`}>{group.label}</h3>
                          <span>{group.items.length} 项</span>
                        </div>
                        <div className="ao-needsyou-list">
                          {group.items.map((item) => {
                            const tone = kindTone(item.kind);
                            const risk = riskLabel(item.risk);
                            const riskKey = String(item.risk ?? '')
                              .trim()
                              .toLowerCase();
                            const options = Array.isArray(item.options)
                              ? item.options
                                  .map((option) => String(option ?? '').trim())
                                  .filter(Boolean)
                                  .slice(0, 6)
                              : [];
                            const unread = !isSeen(item, seenIds);
                            const createdAt = String(item.createdAt ?? '').trim();
                            return (
                              <article
                                key={item.id}
                                className={`ao-needsyou-item ao-needsyou-unified-item is-tone-${tone} ${
                                  unread ? 'is-unread' : ''
                                }`}
                                data-testid={`needs-you-item-${item.id}`}
                                data-kind={item.kind}
                                onClick={() => onJump?.(item)}
                              >
                                <header className="ao-needsyou-item-head">
                                  <div className="ao-needsyou-item-title">
                                    {unread ? (
                                      <span
                                        className="ao-needsyou-unread-dot"
                                        data-testid={`needs-you-item-unread-${item.id}`}
                                        title="未读"
                                        aria-label="未读"
                                      />
                                    ) : null}
                                    <span
                                      className={`ao-needsyou-badge is-${tone}`}
                                      data-testid="needs-you-item-badge"
                                    >
                                      {kindBadge(item.kind)}
                                    </span>
                                    <strong>{item.title}</strong>
                                    {risk ? (
                                      <span
                                        className={`ao-needsyou-risk is-${riskKey}`}
                                        data-testid="needs-you-item-risk"
                                      >
                                        {risk}
                                      </span>
                                    ) : null}
                                  </div>
                                </header>
                                {item.detail ? (
                                  <p className="ao-needsyou-unified-detail">{item.detail}</p>
                                ) : null}
                                {options.length > 0 ? (
                                  <div
                                    className="ao-needsyou-unified-options"
                                    role="group"
                                    aria-label="可选项"
                                  >
                                    {options.map((option, optionIndex) => (
                                      <span
                                        key={`${option}-${optionIndex}`}
                                        className="ao-needsyou-chip"
                                        data-testid="needs-you-item-option"
                                      >
                                        {option}
                                      </span>
                                    ))}
                                  </div>
                                ) : null}
                                <div className="ao-needsyou-unified-foot">
                                  <div className="ao-needsyou-meta">
                                    {createdAt ? (
                                      <time dateTime={createdAt}>{formatTime(createdAt)}</time>
                                    ) : null}
                                  </div>
                                  <button
                                    type="button"
                                    className="ao-needsyou-button is-primary"
                                    data-testid={`needs-you-item-action-${item.id}`}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      onJump?.(item);
                                    }}
                                  >
                                    {actionLabel(item)}
                                  </button>
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      </section>
                    ))
                  )}
                </>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="ao-needsyou-summary" data-testid="needsyou-summary" aria-live="polite">
              <strong data-testid="needsyou-count">共 {total} 项需要处理</strong>
              <div className="ao-needsyou-counts">
                <span>{attention.openGates.length} 个 Gate</span>
                <span>{attention.waitingWorkers.length} 个等待 Worker</span>
                <span>{attention.failedDispatches.length} 个失败</span>
                <span>{pendingWorkflowAsks.length} 个工作流审批</span>
              </div>
              {linkedWaitingCount > 0 ? (
                <p className="ao-needsyou-count-note">
                  {linkedWaitingCount} 个等待 Worker 已关联 open Gate，汇总不重复计数。
                </p>
              ) : null}
            </div>

            {visibleError ? (
              <p className="ao-needsyou-error" role="alert" data-testid="needsyou-error">
                {visibleError}
              </p>
            ) : null}

            <div className="ao-needsyou-body">
              {isEmpty ? (
                <div className="ao-needsyou-empty" data-testid="needsyou-empty">
                  <span className="ao-empty-star" aria-hidden="true">
                    ✦
                  </span>
                  <strong>目前没有需要你处理的事项</strong>
                  <p>新的 Gate、人工等待或失败记录会出现在这里。</p>
                  <p className="ao-empty-poem" aria-hidden="true">
                    星辰记录过去，而我推倒重演。
                  </p>
                </div>
              ) : (
                <>
                  {attention.openGates.length > 0 ? (
                    <section
                      className="ao-needsyou-section"
                      aria-labelledby={`${baseId}-gates-heading`}
                    >
                      <div className="ao-needsyou-section-head">
                        <h3 id={`${baseId}-gates-heading`}>待处理 Gate</h3>
                        <span>{attention.openGates.length} 项</span>
                      </div>
                      <div className="ao-needsyou-list">
                        {attention.openGates.map((gate, index) => {
                          const gateId = String(gate.id).trim();
                          const kind = normalizeGateKind(gate.kind);
                          const options = normalizeOptions(gate.options);
                          const agentName = gateAgentName(gate);
                          const question = gateQuestion(gate);
                          const createdAt = firstText(gate.createdAt);
                          const gateBusy = gateIsBusy(gateId);
                          const gateSubmitted = gateIsSubmitted(gateId);
                          const gateConfirmingReject =
                            kind === 'push' && pendingRejectGateId === gateId;
                          const formLocked = anyBusy || gateSubmitted || gateConfirmingReject;
                          const draft = drafts[gateId] ?? '';
                          const answerId = `${baseId}-answer-${index}`;
                          const answerHintId = `${baseId}-answer-hint-${index}`;
                          const rejectConfirmId = `${baseId}-reject-confirm-${index}`;
                          const stateText = gateSubmitted
                            ? '待刷新'
                            : gateBusy
                              ? '提交中…'
                              : gateConfirmingReject
                                ? '等待确认'
                                : '待处理';

                          return (
                            <article
                              key={gateId}
                              className={`ao-needsyou-item ao-needsyou-gate-item is-kind-${kind} ${
                                gateSubmitted ? 'is-submitted' : ''
                              }`}
                              data-testid="needsyou-gate-item"
                              data-gate-id={gateId}
                              data-gate-kind={kind}
                              aria-busy={gateBusy ? true : undefined}
                            >
                              <header className="ao-needsyou-item-head">
                                <div className="ao-needsyou-item-title">
                                  <span className={`ao-needsyou-badge is-${kind}`}>
                                    {GATE_KIND_LABELS[kind]}
                                  </span>
                                  <strong>{agentName}</strong>
                                </div>
                                <span
                                  className={`ao-needsyou-state ${
                                    gateSubmitted ? 'is-success' : gateBusy ? 'is-busy' : ''
                                  }`}
                                >
                                  {stateText}
                                </span>
                              </header>

                              <p className="ao-needsyou-question">{question}</p>

                              <div className="ao-needsyou-meta">
                                {createdAt ? (
                                  <time dateTime={createdAt}>发起于 {formatTime(createdAt)}</time>
                                ) : null}
                                <span>
                                  Gate <code>{gateId}</code>
                                </span>
                              </div>

                              {kind === 'push' ? (
                                <p className="ao-needsyou-push-note" role="note">
                                  批准不会自动执行 git push，真正 push 仍需单独确认。
                                </p>
                              ) : null}

                              {options.length > 0 ? (
                                <div
                                  className="ao-needsyou-options"
                                  role="group"
                                  aria-label={`${agentName} 的快捷回答`}
                                >
                                  {options.map((option) => (
                                    <button
                                      key={option}
                                      type="button"
                                      className="ao-needsyou-button is-option"
                                      data-testid="needsyou-option"
                                      disabled={formLocked}
                                      onClick={() => chooseOption(gate, option)}
                                    >
                                      {option}
                                    </button>
                                  ))}
                                </div>
                              ) : null}

                              <form
                                className="ao-needsyou-answer"
                                onSubmit={(event) => submitCustomAnswer(event, gate)}
                              >
                                <label htmlFor={answerId} className="ao-needsyou-label">
                                  文本回答
                                </label>
                                <textarea
                                  id={answerId}
                                  className="ao-needsyou-textarea"
                                  data-testid="needsyou-answer-input"
                                  value={draft}
                                  maxLength={MAX_ANSWER_LENGTH}
                                  rows={3}
                                  placeholder="输入回答或决定…"
                                  disabled={formLocked}
                                  aria-describedby={answerHintId}
                                  onChange={(event) =>
                                    handleDraftChange(gateId, event.target.value)
                                  }
                                />
                                <div className="ao-needsyou-answer-foot">
                                  <span id={answerHintId} className="ao-needsyou-answer-hint">
                                    最多 4000 字 · {draft.length}/4000
                                  </span>
                                  <button
                                    type="submit"
                                    className="ao-needsyou-button is-primary"
                                    data-testid="needsyou-resolve"
                                    disabled={formLocked}
                                    aria-busy={gateBusy ? true : undefined}
                                  >
                                    {gateSubmitted ? '已提交' : gateBusy ? '提交中…' : '提交回答'}
                                  </button>
                                </div>
                              </form>

                              <div className="ao-needsyou-actions">
                                <button
                                  type="button"
                                  className="ao-needsyou-button is-reject"
                                  data-testid="needsyou-reject"
                                  disabled={formLocked}
                                  aria-busy={gateBusy ? true : undefined}
                                  aria-expanded={kind === 'push' ? gateConfirmingReject : undefined}
                                  aria-controls={gateConfirmingReject ? rejectConfirmId : undefined}
                                  onClick={() => requestReject(gate)}
                                >
                                  拒绝
                                </button>
                              </div>

                              {gateConfirmingReject ? (
                                <div
                                  id={rejectConfirmId}
                                  className="ao-needsyou-confirm"
                                  role="group"
                                  aria-label="确认拒绝 Gate"
                                >
                                  <p>
                                    <strong>再次确认拒绝？</strong>
                                  </p>
                                  <p>此操作只记录 Gate 决定，不会自动执行 git push。</p>
                                  <div className="ao-needsyou-confirm-actions">
                                    <button
                                      type="button"
                                      className="ao-needsyou-button"
                                      disabled={gateBusy}
                                      onClick={() => cancelReject(gateId)}
                                    >
                                      取消
                                    </button>
                                    <button
                                      ref={rejectConfirmRef}
                                      type="button"
                                      className="ao-needsyou-button is-danger-solid"
                                      data-testid="needsyou-reject-confirm"
                                      disabled={gateBusy}
                                      aria-busy={gateBusy ? true : undefined}
                                      onClick={() => confirmReject(gate)}
                                    >
                                      {gateBusy ? '提交中…' : '确认拒绝'}
                                    </button>
                                  </div>
                                </div>
                              ) : null}

                              {gateBusy && !gateSubmitted ? (
                                <p className="ao-needsyou-feedback is-busy" role="status">
                                  正在提交决定…
                                </p>
                              ) : null}
                              {gateSubmitted ? (
                                <p className="ao-needsyou-feedback is-success" role="status">
                                  决定已提交，等待状态刷新。
                                </p>
                              ) : null}
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  ) : null}

                  {attention.waitingWorkers.length > 0 ? (
                    <section
                      className="ao-needsyou-section"
                      aria-labelledby={`${baseId}-workers-heading`}
                    >
                      <div className="ao-needsyou-section-head">
                        <h3 id={`${baseId}-workers-heading`}>等待中的 Worker</h3>
                        <span>{attention.waitingWorkers.length} 个</span>
                      </div>
                      <div className="ao-needsyou-list">
                        {attention.waitingWorkers.map((worker, index) => {
                          const workerId = String(worker.id).trim();
                          const linkedGate = findLinkedOpenGate(worker, attention.openGates);
                          const reason = workerWaitReason(worker, linkedGate);
                          const startedAt = workerTime(worker);
                          const agentName = workerAgentName(worker);
                          const showStop =
                            Boolean(onStopDispatch) && isStoppableWaitingWorker(worker);
                          const dispatchBusyKind = busyDispatchActions[workerId];
                          const actionBusy = Boolean(dispatchBusyKind);
                          const stopBusy = dispatchBusyKind === 'stop';
                          const confirmingStop = pendingStopIds.has(workerId);
                          const stopSubmitted = submittedStopIds.has(workerId);
                          const stopError =
                            localDispatchErrors[workerId]?.kind === 'stop'
                              ? localDispatchErrors[workerId].message
                              : '';
                          const stopConfirmId = `${baseId}-stop-confirm-${index}`;
                          return (
                            <article
                              key={workerId}
                              className="ao-needsyou-item ao-needsyou-worker-item"
                              data-testid="needsyou-worker-item"
                              data-worker-id={workerId}
                              data-dispatch-id={workerId}
                              aria-busy={actionBusy ? true : undefined}
                            >
                              <header className="ao-needsyou-item-head">
                                <div className="ao-needsyou-item-title">
                                  <span className="ao-needsyou-badge is-waiting">等待人工</span>
                                  <strong>{agentName}</strong>
                                </div>
                                <span className="ao-needsyou-state">
                                  {statusLabel(worker.status)}
                                </span>
                              </header>
                              <dl className="ao-needsyou-facts">
                                <div>
                                  <dt>任务</dt>
                                  <dd>{taskTitleFor(worker, taskById)}</dd>
                                </div>
                                <div>
                                  <dt>等待原因</dt>
                                  <dd>{reason}</dd>
                                </div>
                                {linkedGate ? (
                                  <div>
                                    <dt>关联 Gate</dt>
                                    <dd>
                                      <code>{String(linkedGate.id).trim()}</code> ·{' '}
                                      {GATE_KIND_LABELS[normalizeGateKind(linkedGate.kind)]}
                                    </dd>
                                  </div>
                                ) : null}
                              </dl>
                              <div className="ao-needsyou-meta">
                                <span>
                                  Worker <code>{workerId}</code>
                                </span>
                                {startedAt ? (
                                  <time dateTime={startedAt.iso}>{startedAt.label}</time>
                                ) : null}
                              </div>
                              {showStop ? (
                                <>
                                  <div className="ao-needsyou-actions">
                                    <button
                                      ref={(node) => {
                                        if (node) stopButtonRefs.current.set(workerId, node);
                                        else stopButtonRefs.current.delete(workerId);
                                      }}
                                      type="button"
                                      className="ao-needsyou-button is-stop"
                                      data-testid="needsyou-stop-worker"
                                      data-dispatch-id={workerId}
                                      title={`停止 Worker：${agentName}（${workerId}）`}
                                      disabled={actionBusy || confirmingStop || stopSubmitted}
                                      aria-busy={stopBusy ? true : undefined}
                                      aria-expanded={confirmingStop ? true : undefined}
                                      aria-controls={confirmingStop ? stopConfirmId : undefined}
                                      onClick={() => requestStopWorker(worker)}
                                    >
                                      {stopSubmitted ? '已提交' : '停止 Worker'}
                                    </button>
                                  </div>

                                  {confirmingStop ? (
                                    <div
                                      id={stopConfirmId}
                                      className="ao-needsyou-confirm"
                                      role="group"
                                      aria-label="确认停止 Worker"
                                    >
                                      <p role={stopError ? undefined : 'alert'}>
                                        <strong>停止后无法恢复，将等待真实停止证明</strong>
                                      </p>
                                      {linkedGate ? (
                                        <p className="ao-needsyou-confirm-note">
                                          停止 Worker 不会自动解决关联 Gate，Gate 仍可单独处理。
                                        </p>
                                      ) : null}
                                      <div className="ao-needsyou-confirm-actions">
                                        <button
                                          ref={(node) => {
                                            if (node) stopCancelRefs.current.set(workerId, node);
                                            else stopCancelRefs.current.delete(workerId);
                                          }}
                                          type="button"
                                          className="ao-needsyou-button"
                                          data-testid="needsyou-stop-cancel"
                                          title={`取消停止 ${agentName}`}
                                          disabled={stopBusy}
                                          onClick={() => cancelStopWorker(workerId)}
                                        >
                                          取消
                                        </button>
                                        <button
                                          type="button"
                                          className="ao-needsyou-button is-danger-solid"
                                          data-testid="needsyou-stop-confirm"
                                          title={`确认停止 ${agentName} 并校验停止证明`}
                                          disabled={actionBusy}
                                          aria-busy={stopBusy ? true : undefined}
                                          onClick={() => void confirmStopWorker(worker)}
                                        >
                                          {stopBusy ? '停止中…' : '确认停止'}
                                        </button>
                                      </div>
                                    </div>
                                  ) : null}

                                  {stopBusy ? (
                                    <p className="ao-needsyou-feedback is-busy" role="status">
                                      正在停止 Worker 并等待真实停止证明…
                                    </p>
                                  ) : null}
                                  {stopSubmitted && !stopBusy ? (
                                    <p className="ao-needsyou-feedback is-success" role="status">
                                      停止请求已完成，等待状态刷新。
                                    </p>
                                  ) : null}
                                  {stopError ? (
                                    <p
                                      className="ao-needsyou-action-error"
                                      role="alert"
                                      data-testid="needsyou-action-error"
                                    >
                                      {stopError}
                                    </p>
                                  ) : null}
                                </>
                              ) : null}
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  ) : null}

                  {attention.failedDispatches.length > 0 ? (
                    <section
                      className="ao-needsyou-section"
                      aria-labelledby={`${baseId}-failures-heading`}
                    >
                      <div className="ao-needsyou-section-head">
                        <h3 id={`${baseId}-failures-heading`}>失败的 Worker</h3>
                        <span>{attention.failedDispatches.length} 个</span>
                      </div>
                      <div className="ao-needsyou-list">
                        {attention.failedDispatches.map((worker) => {
                          const workerId = String(worker.id).trim();
                          const stage = firstText(worker.failedStage);
                          const summary = failureSummary(worker);
                          const endedAt = workerTime(worker, true);
                          const agentName = workerAgentName(worker);
                          const dispatchBusyKind = busyDispatchActions[workerId];
                          const actionBusy = Boolean(dispatchBusyKind);
                          const retryBusy = dispatchBusyKind === 'retry';
                          const retrySubmitted = submittedRetryIds.has(workerId);
                          const retryError =
                            localDispatchErrors[workerId]?.kind === 'retry'
                              ? localDispatchErrors[workerId].message
                              : '';
                          return (
                            <article
                              key={workerId}
                              className="ao-needsyou-item ao-needsyou-failure-item"
                              data-testid="needsyou-failure-item"
                              data-worker-id={workerId}
                              data-dispatch-id={workerId}
                              aria-busy={actionBusy ? true : undefined}
                            >
                              <header className="ao-needsyou-item-head">
                                <div className="ao-needsyou-item-title">
                                  <span className="ao-needsyou-badge is-danger">失败</span>
                                  <strong>{agentName}</strong>
                                </div>
                                <span className="ao-needsyou-state is-danger">
                                  {stage
                                    ? `失败阶段：${failedStageLabel(stage)}`
                                    : statusLabel(worker.status)}
                                </span>
                              </header>
                              <dl className="ao-needsyou-facts">
                                <div>
                                  <dt>任务</dt>
                                  <dd>{taskTitleFor(worker, taskById)}</dd>
                                </div>
                              </dl>
                              <div className="ao-needsyou-failure-summary">
                                <span className="ao-needsyou-summary-label">错误摘要</span>
                                <p>{summary}</p>
                              </div>
                              <div className="ao-needsyou-meta">
                                <span>
                                  Worker <code>{workerId}</code>
                                </span>
                                {endedAt ? (
                                  <time dateTime={endedAt.iso}>{endedAt.label}</time>
                                ) : null}
                              </div>
                              {onRetryDispatch ? (
                                <>
                                  <div className="ao-needsyou-actions">
                                    <button
                                      type="button"
                                      className="ao-needsyou-button is-retry"
                                      data-testid="needsyou-retry"
                                      data-dispatch-id={workerId}
                                      title={`重试 Worker：${agentName}（${workerId}）`}
                                      disabled={actionBusy || retrySubmitted}
                                      aria-busy={retryBusy ? true : undefined}
                                      onClick={() => void retryFailedWorker(worker)}
                                    >
                                      {retrySubmitted
                                        ? '已重试'
                                        : retryBusy
                                          ? '重试中…'
                                          : '重试 Worker'}
                                    </button>
                                  </div>

                                  {retryBusy ? (
                                    <p className="ao-needsyou-feedback is-busy" role="status">
                                      正在重试 Worker…
                                    </p>
                                  ) : null}
                                  {retrySubmitted && !retryBusy ? (
                                    <p className="ao-needsyou-feedback is-success" role="status">
                                      已提交重试，等待状态刷新。
                                    </p>
                                  ) : null}
                                  {retryError ? (
                                    <p
                                      className="ao-needsyou-action-error"
                                      role="alert"
                                      data-testid="needsyou-action-error"
                                    >
                                      {retryError}
                                    </p>
                                  ) : null}
                                </>
                              ) : null}
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  ) : null}

                  {pendingWorkflowAsks.length > 0 ? (
                    <section
                      className="ao-needsyou-section"
                      aria-labelledby={`${baseId}-workflow-asks-heading`}
                      data-testid="needsyou-workflow-asks"
                    >
                      <div className="ao-needsyou-section-head">
                        <h3 id={`${baseId}-workflow-asks-heading`}>工作流审批</h3>
                        <span>{pendingWorkflowAsks.length} 项</span>
                      </div>
                      <div className="ao-needsyou-list">
                        {pendingWorkflowAsks.map((ask) => {
                          const draft = workflowDraft(ask.id);
                          const busy = Boolean(workflowLocalBusy[ask.id]);
                          const errorText = workflowLocalErrors[ask.id] || '';
                          const options = Array.isArray(ask.options)
                            ? Array.from(
                                new Set(
                                  ask.options
                                    .map((option) => String(option ?? '').trim())
                                    .filter(Boolean)
                                )
                              )
                            : [];
                          const answerId = `${baseId}-workflow-answer-${ask.id}`;
                          const reasonId = `${baseId}-workflow-reason-${ask.id}`;
                          const locked = busy || !onResolveWorkflowAsk;
                          return (
                            <article
                              key={ask.id}
                              className="ao-needsyou-item ao-needsyou-gate-item is-kind-approval"
                              data-testid={`needsyou-workflow-ask-${ask.id}`}
                            >
                              <header className="ao-needsyou-item-head">
                                <div className="ao-needsyou-item-title">
                                  <span className="ao-needsyou-badge is-approval">工作流审批</span>
                                  <strong>{ask.workflowName || ask.workflowId}</strong>
                                </div>
                                <span className="ao-needsyou-state">
                                  {busy ? '提交中…' : '待处理'}
                                </span>
                              </header>
                              <p className="ao-needsyou-question">{ask.question}</p>
                              <div className="ao-needsyou-meta">
                                <span>
                                  步骤 <code>{ask.stepId}</code>
                                </span>
                                <span>
                                  运行 <code>{ask.runId}</code>
                                </span>
                              </div>
                              {options.length > 0 ? (
                                <div
                                  className="ao-needsyou-options"
                                  role="group"
                                  aria-label="可选审批结果"
                                >
                                  {options.map((option) => (
                                    <button
                                      key={option}
                                      type="button"
                                      className="ao-needsyou-button is-option"
                                      data-testid={`needsyou-workflow-option-${ask.id}-${option}`}
                                      disabled={locked}
                                      aria-pressed={draft.selected === option}
                                      onClick={() =>
                                        updateWorkflowDraft(ask.id, 'selected', option)
                                      }
                                    >
                                      {option}
                                    </button>
                                  ))}
                                </div>
                              ) : null}
                              <div className="ao-needsyou-answer">
                                <label htmlFor={answerId} className="ao-needsyou-label">
                                  自定义回答{options.length > 0 ? '（可选，覆盖选项）' : ''}
                                </label>
                                <input
                                  id={answerId}
                                  className="ao-needsyou-textarea"
                                  data-testid={`needsyou-workflow-custom-${ask.id}`}
                                  value={draft.custom}
                                  maxLength={MAX_ANSWER_LENGTH}
                                  placeholder="输入回答或审批意见…"
                                  disabled={locked}
                                  onChange={(event) =>
                                    updateWorkflowDraft(ask.id, 'custom', event.target.value)
                                  }
                                />
                              </div>
                              {ask.requiredReason ? (
                                <div className="ao-needsyou-answer">
                                  <label htmlFor={reasonId} className="ao-needsyou-label">
                                    理由（必填）
                                  </label>
                                  <textarea
                                    id={reasonId}
                                    className="ao-needsyou-textarea"
                                    data-testid={`needsyou-workflow-reason-${ask.id}`}
                                    value={draft.reason}
                                    maxLength={MAX_ANSWER_LENGTH}
                                    rows={2}
                                    disabled={locked}
                                    onChange={(event) =>
                                      updateWorkflowDraft(ask.id, 'reason', event.target.value)
                                    }
                                  />
                                </div>
                              ) : null}
                              {errorText ? (
                                <p
                                  className="ao-needsyou-action-error"
                                  role="alert"
                                  data-testid={`needsyou-workflow-error-${ask.id}`}
                                >
                                  {errorText}
                                </p>
                              ) : null}
                              <div className="ao-needsyou-actions">
                                <button
                                  type="button"
                                  className="ao-needsyou-button is-primary"
                                  data-testid={`needsyou-workflow-submit-${ask.id}`}
                                  disabled={locked}
                                  aria-busy={busy || undefined}
                                  onClick={() => void submitWorkflowAsk(ask)}
                                >
                                  {busy ? '提交中…' : '提交审批'}
                                </button>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </section>
                  ) : null}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
