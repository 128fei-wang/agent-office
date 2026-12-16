import { create } from 'zustand';
import { api, type CreateRunPayload, type SendMessagePayload } from '../api/client';
import type { AgentOption, ProviderInfo, RunSummary, Transcript, Workspace } from '../api/types';
import type { ComposerSendInput, CreateRunInput } from '../components/contracts';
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
  lastUpdatedAt: number;
  init: () => Promise<void>;
  refreshRuns: () => Promise<void>;
  refreshTranscript: (force?: boolean) => Promise<void>;
  refreshAll: () => Promise<void>;
  selectRun: (runId: string) => Promise<void>;
  sendMessage: (input: ComposerSendInput) => Promise<void>;
  resolveGate: (gateId: string, resolution: string) => Promise<void>;
  createRun: (input: CreateRunInput) => Promise<RunSummary>;
  clearCreateError: () => void;
}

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

function buildSendPayload(input: ComposerSendInput): SendMessagePayload {
  const target = (input.target || 'coordinator').trim() || 'coordinator';
  const payload: SendMessagePayload = {
    text: input.text,
    target,
    mode: input.mode || 'immediate',
    requestId: createRequestId('web')
  };
  if (target !== 'coordinator') payload.dispatchId = target;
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
  lastUpdatedAt: 0,

  init: async () => {
    await get().refreshRuns();
    const state = get();
    if (!state.selectedRunId && state.runs.length) {
      set({ selectedRunId: state.runs[0].id });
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
    if (get().selectedRunId) await get().refreshTranscript(true);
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

  refreshAll: async () => {
    await Promise.all([get().refreshRuns(), get().refreshTranscript()]);
  },

  selectRun: async (runId: string) => {
    if (!runId || runId === get().selectedRunId) return;
    if (get().loadingTranscript) return;
    try {
      await api.useRun(runId);
    } catch (err) {
      set({ error: `切换运行失败：${errorMessage(err)}` });
      return;
    }
    writeRunId(runId);
    set({ selectedRunId: runId, transcript: null, error: '' });
    await get().refreshTranscript(true);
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
      await api.useRun(run.id).catch(() => undefined);
      set((state) => ({
        runs: [run, ...state.runs.filter((row) => row.id !== run.id)],
        selectedRunId: run.id,
        transcript: null,
        error: ''
      }));
      writeRunId(run.id);
      await Promise.all([get().refreshRuns(), get().refreshTranscript(true)]);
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
