import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api/client';
import type {
  ExternalA2AInfo,
  ExternalAgentInfo,
  ExternalAgentInvite,
  ExternalAgentTask,
  ExternalServerStatus,
  ExternalTunnelStatus,
  Transcript,
  WorkbenchWorktreeCard,
  WorkflowAsk
} from './api/types';
import type { ExternalTaskDraft } from './components/external/externalAgentsUtils';
import type { BotEditorComponentProps, BotRecord } from './components/bots/botsUtils';
import { buildBotIntroMessage } from './components/bots/botsUtils';
import type { CommandAction } from './components/commandpalette/CommandPalette';
import { buildNavigationCommands } from './components/commandpalette/navigationCommands';
import { buildSessionCommands } from './components/commandpalette/sessionCommands';
import { Composer } from './components/composer/Composer';
import type {
  ComposerPrefill,
  ComposerSendInput,
  CreateRunInput,
  MailboxReplyPrefill
} from './components/contracts';
import { normalizeHealthReport, type HealthReport } from './components/health/healthUtils';
import { Inspector, type InspectorFocusRequest } from './components/inspector/Inspector';
import { LazyModalBoundary } from './components/lazy/LazyModalBoundary';
import { LiveWorkspaceBand } from './components/live/LiveWorkspaceBand';
import { Modal } from './components/modal/Modal';
import {
  latestVerdict,
  normalizeDelivery,
  type DeliveryData
} from './components/worktrees/deliveryUtils';
import { useMainSessionActivityStore } from './components/mainsession/mainSessionActivityStore';
import { WorkspaceNav, type WorkspaceView } from './components/shell/WorkspaceNav';
import { ShortcutsHelpModal } from './components/shell/ShortcutsHelpModal';
import { isEditableTarget, matchChordView, matchPanelChord } from './components/shell/shortcuts';
import { NextActionCenter } from './components/shell/NextActionCenter';
import { GlobalFeedback } from './components/shell/GlobalFeedback';
import { collectAttention, countAttention } from './components/needsyou/attention';
import {
  normalizeNeedsYouResponse,
  type NeedsYouItem,
  type NeedsYouResponse
} from './components/needsyou/needsYouCenterUtils';
import { QueuePanel } from './components/queue/QueuePanel';
import { SessionStream } from './components/stream/SessionStream';
import { WorkspaceHeader } from './components/shell/WorkspaceHeader';
import { StatusBar } from './components/shell/StatusBar';
import { useThemeController } from './components/shell/useThemeController';
import { WorkspaceSidebar } from './components/sidebar/WorkspaceSidebar';
import { useWorkspaceStore } from './store/workspaceStore';
import { formatDocumentTitle } from './utils/documentTitle';
import { RunUpdateStream, type RunStreamStatus } from './utils/eventStream';
import { errorMessage } from './utils/format';
import {
  collectAllLocalNotificationCandidates,
  collectNeedsYouNotificationCandidates,
  dispatchLocalNotifications,
  getBrowserNotificationApi,
  getNotificationPermission,
  loadNeedsYouMuted,
  loadNeedsYouSeenIds,
  loadNotificationEnabled,
  loadSeenNotificationKeys,
  MAX_NEEDS_YOU_SEEN_IDS,
  requestNotificationPermission,
  saveNeedsYouMuted,
  saveNeedsYouSeenIds,
  saveNotificationEnabled,
  saveSeenNotificationKeys,
  type LocalNotificationPermission
} from './utils/notifications';
import { hasOpenPollingModal, isRunPollingActive, PollScheduler } from './utils/polling';
import { loadViewPreference, saveViewPreference } from './utils/viewPreference';

const NEEDS_YOU_POLL_INTERVAL_MS = 10_000;
const EXTERNAL_AGENTS_POLL_INTERVAL_MS = 2_000;

function mergeNeedsYouSeenIds(current: readonly string[], incoming: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const raw of current) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (id) seen.add(id);
  }
  for (const raw of incoming) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (id) seen.add(id);
  }
  return Array.from(seen).slice(-MAX_NEEDS_YOU_SEEN_IDS);
}

const ACTIVE_REMOVE_COORDINATOR_STATUSES = new Set(['working', 'waking']);
const ACTIVE_REMOVE_DISPATCH_STATUSES = new Set(['queued', 'starting', 'running', 'dispatched']);
const INACTIVE_REMOVE_CODE_RUN_STATUSES = new Set([
  'done',
  'completed',
  'failed',
  'stopped',
  'waiting_approval',
  'cancelled',
  'canceled'
]);

const LazyNewRunModal = lazy(() =>
  import('./components/newrun/NewRunModal').then((module) => ({ default: module.NewRunModal }))
);
const LazyRemoteHostsModal = lazy(() =>
  import('./components/remote/RemoteHostsModal').then((module) => ({
    default: module.RemoteHostsModal
  }))
);
const LazyMultiRepoModal = lazy(() =>
  import('./components/multirepo/MultiRepoModal').then((module) => ({
    default: module.MultiRepoModal
  }))
);
const LazyMailboxModal = lazy(() =>
  import('./components/mailbox/MailboxModal').then((module) => ({ default: module.MailboxModal }))
);
const LazyNeedsYouInbox = lazy(() =>
  import('./components/needsyou/NeedsYouInbox').then((module) => ({
    default: module.NeedsYouInbox
  }))
);
const LazyExternalAgentsPanel = lazy(() =>
  import('./components/external/ExternalAgentsPanel').then((module) => ({
    default: module.ExternalAgentsPanel
  }))
);
const LazyCommandPalette = lazy(() =>
  import('./components/commandpalette/CommandPalette').then((module) => ({
    default: module.CommandPalette
  }))
);
const LazyRemoveRunDialog = lazy(() =>
  import('./components/runarchive/RemoveRunDialog').then((module) => ({
    default: module.RemoveRunDialog
  }))
);
const LazyHealthPanel = lazy(() =>
  import('./components/health/HealthPanel').then((module) => ({ default: module.HealthPanel }))
);
const LazyWorkflowsPanel = lazy(() =>
  import('./components/workflows/WorkflowsPanel').then((module) => ({
    default: module.WorkflowsPanel
  }))
);
const LazyWorkbenchModal = lazy(() =>
  import('./components/code/WorkbenchModal').then((module) => ({
    default: module.WorkbenchModal
  }))
);
const LazyIssuesPanel = lazy(() =>
  import('./components/issues/IssuesPanel').then((module) => ({
    default: module.IssuesPanel
  }))
);
const LazyTimelinePanel = lazy(() =>
  import('./components/timeline/TimelinePanel').then((module) => ({
    default: module.TimelinePanel
  }))
);
const LazyEcosystemPanel = lazy(() =>
  import('./components/ecosystem/EcosystemPanel').then((module) => ({
    default: module.EcosystemPanel
  }))
);
const LazyBotsBoard = lazy(() =>
  import('./components/bots/BotsBoard').then((module) => ({ default: module.BotsBoard }))
);
const LazyBotEditor = lazy(() =>
  import('./components/bots/BotEditor').then((module) => ({ default: module.BotEditor }))
);
const LazyAcceptanceReviewModal = lazy(() =>
  import('./components/review/AcceptanceReviewModal').then((module) => ({
    default: module.AcceptanceReviewModal
  }))
);
const LazyMainSessionView = lazy(() =>
  import('./components/mainsession/MainSessionView').then((module) => ({
    default: module.MainSessionView
  }))
);
const LazyWorktreeBoard = lazy(() =>
  import('./components/worktrees/WorktreeBoard').then((module) => ({
    default: module.WorktreeBoard
  }))
);
const LazyRaceLauncher = lazy(() =>
  import('./components/worktrees/RaceLauncher').then((module) => ({
    default: module.RaceLauncher
  }))
);
const LazyWorktreeDiffDrawer = lazy(() =>
  import('./components/worktrees/WorktreeDiffDrawer').then((module) => ({
    default: module.WorktreeDiffDrawer
  }))
);
const LazyDeliveryCard = lazy(() =>
  import('./components/worktrees/DeliveryCard').then((module) => ({
    default: module.DeliveryCard
  }))
);

function BotEditorSlot(props: BotEditorComponentProps) {
  return (
    <Suspense fallback={<div className="ao-bots-editor-loading">正在加载编辑器…</div>}>
      <LazyBotEditor {...props} />
    </Suspense>
  );
}

interface WorktreeDeliveryDialogProps {
  codeRunId: string;
  onClose: () => void;
}

function workbenchActionError(err: unknown, fallback: string): string {
  const source = err && typeof err === 'object' ? (err as { payload?: unknown }) : null;
  const payload = source?.payload;
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    const raw =
      typeof record.error === 'string'
        ? record.error.trim()
        : typeof record.message === 'string'
          ? record.message.trim()
          : '';
    if (raw) return raw;
  }
  const detail = errorMessage(err)
    .trim()
    .replace(/^[A-Za-z0-9_.-]+\s*\(\d{3}\)[：:]\s*/, '');
  if (!detail) return fallback;
  return /[\u3400-\u9fff]/.test(detail) ? detail : `${fallback}：${detail}`;
}

function WorktreeDeliveryDialog({ codeRunId, onClose }: WorktreeDeliveryDialogProps): JSX.Element {
  const mountedRef = useRef(true);
  const sequenceRef = useRef(0);
  const providers = useWorkspaceStore((s) => s.providers);
  const [delivery, setDelivery] = useState<DeliveryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const [reworking, setReworking] = useState(false);
  const [reworkError, setReworkError] = useState('');

  const configuredProviderId = useMemo(() => {
    const rows = Array.isArray(providers) ? providers : [];
    const match = rows.find(
      (provider) => Boolean(provider) && provider.configured === true && Boolean(provider.id)
    );
    return match ? String(match.id).trim() : '';
  }, [providers]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sequenceRef.current += 1;
    };
  }, []);

  useEffect(() => {
    setReviewing(false);
    setReviewError('');
    setReworking(false);
    setReworkError('');
  }, [codeRunId]);

  const loadDelivery = useCallback(async (): Promise<void> => {
    const token = ++sequenceRef.current;
    setLoading(true);
    setError('');
    try {
      const response = await api.getWorkbenchDelivery(codeRunId);
      if (!mountedRef.current || sequenceRef.current !== token) return;
      if (response?.ok === false) {
        throw new Error('加载交付卡失败，请重试');
      }
      setDelivery(normalizeDelivery(response?.delivery ?? response));
    } catch (err: unknown) {
      if (!mountedRef.current || sequenceRef.current !== token) return;
      const detail = errorMessage(err);
      setError(/[\u4e00-\u9fff]/.test(detail) ? detail : '加载交付卡失败，请重试');
    } finally {
      if (mountedRef.current && sequenceRef.current === token) setLoading(false);
    }
  }, [codeRunId]);

  useEffect(() => {
    void loadDelivery();
  }, [loadDelivery]);

  const handleReview = useCallback(
    async (providerId?: string): Promise<void> => {
      if (reviewing) return;
      setReviewing(true);
      setReviewError('');
      try {
        const chosen =
          typeof providerId === 'string' && providerId.trim()
            ? providerId.trim()
            : configuredProviderId;
        const body: { providerId?: string; model?: string } = {};
        if (chosen) body.providerId = chosen;
        const response = await api.reviewWorkbenchDelivery(codeRunId, body);
        if (!mountedRef.current) return;
        if (response?.ok === false) throw new Error('AI 审阅失败，请重试');
        await loadDelivery();
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        setReviewError(workbenchActionError(err, 'AI 审阅失败，请重试'));
      } finally {
        if (mountedRef.current) setReviewing(false);
      }
    },
    [codeRunId, configuredProviderId, loadDelivery, reviewing]
  );

  const handleRequestRework = useCallback(
    async (feedback?: string): Promise<void> => {
      if (reworking) return;
      setReworking(true);
      setReworkError('');
      try {
        const body: { feedback?: string; verdictId?: string } = {};
        if (typeof feedback === 'string' && feedback.trim()) body.feedback = feedback;
        const latest = latestVerdict(delivery?.verdicts ?? []);
        if (latest?.id) body.verdictId = latest.id;
        const response = await api.requestWorkbenchRework(codeRunId, body);
        if (!mountedRef.current) return;
        if (response?.ok === false) throw new Error('发回返工失败，请重试');
        await loadDelivery();
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        setReworkError(workbenchActionError(err, '发回返工失败，请重试'));
      } finally {
        if (mountedRef.current) setReworking(false);
      }
    },
    [codeRunId, delivery, loadDelivery, reworking]
  );

  return (
    <Modal
      open
      onClose={onClose}
      label="交付卡"
      dialogClassName="ao-modal--md"
      busy={loading}
      testId="worktree-delivery-modal"
    >
      <LazyDeliveryCard
        delivery={delivery}
        loading={loading}
        error={error}
        onRetry={() => {
          void loadDelivery();
        }}
        onClose={onClose}
        onReview={handleReview}
        onRequestRework={handleRequestRework}
        reviewing={reviewing}
        reworking={reworking}
        reviewError={reviewError}
        reworkError={reworkError}
      />
    </Modal>
  );
}

function legacyViewRequested(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('legacy') === '1' || params.get('view') === 'legacy';
  } catch {
    return false;
  }
}

function normalizeRunStatus(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toLowerCase();
}

function isRunActiveForRemoval(transcript: Transcript | null): boolean {
  if (!transcript) return false;
  if (
    ACTIVE_REMOVE_COORDINATOR_STATUSES.has(normalizeRunStatus(transcript.run?.coordinatorStatus))
  ) {
    return true;
  }

  const workers = Array.isArray(transcript.workers) ? transcript.workers : [];
  const dispatches = Array.isArray(transcript.dispatches) ? transcript.dispatches : [];
  const workerById = new Map(workers.map((worker) => [worker.id, worker]));
  const rows = dispatches.length ? dispatches : workers;
  return rows.some((row) => {
    const worker = row.id ? workerById.get(row.id) : undefined;
    if (row.observation?.waitingOnHuman || worker?.observation?.waitingOnHuman) return false;
    const codeRunStatus = normalizeRunStatus(worker?.codeRunStatus || row.codeRunStatus);
    if (INACTIVE_REMOVE_CODE_RUN_STATUSES.has(codeRunStatus)) return false;
    return ACTIVE_REMOVE_DISPATCH_STATUSES.has(normalizeRunStatus(worker?.status || row.status));
  });
}

export default function App() {
  const { preference: themePreference, resolvedTheme, cycleTheme } = useThemeController();
  const runs = useWorkspaceStore((s) => s.runs);
  const selectedRunId = useWorkspaceStore((s) => s.selectedRunId);
  const transcript = useWorkspaceStore((s) => s.transcript);
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  const agents = useWorkspaceStore((s) => s.agents);
  const providers = useWorkspaceStore((s) => s.providers);
  const hosts = useWorkspaceStore((s) => s.hosts);
  const loadingRuns = useWorkspaceStore((s) => s.loadingRuns);
  const loadingTranscript = useWorkspaceStore((s) => s.loadingTranscript);
  const error = useWorkspaceStore((s) => s.error);
  const sending = useWorkspaceStore((s) => s.sending);
  const composerError = useWorkspaceStore((s) => s.composerError);
  const composerNotice = useWorkspaceStore((s) => s.composerNotice);
  const creating = useWorkspaceStore((s) => s.creating);
  const createError = useWorkspaceStore((s) => s.createError);
  const unreadCount = useWorkspaceStore((s) => s.unreadCount);
  const currentBridgeRunId = useWorkspaceStore((s) => s.currentBridgeRunId);
  const switchingPause = useWorkspaceStore((s) => s.switchingPause);
  const pausingRunId = useWorkspaceStore((s) => s.pausingRunId);
  const removingRunId = useWorkspaceStore((s) => s.removingRunId);
  const lastUpdatedAt = useWorkspaceStore((s) => s.lastUpdatedAt);
  const acceptingTaskId = useWorkspaceStore((s) => s.acceptingTaskId);
  const acceptTaskError = useWorkspaceStore((s) => s.acceptTaskError);
  const acceptTaskResults = useWorkspaceStore((s) => s.acceptTaskResults);
  const lastAcceptTaskId = useWorkspaceStore((s) => s.lastAcceptTaskId);
  const mainSessions = useMainSessionActivityStore((s) => s.sessions);
  const sessionEvents = useMainSessionActivityStore((s) => s.eventsBySession);
  const selectedSessionId = useMainSessionActivityStore((s) => s.selectedSessionId);
  const setSelectedSessionId = useMainSessionActivityStore((s) => s.setSelectedSessionId);

  const init = useWorkspaceStore((s) => s.init);
  const refreshAll = useWorkspaceStore((s) => s.refreshAll);
  const refreshHosts = useWorkspaceStore((s) => s.refreshHosts);
  const refreshTranscript = useWorkspaceStore((s) => s.refreshTranscript);
  const selectRun = useWorkspaceStore((s) => s.selectRun);
  const sendMessage = useWorkspaceStore((s) => s.sendMessage);
  const resolveGate = useWorkspaceStore((s) => s.resolveGate);
  const retryDispatch = useWorkspaceStore((s) => s.retryDispatch);
  const stopDispatch = useWorkspaceStore((s) => s.stopDispatch);
  const createRun = useWorkspaceStore((s) => s.createRun);
  const removeRun = useWorkspaceStore((s) => s.removeRun);
  const toggleRunPaused = useWorkspaceStore((s) => s.toggleRunPaused);
  const clearCreateError = useWorkspaceStore((s) => s.clearCreateError);
  const acceptTask = useWorkspaceStore((s) => s.acceptTask);
  const clearAcceptFeedback = useWorkspaceStore((s) => s.clearAcceptFeedback);

  const [newRunOpen, setNewRunOpen] = useState(false);
  const [newRunDefaults, setNewRunDefaults] = useState<{
    workspaceId?: string;
    mainSessionId?: string;
  }>({});
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [multiRepoOpen, setMultiRepoOpen] = useState(false);
  const [mailboxOpen, setMailboxOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [mainSessionMode, setMainSessionMode] = useState(() => !legacyViewRequested());
  const [needsYouOpen, setNeedsYouOpen] = useState(false);
  const [needsYouMounted, setNeedsYouMounted] = useState(false);
  const [needsYouData, setNeedsYouData] = useState<NeedsYouResponse | null>(null);
  const [needsYouLoading, setNeedsYouLoading] = useState(false);
  const [needsYouError, setNeedsYouError] = useState('');
  const [needsYouSeenIds, setNeedsYouSeenIds] = useState<string[]>(() => loadNeedsYouSeenIds());
  const [needsYouMuted, setNeedsYouMuted] = useState<boolean>(() => loadNeedsYouMuted());
  const [externalAgentsOpen, setExternalAgentsOpen] = useState(false);
  const [externalAgentsStatus, setExternalAgentsStatus] = useState<ExternalServerStatus | null>(
    null
  );
  const [externalAgents, setExternalAgents] = useState<ExternalAgentInfo[]>([]);
  const [externalAgentInvites, setExternalAgentInvites] = useState<ExternalAgentInvite[]>([]);
  const [externalAgentTasks, setExternalAgentTasks] = useState<ExternalAgentTask[]>([]);
  const [externalAgentsInstruction, setExternalAgentsInstruction] = useState('');
  const [externalAgentsActiveInvite, setExternalAgentsActiveInvite] =
    useState<ExternalAgentInvite | null>(null);
  const [externalAgentsLoading, setExternalAgentsLoading] = useState(false);
  const [externalAgentsError, setExternalAgentsError] = useState('');
  const [externalAgentsBusy, setExternalAgentsBusy] = useState(false);
  const [externalAgentsTunnel, setExternalAgentsTunnel] = useState<ExternalTunnelStatus | null>(
    null
  );
  const [externalAgentsA2A, setExternalAgentsA2A] = useState<ExternalA2AInfo | null>(null);
  const [externalAgentsTunnelBusy, setExternalAgentsTunnelBusy] = useState(false);
  const [externalAgentsTunnelError, setExternalAgentsTunnelError] = useState('');
  const [workflowAsks, setWorkflowAsks] = useState<WorkflowAsk[]>([]);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [shortcutsHelpOpen, setShortcutsHelpOpen] = useState(false);
  const [initialWorkspaceView] = useState<WorkspaceView>(() =>
    legacyViewRequested() ? 'main' : loadViewPreference()
  );
  const [removeRunOpen, setRemoveRunOpen] = useState(false);
  const [removeRunTargetId, setRemoveRunTargetId] = useState('');
  const [removeRunError, setRemoveRunError] = useState('');
  const [healthOpen, setHealthOpen] = useState(false);
  const [workflowsOpen, setWorkflowsOpen] = useState(() => initialWorkspaceView === 'workflows');
  const [workbenchOpen, setWorkbenchOpen] = useState(false);
  const [workbenchCodeRunId, setWorkbenchCodeRunId] = useState('');
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(() => initialWorkspaceView === 'timeline');
  const [ecosystemOpen, setEcosystemOpen] = useState(() => initialWorkspaceView === 'ecosystem');
  const [botsOpen, setBotsOpen] = useState(() => initialWorkspaceView === 'bots');
  const [worktreesOpen, setWorktreesOpen] = useState(() => initialWorkspaceView === 'worktrees');
  const [raceOpen, setRaceOpen] = useState(false);
  const [worktreeDiffCard, setWorktreeDiffCard] = useState<WorkbenchWorktreeCard | null>(null);
  const [worktreeDeliveryCodeRunId, setWorktreeDeliveryCodeRunId] = useState<string | null>(null);
  const [worktreeRefreshKey, setWorktreeRefreshKey] = useState(0);
  const [mainSessionNonce, setMainSessionNonce] = useState(0);
  const [acceptanceOpen, setAcceptanceOpen] = useState(false);
  const [inspectorFocus, setInspectorFocus] = useState<InspectorFocusRequest | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [healthError, setHealthError] = useState('');
  const [healthReport, setHealthReport] = useState<HealthReport | null>(null);
  const healthRequestRef = useRef(0);
  const [composerPrefill, setComposerPrefill] = useState<ComposerPrefill | null>(null);
  const [streamStatus, setStreamStatus] = useState<RunStreamStatus>('stopped');
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    () => loadNotificationEnabled() && getNotificationPermission() === 'granted'
  );
  const [notificationPermission, setNotificationPermission] = useState<LocalNotificationPermission>(
    () => getNotificationPermission()
  );
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [notificationError, setNotificationError] = useState('');
  const [notificationVisibility, setNotificationVisibility] = useState(() =>
    typeof document === 'undefined' ? 'hidden' : document.visibilityState
  );
  const [windowFocused, setWindowFocused] = useState(() =>
    typeof document === 'undefined' ? false : document.hasFocus()
  );
  const notificationBusyRef = useRef(false);
  const seenNotificationKeysRef = useRef<Set<string>>(loadSeenNotificationKeys());
  const prefillNonceRef = useRef(0);
  const mainModeDecidedRef = useRef(legacyViewRequested());
  const chordPendingRef = useRef(false);
  const chordTimerRef = useRef<number | null>(null);
  const selectWorkspaceViewRef = useRef<(view: WorkspaceView) => void>(() => undefined);
  const needsYouInFlightRef = useRef(false);
  const needsYouPendingRefreshRef = useRef(false);
  const needsYouLoadedRef = useRef(false);
  const needsYouMountedRef = useRef(true);
  const refreshNeedsYouRef = useRef<() => Promise<void>>(async () => undefined);
  const externalAgentsInFlightRef = useRef(false);
  const externalAgentsPendingRefreshRef = useRef(false);
  const externalAgentsLoadedRef = useRef(false);
  const externalAgentsMountedRef = useRef(true);
  const externalAgentsBusyRef = useRef(false);
  const externalAgentsTunnelBusyRef = useRef(false);
  const refreshExternalAgentsRef = useRef<() => Promise<void>>(async () => undefined);

  const selectedRun = transcript?.run ?? runs.find((row) => row.id === selectedRunId) ?? null;
  const removeRunTarget =
    (selectedRun?.id === removeRunTargetId ? selectedRun : null) ??
    runs.find((row) => row.id === removeRunTargetId) ??
    null;
  const removeRunBusy = removeRunOpen && removingRunId === removeRunTargetId;
  const removeRunActive = useMemo(
    () =>
      Boolean(
        removeRunTargetId &&
        transcript?.run?.id === removeRunTargetId &&
        isRunActiveForRemoval(transcript)
      ),
    [removeRunTargetId, transcript]
  );
  const attention = useMemo(() => collectAttention(transcript), [transcript]);
  const unifiedNeedsYou = useMemo(
    () => (needsYouData && !needsYouError ? needsYouData : null),
    [needsYouData, needsYouError]
  );
  const needsYouCount = unifiedNeedsYou ? unifiedNeedsYou.counts.total : countAttention(attention);

  useEffect(() => {
    document.title = formatDocumentTitle({
      pendingNeedsYou: needsYouCount,
      running: selectedRun?.status === 'running'
    });
  }, [needsYouCount, selectedRun]);

  const notificationBackgrounded = notificationVisibility === 'hidden' || !windowFocused;
  const modalOpen =
    removeRunOpen ||
    healthOpen ||
    workflowsOpen ||
    workbenchOpen ||
    issuesOpen ||
    timelineOpen ||
    ecosystemOpen ||
    botsOpen ||
    worktreesOpen ||
    shortcutsHelpOpen ||
    acceptanceOpen ||
    multiRepoOpen ||
    externalAgentsOpen ||
    hasOpenPollingModal({
      newRunOpen,
      remoteOpen,
      mailboxOpen,
      inspectorOpen,
      needsYouOpen,
      commandPaletteOpen
    });
  const runActive = isRunPollingActive(selectedRun);
  const selectedRunExists = Boolean(selectedRunId && runs.some((row) => row.id === selectedRunId));
  const modalOpenRef = useRef(modalOpen);
  const runActiveRef = useRef(runActive);
  const schedulerRef = useRef<PollScheduler | null>(null);
  const runStreamRef = useRef<RunUpdateStream | null>(null);
  const previousModalOpenRef = useRef(modalOpen);
  const previousPollRunRef = useRef({ selectedRunId, runActive });

  modalOpenRef.current = modalOpen;
  runActiveRef.current = runActive;

  useEffect(() => {
    void init();
  }, [init]);

  refreshNeedsYouRef.current = async () => {
    if (needsYouInFlightRef.current) {
      needsYouPendingRefreshRef.current = true;
      return;
    }
    needsYouInFlightRef.current = true;
    if (!needsYouLoadedRef.current) setNeedsYouLoading(true);
    try {
      const response = await api.getNeedsYou();
      if (!needsYouMountedRef.current) return;
      const normalized = normalizeNeedsYouResponse(response);
      needsYouLoadedRef.current = true;
      setNeedsYouData(normalized);
      setNeedsYouError('');
    } catch (err) {
      if (!needsYouMountedRef.current) return;
      const detail = errorMessage(err).trim();
      setNeedsYouError(detail || '加载需要你处理的事项失败');
    } finally {
      needsYouInFlightRef.current = false;
      if (needsYouMountedRef.current) setNeedsYouLoading(false);
      if (needsYouPendingRefreshRef.current) {
        needsYouPendingRefreshRef.current = false;
        void refreshNeedsYouRef.current();
      }
    }
  };
  const refreshNeedsYou = useCallback(() => refreshNeedsYouRef.current(), []);

  useEffect(() => {
    needsYouMountedRef.current = true;
    return () => {
      needsYouMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    // 经典工作台（?legacy=1）保留旧 transcript 收件箱与旧计数，避免破坏旧入口与旧 E2E；
    // 默认工作台统一接入 /extensions/needs-you。
    if (legacyViewRequested()) return;
    void refreshNeedsYou();
    const timer = window.setInterval(() => {
      void refreshNeedsYou();
    }, NEEDS_YOU_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [refreshNeedsYou]);

  refreshExternalAgentsRef.current = async () => {
    if (externalAgentsInFlightRef.current) {
      externalAgentsPendingRefreshRef.current = true;
      return;
    }
    externalAgentsInFlightRef.current = true;
    if (!externalAgentsLoadedRef.current) setExternalAgentsLoading(true);
    try {
      const response = await api.getExternalAgentsStatus();
      if (!externalAgentsMountedRef.current) return;
      externalAgentsLoadedRef.current = true;
      setExternalAgentsStatus(response?.server ?? null);
      setExternalAgentsTunnel(response?.tunnel ?? null);
      setExternalAgentsA2A(response?.a2a ?? null);
      setExternalAgents(Array.isArray(response?.agents) ? response.agents : []);
      const nextInvites = Array.isArray(response?.invites) ? response.invites : [];
      setExternalAgentInvites(nextInvites);
      setExternalAgentTasks(Array.isArray(response?.tasks) ? response.tasks : []);
      setExternalAgentsActiveInvite((current) => {
        if (!current) return current;
        const matched = nextInvites.find((item) => item.id === current.id);
        return matched ? { ...current, ...matched } : current;
      });
      setExternalAgentsError('');
    } catch (err) {
      if (!externalAgentsMountedRef.current) return;
      const detail = errorMessage(err).trim();
      setExternalAgentsError(detail || '加载外部 Agent 失败');
    } finally {
      externalAgentsInFlightRef.current = false;
      if (externalAgentsMountedRef.current) setExternalAgentsLoading(false);
      if (externalAgentsPendingRefreshRef.current) {
        externalAgentsPendingRefreshRef.current = false;
        void refreshExternalAgentsRef.current();
      }
    }
  };
  const refreshExternalAgents = useCallback(() => refreshExternalAgentsRef.current(), []);

  useEffect(() => {
    externalAgentsMountedRef.current = true;
    return () => {
      externalAgentsMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!externalAgentsOpen) return;
    const timer = window.setInterval(() => {
      void refreshExternalAgents();
    }, EXTERNAL_AGENTS_POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [externalAgentsOpen, refreshExternalAgents]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    function handleVisibilityChange() {
      setNotificationVisibility(document.visibilityState);
      setNotificationPermission(getNotificationPermission());
      setWindowFocused(document.hasFocus());
    }
    function handleFocus() {
      setWindowFocused(true);
    }
    function handleBlur() {
      setWindowFocused(false);
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('blur', handleBlur);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  useEffect(() => {
    if (
      !notificationsEnabled ||
      notificationPermission !== 'granted' ||
      !notificationBackgrounded ||
      needsYouMuted ||
      unifiedNeedsYou
    ) {
      return;
    }
    if (!transcript && mainSessions.length === 0 && !selectedSessionId) return;
    const candidates = collectAllLocalNotificationCandidates({
      transcript,
      mainSessions,
      sessionEvents,
      maxCandidates: 5
    });
    if (!candidates.length) return;
    const result = dispatchLocalNotifications(candidates, {
      enabled: notificationsEnabled,
      permission: notificationPermission,
      visibilityState: notificationVisibility,
      background: {
        hidden: notificationVisibility === 'hidden',
        hasFocus: windowFocused,
        muted: needsYouMuted
      },
      seenKeys: seenNotificationKeysRef.current,
      notificationApi: getBrowserNotificationApi(),
      onClick: (candidate) => {
        const targetSessionId = candidate.sessionId?.trim();
        if (!targetSessionId) return;
        window.location.href = `/?view=main&session=${encodeURIComponent(targetSessionId)}`;
      }
    });
    if (result.delivered.length) {
      seenNotificationKeysRef.current = new Set(result.seenKeys);
      saveSeenNotificationKeys(seenNotificationKeysRef.current);
    }
  }, [
    transcript,
    mainSessions,
    sessionEvents,
    selectedSessionId,
    notificationsEnabled,
    notificationPermission,
    notificationVisibility,
    windowFocused,
    notificationBackgrounded,
    needsYouMuted,
    unifiedNeedsYou
  ]);

  useEffect(() => {
    if (!unifiedNeedsYou || !unifiedNeedsYou.items.length) return;
    if (!notificationsEnabled || notificationPermission !== 'granted') return;
    if (needsYouMuted || !notificationBackgrounded) return;
    const seen = new Set<string>(seenNotificationKeysRef.current);
    for (const id of needsYouSeenIds) seen.add(id);
    const candidates = collectNeedsYouNotificationCandidates(unifiedNeedsYou.items, seen, {
      maxCandidates: 5
    });
    if (!candidates.length) return;
    const result = dispatchLocalNotifications(candidates, {
      enabled: notificationsEnabled,
      permission: notificationPermission,
      visibilityState: notificationVisibility,
      background: {
        hidden: notificationVisibility === 'hidden',
        hasFocus: windowFocused,
        muted: needsYouMuted
      },
      seenKeys: seenNotificationKeysRef.current,
      notificationApi: getBrowserNotificationApi(),
      maxDeliveries: 5,
      onClick: () => {
        setNeedsYouMounted(true);
        setNeedsYouOpen(true);
      }
    });
    if (result.delivered.length) {
      seenNotificationKeysRef.current = new Set(result.seenKeys);
      saveSeenNotificationKeys(seenNotificationKeysRef.current);
    }
  }, [
    unifiedNeedsYou,
    needsYouSeenIds,
    needsYouMuted,
    notificationsEnabled,
    notificationPermission,
    notificationVisibility,
    windowFocused,
    notificationBackgrounded
  ]);

  useEffect(() => {
    const scheduler = new PollScheduler({
      refresh: () => refreshAll({ silent: true }),
      getContext: () => ({
        hidden: typeof document !== 'undefined' && document.visibilityState === 'hidden',
        modalOpen: modalOpenRef.current,
        runActive: runActiveRef.current
      })
    });
    schedulerRef.current = scheduler;
    scheduler.start();

    const handleVisibilityChange = () => {
      if (typeof document === 'undefined') return;
      if (document.visibilityState === 'hidden') {
        runStreamRef.current?.stop();
        scheduler.notify();
      } else {
        runStreamRef.current?.start();
        void scheduler.refreshNow();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
      scheduler.stop();
      if (schedulerRef.current === scheduler) schedulerRef.current = null;
    };
  }, [refreshAll]);

  useEffect(() => {
    // Wait until the run list confirms the selected run still exists: a stale
    // ?run= from a removed/archived run would otherwise spool 404 SSE requests.
    if (!selectedRunId || !selectedRunExists) {
      runStreamRef.current?.stop();
      runStreamRef.current = null;
      setStreamStatus('stopped');
      return;
    }

    const stream = new RunUpdateStream({
      runId: selectedRunId,
      onUpdate: () => {
        void schedulerRef.current?.refreshNow();
      },
      onStatus: (status) => setStreamStatus(status)
    });
    runStreamRef.current = stream;

    if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
      stream.start();
    } else {
      setStreamStatus('stopped');
    }

    return () => {
      stream.stop();
      if (runStreamRef.current === stream) runStreamRef.current = null;
    };
  }, [selectedRunId, selectedRunExists]);

  useEffect(() => {
    const wasOpen = previousModalOpenRef.current;
    previousModalOpenRef.current = modalOpen;
    if (wasOpen === modalOpen) return;

    const scheduler = schedulerRef.current;
    if (!scheduler) return;
    if (wasOpen && !modalOpen) void scheduler.refreshNow();
    else scheduler.notify();
  }, [modalOpen]);

  useEffect(() => {
    const previous = previousPollRunRef.current;
    if (previous.selectedRunId === selectedRunId && previous.runActive === runActive) return;
    previousPollRunRef.current = { selectedRunId, runActive };

    const scheduler = schedulerRef.current;
    if (!scheduler) return;
    scheduler.notify();
    if (previous.selectedRunId !== selectedRunId && selectedRunId) {
      void scheduler.refreshNow();
    }
  }, [selectedRunId, runActive]);

  useEffect(() => {
    function clearChord() {
      chordPendingRef.current = false;
      if (chordTimerRef.current !== null) {
        window.clearTimeout(chordTimerRef.current);
        chordTimerRef.current = null;
      }
    }

    function armChord() {
      chordPendingRef.current = true;
      if (chordTimerRef.current !== null) {
        window.clearTimeout(chordTimerRef.current);
      }
      chordTimerRef.current = window.setTimeout(() => {
        chordPendingRef.current = false;
        chordTimerRef.current = null;
      }, 1500);
    }

    function handleGlobalKeyDown(event: KeyboardEvent) {
      const hasCommandModifier = event.metaKey || event.ctrlKey;
      if (
        hasCommandModifier &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'k'
      ) {
        event.preventDefault();
        clearChord();
        setCommandPaletteOpen((open) => !open);
        return;
      }

      if (hasCommandModifier || event.altKey) return;
      if (isEditableTarget(event.target)) return;

      if (event.key === '?') {
        event.preventDefault();
        clearChord();
        setShortcutsHelpOpen(true);
        return;
      }

      if (chordPendingRef.current) {
        const view = matchChordView(event.key);
        clearChord();
        if (view) {
          event.preventDefault();
          setCommandPaletteOpen(false);
          selectWorkspaceViewRef.current(view);
        } else {
          const panel = matchPanelChord(event.key);
          if (panel) {
            event.preventDefault();
            setCommandPaletteOpen(false);
            if (panel === 'needsyou') openNeedsYou();
            else openExternalAgents();
          }
        }
        return;
      }

      if (event.key.toLowerCase() === 'g') {
        armChord();
      }
    }

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown);
      clearChord();
    };
  }, []);

  function openNewRun() {
    clearCreateError();
    void refreshHosts();
    setNewRunDefaults({});
    setNewRunOpen(true);
  }

  function openNeedsYou() {
    setNeedsYouMounted(true);
    setNeedsYouOpen(true);
  }

  function openExternalAgents() {
    setExternalAgentsOpen(true);
    void refreshExternalAgentsRef.current();
  }

  function closeExternalAgents() {
    setExternalAgentsOpen(false);
    setExternalAgentsError('');
    setExternalAgentsTunnelError('');
  }

  async function runExternalAgentsAction(action: () => Promise<void>): Promise<void> {
    if (externalAgentsBusyRef.current) return;
    externalAgentsBusyRef.current = true;
    setExternalAgentsBusy(true);
    setExternalAgentsError('');
    try {
      await action();
    } catch (err) {
      const detail = errorMessage(err).trim();
      setExternalAgentsError(detail || '外部 Agent 操作失败');
      throw err;
    } finally {
      externalAgentsBusyRef.current = false;
      setExternalAgentsBusy(false);
    }
  }

  async function handleGenerateExternalInvite(baseUrl?: string): Promise<void> {
    await runExternalAgentsAction(async () => {
      const response = await api.createExternalAgentInvite(baseUrl);
      if (!externalAgentsMountedRef.current) return;
      setExternalAgentsInstruction(
        typeof response?.instruction === 'string' ? response.instruction : ''
      );
      if (response?.invite) setExternalAgentsActiveInvite(response.invite);
      await refreshExternalAgents();
    });
  }

  async function handleRevokeExternalInvite(id: string): Promise<void> {
    await runExternalAgentsAction(async () => {
      const response = await api.revokeExternalAgentInvite(id);
      if (!externalAgentsMountedRef.current) return;
      if (response?.invite) {
        setExternalAgentsActiveInvite((current) =>
          current && current.id === id ? { ...current, ...response.invite } : current
        );
      }
      await refreshExternalAgents();
    });
  }

  async function handleRemoveExternalAgent(id: string): Promise<void> {
    await runExternalAgentsAction(async () => {
      await api.removeExternalAgent(id);
      await refreshExternalAgents();
    });
  }

  async function handleDispatchExternalTask(draft: ExternalTaskDraft): Promise<void> {
    await runExternalAgentsAction(async () => {
      await api.dispatchExternalAgentTask(draft);
      await refreshExternalAgents();
    });
  }

  async function handleAckExternalTask(id: string): Promise<void> {
    await runExternalAgentsAction(async () => {
      await api.ackExternalAgentTask(id);
      await refreshExternalAgents();
      await refreshNeedsYouRef.current();
    });
  }

  async function handleStartExternalTunnel(): Promise<void> {
    if (externalAgentsTunnelBusyRef.current) return;
    externalAgentsTunnelBusyRef.current = true;
    setExternalAgentsTunnelBusy(true);
    setExternalAgentsTunnelError('');
    try {
      const response = await api.startExternalAgentTunnel();
      if (!externalAgentsMountedRef.current) return;
      if (response?.tunnel) setExternalAgentsTunnel(response.tunnel);
      if (response?.a2a) setExternalAgentsA2A(response.a2a);
      await refreshExternalAgents();
    } catch (err) {
      if (!externalAgentsMountedRef.current) return;
      const detail = errorMessage(err).trim();
      setExternalAgentsTunnelError(detail || '开启公网入口失败');
    } finally {
      externalAgentsTunnelBusyRef.current = false;
      if (externalAgentsMountedRef.current) setExternalAgentsTunnelBusy(false);
    }
  }

  async function handleStopExternalTunnel(): Promise<void> {
    if (externalAgentsTunnelBusyRef.current) return;
    externalAgentsTunnelBusyRef.current = true;
    setExternalAgentsTunnelBusy(true);
    setExternalAgentsTunnelError('');
    try {
      const response = await api.stopExternalAgentTunnel();
      if (!externalAgentsMountedRef.current) return;
      if (response?.tunnel) setExternalAgentsTunnel(response.tunnel);
      await refreshExternalAgents();
    } catch (err) {
      if (!externalAgentsMountedRef.current) return;
      const detail = errorMessage(err).trim();
      setExternalAgentsTunnelError(detail || '关闭公网入口失败');
    } finally {
      externalAgentsTunnelBusyRef.current = false;
      if (externalAgentsMountedRef.current) setExternalAgentsTunnelBusy(false);
    }
  }

  useEffect(() => {
    if (!needsYouOpen) return;
    if (!legacyViewRequested()) void refreshNeedsYou();
    let cancelled = false;
    api
      .listWorkflowAsks()
      .then((response) => {
        if (cancelled) return;
        setWorkflowAsks(Array.isArray(response.asks) ? response.asks : []);
      })
      .catch(() => {
        // Workflow backend is optional on older installs; keep the inbox usable.
        if (!cancelled) setWorkflowAsks([]);
      });
    return () => {
      cancelled = true;
    };
  }, [needsYouOpen, refreshNeedsYou]);

  function handleNeedsYouMarkAllRead() {
    const ids = (needsYouData?.items || []).map((item) => item.id);
    setNeedsYouSeenIds((current) => {
      const next = mergeNeedsYouSeenIds(current, ids);
      saveNeedsYouSeenIds(next);
      return next;
    });
  }

  function handleNeedsYouToggleMute() {
    setNeedsYouMuted((current) => {
      const next = !current;
      saveNeedsYouMuted(next);
      return next;
    });
  }

  function handleNeedsYouJump(item: NeedsYouItem) {
    const deepLink = item.deepLink;
    const view = deepLink?.view;
    if (view === 'main') {
      const sessionId = typeof deepLink?.sessionId === 'string' ? deepLink.sessionId.trim() : '';
      setNeedsYouOpen(false);
      if (sessionId) {
        try {
          window.localStorage.setItem('agent-office.main-session.selected', sessionId);
        } catch {
          // Local storage may be unavailable in private browsing; URL selection still applies.
        }
        try {
          const url = new URL(window.location.href);
          url.searchParams.set('session', sessionId);
          window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
        } catch {
          // History API may be unavailable in tests or sandboxed frames.
        }
        setMainSessionNonce((value) => value + 1);
      }
      mainModeDecidedRef.current = true;
      setMainSessionMode(true);
      setWorktreesOpen(false);
      setBotsOpen(false);
      setTimelineOpen(false);
      setWorkflowsOpen(false);
      setEcosystemOpen(false);
      setSidebarOpen(false);
      return;
    }
    if (view === 'worktrees') {
      const codeRunId = typeof deepLink?.codeRunId === 'string' ? deepLink.codeRunId.trim() : '';
      setNeedsYouOpen(false);
      setWorktreesOpen(true);
      setBotsOpen(false);
      setTimelineOpen(false);
      setWorkflowsOpen(false);
      setEcosystemOpen(false);
      setRaceOpen(false);
      setWorktreeDiffCard(null);
      setSidebarOpen(false);
      if (codeRunId) openWorktreeDelivery(codeRunId);
      return;
    }
    if (view === 'workflows') {
      setNeedsYouOpen(false);
      setWorkflowsOpen(true);
      setWorktreesOpen(false);
      setBotsOpen(false);
      setTimelineOpen(false);
      setEcosystemOpen(false);
      setSidebarOpen(false);
      return;
    }
    if (view === 'external') {
      setNeedsYouOpen(false);
      setWorktreesOpen(false);
      setBotsOpen(false);
      setTimelineOpen(false);
      setWorkflowsOpen(false);
      setEcosystemOpen(false);
      setSidebarOpen(false);
      openExternalAgents();
      return;
    }
    setNeedsYouOpen(false);
  }

  async function resolveWorkflowAsk(
    ask: WorkflowAsk,
    body: { answer: string; reason: string }
  ): Promise<void> {
    await api.resolveWorkflowAsk(ask.runId, ask.stepId, body);
    setWorkflowAsks((current) => current.filter((item) => item.id !== ask.id));
  }

  function openAcceptance() {
    clearAcceptFeedback();
    setAcceptanceOpen(true);
  }

  function closeAcceptance() {
    setAcceptanceOpen(false);
    clearAcceptFeedback();
  }

  function openAcceptanceDiff(taskId: string, dispatchId: string) {
    const rows = transcript?.dispatches || [];
    const match =
      (dispatchId ? rows.find((row) => row.id === dispatchId) : undefined) ||
      rows.find((row) => row.taskId === taskId && row.codeRunId);
    const codeRunId = String(match?.codeRunId || '').trim();
    if (!codeRunId) return;
    setAcceptanceOpen(false);
    clearAcceptFeedback();
    setInspectorFocus({ codeRunId, tab: 'changes', nonce: Date.now() });
    setInspectorOpen(true);
  }

  function openWorkbench(codeRunId = '') {
    setWorkbenchCodeRunId(codeRunId);
    setWorkbenchOpen(true);
  }

  function closeWorkbench() {
    setWorkbenchOpen(false);
    setWorkbenchCodeRunId('');
  }

  function manualRefresh() {
    void refreshAll().finally(() => schedulerRef.current?.notify());
  }

  async function toggleLocalNotifications(): Promise<void> {
    if (notificationBusyRef.current) return;
    if (notificationsEnabled && notificationPermission === 'granted') {
      saveNotificationEnabled(false);
      setNotificationsEnabled(false);
      setNotificationError('');
      return;
    }
    notificationBusyRef.current = true;
    setNotificationBusy(true);
    setNotificationError('');
    try {
      const permission = await requestNotificationPermission();
      setNotificationPermission(permission);
      if (permission === 'granted') {
        if (!saveNotificationEnabled(true)) {
          setNotificationsEnabled(false);
          setNotificationError('无法保存本地通知设置，请检查浏览器存储权限');
          return;
        }
        setNotificationsEnabled(true);
        setNotificationError('');
      } else {
        saveNotificationEnabled(false);
        setNotificationsEnabled(false);
        setNotificationError(
          permission === 'denied'
            ? '浏览器已拒绝本地通知权限，请在站点设置中允许后重试'
            : permission === 'unsupported'
              ? '当前浏览器不支持本地通知'
              : '未授予本地通知权限'
        );
      }
    } catch {
      setNotificationPermission(getNotificationPermission());
      setNotificationError('请求通知权限失败，请重试');
    } finally {
      notificationBusyRef.current = false;
      setNotificationBusy(false);
    }
  }

  async function loadHealth() {
    const token = healthRequestRef.current + 1;
    healthRequestRef.current = token;
    setHealthLoading(true);
    setHealthError('');
    try {
      const payload = await api.getDataHealth();
      if (token !== healthRequestRef.current) return;
      const normalized = normalizeHealthReport(payload);
      if (!normalized) throw new Error('健康检查响应格式无法识别');
      setHealthReport(normalized);
    } catch (err) {
      if (token !== healthRequestRef.current) return;
      const detail = errorMessage(err).trim();
      setHealthError(detail || '健康检查失败，请确认本机 bridge 正在运行');
    } finally {
      if (token === healthRequestRef.current) setHealthLoading(false);
    }
  }

  function openHealth() {
    setHealthError('');
    setHealthOpen(true);
    void loadHealth();
  }

  function closeHealth() {
    healthRequestRef.current += 1;
    setHealthOpen(false);
    setHealthLoading(false);
    setHealthError('');
  }

  const baseCommandActions: CommandAction[] = [
    {
      id: 'new-run',
      label: '新建运行',
      keywords: ['new', 'run', 'create'],
      group: '操作',
      run: openNewRun
    },
    {
      id: 'refresh',
      label: '刷新运行与会话',
      keywords: ['refresh', 'reload', 'sync'],
      group: '操作',
      run: manualRefresh
    },
    {
      id: 'needs-you',
      label: needsYouCount > 0 ? `需要你处理（${needsYouCount} 项）` : '需要你处理',
      keywords: ['needs', 'attention', 'gate', 'approval'],
      group: '操作',
      run: openNeedsYou
    },
    {
      id: 'mailbox',
      label: unreadCount > 0 ? `打开邮箱（${unreadCount} 条未读）` : '打开邮箱',
      keywords: ['mail', 'inbox', 'mailbox', 'thread'],
      group: '操作',
      run: () => setMailboxOpen(true)
    },
    {
      id: 'inspector',
      label: '打开审查面板',
      keywords: ['review', 'diff', 'files', 'inspector'],
      group: '操作',
      run: () => setInspectorOpen(true)
    },
    {
      id: 'workbench-in-workspace',
      label: '工作台编辑器与终端',
      keywords: ['workbench', 'editor', 'terminal', 'code'],
      group: '操作',
      run: () => openWorkbench()
    },
    {
      id: 'remote',
      label: '主机、配对与放置',
      keywords: ['host', 'remote', 'pair', 'device'],
      group: '操作',
      run: () => setRemoteOpen(true)
    },
    {
      id: 'multi-repo',
      label: '多仓 Task Folder',
      keywords: ['multi', 'repo', 'task', 'folder', '工作区'],
      group: '操作',
      run: () => setMultiRepoOpen(true)
    },
    {
      id: 'health',
      label: '系统健康',
      keywords: ['health', 'diagnose', 'system', '数据', '数据源'],
      group: '操作',
      run: openHealth
    },
    {
      id: 'workflows',
      label: '工作流',
      keywords: ['workflow', 'durable', 'schedule', 'webhook', 'ask'],
      group: '操作',
      run: () => setWorkflowsOpen(true)
    },
    {
      id: 'timeline',
      label: '协作时间线',
      keywords: ['timeline', '时间线', 'collab', '协作', 'trace'],
      group: '操作',
      run: () => setTimelineOpen(true)
    },
    {
      id: 'ecosystem',
      label: '生态中心',
      keywords: ['ecosystem', 'automation', 'mcp', 'skills', 'agent', '自动化', '扩展'],
      group: '操作',
      run: () => setEcosystemOpen(true)
    },
    {
      id: 'bots',
      label: 'AI 同事',
      keywords: ['bot', 'ai', '同事', 'colleague', '自动化'],
      group: '操作',
      run: () => selectWorkspaceView('bots')
    },
    {
      id: 'github-issues',
      label: 'GitHub Issues',
      keywords: ['github', 'issue', 'issues', 'integration', '生态'],
      group: '操作',
      run: () => setIssuesOpen(true)
    },
    {
      id: 'workbench',
      label: '打开 Workbench',
      keywords: ['workbench', 'terminal', 'editor', 'code'],
      group: '操作',
      run: () => {
        window.location.assign('/workbench.html');
      }
    },
    {
      id: 'classic',
      label: '打开经典工作台',
      keywords: ['classic', 'legacy', 'old'],
      group: '操作',
      run: () => {
        window.location.assign('/classic/');
      }
    }
  ];

  const workspaceView: WorkspaceView = worktreesOpen
    ? 'worktrees'
    : botsOpen
      ? 'bots'
      : timelineOpen
        ? 'timeline'
        : workflowsOpen
          ? 'workflows'
          : ecosystemOpen
            ? 'ecosystem'
            : 'main';

  const commandActions: CommandAction[] = [
    ...buildNavigationCommands({
      onSelectView: (view) => {
        setCommandPaletteOpen(false);
        selectWorkspaceView(view);
      },
      onOpenExternalAgents: () => {
        setCommandPaletteOpen(false);
        setExternalAgentsOpen(true);
      },
      onOpenRemoteHosts: () => {
        setCommandPaletteOpen(false);
        setRemoteOpen(true);
      },
      onCycleTheme: () => {
        setCommandPaletteOpen(false);
        cycleTheme();
      },
      onOpenShortcutsHelp: () => {
        setCommandPaletteOpen(false);
        setShortcutsHelpOpen(true);
      },
      themePreference,
      activeView: workspaceView
    }),
    ...buildSessionCommands(mainSessions, {
      selectedSessionId,
      onSelectSession: (sessionId) => {
        setCommandPaletteOpen(false);
        setSelectedSessionId(sessionId);
        selectWorkspaceView('main');
      }
    }),
    ...baseCommandActions
  ];

  function closeNewRun() {
    setNewRunOpen(false);
    clearCreateError();
  }

  function openRemoveRun() {
    if (!selectedRun || removeRunBusy) return;
    setRemoveRunError('');
    setRemoveRunTargetId(selectedRun.id);
    setRemoveRunOpen(true);
  }

  function closeRemoveRun() {
    if (removeRunBusy) return;
    setRemoveRunOpen(false);
    setRemoveRunTargetId('');
    setRemoveRunError('');
  }

  async function handleRemoveRun() {
    if (!removeRunTargetId || removeRunBusy || removeRunActive) return;
    setRemoveRunError('');
    try {
      await removeRun(removeRunTargetId);
      setRemoveRunOpen(false);
      setRemoveRunTargetId('');
    } catch (err) {
      const detail = errorMessage(err).trim();
      setRemoveRunError(detail ? `移除运行失败：${detail}` : '移除运行失败，请重试');
    }
  }

  async function handleCreate(input: CreateRunInput) {
    try {
      await createRun(input);
      setComposerPrefill(null);
      setNewRunOpen(false);
      if (!input.mainSessionId) setMainSessionMode(false);
    } catch {
      // createError in the store renders inside the modal.
    }
  }

  async function handleSend(input: ComposerSendInput) {
    await sendMessage(input);
  }

  function handleMailboxReply(prefill: MailboxReplyPrefill) {
    setMailboxOpen(false);
    prefillNonceRef.current += 1;
    setComposerPrefill({ ...prefill, nonce: prefillNonceRef.current });
  }

  function openWorktreeDelivery(codeRunId: string) {
    const trimmed = typeof codeRunId === 'string' ? codeRunId.trim() : '';
    if (!trimmed) return;
    setWorktreeDeliveryCodeRunId(trimmed);
  }

  function openWorktreeCard(card: WorkbenchWorktreeCard) {
    const sessionId = typeof card.sessionId === 'string' ? card.sessionId.trim() : '';
    if (sessionId) {
      try {
        window.localStorage.setItem('agent-office.main-session.selected', sessionId);
      } catch {
        // Local storage may be unavailable in private browsing; URL selection still applies.
      }
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('session', sessionId);
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
      } catch {
        // History API may be unavailable in tests or sandboxed frames.
      }
      setMainSessionNonce((value) => value + 1);
      mainModeDecidedRef.current = true;
      setMainSessionMode(true);
      setWorktreesOpen(false);
      setRaceOpen(false);
      setWorktreeDiffCard(null);
      setWorktreeDeliveryCodeRunId(null);
      return;
    }
    setWorktreeDiffCard(card);
  }

  async function handleBotChat(bot: BotRecord): Promise<void> {
    const workspaceId = bot.workspaceId || workspaces[0]?.id || '';
    if (!workspaceId) throw new Error('请先为这位同事选择工作区');
    const resp = await api.createAgentSession({
      workspaceId,
      agentKind: bot.agentKind || 'claude',
      title: 'AI 同事 · ' + bot.name,
      permissionMode: bot.permissionMode || 'auto-edits',
      ...(bot.model ? { model: bot.model } : {})
    });
    const sessionId = resp.session?.id;
    if (!sessionId) throw new Error('创建会话失败：缺少会话标识');
    await api.sendAgentSessionMessage(sessionId, {
      text: buildBotIntroMessage(bot),
      mode: 'immediate',
      requestId: 'bot-chat-' + bot.id + '-' + Date.now().toString(36)
    });
    try {
      window.localStorage.setItem('agent-office.main-session.selected', sessionId);
    } catch {
      // Local storage may be unavailable in private browsing; URL selection still applies.
    }
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('session', sessionId);
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {
      // History API may be unavailable in tests or sandboxed frames.
    }
    setMainSessionNonce((value) => value + 1);
    mainModeDecidedRef.current = true;
    setMainSessionMode(true);
    setBotsOpen(false);
    setWorktreesOpen(false);
    setTimelineOpen(false);
    setWorkflowsOpen(false);
    setEcosystemOpen(false);
    setSidebarOpen(false);
  }

  function selectWorkspaceView(view: WorkspaceView) {
    saveViewPreference(view);
    setWorktreesOpen(view === 'worktrees');
    setBotsOpen(view === 'bots');
    setTimelineOpen(view === 'timeline');
    setWorkflowsOpen(view === 'workflows');
    setEcosystemOpen(view === 'ecosystem');
    setRaceOpen(false);
    setWorktreeDiffCard(null);
    if (view === 'main') {
      mainModeDecidedRef.current = true;
      setMainSessionMode(true);
    }
    setSidebarOpen(false);
  }

  function closeWorkspaceView() {
    saveViewPreference('main');
    setWorktreesOpen(false);
    setBotsOpen(false);
    setTimelineOpen(false);
    setWorkflowsOpen(false);
    setEcosystemOpen(false);
    setRaceOpen(false);
    setWorktreeDiffCard(null);
  }

  selectWorkspaceViewRef.current = selectWorkspaceView;

  return (
    <div className="ao-app" data-testid="workspace-shell">
      <a className="ao-skip-link" href="#ao-main-content">
        跳到主要内容
      </a>
      <div className="ao-sidebar-slot">
        <WorkspaceSidebar
          runs={runs}
          workspaces={workspaces}
          selectedRunId={selectedRunId}
          currentBridgeRunId={currentBridgeRunId}
          loading={loadingRuns}
          onSelectRun={(runId) => {
            setComposerPrefill(null);
            setSidebarOpen(false);
            mainModeDecidedRef.current = true;
            setMainSessionMode(false);
            void selectRun(runId);
          }}
          onNewRun={openNewRun}
          mobileOpen={sidebarOpen}
          onCloseMobile={() => setSidebarOpen(false)}
        />
      </div>
      <main className="ao-main" id="ao-main-content" tabIndex={-1}>
        <WorkspaceHeader
          run={selectedRun}
          transcript={transcript}
          loading={loadingTranscript}
          onToggleSidebar={() => setSidebarOpen((open) => !open)}
          onNewRun={openNewRun}
          onRefresh={manualRefresh}
          onOpenMailbox={() => setMailboxOpen(true)}
          onOpenRemote={() => setRemoteOpen(true)}
          onOpenInspector={() => setInspectorOpen(true)}
          onOpenNeedsYou={openNeedsYou}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
          onOpenHealth={openHealth}
          onOpenWorkflows={() => setWorkflowsOpen(true)}
          onOpenTimeline={() => setTimelineOpen(true)}
          onOpenEcosystem={() => setEcosystemOpen(true)}
          onOpenExternalAgents={openExternalAgents}
          onOpenIssues={() => setIssuesOpen(true)}
          onOpenMultiRepo={() => setMultiRepoOpen(true)}
          onOpenWorkbench={() => openWorkbench()}
          onRemoveRun={selectedRun ? openRemoveRun : undefined}
          notificationsEnabled={notificationsEnabled}
          notificationPermission={notificationPermission}
          notificationBusy={notificationBusy}
          notificationError={notificationError}
          onToggleNotifications={() => {
            void toggleLocalNotifications();
          }}
          needsYouCount={needsYouCount}
          unreadCount={unreadCount}
          pauseBusy={switchingPause && pausingRunId === selectedRun?.id}
          onTogglePause={
            selectedRun
              ? () => {
                  void toggleRunPaused(selectedRun.id);
                }
              : undefined
          }
        />
        <WorkspaceNav activeView={workspaceView} onSelect={selectWorkspaceView} />
        {mainSessionMode ? (
          <div className="ao-main-session-slot" data-testid="main-session-slot">
            <Suspense
              fallback={
                <div className="ao-main-session-fallback" role="status">
                  正在加载主会话…
                </div>
              }
            >
              <LazyMainSessionView
                key={mainSessionNonce}
                workspaces={workspaces}
                active={
                  !timelineOpen &&
                  !workflowsOpen &&
                  !ecosystemOpen &&
                  !botsOpen &&
                  !worktreesOpen &&
                  !modalOpen
                }
                onOpenLegacyRun={(runId) => {
                  if (runId) void selectRun(runId);
                  mainModeDecidedRef.current = true;
                  setMainSessionMode(false);
                }}
                onCreateRun={(input) => {
                  clearCreateError();
                  void refreshHosts();
                  setNewRunDefaults(input);
                  setNewRunOpen(true);
                }}
              />
            </Suspense>
          </div>
        ) : (
          <>
            <LiveWorkspaceBand
              run={selectedRun}
              transcript={transcript}
              streamStatus={streamStatus}
              lastUpdatedAt={lastUpdatedAt}
              error={error}
            />
            <NextActionCenter
              transcript={transcript}
              onOpenNeedsYou={openNeedsYou}
              onOpenAcceptance={openAcceptance}
            />
            <div className="ao-content">
              <section className="ao-center" aria-label="会话与执行流">
                <QueuePanel transcript={transcript} />
                <SessionStream
                  transcript={transcript}
                  loading={loadingTranscript}
                  error={error}
                  onRetry={() => {
                    void refreshTranscript(true);
                  }}
                  onResolveGate={resolveGate}
                />
                <Composer
                  transcript={transcript}
                  sending={sending}
                  error={composerError}
                  notice={composerNotice}
                  onSend={handleSend}
                  prefill={composerPrefill}
                  onClearPrefill={() => setComposerPrefill(null)}
                />
              </section>
              {inspectorOpen ? (
                <button
                  className="ao-inspector-backdrop"
                  type="button"
                  aria-label="关闭审查面板"
                  title="关闭审查面板"
                  onClick={() => setInspectorOpen(false)}
                />
              ) : null}
              <div
                className={`ao-inspector-slot${inspectorOpen ? ' is-mobile-open' : ''}`}
                data-testid="inspector-slot"
              >
                <button
                  className="ao-inspector-mobile-close"
                  type="button"
                  aria-label="关闭审查面板"
                  title="关闭审查面板"
                  onClick={() => setInspectorOpen(false)}
                >
                  <span aria-hidden="true">×</span>
                </button>
                <Inspector
                  transcript={transcript}
                  onOpenWorkbench={openWorkbench}
                  focusRequest={inspectorFocus}
                />
              </div>
            </div>
          </>
        )}
        <StatusBar
          run={selectedRun}
          transcript={transcript}
          error={error}
          themePreference={themePreference}
          resolvedTheme={resolvedTheme}
          onCycleTheme={cycleTheme}
        />
      </main>
      <LazyModalBoundary open={newRunOpen}>
        <LazyNewRunModal
          open
          workspaces={workspaces}
          agents={agents}
          providers={providers}
          hosts={hosts}
          creating={creating}
          error={createError}
          defaults={newRunDefaults}
          onClose={closeNewRun}
          onCreate={handleCreate}
        />
      </LazyModalBoundary>
      <LazyModalBoundary open={remoteOpen}>
        <LazyRemoteHostsModal
          open
          workspaces={workspaces}
          onClose={() => {
            setRemoteOpen(false);
            void refreshHosts();
          }}
        />
      </LazyModalBoundary>
      <LazyModalBoundary open={multiRepoOpen}>
        <LazyMultiRepoModal open onClose={() => setMultiRepoOpen(false)} />
      </LazyModalBoundary>
      <LazyModalBoundary open={mailboxOpen}>
        <LazyMailboxModal
          open
          runs={runs}
          selectedRunId={selectedRunId}
          onSelectRun={(runId) => {
            setComposerPrefill(null);
            setMailboxOpen(false);
            void selectRun(runId, true);
          }}
          onClose={() => setMailboxOpen(false)}
          onReply={handleMailboxReply}
        />
      </LazyModalBoundary>
      <LazyModalBoundary open={needsYouOpen || needsYouMounted}>
        <LazyNeedsYouInbox
          open={needsYouOpen}
          transcript={transcript}
          onResolveGate={resolveGate}
          onRetryDispatch={retryDispatch}
          onStopDispatch={stopDispatch}
          workflowAsks={workflowAsks}
          onResolveWorkflowAsk={resolveWorkflowAsk}
          items={needsYouData ? needsYouData.items : undefined}
          loading={needsYouLoading}
          error={needsYouError}
          seenIds={needsYouSeenIds}
          muted={needsYouMuted}
          onRefresh={refreshNeedsYou}
          onMarkAllRead={handleNeedsYouMarkAllRead}
          onToggleMute={handleNeedsYouToggleMute}
          onJump={handleNeedsYouJump}
          onClose={() => setNeedsYouOpen(false)}
        />
      </LazyModalBoundary>
      <LazyModalBoundary open={externalAgentsOpen}>
        <LazyExternalAgentsPanel
          open
          status={externalAgentsStatus}
          agents={externalAgents}
          invites={externalAgentInvites}
          tasks={externalAgentTasks}
          instruction={externalAgentsInstruction}
          activeInvite={externalAgentsActiveInvite}
          loading={externalAgentsLoading}
          error={externalAgentsError}
          busy={externalAgentsBusy}
          tunnel={externalAgentsTunnel}
          a2a={externalAgentsA2A}
          tunnelBusy={externalAgentsTunnelBusy}
          tunnelError={externalAgentsTunnelError}
          onStartTunnel={handleStartExternalTunnel}
          onStopTunnel={handleStopExternalTunnel}
          onClose={closeExternalAgents}
          onRefresh={() => {
            void refreshExternalAgentsRef.current();
          }}
          onGenerateInvite={handleGenerateExternalInvite}
          onRevokeInvite={handleRevokeExternalInvite}
          onRemoveAgent={handleRemoveExternalAgent}
          onDispatchTask={handleDispatchExternalTask}
          onAckTask={handleAckExternalTask}
        />
      </LazyModalBoundary>
      <LazyModalBoundary open={commandPaletteOpen}>
        <LazyCommandPalette
          open
          onClose={() => setCommandPaletteOpen(false)}
          runs={runs}
          selectedRunId={selectedRunId}
          onSelectRun={async (runId) => {
            setComposerPrefill(null);
            setSidebarOpen(false);
            await selectRun(runId);
          }}
          actions={commandActions}
        />
      </LazyModalBoundary>
      <ShortcutsHelpModal open={shortcutsHelpOpen} onClose={() => setShortcutsHelpOpen(false)} />
      <LazyModalBoundary open={removeRunOpen && Boolean(removeRunTarget)}>
        <LazyRemoveRunDialog
          open
          run={removeRunTarget}
          active={removeRunActive}
          busy={removeRunBusy}
          error={removeRunError}
          onConfirm={handleRemoveRun}
          onClose={closeRemoveRun}
        />
      </LazyModalBoundary>
      <LazyModalBoundary open={healthOpen}>
        <LazyHealthPanel
          open
          loading={healthLoading}
          error={healthError}
          report={healthReport}
          onRefresh={loadHealth}
          onClose={closeHealth}
        />
      </LazyModalBoundary>
      <LazyModalBoundary open={workflowsOpen}>
        <LazyWorkflowsPanel open onClose={closeWorkspaceView} />
      </LazyModalBoundary>
      <LazyModalBoundary open={workbenchOpen}>
        <LazyWorkbenchModal
          open
          transcript={transcript}
          initialCodeRunId={workbenchCodeRunId}
          onClose={closeWorkbench}
        />
      </LazyModalBoundary>
      <LazyModalBoundary open={issuesOpen}>
        <LazyIssuesPanel
          open
          workspaces={workspaces}
          onClose={() => setIssuesOpen(false)}
          onCreated={() => {
            void refreshAll();
          }}
        />
      </LazyModalBoundary>
      <LazyModalBoundary open={timelineOpen}>
        <LazyTimelinePanel open runId={selectedRun?.id || ''} onClose={closeWorkspaceView} />
      </LazyModalBoundary>
      <LazyModalBoundary open={ecosystemOpen}>
        <LazyEcosystemPanel open workspaces={workspaces} onClose={closeWorkspaceView} />
      </LazyModalBoundary>
      <LazyModalBoundary open={botsOpen}>
        <LazyBotsBoard
          open
          onClose={closeWorkspaceView}
          onStartChat={handleBotChat}
          editorComponent={BotEditorSlot}
        />
      </LazyModalBoundary>
      <LazyModalBoundary open={worktreesOpen}>
        <LazyWorktreeBoard
          open
          active={worktreesOpen && !raceOpen && !worktreeDiffCard && !worktreeDeliveryCodeRunId}
          workspaces={workspaces.map((workspace) => ({
            id: workspace.id,
            name: workspace.name || workspace.id
          }))}
          loadCards={(workspaceId) =>
            api
              .listWorkbenchWorktrees({ workspaceId: workspaceId || undefined })
              .then((response) => response.cards || [])
          }
          onOpenCard={openWorktreeCard}
          onOpenDiff={(card) => setWorktreeDiffCard(card)}
          onOpenDelivery={(codeRunId) => openWorktreeDelivery(codeRunId)}
          onOpenRace={() => setRaceOpen(true)}
          refreshKey={worktreeRefreshKey}
          onClose={() => {
            closeWorkspaceView();
            setWorktreeDeliveryCodeRunId(null);
          }}
        />
      </LazyModalBoundary>
      <LazyModalBoundary open={raceOpen}>
        <LazyRaceLauncher
          open
          workspaces={workspaces.map((workspace) => ({
            id: workspace.id,
            name: workspace.name || workspace.id
          }))}
          loadAgents={(refresh) =>
            api.listAgentSessionAgents(refresh).then((response) =>
              (response.agents || []).map((agent) => ({
                id: agent.id,
                name: agent.name || agent.id,
                ready: Boolean(agent.available ?? agent.state === 'ready'),
                reason: agent.reason || '',
                state: agent.state,
                supportsModel: agent.supportsModel,
                supportsEffort: agent.supportsEffort,
                supportedEfforts: agent.supportedEfforts,
                permissionModes: agent.permissionModes
              }))
            )
          }
          launchRace={(body) => api.launchWorkbenchRace(body)}
          onLaunched={() => setWorktreeRefreshKey((key) => key + 1)}
          onClose={() => {
            setRaceOpen(false);
            setWorktreeRefreshKey((key) => key + 1);
          }}
        />
      </LazyModalBoundary>
      <LazyModalBoundary open={Boolean(worktreeDiffCard)}>
        <LazyWorktreeDiffDrawer card={worktreeDiffCard} onClose={() => setWorktreeDiffCard(null)} />
      </LazyModalBoundary>
      <LazyModalBoundary open={Boolean(worktreeDeliveryCodeRunId)}>
        <WorktreeDeliveryDialog
          codeRunId={worktreeDeliveryCodeRunId || ''}
          onClose={() => setWorktreeDeliveryCodeRunId(null)}
        />
      </LazyModalBoundary>
      <LazyModalBoundary open={acceptanceOpen}>
        <LazyAcceptanceReviewModal
          open
          transcript={transcript}
          busyTaskId={acceptingTaskId}
          lastResult={lastAcceptTaskId ? acceptTaskResults[lastAcceptTaskId] || null : null}
          error={acceptTaskError}
          onAccept={async (taskId, dispatchId) => {
            await acceptTask(taskId, dispatchId);
          }}
          onOpenDiff={openAcceptanceDiff}
          onClose={closeAcceptance}
        />
      </LazyModalBoundary>
      <GlobalFeedback />
    </div>
  );
}
