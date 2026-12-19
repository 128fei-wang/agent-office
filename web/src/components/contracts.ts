import type {
  AgentOption,
  Gate,
  MessagePriority,
  PermissionMode,
  ProviderInfo,
  RemoteHost,
  RunSummary,
  Transcript,
  Workspace
} from '../api/types';
import type { RunStreamStatus } from '../utils/eventStream';

export interface ComposerSendInput {
  text: string;
  target?: string;
  route?: string;
  mode?: 'queue' | 'immediate' | 'interrupt';
  priority?: MessagePriority;
  threadId?: string;
  parentMessageId?: string;
  providerId?: string;
  model?: string;
  effort?: string;
  requestId?: string;
}

export interface ComposerPrefill {
  id?: string;
  threadId?: string;
  parentMessageId?: string;
  text?: string;
  priority?: MessagePriority;
  target?: string;
  nonce: number;
}

export interface MailboxReplyPrefill {
  threadId?: string;
  parentMessageId?: string;
  target?: string;
  priority?: MessagePriority;
  text?: string;
}

export interface CreateRunInput {
  objective: string;
  workspaceId: string;
  coordinatorAgent?: string;
  coordinatorCmd?: string;
  workerCmd?: string;
  agentCmd?: string;
  agentName?: string;
  concurrency?: number;
  permissionMode?: PermissionMode;
  testCommand?: string;
  allowedPaths?: string[];
  coordinatorProviderId?: string;
  coordinatorModel?: string;
  coordinatorEffort?: string;
  providerId?: string;
  model?: string;
  effort?: string;
  hostId?: string;
  environment?: string;
  transport?: string;
  mainSessionId?: string;
}

export interface SidebarProps {
  runs: RunSummary[];
  selectedRunId: string;
  loading: boolean;
  onSelectRun: (runId: string) => void;
  onNewRun: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export interface HeaderProps {
  run: RunSummary | null;
  transcript: Transcript | null;
  loading: boolean;
  onToggleSidebar: () => void;
  onNewRun: () => void;
  onRefresh: () => void;
  onOpenRemote?: () => void;
  onOpenMailbox?: () => void;
  onOpenInspector?: () => void;
  onOpenNeedsYou?: () => void;
  onOpenCommandPalette?: () => void;
  onOpenHealth?: () => void;
  onOpenMultiRepo?: () => void;
  onOpenWorkflows?: () => void;
  onOpenTimeline?: () => void;
  onOpenEcosystem?: () => void;
  onRemoveRun?: () => void;
  needsYouCount?: number;
  onTogglePause?: () => void;
  pauseBusy?: boolean;
  unreadCount?: number;
}

export interface StatusBarProps {
  run: RunSummary | null;
  transcript: Transcript | null;
  error: string;
}

export interface SessionStreamProps {
  transcript: Transcript | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
  onResolveGate: (gateId: string, resolution: string) => Promise<void>;
}

export interface ComposerProps {
  transcript: Transcript | null;
  sending: boolean;
  error: string;
  notice: string;
  onSend: (input: ComposerSendInput) => Promise<void>;
  prefill?: ComposerPrefill | null;
  onClearPrefill?: () => void;
}

export interface InspectorProps {
  transcript: Transcript | null;
}

export interface NewRunModalProps {
  open: boolean;
  workspaces: Workspace[];
  agents: AgentOption[];
  providers: ProviderInfo[];
  hosts?: RemoteHost[];
  creating: boolean;
  error: string;
  defaults?: { workspaceId?: string; mainSessionId?: string };
  onClose: () => void;
  onCreate: (input: CreateRunInput) => Promise<void>;
}

export interface GateCardProps {
  gate: Gate;
  busy?: boolean;
  error?: string;
  onResolve: (gateId: string, resolution: string) => Promise<void> | void;
}

export interface QueuePanelProps {
  transcript: Transcript | null;
}

export interface RemoteHostsModalProps {
  open: boolean;
  workspaces: Workspace[];
  onClose: () => void;
}

export interface MailboxModalProps {
  open: boolean;
  runs: RunSummary[];
  selectedRunId: string;
  onSelectRun: (runId: string) => void;
  onClose: () => void;
  onReply?: (prefill: MailboxReplyPrefill) => void;
}

export interface LiveWorkspaceBandProps {
  run: RunSummary | null;
  transcript: Transcript | null;
  streamStatus: RunStreamStatus;
  lastUpdatedAt: number;
  error?: string;
}
