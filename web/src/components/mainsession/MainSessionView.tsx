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
  AgentRuntimeInfo,
  AgentSessionDiff,
  AgentSessionSummary,
  CreateAgentSessionInput,
  Workspace
} from '../../api/types';
import { createRequestId } from '../../utils/format';
import { SessionThread, type PermissionDecision } from './SessionThread';
import { MainSessionSetupPanel } from './MainSessionSetupPanel';
import { MainSessionChangesPanel } from './MainSessionChangesPanel';
import {
  buildSessionDiffOverview,
  extractPermissionEntries,
  formatActionError,
  formatAgentAvailability,
  formatAgentReason,
  formatPermissionMode,
  formatRelativeOrLocalTime,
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

function readStoredSelectedSessionId(): string {
  try {
    return normalizeText(window.localStorage.getItem(SELECTED_SESSION_STORAGE_KEY));
  } catch {
    return '';
  }
}

function storeSelectedSessionId(sessionId: string): void {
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

function pickSessionId(sessions: AgentSessionSummary[], currentId: string): string {
  if (currentId && sessions.some((session) => session.id === currentId)) return currentId;
  const stored = readStoredSelectedSessionId();
  if (stored && sessions.some((session) => session.id === stored)) return stored;
  return sessions[0]?.id || '';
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
  onOpenLegacyRun?: () => void;
  active?: boolean;
}

export function MainSessionView({
  workspaces,
  onOpenLegacyRun,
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
  const sendInFlightRef = useRef<Set<string>>(new Set());
  const pollGenerationRef = useRef(0);
  const pollTokenRef = useRef(0);
  const pollInFlightRef = useRef(false);
  const lastSeqRef = useRef(0);
  const diffTokenRef = useRef(0);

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

  const [composerDrafts, setComposerDrafts] = useState<Record<string, string>>({});
  const [sendingBySession, setSendingBySession] = useState<Record<string, boolean>>({});
  const [sendErrorsBySession, setSendErrorsBySession] = useState<Record<string, string>>({});
  const [interruptAfterSend, setInterruptAfterSend] = useState(false);

  selectedIdRef.current = selectedSessionId;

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
  const permissionEntries = useMemo(() => extractPermissionEntries(events), [events]);
  const pendingPermissions = useMemo(
    () =>
      permissionEntries.filter(
        (entry) => !entry.resolved && !localPermissionDecisions[entry.requestId]
      ),
    [localPermissionDecisions, permissionEntries]
  );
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
      wrapperResult(api.listAgentSessions(''))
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
    if (selectedSessionId) storeSelectedSessionId(selectedSessionId);
  }, [selectedSessionId]);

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
        const response = await api.getAgentSessionEvents(sessionId, 0);
        if (
          !mountedRef.current ||
          !effectActive ||
          generation !== pollGenerationRef.current ||
          selectedIdRef.current !== sessionId
        ) {
          return;
        }
        const incoming = Array.isArray(response.events) ? response.events : [];
        setEvents((previous) => mergeEvents(previous, incoming));
        if (response.session?.id) applySessionSummary(response.session);
        const responseNextSeq = Number(response.nextSeq);
        lastSeqRef.current = Math.max(
          Number.isFinite(responseNextSeq) && responseNextSeq >= 0 ? responseNextSeq : 0,
          latestEventSeq(incoming),
          Number(response.session?.lastSeq) || 0
        );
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
            latestEventSeq(incoming),
            Number(response.session?.lastSeq) || 0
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

  function retryThread(): void {
    setEventsError('');
    setEventsReloadNonce((current) => current + 1);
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

  async function respondPermission(requestId: string, decision: PermissionDecision): Promise<void> {
    const sessionId = selectedSessionId;
    if (!sessionId) throw new Error('未选择会话');
    const key = `${sessionId}:${requestId}`;
    if (permissionInFlightRef.current.has(key)) return;
    permissionInFlightRef.current.add(key);
    try {
      const response = await api.respondAgentSessionPermission(sessionId, requestId, {
        decision
      });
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

  function selectSession(sessionId: string): void {
    if (sessionId !== selectedSessionId) {
      lastSeqRef.current = 0;
      setEvents([]);
      setEventsLoading(true);
      setEventsError('');
      setEventsReadyFor('');
    }
    setCreatingMode(false);
    setSelectedSessionId(sessionId);
  }

  const fullInitialLoading = sessionsLoading && sessions.length === 0 && !sessionsError;
  const fullSessionsError = !sessionsLoading && Boolean(sessionsError) && sessions.length === 0;
  const showOnboarding =
    creatingMode || (!sessionsLoading && !sessionsError && sessions.length === 0);

  const noAvailableAgents = !agentsLoading && !agentsError && availableAgents.length === 0;

  const selectedPendingCount = eventsReadyFor === selectedSessionId ? pendingPermissions.length : 0;
  const composerText = selectedSessionId ? composerDrafts[selectedSessionId] || '' : '';
  const composerSending = Boolean(selectedSessionId && sendingBySession[selectedSessionId]);
  const composerError = selectedSessionId ? sendErrorsBySession[selectedSessionId] || '' : '';
  const stopBusy = Boolean(selectedSession && stopBusyId === selectedSession.id);
  const resumeBusy = Boolean(selectedSession && resumeBusyId === selectedSession.id);
  const interruptBusy = Boolean(selectedSession && interruptBusyId === selectedSession.id);
  const canCreate = Boolean(
    draftWorkspaceId && selectedAgent && isAgentAvailable(selectedAgent) && !createBusy
  );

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

            <div className="ao-main-session__list" data-testid="main-session-list">
              {sessionsError ? (
                <div
                  className="ao-main-session-list-error"
                  role="alert"
                  data-testid="main-session-list-error"
                >
                  <span>{sessionsError}</span>
                  <button
                    type="button"
                    className="ao-main-session-inline-button"
                    disabled={sessionsLoading}
                    data-testid="main-session-list-retry"
                    onClick={() => void loadAll()}
                  >
                    {sessionsLoading ? '加载中…' : '重试'}
                  </button>
                </div>
              ) : sessions.length === 0 ? (
                <p className="ao-main-session-list-empty">
                  {sessionsLoading ? '正在加载会话…' : '还没有会话'}
                </p>
              ) : (
                sessions.map((session) => {
                  const selected = session.id === selectedSessionId && !creatingMode;
                  const queuedCount = Number(session.queuedCount) || 0;
                  const selectedIsPending = session.id === selectedSessionId;
                  const selectedEventsReady =
                    selectedIsPending && eventsReadyFor === selectedSessionId;
                  const hasSelectedPermissionEvents =
                    selectedIsPending && permissionEntries.length > 0;
                  const showPending = selectedEventsReady
                    ? selectedPendingCount > 0 ||
                      (!hasSelectedPermissionEvents && session.status === 'waiting_permission')
                    : session.status === 'waiting_permission';
                  const title = formatSessionTitle(session);
                  const workspaceName = formatWorkspaceName(session);
                  const timeLabel = formatRelativeOrLocalTime(session.updatedAt);
                  return (
                    <button
                      key={session.id}
                      type="button"
                      className={`ao-main-session-list-item${selected ? ' is-selected' : ''}`}
                      aria-current={selected ? 'true' : undefined}
                      data-testid={`main-session-item-${session.id}`}
                      onClick={() => selectSession(session.id)}
                    >
                      <span className="ao-main-session-list-item__top">
                        <strong>{title}</strong>
                        <span
                          className="ao-main-session-status-badge"
                          data-tone={statusTone(session.status)}
                        >
                          {formatSessionStatus(session.status)}
                        </span>
                      </span>
                      <span className="ao-main-session-list-item__agent">
                        {formatSessionAgentMeta(session)}
                      </span>
                      <span className="ao-main-session-list-item__meta">
                        <span>{workspaceName}</span>
                        {timeLabel ? <span>{timeLabel}</span> : null}
                      </span>
                      {queuedCount > 0 || showPending ? (
                        <span className="ao-main-session-list-item__flags">
                          {queuedCount > 0 ? (
                            <span className="ao-main-session-flag">排队 {queuedCount}</span>
                          ) : null}
                          {showPending ? (
                            <span className="ao-main-session-flag is-warning">待审批</span>
                          ) : null}
                        </span>
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          <main className="ao-main-session__stage">
            {showOnboarding ? (
              <section
                className="ao-main-session-onboarding"
                aria-labelledby={onboardingTitleId}
                data-testid="main-session-onboarding"
              >
                <div className="ao-main-session-onboarding__intro">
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

                  <div className="ao-main-session-form-grid is-three">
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
                    </div>
                    <div className="ao-main-session-header__meta">
                      <span>{formatWorkspaceName(selectedSession)}</span>
                      <span>{formatSessionAgentMeta(selectedSession)}</span>
                      <span>
                        权限：{formatPermissionMode(selectedSession.permissionMode, true)}
                      </span>
                    </div>
                  </div>
                  <div className="ao-main-session-header__actions">
                    {selectedSession.status === 'exited' || selectedSession.status === 'failed' ? (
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
                      className="ao-main-session-button"
                      data-testid="main-session-changes-open"
                      onClick={() => setChangesOpen(true)}
                    >
                      提交 / 回滚
                    </button>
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
                        onClick={onOpenLegacyRun}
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

                <form
                  className="ao-main-session-composer"
                  data-testid="main-session-composer"
                  onSubmit={handleComposerSubmit}
                >
                  <div className="ao-main-session-composer__top">
                    <label className="ao-main-session-composer__label" htmlFor={`${baseId}-input`}>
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
      {changesOpen && selectedSession ? (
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
    </section>
  );
}
