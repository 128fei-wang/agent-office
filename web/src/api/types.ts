export type PermissionMode = 'supervised' | 'auto-edits' | 'auto' | 'full';

export type DeliveryMode = 'queue' | 'immediate' | 'interrupt';

export type MessagePriority = 'low' | 'normal' | 'high' | 'urgent';

export type GoalStatus = 'active' | 'met' | 'max_reached' | 'paused' | 'cleared';

export interface GoalCheck {
  at: string;
  met: boolean;
  source: 'command' | 'coordinator' | string;
  exitCode: number | null;
  summary: string;
  iteration?: number;
}

export interface RunGoal {
  criteria: string;
  verifyCommand: string;
  maxIterations: number;
  iterations: number;
  status: GoalStatus | string;
  lastCheck: GoalCheck | null;
  history: GoalCheck[];
  createdAt: string;
  updatedAt: string;
}

export interface GoalResponse {
  runId?: string;
  goal: RunGoal | null;
}

export interface SetRunGoalPayload {
  criteria: string;
  verifyCommand?: string;
  maxIterations?: number;
}

export interface RunSummary {
  id: string;
  objective?: string;
  status?: string;
  auto?: boolean;
  unreadCount?: number | string;
  coordinatorStatus?: string;
  coordinatorAgent?: string;
  coordinatorTurns?: number;
  coordinatorError?: string;
  createdAt?: string;
  updatedAt?: string;
  workspaceId?: string;
  workspaceName?: string;
  mode?: string;
  permissionMode?: PermissionMode | string;
  concurrency?: number;
  providerId?: string;
  model?: string;
  effort?: string;
  goal?: RunGoal | null;
  activeCount?: number;
  taskCount?: number;
  doneCount?: number;
  reviewCount?: number;
  [key: string]: unknown;
}

export interface RemoveRunResult {
  ok?: boolean;
  run?: RunSummary;
}

export interface Task {
  id: string;
  runId?: string;
  title?: string;
  spec?: string;
  status?: string;
  result?: string;
  note?: string;
  deps?: string[];
  dispatchIds?: string[];
  winnerDispatchId?: string;
  gateOpen?: boolean;
  parentTaskId?: string;
  parentDispatchId?: string;
  depth?: number;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface CoordinatorEvent {
  kind: 'text' | 'tool' | 'meta' | string;
  id?: string;
  text?: string;
  name?: string;
  command?: string;
  output?: string;
  status?: string;
  duration?: string;
  lines?: string[];
  [key: string]: unknown;
}

export interface Dispatch {
  id: string;
  taskId?: string;
  runId?: string;
  status?: string;
  outcome?: string;
  agentName?: string;
  providerId?: string;
  model?: string;
  effort?: string;
  permissionMode?: PermissionMode | string;
  parentDispatchId?: string;
  depth?: number;
  branch?: string;
  worktree?: string;
  diffStat?: string;
  diff?: string;
  tests?: string;
  error?: string;
  workerSummary?: string;
  summary?: string;
  startedAt?: string;
  endedAt?: string;
  attempt?: number;
  codeRunId?: string;
  keepOpen?: boolean;
  cascadeStopped?: boolean;
  stoppedByDispatchId?: string;
  stopReason?: string;
  stopProof?: Record<string, unknown>;
  cascadeIncomplete?: boolean;
  parentWorktree?: string;
  events?: CoordinatorEvent[];
  log?: string;
  observation?: WorkerObservation;
  [key: string]: unknown;
}

export interface WorkerObservation {
  waitingOnHuman?: boolean;
  source?: string;
  reason?: string;
  gateId?: string;
  kind?: string;
  agentName?: string;
  [key: string]: unknown;
}

export interface Worker extends Dispatch {
  log?: string;
  events?: CoordinatorEvent[];
  workerSummary?: string;
  summary?: string;
  observation?: WorkerObservation;
  toolCalls?: unknown[];
}

export interface Gate {
  id: string;
  runId?: string;
  taskId?: string;
  dispatchId?: string;
  kind?: 'question' | 'approval' | 'push' | string;
  question?: string;
  options?: string[];
  resolution?: string;
  status?: string;
  agentName?: string;
  parentDispatchId?: string;
  depth?: number;
  createdAt?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  [key: string]: unknown;
}

export interface Message {
  id?: string;
  runId?: string;
  taskId?: string;
  dispatchId?: string;
  type?: string;
  role?: string;
  subject?: string;
  body?: string;
  text?: string;
  createdAt?: string;
  read?: boolean;
  priority?: string;
  threadId?: string;
  parentMessageId?: string;
  [key: string]: unknown;
}

export interface QueueMessage {
  id: string;
  target?: string;
  targetType?: string;
  targetLabel?: string;
  mode?: DeliveryMode | string;
  status?: string;
  text?: string;
  deliveryAction?: string;
  deliveredToDispatchId?: string;
  error?: string;
  createdAt?: string;
  updatedAt?: string;
  requestId?: string;
  [key: string]: unknown;
}

export interface Transcript {
  run: RunSummary;
  tasks?: Task[];
  dispatches?: Dispatch[];
  workers?: Worker[];
  gates?: Gate[];
  messages?: Message[];
  queue?: QueueMessage[];
  messageQueue?: QueueMessage[];
  coordinatorEvents?: CoordinatorEvent[];
  coordinatorText?: string;
  coordinatorThread?: string;
  coordinatorLog?: string;
  [key: string]: unknown;
}

export interface Workspace {
  id: string;
  name?: string;
  path?: string;
  base?: string;
  remote?: string;
  [key: string]: unknown;
}

export interface GitHubIssueLabel {
  name: string;
  color?: string;
}

export interface GitHubIssue {
  repo: string;
  number: number;
  title: string;
  body: string;
  excerpt: string;
  state: string;
  labels: GitHubIssueLabel[];
  url: string;
  createdAt?: string;
  updatedAt?: string;
  untrusted?: boolean;
  untrustedNotice?: string;
}

export interface ListGitHubIssuesParams {
  repo: string;
  state?: 'open' | 'closed' | 'all';
  label?: string;
  limit?: number;
  q?: string;
  page?: number;
}

export interface GitHubIssuesResponse {
  ok?: boolean;
  repo: string;
  issues: GitHubIssue[];
  state?: string;
  label?: string;
  q?: string;
  page: number;
  limit: number;
  hasMore: boolean;
  nextPage?: number | null;
  nextHint?: string;
  totalCount?: number | null;
}

export interface GitHubIssueResponse {
  ok?: boolean;
  issue: GitHubIssue;
}

export interface GitHubIssueLink {
  id?: string;
  repo: string;
  issueNumber: number;
  workspaceId: string;
  baseBranch: string;
  runId: string;
  issueTitle?: string;
  issueUrl?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface GitHubIssueLinksResponse {
  ok?: boolean;
  links: GitHubIssueLink[];
}

export interface CreateGitHubIssueRunBody {
  repo: string;
  workspaceId: string;
  baseBranch?: string;
  title?: string;
  description?: string;
}

export interface CreateGitHubIssueRunResponse {
  ok?: boolean;
  run: RunSummary;
  link: GitHubIssueLink;
  existing?: boolean;
  idempotent?: boolean;
}

export interface AgentOption {
  id: string;
  name?: string;
  version?: string;
  command?: string;
  coordinatorCommand?: string;
  supportsModel?: boolean;
  supportsEffort?: boolean;
  capabilities?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ProviderInfo {
  id: string;
  name?: string;
  models?: string[];
  model?: string;
  configured?: boolean;
  detected?: boolean;
  keyOptional?: boolean;
  [key: string]: unknown;
}

export interface FileEntry {
  name: string;
  path: string;
  type: 'dir' | 'file' | string;
  size?: number;
  hidden?: boolean;
  gitStatus?: string;
}

export interface FileTree {
  worktree?: string;
  path?: string;
  entries: FileEntry[];
  truncated?: boolean;
}

export interface FilePreview {
  path: string;
  name: string;
  size?: number;
  binary?: boolean;
  truncated?: boolean;
  content?: string;
}

export interface DiffResponse {
  diff?: string;
  scope?: string;
  ignoreWhitespace?: boolean;
  diffStat?: string;
  [key: string]: unknown;
}

export interface CommitEntry {
  sha: string;
  subject?: string;
  author?: string;
  date?: string;
  [key: string]: unknown;
}

export interface ReviewComment {
  id: string;
  file?: string;
  line?: number;
  lineEnd?: number;
  side?: string;
  body?: string;
  lineContent?: string;
  scope?: string;
  commit?: string;
  orchestrationRunId?: string;
  dispatchId?: string;
  target?: string;
  targetType?: string;
  mode?: string;
  deliveryStatus?: string;
  deliveryAction?: string;
  deliveredToDispatchId?: string;
  replyStatus?: string;
  replySummary?: string;
  error?: string;
  createdAt?: string;
  [key: string]: unknown;
}

export interface RemoteHost {
  id: string;
  name?: string;
  environment?: string;
  kind?: string;
  status?: string;
  transport?: string;
  scope?: string;
  scopes?: string[];
  authorized?: boolean;
  enabled?: boolean;
  isLocal?: boolean;
  lastError?: string;
  [key: string]: unknown;
}

export interface RemoteDevice {
  id: string;
  name?: string;
  status?: string;
  scope?: string;
  environment?: string;
  lastSeenAt?: string;
  [key: string]: unknown;
}

export interface HistoryResponse {
  records?: Array<Record<string, unknown>>;
  matches?: Array<Record<string, unknown>>;
  handoff?: Record<string, unknown>;
  omittedItems?: Array<Record<string, unknown>>;
  total?: number;
  cursor?: number;
  nextCursor?: number | null;
  [key: string]: unknown;
}

export interface MailboxResponse {
  messages?: Message[];
  threads?: Array<Record<string, unknown>>;
  unreadCount?: number;
  filteredUnreadCount?: number;
  [key: string]: unknown;
}

export interface CheckpointFile {
  path: string;
  status: string;
}

export interface RunCheckpoint {
  id: string;
  runId: string;
  label: string;
  kind: 'manual' | 'safety' | string;
  createdAt: string;
  head: string;
  commit: string;
  branch: string;
  ref?: string;
  fileCount?: number;
  files?: CheckpointFile[];
  restoredAt?: string;
}

export interface CheckpointLimits {
  max: number;
  labelMax: number;
}

export interface CheckpointAuditEntry {
  at: string;
  action: string;
  runId: string;
  checkpointId: string;
  kind: string;
  source: string;
  safetyCheckpointId?: string;
}

export interface CheckpointsResponse {
  runId: string;
  checkpoints: RunCheckpoint[];
  limits: CheckpointLimits;
  audit?: CheckpointAuditEntry[];
}

export interface CreateCheckpointResponse {
  checkpoint: RunCheckpoint;
}

export interface RestoreCheckpointResponse {
  restored: RunCheckpoint;
  safetyCheckpoint: RunCheckpoint | null;
  head: string;
}

export interface DeleteCheckpointResponse {
  deleted: boolean;
}

export interface CodeRunDetail {
  id: string;
  status?: string;
  prompt?: string;
  branch?: string;
  committedAt?: string;
  pushedAt?: string;
  prUrl?: string;
  mergeCommit?: string;
  diffStat?: string;
  workspaceId?: string;
  projectMode?: string;
  worktreeMode?: string;
  worktreeState?: string;
  baseBranch?: string;
  pushedRemote?: string;
  pushedBranch?: string;
  pushConfirmedAt?: string;
  reviewReason?: string;
  failReason?: string;
  [key: string]: unknown;
}

export interface TerminalDescriptor {
  id: string;
  runId?: string;
  cwd?: string;
  shell?: string;
  cols?: number;
  rows?: number;
  alive?: boolean;
  exitCode?: number | null;
  createdAt?: number | string;
  lastActiveAt?: number;
  status?: string;
  hostedBy?: string;
  attached?: boolean;
}

export interface TerminalReadChunk extends TerminalDescriptor {
  cursor: number;
  data: string;
  reset?: boolean;
  alive: boolean;
}

export interface TerminalListResult {
  ok?: boolean;
  terminals: TerminalDescriptor[];
}

export interface TerminalStartResult {
  ok?: boolean;
  replayed?: boolean;
  terminal: TerminalDescriptor;
  terminals: TerminalDescriptor[];
}

export interface TerminalReadResult {
  ok?: boolean;
  terminal: TerminalReadChunk;
}

export interface TerminalStopProof {
  confirmed: boolean;
  pid?: number;
  pidAlive?: boolean;
  groupAlive?: boolean;
  signalSequence?: string[];
  forced?: boolean;
  exitCode?: number | null;
  alreadyGone?: boolean;
  detail?: string;
  [key: string]: unknown;
}

export interface TerminalStopResult {
  ok?: boolean;
  alive?: boolean;
  stopped?: boolean;
  stopProof?: TerminalStopProof | null;
  stopProofs?: TerminalStopProof[];
  terminals?: TerminalDescriptor[];
}

export interface TerminalResizeResult {
  ok?: boolean;
  cols: number;
  rows: number;
}

export interface CommitRunResult {
  ok?: boolean;
  run?: CodeRunDetail;
  mergeCommit?: string;
  [key: string]: unknown;
}

export interface CreatePrPayload {
  title: string;
  body?: string;
  base?: string;
  draft?: boolean;
  [key: string]: unknown;
}

export interface CreatePrResult {
  ok?: boolean;
  run?: CodeRunDetail;
  url?: string;
  output?: string;
  [key: string]: unknown;
}

export interface PrWatchChecks {
  total?: number;
  passing?: number;
  failing?: number;
  pending?: number;
  skipped?: number;
  [key: string]: unknown;
}

export interface PrWatchFailingCheck {
  name?: string;
  status?: string;
  conclusion?: string;
  [key: string]: unknown;
}

export interface PrWatchStatus {
  state?: string;
  mergeable?: string;
  mergeStateStatus?: string;
  reviewDecision?: string;
  checks?: PrWatchChecks | null;
  failingChecks?: PrWatchFailingCheck[];
  commentsCount?: number;
  reviewsCount?: number;
  [key: string]: unknown;
}

export interface PrWatchActionInfo {
  triggered?: boolean;
  reason?: string;
  messageId?: string;
  fingerprint?: string;
  [key: string]: unknown;
}

export interface PrWatchRecheckPolicy {
  failureImmediate: boolean;
  periodicSeconds: number;
  recoveryReset: boolean;
  backoffSeconds: number;
  backoffMultiplier: number;
  maxBackoffSeconds: number;
  [key: string]: unknown;
}

export interface PrWatchWebhookStatus {
  configured: boolean;
  hasWatchSecret: boolean;
  hasGlobalSecret: boolean;
  endpoint: string;
  watchEndpoint: string;
  globalEndpoint: string;
  authMethods: string[];
  events: string[];
  [key: string]: unknown;
}

export interface PrWatchHistoryEntry {
  at?: string;
  ok?: boolean;
  code?: string;
  error?: string;
  action?: PrWatchActionInfo;
  [key: string]: unknown;
}

export interface PrWatch {
  id: string;
  runId: string;
  codeRunId?: string;
  prUrl?: string;
  branch?: string;
  enabled: boolean;
  createdAt?: string;
  updatedAt?: string;
  lastPollAt?: string;
  polls?: number;
  commentsSeen?: number;
  lastStatus?: PrWatchStatus | null;
  lastActionAt?: string;
  lastActionInfo?: PrWatchActionInfo | null;
  lastError?: string;
  lastErrorCode?: string;
  recheckPolicy?: PrWatchRecheckPolicy;
  webhook?: PrWatchWebhookStatus;
  nextCheckAt?: string;
  consecutiveFailures?: number;
  actionBackoffLevel?: number;
  lastWebhookAt?: string;
  lastWebhookEvent?: string;
  lastWebhookAction?: string;
  lastWebhookSignal?: string;
  lastWebhookStatus?: string;
  history?: PrWatchHistoryEntry[];
  [key: string]: unknown;
}

export interface CreatePrWatchBody {
  runId: string;
  codeRunId?: string;
  prUrl?: string;
}

export interface PrWatchCreateResponse {
  watch: PrWatch;
  existing?: boolean;
}

export interface PrWatchResponse {
  watch: PrWatch;
}

export interface PrWatchListResponse {
  watches: PrWatch[];
}

export interface PrWatchCheck {
  ok: boolean;
  code?: string;
  error?: string;
  observed?: Record<string, unknown>;
  action?: PrWatchActionInfo;
}

export interface PrWatchCheckResult {
  watch: PrWatch;
  check: PrWatchCheck;
}

export interface PrWatchToggleBody {
  enabled: boolean;
}

export interface PrWatchDeleteResponse {
  ok: boolean;
  removed: boolean;
}

export type MultiRepoMemberKind = 'git' | 'dir';

export interface MultiRepoMember {
  name: string;
  path: string;
  kind: MultiRepoMemberKind;
  baseBranch: string;
  remote: string;
}

export interface ScanResult {
  root: string;
  members: MultiRepoMember[];
}

export interface MultiRepoProject {
  id: string;
  name: string;
  root: string;
  members: MultiRepoMember[];
  createdAt: string;
  updatedAt: string;
  activeTaskFolderCount: number;
}

export interface CreateMultiRepoMemberBody {
  name: string;
  kind?: MultiRepoMemberKind;
  baseBranch?: string;
  remote?: string;
}

export interface CreateMultiRepoProjectBody {
  root: string;
  name?: string;
  members: CreateMultiRepoMemberBody[];
}

export interface MultiRepoProjectResponse {
  project: MultiRepoProject;
}

export interface MultiRepoProjectsResponse {
  projects: MultiRepoProject[];
}

export interface DeleteMultiRepoProjectResponse {
  ok: boolean;
  project?: MultiRepoProject;
}

export interface TaskFolderMember extends MultiRepoMember {
  sourcePath: string;
  branch: string;
  baseCommit: string;
}

export type TaskFolderStatus = 'active' | 'released';

export interface TaskFolderSummary {
  id: string;
  projectId: string;
  branch: string;
  path: string;
  workspaceId: string;
  status: TaskFolderStatus | string;
  createdAt: string;
  updatedAt: string;
  releasedAt: string;
  members: TaskFolderMember[];
  lastCommitAt?: string;
  lastCommitMessage?: string;
}

export interface TaskFolderListResponse {
  taskFolders: TaskFolderSummary[];
}

export interface TaskFolderWorkspace extends Workspace {
  projectMode?: string;
}

export interface CreateMultiRepoTaskFolderBody {
  branch: string;
  name?: string;
}

export interface CreateTaskFolderResult {
  taskFolder: TaskFolderSummary;
  workspace: TaskFolderWorkspace;
}

export interface TaskFolderInspectMember {
  name: string;
  kind: MultiRepoMemberKind;
  path: string;
  branch: string;
  baseBranch: string;
  baseCommit: string;
  exists: boolean;
  head?: string;
  dirty: boolean;
  dirtyFiles: string[];
  ahead?: number;
  diffStat?: string;
  status: 'worktree' | 'linked' | 'missing' | string;
}

export interface TaskFolderInspect {
  taskFolderId: string;
  branch: string;
  path: string;
  clean: boolean;
  members: TaskFolderInspectMember[];
}

export interface TaskFolderDetail {
  taskFolder: TaskFolderSummary;
  inspect: TaskFolderInspect;
}

export interface CommitMemberResult {
  name: string;
  kind: MultiRepoMemberKind;
  committed: boolean;
  skipped?: string;
  sha?: string;
  error?: string;
}

export interface CommitTaskFolderBody {
  message?: string;
  confirm: true;
}

export interface CommitResult {
  taskFolder: TaskFolderSummary;
  results: CommitMemberResult[];
  inspect: TaskFolderInspect;
}

export interface ReleaseTaskFolderBody {
  confirm: true;
  force?: boolean;
}

export interface ReleaseResult {
  taskFolder: TaskFolderSummary;
  released: boolean;
  residual?: boolean;
  removed?: string[];
  remaining?: string[];
}

export interface WorkflowCondition {
  path: string;
  operator:
    | 'equals'
    | 'notEquals'
    | 'contains'
    | 'notContains'
    | 'exists'
    | 'truthy'
    | 'falsy'
    | 'in'
    | 'gt'
    | 'lt'
    | string;
  value?: unknown;
}

export interface WorkflowPrTrigger {
  enabled?: boolean;
  events?: string[];
  actions?: string[];
  signals?: string[];
  repositories?: string[];
  branches?: string[];
}

export interface WorkflowStep {
  id?: string;
  type: 'agent' | 'code' | 'ask' | 'parallel' | string;
  name?: string;
  prompt?: string;
  command?: string;
  providerId?: string;
  argv?: string[];
  cwd?: string;
  question?: string;
  options?: string[];
  requiredReason?: boolean;
  timeoutSeconds?: number;
  maxRetries?: number;
  maxOutputBytes?: number;
  when?: WorkflowCondition;
  next?: string;
  onFailure?: string;
  steps?: WorkflowStep[];
  maxConcurrency?: number;
  failureMode?: 'failFast' | 'collect' | string;
  [key: string]: unknown;
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  description?: string;
  workspace?: string;
  maxConcurrency?: number;
  timeoutSeconds?: number;
  everySeconds?: number | null;
  scheduleNextAt?: string;
  webhookEnabled?: boolean;
  webhookConfigured?: boolean;
  steps: WorkflowStep[];
  prTrigger?: WorkflowPrTrigger;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface WorkflowStepState {
  stepId: string;
  type: string;
  name?: string;
  status: string;
  attempts: number;
  startedAt?: string;
  endedAt?: string;
  exitCode?: number | null;
  outputTruncated?: boolean;
  recoveryCount?: number;
  output?: string;
  error?: string;
  skipReason?: string;
  children?: WorkflowStepState[];
  result?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  workflowName?: string;
  status: string;
  trigger?: {
    type?: string;
    at?: string;
    scheduledFor?: string;
    event?: string;
    action?: string;
    signal?: string;
    repo?: string;
    prNumbers?: number[];
    branches?: string[];
    deliveryId?: string;
    fingerprint?: string;
    [key: string]: unknown;
  };
  payload?: Record<string, unknown>;
  currentStepIndex?: number;
  currentStepId?: string;
  cancelRequested?: boolean;
  partialFailure?: boolean;
  error?: string;
  createdAt?: string;
  startedAt?: string;
  updatedAt?: string;
  finishedAt?: string;
  lastCheckpointAt?: string;
  retryOf?: string;
  retriedFromStatus?: string;
  stepStates?: WorkflowStepState[];
  [key: string]: unknown;
}

export interface WorkflowAsk {
  id: string;
  runId: string;
  workflowId: string;
  workflowName?: string;
  stepId: string;
  question: string;
  options?: string[];
  requiredReason?: boolean;
  status: string;
  answer?: string;
  reason?: string;
  createdAt?: string;
  resolvedAt?: string;
  expiredAt?: string;
  [key: string]: unknown;
}

export interface WorkflowDefinitionsResponse {
  workflows: WorkflowDefinition[];
}

export interface WorkflowDefinitionResponse {
  workflow: WorkflowDefinition;
}

export interface CreateWorkflowBody {
  name: string;
  description?: string;
  workspace?: string;
  maxConcurrency?: number;
  timeoutSeconds?: number;
  everySeconds?: number | null;
  steps: WorkflowStep[];
  prTrigger?: WorkflowPrTrigger | null;
}

export interface UpdateWorkflowBody {
  name?: string;
  description?: string;
  workspace?: string;
  maxConcurrency?: number;
  timeoutSeconds?: number;
  everySeconds?: number | null;
  steps?: WorkflowStep[];
  prTrigger?: WorkflowPrTrigger | null;
}

export interface StartWorkflowBody {
  idempotencyKey?: string;
  payload?: Record<string, unknown>;
}

export interface StartWorkflowResponse {
  run: WorkflowRun;
  existing?: boolean;
}

export interface RetryWorkflowRunBody {
  idempotencyKey?: string;
}

export interface WorkflowRunResponse {
  run: WorkflowRun;
}

export interface WorkflowRunsResponse {
  runs: WorkflowRun[];
}

export interface WorkflowAsksResponse {
  asks: WorkflowAsk[];
}

export interface ResolveWorkflowAskBody {
  answer: string;
  reason?: string;
}

export interface ResolveWorkflowAskResponse {
  ask: WorkflowAsk;
  run: WorkflowRun;
}

export interface DeleteWorkflowResponse {
  ok: boolean;
  removed?: boolean;
}

export interface WorkflowWebhookToken {
  configured: boolean;
  token: string;
  webhookEnabled?: boolean;
  rotatedAt?: string;
}

export interface WorkflowWebhookTokenResponse {
  webhook: WorkflowWebhookToken;
}

export interface WorkflowPrEventBody {
  event: string;
  action?: string;
  signal?: 'update' | 'failure' | 'recovery' | string;
  repo?: string;
  prNumber?: number;
  prNumbers?: number[];
  branch?: string;
  branches?: string[];
  deliveryId?: string;
  fingerprint?: string;
}

export interface WorkflowPrEventRun {
  workflowId: string;
  run: WorkflowRun;
  created: boolean;
}

export interface WorkflowPrEventResponse {
  matched: number;
  created: number;
  existing: number;
  runs: WorkflowPrEventRun[];
}

export interface MultiRepoPrCommitSummary {
  sha: string;
  shortSha: string;
  subject: string;
}

export interface MultiRepoChangeItem {
  path: string;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface MultiRepoChangeStats {
  files: number;
  additions: number;
  deletions: number;
  binary: number;
  items: MultiRepoChangeItem[];
  ignoredPaths: number;
  truncated: boolean;
  diffStat: string;
}

export interface MultiRepoPrRollupMember {
  name: string;
  kind: MultiRepoMemberKind;
  path: string;
  status: string;
  exists: boolean;
  branch: string;
  baseBranch: string;
  baseCommit: string;
  head: string;
  headSha: string;
  dirty: boolean;
  dirtyFiles: string[];
  ahead: number;
  commits: MultiRepoPrCommitSummary[];
  remote: string;
  remoteStatus: string;
  remoteBranchExists: boolean;
  remoteHead: string;
  remoteMatchesHead: boolean;
  changes: MultiRepoChangeStats;
  diffStat: string;
  prState: string;
  createable: boolean;
  reason: string;
  prUrl: string;
}

export interface MultiRepoPrRollupSummary {
  total: number;
  git: number;
  dir: number;
  dirty: number;
  missing: number;
  createable: number;
  existing: number;
  blocked: number;
  commits: number;
  files: number;
  additions: number;
  deletions: number;
}

export interface MultiRepoPrRollupResult {
  name: string;
  kind: MultiRepoMemberKind;
  status: 'created' | 'existing' | 'failed' | 'skipped' | string;
  branch?: string;
  head?: string;
  shortHead?: string;
  reason?: string;
  prState?: string;
  error?: string;
  prUrl?: string;
}

export interface MultiRepoPrRollupRecord {
  id: string;
  taskFolderId: string;
  branch: string;
  createdAt: string;
  completedAt: string;
  results: MultiRepoPrRollupResult[];
}

export interface MultiRepoPrRollup {
  taskFolderId: string;
  branch: string;
  path: string;
  clean: boolean;
  summary: MultiRepoPrRollupSummary;
  members: MultiRepoPrRollupMember[];
  lastRollup: MultiRepoPrRollupRecord | null;
  history: MultiRepoPrRollupRecord[];
}

export interface MultiRepoPrRollupResponse {
  rollup: MultiRepoPrRollup;
}

export interface CreateMultiRepoPrRollupBody {
  confirm: true;
  title?: string;
  body?: string;
  draft?: boolean;
}

export interface CreateMultiRepoPrRollupResult {
  rollup: MultiRepoPrRollup;
  record: MultiRepoPrRollupRecord;
  results: MultiRepoPrRollupResult[];
}

export type TimelineStatus =
  'none' | 'active' | 'waiting' | 'delivered' | 'replied' | 'failed' | 'in' | string;

export interface TimelineAction {
  icon?: string;
  text?: string;
  diff?: string;
}

export interface TimelineBubble {
  text: string;
  cls?: string;
}

export interface TimelineNode {
  id: string;
  sessionId?: string;
  ts?: number | string;
  time?: string;
  type: string;
  agent?: string;
  agentLabel?: string;
  target?: string | null;
  title?: string;
  body?: string;
  status?: TimelineStatus;
  parentId?: string | null;
  actions?: TimelineAction[];
  duration?: string;
  durationSec?: number;
  durationText?: string;
  failReason?: string;
  bubble?: TimelineBubble;
  link?: string;
  sourceRef?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface TimelineEdge {
  id: string;
  sessionId?: string;
  from: string;
  to?: string | null;
  kind?: string;
  color?: string;
  dashed?: boolean;
  label?: string;
  target?: string | null;
  [key: string]: unknown;
}

export interface TimelineSummary {
  messageCount?: number;
  waitingCount?: number;
  repliedCount?: number;
  failedCount?: number;
  totalSec?: number;
  [key: string]: unknown;
}

export interface TimelineSessionSummary {
  id: string;
  title?: string;
  project?: string;
  adapter?: string | null;
  source?: string;
  createdAt?: number | string;
  lastEventAt?: number | string;
  messageCount?: number;
  summary?: TimelineSummary;
  [key: string]: unknown;
}

export interface TimelineData {
  session: TimelineSessionSummary | null;
  nodes: TimelineNode[];
  edges: TimelineEdge[];
  summary?: TimelineSummary;
}

export interface TimelineSessionsResponse {
  ok?: boolean;
  sessions: TimelineSessionSummary[];
}

export interface TimelineResponse {
  ok?: boolean;
  timeline: TimelineData;
}

export interface ImportTimelineBody {
  content: string;
  agent?: 'auto' | 'claude' | 'codex';
  sessionId?: string;
  fileName?: string;
}

export interface AutomationTrigger {
  type: 'interval' | 'webhook' | string;
  everySeconds?: number;
  webhookConfigured?: boolean;
  webhookPath?: string;
  [key: string]: unknown;
}

export interface AutomationAction {
  type: 'start_workflow' | 'create_run' | string;
  workflowId?: string;
  workspaceId?: string;
  baseBranch?: string;
  objective?: string;
  payload?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface Automation {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  action: AutomationAction;
  createdAt?: string;
  updatedAt?: string;
  lastTriggeredAt?: string;
  triggerCount?: number;
  [key: string]: unknown;
}

export interface AutomationRun {
  id: string;
  automationId: string;
  automationName?: string;
  trigger?: string;
  status?: string;
  actionType?: string;
  result?: unknown;
  error?: string;
  createdAt?: string;
  finishedAt?: string;
  [key: string]: unknown;
}

export interface AutomationsResponse {
  automations: Automation[];
  count?: number;
}

export interface AutomationResponse {
  automation: Automation;
  webhookUrl?: string;
}

export interface AutomationRunsResponse {
  runs: AutomationRun[];
  total?: number;
}

export interface DeleteAutomationResponse {
  ok?: boolean;
  removed?: boolean;
}

export interface BuiltinSkill {
  id: string;
  name: string;
  version?: string;
  description?: string;
  installed?: boolean;
}

export interface InstalledSkill {
  id: string;
  name?: string;
  description?: string;
  source?: string;
  [key: string]: unknown;
}

export interface PluginInfo {
  name: string;
  version?: string;
  marketplace?: string;
  enabled?: boolean;
  [key: string]: unknown;
}

export interface McpServer {
  id: string;
  name: string;
  description?: string;
  scope?: string;
  workspaceId?: string;
  transport?: string;
  url?: string;
  command?: string;
  args?: string[];
  headers?: Record<string, string>;
  env?: Record<string, string>;
  hasSecrets?: boolean;
  enabled?: boolean;
  effective?: boolean;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface ExtensionCatalogResponse {
  builtinSkills: BuiltinSkill[];
  installedSkills: InstalledSkill[];
  skillsDir?: string;
  mcpServers: McpServer[];
  plugins?: PluginInfo[];
  [key: string]: unknown;
}

export interface McpServersResponse {
  workspaceId?: string;
  servers: McpServer[];
  count?: number;
}

export interface McpServerResponse {
  server: McpServer;
}

export interface SkillInstallResponse {
  ok?: boolean;
  skill?: BuiltinSkill;
}

export interface LocalPlugin {
  id: string;
  name?: string;
  version?: string;
  description?: string;
  entry?: string;
  skills?: string[];
  permissions?: string[];
  enabled?: boolean;
  status?: string;
  installedAt?: string;
  updatedAt?: string;
  removedAt?: string;
  installPath?: string;
  sourceKind?: string;
  [key: string]: unknown;
}

export interface LocalPluginsResponse {
  plugins: LocalPlugin[];
  count?: number;
}

export interface LocalPluginResponse {
  plugin: LocalPlugin;
}

export interface LocalPluginInstallResponse {
  ok?: boolean;
  idempotent?: boolean;
  plugin?: LocalPlugin;
}

export interface McpRuntimeStatus {
  serverId: string;
  name?: string;
  transport?: string;
  status: string;
  pid?: number | null;
  pgid?: number | null;
  startedAt?: string;
  stoppedAt?: string;
  updatedAt?: string;
  checkedAt?: string;
  exitCode?: number | null;
  exitSignal?: string;
  errorCode?: string;
  error?: string;
  identityState?: string;
  identityVerified?: boolean;
  pidAlive?: boolean;
  processAlive?: boolean;
  logTail?: string;
  logTruncated?: boolean;
  stopProof?: {
    confirmed?: boolean;
    reason?: string;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

export interface McpRuntimeListResponse {
  servers: McpRuntimeStatus[];
  count?: number;
}

export interface McpRuntimeStatusResponse {
  ok?: boolean;
  action?: string;
  status: McpRuntimeStatus;
}

export interface McpLogsResponse {
  serverId?: string;
  logs: {
    serverId?: string;
    lines: string[];
    text: string;
    count?: number;
    tail?: number;
    truncated?: boolean;
    bytes?: number;
  };
}

export interface McpHealth {
  serverId?: string;
  transport?: string;
  healthy?: boolean;
  ok?: boolean;
  status?: string;
  checkedAt?: string;
  errorCode?: string;
  error?: string;
  statusCode?: number;
  method?: string;
  reachable?: boolean;
  pid?: number;
  identityVerified?: boolean;
  [key: string]: unknown;
}

export interface McpHealthResponse {
  health: McpHealth;
}

export interface CompetitorRadarCompetitor {
  id: string;
  name: string;
  repo: string;
  priority?: boolean;
}

export interface CompetitorRadarCapability {
  id: string;
  name: string;
}

export interface CompetitorRadarMatrixCell {
  competitorId: string;
  competitorName: string;
  repo: string;
  capabilityId: string;
  capabilityName: string;
  status: string;
  statusLabel: string;
  evidence: string;
}

export interface CompetitorRadarSummary {
  competitors?: number;
  newReleases?: number;
  newCommits?: number;
  newIssues?: number;
  matrixChanges?: number;
  errors?: number;
  [key: string]: unknown;
}

export interface CompetitorRadarErrorRow {
  competitorId?: string;
  name?: string;
  repo?: string;
  code?: string;
  error?: string;
  [key: string]: unknown;
}

export interface CompetitorRadarMatrixChange {
  kind?: string;
  competitorId?: string;
  competitorName?: string;
  capabilityId?: string;
  capabilityName?: string;
  from?: string;
  to?: string;
  fromLabel?: string;
  toLabel?: string;
  evidence?: string;
  [key: string]: unknown;
}

export interface CompetitorRadarReportSummary {
  id: string;
  date: string;
  trigger?: string;
  generatedAt?: string;
  objective?: string;
  summary?: CompetitorRadarSummary;
  matrixBaseline?: boolean;
  runId?: string;
  runError?: string;
  errors?: CompetitorRadarErrorRow[];
}

export interface CompetitorRadarReport extends CompetitorRadarReportSummary {
  markdown: string;
  matrixChanges?: CompetitorRadarMatrixChange[];
  diff?: Array<Record<string, unknown>>;
}

export interface CompetitorRadarState {
  version?: number;
  competitors: CompetitorRadarCompetitor[];
  capabilities: CompetitorRadarCapability[];
  matrix: CompetitorRadarMatrixCell[];
  reports: CompetitorRadarReportSummary[];
  latestReport?: CompetitorRadarReport | null;
  lastSnapshotDate?: string;
  statusLabels?: Record<string, string>;
}

export interface CompetitorRadarResponse {
  radar: CompetitorRadarState;
}

export interface CompetitorRadarRefreshResponse {
  report: CompetitorRadarReport;
  radar: CompetitorRadarState;
}

export interface CompetitorRadarReportResponse {
  report: CompetitorRadarReport;
}

export interface AgentAdapterInfo {
  structured?: boolean;
  streamFormat?: string;
  resume?: boolean;
  fallback?: string;
  terminalFallback?: boolean;
  [key: string]: unknown;
}

export interface AgentCatalogEntry {
  id: string;
  name: string;
  bin?: string;
  found?: boolean;
  executable?: boolean;
  version?: string;
  versionOk?: boolean;
  available?: boolean;
  reason?: string;
  supportsModel?: boolean;
  supportsEffort?: boolean;
  supportedEfforts?: string[];
  capabilities?: Record<string, unknown>;
  adapter?: AgentAdapterInfo;
  [key: string]: unknown;
}

export interface AgentCatalogResponse {
  ok?: boolean;
  agents: AgentCatalogEntry[];
  knownCount?: number;
  availableCount?: number;
  generatedAt?: string;
}

export interface CreateAutomationBody {
  name: string;
  description?: string;
  enabled?: boolean;
  trigger: AutomationTrigger;
  action: AutomationAction;
}

export interface CreateMcpServerBody {
  name: string;
  description?: string;
  scope?: 'global' | 'workspace';
  workspaceId?: string;
  transport?: 'http' | 'stdio';
  url?: string;
  command?: string;
  args?: string[];
  headers?: Record<string, string>;
  env?: Record<string, string>;
  enabled?: boolean;
}

export interface BaseMergeResult {
  ok?: boolean;
  status?: number;
  branch?: string;
  mergeCommit?: string;
  rebased?: boolean;
  code?: string;
  error?: string;
  skipped?: boolean;
  reason?: string;
  [key: string]: unknown;
}

export interface AcceptTaskResult {
  task?: Task;
  mergeCommit?: string;
  mergedToBase?: boolean;
  baseMerge?: BaseMergeResult;
  error?: string;
  code?: string;
  [key: string]: unknown;
}

export type AgentSessionStatus =
  'starting' | 'idle' | 'running' | 'waiting_permission' | 'exited' | 'failed' | 'stopped';

export type AgentPermissionMode = 'supervised' | 'auto-edits' | 'auto';

export interface AgentSessionSummary {
  id: string;
  workspaceId: string;
  workspaceName?: string;
  workspacePath?: string;
  title: string;
  agentKind: string;
  agentName: string;
  model?: string;
  effort?: string;
  permissionMode: AgentPermissionMode | string;
  status: AgentSessionStatus | string;
  agentSessionId?: string;
  lastSeq: number;
  queuedCount?: number;
  lastError?: string;
  providerId?: string;
  ownerAlive?: boolean;
  archivedAt?: string;
  createdAt: string;
  updatedAt: string;
  [key: string]: unknown;
}

export interface AgentEvent {
  seq: number;
  ts: string;
  type: string;
  [key: string]: unknown;
}

export interface AgentSessionDiffFile {
  path: string;
  status?: string;
  additions?: number | null;
  deletions?: number | null;
  patch?: string;
  patchTruncated?: boolean;
  [key: string]: unknown;
}

export interface AgentSessionDiff {
  summary?: string;
  stat?: string;
  patch?: string;
  truncated?: boolean;
  files: AgentSessionDiffFile[];
  [key: string]: unknown;
}

export interface AgentSessionDiffResponse {
  ok?: boolean;
  diff: AgentSessionDiff;
}

export interface AgentRuntimeInfo {
  id: string;
  name: string;
  found?: boolean;
  available?: boolean;
  version?: string;
  path?: string;
  reason?: string;
  supportsModel?: boolean;
  supportsEffort?: boolean;
  supportedEfforts?: string[];
  permissionModes?: string[];
  state?:
    | 'ready'
    | 'not_installed'
    | 'needs_login'
    | 'version_unusable'
    | 'permission_denied'
    | 'unknown'
    | string;
  login?: { supported: boolean; commandLabel: string; command: string } | null;
  install?: { kind: string; command: string; sourceUrl: string } | null;
  [key: string]: unknown;
}

export interface AgentSessionAgentsResponse {
  ok?: boolean;
  agents: AgentRuntimeInfo[];
  defaultAgentKind?: string;
}

export interface AgentSessionListResponse {
  ok?: boolean;
  sessions: AgentSessionSummary[];
}

export interface AgentSessionResponse {
  ok?: boolean;
  session: AgentSessionSummary;
}

export interface AgentSessionEventsResponse {
  ok?: boolean;
  session: AgentSessionSummary;
  events: AgentEvent[];
  nextSeq: number;
  latestSeq?: number;
  hasMore?: boolean;
}

export interface AgentSessionWorkRun {
  id: string;
  objective: string;
  status: string;
  taskCount: number;
  activeCount: number;
  reviewCount: number;
  updatedAt: string;
}

export interface AgentSessionWorkActivity {
  id: string;
  kind: string;
  runId: string;
  taskId: string;
  dispatchId: string;
  label: string;
  detail: string;
  status: string;
  at: string;
}

export interface AgentSessionWorkSummary {
  activeRuns: number;
  activeWorkers: number;
  waitingGates: number;
  failedWorkers: number;
}

export interface AgentSessionWorkResponse {
  ok?: boolean;
  sessionId: string;
  runs: AgentSessionWorkRun[];
  activity: AgentSessionWorkActivity[];
  summary: AgentSessionWorkSummary;
}

export interface CreateAgentSessionInput {
  workspaceId: string;
  agentKind: string;
  title?: string;
  model?: string;
  effort?: string;
  permissionMode?: AgentPermissionMode | string;
  providerId?: string;
}

export interface AgentCheckpoint {
  id: string;
  createdAt: string;
  seq?: number;
  hasChanges: boolean;
  untracked: string[];
  summary?: string;
}

export interface AgentCheckpointsResponse {
  ok?: boolean;
  checkpoints: AgentCheckpoint[];
}

export interface AgentRollbackResponse {
  ok?: boolean;
  session?: AgentSessionSummary;
  restored?: {
    tracked: number;
    removed: string[];
    checkpointId?: string;
  };
  error?: string;
  code?: string;
}

export interface AgentCommitInfo {
  hash: string;
  shortHash: string;
  subject: string;
  files: string[];
}

export interface AgentCommitResponse {
  ok?: boolean;
  session?: AgentSessionSummary;
  commit?: AgentCommitInfo;
  error?: string;
  code?: string;
}

export interface AgentSessionFileEntry {
  path: string;
  name: string;
  kind: 'dir' | 'file' | string;
  size?: number;
}

export interface AgentSessionFilesResponse {
  ok?: boolean;
  sessionId: string;
  path: string;
  entries: AgentSessionFileEntry[];
  truncated?: boolean;
  limit?: number;
}

export interface AgentSessionFileContent {
  path: string;
  content: string;
  size: number;
  hash: string;
  language?: string;
}

export interface AgentSessionFileResponse {
  ok?: boolean;
  sessionId?: string;
  file: AgentSessionFileContent;
}

export interface AgentSessionFileWriteResponse {
  ok?: boolean;
  sessionId?: string;
  file: { path: string; size: number; hash: string };
}

export interface AgentSessionCommand {
  id: string;
  label: string;
  command: string;
}

export interface AgentSessionConfigError {
  code?: string;
  message?: string;
  [key: string]: unknown;
}

export interface AgentSessionCommandsResponse {
  ok?: boolean;
  sessionId?: string;
  source: string;
  configFile: string;
  commands: AgentSessionCommand[];
  errors: AgentSessionConfigError[];
  errorMessage: string;
  unknownKeys?: string[];
  setupCommand?: string;
}

export interface AgentSessionWorkerGate {
  id: string;
  kind: string;
  question: string;
  options: string[];
  status: string;
  taskId: string;
  dispatchId?: string;
  agentName?: string;
  createdAt?: string;
  resolvedAt?: string;
  resolution?: string;
}

export interface AgentSessionWorkerToolCall {
  id?: string;
  tool: string;
  args?: unknown;
  result?: string;
  ok?: boolean;
  at?: string;
}

export interface AgentSessionWorkerLiveness {
  state?: string;
  proof?: string;
  [key: string]: unknown;
}

export interface AgentSessionWorkerObservation {
  waitingOnHuman?: boolean;
  source?: string;
  reason?: string;
  gateId?: string;
  kind?: string;
  [key: string]: unknown;
}

export interface AgentSessionWorkerSummary {
  dispatchId: string;
  runId: string;
  runObjective: string;
  taskId: string;
  title: string;
  specPreview: string;
  agentName: string;
  status: string;
  taskStatus: string;
  attempt: number;
  createdAt: string;
  startedAt?: string;
  endedAt?: string;
  elapsedMs: number;
  liveness?: AgentSessionWorkerLiveness;
  waitingOnHuman: boolean;
  gateOpen: boolean;
  openGateCount: number;
  gates: AgentSessionWorkerGate[];
  toolCount: number;
  toolCalls: AgentSessionWorkerToolCall[];
  outputTail: string;
  diffStat: string;
  changedFiles: string[];
  tests: string;
  error: string;
  failedStage: string;
  codeRunId: string;
  retryOf: string;
  circuitBroken: boolean;
  released: boolean;
  releaseState: string;
  reviewReady: boolean;
  permissionMode: string;
  model: string;
  effort: string;
  baseBranch: string;
  queuePosition?: number;
  queueReason?: string;
}

export interface AgentSessionWorkerRun {
  id: string;
  objective: string;
  status: string;
  taskCount: number;
  workers: number;
  updatedAt: string;
  createdAt: string;
}

export interface AgentSessionWorkerSummaryCounts {
  total: number;
  active: number;
  waiting: number;
  review: number;
  failed: number;
  done: number;
}

export interface AgentSessionWorkersResponse {
  ok?: boolean;
  sessionId: string;
  runs: AgentSessionWorkerRun[];
  workers: AgentSessionWorkerSummary[];
  gates: AgentSessionWorkerGate[];
  summary: AgentSessionWorkerSummaryCounts;
}

export interface AgentSessionWorkerEvent {
  kind?: string;
  text?: string;
  tool?: string;
  input?: unknown;
  output?: string;
  ok?: boolean;
  at?: string;
  [key: string]: unknown;
}

export interface AgentSessionWorkerEventsResponse {
  ok?: boolean;
  dispatchId: string;
  runId?: string;
  taskId?: string;
  events: AgentSessionWorkerEvent[];
  cursor: number;
  nextCursor: number | null;
  total: number;
  liveness: AgentSessionWorkerLiveness;
  observation: AgentSessionWorkerObservation;
}

export interface AgentSessionWorkerDetail {
  dispatch: Record<string, unknown>;
  codeRun?: Record<string, unknown> | null;
  outputTail: string;
  resource: Record<string, unknown>;
  helpers: unknown[];
  liveness: AgentSessionWorkerLiveness;
  observation: AgentSessionWorkerObservation;
  files: string[];
}

export interface AgentSessionWorkerDetailResponse extends AgentSessionWorkerEventsResponse {
  worker: AgentSessionWorkerSummary;
  detail: AgentSessionWorkerDetail;
}

export interface DispatchAgentSessionWorkerInput {
  title: string;
  spec: string;
  agentKind?: string;
  model?: string;
  effort?: string;
  permissionMode?: string;
  baseBranch?: string;
  concurrency?: number;
}

export interface DispatchAgentSessionWorkerResponse {
  ok?: boolean;
  sessionId: string;
  run: {
    id: string;
    objective: string;
    status: string;
    mainSessionId?: string;
    workspaceId?: string;
    createdAt?: string;
  };
  task: { id: string; title: string; status: string };
  dispatch: Record<string, unknown>;
  codeRun: Record<string, unknown>;
}

export interface ConfigureProviderInput {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  useEnvironment?: boolean;
  clearKey?: boolean;
  confirmBaseUrlChange?: boolean;
}

export interface ProviderConfigureResponse {
  ok?: boolean;
  provider?: ProviderInfo;
  error?: string;
  code?: string;
}

export interface ProviderTestResponse {
  ok?: boolean;
  provider?: string;
  model?: string;
  text?: string;
  tokensIn?: number;
  tokensOut?: number;
  durationMs?: number;
  draft?: boolean;
  saved?: boolean;
  error?: string;
  code?: string;
}

export type PermissionScope = 'once' | 'session' | 'project' | 'user';
export type PermissionRisk = 'low' | 'medium' | 'high';

export interface PermissionRule {
  id: string;
  scope: 'session' | 'project' | 'user';
  action: 'allow' | 'deny' | string;
  toolKey: string;
  resourceKey?: string;
  resourceLabel: string;
  workspaceId?: string;
  sessionId?: string;
  risk: PermissionRisk | string;
  createdAt: string;
  createdBy?: string;
  expiresAt?: string;
  version?: number;
}

export interface PermissionRulesResponse {
  ok?: boolean;
  rules: PermissionRule[];
}

export interface PermissionRuleResponse {
  ok?: boolean;
  rule?: PermissionRule;
}

export interface AgentPermissionForecastTool {
  toolKey: string;
  count: number;
  highRisk: number;
  allowed?: number;
  denied?: number;
  autoAllowed?: number;
}

export interface AgentPermissionForecastPredicted {
  ifAutoAllowAll: { autoAllowed: number; autoAllowedHighRisk: number };
  ifSafeOnly: { autoAllowed: number; stillAsk: number };
}

export interface AgentPermissionForecast {
  windowDays: number;
  scopeUsed: 'session' | 'all';
  sampleSize: number;
  confidence: 'none' | 'low' | 'medium' | 'high';
  requests: number;
  highRisk: number;
  allowed: number;
  denied: number;
  autoAllowed: number;
  autoAllowedHighRisk: number;
  avgDecisionSeconds: number | null;
  byTool: AgentPermissionForecastTool[];
  predicted: AgentPermissionForecastPredicted;
  generatedAt: string;
}

export interface AgentTrustReceiptTool {
  toolKey: string;
  count: number;
  highRisk: number;
}

export interface AgentTrustReceipt {
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  predictedRequests: number;
  predictedHighRisk: number;
  actualAutoAllowed: number;
  actualHighRisk: number;
  byTool?: AgentTrustReceiptTool[];
  reason: 'user' | 'expired';
}

export interface AgentPermissionSettings {
  autoAllowAll: boolean;
  autoAllowHighRisk?: boolean;
  trustUntil?: string | null;
  trustRemainingSeconds?: number | null;
  trustExpired?: boolean;
  lastReceipt?: AgentTrustReceipt | null;
}

export interface AgentPermissionSettingsResponse {
  ok: boolean;
  settings: AgentPermissionSettings;
  resolvedPending?: number;
  forecast?: AgentPermissionForecast | null;
  receipt?: AgentTrustReceipt | null;
}

export interface AgentPermissionForecastResponse {
  ok: boolean;
  forecast: AgentPermissionForecast;
}

export interface AgentPermissionSettingsBody {
  autoAllowAll: boolean;
  autoAllowHighRisk?: boolean;
  ttlMinutes?: number | null;
  sessionId?: string;
  windowDays?: number;
}

export interface PermissionAuditEntry {
  seq: number;
  ts: string;
  auditId: string;
  sessionId: string;
  workspaceId?: string;
  event: string;
  requestId?: string;
  requestVersion?: string;
  toolKey?: string;
  risk?: PermissionRisk | string;
  resourceHash?: string;
  resourcePreview?: string;
  decision?: string;
  scope?: string;
  ruleId?: string;
  permissionMode?: string;
  model?: string;
  reason?: string;
  prevHash?: string;
  hash?: string;
  [key: string]: unknown;
}

export interface PermissionAuditResponse {
  ok?: boolean;
  entries: PermissionAuditEntry[];
  nextCursor?: string;
  chain?: { ok?: boolean; count?: number; brokenAt?: number };
  error?: string;
  code?: string;
}

export interface SendAgentSessionMessageInput {
  text: string;
  mode?: 'queue' | 'immediate' | 'interrupt';
  requestId?: string;
}

export interface AgentPermissionResponseInput {
  decision: 'allow' | 'allow_always' | 'deny';
  reason?: string;
  scope?: PermissionScope;
}

export interface AgentSessionContextLastTurn {
  usage?: Record<string, unknown>;
  costUsd?: number;
  durationMs?: number;
}

export type AgentContextLevel = 'ok' | 'warn' | 'critical';

export type AgentContextRecommendedAction = 'none' | 'consider_handoff' | 'handoff_now';

export interface AgentContextLedgerTurn {
  seq?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  totalTokens?: number | null;
  costUsd?: number | null;
  durationMs?: number | null;
  [key: string]: unknown;
}

export interface AgentContextLedger {
  turns?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  costUsd?: number;
  peakInputTokens?: number;
  avgInputTokens?: number;
  lastInputTokens?: number;
  history?: AgentContextLedgerTurn[];
}

export interface AgentSessionContext {
  estimatedTokens: number;
  budgetTokens: number;
  usageRatio: number;
  source: 'provider' | 'estimate';
  lastTurn?: AgentSessionContextLastTurn | null;
  eventCount: number;
  scannedEvents: number;
  level?: AgentContextLevel;
  warnRatio?: number;
  criticalRatio?: number;
  recommendedAction?: AgentContextRecommendedAction;
  ledger?: AgentContextLedger | null;
}

export interface AgentSessionContextResponse {
  ok?: boolean;
  context: AgentSessionContext;
}

export interface AgentContextSettings {
  version?: number;
  budgetTokens?: number;
  warnRatio?: number;
  criticalRatio?: number;
  handoffBudgetTokens?: number;
}

export interface AgentContextSettingsResponse {
  ok?: boolean;
  settings: AgentContextSettings;
  error?: string;
  code?: string;
}

export interface RetentionStorageCategory {
  key: string;
  label: string;
  bytes: number;
  files: number;
  count: number;
  actionable: boolean;
  hint?: string;
  [key: string]: unknown;
}

export interface RetentionStorageSnapshot {
  generatedAt?: string;
  totalBytes: number;
  totalFiles: number;
  categories: RetentionStorageCategory[];
}

export interface RetentionHistoryEntry {
  ts: string;
  kind: string;
  totalBytes: number;
  totalFiles: number;
  freedBytes?: number;
  categories?: Record<string, number>;
}

export interface RetentionStorageResponse {
  ok?: boolean;
  storage: RetentionStorageSnapshot;
  history?: RetentionHistoryEntry[];
  error?: string;
  code?: string;
}

export interface RetentionPolicySettings {
  overrides: Record<string, number | boolean>;
  effective: Record<string, number | boolean>;
  defaults: Record<string, number | boolean>;
  bounds: Record<string, [number, number]>;
  settingsPath?: string;
}

export interface RetentionPolicySettingsResponse {
  ok: boolean;
  settings: RetentionPolicySettings;
}

export interface RetentionRunBody {
  dryRun: boolean;
  confirm?: boolean;
  categories?: string[];
}

export interface RetentionRunReport {
  ok?: boolean;
  dryRun?: boolean;
  governanceFreedBytes?: number;
  governanceWouldFreeBytes?: number;
  archivesPruned?: number;
  archivesWouldPrune?: number;
  backupsPruned?: number;
  backupsWouldPrune?: number;
  bridgeStatesPruned?: number;
  bridgeStatesWouldPrune?: number;
  evidenceWouldPrune?: number;
  evidencePruned?: number;
  databasesVacuumed?: number;
  databaseBytesBefore?: number;
  databaseBytesAfter?: number;
  logsArchived?: number;
  logsWouldArchive?: number;
  logsRotated?: number;
  approvalLogsArchived?: number;
  approvalLogsWouldArchive?: number;
  approvalWorktreesArchived?: number;
  approvalWorktreesWouldArchive?: number;
  approvalFreedBytes?: number;
  approvalWouldFreeBytes?: number;
  errors?: string[];
  governance?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface RetentionRunResponse {
  ok?: boolean;
  report: RetentionRunReport;
  error?: string;
  code?: string;
}

export interface RetentionStatusResponse {
  ok?: boolean;
  retention: Record<string, unknown>;
  error?: string;
  code?: string;
}

export interface QuickAskAgentSessionRequest {
  question: string;
  providerId?: string;
  model?: string;
  budgetTokens?: number;
}

export interface QuickAskAgentSessionPack {
  estimatedTokens: number;
  eventCount: number;
}

export interface QuickAskAgentSessionResponse {
  ok?: boolean;
  answer: string;
  model: string;
  provider: string;
  tokensIn: number;
  tokensOut: number;
  durationMs: number;
  pack: QuickAskAgentSessionPack;
}

export interface AgentSessionHandoffCounts {
  userMessages: number;
  assistantMessages: number;
  toolResults: number;
}

export interface AgentSessionHandoff {
  text: string;
  estimatedTokens: number;
  budgetTokens: number;
  included: AgentSessionHandoffCounts;
  omitted: AgentSessionHandoffCounts;
  sourceSeq: { from: number; to: number };
}

export interface AgentSessionHandoffResponse {
  ok?: boolean;
  handoff: AgentSessionHandoff;
}

export type WorkbenchWorktreeStatus = 'working' | 'blocked' | 'review' | 'done' | 'failed' | 'idle';

export interface WorkbenchWorktreePrChecks {
  total?: number;
  passing?: number;
  failing?: number;
  pending?: number;
  skipped?: number;
}

export interface WorkbenchWorktreePr {
  url?: string;
  state?: string;
  mergeable?: string;
  reviewDecision?: string;
  checks?: WorkbenchWorktreePrChecks | null;
  failingChecks?: { name?: string; status?: string; conclusion?: string }[];
  watchId?: string;
  updatedAt?: string;
}

export interface WorkbenchWorktreeCard {
  id: string;
  codeRunId: string;
  runId?: string;
  dispatchId?: string;
  taskId?: string;
  workspaceId: string;
  workspaceName?: string;
  title: string;
  branch?: string;
  worktree?: string;
  agentName?: string;
  agentKind?: string;
  model?: string;
  status: WorkbenchWorktreeStatus;
  statusReason?: string;
  prUrl?: string;
  pr?: WorkbenchWorktreePr | null;
  commentsCount?: number;
  sessionId?: string;
  createdAt?: string;
  updatedAt?: string;
  endedAt?: string;
}

export interface WorkbenchWorktreesResponse {
  ok?: boolean;
  cards: WorkbenchWorktreeCard[];
  count: number;
  total?: number;
  hasMore?: boolean;
  generatedAt?: string;
}

export interface WorktreeCleanupRequest {
  dryRun?: boolean;
  keepDays?: number;
  workspaceId?: string;
}

export interface WorktreeCleanupPlan {
  inspected: number;
  unknown: number;
  releaseWorktrees: number;
  alreadyReleasedWorktrees: number;
  retainWorktrees: number;
  retainWorktreeReasons: Record<string, number>;
  deleteBranches: number;
  retainBranches: number;
  retainBranchReasons: Record<string, number>;
  absentBranches: number;
  reclaimableBytes?: number;
}

export interface WorktreeCleanupResponse {
  ok: boolean;
  dryRun: boolean;
  keepDays: number;
  workspaceId?: string;
  scanned: number;
  eligible: number;
  keptActive: number;
  keptActiveByStatus?: Record<string, number>;
  keptRecent: number;
  alreadyClean?: number;
  byStatus?: Record<string, number>;
  released: number;
  alreadyReleased: number;
  retained: number;
  retainReasons?: Record<string, number>;
  branchesDeleted: number;
  branchesRetained: number;
  branchesAbsent: number;
  branchRetainReasons?: Record<string, number>;
  errors: number;
  errorSamples?: string[];
  plan?: WorktreeCleanupPlan;
}

export interface WorkbenchRaceAgentInput {
  agentKind: string;
  model?: string;
  effort?: string;
  permissionMode?: string;
}

export interface WorkbenchRaceRequest {
  workspaceId: string;
  prompt: string;
  agents: WorkbenchRaceAgentInput[];
  baseBranch?: string;
  permissionMode?: string;
}

export interface WorkbenchRaceItem {
  agentKind?: string;
  agentName?: string;
  status?: string;
  taskId?: string;
  dispatchId?: string;
  codeRunId?: string;
  error?: string;
}

export interface WorkbenchRaceResponse {
  ok?: boolean;
  run?: { id?: string; objective?: string; status?: string; workspaceId?: string };
  items: WorkbenchRaceItem[];
  count: number;
}

export type NeedsYouKind =
  | 'permission'
  | 'gate'
  | 'dispatch_failed'
  | 'dispatch_waiting'
  | 'workflow_ask'
  | 'external_result'
  | 'rework_exhausted';

export type NeedsYouSource =
  'main_session' | 'orchestration' | 'workflows' | 'external_agents' | 'rework';

export interface NeedsYouAction {
  id: string;
  label: string;
}

export interface NeedsYouDeepLink {
  view: 'main' | 'worktrees' | 'workflows' | 'external';
  [key: string]: string | undefined;
}

export interface NeedsYouItem {
  id: string;
  kind: NeedsYouKind;
  source: NeedsYouSource;
  workspaceId?: string;
  title: string;
  detail?: string;
  createdAt?: string;
  actions?: NeedsYouAction[];
  risk?: string;
  options?: string[];
  deepLink?: NeedsYouDeepLink;
}

export interface NeedsYouCounts {
  total: number;
  byKind: Partial<Record<NeedsYouKind, number>>;
}

export interface NeedsYouResponse {
  ok?: boolean;
  items: NeedsYouItem[];
  counts: NeedsYouCounts;
  generatedAt?: string;
}

export type SessionAnnotationStatus = 'open' | 'sent' | 'resolved';

export interface SessionAnnotation {
  id: string;
  file: string;
  line: number;
  lineEnd: number;
  lineContent: string;
  body: string;
  status: SessionAnnotationStatus;
  createdAt: string;
  sentAt: string;
  requestId: string;
}

export interface SessionAnnotationCounts {
  total: number;
  open: number;
  sent: number;
  resolved: number;
}

export interface SessionAnnotationsResponse {
  ok?: boolean;
  annotations: SessionAnnotation[];
  counts?: SessionAnnotationCounts;
}

export interface CreateSessionAnnotationInput {
  file: string;
  line: number;
  lineEnd?: number;
  lineContent?: string;
  body: string;
}

export interface SessionAnnotationResponse {
  ok?: boolean;
  annotation: SessionAnnotation;
}

export interface DeleteSessionAnnotationResponse {
  ok?: boolean;
  deleted: string;
}

export interface SendSessionAnnotationsResponse {
  ok?: boolean;
  sentAt?: string;
  requestId?: string;
  annotations?: SessionAnnotation[];
  counts?: SessionAnnotationCounts;
}

export interface DeliveryDiff {
  scope: string;
  files: string[];
  filesChanged: number;
  additions: number;
  deletions: number;
  truncated: boolean;
}

export interface DeliveryPrWatch {
  id: string;
  prUrl: string;
  enabled: boolean;
  lastActionAt: string;
  lastActionInfo: Record<string, unknown>;
  lastError: string;
}

export interface DeliveryFinding {
  severity: string;
  file: string;
  line: number;
  body: string;
}

export interface DeliveryVerdict {
  id: string;
  verdict: string;
  summary: string;
  findings: DeliveryFinding[];
  provider: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  createdAt: string;
}

export interface DeliveryReworkHistoryEntry {
  fingerprint?: string;
  at?: string;
  reason?: string;
  verdictId?: string;
  fromCodeRunId?: string;
  newCodeRunId?: string;
  tokensIn?: number;
  tokensOut?: number;
  error?: string;
  [key: string]: unknown;
}

export interface DeliveryRework {
  attempts: number;
  max: number;
  history: DeliveryReworkHistoryEntry[];
  budgetTokens?: number;
  spentTokens?: number;
  escalated?: boolean;
  escalatedAt?: string;
  maxAttempts?: number;
  verdicts?: DeliveryVerdict[];
}

export interface DeliveryData {
  target: {
    codeRunId: string;
    workspaceId: string;
    title: string;
    agentKind: string;
    model: string;
    status: string;
    branch: string;
    worktree: string;
    createdAt: string;
    endedAt: string;
    mainSessionId: string;
  };
  diff: DeliveryDiff;
  checks: {
    commit: string;
    pushedAt: string;
    pushedRemote: string;
    prUrl: string;
    prWatch: DeliveryPrWatch | null;
    tests: {
      command: string;
      outputTail: string;
    };
  };
  comments: {
    total: number;
    open: number;
    sent: number;
  };
  annotations: {
    count: number;
  };
  verdicts: DeliveryVerdict[];
  rework: DeliveryRework;
  evidence: {
    id: string;
    label: string;
    value: string;
  }[];
  actions: {
    id: string;
    label: string;
    url?: string;
  }[];
}

export interface WorkbenchDeliveryResponse {
  ok?: boolean;
  delivery?: DeliveryData | null;
}

export interface ReviewDeliveryRequest {
  codeRunId: string;
  providerId?: string;
  model?: string;
}

export interface ReviewDeliveryResponse {
  ok?: boolean;
  verdict?: DeliveryVerdict;
  rework?: DeliveryRework;
}

export interface ReworkDeliveryRequest {
  codeRunId: string;
  feedback?: string;
  verdictId?: string;
  source?: string;
}

export interface ReworkDeliveryResponse {
  ok?: boolean;
  attempt?: number;
  codeRunId?: string;
  rework?: DeliveryRework;
}

export interface ExternalServerStatus {
  running: boolean;
  host?: string;
  port?: number;
  baseUrl?: string;
  directBaseUrl?: string;
}

export interface ExternalTunnelStatus {
  running: boolean;
  url: string;
  port: number;
  pid?: number;
  startedAt?: string;
  binary?: string;
  available: boolean;
  provider?: string;
}

export interface ExternalA2AInfo {
  enabled: boolean;
  key: string;
  cardUrl: string;
  endpointUrl: string;
}

export interface ExternalAgentInvite {
  id: string;
  status: 'pending' | 'claimed' | 'expired' | 'revoked';
  createdAt: string;
  expiresAt: string;
  usedAt?: string;
  agentId?: string;
  revokedAt?: string;
  code?: string;
}

export interface ExternalAgentInfo {
  id: string;
  name: string;
  note?: string;
  status: 'online' | 'offline';
  capabilities?: string[];
  lastSeenAt?: string;
  createdAt?: string;
  pendingTasks?: number;
}

export interface ExternalAgentResult {
  ok: boolean;
  output: string;
  exitCode?: number;
  durationMs?: number;
}

export interface ExternalAgentTask {
  id: string;
  agentId: string;
  title: string;
  prompt: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  createdAt: string;
  claimedAt?: string;
  completedAt?: string;
  result?: ExternalAgentResult | null;
  acknowledgedAt?: string;
}

export interface ExternalAgentsStatusResponse {
  ok?: boolean;
  server: ExternalServerStatus;
  agents: ExternalAgentInfo[];
  invites: ExternalAgentInvite[];
  tasks: ExternalAgentTask[];
  tunnel?: ExternalTunnelStatus;
  a2a?: ExternalA2AInfo;
}

export interface ExternalTunnelResponse {
  ok: boolean;
  tunnel: ExternalTunnelStatus;
  baseUrl?: string;
  a2a?: ExternalA2AInfo;
}

export interface ExternalAgentInviteResponse {
  ok?: boolean;
  invite: ExternalAgentInvite;
  baseUrl: string;
  instruction: string;
}

export interface ExternalAgentInviteActionResponse {
  ok?: boolean;
  invite: ExternalAgentInvite;
}

export interface ExternalAgentRemoveResponse {
  ok?: boolean;
  removed: string;
}

export interface ExternalAgentTaskResponse {
  ok?: boolean;
  task: ExternalAgentTask;
}

export interface ExternalAgentTasksResponse {
  ok?: boolean;
  tasks: ExternalAgentTask[];
}

export interface DispatchExternalAgentTaskInput {
  agentId: string;
  title?: string;
  prompt: string;
}

// ---------------------------------------------------------------- AI 同事 (v1.99)

export interface BotTemplate {
  id: string;
  name: string;
  description: string;
  purpose: string;
  soul: string;
}

export interface Bot {
  id: string;
  name: string;
  avatar: string;
  purpose: string;
  templateId: string;
  workspaceId: string;
  agentKind: 'claude' | 'codex' | 'gemini' | string;
  model: string;
  permissionMode: 'supervised' | 'auto-edits' | 'auto' | string;
  automationIds: string[];
  soul: string;
  memory: string;
  soulFile: string;
  memoryFile: string;
  enabled: boolean;
  disabledAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface BotInput {
  name: string;
  avatar?: string;
  purpose: string;
  templateId?: string;
  workspaceId?: string;
  agentKind?: string;
  model?: string;
  permissionMode?: string;
  soul?: string;
}

export interface BotMemoryInput {
  mode: 'append' | 'overwrite';
  content: string;
}

export interface BotRun {
  id: string;
  automationId: string;
  automationName: string;
  trigger: string;
  status: string;
  actionType: string;
  result: unknown;
  error: string;
  createdAt: string;
  finishedAt: string;
}

export interface BotsListResponse {
  ok?: boolean;
  bots: Bot[];
  templates: BotTemplate[];
  count?: number;
}

export interface BotResponse {
  ok?: boolean;
  bot: Bot;
}

export interface BotDeleteResponse {
  ok?: boolean;
  deleted: string;
}

export interface BotRunsResponse {
  ok?: boolean;
  runs: BotRun[];
  count?: number;
}
