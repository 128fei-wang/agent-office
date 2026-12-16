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
  kind?: string;
  status?: string;
  transport?: string;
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
