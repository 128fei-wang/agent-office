import { create } from 'zustand';
import { api, type CreateRunPayload, type SendMessagePayload } from '../api/client';
import type {
  AcceptTaskResult,
  AgentOption,
  DeleteCheckpointResponse,
  MessagePriority,
  ProviderInfo,
  RemoteHost,
  RestoreCheckpointResponse,
  RunCheckpoint,
  RunGoal,
  RemoveRunResult,
  RunSummary,
  SetRunGoalPayload,
  Transcript,
  Workspace
} from '../api/types';
import type { ComposerSendInput, CreateRunInput } from '../components/contracts';
import { isRunSchedulingPaused } from '../components/shell/statusMeta';
import { createRequestId, errorMessage, excerpt, statusLabel } from '../utils/format';

export interface RefreshOptions {
  silent?: boolean;
}

export interface FeedbackItem {
  id: string;
  tone: 'info' | 'success' | 'warning' | 'danger';
  title: string;
  detail?: string;
}

export interface RemoveRunOutcome {
  alreadyRemoved: boolean;
}

export interface WorkspaceState {
  runs: RunSummary[];
  selectedRunId: string;
  transcript: Transcript | null;
  workspaces: Workspace[];
  agents: AgentOption[];
  providers: ProviderInfo[];
  hosts: RemoteHost[];
  loadingRuns: boolean;
  loadingTranscript: boolean;
  metaLoaded: boolean;
  error: string;
  sending: boolean;
  composerError: string;
  composerNotice: string;
  creating: boolean;
  createError: string;
  unreadCount: number;
  currentBridgeRunId: string;
  switchingPause: boolean;
  pausingRunId: string;
  removingRunId: string;
  acceptingTaskId: string;
  acceptTaskError: string;
  acceptTaskResults: Record<string, AcceptTaskResult>;
  lastAcceptTaskId: string;
  feedbackItems: FeedbackItem[];
  lastUpdatedAt: number;
  init: () => Promise<void>;
  refreshRuns: (silent?: boolean) => Promise<void>;
  refreshHosts: () => Promise<void>;
  refreshTranscript: (force?: boolean, silent?: boolean) => Promise<void>;
  refreshUnread: () => Promise<void>;
  refreshAll: (options?: RefreshOptions) => Promise<void>;
  selectRun: (runId: string, alreadyBound?: boolean) => Promise<void>;
  removeRun: (runId: string) => Promise<RemoveRunOutcome>;
  toggleRunPaused: (runId: string) => Promise<void>;
  sendMessage: (input: ComposerSendInput) => Promise<void>;
  resolveGate: (gateId: string, resolution: string) => Promise<void>;
  retryDispatch: (dispatchId: string) => Promise<void>;
  stopDispatch: (dispatchId: string) => Promise<void>;
  acceptTask: (taskId: string, dispatchId?: string) => Promise<AcceptTaskResult>;
  clearAcceptFeedback: () => void;
  pushFeedback: (item: Omit<FeedbackItem, 'id'> & { id?: string }) => string;
  dismissFeedback: (id: string) => void;
  createRun: (input: CreateRunInput) => Promise<RunSummary>;
  setRunGoal: (runId: string, body: SetRunGoalPayload) => Promise<RunGoal>;
  toggleRunGoalPause: (runId: string, paused?: boolean) => Promise<RunGoal>;
  clearRunGoal: (runId: string) => Promise<RunGoal | null>;
  createRunCheckpoint: (runId: string, label?: string) => Promise<RunCheckpoint>;
  restoreRunCheckpoint: (runId: string, checkpointId: string) => Promise<RestoreCheckpointResponse>;
  deleteRunCheckpoint: (runId: string, checkpointId: string) => Promise<DeleteCheckpointResponse>;
  clearCreateError: () => void;
}

const MESSAGE_PRIORITIES = new Set<MessagePriority>(['low', 'normal', 'high', 'urgent']);
let unreadRequestSeq = 0;
let feedbackSeq = 0;
// Newest response wins when a manual refresh overlaps a silent background poll.
let runsRequestSeq = 0;
let transcriptRequestSeq = 0;
let runsVisibleLoadingSeq = 0;
let transcriptVisibleLoadingSeq = 0;
let runSelectionSeq = 0;
let removeRunInFlight: { runId: string; promise: Promise<RemoveRunOutcome> } | null = null;
type DispatchActionKind = 'retry' | 'stop';
interface InFlightDispatchAction {
  kind: DispatchActionKind;
  promise: Promise<void>;
}
const dispatchActionsInFlight = new Map<string, InFlightDispatchAction>();

function readInitialRunId(): string {
  try {
    return new URLSearchParams(window.location.search).get('run') || '';
  } catch {
    return '';
  }
}

function writeRunId(runId: string): void {
  try {
    const url = new URL(window.location.href);
    if (runId) url.searchParams.set('run', runId);
    else url.searchParams.delete('run');
    window.history.replaceState(null, '', url.toString());
  } catch {
    // URL updates are best effort (e.g. jsdom tests).
  }
}

const CURRENT_BRIDGE_RUN_KEY = 'agent-office.current-bridge-run';

function readStoredCurrentRunId(): string {
  try {
    return (window.localStorage.getItem(CURRENT_BRIDGE_RUN_KEY) || '').trim();
  } catch {
    return '';
  }
}

function writeStoredCurrentRunId(runId: string): void {
  try {
    if (runId) window.localStorage.setItem(CURRENT_BRIDGE_RUN_KEY, runId);
    else window.localStorage.removeItem(CURRENT_BRIDGE_RUN_KEY);
  } catch {
    // Browser storage may be unavailable (private mode / jsdom tests).
  }
}

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const value = err as { status?: unknown; code?: unknown; message?: unknown };
  if (Number(value.status) === 404) return true;
  const code = String(value.code || '')
    .trim()
    .toLowerCase();
  if (code === 'not_found') return true;
  return /^not_found\s*\(404\)/.test(String(value.message || '').trim());
}

function responseText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function assertDispatchStopped(response: Record<string, unknown>): void {
  const dispatch = asRecord(response.dispatch);
  const proof = asRecord(response.stopProof);
  const status = responseText(dispatch?.status);
  const responseError = responseText(response.error);
  const responseCode = responseText(response.code);
  if (
    !responseError &&
    !responseCode &&
    proof?.confirmed === true &&
    status.toLowerCase() === 'stopped'
  ) {
    return;
  }

  if (!responseError && !responseCode && proof?.confirmed === true) {
    const reason = responseText(proof.reason);
    if (status && status.toLowerCase() !== 'stopped') {
      throw new Error(
        reason
          ? `停止未确认：Worker 状态为 ${status}（${reason}）`
          : `停止未确认：Worker 状态为 ${status}`
      );
    }
    throw new Error('停止未确认：服务端未提供已确认的停止证明');
  }

  const code = responseCode || responseText(proof?.code) || responseText(proof?.reason);
  const detail =
    responseError ||
    responseText(proof?.detail) ||
    responseText(proof?.message) ||
    responseText(proof?.error);
  let message = '';
  if (code && detail && detail !== code) {
    message = `停止未确认（${code}）：${detail}`;
  } else if (code) {
    message = `停止未确认（${code}）`;
  } else if (detail) {
    message = `停止未确认：${detail}`;
  } else if (status && status.toLowerCase() !== 'stopped') {
    message = `停止未确认：Worker 状态为 ${status}`;
  } else {
    message = '停止未确认：服务端未提供已确认的停止证明';
  }
  throw new Error(message);
}

function runDispatchAction(
  dispatchId: string,
  kind: DispatchActionKind,
  execute: () => Promise<void>
): Promise<void> {
  const id = dispatchId.trim();
  if (!id) return Promise.reject(new Error('缺少 Worker 标识'));
  const existing = dispatchActionsInFlight.get(id);
  if (existing) {
    if (existing.kind === kind) return existing.promise;
    return Promise.reject(new Error('该 Worker 正在执行其他操作，请稍候'));
  }

  const entry: InFlightDispatchAction = { kind, promise: Promise.resolve() };
  dispatchActionsInFlight.set(id, entry);
  const promise = execute().finally(() => {
    if (dispatchActionsInFlight.get(id) === entry) {
      dispatchActionsInFlight.delete(id);
    }
  });
  entry.promise = promise;
  return promise;
}

function buildCreateRunPayload(input: CreateRunInput): CreateRunPayload {
  const workerCmd = input.workerCmd || input.agentCmd || '';
  const payload: CreateRunPayload = {
    objective: input.objective,
    workspaceId: input.workspaceId,
    mode: 'coordinator',
    coordinatorCmd: input.coordinatorCmd || '',
    coordinatorAgent: input.coordinatorAgent || '',
    workerCmd,
    agentCmd: input.agentCmd || workerCmd,
    agentName: input.agentName || 'worker',
    concurrency: input.concurrency ?? 2,
    permissionMode: input.permissionMode ?? 'auto-edits',
    testCommand: input.testCommand || '',
    allowedPaths: input.allowedPaths || []
  };
  const optional: Array<[keyof CreateRunInput, string]> = [
    ['coordinatorProviderId', 'coordinatorProviderId'],
    ['coordinatorModel', 'coordinatorModel'],
    ['coordinatorEffort', 'coordinatorEffort'],
    ['providerId', 'providerId'],
    ['model', 'model'],
    ['effort', 'effort'],
    ['hostId', 'hostId'],
    ['environment', 'environment'],
    ['transport', 'transport'],
    ['mainSessionId', 'mainSessionId']
  ];
  for (const [inputKey, outputKey] of optional) {
    const value = input[inputKey];
    if (typeof value === 'string' && value.trim()) payload[outputKey] = value.trim();
  }
  return payload;
}

function normalizeMessagePriority(value: unknown): MessagePriority {
  const normalized = String(value || '')
    .trim()
    .toLowerCase() as MessagePriority;
  return MESSAGE_PRIORITIES.has(normalized) ? normalized : 'normal';
}

function normalizeUnreadCount(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return Math.floor(numeric);
}

function runAdvertisesUnread(run: RunSummary | null | undefined): boolean {
  return Boolean(run && Object.prototype.hasOwnProperty.call(run, 'unreadCount'));
}

function hasUnreadCapability(state: WorkspaceState, runId: string): boolean {
  const transcriptRun = state.transcript?.run?.id === runId ? state.transcript.run : null;
  if (runAdvertisesUnread(transcriptRun)) return true;
  return runAdvertisesUnread(state.runs.find((row) => row.id === runId));
}

function applyRunGoal(
  state: WorkspaceState,
  runId: string,
  goal: RunGoal | null
): Pick<WorkspaceState, 'runs' | 'transcript'> {
  return {
    runs: state.runs.map((row) => (row.id === runId ? { ...row, goal } : row)),
    transcript:
      state.transcript?.run?.id === runId
        ? { ...state.transcript, run: { ...state.transcript.run, goal } }
        : state.transcript
  };
}

export function buildSendPayload(input: ComposerSendInput): SendMessagePayload {
  const route = typeof input.route === 'string' ? input.route.trim() : '';
  const explicitRequestId =
    typeof input.requestId === 'string' ? input.requestId.trim().slice(0, 160) : '';
  const requestId = explicitRequestId || createRequestId('web');
  if (route) {
    const payload: SendMessagePayload = {
      text: input.text,
      route,
      mode: input.mode || 'immediate',
      priority: normalizeMessagePriority(input.priority),
      requestId
    };
    appendOptionalMessageFields(payload, input);
    return payload;
  }

  const target = (input.target || 'coordinator').trim() || 'coordinator';
  const payload: SendMessagePayload = {
    text: input.text,
    target,
    mode: input.mode || 'immediate',
    priority: normalizeMessagePriority(input.priority),
    requestId
  };
  if (target !== 'coordinator') payload.dispatchId = target;
  appendOptionalMessageFields(payload, input);
  return payload;
}

function appendOptionalMessageFields(payload: SendMessagePayload, input: ComposerSendInput): void {
  const threadId = typeof input.threadId === 'string' ? input.threadId.trim() : '';
  const parentMessageId =
    typeof input.parentMessageId === 'string' ? input.parentMessageId.trim() : '';
  if (threadId) payload.threadId = threadId;
  if (parentMessageId) payload.parentMessageId = parentMessageId;
  if (input.providerId) payload.providerId = input.providerId;
  if (input.model) payload.model = input.model;
  if (input.effort) payload.effort = input.effort;
}

type DeliveryCategory = 'delivered' | 'queued' | 'submitted' | 'failed' | 'cancelled';

const DELIVERY_CATEGORY_LABELS: Record<DeliveryCategory, string> = {
  delivered: '已投递',
  queued: '排队',
  submitted: '已提交',
  failed: '失败',
  cancelled: '已取消'
};

const DELIVERY_CATEGORY_ORDER: DeliveryCategory[] = [
  'delivered',
  'queued',
  'submitted',
  'failed',
  'cancelled'
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value);
    }
  }
  return '';
}

function readDeliveryRows(data: Record<string, unknown>): Record<string, unknown>[] {
  if (!Array.isArray(data.deliveries)) return [];
  const rows: Record<string, unknown>[] = [];
  for (const entry of data.deliveries) {
    const row = asRecord(entry);
    if (row) rows.push(row);
  }
  return rows;
}

function readRouteSelector(data: Record<string, unknown>, requestRoute = ''): string {
  const rawRoute = data.route;
  if (typeof rawRoute === 'string' && rawRoute.trim()) return rawRoute.trim();
  const route = asRecord(rawRoute);
  if (route) {
    const selector = firstText(route.selector, data.routeSelector);
    if (selector) return selector;
    const kind = firstText(route.kind).toLowerCase();
    const value = firstText(route.value);
    if (kind === 'all' || kind === '@all') return '@all';
    if (kind === 'idle' || kind === '@idle') return '@idle';
    if ((kind === 'agent' || kind === '@agent') && value) return `@agent:${value}`;
    if ((kind === 'worktree' || kind === '@worktree') && value) {
      return `@worktree:${value}`;
    }
  }
  return requestRoute.trim();
}

function deliveryCategory(row: Record<string, unknown>): DeliveryCategory {
  const message = asRecord(row.message);
  const status = firstText(row.status, message?.status).toLowerCase();
  const action = firstText(row.action, message?.deliveryAction).toLowerCase();
  const httpStatus = Number(row.httpStatus);

  if (status === 'cancelled') return 'cancelled';
  if (
    row.ok === false ||
    status === 'failed' ||
    status === 'rejected' ||
    (Number.isFinite(httpStatus) && httpStatus >= 400)
  ) {
    return 'failed';
  }
  if (
    status === 'delivered' ||
    action === 'delivered' ||
    action === 'followup' ||
    action === 'steered' ||
    action === 'interrupted'
  ) {
    return 'delivered';
  }
  if (
    status === 'queued' ||
    status === 'delivering' ||
    status === 'pending' ||
    action === 'queued' ||
    row.deferred === true ||
    message?.deferred === true
  ) {
    return 'queued';
  }
  return 'submitted';
}

function routedDeliveryNotice(data: Record<string, unknown>, requestRoute = ''): string {
  const rows = readDeliveryRows(data);
  if (!rows.length) return '';

  if (rows.length === 1) {
    const row = rows[0];
    const category = deliveryCategory(row);
    const action = firstText(row.action).toLowerCase();
    if (category === 'delivered') {
      if (action === 'steered' || action === 'interrupted') return '已投递并打断/重派';
      const message = asRecord(row.message);
      return message?.keepOpen ? '已投递 · keep-open 续作已启动' : '已投递';
    }
    if (category === 'queued') return '已加入队列';
    if (category === 'cancelled') return '投递已取消';
    if (category === 'failed') return '投递失败';
    return '已提交';
  }

  const counts: Record<DeliveryCategory, number> = {
    delivered: 0,
    queued: 0,
    submitted: 0,
    failed: 0,
    cancelled: 0
  };
  for (const row of rows) counts[deliveryCategory(row)] += 1;

  const selector = readRouteSelector(data, requestRoute);
  const parts = DELIVERY_CATEGORY_ORDER.filter((category) => counts[category] > 0).map(
    (category) => `${counts[category]} ${DELIVERY_CATEGORY_LABELS[category]}`
  );
  if (!selector) {
    return `已路由到 ${rows.length} 个目标：${parts.join('，')}`;
  }
  const routeLabel = excerpt(selector, 80);
  const heading =
    selector === '@all' || selector === '@idle' ? `已群发 ${routeLabel}` : `已路由 ${routeLabel}`;
  return `${heading}：${rows.length} 个目标（${parts.join('，')}）`;
}

function formatDeliveryFailure(row: Record<string, unknown>, fallbackCode: string): string {
  const message = asRecord(row.message);
  const target =
    excerpt(
      firstText(
        message?.targetLabel,
        row.targetLabel,
        row.target,
        row.dispatchId,
        message?.target,
        row.messageId
      ) || '未知目标',
      48
    ) || '未知目标';
  const status = firstText(row.status, message?.status).toLowerCase();
  const reason =
    excerpt(
      firstText(row.error, message?.error, message?.deliveryError) ||
        (status === 'cancelled' ? '目标已取消' : '投递失败'),
      160
    ) || '投递失败';
  const code = excerpt(firstText(row.code, fallbackCode), 60);
  return `${target}：${reason}${code ? `（${code}）` : ''}`;
}

function deliveryFailureSummary(
  data: Record<string, unknown>,
  requestRoute = '',
  fallbackCode = ''
): string {
  const rows = readDeliveryRows(data);
  if (!rows.length) return '';
  const issues = rows.filter((row) => {
    const category = deliveryCategory(row);
    return category === 'failed' || category === 'cancelled';
  });
  if (!issues.length) return '';

  const selector = readRouteSelector(data, requestRoute);
  const routeLabel = selector ? `路由 ${excerpt(selector, 80)}` : '群发';
  const onlyFailed = issues.every((row) => deliveryCategory(row) === 'failed');
  const issueLabel = onlyFailed ? '失败' : '未成功';
  const code = firstText(data.code, fallbackCode);
  const prefix =
    issues.length === rows.length
      ? `${routeLabel} 投递${issueLabel}：${rows.length} 个目标全部${issueLabel}`
      : `${routeLabel} 部分失败：${rows.length} 个目标中 ${
          rows.length - issues.length
        } 个成功、${issues.length} 个${issueLabel}`;
  const details = issues
    .slice(0, 3)
    .map((row) => formatDeliveryFailure(row, code))
    .join('；');
  const remainder = issues.length > 3 ? `；另有 ${issues.length - 3} 个目标${issueLabel}` : '';
  return `${prefix}；${details}${remainder}`;
}

function deliveryErrorSummary(err: unknown, requestRoute = ''): string {
  const error = asRecord(err);
  if (!error) return '';
  const payload = asRecord(error.payload);
  if (!payload) return '';
  return deliveryFailureSummary(payload, requestRoute, firstText(payload.code, error.code));
}

function sendNotice(data: Record<string, unknown>, requestRoute = ''): string {
  const deliveryNotice = routedDeliveryNotice(data, requestRoute);
  if (deliveryNotice) return deliveryNotice;

  const action = String(data.action || '');
  const status = String(data.status || '');
  const message = (data.queueMessage || data.message || {}) as Record<string, unknown>;
  if (action === 'queued' || status === 'queued' || status === 'delivering') {
    return '已加入队列';
  }
  if (action === 'steered' || action === 'interrupted') return '已投递并打断/重派';
  if (action === 'followup' || status === 'delivered') {
    return message.keepOpen ? '已投递 · keep-open 续作已启动' : '已投递';
  }
  return '已提交';
}

export const useWorkspaceStore = create<WorkspaceState>()((set, get) => ({
  runs: [],
  selectedRunId: readInitialRunId(),
  transcript: null,
  workspaces: [],
  agents: [],
  providers: [],
  hosts: [],
  loadingRuns: false,
  loadingTranscript: false,
  metaLoaded: false,
  error: '',
  sending: false,
  composerError: '',
  composerNotice: '',
  creating: false,
  createError: '',
  unreadCount: 0,
  currentBridgeRunId: readStoredCurrentRunId(),
  switchingPause: false,
  pausingRunId: '',
  removingRunId: '',
  acceptingTaskId: '',
  acceptTaskError: '',
  acceptTaskResults: {},
  lastAcceptTaskId: '',
  feedbackItems: [],
  lastUpdatedAt: 0,

  init: async () => {
    unreadRequestSeq += 1;
    set({ unreadCount: 0 });
    await get().refreshRuns();
    let state = get();
    if (
      state.currentBridgeRunId &&
      !state.runs.some((row) => row.id === state.currentBridgeRunId)
    ) {
      writeStoredCurrentRunId('');
      set({ currentBridgeRunId: '' });
      state = get();
    }
    if (state.selectedRunId && !state.runs.some((row) => row.id === state.selectedRunId)) {
      // The ?run= URL can point at a run that was removed/archived; fall back to
      // the first active run instead of polling a dead run forever.
      unreadRequestSeq += 1;
      const fallback = state.runs[0]?.id || '';
      writeRunId(fallback);
      set({
        selectedRunId: fallback,
        transcript: null,
        unreadCount: 0,
        error: ''
      });
      state = get();
    }
    if (!state.selectedRunId && state.runs.length) {
      unreadRequestSeq += 1;
      set({ selectedRunId: state.runs[0].id, unreadCount: 0 });
      writeRunId(state.runs[0].id);
      state = get();
    }
    const runId = state.selectedRunId;
    let startedUnread = false;
    if (runId && hasUnreadCapability(state, runId)) {
      startedUnread = true;
      void get().refreshUnread();
    }
    // Metadata probes (local agent detection etc.) can be slow; start them in
    // parallel instead of keeping "正在读取会话…" on screen until they finish.
    const metaPending = !state.metaLoaded
      ? Promise.allSettled([
          api.listWorkspaces(),
          api.listLocalAgents(),
          api.listProviders(),
          typeof api.getHosts === 'function'
            ? api.getHosts()
            : Promise.resolve({ hosts: [] as RemoteHost[] })
        ])
      : null;
    if (runId) await get().refreshTranscript(true);
    if (metaPending) {
      const [workspaces, agents, providers, hosts] = await metaPending;
      set({
        workspaces: workspaces.status === 'fulfilled' ? workspaces.value.workspaces || [] : [],
        agents: agents.status === 'fulfilled' ? agents.value.agents || [] : [],
        providers: providers.status === 'fulfilled' ? providers.value.providers || [] : [],
        hosts: hosts.status === 'fulfilled' ? hosts.value.hosts || [] : [],
        metaLoaded: true
      });
    }
    if (runId && !startedUnread && hasUnreadCapability(get(), runId)) {
      // Older/mock bridges omit unreadCount from run summaries and may not expose /mailbox.
      void get().refreshUnread();
    }
  },

  refreshRuns: async (silent = false) => {
    if (get().loadingRuns) return;
    const seq = ++runsRequestSeq;
    const visible = !silent;
    if (visible) {
      runsVisibleLoadingSeq = seq;
      set({ loadingRuns: true });
    }
    try {
      const data = await api.listRuns();
      if (seq !== runsRequestSeq) return;
      const runs = data.runs || [];
      set({ runs, lastUpdatedAt: Date.now() });
      const state = get();
      if (state.currentBridgeRunId && !runs.some((row) => row.id === state.currentBridgeRunId)) {
        writeStoredCurrentRunId('');
        set({ currentBridgeRunId: '' });
      }
      if (state.selectedRunId && !runs.some((row) => row.id === state.selectedRunId)) {
        // Selected run disappeared (removed/archived elsewhere): select the next active run.
        unreadRequestSeq += 1;
        transcriptRequestSeq += 1;
        const fallback = runs[0]?.id || '';
        writeRunId(fallback);
        set({
          selectedRunId: fallback,
          transcript: null,
          loadingTranscript: false,
          unreadCount: 0,
          error: ''
        });
        if (fallback) void get().refreshTranscript(true);
      }
    } catch (err) {
      if (seq === runsRequestSeq && !get().runs.length) set({ error: errorMessage(err) });
    } finally {
      if (visible && runsVisibleLoadingSeq === seq) {
        runsVisibleLoadingSeq = 0;
        set({ loadingRuns: false });
      }
    }
  },

  refreshHosts: async () => {
    if (typeof api.getHosts !== 'function') return;
    try {
      const data = await api.getHosts();
      set({ hosts: data.hosts || [] });
    } catch {
      // Host availability is optional metadata; keep the last known list.
    }
  },

  refreshTranscript: async (force = false, silent = false) => {
    const runId = get().selectedRunId;
    if (!runId) return;
    if (!force && get().loadingTranscript) return;
    const visible = !silent;
    const seq = ++transcriptRequestSeq;
    if (visible) {
      transcriptVisibleLoadingSeq = seq;
      set({ loadingTranscript: true });
      if (force && !get().transcript) set({ error: '' });
    }
    try {
      const data = await api.getTranscript(runId);
      if (seq !== transcriptRequestSeq || get().selectedRunId !== runId) return;
      set({ transcript: data, error: '', lastUpdatedAt: Date.now() });
    } catch (err) {
      if (seq !== transcriptRequestSeq || get().selectedRunId !== runId) return;
      if (isNotFoundError(err)) {
        // The selected run vanished behind our back; refresh the list so the
        // store can fall back to another active run.
        set({ transcript: null, error: '' });
        void get().refreshRuns(true);
        return;
      }
      set({ error: errorMessage(err) });
    } finally {
      if (visible && transcriptVisibleLoadingSeq === seq) {
        transcriptVisibleLoadingSeq = 0;
        set({ loadingTranscript: false });
      }
    }
  },

  refreshUnread: async () => {
    const runId = get().selectedRunId;
    if (!runId) {
      if (get().unreadCount !== 0) set({ unreadCount: 0 });
      return;
    }
    const seq = ++unreadRequestSeq;
    try {
      const data = await api.getMailbox(runId);
      if (seq !== unreadRequestSeq || get().selectedRunId !== runId) return;
      set({ unreadCount: normalizeUnreadCount(data?.unreadCount) });
    } catch {
      // Unread badges are best effort and must not replace the workspace error state.
    }
  },

  refreshAll: async (options = {}) => {
    const silent = Boolean(options.silent);
    const state = get();
    const tasks: Array<Promise<void>> = [
      state.refreshRuns(silent),
      state.refreshTranscript(false, silent)
    ];
    if (state.selectedRunId && hasUnreadCapability(state, state.selectedRunId)) {
      tasks.push(state.refreshUnread());
    }
    await Promise.all(tasks);
  },

  selectRun: async (runId: string, alreadyBound = false) => {
    if (!runId || runId === get().selectedRunId) return;
    runSelectionSeq += 1;
    if (!alreadyBound) {
      try {
        await api.useRun(runId);
      } catch (err) {
        set({ error: `切换运行失败：${errorMessage(err)}` });
        return;
      }
    }
    unreadRequestSeq += 1;
    writeRunId(runId);
    writeStoredCurrentRunId(runId);
    set({
      selectedRunId: runId,
      transcript: null,
      error: '',
      unreadCount: 0,
      currentBridgeRunId: runId
    });
    let startedUnread = false;
    if (hasUnreadCapability(get(), runId)) {
      startedUnread = true;
      void get().refreshUnread();
    }
    await get().refreshTranscript(true);
    if (!startedUnread && hasUnreadCapability(get(), runId)) {
      void get().refreshUnread();
    }
  },

  removeRun: (runId: string) => {
    const targetRunId = runId.trim();
    if (!targetRunId) return Promise.reject(new Error('缺少运行 ID'));
    if (removeRunInFlight) {
      if (removeRunInFlight.runId === targetRunId) return removeRunInFlight.promise;
      return Promise.reject(new Error('正在移除其他运行，请稍候'));
    }

    const selectionAtStart = runSelectionSeq;
    set({ removingRunId: targetRunId });

    const execute = async (): Promise<RemoveRunOutcome> => {
      let alreadyRemoved = false;
      let result: RemoveRunResult | undefined;
      try {
        result = await api.removeRun(targetRunId);
        if (result?.ok === false) throw new Error('服务端未确认移除运行');
      } catch (err) {
        if (!isNotFoundError(err)) throw err;
        alreadyRemoved = true;
      }

      const latest = get();
      const remaining = latest.runs.filter((row) => row.id !== targetRunId);
      const clearBridgeBinding = latest.currentBridgeRunId === targetRunId;
      runsRequestSeq += 1;

      if (latest.selectedRunId !== targetRunId) {
        if (clearBridgeBinding) writeStoredCurrentRunId('');
        set({
          runs: remaining,
          ...(clearBridgeBinding ? { currentBridgeRunId: '' } : {})
        });
        return { alreadyRemoved };
      }

      if (runSelectionSeq !== selectionAtStart) {
        transcriptRequestSeq += 1;
        unreadRequestSeq += 1;
        writeRunId('');
        if (clearBridgeBinding) {
          writeStoredCurrentRunId('');
        }
        set({
          runs: remaining,
          selectedRunId: '',
          transcript: null,
          loadingTranscript: false,
          unreadCount: 0,
          ...(clearBridgeBinding ? { currentBridgeRunId: '' } : {})
        });
        return { alreadyRemoved };
      }

      transcriptRequestSeq += 1;
      unreadRequestSeq += 1;
      writeRunId('');
      if (clearBridgeBinding) {
        writeStoredCurrentRunId('');
      }

      const nextRun = remaining[0];
      if (!nextRun) {
        writeStoredCurrentRunId('');
        set({
          runs: [],
          selectedRunId: '',
          transcript: null,
          loadingTranscript: false,
          unreadCount: 0,
          error: '',
          currentBridgeRunId: ''
        });
        return { alreadyRemoved };
      }

      set({
        runs: remaining,
        selectedRunId: '',
        transcript: null,
        loadingTranscript: false,
        unreadCount: 0,
        error: '',
        ...(clearBridgeBinding ? { currentBridgeRunId: '' } : {})
      });
      await get().selectRun(nextRun.id);
      return { alreadyRemoved };
    };

    const promise = execute().finally(() => {
      if (removeRunInFlight?.runId === targetRunId) removeRunInFlight = null;
      if (get().removingRunId === targetRunId) set({ removingRunId: '' });
    });
    removeRunInFlight = { runId: targetRunId, promise };
    return promise;
  },

  toggleRunPaused: async (runId: string) => {
    if (!runId || get().switchingPause) return;
    const state = get();
    const current =
      (state.transcript?.run?.id === runId ? state.transcript.run : null) ||
      state.runs.find((row) => row.id === runId) ||
      null;
    if (!current) return;
    const shouldResume = isRunSchedulingPaused(current);
    set({ switchingPause: true, pausingRunId: runId, error: '' });
    let succeeded = false;
    try {
      const data = shouldResume ? await api.startRun(runId) : await api.pauseRun(runId);
      const updated = data?.run;
      if (updated?.id) {
        set((latest) => ({
          runs: latest.runs.map((row) => (row.id === updated.id ? { ...row, ...updated } : row)),
          transcript:
            latest.transcript?.run?.id === updated.id
              ? { ...latest.transcript, run: { ...latest.transcript.run, ...updated } }
              : latest.transcript,
          error: ''
        }));
      }
      succeeded = true;
    } catch (err) {
      set({
        error: `${shouldResume ? '继续调度' : '暂停调度'}失败：${errorMessage(err)}`
      });
    } finally {
      set({ switchingPause: false, pausingRunId: '' });
    }
    if (succeeded) {
      void Promise.all([get().refreshTranscript(true), get().refreshRuns()]);
    }
  },

  sendMessage: async (input: ComposerSendInput) => {
    const runId = get().selectedRunId;
    if (!runId) throw new Error('没有选中的运行');
    const text = input.text.trim();
    if (!text) throw new Error('消息不能为空');
    set({ sending: true, composerError: '', composerNotice: '' });
    const payload = buildSendPayload({ ...input, text });
    try {
      const data = await api.sendMessage(runId, payload);
      set({
        composerNotice: sendNotice(data, payload.route),
        composerError: deliveryFailureSummary(data, payload.route)
      });
      void Promise.all([get().refreshTranscript(), get().refreshRuns()]);
    } catch (err) {
      set({ composerError: deliveryErrorSummary(err, payload.route) || errorMessage(err) });
      throw err;
    } finally {
      set({ sending: false });
    }
  },

  resolveGate: async (gateId: string, resolution: string) => {
    await api.resolveGate(gateId, resolution);
    get().pushFeedback({ tone: 'success', title: '已提交处理结果' });
    await get().refreshTranscript();
  },

  retryDispatch: (dispatchId: string) => {
    const id = dispatchId.trim();
    return runDispatchAction(id, 'retry', async () => {
      await api.retryDispatch(id, {});
      await get().refreshTranscript(true, true);
    });
  },

  stopDispatch: (dispatchId: string) => {
    const id = dispatchId.trim();
    return runDispatchAction(id, 'stop', async () => {
      const response = await api.stopDispatch(id);
      assertDispatchStopped(response);
      await get().refreshTranscript(true, true);
    });
  },

  acceptTask: async (taskId: string, dispatchId = '') => {
    if (!taskId || get().acceptingTaskId) {
      throw new Error('任务正在验收中或任务 ID 无效');
    }
    set({ acceptingTaskId: taskId, acceptTaskError: '' });
    try {
      const result = await api.acceptTask(taskId, dispatchId);
      const stored: AcceptTaskResult = {
        ...result,
        taskId: String(result.taskId || taskId),
        dispatchId: String(result.dispatchId || dispatchId || '')
      };
      set((state) => ({
        acceptTaskResults: { ...state.acceptTaskResults, [taskId]: stored },
        lastAcceptTaskId: taskId
      }));
      const title = String(stored.task?.title || '任务');
      if (stored.mergedToBase) {
        const branch = String(stored.baseMerge?.branch || stored.baseMerge?.mergeCommit || '');
        get().pushFeedback({
          tone: 'success',
          title: branch ? `已验收并合入 ${branch}` : '已验收并合入项目',
          detail: title
        });
      } else {
        get().pushFeedback({
          tone: 'warning',
          title: '已验收，但未合入',
          detail: `${title}${stored.baseMerge?.code ? `（${String(stored.baseMerge.code)}）` : ''}`
        });
      }
      await Promise.all([get().refreshTranscript(true, true), get().refreshRuns()]);
      return stored;
    } catch (err) {
      const message = errorMessage(err);
      set({ acceptTaskError: message });
      get().pushFeedback({ tone: 'danger', title: '验收失败', detail: message });
      throw err;
    } finally {
      set({ acceptingTaskId: '' });
    }
  },

  clearAcceptFeedback: () => {
    if (!get().acceptingTaskId) {
      set({ acceptTaskError: '', lastAcceptTaskId: '' });
    }
  },

  pushFeedback: (item) => {
    const id = String(item.id || `feedback-${Date.now()}-${++feedbackSeq}`);
    const entry: FeedbackItem = {
      id,
      tone: item.tone,
      title: String(item.title || '').trim() || '提示',
      detail: String(item.detail || '').trim() || undefined
    };
    set((state) => ({
      feedbackItems: [...state.feedbackItems.filter((row) => row.id !== id), entry].slice(-4)
    }));
    return id;
  },

  dismissFeedback: (id) => {
    set((state) => ({
      feedbackItems: state.feedbackItems.filter((row) => row.id !== id)
    }));
  },

  createRun: async (input: CreateRunInput) => {
    if (!input.objective.trim()) throw new Error('请填写目标');
    if (!input.workspaceId) throw new Error('请选择项目工作区');
    set({ creating: true, createError: '' });
    try {
      const data = await api.createRun(buildCreateRunPayload(input));
      const run = data.run;
      let bound = false;
      try {
        await api.useRun(run.id);
        bound = true;
      } catch {
        bound = false;
      }
      unreadRequestSeq += 1;
      writeStoredCurrentRunId(bound ? run.id : '');
      set((state) => ({
        runs: [run, ...state.runs.filter((row) => row.id !== run.id)],
        selectedRunId: run.id,
        transcript: null,
        error: '',
        unreadCount: 0,
        currentBridgeRunId: bound ? run.id : ''
      }));
      writeRunId(run.id);
      let startedUnread = false;
      if (hasUnreadCapability(get(), run.id)) {
        startedUnread = true;
        void get().refreshUnread();
      }
      await Promise.all([get().refreshRuns(), get().refreshTranscript(true)]);
      if (!startedUnread && hasUnreadCapability(get(), run.id)) {
        void get().refreshUnread();
      }
      get().pushFeedback({
        tone: 'success',
        title: '已创建运行',
        detail: excerpt(String(run.objective || input.objective || ''), 80)
      });
      return run;
    } catch (err) {
      set({ createError: errorMessage(err) });
      throw err;
    } finally {
      set({ creating: false });
    }
  },

  setRunGoal: async (runId: string, body: SetRunGoalPayload) => {
    const data = await api.setRunGoal(runId, body);
    const goal = data.goal;
    if (!goal) throw new Error('服务端未返回目标');
    set((state) => applyRunGoal(state, runId, goal));
    return goal;
  },

  toggleRunGoalPause: async (runId: string, paused?: boolean) => {
    const state = get();
    const current =
      (state.transcript?.run?.id === runId ? state.transcript.run.goal : null) ||
      state.runs.find((row) => row.id === runId)?.goal ||
      null;
    let nextPaused = paused;
    if (typeof nextPaused !== 'boolean') {
      if (!current) throw new Error('尚未设置目标');
      if (current.status !== 'active' && current.status !== 'paused') {
        throw new Error('目标已进入终态，无法暂停或继续');
      }
      nextPaused = current.status === 'active';
    }
    const data = await api.pauseRunGoal(runId, nextPaused);
    if (!data.goal) throw new Error('服务端未返回目标');
    set((latest) => applyRunGoal(latest, runId, data.goal));
    return data.goal;
  },

  clearRunGoal: async (runId: string) => {
    const data = await api.clearRunGoal(runId);
    set((state) => applyRunGoal(state, runId, data.goal));
    return data.goal;
  },

  createRunCheckpoint: async (runId: string, label?: string) => {
    const normalized = typeof label === 'string' ? label.trim() : '';
    const data = normalized
      ? await api.createCheckpoint(runId, normalized)
      : await api.createCheckpoint(runId);
    return data.checkpoint;
  },

  restoreRunCheckpoint: async (runId: string, checkpointId: string) => {
    const data = await api.restoreCheckpoint(runId, checkpointId);
    void get().refreshTranscript(true, true);
    return data;
  },

  deleteRunCheckpoint: async (runId: string, checkpointId: string) => {
    return api.deleteCheckpoint(runId, checkpointId);
  },

  clearCreateError: () => set({ createError: '' })
}));

export function selectedRunSummary(state: WorkspaceState): RunSummary | null {
  if (state.transcript?.run) return state.transcript.run;
  return state.runs.find((row) => row.id === state.selectedRunId) || null;
}

export function runStatusText(run: RunSummary | null): string {
  if (!run) return '无运行';
  return statusLabel(run.status);
}
