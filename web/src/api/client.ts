import type {
  AcceptTaskResult,
  AgentCatalogResponse,
  AgentOption,
  AutomationResponse,
  AutomationRunsResponse,
  AutomationsResponse,
  CheckpointsResponse,
  CommitEntry,
  CommitResult,
  CommitTaskFolderBody,
  CompetitorRadarRefreshResponse,
  CompetitorRadarReportResponse,
  CompetitorRadarResponse,
  CreateWorkflowBody,
  CreateMultiRepoPrRollupBody,
  CreateMultiRepoPrRollupResult,
  CreateAutomationBody,
  CreateMcpServerBody,
  CreateGitHubIssueRunBody,
  CreateGitHubIssueRunResponse,
  CreateMultiRepoProjectBody,
  CreateMultiRepoTaskFolderBody,
  CreatePrWatchBody,
  CreateCheckpointResponse,
  CreateTaskFolderResult,
  DeleteAutomationResponse,
  DeleteWorkflowResponse,
  DeleteMultiRepoProjectResponse,
  ExtensionCatalogResponse,
  DeleteCheckpointResponse,
  DiffResponse,
  FilePreview,
  FileTree,
  Gate,
  GitHubIssueLinksResponse,
  GitHubIssueResponse,
  GitHubIssuesResponse,
  GoalResponse,
  HistoryResponse,
  MailboxResponse,
  McpServerResponse,
  McpServersResponse,
  MessagePriority,
  SkillInstallResponse,
  ListGitHubIssuesParams,
  LocalPluginInstallResponse,
  LocalPluginResponse,
  LocalPluginsResponse,
  McpHealthResponse,
  McpLogsResponse,
  McpRuntimeListResponse,
  McpRuntimeStatusResponse,
  MultiRepoProjectResponse,
  MultiRepoProjectsResponse,
  MultiRepoPrRollupResponse,
  NeedsYouResponse,
  ProviderInfo,
  PrWatchCheckResult,
  PrWatchCreateResponse,
  PrWatchDeleteResponse,
  PrWatchListResponse,
  PrWatchResponse,
  PrWatchToggleBody,
  ReleaseResult,
  ReleaseTaskFolderBody,
  RemoteDevice,
  RemoteHost,
  RemoveRunResult,
  ResolveWorkflowAskBody,
  ResolveWorkflowAskResponse,
  RestoreCheckpointResponse,
  RetryWorkflowRunBody,
  ReviewComment,
  RunSummary,
  ScanResult,
  SetRunGoalPayload,
  TaskFolderDetail,
  TaskFolderListResponse,
  TerminalListResult,
  TerminalReadResult,
  TerminalResizeResult,
  TerminalStartResult,
  TerminalStopResult,
  TimelineResponse,
  TimelineSessionsResponse,
  Transcript,
  StartWorkflowBody,
  StartWorkflowResponse,
  UpdateWorkflowBody,
  ImportTimelineBody,
  WorkflowAsksResponse,
  WorkflowDefinitionResponse,
  WorkflowDefinitionsResponse,
  WorkflowPrEventBody,
  WorkflowPrEventResponse,
  WorkflowRunResponse,
  WorkflowRunsResponse,
  WorkflowWebhookTokenResponse,
  Workspace,
  AgentEvent,
  AgentPermissionForecastResponse,
  AgentPermissionResponseInput,
  AgentPermissionSettingsBody,
  AgentPermissionSettingsResponse,
  AgentSessionAgentsResponse,
  AgentSessionDiffResponse,
  AgentSessionEventsResponse,
  AgentSessionListResponse,
  AgentSessionResponse,
  AgentSessionWorkResponse,
  AgentSessionWorkersResponse,
  AgentSessionCommandsResponse,
  AgentSessionFileResponse,
  AgentSessionFilesResponse,
  AgentSessionFileWriteResponse,
  AgentSessionWorkerDetailResponse,
  AgentSessionWorkerEventsResponse,
  DispatchAgentSessionWorkerInput,
  DispatchAgentSessionWorkerResponse,
  CreateAgentSessionInput,
  SendAgentSessionMessageInput,
  AgentCheckpointsResponse,
  AgentCommitResponse,
  AgentRollbackResponse,
  ConfigureProviderInput,
  ProviderConfigureResponse,
  ProviderTestResponse,
  PermissionRulesResponse,
  PermissionRuleResponse,
  PermissionAuditResponse,
  AgentSessionContextResponse,
  AgentContextSettings,
  AgentContextSettingsResponse,
  RetentionPolicySettingsResponse,
  RetentionStorageResponse,
  RetentionRunBody,
  RetentionRunResponse,
  RetentionStatusResponse,
  QuickAskAgentSessionRequest,
  QuickAskAgentSessionResponse,
  AgentSessionHandoffResponse,
  WorkbenchRaceRequest,
  WorkbenchRaceResponse,
  WorkbenchWorktreesResponse,
  WorkbenchDeliveryResponse,
  WorktreeCleanupRequest,
  WorktreeCleanupResponse,
  ReviewDeliveryResponse,
  ReworkDeliveryResponse,
  CreateSessionAnnotationInput,
  SessionAnnotationsResponse,
  SessionAnnotationResponse,
  DeleteSessionAnnotationResponse,
  SendSessionAnnotationsResponse,
  ExternalAgentInviteActionResponse,
  ExternalAgentInviteResponse,
  ExternalAgentRemoveResponse,
  ExternalAgentsStatusResponse,
  ExternalTunnelResponse,
  ExternalAgentTaskResponse,
  ExternalAgentTasksResponse,
  DispatchExternalAgentTaskInput,
  BotDeleteResponse,
  BotInput,
  BotMemoryInput,
  BotResponse,
  BotRunsResponse,
  BotsListResponse
} from './types';
import { NETWORK_UNREACHABLE_MESSAGE, isNetworkErrorMessage } from '../utils/format';

const BRIDGE_KEY = 'agent-office.bridge-url';

export function bridgeBase(): string {
  let stored = '';
  try {
    stored = window.localStorage.getItem(BRIDGE_KEY) || '';
  } catch {
    stored = '';
  }
  return (stored || 'http://127.0.0.1:8787').replace(/\/+$/, '');
}

export function sessionHeaders(extra?: HeadersInit): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extra as Record<string, string> | undefined)
  };
  if (typeof window !== 'undefined' && window.AGENT_OFFICE_SESSION) {
    headers['X-Agent-Office-Session'] = window.AGENT_OFFICE_SESSION;
  }
  return headers;
}

export class ApiError extends Error {
  code: string;
  status: number;
  payload: unknown;

  constructor(message: string, status: number, code: string, payload: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  timeoutMs?: number;
  headers?: HeadersInit;
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 15000;
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(bridgeBase() + path, {
      method: options.method || 'GET',
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      headers: sessionHeaders(options.headers),
      cache: 'no-store',
      signal: controller.signal
    });
    let payload: unknown = {};
    try {
      payload = await res.json();
    } catch {
      payload = {};
    }
    if (!res.ok) {
      const data = (payload || {}) as Record<string, unknown>;
      const code = String(data.code || '');
      const message = String(data.error || data.message || `HTTP ${res.status}`);
      throw new ApiError(
        code ? `${code} (${res.status})：${message}` : message,
        res.status,
        code,
        payload
      );
    }
    return payload as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiError('请求超时', 0, 'timeout', {});
    }
    const networkMessage =
      err && typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message || String(err))
        : String(err ?? '');
    if (isNetworkErrorMessage(networkMessage)) {
      throw new ApiError(NETWORK_UNREACHABLE_MESSAGE, 0, 'network_error', {});
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

export interface CreateRunPayload {
  objective: string;
  workspaceId: string;
  [key: string]: unknown;
}

export interface SendMessagePayload {
  text: string;
  target?: string;
  route?: string;
  mode?: string;
  threadId?: string;
  parentMessageId?: string;
  providerId?: string;
  model?: string;
  effort?: string;
  priority?: MessagePriority;
  requestId?: string;
  [key: string]: unknown;
}

export const api = {
  listRuns: () => request<{ runs: RunSummary[] }>('/orchestration/runs'),
  removeRun: (runId: string) =>
    request<RemoveRunResult>(`/orchestration/runs/${encodeURIComponent(runId)}`, {
      method: 'DELETE'
    }),
  getTranscript: (runId: string) =>
    request<Transcript>(`/orchestration/runs/${encodeURIComponent(runId)}/transcript?light=1`),
  getRunSnapshot: (runId: string) =>
    request<Transcript>(`/orchestration/runs/${encodeURIComponent(runId)}?diff=0`),
  createRun: (body: CreateRunPayload) =>
    request<{ run: RunSummary }>('/orchestration/runs', { method: 'POST', body }),
  pauseRun: (runId: string) =>
    request<{ run: RunSummary }>(`/orchestration/runs/${encodeURIComponent(runId)}/pause`, {
      method: 'POST',
      body: {},
      timeoutMs: 12000
    }),
  startRun: (runId: string) =>
    request<{ run: RunSummary }>(`/orchestration/runs/${encodeURIComponent(runId)}/start`, {
      method: 'POST',
      body: {},
      timeoutMs: 12000
    }),
  sendMessage: (runId: string, body: SendMessagePayload) =>
    request<Record<string, unknown>>(`/orchestration/runs/${encodeURIComponent(runId)}/messages`, {
      method: 'POST',
      body: { type: 'user', subject: '用户', ...body },
      timeoutMs: 20000
    }),
  resolveGate: (gateId: string, resolution: string) =>
    request<{ ok?: boolean; gate?: Gate }>(
      `/orchestration/gates/${encodeURIComponent(gateId)}/resolve`,
      {
        method: 'POST',
        body: { resolution }
      }
    ),
  listWorkspaces: () =>
    request<{ workspaces: Workspace[] }>('/code/workspaces', { timeoutMs: 10000 }),
  listLocalAgents: () =>
    request<{ agents: AgentOption[] }>('/system/local-agents', { timeoutMs: 10000 }),
  listProviders: () => request<{ providers: ProviderInfo[] }>('/providers', { timeoutMs: 10000 }),
  listRunFiles: (codeRunId: string, path = '') =>
    request<{ tree: FileTree }>(
      `/code/runs/${encodeURIComponent(codeRunId)}/files?path=${encodeURIComponent(path)}`
    ),
  readRunFile: (codeRunId: string, path: string) =>
    request<{ file: FilePreview }>(
      `/code/runs/${encodeURIComponent(codeRunId)}/file?path=${encodeURIComponent(path)}`
    ),
  writeRunFile: (codeRunId: string, path: string, content: string) =>
    request<{ file: FilePreview }>(
      `/code/runs/${encodeURIComponent(codeRunId)}/file?path=${encodeURIComponent(path)}`,
      {
        method: 'POST',
        body: { content },
        timeoutMs: 20000
      }
    ),
  listRunTerminals: (codeRunId: string) =>
    request<TerminalListResult>(`/code/runs/${encodeURIComponent(codeRunId)}/terminal`, {
      method: 'POST',
      body: { op: 'list' }
    }),
  startRunTerminal: (
    codeRunId: string,
    params: { cols?: number; rows?: number; terminalId?: string } = {}
  ) =>
    request<TerminalStartResult>(`/code/runs/${encodeURIComponent(codeRunId)}/terminal`, {
      method: 'POST',
      body: { op: 'start', ...params }
    }),
  attachRunTerminal: (codeRunId: string, terminalId: string) =>
    request<TerminalStartResult>(`/code/runs/${encodeURIComponent(codeRunId)}/terminal`, {
      method: 'POST',
      body: { op: 'attach', terminalId }
    }),
  readRunTerminal: (
    codeRunId: string,
    params: { cursor?: number; wait?: number; terminalId?: string } = {}
  ) => {
    const query = new URLSearchParams();
    query.set('cursor', String(params.cursor ?? 0));
    query.set('wait', String(params.wait ?? 10));
    if (params.terminalId) query.set('terminalId', params.terminalId);
    const waitSeconds = Math.max(0, Math.min(20, Number(params.wait ?? 10) || 0));
    return request<TerminalReadResult>(
      `/code/runs/${encodeURIComponent(codeRunId)}/terminal?${query.toString()}`,
      { timeoutMs: Math.max(8000, (waitSeconds + 6) * 1000) }
    );
  },
  sendRunTerminalInput: (codeRunId: string, terminalId: string, data: string) =>
    request<{ ok?: boolean }>(`/code/runs/${encodeURIComponent(codeRunId)}/terminal`, {
      method: 'POST',
      body: { op: 'input', terminalId, data }
    }),
  resizeRunTerminal: (codeRunId: string, terminalId: string, cols: number, rows: number) =>
    request<TerminalResizeResult>(`/code/runs/${encodeURIComponent(codeRunId)}/terminal`, {
      method: 'POST',
      body: { op: 'resize', terminalId, cols, rows }
    }),
  stopRunTerminal: (codeRunId: string, terminalId?: string, graceSeconds = 2) =>
    request<TerminalStopResult>(`/code/runs/${encodeURIComponent(codeRunId)}/terminal`, {
      method: 'POST',
      body: { op: 'stop', terminalId: terminalId || '', graceSeconds },
      timeoutMs: 30000
    }),
  getRunDiff: (
    codeRunId: string,
    params: { scope?: string; commit?: string; ignoreWhitespace?: boolean } = {}
  ) => {
    const query = new URLSearchParams();
    if (params.scope) query.set('scope', params.scope);
    if (params.commit) query.set('commit', params.commit);
    if (params.ignoreWhitespace) query.set('ignoreWhitespace', '1');
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<DiffResponse>(`/code/runs/${encodeURIComponent(codeRunId)}/diff${suffix}`);
  },
  listRunCommits: (codeRunId: string) =>
    request<{ commits: CommitEntry[] }>(`/code/runs/${encodeURIComponent(codeRunId)}/commits`),
  listComments: (codeRunId: string) =>
    request<{ comments: ReviewComment[] }>(`/code/runs/${encodeURIComponent(codeRunId)}/comments`),
  addComment: (codeRunId: string, body: Record<string, unknown>) =>
    request<{ comment: ReviewComment; delivery?: Record<string, unknown> }>(
      `/code/runs/${encodeURIComponent(codeRunId)}/comments`,
      { method: 'POST', body }
    ),
  pushRun: (codeRunId: string, body: { remote?: string; confirm: true }) =>
    request<Record<string, unknown>>(`/code/runs/${encodeURIComponent(codeRunId)}/push`, {
      method: 'POST',
      body
    }),
  stopDispatch: (dispatchId: string) =>
    request<Record<string, unknown>>(
      `/orchestration/dispatches/${encodeURIComponent(dispatchId)}/stop`,
      { method: 'POST', body: {}, timeoutMs: 30000 }
    ),
  retryDispatch: (dispatchId: string, body: Record<string, unknown> = {}) =>
    request<Record<string, unknown>>(
      `/orchestration/dispatches/${encodeURIComponent(dispatchId)}/retry`,
      { method: 'POST', body }
    ),
  acceptTask: (taskId: string, dispatchId = '') =>
    request<AcceptTaskResult>(`/orchestration/tasks/${encodeURIComponent(taskId)}/accept`, {
      method: 'POST',
      body: dispatchId ? { dispatchId } : {},
      timeoutMs: 120000
    }),
  listRemoteHosts: () => request<{ hosts: RemoteHost[] }>('/hosts', { timeoutMs: 10000 }),
  editQueueMessage: (runId: string, messageId: string, text: string) =>
    request<Record<string, unknown>>(
      `/orchestration/runs/${encodeURIComponent(runId)}/queue/${encodeURIComponent(messageId)}`,
      { method: 'PATCH', body: { text } }
    ),
  cancelQueueMessage: (runId: string, messageId: string) =>
    request<Record<string, unknown>>(
      `/orchestration/runs/${encodeURIComponent(runId)}/queue/${encodeURIComponent(messageId)}`,
      { method: 'DELETE' }
    ),
  sendQueueMessageNow: (runId: string, messageId: string) =>
    request<Record<string, unknown>>(
      `/orchestration/runs/${encodeURIComponent(runId)}/queue/${encodeURIComponent(messageId)}/send-now`,
      { method: 'POST', body: {} }
    ),
  getRunHistory: (
    runId: string,
    params: {
      handoffId?: string;
      query?: string;
      recordId?: string;
      offset?: number;
      cursor?: number;
      limit?: number;
      maxChars?: number;
    } = {}
  ) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') query.set(key, String(value));
    });
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<HistoryResponse>(
      `/orchestration/runs/${encodeURIComponent(runId)}/history${suffix}`
    );
  },
  getMailbox: (
    runId: string,
    params: { threadId?: string; unread?: boolean; priority?: string } = {}
  ) => {
    const query = new URLSearchParams();
    if (params.threadId) query.set('threadId', params.threadId);
    if (params.unread) query.set('unread', '1');
    if (params.priority) query.set('priority', params.priority);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<MailboxResponse>(
      `/orchestration/runs/${encodeURIComponent(runId)}/mailbox${suffix}`
    );
  },
  markRunRead: (runId: string, body: Record<string, unknown>) =>
    request<Record<string, unknown>>(`/orchestration/runs/${encodeURIComponent(runId)}/mark-read`, {
      method: 'POST',
      body
    }),
  useRun: (runId: string) =>
    request<Record<string, unknown>>(`/orchestration/runs/${encodeURIComponent(runId)}/use`, {
      method: 'POST',
      body: {}
    }),
  getCurrentRun: () => request<{ run?: RunSummary }>('/orchestration/runs/current'),
  getRunGoal: (runId: string) =>
    request<GoalResponse>(`/orchestration/runs/${encodeURIComponent(runId)}/goal`),
  setRunGoal: (runId: string, body: SetRunGoalPayload) =>
    request<GoalResponse>(`/orchestration/runs/${encodeURIComponent(runId)}/goal`, {
      method: 'POST',
      body
    }),
  pauseRunGoal: (runId: string, paused: boolean) =>
    request<GoalResponse>(`/orchestration/runs/${encodeURIComponent(runId)}/goal/pause`, {
      method: 'POST',
      body: { paused }
    }),
  clearRunGoal: (runId: string) =>
    request<GoalResponse>(`/orchestration/runs/${encodeURIComponent(runId)}/goal`, {
      method: 'DELETE'
    }),
  listCheckpoints: (runId: string) =>
    request<CheckpointsResponse>(`/orchestration/runs/${encodeURIComponent(runId)}/checkpoints`),
  createCheckpoint: (runId: string, label?: string) => {
    const body: { label?: string } = {};
    if (label !== undefined) body.label = label;
    return request<CreateCheckpointResponse>(
      `/orchestration/runs/${encodeURIComponent(runId)}/checkpoints`,
      { method: 'POST', body }
    );
  },
  restoreCheckpoint: (runId: string, checkpointId: string) =>
    request<RestoreCheckpointResponse>(
      `/orchestration/runs/${encodeURIComponent(runId)}/checkpoints/${encodeURIComponent(
        checkpointId
      )}/restore`,
      { method: 'POST', body: {} }
    ),
  deleteCheckpoint: (runId: string, checkpointId: string) =>
    request<DeleteCheckpointResponse>(
      `/orchestration/runs/${encodeURIComponent(runId)}/checkpoints/${encodeURIComponent(
        checkpointId
      )}`,
      { method: 'DELETE' }
    ),
  getRemoteConfig: () =>
    request<{
      ok?: boolean;
      server?: Record<string, unknown>;
      pendingPairings?: unknown[];
    }>('/remote/config', { timeoutMs: 12000 }),
  saveRemoteConfig: (body: Record<string, unknown>) =>
    request<{ ok?: boolean; server?: Record<string, unknown> }>('/remote/config', {
      method: 'POST',
      body
    }),
  createPairingCode: (body: Record<string, unknown>) =>
    request<Record<string, unknown>>('/remote/pairing-codes', { method: 'POST', body }),
  getRemoteDevices: () =>
    request<{ ok?: boolean; devices: RemoteDevice[] }>('/remote/devices', { timeoutMs: 12000 }),
  deviceAction: (
    deviceId: string,
    action: 'approve' | 'reject' | 'revoke',
    body: Record<string, unknown>
  ) =>
    request<{ ok?: boolean; device?: RemoteDevice }>(
      `/remote/devices/${encodeURIComponent(deviceId)}/${action}`,
      { method: 'POST', body }
    ),
  getHosts: () =>
    request<{
      ok?: boolean;
      hosts?: RemoteHost[];
      remoteServer?: Record<string, unknown>;
      pendingPairings?: unknown[];
    }>('/hosts', { timeoutMs: 12000 }),
  listProjectSetups: (projectId: string) =>
    request<{ ok?: boolean; projectId?: string; setups?: Array<Record<string, unknown>> }>(
      `/projects/${encodeURIComponent(projectId)}/setups`,
      { timeoutMs: 12000 }
    ),
  getCodeRunDetail: (codeRunId: string) =>
    request<{ run: import('./types').CodeRunDetail }>(
      `/code/runs/${encodeURIComponent(codeRunId)}`
    ),
  commitRun: (codeRunId: string) =>
    request<import('./types').CommitRunResult>(
      `/code/runs/${encodeURIComponent(codeRunId)}/commit`,
      { method: 'POST', body: {}, timeoutMs: 60000 }
    ),
  createPr: (codeRunId: string, payload: import('./types').CreatePrPayload) =>
    request<import('./types').CreatePrResult>(`/code/runs/${encodeURIComponent(codeRunId)}/pr`, {
      method: 'POST',
      body: payload,
      timeoutMs: 120000
    }),
  createPrWatch: (body: CreatePrWatchBody) =>
    request<PrWatchCreateResponse>('/pr-watches', {
      method: 'POST',
      body,
      timeoutMs: 15000
    }),
  listPrWatches: (runId: string) =>
    request<PrWatchListResponse>(`/pr-watches?runId=${encodeURIComponent(runId)}`, {
      timeoutMs: 15000
    }),
  getPrWatch: (id: string) =>
    request<PrWatchResponse>(`/pr-watches/${encodeURIComponent(id)}`, {
      timeoutMs: 15000
    }),
  checkPrWatch: (id: string) =>
    request<PrWatchCheckResult>(`/pr-watches/${encodeURIComponent(id)}/check`, {
      method: 'POST',
      timeoutMs: 45000
    }),
  togglePrWatch: (id: string, enabled: boolean) =>
    request<PrWatchResponse>(`/pr-watches/${encodeURIComponent(id)}/toggle`, {
      method: 'POST',
      body: { enabled } satisfies PrWatchToggleBody,
      timeoutMs: 15000
    }),
  deletePrWatch: (id: string) =>
    request<PrWatchDeleteResponse>(`/pr-watches/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      timeoutMs: 15000
    }),
  getDataHealth: () =>
    request<{ ok?: boolean; report?: unknown; [key: string]: unknown }>('/data/health', {
      timeoutMs: 45000
    }),
  getRetentionStorage: () =>
    request<RetentionStorageResponse>('/data/retention/storage', { timeoutMs: 45000 }),
  getRetentionStatus: () =>
    request<RetentionStatusResponse>('/data/retention', { timeoutMs: 15000 }),
  getRetentionSettings: () =>
    request<RetentionPolicySettingsResponse>('/data/retention/settings', {
      timeoutMs: 15000
    }),
  setRetentionSettings: (overrides: Record<string, number | boolean>) =>
    request<RetentionPolicySettingsResponse>('/data/retention/settings', {
      method: 'POST',
      body: { overrides },
      timeoutMs: 15000
    }),
  runRetention: (body: RetentionRunBody) =>
    request<RetentionRunResponse>('/data/retention/run', {
      method: 'POST',
      body,
      timeoutMs: 60000
    }),
  listGitHubIssues: (params: ListGitHubIssuesParams) => {
    const query = new URLSearchParams();
    query.set('repo', params.repo);
    if (params.state) query.set('state', params.state);
    if (params.label) query.set('label', params.label);
    if (params.limit) query.set('limit', String(params.limit));
    if (params.q) query.set('q', params.q);
    if (params.page) query.set('page', String(params.page));
    return request<GitHubIssuesResponse>(`/integrations/github/issues?${query.toString()}`, {
      timeoutMs: 20000
    });
  },
  getGitHubIssue: (repo: string, number: number) =>
    request<GitHubIssueResponse>(
      `/integrations/github/issues/${encodeURIComponent(
        String(number)
      )}?repo=${encodeURIComponent(repo)}`,
      { timeoutMs: 20000 }
    ),
  createGitHubIssueRun: (number: number, body: CreateGitHubIssueRunBody) =>
    request<CreateGitHubIssueRunResponse>(
      `/integrations/github/issues/${encodeURIComponent(String(number))}/run`,
      { method: 'POST', body, timeoutMs: 30000 }
    ),
  listGitHubIssueLinks: () =>
    request<GitHubIssueLinksResponse>('/integrations/github/links', {
      timeoutMs: 15000
    }),
  scanMultiRepo: (root: string) =>
    request<ScanResult>('/multi-repo/scan', {
      method: 'POST',
      body: { root },
      timeoutMs: 60000
    }),
  createMultiRepoProject: (body: CreateMultiRepoProjectBody) =>
    request<MultiRepoProjectResponse>('/multi-repo/projects', {
      method: 'POST',
      body,
      timeoutMs: 60000
    }),
  listMultiRepoProjects: () =>
    request<MultiRepoProjectsResponse>('/multi-repo/projects', { timeoutMs: 15000 }),
  getMultiRepoProject: (id: string) =>
    request<MultiRepoProjectResponse>(`/multi-repo/projects/${encodeURIComponent(id)}`, {
      timeoutMs: 15000
    }),
  deleteMultiRepoProject: (id: string) =>
    request<DeleteMultiRepoProjectResponse>(`/multi-repo/projects/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      timeoutMs: 15000
    }),
  listMultiRepoTaskFolders: (projectId: string) =>
    request<TaskFolderListResponse>(
      `/multi-repo/projects/${encodeURIComponent(projectId)}/task-folders`,
      { timeoutMs: 15000 }
    ),
  createMultiRepoTaskFolder: (projectId: string, body: CreateMultiRepoTaskFolderBody) =>
    request<CreateTaskFolderResult>(
      `/multi-repo/projects/${encodeURIComponent(projectId)}/task-folders`,
      { method: 'POST', body, timeoutMs: 60000 }
    ),
  getMultiRepoTaskFolder: (id: string) =>
    request<TaskFolderDetail>(`/multi-repo/task-folders/${encodeURIComponent(id)}`, {
      timeoutMs: 15000
    }),
  commitMultiRepoTaskFolder: (id: string, body: CommitTaskFolderBody) =>
    request<CommitResult>(`/multi-repo/task-folders/${encodeURIComponent(id)}/commit`, {
      method: 'POST',
      body,
      timeoutMs: 120000
    }),
  releaseMultiRepoTaskFolder: (id: string, body: ReleaseTaskFolderBody) =>
    request<ReleaseResult>(`/multi-repo/task-folders/${encodeURIComponent(id)}/release`, {
      method: 'POST',
      body,
      timeoutMs: 120000
    }),
  listWorkflows: () => request<WorkflowDefinitionsResponse>('/workflows', { timeoutMs: 15000 }),
  createWorkflow: (body: CreateWorkflowBody) =>
    request<WorkflowDefinitionResponse>('/workflows', {
      method: 'POST',
      body,
      timeoutMs: 15000
    }),
  updateWorkflow: (id: string, body: UpdateWorkflowBody) =>
    request<WorkflowDefinitionResponse>(`/workflows/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body,
      timeoutMs: 15000
    }),
  deleteWorkflow: (id: string) =>
    request<DeleteWorkflowResponse>(`/workflows/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      timeoutMs: 15000
    }),
  getWorkflowWebhookToken: (id: string) =>
    request<WorkflowWebhookTokenResponse>(`/workflows/${encodeURIComponent(id)}/webhook-token`, {
      timeoutMs: 15000
    }),
  rotateWorkflowWebhookToken: (id: string) =>
    request<WorkflowWebhookTokenResponse>(
      `/workflows/${encodeURIComponent(id)}/webhook-token/rotate`,
      {
        method: 'POST',
        body: {},
        timeoutMs: 15000
      }
    ),
  triggerWorkflowPrEvent: (body: WorkflowPrEventBody) =>
    request<WorkflowPrEventResponse>('/workflows/pr-events', {
      method: 'POST',
      body
    }),
  startWorkflow: (id: string, body: StartWorkflowBody = {}) =>
    request<StartWorkflowResponse>(`/workflows/${encodeURIComponent(id)}/start`, {
      method: 'POST',
      body,
      timeoutMs: 15000
    }),
  listWorkflowRuns: (params: { workflowId?: string; limit?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.workflowId) query.set('workflowId', params.workflowId);
    if (params.limit) query.set('limit', String(params.limit));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<WorkflowRunsResponse>(`/workflows/runs${suffix}`, {
      timeoutMs: 15000
    });
  },
  getWorkflowRun: (runId: string) =>
    request<WorkflowRunResponse>(`/workflows/runs/${encodeURIComponent(runId)}`, {
      timeoutMs: 15000
    }),
  cancelWorkflowRun: (runId: string) =>
    request<WorkflowRunResponse>(`/workflows/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
      body: {},
      timeoutMs: 15000
    }),
  retryWorkflowRun: (runId: string, body: RetryWorkflowRunBody = {}) =>
    request<StartWorkflowResponse>(`/workflows/runs/${encodeURIComponent(runId)}/retry`, {
      method: 'POST',
      body,
      timeoutMs: 15000
    }),
  listWorkflowAsks: () => request<WorkflowAsksResponse>('/workflows/asks', { timeoutMs: 15000 }),
  resolveWorkflowAsk: (runId: string, stepId: string, body: ResolveWorkflowAskBody) =>
    request<ResolveWorkflowAskResponse>(
      `/workflows/runs/${encodeURIComponent(runId)}/ask/${encodeURIComponent(stepId)}/resolve`,
      {
        method: 'POST',
        body,
        timeoutMs: 15000
      }
    ),
  getMultiRepoPrRollup: (id: string) =>
    request<MultiRepoPrRollupResponse>(
      `/multi-repo/task-folders/${encodeURIComponent(id)}/pr-rollup`,
      { timeoutMs: 60000 }
    ),
  createMultiRepoPrRollup: (id: string, body: CreateMultiRepoPrRollupBody) =>
    request<CreateMultiRepoPrRollupResult>(
      `/multi-repo/task-folders/${encodeURIComponent(id)}/pr-rollup`,
      { method: 'POST', body, timeoutMs: 180000 }
    ),
  listAutomations: () => request<AutomationsResponse>('/automations', { timeoutMs: 15000 }),
  createAutomation: (body: CreateAutomationBody) =>
    request<AutomationResponse>('/automations', { method: 'POST', body, timeoutMs: 15000 }),
  updateAutomation: (id: string, body: Partial<CreateAutomationBody> & Record<string, unknown>) =>
    request<AutomationResponse>(`/automations/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body,
      timeoutMs: 15000
    }),
  deleteAutomation: (id: string) =>
    request<DeleteAutomationResponse>(`/automations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      timeoutMs: 15000
    }),
  runAutomation: (id: string) =>
    request<AutomationResponse & Record<string, unknown>>(
      `/automations/${encodeURIComponent(id)}/run-now`,
      { method: 'POST', body: {}, timeoutMs: 30000 }
    ),
  rotateAutomationWebhook: (id: string) =>
    request<AutomationResponse>(`/automations/${encodeURIComponent(id)}/rotate-webhook`, {
      method: 'POST',
      body: {},
      timeoutMs: 15000
    }),
  listAutomationRuns: (params: { automationId?: string; limit?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.automationId) query.set('automationId', params.automationId);
    if (params.limit) query.set('limit', String(params.limit));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<AutomationRunsResponse>(`/automations/runs${suffix}`, { timeoutMs: 15000 });
  },
  getExtensionCatalog: (workspaceId = '') => {
    const suffix = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
    return request<ExtensionCatalogResponse>(`/extensions/catalog${suffix}`, { timeoutMs: 15000 });
  },
  installBuiltinSkill: (id: string) =>
    request<SkillInstallResponse>(`/extensions/skills/${encodeURIComponent(id)}/install`, {
      method: 'POST',
      body: {},
      timeoutMs: 15000
    }),
  getMcpServers: (workspaceId = '') => {
    const suffix = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
    return request<McpServersResponse>(`/extensions/mcp-servers${suffix}`, { timeoutMs: 15000 });
  },
  createMcpServer: (body: CreateMcpServerBody) =>
    request<McpServerResponse>('/extensions/mcp-servers', {
      method: 'POST',
      body,
      timeoutMs: 15000
    }),
  updateMcpServer: (id: string, body: Record<string, unknown>) =>
    request<McpServerResponse>(`/extensions/mcp-servers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body,
      timeoutMs: 15000
    }),
  deleteMcpServer: (id: string) =>
    request<{ ok?: boolean; removed?: boolean }>(
      `/extensions/mcp-servers/${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
        timeoutMs: 15000
      }
    ),
  getMcpRuntime: () =>
    request<McpRuntimeListResponse>('/extensions/mcp-runtime', { timeoutMs: 15000 }),
  getMcpRuntimeStatus: (id: string) =>
    request<McpRuntimeStatusResponse>(`/extensions/mcp-servers/${encodeURIComponent(id)}/status`, {
      timeoutMs: 15000
    }),
  mcpRuntimeAction: (id: string, action: 'start' | 'stop' | 'restart') =>
    request<McpRuntimeStatusResponse>(
      `/extensions/mcp-servers/${encodeURIComponent(id)}/${action}`,
      {
        method: 'POST',
        body: {},
        timeoutMs: 30000
      }
    ),
  getMcpLogs: (id: string, tail = 80) =>
    request<McpLogsResponse>(
      `/extensions/mcp-servers/${encodeURIComponent(id)}/logs?tail=${encodeURIComponent(String(tail))}`,
      { timeoutMs: 15000 }
    ),
  testMcpServer: (id: string) =>
    request<McpHealthResponse>(`/extensions/mcp-servers/${encodeURIComponent(id)}/test`, {
      method: 'POST',
      body: {},
      timeoutMs: 20000
    }),
  listLocalPlugins: () =>
    request<LocalPluginsResponse>('/extensions/plugins', { timeoutMs: 15000 }),
  installLocalPlugin: (path: string) =>
    request<LocalPluginInstallResponse>('/extensions/plugins/install', {
      method: 'POST',
      body: { path },
      timeoutMs: 30000
    }),
  setLocalPluginEnabled: (id: string, enabled: boolean) =>
    request<LocalPluginResponse>(
      `/extensions/plugins/${encodeURIComponent(id)}/${enabled ? 'enable' : 'disable'}`,
      { method: 'POST', body: {}, timeoutMs: 15000 }
    ),
  uninstallLocalPlugin: (id: string) =>
    request<{ ok?: boolean; removed?: boolean; id?: string }>(
      `/extensions/plugins/${encodeURIComponent(id)}`,
      { method: 'DELETE', timeoutMs: 15000 }
    ),
  getCompetitorRadar: () =>
    request<CompetitorRadarResponse>('/extensions/radar', { timeoutMs: 15000 }),
  refreshCompetitorRadar: (workspaceId = '') =>
    request<CompetitorRadarRefreshResponse>('/extensions/radar/refresh', {
      method: 'POST',
      body: workspaceId ? { workspaceId } : {},
      timeoutMs: 120000
    }),
  getCompetitorRadarReport: (id: string) =>
    request<CompetitorRadarReportResponse>(`/extensions/radar/reports/${encodeURIComponent(id)}`, {
      timeoutMs: 15000
    }),
  getAgentCatalog: (refresh = false) =>
    request<AgentCatalogResponse>(`/system/agent-catalog${refresh ? '?refresh=1' : ''}`, {
      timeoutMs: 15000
    }),
  listTimelineSessions: () =>
    request<TimelineSessionsResponse>('/timeline/sessions', { timeoutMs: 15000 }),
  getTimelineSession: (id: string) =>
    request<TimelineResponse>(`/timeline/sessions/${encodeURIComponent(id)}/timeline`, {
      timeoutMs: 15000
    }),
  getRunTimeline: (runId: string) =>
    request<TimelineResponse>(`/timeline/runs/${encodeURIComponent(runId)}`, { timeoutMs: 20000 }),
  importTimeline: (body: ImportTimelineBody) =>
    request<TimelineResponse>('/timeline/sessions/import', {
      method: 'POST',
      body,
      timeoutMs: 30000
    }),
  listAgentSessions: (
    params: string | { workspaceId?: string; includeArchived?: boolean; query?: string } = ''
  ) => {
    const query = new URLSearchParams();
    if (typeof params === 'string') {
      if (params) query.set('workspaceId', params);
    } else {
      if (params.workspaceId) query.set('workspaceId', params.workspaceId);
      if (params.includeArchived) query.set('includeArchived', '1');
      if (params.query) query.set('query', params.query);
    }
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<AgentSessionListResponse>(`/agent-sessions${suffix}`, { timeoutMs: 15000 });
  },
  renameAgentSession: (id: string, title: string) =>
    request<AgentSessionResponse>(`/agent-sessions/${encodeURIComponent(id)}/rename`, {
      method: 'POST',
      body: { title },
      timeoutMs: 15000
    }),
  archiveAgentSession: (id: string) =>
    request<AgentSessionResponse>(`/agent-sessions/${encodeURIComponent(id)}/archive`, {
      method: 'POST',
      body: {},
      timeoutMs: 15000
    }),
  unarchiveAgentSession: (id: string) =>
    request<AgentSessionResponse>(`/agent-sessions/${encodeURIComponent(id)}/unarchive`, {
      method: 'POST',
      body: {},
      timeoutMs: 15000
    }),
  getAgentSessionWork: (id: string, limit = 60) =>
    request<AgentSessionWorkResponse>(
      `/agent-sessions/${encodeURIComponent(id)}/work?limit=${encodeURIComponent(String(limit))}`,
      { timeoutMs: 15000 }
    ),
  listAgentSessionWorkers: (id: string) =>
    request<AgentSessionWorkersResponse>(`/agent-sessions/${encodeURIComponent(id)}/workers`, {
      timeoutMs: 20000
    }),
  dispatchAgentSessionWorker: (id: string, body: DispatchAgentSessionWorkerInput) =>
    request<DispatchAgentSessionWorkerResponse>(
      `/agent-sessions/${encodeURIComponent(id)}/workers`,
      { method: 'POST', body, timeoutMs: 45000 }
    ),
  getAgentSessionWorker: (
    id: string,
    dispatchId: string,
    params: { cursor?: number; limit?: number } = {}
  ) => {
    const query = new URLSearchParams();
    if (params.cursor !== undefined) query.set('cursor', String(params.cursor));
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<AgentSessionWorkerDetailResponse>(
      `/agent-sessions/${encodeURIComponent(id)}/workers/${encodeURIComponent(dispatchId)}${suffix}`,
      { timeoutMs: 20000 }
    );
  },
  getAgentSessionWorkerEvents: (
    id: string,
    dispatchId: string,
    params: { cursor?: number; limit?: number } = {}
  ) => {
    const query = new URLSearchParams();
    if (params.cursor !== undefined) query.set('cursor', String(params.cursor));
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<AgentSessionWorkerEventsResponse>(
      `/agent-sessions/${encodeURIComponent(id)}/workers/${encodeURIComponent(dispatchId)}/events${suffix}`,
      { timeoutMs: 20000 }
    );
  },
  releaseOrchestrationWorker: (dispatchId: string, reason = '') =>
    request<Record<string, unknown>>(
      `/orchestration/dispatches/${encodeURIComponent(dispatchId)}/release`,
      { method: 'POST', body: reason ? { reason } : {}, timeoutMs: 30000 }
    ),
  listAgentSessionFiles: (id: string, path = '', depth = 1) => {
    const query = new URLSearchParams();
    if (path) query.set('path', path);
    query.set('depth', String(depth));
    return request<AgentSessionFilesResponse>(
      `/agent-sessions/${encodeURIComponent(id)}/files?${query.toString()}`,
      { timeoutMs: 15000 }
    );
  },
  readAgentSessionFile: (id: string, path: string) =>
    request<AgentSessionFileResponse>(
      `/agent-sessions/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}`,
      { timeoutMs: 15000 }
    ),
  writeAgentSessionFile: (
    id: string,
    body: { path: string; content: string; expectedHash?: string }
  ) =>
    request<AgentSessionFileWriteResponse>(`/agent-sessions/${encodeURIComponent(id)}/file`, {
      method: 'POST',
      body,
      timeoutMs: 20000
    }),
  getAgentSessionCommands: (id: string) =>
    request<AgentSessionCommandsResponse>(`/agent-sessions/${encodeURIComponent(id)}/commands`, {
      timeoutMs: 15000
    }),
  startAgentSessionTerminal: (
    id: string,
    params: { cols?: number; rows?: number; terminalId?: string } = {}
  ) =>
    request<TerminalStartResult>(`/agent-sessions/${encodeURIComponent(id)}/terminal`, {
      method: 'POST',
      body: { op: 'start', ...params },
      timeoutMs: 20000
    }),
  listAgentSessionTerminals: (id: string) =>
    request<TerminalListResult>(`/agent-sessions/${encodeURIComponent(id)}/terminal`, {
      method: 'POST',
      body: { op: 'list' },
      timeoutMs: 15000
    }),
  attachAgentSessionTerminal: (id: string, terminalId: string) =>
    request<TerminalStartResult>(`/agent-sessions/${encodeURIComponent(id)}/terminal`, {
      method: 'POST',
      body: { op: 'attach', terminalId },
      timeoutMs: 15000
    }),
  readAgentSessionTerminal: (
    id: string,
    params: { cursor?: number; wait?: number; terminalId?: string } = {}
  ) => {
    const waitSeconds = Math.max(0, Math.min(20, Number(params.wait ?? 10) || 0));
    return request<TerminalReadResult>(`/agent-sessions/${encodeURIComponent(id)}/terminal`, {
      method: 'POST',
      body: {
        op: 'read',
        cursor: params.cursor ?? 0,
        wait: params.wait ?? 10,
        terminalId: params.terminalId || ''
      },
      timeoutMs: Math.max(8000, (waitSeconds + 6) * 1000)
    });
  },
  writeAgentSessionTerminal: (id: string, terminalId: string, data: string) =>
    request<{ ok?: boolean }>(`/agent-sessions/${encodeURIComponent(id)}/terminal`, {
      method: 'POST',
      body: { op: 'input', terminalId, data },
      timeoutMs: 15000
    }),
  resizeAgentSessionTerminal: (id: string, terminalId: string, cols: number, rows: number) =>
    request<TerminalResizeResult>(`/agent-sessions/${encodeURIComponent(id)}/terminal`, {
      method: 'POST',
      body: { op: 'resize', terminalId, cols, rows },
      timeoutMs: 15000
    }),
  stopAgentSessionTerminal: (id: string, terminalId?: string, graceSeconds = 2) =>
    request<TerminalStopResult>(`/agent-sessions/${encodeURIComponent(id)}/terminal`, {
      method: 'POST',
      body: { op: 'stop', terminalId: terminalId || '', graceSeconds },
      timeoutMs: 30000
    }),
  listAgentSessionAgents: (refresh = false) =>
    request<AgentSessionAgentsResponse>(`/agent-sessions/agents${refresh ? '?refresh=1' : ''}`, {
      timeoutMs: 20000
    }),
  createAgentSession: (body: CreateAgentSessionInput) =>
    request<AgentSessionResponse>('/agent-sessions', {
      method: 'POST',
      body,
      timeoutMs: 45000
    }),
  getAgentSession: (id: string) =>
    request<AgentSessionResponse>(`/agent-sessions/${encodeURIComponent(id)}`, {
      timeoutMs: 15000
    }),
  getAgentSessionEvents: (id: string, since = 0) =>
    request<AgentSessionEventsResponse>(
      `/agent-sessions/${encodeURIComponent(id)}/events?since=${encodeURIComponent(String(since))}`,
      { timeoutMs: 20000 }
    ),
  sendAgentSessionMessage: (id: string, body: SendAgentSessionMessageInput) =>
    request<AgentSessionResponse & { accepted?: boolean; event?: AgentEvent }>(
      `/agent-sessions/${encodeURIComponent(id)}/messages`,
      { method: 'POST', body, timeoutMs: 20000 }
    ),
  respondAgentSessionPermission: (
    id: string,
    requestId: string,
    body: AgentPermissionResponseInput
  ) =>
    request<AgentSessionResponse>(
      `/agent-sessions/${encodeURIComponent(id)}/permissions/${encodeURIComponent(requestId)}`,
      { method: 'POST', body, timeoutMs: 15000 }
    ),
  interruptAgentSession: (id: string) =>
    request<AgentSessionResponse>(`/agent-sessions/${encodeURIComponent(id)}/interrupt`, {
      method: 'POST',
      body: {},
      timeoutMs: 15000
    }),
  stopAgentSession: (id: string) =>
    request<AgentSessionResponse>(`/agent-sessions/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
      body: {},
      timeoutMs: 20000
    }),
  resumeAgentSession: (id: string) =>
    request<AgentSessionResponse>(`/agent-sessions/${encodeURIComponent(id)}/resume`, {
      method: 'POST',
      body: {},
      timeoutMs: 45000
    }),
  getAgentSessionDiff: (id: string) =>
    request<AgentSessionDiffResponse>(`/agent-sessions/${encodeURIComponent(id)}/diff`, {
      timeoutMs: 20000
    }),
  listAgentSessionCheckpoints: (id: string) =>
    request<AgentCheckpointsResponse>(`/agent-sessions/${encodeURIComponent(id)}/checkpoints`, {
      timeoutMs: 15000
    }),
  rollbackAgentSession: (id: string, body: { checkpointId?: string; confirm: boolean }) =>
    request<AgentRollbackResponse>(`/agent-sessions/${encodeURIComponent(id)}/rollback`, {
      method: 'POST',
      body,
      timeoutMs: 30000
    }),
  commitAgentSession: (id: string, body: { message: string }) =>
    request<AgentCommitResponse>(`/agent-sessions/${encodeURIComponent(id)}/commit`, {
      method: 'POST',
      body,
      timeoutMs: 30000
    }),
  listPermissionRules: (params: { sessionId?: string; workspaceId?: string } = {}) => {
    const query = new URLSearchParams();
    if (params.sessionId) query.set('sessionId', params.sessionId);
    if (params.workspaceId) query.set('workspaceId', params.workspaceId);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<PermissionRulesResponse>(`/agent-sessions/permissions/rules${suffix}`, {
      timeoutMs: 15000
    });
  },
  revokePermissionRule: (ruleId: string) =>
    request<PermissionRuleResponse>(
      `/agent-sessions/permissions/rules/${encodeURIComponent(ruleId)}/revoke`,
      { method: 'POST', body: {}, timeoutMs: 15000 }
    ),
  getPermissionSettings: () =>
    request<AgentPermissionSettingsResponse>('/agent-sessions/permissions/settings'),
  setPermissionSettings: (body: AgentPermissionSettingsBody) =>
    request<AgentPermissionSettingsResponse>('/agent-sessions/permissions/settings', {
      method: 'POST',
      body,
      timeoutMs: 15000
    }),
  getContextSettings: () =>
    request<AgentContextSettingsResponse>('/agent-sessions/context/settings', {
      timeoutMs: 15000
    }),
  setContextSettings: (patch: Partial<AgentContextSettings>) =>
    request<AgentContextSettingsResponse>('/agent-sessions/context/settings', {
      method: 'POST',
      body: patch,
      timeoutMs: 15000
    }),
  getPermissionForecast: (params: { sessionId?: string; windowDays?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.sessionId) query.set('sessionId', params.sessionId);
    if (typeof params.windowDays === 'number' && Number.isFinite(params.windowDays)) {
      query.set('windowDays', String(params.windowDays));
    }
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<AgentPermissionForecastResponse>(
      `/agent-sessions/permissions/forecast${suffix}`,
      {
        timeoutMs: 15000
      }
    );
  },
  getAgentSessionAudit: (id: string, params: { limit?: number; cursor?: string } = {}) => {
    const query = new URLSearchParams();
    query.set('limit', String(params.limit ?? 50));
    if (params.cursor) query.set('cursor', params.cursor);
    return request<PermissionAuditResponse>(
      `/agent-sessions/${encodeURIComponent(id)}/audit?${query.toString()}`,
      { timeoutMs: 15000 }
    );
  },
  configureProvider: (providerId: string, body: ConfigureProviderInput) =>
    request<ProviderConfigureResponse>(`/providers/${encodeURIComponent(providerId)}/configure`, {
      method: 'POST',
      body,
      timeoutMs: 60000
    }),
  testProvider: (providerId: string, body: Record<string, unknown> = {}) =>
    request<ProviderTestResponse>(`/providers/${encodeURIComponent(providerId)}/test`, {
      method: 'POST',
      body,
      timeoutMs: 45000
    }),
  getAgentSessionContext: (id: string) =>
    request<AgentSessionContextResponse>(`/agent-sessions/${encodeURIComponent(id)}/context`, {
      timeoutMs: 15000
    }),
  quickAskAgentSession: (id: string, body: QuickAskAgentSessionRequest) =>
    request<QuickAskAgentSessionResponse>(`/agent-sessions/${encodeURIComponent(id)}/quick-ask`, {
      method: 'POST',
      body,
      timeoutMs: 60000
    }),
  buildAgentSessionHandoff: (id: string, body: { budgetTokens?: number } = {}) =>
    request<AgentSessionHandoffResponse>(`/agent-sessions/${encodeURIComponent(id)}/handoff`, {
      method: 'POST',
      body,
      timeoutMs: 30000
    }),
  listWorkbenchWorktrees: (params: { workspaceId?: string; limit?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.workspaceId) query.set('workspaceId', params.workspaceId);
    if (typeof params.limit === 'number' && Number.isFinite(params.limit)) {
      query.set('limit', String(params.limit));
    }
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<WorkbenchWorktreesResponse>(`/extensions/workbench/worktrees${suffix}`, {
      timeoutMs: 20000
    });
  },
  launchWorkbenchRace: (body: WorkbenchRaceRequest) =>
    request<WorkbenchRaceResponse>('/extensions/workbench/race', {
      method: 'POST',
      body,
      timeoutMs: 60000
    }),
  cleanupWorkbenchWorktrees: (body: WorktreeCleanupRequest = {}) =>
    request<WorktreeCleanupResponse>('/extensions/workbench/cleanup', {
      method: 'POST',
      body,
      timeoutMs: 120000
    }),
  getNeedsYou: () => request<NeedsYouResponse>('/extensions/needs-you', { timeoutMs: 15000 }),
  listSessionAnnotations: (sessionId: string) =>
    request<SessionAnnotationsResponse>(
      `/agent-sessions/${encodeURIComponent(sessionId)}/annotations`,
      { timeoutMs: 15000 }
    ),
  createSessionAnnotation: (sessionId: string, input: CreateSessionAnnotationInput) =>
    request<SessionAnnotationResponse>(
      `/agent-sessions/${encodeURIComponent(sessionId)}/annotations`,
      { method: 'POST', body: input, timeoutMs: 15000 }
    ),
  resolveSessionAnnotation: (sessionId: string, annotationId: string) =>
    request<SessionAnnotationResponse>(
      `/agent-sessions/${encodeURIComponent(sessionId)}/annotations/${encodeURIComponent(annotationId)}/resolve`,
      { method: 'POST', body: {}, timeoutMs: 15000 }
    ),
  deleteSessionAnnotation: (sessionId: string, annotationId: string) =>
    request<DeleteSessionAnnotationResponse>(
      `/agent-sessions/${encodeURIComponent(sessionId)}/annotations/${encodeURIComponent(annotationId)}/delete`,
      { method: 'POST', body: {}, timeoutMs: 15000 }
    ),
  sendSessionAnnotations: (sessionId: string) =>
    request<SendSessionAnnotationsResponse>(
      `/agent-sessions/${encodeURIComponent(sessionId)}/annotations/send`,
      { method: 'POST', body: {}, timeoutMs: 30000 }
    ),
  getWorkbenchDelivery: (codeRunId: string) =>
    request<WorkbenchDeliveryResponse>(
      `/extensions/workbench/delivery?codeRunId=${encodeURIComponent(codeRunId)}`,
      { timeoutMs: 20000 }
    ),
  reviewWorkbenchDelivery: (
    codeRunId: string,
    body: { providerId?: string; model?: string } = {}
  ) =>
    request<ReviewDeliveryResponse>('/extensions/workbench/review', {
      method: 'POST',
      body: { ...body, codeRunId },
      timeoutMs: 120000
    }),
  requestWorkbenchRework: (
    codeRunId: string,
    body: { feedback?: string; verdictId?: string; source?: string } = {}
  ) =>
    request<ReworkDeliveryResponse>('/extensions/workbench/rework', {
      method: 'POST',
      body: { ...body, codeRunId },
      timeoutMs: 60000
    }),
  getExternalAgentsStatus: () =>
    request<ExternalAgentsStatusResponse>('/extensions/external-agents', { timeoutMs: 15000 }),
  createExternalAgentInvite: (baseUrl?: string) =>
    request<ExternalAgentInviteResponse>('/extensions/external-agents/invites', {
      method: 'POST',
      body: baseUrl ? { baseUrl } : {},
      timeoutMs: 20000
    }),
  revokeExternalAgentInvite: (id: string) =>
    request<ExternalAgentInviteActionResponse>(
      `/extensions/external-agents/invites/${encodeURIComponent(id)}/revoke`,
      { method: 'POST', body: {}, timeoutMs: 15000 }
    ),
  removeExternalAgent: (id: string) =>
    request<ExternalAgentRemoveResponse>(
      `/extensions/external-agents/agents/${encodeURIComponent(id)}/remove`,
      { method: 'POST', body: {}, timeoutMs: 15000 }
    ),
  dispatchExternalAgentTask: (body: DispatchExternalAgentTaskInput) =>
    request<ExternalAgentTaskResponse>('/extensions/external-agents/tasks', {
      method: 'POST',
      body,
      timeoutMs: 15000
    }),
  listExternalAgentTasks: (agentId?: string, limit?: number) => {
    const query = new URLSearchParams();
    if (agentId) query.set('agentId', agentId);
    if (typeof limit === 'number' && Number.isFinite(limit)) {
      query.set('limit', String(limit));
    }
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<ExternalAgentTasksResponse>(`/extensions/external-agents/tasks${suffix}`, {
      timeoutMs: 15000
    });
  },
  ackExternalAgentTask: (id: string) =>
    request<ExternalAgentTaskResponse>(
      `/extensions/external-agents/tasks/${encodeURIComponent(id)}/ack`,
      { method: 'POST', body: {}, timeoutMs: 15000 }
    ),
  startExternalAgentTunnel: () =>
    request<ExternalTunnelResponse>('/extensions/external-agents/tunnel/start', {
      method: 'POST',
      body: {},
      timeoutMs: 60000
    }),
  stopExternalAgentTunnel: () =>
    request<ExternalTunnelResponse>('/extensions/external-agents/tunnel/stop', {
      method: 'POST',
      body: {},
      timeoutMs: 15000
    }),
  listBots: () => request<BotsListResponse>('/extensions/workbench/bots', { timeoutMs: 15000 }),
  createBot: (body: BotInput) =>
    request<BotResponse>('/extensions/workbench/bots', {
      method: 'POST',
      body,
      timeoutMs: 15000
    }),
  getBot: (id: string) =>
    request<BotResponse>(`/extensions/workbench/bots/${encodeURIComponent(id)}`, {
      timeoutMs: 15000
    }),
  updateBot: (id: string, body: Partial<BotInput>) =>
    request<BotResponse>(`/extensions/workbench/bots/${encodeURIComponent(id)}/update`, {
      method: 'POST',
      body,
      timeoutMs: 15000
    }),
  disableBot: (id: string) =>
    request<BotResponse>(`/extensions/workbench/bots/${encodeURIComponent(id)}/disable`, {
      method: 'POST',
      body: {},
      timeoutMs: 15000
    }),
  enableBot: (id: string) =>
    request<BotResponse>(`/extensions/workbench/bots/${encodeURIComponent(id)}/enable`, {
      method: 'POST',
      body: {},
      timeoutMs: 15000
    }),
  deleteBot: (id: string) =>
    request<BotDeleteResponse>(`/extensions/workbench/bots/${encodeURIComponent(id)}/delete`, {
      method: 'POST',
      body: { confirm: true },
      timeoutMs: 15000
    }),
  writeBotMemory: (id: string, body: BotMemoryInput) =>
    request<BotResponse>(`/extensions/workbench/bots/${encodeURIComponent(id)}/memory`, {
      method: 'POST',
      body,
      timeoutMs: 15000
    }),
  bindBotAutomation: (id: string, automationId: string) =>
    request<BotResponse>(`/extensions/workbench/bots/${encodeURIComponent(id)}/bind-automation`, {
      method: 'POST',
      body: { automationId },
      timeoutMs: 15000
    }),
  unbindBotAutomation: (id: string, automationId: string) =>
    request<BotResponse>(`/extensions/workbench/bots/${encodeURIComponent(id)}/unbind-automation`, {
      method: 'POST',
      body: { automationId },
      timeoutMs: 15000
    }),
  listBotRuns: (id: string) =>
    request<BotRunsResponse>(`/extensions/workbench/bots/${encodeURIComponent(id)}/runs`, {
      timeoutMs: 15000
    })
};
