import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import { api } from '../../api/client';
import type {
  AgentEvent,
  AgentPermissionMode,
  AgentPermissionSettings,
  AgentRuntimeInfo,
  AgentSessionDiff,
  AgentSessionSummary,
  AgentSessionWorkResponse,
  AgentTrustReceipt,
  CreateAgentSessionInput,
  DispatchAgentSessionWorkerResponse,
  PermissionScope,
  Workspace
} from '../../api/types';
import { createRequestId } from '../../utils/format';
import { SessionThread, type PermissionDecision } from './SessionThread';
import { MainSessionSetupPanel } from './MainSessionSetupPanel';
import { MainSessionChangesPanel } from './MainSessionChangesPanel';
import MainSessionList from './MainSessionList';
import { MainSessionWorkPanel } from './MainSessionWorkPanel';
import { PermissionPolicyModal } from './PermissionPolicyModal';
import { formatTrustCountdown, permissionTrustReceiptText } from './permissionPanelsUtils';
import { PermissionAuditPanel } from './PermissionAuditPanel';
import { MainSessionWorkerBar } from './MainSessionWorkerBar';
import { WorkerDetailDrawer } from './WorkerDetailDrawer';
import { WorkerDispatchPanel } from './WorkerDispatchPanel';
import { MainSessionFilesPanel } from './MainSessionFilesPanel';
import { MainSessionTerminalPanel } from './MainSessionTerminalPanel';
import { QuickAskPanel } from './QuickAskPanel';
import { ContextMeter } from './ContextMeter';
import { SessionHandoffDialog } from './SessionHandoffDialog';
import type { HandoffNewSessionInput } from './handoffUtils';
import { useMainSessionActivityStore } from './mainSessionActivityStore';
import {
  buildSessionDiffOverview,
  extractPermissionEntries,
  formatActionError,
  formatAgentAvailability,
  formatAgentReason,
  formatPermissionMode,
  formatSessionAgentMeta,
  formatSessionStatus,
  formatSessionTitle,
  formatWorkspaceName,
  isAgentAvailable,
  latestEventSeq,
  mergeEvents,
  normalizeSessionStatus,
  normalizeText,
  sanitizeEventMessage,
  supportedEffortsFor
} from './sessionUtils';
import './mainsession.css';

const POLL_INTERVAL_MS = 1000;
const QUICK_PROMPTS: Array<{ id: string; label: string; prompt: string }> = [
  { id: 'bug', label: '修 Bug', prompt: '帮我定位并修复 [问题现象]，说明根因并补充回归测试。' },
  {
    id: 'feature',
    label: '加功能',
    prompt: '为 [模块/页面] 新增 [功能名称]，补齐测试并说明改动。'
  },
  {
    id: 'tests',
    label: '补测试',
    prompt: '为 [模块/功能] 补充测试，覆盖主流程、边界情况和失败路径。'
  },
  { id: 'research', label: '调研', prompt: '调研 [主题/方案] 的可行性与取舍，给出推荐结论。' }
];

const PROVIDER_AGENT_MAP: Record<string, string> = {
  anthropic: 'claude',
  claude: 'claude',
  openai: 'codex',
  codex: 'codex'
};

function storedProviderFor(agentKind: string): string {
  try {
    return window.localStorage.getItem(`agent-office.main-session.provider.${agentKind}`) || '';
  } catch {
    return '';
  }
}
const SELECTED_SESSION_STORAGE_KEY = 'agent-office.main-session.selected';

const PERMISSION_MODES: ReadonlyArray<AgentPermissionMode> = ['supervised', 'auto-edits', 'auto'];

interface HeaderErrorState {
  message: string;
  retry?: () => Promise<void> | void;
}

interface LoadResult<T> {
  ok: boolean;
  value?: T;
  error?: unknown;
}

function wrapperResult<T>(promise: Promise<T>): Promise<LoadResult<T>> {
  return promise.then(
    (value) => ({ ok: true, value }),
    (error: unknown) => ({ ok: false, error })
  );
}

function isFailedSettingsResponse(value: unknown): boolean {
  return Boolean(value) && typeof value === 'object' && (value as { ok?: unknown }).ok === false;
}

function readStoredSelectedSessionId(): string {
  try {
    return normalizeText(window.localStorage.getItem(SELECTED_SESSION_STORAGE_KEY));
  } catch {
    return '';
  }
}

function readUrlSessionId(): string {
  try {
    return normalizeText(new URLSearchParams(window.location.search).get('session'));
  } catch {
    return '';
  }
}

function writeUrlSessionId(sessionId: string): void {
  try {
    const url = new URL(window.location.href);
    if (sessionId) {
      if (url.searchParams.get('session') === sessionId) return;
      url.searchParams.set('session', sessionId);
    } else {
      if (!url.searchParams.has('session')) return;
      url.searchParams.delete('session');
    }
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // History API may be unavailable in tests or sandboxed frames.
  }
}

function persistSelectedSessionId(sessionId: string): void {
  try {
    if (sessionId) window.localStorage.setItem(SELECTED_SESSION_STORAGE_KEY, sessionId);
    else window.localStorage.removeItem(SELECTED_SESSION_STORAGE_KEY);
  } catch {
    // Local storage may be unavailable in private browsing; selection still works in memory.
  }
}

function selectInitialAgent(
  agents: AgentRuntimeInfo[],
  previousAgentKind: string,
  preferredAgentKind?: string
): string {
  const available = agents.filter(isAgentAvailable);
  if (previousAgentKind && available.some((agent) => agent.id === previousAgentKind)) {
    return previousAgentKind;
  }
  const preferred = preferredAgentKind
    ? available.find((agent) => agent.id === preferredAgentKind)
    : undefined;
  return preferred?.id || available[0]?.id || '';
}

function pickSessionId(
  sessions: AgentSessionSummary[],
  currentId: string,
  urlId = readUrlSessionId()
): string {
  if (urlId && sessions.some((session) => session.id === urlId)) return urlId;
  if (currentId && sessions.some((session) => session.id === currentId)) return currentId;
  const stored = readStoredSelectedSessionId();
  if (stored && sessions.some((session) => session.id === stored)) return stored;
  return sessions.find((session) => !session.archivedAt)?.id || sessions[0]?.id || '';
}

function statusTone(status: string): string {
  const normalized = normalizeSessionStatus(status);
  if (normalized === 'running' || normalized === 'starting') return 'active';
  if (normalized === 'waiting_permission') return 'warning';
  if (normalized === 'failed') return 'danger';
  if (normalized === 'exited' || normalized === 'stopped') return 'muted';
  return 'neutral';
}

export interface MainSessionViewProps {
  workspaces: Workspace[];
  onOpenLegacyRun?: (runId?: string) => void;
  onCreateRun?: (input: { workspaceId: string; mainSessionId: string }) => void;
  active?: boolean;
}

export function MainSessionView({
  workspaces,
  onOpenLegacyRun,
  onCreateRun,
  active = true
}: MainSessionViewProps) {
  const baseId = useId();
  const onboardingTitleId = `${baseId}-onboarding`;
  const mountedRef = useRef(true);
  const selectedIdRef = useRef('');
  const loadGenerationRef = useRef(0);
  const agentsRequestSeqRef = useRef(0);
  const createInFlightRef = useRef(false);
  const stopInFlightRef = useRef<Set<string>>(new Set());
  const resumeInFlightRef = useRef<Set<string>>(new Set());
  const interruptInFlightRef = useRef<Set<string>>(new Set());
  const permissionInFlightRef = useRef<Set<string>>(new Set());
  const autoPermissionSubmittedRef = useRef<Set<string>>(new Set());
  const autoAllowInFlightRef = useRef(false);
  const trustExpiryRef = useRef('');
  const sendInFlightRef = useRef<Set<string>>(new Set());
  const pollGenerationRef = useRef(0);
  const pollTokenRef = useRef(0);
  const pollInFlightRef = useRef(false);
  const lastSeqRef = useRef(0);
  const diffTokenRef = useRef(0);
  const renameInFlightRef = useRef<Set<string>>(new Set());
  const archiveInFlightRef = useRef<Set<string>>(new Set());
  const workInFlightRef = useRef(false);
  const workTokenRef = useRef(0);
  const workLoadedForRef = useRef('');

  const [agents, setAgents] = useState<AgentRuntimeInfo[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(true);
  const [agentsError, setAgentsError] = useState('');
  const [sessions, setSessions] = useState<AgentSessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsError, setSessionsError] = useState('');
  const [selectedSessionId, setSelectedSessionId] = useState('');
  const [creatingMode, setCreatingMode] = useState(false);

  const [draftWorkspaceId, setDraftWorkspaceId] = useState(() => workspaces[0]?.id || '');
  const [draftAgentKind, setDraftAgentKind] = useState('');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftModel, setDraftModel] = useState('');
  const [draftEffort, setDraftEffort] = useState('');
  const [draftPermissionMode, setDraftPermissionMode] = useState<AgentPermissionMode>('auto-edits');
  const [draftPrompt, setDraftPrompt] = useState('');
  const initialPromptRef = useRef<HTMLTextAreaElement | null>(null);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');

  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [eventsError, setEventsError] = useState('');
  const [eventsReadyFor, setEventsReadyFor] = useState('');
  const [eventsReloadNonce, setEventsReloadNonce] = useState(0);

  const [localPermissionDecisions, setLocalPermissionDecisions] = useState<Record<string, string>>(
    {}
  );
  const [autoAllowAll, setAutoAllowAll] = useState(false);
  const [autoAllowHighRisk, setAutoAllowHighRisk] = useState(true);
  const [trustUntil, setTrustUntil] = useState<string | null>(null);
  const [trustRemainingSeconds, setTrustRemainingSeconds] = useState<number | null>(null);
  const [lastReceipt, setLastReceipt] = useState<AgentTrustReceipt | null>(null);
  const [trustNotice, setTrustNotice] = useState('');
  const [trustClock, setTrustClock] = useState(() => Date.now());
  const [autoAllowBusy, setAutoAllowBusy] = useState(false);
  const [autoAllowError, setAutoAllowError] = useState('');
  const [headerError, setHeaderError] = useState<HeaderErrorState | null>(null);
  const [dismissedSessionErrors, setDismissedSessionErrors] = useState<Record<string, boolean>>({});
  const [stopConfirming, setStopConfirming] = useState(false);
  const [stopBusyId, setStopBusyId] = useState('');
  const [resumeBusyId, setResumeBusyId] = useState('');
  const [interruptBusyId, setInterruptBusyId] = useState('');

  const [diffOpen, setDiffOpen] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState('');
  const [diffData, setDiffData] = useState<AgentSessionDiff | null>(null);
  const [setupOpen, setSetupOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);
  const [createAdvancedOpen, setCreateAdvancedOpen] = useState(false);
  const [renameBusyId, setRenameBusyId] = useState('');
  const [renameErrorById, setRenameErrorById] = useState<Record<string, string>>({});
  const [archiveBusyIds, setArchiveBusyIds] = useState<string[]>([]);
  const [archiveErrorById, setArchiveErrorById] = useState<Record<string, string>>({});
  const [workOpen, setWorkOpen] = useState(false);
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [workerRefreshKey, setWorkerRefreshKey] = useState(0);
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [quickAskOpen, setQuickAskOpen] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [workerDrawer, setWorkerDrawer] = useState<{
    dispatchId: string;
    title: string;
    focusGateId?: string;
  } | null>(null);
  const [workLoading, setWorkLoading] = useState(false);
  const [workError, setWorkError] = useState('');
  const [workData, setWorkData] = useState<AgentSessionWorkResponse | null>(null);

  const [composerDrafts, setComposerDrafts] = useState<Record<string, string>>({});
  const [sendingBySession, setSendingBySession] = useState<Record<string, boolean>>({});
  const [sendErrorsBySession, setSendErrorsBySession] = useState<Record<string, string>>({});
  const [interruptAfterSend, setInterruptAfterSend] = useState(false);

  selectedIdRef.current = selectedSessionId;

  useEffect(() => {
    setDispatchOpen(false);
    setWorkerDrawer(null);
    setFilesOpen(false);
    setTerminalOpen(false);
    setQuickAskOpen(false);
    setHandoffOpen(false);
  }, [selectedSessionId]);

  const selectedSession = useMemo(
    () => sessions.find((session) => session.id === selectedSessionId) || null,
    [selectedSessionId, sessions]
  );
  const selectedAgent = useMemo(
    () => agents.find((agent) => agent.id === draftAgentKind) || null,
    [agents, draftAgentKind]
  );
  const supportedEfforts = useMemo(() => supportedEffortsFor(selectedAgent), [selectedAgent]);
  const availableAgents = useMemo(() => agents.filter(isAgentAvailable), [agents]);
  const diffOverview = useMemo(
    () => (diffData ? buildSessionDiffOverview(diffData) : null),
    [diffData]
  );

  const applySessionSummary = useCallback((next: AgentSessionSummary) => {
    if (!next?.id) return;
    setSessions((previous) => {
      const index = previous.findIndex((session) => session.id === next.id);
      if (index < 0) return [next, ...previous];
      const updated = previous.slice();
      updated[index] = { ...previous[index], ...next };
      return updated;
    });
  }, []);

  const loadAll = useCallback(async () => {
    if (!mountedRef.current) return;
    const generation = ++loadGenerationRef.current;
    setAgentsLoading(true);
    setSessionsLoading(true);
    setAgentsError('');
    setSessionsError('');

    const [agentsResult, sessionsResult] = await Promise.all([
      wrapperResult(api.listAgentSessionAgents()),
      wrapperResult(api.listAgentSessions({ includeArchived: true }))
    ]);

    if (!mountedRef.current || generation !== loadGenerationRef.current) return;

    if (agentsResult.ok && agentsResult.value) {
      const list = Array.isArray(agentsResult.value.agents) ? agentsResult.value.agents : [];
      setAgents(list);
      setDraftAgentKind((previous) =>
        selectInitialAgent(list, previous, agentsResult.value?.defaultAgentKind)
      );
    } else {
      setAgentsError(formatActionError(agentsResult.error, '加载本机 Agent 失败，请重试'));
    }
    setAgentsLoading(false);

    if (sessionsResult.ok && sessionsResult.value) {
      const list = Array.isArray(sessionsResult.value.sessions)
        ? sessionsResult.value.sessions
        : [];
      setSessions(list);
      setSelectedSessionId((previous) => pickSessionId(list, previous));
    } else {
      setSessionsError(formatActionError(sessionsResult.error, '加载主会话列表失败，请重试'));
    }
    setSessionsLoading(false);
  }, []);

  const reloadAgents = useCallback(async (refresh = false) => {
    const seq = ++agentsRequestSeqRef.current;
    setAgentsLoading(true);
    setAgentsError('');
    try {
      const response = await api.listAgentSessionAgents(refresh);
      if (!mountedRef.current || seq !== agentsRequestSeqRef.current) return;
      const list = Array.isArray(response.agents) ? response.agents : [];
      setAgents(list);
      setDraftAgentKind((previous) =>
        selectInitialAgent(list, previous, response.defaultAgentKind)
      );
    } catch (err: unknown) {
      if (!mountedRef.current || seq !== agentsRequestSeqRef.current) return;
      setAgentsError(
        formatActionError(
          err,
          refresh ? '刷新 Agent 状态失败，请重试' : '加载本机 Agent 失败，请重试'
        )
      );
    } finally {
      if (mountedRef.current && seq === agentsRequestSeqRef.current) {
        setAgentsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadGenerationRef.current += 1;
      agentsRequestSeqRef.current += 1;
      pollGenerationRef.current += 1;
      pollTokenRef.current += 1;
      diffTokenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    setDraftWorkspaceId((previous) => {
      if (previous && workspaces.some((workspace) => workspace.id === previous)) return previous;
      return workspaces[0]?.id || '';
    });
  }, [workspaces]);

  useEffect(() => {
    if (selectedAgent && !isAgentAvailable(selectedAgent) && draftAgentKind) {
      setDraftAgentKind(selectInitialAgent(agents, '', ''));
    }
  }, [agents, draftAgentKind, selectedAgent]);

  useEffect(() => {
    if (supportedEfforts.length > 0 && draftEffort && !supportedEfforts.includes(draftEffort)) {
      setDraftEffort('');
    }
  }, [draftEffort, supportedEfforts]);

  useEffect(() => {
    if (selectedSessionId) {
      persistSelectedSessionId(selectedSessionId);
      writeUrlSessionId(selectedSessionId);
    }
  }, [selectedSessionId]);

  useEffect(() => {
    useMainSessionActivityStore.getState().setSessions(sessions);
  }, [sessions]);

  useEffect(() => {
    useMainSessionActivityStore.getState().setSelectedSessionId(selectedSessionId);
  }, [selectedSessionId]);

  const selectSession = useCallback(
    (sessionId: string) => {
      if (sessionId !== selectedSessionId) {
        lastSeqRef.current = 0;
        setEvents([]);
        setEventsLoading(true);
        setEventsError('');
        setEventsReadyFor('');
      }
      setCreatingMode(false);
      setSelectedSessionId(sessionId);
    },
    [selectedSessionId]
  );

  useEffect(() => {
    // Store 可能在本次渲染写回本地选择之前就已经变化，因此读取最新 store 值，
    // 避免闭包中的旧 store 值把用户刚切换的会话又切回去。
    const syncSelectionFromStore = () => {
      const target = useMainSessionActivityStore.getState().selectedSessionId;
      if (!target || target === selectedSessionId) return;
      if (!sessions.some((item) => item.id === target)) return;
      selectSession(target);
    };
    syncSelectionFromStore();
    return useMainSessionActivityStore.subscribe(syncSelectionFromStore);
  }, [selectSession, selectedSessionId, sessions]);

  useEffect(() => {
    if (selectedSessionId) {
      useMainSessionActivityStore.getState().setSessionEvents(selectedSessionId, events);
    }
  }, [events, selectedSessionId]);

  useEffect(() => {
    setStopConfirming(false);
    setStopBusyId('');
    setResumeBusyId('');
    setInterruptBusyId('');
    setHeaderError(null);
    setDiffOpen(false);
    setDiffLoading(false);
    setDiffError('');
    setDiffData(null);
    setLocalPermissionDecisions({});
    setInterruptAfterSend(false);
    diffTokenRef.current += 1;
  }, [selectedSessionId]);

  useEffect(() => {
    if (!selectedSession) {
      setInterruptAfterSend(false);
      return;
    }
    if (selectedSession.status !== 'running' && selectedSession.status !== 'waiting_permission') {
      setInterruptAfterSend(false);
    }
  }, [selectedSession]);

  useEffect(() => {
    if (!selectedSessionId) {
      setEvents([]);
      setEventsLoading(false);
      setEventsError('');
      setEventsReadyFor('');
      return;
    }

    let effectActive = true;
    const sessionId = selectedSessionId;
    const generation = ++pollGenerationRef.current;
    const token = ++pollTokenRef.current;
    pollInFlightRef.current = true;
    lastSeqRef.current = 0;
    setEvents([]);
    setEventsLoading(true);
    setEventsError('');
    setEventsReadyFor('');

    async function loadInitialEvents(): Promise<void> {
      try {
        let cursor = 0;
        let merged: AgentEvent[] = [];
        let lastNextSeq = 0;
        let lastSession: AgentSessionSummary | null = null;
        let sawResponse = false;
        for (let page = 0; page < 10; page += 1) {
          const response = await api.getAgentSessionEvents(sessionId, cursor);
          if (
            !mountedRef.current ||
            !effectActive ||
            generation !== pollGenerationRef.current ||
            selectedIdRef.current !== sessionId
          ) {
            return;
          }
          sawResponse = true;
          if (response.session?.id) lastSession = response.session;
          const incoming = Array.isArray(response.events) ? response.events : [];
          merged = mergeEvents(merged, incoming);
          const responseNextSeq = Number(response.nextSeq);
          const nextCursor =
            Number.isFinite(responseNextSeq) && responseNextSeq >= cursor
              ? responseNextSeq
              : Math.max(cursor, latestEventSeq(incoming));
          lastNextSeq = Math.max(lastNextSeq, nextCursor);
          if (!response.hasMore || incoming.length === 0 || nextCursor <= cursor) break;
          cursor = nextCursor;
        }
        if (!sawResponse) return;
        if (lastSession) applySessionSummary(lastSession);
        setEvents((previous) => mergeEvents(previous, merged));
        lastSeqRef.current = Math.max(latestEventSeq(merged), lastNextSeq);
        setEventsReadyFor(sessionId);
        setEventsError('');
      } catch (err: unknown) {
        if (
          !mountedRef.current ||
          !effectActive ||
          generation !== pollGenerationRef.current ||
          selectedIdRef.current !== sessionId
        ) {
          return;
        }
        setEventsError(formatActionError(err, '加载会话事件失败，请重试'));
      } finally {
        if (pollTokenRef.current === token) pollInFlightRef.current = false;
        if (
          mountedRef.current &&
          effectActive &&
          generation === pollGenerationRef.current &&
          selectedIdRef.current === sessionId
        ) {
          setEventsLoading(false);
        }
      }
    }

    void loadInitialEvents();

    return () => {
      effectActive = false;
      pollGenerationRef.current += 1;
      pollTokenRef.current += 1;
      pollInFlightRef.current = false;
    };
  }, [applySessionSummary, eventsReloadNonce, selectedSessionId]);

  useEffect(() => {
    if (!active || creatingMode || !selectedSessionId || eventsReadyFor !== selectedSessionId) {
      return;
    }

    let cancelled = false;
    const sessionId = selectedSessionId;
    const generation = pollGenerationRef.current;
    const timer = window.setInterval(() => {
      if (
        cancelled ||
        !mountedRef.current ||
        pollInFlightRef.current ||
        selectedIdRef.current !== sessionId
      ) {
        return;
      }
      const since = lastSeqRef.current;
      const token = ++pollTokenRef.current;
      pollInFlightRef.current = true;
      void api
        .getAgentSessionEvents(sessionId, since)
        .then((response) => {
          if (
            cancelled ||
            !mountedRef.current ||
            selectedIdRef.current !== sessionId ||
            generation !== pollGenerationRef.current
          ) {
            return;
          }
          const incoming = Array.isArray(response.events) ? response.events : [];
          setEvents((previous) => mergeEvents(previous, incoming));
          if (response.session?.id) applySessionSummary(response.session);
          const responseNextSeq = Number(response.nextSeq);
          lastSeqRef.current = Math.max(
            since,
            Number.isFinite(responseNextSeq) && responseNextSeq >= 0 ? responseNextSeq : 0,
            latestEventSeq(incoming)
          );
          setEventsError('');
        })
        .catch((err: unknown) => {
          if (
            cancelled ||
            !mountedRef.current ||
            selectedIdRef.current !== sessionId ||
            generation !== pollGenerationRef.current
          ) {
            return;
          }
          setEventsError(formatActionError(err, '同步会话事件失败，请稍后重试'));
        })
        .finally(() => {
          if (pollTokenRef.current === token) pollInFlightRef.current = false;
        });
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      pollTokenRef.current += 1;
      pollInFlightRef.current = false;
      window.clearInterval(timer);
    };
  }, [active, applySessionSummary, creatingMode, eventsReadyFor, selectedSessionId]);

  const loadWork = useCallback(async (sessionId: string, silent = false) => {
    if (!sessionId) return;
    if (workInFlightRef.current) return;
    workInFlightRef.current = true;
    const token = ++workTokenRef.current;
    if (!silent) {
      setWorkLoading(true);
      setWorkError('');
    }
    try {
      const response = await api.getAgentSessionWork(sessionId, 60);
      if (
        !mountedRef.current ||
        token !== workTokenRef.current ||
        selectedIdRef.current !== sessionId
      ) {
        return;
      }
      setWorkData(response);
      workLoadedForRef.current = sessionId;
      setWorkError('');
    } catch (err: unknown) {
      if (
        !mountedRef.current ||
        token !== workTokenRef.current ||
        selectedIdRef.current !== sessionId
      ) {
        return;
      }
      setWorkError(formatActionError(err, '加载任务与活动失败，请重试'));
    } finally {
      if (token === workTokenRef.current) {
        workInFlightRef.current = false;
        if (mountedRef.current) setWorkLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    workTokenRef.current += 1;
    workInFlightRef.current = false;
    workLoadedForRef.current = '';
    setWorkData(null);
    setWorkError('');
    setWorkLoading(false);
  }, [selectedSessionId]);

  useEffect(() => {
    if (!active || !selectedSessionId) return;
    let cancelled = false;
    void loadWork(selectedSessionId, workLoadedForRef.current === selectedSessionId);
    const timer = window.setInterval(
      () => {
        if (cancelled || !mountedRef.current) return;
        if (!workOpen && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          return;
        }
        void loadWork(selectedSessionId, true);
      },
      workOpen ? 2000 : 5000
    );
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [active, loadWork, selectedSessionId, workOpen]);

  function retryThread(): void {
    setEventsError('');
    setEventsReloadNonce((current) => current + 1);
  }

  async function handleRenameSession(sessionId: string, title: string): Promise<void> {
    const nextTitle = title.trim();
    if (!sessionId || !nextTitle || renameInFlightRef.current.has(sessionId)) return;
    renameInFlightRef.current.add(sessionId);
    setRenameBusyId(sessionId);
    setRenameErrorById((previous) => {
      if (!(sessionId in previous)) return previous;
      const next = { ...previous };
      delete next[sessionId];
      return next;
    });
    try {
      const response = await api.renameAgentSession(sessionId, nextTitle);
      if (!mountedRef.current) return;
      if (response.session?.id) applySessionSummary(response.session);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setRenameErrorById((previous) => ({
        ...previous,
        [sessionId]: formatActionError(err, '重命名失败，请重试')
      }));
    } finally {
      renameInFlightRef.current.delete(sessionId);
      if (mountedRef.current) {
        setRenameBusyId((current) => (current === sessionId ? '' : current));
      }
    }
  }

  async function handleArchiveSession(sessionId: string): Promise<void> {
    if (!sessionId || archiveInFlightRef.current.has(sessionId)) return;
    archiveInFlightRef.current.add(sessionId);
    setArchiveBusyIds((previous) =>
      previous.includes(sessionId) ? previous : [...previous, sessionId]
    );
    setArchiveErrorById((previous) => {
      if (!(sessionId in previous)) return previous;
      const next = { ...previous };
      delete next[sessionId];
      return next;
    });
    try {
      const response = await api.archiveAgentSession(sessionId);
      if (!mountedRef.current) return;
      if (response.session?.id) applySessionSummary(response.session);
      if (selectedIdRef.current === sessionId) {
        const remaining = sessions.filter((item) => item.id !== sessionId && !item.archivedAt);
        if (remaining.length > 0) {
          selectSession(remaining[0].id);
        } else {
          setSelectedSessionId('');
          setCreatingMode(true);
        }
      }
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setArchiveErrorById((previous) => ({
        ...previous,
        [sessionId]: formatActionError(err, '归档失败，请重试')
      }));
    } finally {
      archiveInFlightRef.current.delete(sessionId);
      if (mountedRef.current) {
        setArchiveBusyIds((previous) => previous.filter((id) => id !== sessionId));
      }
    }
  }

  async function handleUnarchiveSession(sessionId: string): Promise<void> {
    if (!sessionId || archiveInFlightRef.current.has(sessionId)) return;
    archiveInFlightRef.current.add(sessionId);
    setArchiveBusyIds((previous) =>
      previous.includes(sessionId) ? previous : [...previous, sessionId]
    );
    setArchiveErrorById((previous) => {
      if (!(sessionId in previous)) return previous;
      const next = { ...previous };
      delete next[sessionId];
      return next;
    });
    try {
      const response = await api.unarchiveAgentSession(sessionId);
      if (!mountedRef.current) return;
      if (response.session?.id) applySessionSummary(response.session);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setArchiveErrorById((previous) => ({
        ...previous,
        [sessionId]: formatActionError(err, '取消归档失败，请重试')
      }));
    } finally {
      archiveInFlightRef.current.delete(sessionId);
      if (mountedRef.current) {
        setArchiveBusyIds((previous) => previous.filter((id) => id !== sessionId));
      }
    }
  }

  async function performStop(sessionId: string): Promise<void> {
    if (stopInFlightRef.current.has(sessionId)) return;
    stopInFlightRef.current.add(sessionId);
    setStopConfirming(false);
    setStopBusyId(sessionId);
    setHeaderError(null);
    try {
      const response = await api.stopAgentSession(sessionId);
      if (!mountedRef.current) return;
      if (response.session?.id) applySessionSummary(response.session);
    } catch (err: unknown) {
      if (mountedRef.current && selectedIdRef.current === sessionId) {
        setHeaderError({
          message: formatActionError(err, '停止会话失败，请重试'),
          retry: () => performStop(sessionId)
        });
      }
    } finally {
      stopInFlightRef.current.delete(sessionId);
      if (mountedRef.current) {
        setStopBusyId((current) => (current === sessionId ? '' : current));
      }
    }
  }

  function handleStopClick(): void {
    if (!selectedSession) return;
    if (
      selectedSession.status === 'stopped' ||
      stopBusyId === selectedSession.id ||
      stopInFlightRef.current.has(selectedSession.id)
    ) {
      return;
    }
    if (!stopConfirming) {
      setStopConfirming(true);
      return;
    }
    void performStop(selectedSession.id);
  }

  async function performResume(sessionId: string): Promise<void> {
    if (resumeInFlightRef.current.has(sessionId)) return;
    resumeInFlightRef.current.add(sessionId);
    setResumeBusyId(sessionId);
    setHeaderError(null);
    try {
      const response = await api.resumeAgentSession(sessionId);
      if (!mountedRef.current) return;
      if (response.session?.id) applySessionSummary(response.session);
    } catch (err: unknown) {
      if (mountedRef.current && selectedIdRef.current === sessionId) {
        setHeaderError({
          message: formatActionError(err, '恢复会话失败，请重试'),
          retry: () => performResume(sessionId)
        });
      }
    } finally {
      resumeInFlightRef.current.delete(sessionId);
      if (mountedRef.current) {
        setResumeBusyId((current) => (current === sessionId ? '' : current));
      }
    }
  }

  async function performInterrupt(sessionId: string): Promise<void> {
    if (interruptInFlightRef.current.has(sessionId)) return;
    interruptInFlightRef.current.add(sessionId);
    setInterruptBusyId(sessionId);
    setHeaderError(null);
    try {
      const response = await api.interruptAgentSession(sessionId);
      if (!mountedRef.current) return;
      if (response.session?.id) applySessionSummary(response.session);
    } catch (err: unknown) {
      if (mountedRef.current && selectedIdRef.current === sessionId) {
        setHeaderError({
          message: formatActionError(err, '打断当前回合失败，请重试'),
          retry: () => performInterrupt(sessionId)
        });
      }
    } finally {
      interruptInFlightRef.current.delete(sessionId);
      if (mountedRef.current) {
        setInterruptBusyId((current) => (current === sessionId ? '' : current));
      }
    }
  }

  async function loadDiff(sessionId: string): Promise<void> {
    const token = ++diffTokenRef.current;
    setDiffLoading(true);
    setDiffError('');
    try {
      const response = await api.getAgentSessionDiff(sessionId);
      if (!mountedRef.current || token !== diffTokenRef.current) return;
      setDiffData(response.diff);
    } catch (err: unknown) {
      if (!mountedRef.current || token !== diffTokenRef.current) return;
      setDiffError(formatActionError(err, '加载改动失败，请重试'));
    } finally {
      if (mountedRef.current && token === diffTokenRef.current) setDiffLoading(false);
    }
  }

  function toggleDiff(): void {
    if (!selectedSession) return;
    if (diffOpen) {
      diffTokenRef.current += 1;
      setDiffOpen(false);
      setDiffLoading(false);
      return;
    }
    setDiffOpen(true);
    setDiffData(null);
    setDiffError('');
    void loadDiff(selectedSession.id);
  }

  function closeDiff(): void {
    diffTokenRef.current += 1;
    setDiffOpen(false);
    setDiffLoading(false);
  }

  const respondPermission = useCallback(
    async (requestId: string, decision: PermissionDecision, scope?: string): Promise<void> => {
      const sessionId = selectedSessionId;
      if (!sessionId) throw new Error('未选择会话');
      const key = `${sessionId}:${requestId}`;
      if (permissionInFlightRef.current.has(key)) return;
      permissionInFlightRef.current.add(key);
      try {
        const body: { decision: PermissionDecision; scope?: PermissionScope } = { decision };
        if (scope === 'once' || scope === 'session' || scope === 'project' || scope === 'user') {
          body.scope = scope;
        }
        const response = await api.respondAgentSessionPermission(sessionId, requestId, body);
        if (!mountedRef.current) return;
        if (response.session?.id) applySessionSummary(response.session);
        if (selectedIdRef.current === sessionId) {
          setLocalPermissionDecisions((previous) => ({
            ...previous,
            [requestId]: decision
          }));
          setHeaderError(null);
        }
      } finally {
        permissionInFlightRef.current.delete(key);
      }
    },
    [applySessionSummary, selectedSessionId]
  );

  const applyPermissionSettings = useCallback((settings: AgentPermissionSettings): void => {
    if (!settings || typeof settings !== 'object') return;
    const expired = settings.trustExpired === true;
    const nextAuto = expired ? false : settings.autoAllowAll === true;
    setAutoAllowAll(nextAuto);
    if (typeof settings.autoAllowHighRisk === 'boolean') {
      setAutoAllowHighRisk(settings.autoAllowHighRisk);
    }
    const nextTrustUntil =
      expired || typeof settings.trustUntil !== 'string' || !settings.trustUntil
        ? null
        : settings.trustUntil;
    setTrustUntil(nextTrustUntil);
    if (nextTrustUntil) trustExpiryRef.current = '';
    setTrustRemainingSeconds(
      expired
        ? 0
        : typeof settings.trustRemainingSeconds === 'number' &&
            Number.isFinite(settings.trustRemainingSeconds)
          ? Math.max(0, Math.floor(settings.trustRemainingSeconds))
          : null
    );
    if (settings.lastReceipt !== undefined) {
      setLastReceipt(
        settings.lastReceipt && typeof settings.lastReceipt === 'object'
          ? settings.lastReceipt
          : null
      );
    }
    if (expired) {
      setTrustNotice('信任已到期，已恢复逐项确认');
    } else if (nextAuto) {
      setTrustNotice('');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setTrustNotice('');
    setTrustUntil(null);
    setTrustRemainingSeconds(null);
    setLastReceipt(null);
    setAutoAllowHighRisk(true);
    trustExpiryRef.current = '';
    async function loadPermissionSettings(): Promise<void> {
      if (typeof api.getPermissionSettings !== 'function') return;
      try {
        const response = await api.getPermissionSettings();
        if (cancelled || !mountedRef.current) return;
        if (isFailedSettingsResponse(response)) {
          setAutoAllowAll(false);
          return;
        }
        const settings = response?.settings;
        if (!settings) {
          setAutoAllowAll(false);
          return;
        }
        applyPermissionSettings(settings);
      } catch {
        if (cancelled || !mountedRef.current) return;
        setAutoAllowAll(false);
        setAutoAllowHighRisk(true);
        setTrustUntil(null);
        setTrustRemainingSeconds(null);
        trustExpiryRef.current = '';
      }
    }
    void loadPermissionSettings();
    return () => {
      cancelled = true;
    };
  }, [selectedSessionId, applyPermissionSettings]);

  const selectedSessionStatus = selectedSession?.status || '';

  useEffect(() => {
    if (!autoAllowAll || !selectedSessionId) return;
    // Only a live host waiting for a decision can accept an automatic
    // response; historical entries from exited/archived sessions would POST
    // to a gone host (503 console noise) and must be left untouched.
    if (selectedSessionStatus !== 'waiting_permission') return;
    const skipHighRisk = autoAllowHighRisk === false;
    const pending = extractPermissionEntries(events).filter((entry) => {
      if (entry.resolved || autoPermissionSubmittedRef.current.has(entry.requestId)) return false;
      if (skipHighRisk && entry.request.risk === 'high') return false;
      return true;
    });
    for (const entry of pending) {
      autoPermissionSubmittedRef.current.add(entry.requestId);
      void respondPermission(entry.requestId, 'allow').catch(() => {});
    }
  }, [
    autoAllowAll,
    autoAllowHighRisk,
    events,
    respondPermission,
    selectedSessionId,
    selectedSessionStatus
  ]);

  const trustUntilMs = trustUntil ? Date.parse(trustUntil) : Number.NaN;
  const hasTrustUntil = Boolean(trustUntil) && Number.isFinite(trustUntilMs);
  const trustRemainingLive = hasTrustUntil
    ? Math.max(0, Math.floor((trustUntilMs - trustClock) / 1000))
    : trustRemainingSeconds;

  useEffect(() => {
    if (!autoAllowAll || !hasTrustUntil) return;
    setTrustClock(Date.now());
    const timer = window.setInterval(() => setTrustClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [autoAllowAll, hasTrustUntil, trustUntil]);

  const refreshPermissionSettingsAfterExpiry = useCallback(async (): Promise<void> => {
    if (typeof api.getPermissionSettings !== 'function') return;
    try {
      const response = await api.getPermissionSettings();
      if (!mountedRef.current) return;
      if (isFailedSettingsResponse(response)) return;
      const settings = response?.settings;
      if (!settings) return;
      applyPermissionSettings(settings);
    } catch {
      // 到期后的设置刷新失败静默
    }
  }, [applyPermissionSettings]);

  useEffect(() => {
    if (!autoAllowAll || !hasTrustUntil || trustRemainingLive === null || trustRemainingLive > 0) {
      return;
    }
    const key = trustUntil || '';
    if (!key || trustExpiryRef.current === key) return;
    trustExpiryRef.current = key;
    setAutoAllowAll(false);
    setTrustUntil(null);
    setTrustRemainingSeconds(0);
    setTrustNotice('信任已到期，已恢复逐项确认');
    void refreshPermissionSettingsAfterExpiry();
  }, [
    autoAllowAll,
    hasTrustUntil,
    trustRemainingLive,
    trustUntil,
    refreshPermissionSettingsAfterExpiry
  ]);

  async function toggleAutoAllowAll(): Promise<void> {
    if (autoAllowBusy || autoAllowInFlightRef.current) return;
    if (typeof api.setPermissionSettings !== 'function') {
      setAutoAllowError('切换失败，请重试');
      return;
    }
    const next = !autoAllowAll;
    autoAllowInFlightRef.current = true;
    setAutoAllowBusy(true);
    setAutoAllowError('');
    setTrustNotice('');
    try {
      const response = await api.setPermissionSettings({ autoAllowAll: next });
      if (!mountedRef.current) return;
      if (isFailedSettingsResponse(response)) throw new Error('permission settings failed');
      const settings = response?.settings;
      const value =
        settings && typeof settings.autoAllowAll === 'boolean' ? settings.autoAllowAll : next;
      const receipt =
        response?.receipt && typeof response.receipt === 'object' ? response.receipt : null;
      const merged: AgentPermissionSettings = {
        ...(settings || {}),
        autoAllowAll: value,
        ...(receipt && settings?.lastReceipt === undefined ? { lastReceipt: receipt } : {})
      };
      applyPermissionSettings(merged);
      if (receipt) setLastReceipt(receipt);
      setAutoAllowError('');
    } catch {
      if (!mountedRef.current) return;
      setAutoAllowError('切换失败，请重试');
    } finally {
      autoAllowInFlightRef.current = false;
      if (mountedRef.current) setAutoAllowBusy(false);
    }
  }

  function updateComposerDraft(value: string): void {
    if (!selectedSessionId) return;
    setComposerDrafts((previous) => ({ ...previous, [selectedSessionId]: value }));
    if (sendErrorsBySession[selectedSessionId]) {
      setSendErrorsBySession((previous) => {
        if (!previous[selectedSessionId]) return previous;
        const next = { ...previous };
        delete next[selectedSessionId];
        return next;
      });
    }
  }

  async function submitMessage(): Promise<void> {
    if (!selectedSession) return;
    const sessionId = selectedSession.id;
    const text = (composerDrafts[sessionId] || '').trim();
    if (!text || sendInFlightRef.current.has(sessionId)) return;

    sendInFlightRef.current.add(sessionId);
    setSendingBySession((previous) => ({ ...previous, [sessionId]: true }));
    setSendErrorsBySession((previous) => {
      if (!(sessionId in previous)) return previous;
      const next = { ...previous };
      delete next[sessionId];
      return next;
    });

    const isActiveTurn =
      selectedSession.status === 'running' || selectedSession.status === 'waiting_permission';
    const mode = isActiveTurn
      ? interruptAfterSend
        ? 'interrupt'
        : 'queue'
      : selectedSession.status === 'starting'
        ? 'queue'
        : 'immediate';
    const requestId = createRequestId('main-session');

    try {
      const response = await api.sendAgentSessionMessage(sessionId, {
        text,
        mode,
        requestId
      });
      if (!mountedRef.current) return;
      if (response.session?.id) applySessionSummary(response.session);
      const responseEvent = response.event;
      if (responseEvent && selectedIdRef.current === sessionId) {
        setEvents((previous) => mergeEvents(previous, [responseEvent]));
      }
      setComposerDrafts((previous) => {
        if (!(sessionId in previous)) return previous;
        const next = { ...previous };
        delete next[sessionId];
        return next;
      });
      if (selectedIdRef.current === sessionId) setInterruptAfterSend(false);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setSendErrorsBySession((previous) => ({
        ...previous,
        [sessionId]: formatActionError(err, '发送失败，请重试')
      }));
    } finally {
      sendInFlightRef.current.delete(sessionId);
      if (mountedRef.current) {
        setSendingBySession((previous) => ({ ...previous, [sessionId]: false }));
      }
    }
  }

  function handleComposerKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== 'Enter' || event.shiftKey) return;
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!selectedSessionId || sendingBySession[selectedSessionId]) return;
    void submitMessage();
  }

  function handleComposerSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void submitMessage();
  }

  function handleProviderChanged(providerId: string): void {
    const mapped =
      PROVIDER_AGENT_MAP[
        String(providerId || '')
          .trim()
          .toLowerCase()
      ];
    if (!mapped) return;
    try {
      window.localStorage.setItem(`agent-office.main-session.provider.${mapped}`, providerId);
    } catch {
      // localStorage is optional; session creation still works without a provider preset.
    }
  }

  async function handleCreateSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (createInFlightRef.current) return;
    const workspaceId = draftWorkspaceId.trim();
    const agent = agents.find((item) => item.id === draftAgentKind);
    if (!workspaceId || !agent || !isAgentAvailable(agent)) return;

    const payload: CreateAgentSessionInput = {
      workspaceId,
      agentKind: agent.id,
      permissionMode: draftPermissionMode
    };
    const title = draftTitle.trim();
    const model = draftModel.trim();
    const effort = draftEffort.trim();
    if (title) payload.title = title;
    if (model) payload.model = model;
    if (effort) payload.effort = effort;
    const providerId = storedProviderFor(agent.id);
    if (providerId) payload.providerId = providerId;
    const initialPrompt = draftPrompt.trim();

    createInFlightRef.current = true;
    setCreateBusy(true);
    setCreateError('');
    try {
      const response = await api.createAgentSession(payload);
      if (!mountedRef.current) return;
      const session = response.session;
      if (!session?.id) throw new Error('创建结果缺少会话标识');
      setSessions((previous) => [session, ...previous.filter((item) => item.id !== session.id)]);
      lastSeqRef.current = 0;
      setEvents([]);
      setEventsLoading(true);
      setEventsError('');
      setEventsReadyFor('');
      setSelectedSessionId(session.id);
      setCreatingMode(false);
      setCreateError('');
      setDraftTitle('');
      setDraftModel('');
      setDraftEffort('');
      setDraftPrompt('');
      setHeaderError(null);
      if (initialPrompt) {
        setSendingBySession((previous) => ({ ...previous, [session.id]: true }));
        try {
          const sent = await api.sendAgentSessionMessage(session.id, {
            text: initialPrompt,
            mode: 'immediate',
            requestId: createRequestId('main-session')
          });
          if (mountedRef.current && sent.session?.id) applySessionSummary(sent.session);
        } catch (sendErr: unknown) {
          if (mountedRef.current) {
            setSendErrorsBySession((previous) => ({
              ...previous,
              [session.id]: formatActionError(sendErr, '发送第一句话失败，请重试')
            }));
          }
        } finally {
          if (mountedRef.current) {
            setSendingBySession((previous) => ({ ...previous, [session.id]: false }));
          }
        }
      }
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setCreateError(formatActionError(err, '创建会话失败，请重试'));
    } finally {
      createInFlightRef.current = false;
      if (mountedRef.current) setCreateBusy(false);
    }
  }

  function openCreatePanel(): void {
    setCreatingMode(true);
    setCreateError('');
    setHeaderError(null);
    setStopConfirming(false);
    setDraftTitle('');
    setDraftModel('');
    setDraftEffort('');
    setDraftPrompt('');
  }

  function handleWorkspaceSwitch(workspaceId: string): void {
    if (!workspaceId || workspaceId === selectedSession?.workspaceId) return;
    const existing = sessions.find(
      (session) => session.workspaceId === workspaceId && !session.archivedAt
    );
    if (existing) {
      selectSession(existing.id);
      return;
    }
    setDraftWorkspaceId(workspaceId);
    openCreatePanel();
  }

  async function handleHandoffNewSession(
    input: HandoffNewSessionInput
  ): Promise<{ sessionId: string }> {
    if (!selectedSession) throw new Error('当前没有选中的会话');
    const created = await api.createAgentSession({
      workspaceId: selectedSession.workspaceId,
      agentKind: input.agentKind,
      title: input.title,
      model: input.model || undefined,
      effort: input.effort || undefined,
      permissionMode: selectedSession.permissionMode,
      providerId: selectedSession.providerId
    });
    const createdSession = created.session;
    const newId = createdSession?.id || '';
    if (!newId) throw new Error('创建结果缺少会话标识');
    if (mountedRef.current) applySessionSummary(createdSession);
    try {
      await api.sendAgentSessionMessage(newId, { text: input.handoffText, mode: 'queue' });
    } catch (sendErr: unknown) {
      const detail = formatActionError(sendErr, '请稍后重试');
      throw new Error(`会话已创建（${newId}），但首条交接消息发送失败：${detail}`);
    }
    return { sessionId: newId };
  }

  function handleHandoffCreated(newId: string): void {
    setHandoffOpen(false);
    setQuickAskOpen(false);
    selectSession(newId);
    void api
      .listAgentSessions({ includeArchived: true })
      .then((response) => {
        if (!mountedRef.current) return;
        const list = Array.isArray(response.sessions) ? response.sessions : [];
        if (list.some((item) => item.id === newId)) {
          setSessions(list);
        }
      })
      .catch(() => undefined);
  }

  const fullInitialLoading = sessionsLoading && sessions.length === 0 && !sessionsError;
  const fullSessionsError = !sessionsLoading && Boolean(sessionsError) && sessions.length === 0;
  const showOnboarding =
    creatingMode || (!sessionsLoading && !sessionsError && sessions.length === 0);

  const noAvailableAgents = !agentsLoading && !agentsError && availableAgents.length === 0;

  const composerText = selectedSessionId ? composerDrafts[selectedSessionId] || '' : '';
  const composerSending = Boolean(selectedSessionId && sendingBySession[selectedSessionId]);
  const composerError = selectedSessionId ? sendErrorsBySession[selectedSessionId] || '' : '';
  const stopBusy = Boolean(selectedSession && stopBusyId === selectedSession.id);
  const resumeBusy = Boolean(selectedSession && resumeBusyId === selectedSession.id);
  const interruptBusy = Boolean(selectedSession && interruptBusyId === selectedSession.id);
  const canCreate = Boolean(
    draftWorkspaceId && selectedAgent && isAgentAvailable(selectedAgent) && !createBusy
  );
  const selectedArchived = Boolean(selectedSession?.archivedAt);
  const workSummaryParts = workData?.summary
    ? [
        workData.summary.waitingGates > 0 ? `${workData.summary.waitingGates} 待处理` : '',
        workData.summary.activeWorkers > 0 ? `${workData.summary.activeWorkers} 运行中` : '',
        workData.summary.failedWorkers > 0 ? `${workData.summary.failedWorkers} 失败` : ''
      ].filter(Boolean)
    : [];

  const selectedLastError = normalizeText(selectedSession?.lastError);
  const selectedLastErrorKey =
    selectedSession && selectedLastError ? `${selectedSession.id}:${selectedLastError}` : '';
  const showSessionLastError = Boolean(
    selectedLastErrorKey && !dismissedSessionErrors[selectedLastErrorKey]
  );
  const visibleHeaderError: HeaderErrorState | null =
    headerError ||
    (selectedSession && showSessionLastError
      ? {
          message: `会话错误：${sanitizeEventMessage(selectedLastError)}`,
          retry:
            selectedSession.status === 'exited' || selectedSession.status === 'failed'
              ? () => performResume(selectedSession.id)
              : () => retryThread()
        }
      : null);

  function dismissVisibleHeaderError(): void {
    if (headerError) {
      setHeaderError(null);
      return;
    }
    if (selectedLastErrorKey) {
      setDismissedSessionErrors((previous) => ({
        ...previous,
        [selectedLastErrorKey]: true
      }));
    }
  }

  return (
    <section className="ao-main-session" data-testid="main-session-root">
      {fullInitialLoading ? (
        <div
          className="ao-main-session-state"
          role="status"
          aria-live="polite"
          data-testid="main-session-loading"
        >
          <span className="ao-main-session-spinner" aria-hidden="true" />
          <strong>正在加载主会话…</strong>
          <p>正在检测本机 Agent 并读取会话列表。</p>
        </div>
      ) : fullSessionsError ? (
        <div
          className="ao-main-session-state is-error"
          role="alert"
          data-testid="main-session-load-error"
        >
          <strong>主会话列表加载失败</strong>
          <p>{sessionsError}</p>
          <button
            type="button"
            className="ao-main-session-button is-primary"
            disabled={sessionsLoading}
            data-testid="main-session-retry"
            onClick={() => void loadAll()}
          >
            {sessionsLoading ? '加载中…' : '重试'}
          </button>
        </div>
      ) : (
        <div className={`ao-main-session__layout${diffOpen ? ' has-diff' : ''}`}>
          <aside className="ao-main-session__sidebar" aria-label="主会话列表">
            <div className="ao-main-session__sidebar-head">
              <div className="ao-main-session__sidebar-title">
                <span className="ao-main-session-eyebrow">工作台</span>
                <strong>主会话</strong>
                <span className="ao-main-session-count">{sessions.length}</span>
              </div>
              <button
                type="button"
                className="ao-main-session-button is-primary is-compact"
                data-testid="main-session-new"
                onClick={openCreatePanel}
              >
                新会话
              </button>
            </div>

            <MainSessionList
              sessions={sessions}
              selectedId={creatingMode ? '' : selectedSessionId}
              loading={sessionsLoading}
              error={sessionsError}
              renameBusyId={renameBusyId}
              renameErrorById={renameErrorById}
              archiveBusyIds={archiveBusyIds}
              archiveErrorById={archiveErrorById}
              onSelect={selectSession}
              onRename={(id, title) => void handleRenameSession(id, title)}
              onArchive={(id) => void handleArchiveSession(id)}
              onUnarchive={(id) => void handleUnarchiveSession(id)}
              onRetryLoad={() => void loadAll()}
            />
          </aside>

          <main className="ao-main-session__stage">
            {showOnboarding ? (
              <section
                className="ao-main-session-onboarding"
                aria-labelledby={onboardingTitleId}
                data-testid="main-session-onboarding"
              >
                <div className="ao-main-session-onboarding__intro">
                  <p className="ao-main-session-tagline" aria-hidden="true">
                    星辰记录过去，而我推倒重演。
                  </p>
                  <span className="ao-main-session-eyebrow">主 Agent 会话</span>
                  <h1 id={onboardingTitleId}>创建主会话</h1>
                  <p>选择工作区和本机 Agent，直接在当前工作区开展开发、测试与委派。</p>
                  <button
                    type="button"
                    className="ao-main-session-button is-quiet"
                    data-testid="main-session-onboarding-setup"
                    onClick={() => setSetupOpen(true)}
                  >
                    Agent 与 API Key 设置
                  </button>
                </div>

                {agentsError ? (
                  <div
                    className="ao-main-session-banner is-error"
                    role="alert"
                    data-testid="main-session-agents-error"
                  >
                    <span>{agentsError}</span>
                    <button
                      type="button"
                      className="ao-main-session-inline-button"
                      disabled={agentsLoading}
                      data-testid="main-session-agents-retry"
                      onClick={() => void reloadAgents(true)}
                    >
                      {agentsLoading ? '检测中…' : '重试'}
                    </button>
                  </div>
                ) : null}

                <form className="ao-main-session-create-form" onSubmit={handleCreateSubmit}>
                  <div className="ao-main-session-form-grid">
                    <label className="ao-main-session-field">
                      <span>工作区</span>
                      <select
                        data-testid="main-session-workspace"
                        value={draftWorkspaceId}
                        disabled={workspaces.length === 0 || createBusy}
                        onChange={(event) => setDraftWorkspaceId(event.target.value)}
                      >
                        {workspaces.length === 0 ? (
                          <option value="">暂无工作区</option>
                        ) : (
                          workspaces.map((workspace) => (
                            <option key={workspace.id} value={workspace.id}>
                              {formatWorkspaceName(workspace)}
                            </option>
                          ))
                        )}
                      </select>
                    </label>
                  </div>

                  {workspaces.length === 0 ? (
                    <p
                      className="ao-main-session-guidance"
                      role="status"
                      data-testid="main-session-workspace-empty"
                    >
                      请先在侧栏或「主机/工作区/多仓」添加工作区
                    </p>
                  ) : null}

                  <fieldset
                    className="ao-main-session-agent-fieldset"
                    aria-label="选择 Agent"
                    disabled={createBusy}
                  >
                    <div className="ao-main-session-agent-fieldset__head">
                      <span className="ao-main-session-agent-fieldset__label">Agent</span>
                      <button
                        type="button"
                        className="ao-main-session-button is-compact"
                        disabled={agentsLoading || createBusy}
                        aria-busy={agentsLoading || undefined}
                        data-testid="main-session-refresh-agents"
                        onClick={() => void reloadAgents(true)}
                      >
                        {agentsLoading ? '检测中…' : '刷新检测'}
                      </button>
                    </div>
                    <div
                      className="ao-main-session-agent-list"
                      role="radiogroup"
                      aria-label="选择 Agent"
                    >
                      {agentsLoading && agents.length === 0 ? (
                        <p className="ao-main-session-agent-loading" role="status">
                          正在检测本机 Agent…
                        </p>
                      ) : agents.length === 0 ? (
                        <p className="ao-main-session-agent-loading">未检测到本机 Agent。</p>
                      ) : (
                        agents.map((agent) => {
                          const available = isAgentAvailable(agent);
                          const selected = draftAgentKind === agent.id && available;
                          return (
                            <button
                              key={agent.id}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              className={`ao-main-session-agent-card${
                                selected ? ' is-selected' : ''
                              }${available ? '' : ' is-unavailable'}`}
                              disabled={!available || createBusy}
                              data-testid={`main-session-agent-${agent.id}`}
                              onClick={() => setDraftAgentKind(agent.id)}
                            >
                              <span className="ao-main-session-agent-card__top">
                                <strong>{agent.name || agent.id}</strong>
                                <span
                                  className="ao-main-session-agent-status"
                                  data-available={available}
                                >
                                  {formatAgentAvailability(agent)}
                                </span>
                              </span>
                              <span className="ao-main-session-agent-card__reason">
                                {formatAgentReason(agent)}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </fieldset>

                  {noAvailableAgents ? (
                    <div
                      className="ao-main-session-guidance is-warning"
                      role="status"
                      data-testid="main-session-no-agents"
                    >
                      暂无可用的本机 Agent。请先安装并登录 Claude Code 或 Codex
                      CLI，再点击「刷新检测」。
                    </div>
                  ) : null}

                  <div className="ao-main-session-prompt-block">
                    <div className="ao-main-session-prompt-head">
                      <label htmlFor={`${baseId}-initial-prompt`}>第一句话（可选）</label>
                      <span>点击模板快速填入，创建后会自动发送给主 Agent。</span>
                    </div>
                    <div
                      className="ao-main-session-prompt-chips"
                      role="group"
                      aria-label="常用任务模板"
                    >
                      {QUICK_PROMPTS.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className="ao-main-session-button is-compact"
                          data-testid={`main-session-prompt-${item.id}`}
                          disabled={createBusy}
                          aria-pressed={draftPrompt.trim() === item.prompt}
                          onClick={() => {
                            setDraftPrompt(item.prompt);
                            initialPromptRef.current?.focus();
                          }}
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                    <textarea
                      id={`${baseId}-initial-prompt`}
                      ref={initialPromptRef}
                      className="ao-main-session-prompt-input"
                      data-testid="main-session-initial-prompt"
                      rows={2}
                      value={draftPrompt}
                      disabled={createBusy}
                      placeholder="例如：帮我修复登录按钮点击无响应，并补上回归测试（可留空，创建后再输入）"
                      onChange={(event) => setDraftPrompt(event.target.value)}
                    />
                  </div>

                  <details
                    className="ao-main-session-advanced"
                    open={createAdvancedOpen}
                    data-testid="main-session-advanced"
                    onToggle={(event) =>
                      setCreateAdvancedOpen((event.currentTarget as HTMLDetailsElement).open)
                    }
                  >
                    <summary>
                      <span>更多设置</span>
                      <span className="ao-main-session-advanced__summary">
                        {formatPermissionMode(draftPermissionMode, true)}
                        {draftModel.trim() ? ` · 模型 ${draftModel.trim()}` : ''}
                        {draftEffort ? ` · ${draftEffort}` : ''}
                      </span>
                    </summary>
                    <div className="ao-main-session-form-grid is-three">
                      <label className="ao-main-session-field">
                        <span>标题（可选）</span>
                        <input
                          type="text"
                          data-testid="main-session-title"
                          value={draftTitle}
                          disabled={createBusy}
                          placeholder="例如：修复登录回跳"
                          onChange={(event) => setDraftTitle(event.target.value)}
                        />
                      </label>

                      <label className="ao-main-session-field">
                        <span>模型（可选）</span>
                        <input
                          type="text"
                          data-testid="main-session-model"
                          value={draftModel}
                          disabled={createBusy}
                          placeholder="留空使用默认模型"
                          onChange={(event) => setDraftModel(event.target.value)}
                        />
                      </label>

                      <label className="ao-main-session-field">
                        <span>推理强度（可选）</span>
                        {supportedEfforts.length > 0 ? (
                          <select
                            data-testid="main-session-effort"
                            value={draftEffort}
                            disabled={createBusy}
                            onChange={(event) => setDraftEffort(event.target.value)}
                          >
                            <option value="">默认</option>
                            {supportedEfforts.map((effort) => (
                              <option key={effort} value={effort}>
                                {effort}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            data-testid="main-session-effort"
                            value={draftEffort}
                            disabled={createBusy}
                            placeholder="例如 low / medium / high"
                            onChange={(event) => setDraftEffort(event.target.value)}
                          />
                        )}
                      </label>

                      <label className="ao-main-session-field">
                        <span>权限模式</span>
                        <select
                          data-testid="main-session-permission"
                          value={draftPermissionMode}
                          disabled={createBusy}
                          onChange={(event) =>
                            setDraftPermissionMode(event.target.value as AgentPermissionMode)
                          }
                        >
                          {PERMISSION_MODES.map((mode) => (
                            <option key={mode} value={mode}>
                              {formatPermissionMode(mode)}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </details>

                  {createBusy ? (
                    <div
                      className="ao-main-session-starting"
                      role="status"
                      aria-live="polite"
                      data-testid="main-session-starting"
                    >
                      <span className="ao-main-session-spinner" aria-hidden="true" />
                      <span>正在启动会话：创建工作区会话 → 启动 Agent → 发送第一句话…</span>
                    </div>
                  ) : null}

                  {createError ? (
                    <div
                      className="ao-main-session-banner is-error"
                      role="alert"
                      data-testid="main-session-create-error"
                    >
                      {createError}
                    </div>
                  ) : null}

                  <div className="ao-main-session-create-actions">
                    <p>会话创建后可随时停止、恢复，并在消息中排队或打断当前回合。</p>
                    <button
                      type="submit"
                      className="ao-main-session-button is-primary"
                      disabled={!canCreate}
                      aria-busy={createBusy || undefined}
                      data-testid="main-session-create"
                    >
                      {createBusy ? '创建中…' : draftPrompt.trim() ? '创建并开始' : '创建会话'}
                    </button>
                  </div>
                </form>
              </section>
            ) : selectedSession ? (
              <section
                className="ao-main-session-view"
                data-testid="main-session-view"
                aria-label={`${formatSessionTitle(selectedSession)} 会话`}
              >
                <header className="ao-main-session-header">
                  <div className="ao-main-session-header__main">
                    <div className="ao-main-session-header__title">
                      <h1>{formatSessionTitle(selectedSession)}</h1>
                      <span
                        className="ao-main-session-status-badge"
                        data-tone={statusTone(selectedSession.status)}
                        data-testid="main-session-status"
                      >
                        {formatSessionStatus(selectedSession.status)}
                      </span>
                      {selectedArchived ? (
                        <span
                          className="ao-main-session-archived-badge"
                          data-testid="main-session-archived-badge"
                        >
                          已归档
                        </span>
                      ) : null}
                    </div>
                    <div className="ao-main-session-header__meta">
                      <label className="ao-main-session-workspace-switch">
                        <span className="ao-main-session-workspace-switch__label">工作区</span>
                        <select
                          data-testid="main-session-workspace-switch"
                          aria-label="切换工作区"
                          value={selectedSession.workspaceId}
                          disabled={workspaces.length === 0}
                          onChange={(event) => handleWorkspaceSwitch(event.target.value)}
                        >
                          {workspaces.map((workspace) => (
                            <option key={workspace.id} value={workspace.id}>
                              {formatWorkspaceName(workspace)}
                            </option>
                          ))}
                          {selectedSession.workspaceId &&
                          !workspaces.some(
                            (workspace) => workspace.id === selectedSession.workspaceId
                          ) ? (
                            <option value={selectedSession.workspaceId}>
                              {formatWorkspaceName(selectedSession)}
                            </option>
                          ) : null}
                        </select>
                      </label>
                      <span>{formatSessionAgentMeta(selectedSession)}</span>
                      <span>
                        权限：{formatPermissionMode(selectedSession.permissionMode, true)}
                      </span>
                      {!selectedArchived ? (
                        <ContextMeter
                          sessionId={selectedSession.id}
                          loadContext={(id) =>
                            api.getAgentSessionContext(id).then((response) => response.context)
                          }
                          onOpenHandoff={() => {
                            setQuickAskOpen(false);
                            setHandoffOpen(true);
                          }}
                          refreshKey={selectedSession.lastSeq}
                        />
                      ) : null}
                    </div>
                  </div>
                  <div className="ao-main-session-header__actions">
                    {!selectedArchived ? (
                      <button
                        type="button"
                        className="ao-main-session-button is-quiet"
                        data-testid="main-session-quick-ask-open"
                        onClick={() => {
                          setHandoffOpen(false);
                          setQuickAskOpen(true);
                        }}
                      >
                        快问快答
                      </button>
                    ) : null}
                    {selectedArchived ? (
                      <button
                        type="button"
                        className="ao-main-session-button is-primary"
                        disabled={archiveBusyIds.includes(selectedSession.id)}
                        aria-busy={archiveBusyIds.includes(selectedSession.id) || undefined}
                        data-testid="main-session-unarchive"
                        onClick={() => void handleUnarchiveSession(selectedSession.id)}
                      >
                        {archiveBusyIds.includes(selectedSession.id) ? '处理中…' : '取消归档'}
                      </button>
                    ) : null}
                    {!selectedArchived &&
                    (selectedSession.status === 'exited' || selectedSession.status === 'failed') ? (
                      <button
                        type="button"
                        className="ao-main-session-button is-primary"
                        disabled={resumeBusy}
                        aria-busy={resumeBusy || undefined}
                        data-testid="main-session-resume"
                        onClick={() => void performResume(selectedSession.id)}
                      >
                        {resumeBusy ? '恢复中…' : '恢复会话'}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="ao-main-session-button is-quiet"
                      data-testid="main-session-setup-open"
                      onClick={() => setSetupOpen(true)}
                    >
                      设置
                    </button>
                    <button
                      type="button"
                      className="ao-main-session-button is-quiet"
                      data-testid="main-session-permissions-open"
                      onClick={() => setPermissionsOpen(true)}
                    >
                      权限
                    </button>
                    <button
                      type="button"
                      className="ao-main-session-button is-quiet"
                      data-testid="main-session-audit-open"
                      onClick={() => setAuditOpen(true)}
                    >
                      审计
                    </button>
                    <button
                      type="button"
                      className="ao-main-session-button is-quiet"
                      data-testid="main-session-files-open"
                      onClick={() => {
                        setTerminalOpen(false);
                        setFilesOpen(true);
                      }}
                    >
                      文件
                    </button>
                    <button
                      type="button"
                      className="ao-main-session-button is-quiet"
                      data-testid="main-session-terminal-open"
                      onClick={() => {
                        setFilesOpen(false);
                        setTerminalOpen(true);
                      }}
                    >
                      终端
                    </button>
                    {!selectedArchived ? (
                      <button
                        type="button"
                        className="ao-main-session-button"
                        data-testid="main-session-dispatch-open"
                        onClick={() => setDispatchOpen(true)}
                      >
                        派 Worker
                      </button>
                    ) : null}
                    {!selectedArchived ? (
                      <button
                        type="button"
                        className="ao-main-session-button"
                        data-testid="main-session-changes-open"
                        onClick={() => setChangesOpen(true)}
                      >
                        提交 / 回滚
                      </button>
                    ) : null}
                    {!selectedArchived ? (
                      <button
                        type="button"
                        className={`ao-main-session-button${
                          stopConfirming ? ' is-danger-solid' : ''
                        }`}
                        disabled={selectedSession.status === 'stopped' || stopBusy}
                        aria-busy={stopBusy || undefined}
                        data-confirming={stopConfirming || undefined}
                        data-testid="main-session-stop"
                        onClick={handleStopClick}
                      >
                        {stopBusy
                          ? '停止中…'
                          : selectedSession.status === 'stopped'
                            ? '已停止'
                            : stopConfirming
                              ? '确认停止'
                              : '停止会话'}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="ao-main-session-button"
                      aria-expanded={workOpen}
                      data-testid="main-session-work-toggle"
                      onClick={() => setWorkOpen((current) => !current)}
                    >
                      任务与活动
                      {workSummaryParts.length > 0 ? (
                        <span className="ao-main-session-work-badge">
                          {workSummaryParts.join(' · ')}
                        </span>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      className="ao-main-session-button"
                      aria-expanded={diffOpen}
                      aria-controls={diffOpen ? 'main-session-diff-panel' : undefined}
                      data-testid="main-session-diff-toggle"
                      onClick={toggleDiff}
                    >
                      {diffOpen ? '收起改动' : '查看改动'}
                    </button>
                    {onOpenLegacyRun ? (
                      <button
                        type="button"
                        className="ao-main-session-button is-quiet"
                        data-testid="main-session-legacy"
                        onClick={() => onOpenLegacyRun()}
                      >
                        任务板 / Run…
                      </button>
                    ) : null}
                  </div>
                </header>

                {agentsError ? (
                  <div
                    className="ao-main-session-banner is-error"
                    role="alert"
                    data-testid="main-session-agents-error"
                  >
                    <span>{agentsError}</span>
                    <button
                      type="button"
                      className="ao-main-session-inline-button"
                      disabled={agentsLoading}
                      data-testid="main-session-agents-retry"
                      onClick={() => void reloadAgents(true)}
                    >
                      {agentsLoading ? '检测中…' : '重试'}
                    </button>
                  </div>
                ) : null}

                {visibleHeaderError ? (
                  <div
                    className="ao-main-session-banner is-error"
                    role="alert"
                    data-testid="main-session-error"
                  >
                    <span>{visibleHeaderError.message}</span>
                    <span className="ao-main-session-banner__actions">
                      <button
                        type="button"
                        className="ao-main-session-inline-button"
                        data-testid="main-session-error-retry"
                        onClick={() => void visibleHeaderError.retry?.()}
                      >
                        重试
                      </button>
                      <button
                        type="button"
                        className="ao-main-session-inline-button"
                        data-testid="main-session-error-close"
                        onClick={dismissVisibleHeaderError}
                      >
                        关闭
                      </button>
                    </span>
                  </div>
                ) : null}

                <MainSessionWorkerBar
                  sessionId={selectedSession.id}
                  refreshKey={workerRefreshKey}
                  pollMs={active ? 3000 : 0}
                  onOpenWorker={(worker) => {
                    if (worker.dispatchId) {
                      setWorkerDrawer({
                        dispatchId: worker.dispatchId,
                        title: worker.title,
                        focusGateId: worker.gates?.[0]?.id
                      });
                    } else if (worker.runId) {
                      onOpenLegacyRun?.(worker.runId);
                    }
                  }}
                  onOpenDispatch={selectedArchived ? undefined : () => setDispatchOpen(true)}
                  onOpenBoard={(runId) => onOpenLegacyRun?.(runId)}
                  onChanged={() => setWorkerRefreshKey((key) => key + 1)}
                />

                <SessionThread
                  key={selectedSession.id}
                  session={selectedSession}
                  events={events}
                  loading={eventsLoading}
                  error={eventsError}
                  localPermissionDecisions={localPermissionDecisions}
                  onRetry={retryThread}
                  onRespondPermission={respondPermission}
                />

                {selectedArchived ? (
                  <div
                    className="ao-main-session-archived-note"
                    role="status"
                    data-testid="main-session-archived-note"
                  >
                    <span>会话已归档，取消归档后可继续发送消息。</span>
                    <button
                      type="button"
                      className="ao-main-session-button is-primary"
                      disabled={archiveBusyIds.includes(selectedSession.id)}
                      aria-busy={archiveBusyIds.includes(selectedSession.id) || undefined}
                      onClick={() => void handleUnarchiveSession(selectedSession.id)}
                    >
                      {archiveBusyIds.includes(selectedSession.id) ? '处理中…' : '取消归档并继续'}
                    </button>
                  </div>
                ) : (
                  <form
                    className="ao-main-session-composer"
                    data-testid="main-session-composer"
                    onSubmit={handleComposerSubmit}
                  >
                    <div className="ao-main-session-composer__top">
                      <label
                        className="ao-main-session-composer__label"
                        htmlFor={`${baseId}-input`}
                      >
                        发消息给主 Agent
                      </label>
                      {selectedSession.status === 'running' ||
                      selectedSession.status === 'waiting_permission' ? (
                        <label className="ao-main-session-mode-toggle">
                          <input
                            type="checkbox"
                            data-testid="main-session-mode-interrupt"
                            checked={interruptAfterSend}
                            disabled={composerSending}
                            onChange={(event) => setInterruptAfterSend(event.target.checked)}
                          />
                          <span>打断当前回合后发送</span>
                        </label>
                      ) : null}
                    </div>
                    <textarea
                      id={`${baseId}-input`}
                      data-testid="main-session-composer-input"
                      value={composerText}
                      disabled={composerSending}
                      rows={3}
                      placeholder="给主 Agent 发消息…（Enter 发送，Shift+Enter 换行）"
                      onChange={(event) => updateComposerDraft(event.target.value)}
                      onKeyDown={handleComposerKeyDown}
                    />

                    {composerError ? (
                      <div
                        className="ao-main-session-inline-error"
                        role="alert"
                        data-testid="main-session-composer-error"
                      >
                        <span>{composerError}</span>
                        <button
                          type="button"
                          className="ao-main-session-inline-button"
                          disabled={composerSending}
                          data-testid="main-session-composer-retry"
                          onClick={() => void submitMessage()}
                        >
                          重试
                        </button>
                      </div>
                    ) : null}

                    <div className="ao-main-session-composer__status">
                      {Number(selectedSession.queuedCount) > 0 ||
                      selectedSession.status === 'running' ? (
                        <span className="ao-main-session-queue-note" role="status">
                          {interruptAfterSend
                            ? '发送将先打断当前回合'
                            : Number(selectedSession.queuedCount) > 0
                              ? `已排队，等待当前回合结束（${
                                  Number(selectedSession.queuedCount) || 0
                                } 条）`
                              : '主 Agent 运行中，发送的消息会排队等待当前回合结束'}
                        </span>
                      ) : null}
                      <span className={`ao-main-session-auto-allow${autoAllowAll ? ' is-on' : ''}`}>
                        <span>自动允许</span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={autoAllowAll}
                          aria-label="自动允许所有权限请求"
                          className={`ao-switch ao-switch--compact${autoAllowAll ? ' is-on' : ''}`}
                          data-testid="main-session-auto-allow-switch"
                          disabled={autoAllowBusy}
                          onClick={() => void toggleAutoAllowAll()}
                        >
                          <span className="ao-switch__knob" aria-hidden="true" />
                        </button>
                      </span>
                      {autoAllowError ? (
                        <span
                          className="ao-main-session-auto-allow__error"
                          role="alert"
                          data-testid="main-session-auto-allow-error"
                        >
                          {autoAllowError}
                        </span>
                      ) : null}
                      {autoAllowAll ? (
                        <span
                          className="ao-main-session-trust-mode"
                          data-testid="main-session-trust-mode"
                        >
                          {autoAllowHighRisk === false ? '仅低 / 中风险' : '含高风险'}
                        </span>
                      ) : null}
                      {autoAllowAll &&
                      hasTrustUntil &&
                      trustRemainingLive !== null &&
                      trustRemainingLive > 0 ? (
                        <span
                          className="ao-main-session-trust-countdown"
                          data-testid="main-session-trust-countdown"
                          title={`信任剩余 ${formatTrustCountdown(
                            trustRemainingLive
                          )}（到期自动恢复逐项确认）`}
                          aria-label={`信任剩余 ${formatTrustCountdown(
                            trustRemainingLive
                          )}（到期自动恢复逐项确认）`}
                        >
                          信任剩余 {formatTrustCountdown(trustRemainingLive)}
                        </span>
                      ) : null}
                      {trustNotice ? (
                        <span
                          className="ao-main-session-trust-notice"
                          role="status"
                          data-testid="main-session-trust-notice"
                        >
                          {trustNotice}
                        </span>
                      ) : null}
                      {!autoAllowAll && lastReceipt ? (
                        <span
                          className="ao-main-session-trust-receipt"
                          role="status"
                          data-testid="main-session-trust-receipt"
                        >
                          {permissionTrustReceiptText(lastReceipt, { compact: true })}
                        </span>
                      ) : null}
                      <span className="ao-main-session-composer__hint">
                        权限：{formatPermissionMode(selectedSession.permissionMode, true)} · 模型：
                        {selectedSession.model || '默认'}
                        {selectedSession.effort ? ` · ${selectedSession.effort}` : ''}
                      </span>
                    </div>

                    <div className="ao-main-session-composer__actions">
                      {selectedSession.status === 'running' ? (
                        <button
                          type="button"
                          className="ao-main-session-button is-danger"
                          disabled={interruptBusy}
                          aria-busy={interruptBusy || undefined}
                          data-testid="main-session-interrupt"
                          onClick={() => void performInterrupt(selectedSession.id)}
                        >
                          {interruptBusy ? '打断中…' : '打断当前回合'}
                        </button>
                      ) : (
                        <span />
                      )}
                      <button
                        type="submit"
                        className="ao-main-session-button is-primary"
                        disabled={composerSending || !composerText.trim()}
                        aria-busy={composerSending || undefined}
                        data-testid="main-session-composer-send"
                      >
                        {composerSending ? '发送中…' : '发送'}
                      </button>
                    </div>
                  </form>
                )}
              </section>
            ) : (
              <div className="ao-main-session-state" role="status">
                <strong>请选择一个主会话</strong>
                <p>从左侧选择已有会话，或点击「新会话」创建。</p>
              </div>
            )}
          </main>

          {diffOpen && selectedSession ? (
            <aside
              id="main-session-diff-panel"
              className="ao-main-session-diff"
              aria-label="会话改动"
              data-testid="main-session-diff-panel"
            >
              <header className="ao-main-session-diff__head">
                <div>
                  <span className="ao-main-session-eyebrow">工作区改动</span>
                  <h2>未提交改动</h2>
                </div>
                <div className="ao-main-session-diff__actions">
                  <button
                    type="button"
                    className="ao-main-session-button is-compact"
                    disabled={diffLoading}
                    aria-busy={diffLoading || undefined}
                    data-testid="main-session-diff-refresh"
                    onClick={() => void loadDiff(selectedSession.id)}
                  >
                    {diffLoading ? '刷新中…' : '刷新'}
                  </button>
                  <button
                    type="button"
                    className="ao-main-session-button is-compact is-quiet"
                    data-testid="main-session-diff-close"
                    onClick={closeDiff}
                  >
                    关闭
                  </button>
                </div>
              </header>

              <div className="ao-main-session-diff__body">
                {diffLoading ? (
                  <div className="ao-main-session-thread-loading" role="status">
                    正在读取工作区改动…
                  </div>
                ) : diffError ? (
                  <div
                    className="ao-main-session-banner is-error"
                    role="alert"
                    data-testid="main-session-diff-error"
                  >
                    <span>{diffError}</span>
                    <button
                      type="button"
                      className="ao-main-session-inline-button"
                      data-testid="main-session-diff-retry"
                      onClick={() => void loadDiff(selectedSession.id)}
                    >
                      重试
                    </button>
                  </div>
                ) : diffOverview?.empty ? (
                  <div
                    className="ao-main-session-diff-empty"
                    role="status"
                    data-testid="main-session-diff-empty"
                  >
                    工作区暂无未提交改动
                  </div>
                ) : diffOverview ? (
                  <>
                    {diffOverview.summary ? (
                      <p className="ao-main-session-diff__summary">{diffOverview.summary}</p>
                    ) : null}
                    {diffOverview.stat ? (
                      <pre
                        className="ao-main-session-diff__stat"
                        tabIndex={0}
                        data-testid="main-session-diff-stat"
                      >
                        {diffOverview.stat}
                      </pre>
                    ) : null}
                    {diffOverview.files.length > 0 ? (
                      <ul className="ao-main-session-diff__files">
                        {diffOverview.files.map((file, index) => (
                          <li key={`${file.path}-${index}`}>
                            <span className="ao-main-session-diff__file-path">{file.path}</span>
                            <span className="ao-main-session-diff__file-meta">
                              {file.status || '修改'}
                              {typeof file.additions === 'number' ? ` +${file.additions}` : ''}
                              {typeof file.deletions === 'number' ? ` -${file.deletions}` : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {diffOverview.patch ? (
                      <pre
                        className="ao-main-session-diff__patch"
                        tabIndex={0}
                        data-testid="main-session-diff-patch"
                      >
                        {diffOverview.patch}
                      </pre>
                    ) : (
                      <p className="ao-main-session-diff-empty">暂无可展示的补丁内容</p>
                    )}
                    {diffOverview.truncated ? (
                      <p className="ao-main-session-diff-truncated" role="status">
                        补丁内容较长，当前结果已截断。
                      </p>
                    ) : null}
                  </>
                ) : null}
              </div>
            </aside>
          ) : null}
        </div>
      )}
      {setupOpen ? (
        <MainSessionSetupPanel
          open
          onClose={() => setSetupOpen(false)}
          onProviderChanged={handleProviderChanged}
        />
      ) : null}
      {selectedSession ? (
        <PermissionPolicyModal
          open={permissionsOpen}
          onClose={() => setPermissionsOpen(false)}
          sessionId={selectedSession.id}
          workspaceId={selectedSession.workspaceId}
          autoAllowAll={autoAllowAll}
          autoAllowHighRisk={autoAllowHighRisk}
          trustUntil={trustUntil}
          trustRemainingSeconds={trustRemainingSeconds}
          lastReceipt={lastReceipt}
          onAutoAllowAllChange={(value) => {
            setAutoAllowAll(value);
            setAutoAllowError('');
          }}
          onSettingsChange={applyPermissionSettings}
        />
      ) : null}
      {selectedSession ? (
        <PermissionAuditPanel
          open={auditOpen}
          sessionId={selectedSession.id}
          onClose={() => setAuditOpen(false)}
        />
      ) : null}
      {selectedSession && !selectedArchived ? (
        <WorkerDispatchPanel
          open={dispatchOpen}
          sessionId={selectedSession.id}
          workspaceName={selectedSession.workspaceName || selectedSession.workspaceId}
          defaultAgentKind={draftAgentKind || selectedSession.agentKind}
          onClose={() => setDispatchOpen(false)}
          onDispatched={(result: DispatchAgentSessionWorkerResponse) => {
            setDispatchOpen(false);
            setWorkerRefreshKey((key) => key + 1);
            const dispatchId = String(result.dispatch?.id || '');
            if (dispatchId) {
              setWorkerDrawer({
                dispatchId,
                title: result.task?.title || result.run?.objective || ''
              });
            }
          }}
        />
      ) : null}
      {selectedSession ? (
        <MainSessionFilesPanel
          open={filesOpen}
          sessionId={selectedSession.id}
          workspaceName={selectedSession.workspaceName || selectedSession.workspaceId}
          readOnly={selectedArchived}
          onClose={() => setFilesOpen(false)}
          onChanged={() => {
            if (diffOpen) void loadDiff(selectedSession.id);
          }}
        />
      ) : null}
      {selectedSession ? (
        <MainSessionTerminalPanel
          open={terminalOpen}
          sessionId={selectedSession.id}
          workspaceName={selectedSession.workspaceName || selectedSession.workspaceId}
          readOnly={selectedArchived}
          onClose={() => setTerminalOpen(false)}
        />
      ) : null}
      {selectedSession ? (
        <WorkerDetailDrawer
          open={Boolean(workerDrawer)}
          sessionId={selectedSession.id}
          dispatchId={workerDrawer?.dispatchId || null}
          initialTitle={workerDrawer?.title}
          focusGateId={workerDrawer?.focusGateId}
          pollMs={active ? 3000 : 0}
          onClose={() => setWorkerDrawer(null)}
          onChanged={() => setWorkerRefreshKey((key) => key + 1)}
          onOpenBoard={(runId) => {
            setWorkerDrawer(null);
            onOpenLegacyRun?.(runId);
          }}
        />
      ) : null}
      {changesOpen && selectedSession && !selectedArchived ? (
        <MainSessionChangesPanel
          sessionId={selectedSession.id}
          open
          onClose={() => setChangesOpen(false)}
          onChanged={() => {
            if (diffOpen) void loadDiff(selectedSession.id);
          }}
          onSessionUpdated={(session) =>
            setSessions((previous) =>
              previous.map((item) => (item.id === session.id ? session : item))
            )
          }
        />
      ) : null}
      {selectedSession && !selectedArchived ? (
        <QuickAskPanel
          open={quickAskOpen}
          sessionId={selectedSession.id}
          sessionTitle={selectedSession.title}
          ask={async (id, question) => {
            const response = await api.quickAskAgentSession(id, { question });
            return {
              answer: response.answer,
              model: response.model,
              provider: response.provider,
              tokensIn: response.tokensIn,
              tokensOut: response.tokensOut,
              durationMs: response.durationMs,
              pack: response.pack
            };
          }}
          onClose={() => setQuickAskOpen(false)}
        />
      ) : null}
      {selectedSession && !selectedArchived ? (
        <SessionHandoffDialog
          open={handoffOpen}
          sessionId={selectedSession.id}
          session={{
            workspaceId: selectedSession.workspaceId,
            agentKind: selectedSession.agentKind,
            title: selectedSession.title,
            model: selectedSession.model,
            effort: selectedSession.effort,
            permissionMode: selectedSession.permissionMode,
            providerId: selectedSession.providerId
          }}
          buildHandoff={(id, budget) =>
            api.buildAgentSessionHandoff(id, { budgetTokens: budget }).then((r) => r.handoff)
          }
          newSession={handleHandoffNewSession}
          onClose={() => setHandoffOpen(false)}
          onCreated={handleHandoffCreated}
        />
      ) : null}
      {selectedSession ? (
        <MainSessionWorkPanel
          open={workOpen}
          sessionId={selectedSession.id}
          work={workData}
          loading={workLoading}
          error={workError}
          onClose={() => setWorkOpen(false)}
          onRetry={() => void loadWork(selectedSession.id, false)}
          onOpenRun={(runId) => onOpenLegacyRun?.(runId)}
          onCreateRun={
            onCreateRun
              ? () =>
                  onCreateRun({
                    workspaceId: selectedSession.workspaceId,
                    mainSessionId: selectedSession.id
                  })
              : undefined
          }
        />
      ) : null}
    </section>
  );
}
