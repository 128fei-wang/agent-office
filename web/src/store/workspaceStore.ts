import { create } from 'zustand';
import { api, type CreateRunPayload, type SendMessagePayload } from '../api/client';
import type {
  AgentOption,
  MessagePriority,
  ProviderInfo,
  RunSummary,
  Transcript,
  Workspace
} from '../api/types';
import type { ComposerSendInput, CreateRunInput } from '../components/contracts';
import { isRunSchedulingPaused } from '../components/shell/statusMeta';
import { createRequestId, errorMessage, statusLabel } from '../utils/format';

export interface WorkspaceState {
  runs: RunSummary[];
  selectedRunId: string;
  transcript: Transcript | null;
  workspaces: Workspace[];
  agents: AgentOption[];
  providers: ProviderInfo[];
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
  lastUpdatedAt: number;
  init: () => Promise<void>;
  refreshRuns: () => Promise<void>;
  refreshTranscript: (force?: boolean) => Promise<void>;
  refreshUnread: () => Promise<void>;
  refreshAll: () => Promise<void>;
  selectRun: (runId: string, alreadyBound?: boolean) => Promise<void>;
  toggleRunPaused: (runId: string) => Promise<void>;
  sendMessage: (input: ComposerSendInput) => Promise<void>;
  resolveGate: (gateId: string, resolution: string) => Promise<void>;
  createRun: (input: CreateRunInput) => Promise<RunSummary>;
  clearCreateError: () => void;
}

const MESSAGE_PRIORITIES = new Set<MessagePriority>(['low', 'normal', 'high', 'urgent']);
let unreadRequestSeq = 0;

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
    ['effort', 'effort']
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

export function buildSendPayload(input: ComposerSendInput): SendMessagePayload {
  const target = (input.target || 'coordinator').trim() || 'coordinator';
  const payload: SendMessagePayload = {
    text: input.text,
    target,
    mode: input.mode || 'immediate',
    priority: normalizeMessagePriority(input.priority),
    requestId: createRequestId('web')
  };
  if (target !== 'coordinator') payload.dispatchId = target;
  const threadId = typeof input.threadId === 'string' ? input.threadId.trim() : '';
  const parentMessageId =
    typeof input.parentMessageId === 'string' ? input.parentMessageId.trim() : '';
  if (threadId) payload.threadId = threadId;
  if (parentMessageId) payload.parentMessageId = parentMessageId;
  if (input.providerId) payload.providerId = input.providerId;
  if (input.model) payload.model = input.model;
  if (input.effort) payload.effort = input.effort;
  return payload;
}

function sendNotice(data: Record<string, unknown>): string {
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
  lastUpdatedAt: 0,

  init: async () => {
    unreadRequestSeq += 1;
    set({ unreadCount: 0 });
    await get().refreshRuns();
    const state = get();
    if (state.currentBridgeRunId && state.runs.length) {
      const stillExists = state.runs.some((row) => row.id === state.currentBridgeRunId);
      if (!stillExists) {
        writeStoredCurrentRunId('');
        set({ currentBridgeRunId: '' });
      }
    }
    if (!state.selectedRunId && state.runs.length) {
      unreadRequestSeq += 1;
      set({ selectedRunId: state.runs[0].id, unreadCount: 0 });
      writeRunId(state.runs[0].id);
    }
    if (!state.metaLoaded) {
      const [workspaces, agents, providers] = await Promise.allSettled([
        api.listWorkspaces(),
        api.listLocalAgents(),
        api.listProviders()
      ]);
      set({
        workspaces: workspaces.status === 'fulfilled' ? workspaces.value.workspaces || [] : [],
        agents: agents.status === 'fulfilled' ? agents.value.agents || [] : [],
        providers: providers.status === 'fulfilled' ? providers.value.providers || [] : [],
        metaLoaded: true
      });
    }
    if (get().selectedRunId) {
      const runId = get().selectedRunId;
      let startedUnread = false;
      if (hasUnreadCapability(get(), runId)) {
        startedUnread = true;
        void get().refreshUnread();
      }
      await get().refreshTranscript(true);
      if (!startedUnread && hasUnreadCapability(get(), runId)) {
        // Older/mock bridges omit unreadCount from run summaries and may not expose /mailbox.
        void get().refreshUnread();
      }
    }
  },

  refreshRuns: async () => {
    if (get().loadingRuns) return;
    set({ loadingRuns: true });
    try {
      const data = await api.listRuns();
      set({ runs: data.runs || [], lastUpdatedAt: Date.now() });
    } catch (err) {
      if (!get().runs.length) set({ error: errorMessage(err) });
    } finally {
      set({ loadingRuns: false });
    }
  },

  refreshTranscript: async (force = false) => {
    const runId = get().selectedRunId;
    if (!runId || get().loadingTranscript) return;
    set({ loadingTranscript: true });
    if (force && !get().transcript) set({ error: '' });
    try {
      const data = await api.getTranscript(runId);
      if (get().selectedRunId !== runId) return;
      set({ transcript: data, error: '', lastUpdatedAt: Date.now() });
    } catch (err) {
      if (get().selectedRunId !== runId) return;
      set({ error: errorMessage(err) });
    } finally {
      set({ loadingTranscript: false });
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

  refreshAll: async () => {
    const state = get();
    const tasks: Array<Promise<void>> = [state.refreshRuns(), state.refreshTranscript()];
    if (state.selectedRunId && hasUnreadCapability(state, state.selectedRunId)) {
      tasks.push(state.refreshUnread());
    }
    await Promise.all(tasks);
  },

  selectRun: async (runId: string, alreadyBound = false) => {
    if (!runId || runId === get().selectedRunId) return;
    if (get().loadingTranscript) return;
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
    try {
      const data = await api.sendMessage(runId, buildSendPayload({ ...input, text }));
      set({ composerNotice: sendNotice(data) });
      await Promise.all([get().refreshTranscript(), get().refreshRuns()]);
    } catch (err) {
      set({ composerError: errorMessage(err) });
      throw err;
    } finally {
      set({ sending: false });
    }
  },

  resolveGate: async (gateId: string, resolution: string) => {
    await api.resolveGate(gateId, resolution);
    await get().refreshTranscript();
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
      return run;
    } catch (err) {
      set({ createError: errorMessage(err) });
      throw err;
    } finally {
      set({ creating: false });
    }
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
