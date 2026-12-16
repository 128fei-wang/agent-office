import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent
} from 'react';
import type { DeliveryMode, Dispatch, MessagePriority, Worker } from '../../api/types';
import { useWorkspaceStore } from '../../store/workspaceStore';
import {
  clearDraft,
  loadDraft,
  saveDraft,
  MAX_COMPOSER_DRAFT_TEXT_LENGTH,
  type ComposerDraft
} from '../../utils/drafts';
import { statusLabel } from '../../utils/format';
import type { ComposerProps, ComposerSendInput } from '../contracts';
import './composer.css';

const EFFORT_OPTIONS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const DRAFT_SAVE_DELAY_MS = 350;
const DEFAULT_TARGET = 'coordinator';
const DEFAULT_MODE: DeliveryMode = 'immediate';
const DEFAULT_PRIORITY: MessagePriority = 'normal';

const DELIVERY_MODES: ReadonlyArray<{ value: DeliveryMode; label: string }> = [
  { value: 'queue', label: '排队' },
  { value: 'immediate', label: '立即' },
  { value: 'interrupt', label: '打断' }
];

const PRIORITY_OPTIONS: ReadonlyArray<{ value: MessagePriority; label: string }> = [
  { value: 'low', label: '低' },
  { value: 'normal', label: '普通' },
  { value: 'high', label: '高' },
  { value: 'urgent', label: '紧急' }
];

type ComposerRouteKind = '' | '@all' | '@idle' | '@agent' | '@worktree';

const ROUTE_OPTIONS: ReadonlyArray<{ value: ComposerRouteKind; label: string }> = [
  { value: '', label: '默认（按“发送给”目标）' },
  { value: '@all', label: '全部 Worker（群发）' },
  { value: '@idle', label: '空闲 Worker' },
  { value: '@agent', label: '指定 Agent 名称' },
  { value: '@worktree', label: '指定 Worktree' }
];

const ROUTE_LINE_BREAK = /[\r\n\u2028\u2029]/;

interface TargetOption {
  id: string;
  agentName: string;
  status: string;
  providerId?: string;
  model?: string;
  effort?: string;
}

interface ReplyContext {
  threadId: string;
  parentMessageId: string;
}

const EMPTY_REPLY_CONTEXT: ReplyContext = {
  threadId: '',
  parentMessageId: ''
};

interface RouteResolution {
  route?: string;
  error?: string;
}

function shortId(id: string): string {
  return id.length > 8 ? id.slice(-6) : id;
}

function compactContextId(value: string): string {
  return value.length > 18 ? `${value.slice(0, 9)}…${value.slice(-6)}` : value;
}

function normalizeContextId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function targetLabel(target: TargetOption): string {
  return `Worker · ${target.agentName} · ${statusLabel(target.status)} · ${shortId(target.id)}`;
}

function resolveRouteSelection(
  kind: ComposerRouteKind,
  agentName: string,
  worktree: string
): RouteResolution {
  if (!kind) return {};
  if (kind === '@all' || kind === '@idle') return { route: kind };

  const isAgent = kind === '@agent';
  const rawValue = isAgent ? agentName : worktree;
  const value = rawValue.trim();
  if (!value) {
    return isAgent
      ? { error: '请填写目标 Agent 名称，不能为空。' }
      : { error: '请填写目标 Worktree，不能为空。' };
  }
  if (ROUTE_LINE_BREAK.test(rawValue)) {
    return isAgent
      ? { error: '目标 Agent 名称不能包含换行。' }
      : { error: '目标 Worktree 不能包含换行。' };
  }
  return { route: `${kind}:${value}` };
}

function modeDescription(target: string, mode: DeliveryMode): string {
  const isCoordinator = target === 'coordinator';
  const subject = isCoordinator ? '协调者' : 'Worker';
  if (mode === 'queue') {
    return isCoordinator
      ? '等待协调者当前轮结束后，再按顺序处理这条消息。'
      : '等待 Worker 当前轮结束后，再按顺序处理这条消息。';
  }
  if (mode === 'interrupt') {
    return isCoordinator
      ? '先证明停止协调者当前轮，再携带指令重派。'
      : '先证明停止 Worker 当前轮，再携带指令重派。';
  }
  return `立即投递给${isCoordinator ? subject : ` ${subject}`}；无法安全注入时会明确等待。`;
}

function detectOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export function Composer(props: ComposerProps) {
  const providers = useWorkspaceStore((state) => state.providers);
  const [text, setText] = useState('');
  const [target, setTarget] = useState(DEFAULT_TARGET);
  const [mode, setMode] = useState<DeliveryMode>(DEFAULT_MODE);
  const [priority, setPriority] = useState<MessagePriority>(DEFAULT_PRIORITY);
  const [providerId, setProviderId] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [replyContext, setReplyContext] = useState<ReplyContext>(EMPTY_REPLY_CONTEXT);
  const [routeKind, setRouteKind] = useState<ComposerRouteKind>('');
  const [routeAgent, setRouteAgent] = useState('');
  const [routeWorktree, setRouteWorktree] = useState('');
  const [routeError, setRouteError] = useState('');
  const [routeOpen, setRouteOpen] = useState(
    () => typeof window === 'undefined' || window.innerWidth > 640
  );
  const [pending, setPending] = useState(false);
  const [draftRestored, setDraftRestored] = useState(false);
  const [offline, setOffline] = useState(detectOffline);
  const [onlineRecovered, setOnlineRecovered] = useState(false);

  const pendingRef = useRef(false);
  const mountedRef = useRef(true);
  const activeRunIdRef = useRef('');
  const latestDraftRef = useRef<ComposerDraft>({
    text: '',
    target: DEFAULT_TARGET,
    mode: DEFAULT_MODE,
    priority: DEFAULT_PRIORITY,
    updatedAt: 0
  });
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const targetsRef = useRef<TargetOption[]>([]);
  const validatedTargetRunIdRef = useRef('');
  const offlineRef = useRef(offline);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const routeValueRef = useRef<HTMLInputElement>(null);
  const appliedPrefillNonceRef = useRef<number | null>(null);
  const hadPrefillRef = useRef(false);
  const routePanelId = useId();
  const routeErrorId = useId();
  const modelListId = useId();

  const cancelDraftTimer = useCallback(() => {
    if (draftTimerRef.current !== null) {
      clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
  }, []);

  const flushActiveDraft = useCallback(() => {
    cancelDraftTimer();
    const runId = activeRunIdRef.current;
    if (!runId) return;
    const draft = latestDraftRef.current;
    if (draft.text.trim()) {
      saveDraft(runId, draft);
    } else {
      clearDraft(runId);
    }
  }, [cancelDraftTimer]);

  const persistDraftChange = useCallback(
    (patch: Partial<Omit<ComposerDraft, 'updatedAt'>>, immediate = false) => {
      const next: ComposerDraft = {
        ...latestDraftRef.current,
        ...patch,
        updatedAt: Date.now()
      };
      latestDraftRef.current = next;

      const runId = activeRunIdRef.current;
      if (!runId) return;
      cancelDraftTimer();
      if (!next.text.trim()) {
        clearDraft(runId);
        return;
      }
      if (immediate) {
        saveDraft(runId, next);
        return;
      }
      draftTimerRef.current = setTimeout(() => {
        draftTimerRef.current = null;
        if (activeRunIdRef.current === runId) saveDraft(runId, next);
      }, DRAFT_SAVE_DELAY_MS);
    },
    [cancelDraftTimer]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      flushActiveDraft();
    };
  }, [flushActiveDraft]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    function handleOffline(): void {
      offlineRef.current = true;
      setOffline(true);
      setOnlineRecovered(false);
    }

    function handleOnline(): void {
      const wasOffline = offlineRef.current;
      offlineRef.current = false;
      setOffline(false);
      if (wasOffline) setOnlineRecovered(true);
    }

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  const targets = useMemo(() => {
    const rows: TargetOption[] = [];
    const seen = new Set<string>();

    function append(entry: Worker | Dispatch) {
      const id = String(entry.id || '').trim();
      if (!id || id === 'coordinator' || seen.has(id)) return;
      seen.add(id);
      rows.push({
        id,
        agentName: String(entry.agentName || '').trim() || 'Worker',
        status: String(entry.status || '').trim() || '未知状态',
        providerId: typeof entry.providerId === 'string' ? entry.providerId : undefined,
        model: typeof entry.model === 'string' ? entry.model : undefined,
        effort: typeof entry.effort === 'string' ? entry.effort : undefined
      });
    }

    for (const worker of props.transcript?.workers || []) append(worker);
    for (const dispatch of props.transcript?.dispatches || []) append(dispatch);
    return rows;
  }, [props.transcript?.workers, props.transcript?.dispatches]);

  useEffect(() => {
    targetsRef.current = targets;
  }, [targets]);

  const runId = props.transcript?.run?.id || '';
  useEffect(() => {
    const previousRunId = activeRunIdRef.current;
    cancelDraftTimer();
    if (previousRunId && previousRunId !== runId) {
      const previousDraft = latestDraftRef.current;
      if (previousDraft.text.trim()) {
        saveDraft(previousRunId, previousDraft);
      } else {
        clearDraft(previousRunId);
      }
    }
    activeRunIdRef.current = runId;

    setReplyContext(EMPTY_REPLY_CONTEXT);
    setRouteKind('');
    setRouteAgent('');
    setRouteWorktree('');
    setRouteError('');

    const draft = runId ? loadDraft(runId) : null;
    if (draft) {
      const restoredTarget = draft.target || DEFAULT_TARGET;
      const nextTarget =
        restoredTarget === DEFAULT_TARGET ||
        targetsRef.current.some((row) => row.id === restoredTarget)
          ? restoredTarget
          : DEFAULT_TARGET;
      const nextMode = draft.mode || DEFAULT_MODE;
      const nextPriority = draft.priority || DEFAULT_PRIORITY;
      latestDraftRef.current = {
        text: draft.text,
        target: nextTarget,
        mode: nextMode,
        priority: nextPriority,
        updatedAt: draft.updatedAt
      };
      setText(draft.text);
      setTarget(nextTarget);
      setMode(nextMode);
      setPriority(nextPriority);
      setDraftRestored(true);
      return;
    }

    latestDraftRef.current = {
      text: '',
      target: DEFAULT_TARGET,
      mode: DEFAULT_MODE,
      priority: DEFAULT_PRIORITY,
      updatedAt: Date.now()
    };
    setText('');
    setTarget(DEFAULT_TARGET);
    setMode(DEFAULT_MODE);
    setPriority(DEFAULT_PRIORITY);
    setDraftRestored(false);
  }, [runId, cancelDraftTimer]);

  useEffect(() => {
    if (validatedTargetRunIdRef.current !== runId) {
      validatedTargetRunIdRef.current = runId;
      return;
    }
    if (target !== DEFAULT_TARGET && !targets.some((row) => row.id === target)) {
      setTarget(DEFAULT_TARGET);
      persistDraftChange({ target: DEFAULT_TARGET });
    }
  }, [runId, target, targets, persistDraftChange]);

  useEffect(() => {
    if (props.prefill) {
      hadPrefillRef.current = true;
      return;
    }
    if (hadPrefillRef.current) {
      hadPrefillRef.current = false;
      setReplyContext(EMPTY_REPLY_CONTEXT);
    }
  }, [props.prefill]);

  useEffect(() => {
    const prefill = props.prefill;
    if (!prefill || appliedPrefillNonceRef.current === prefill.nonce) return;
    appliedPrefillNonceRef.current = prefill.nonce;

    const current = latestDraftRef.current;
    let nextText = current.text;
    if (typeof prefill.text === 'string' && prefill.text.trim()) {
      nextText = prefill.text.slice(0, MAX_COMPOSER_DRAFT_TEXT_LENGTH);
    }
    let nextPriority: MessagePriority = current.priority || DEFAULT_PRIORITY;
    if (prefill.priority && PRIORITY_OPTIONS.some((option) => option.value === prefill.priority)) {
      nextPriority = prefill.priority;
    }
    let nextTarget = current.target || DEFAULT_TARGET;
    const requestedTarget = normalizeContextId(prefill.target);
    if (
      requestedTarget &&
      (requestedTarget === 'coordinator' || targets.some((option) => option.id === requestedTarget))
    ) {
      nextTarget = requestedTarget;
    }

    setText(nextText);
    setPriority(nextPriority);
    setTarget(nextTarget);
    setDraftRestored(false);
    setReplyContext({
      threadId: normalizeContextId(prefill.threadId),
      parentMessageId: normalizeContextId(prefill.parentMessageId)
    });
    persistDraftChange({ text: nextText, target: nextTarget, priority: nextPriority }, true);
  }, [props.prefill, targets, persistDraftChange]);

  const busy = props.sending || pending;
  const hasExplicitRoute = routeKind !== '';
  const isBroadcastRoute = routeKind === '@all' || routeKind === '@idle';
  const routePreview =
    routeKind === '@agent'
      ? `@agent:${routeAgent.trim() || '…'}`
      : routeKind === '@worktree'
        ? `@worktree:${routeWorktree.trim() || '…'}`
        : routeKind;
  const safeTarget =
    target === 'coordinator' || targets.some((row) => row.id === target) ? target : 'coordinator';
  const selectedTarget = hasExplicitRoute
    ? null
    : targets.find((row) => row.id === safeTarget) || null;
  const run = props.transcript?.run;
  const effectiveProviderId = selectedTarget?.providerId || run?.providerId || '';
  const effectiveModel = selectedTarget?.model || run?.model || '';
  const effectiveEffort = selectedTarget?.effort || run?.effort || '';
  const effectiveBits = [
    effectiveProviderId ? `Provider ${effectiveProviderId}` : '',
    effectiveModel ? `模型 ${effectiveModel}` : '',
    effectiveEffort ? `Effort ${effectiveEffort}` : ''
  ].filter(Boolean);
  const effectiveSummary = effectiveBits.length
    ? `当前生效：${effectiveBits.join(' · ')}`
    : '当前生效：沿用运行默认路由';

  const providerRows = Array.isArray(providers) ? providers : [];
  const selectedProvider = providerRows.find((provider) => provider.id === providerId);
  const providerModels = Array.isArray(selectedProvider?.models) ? selectedProvider.models : [];

  async function submit() {
    if (pendingRef.current || props.sending) return;
    if (offlineRef.current) {
      setOnlineRecovered(false);
      return;
    }
    const trimmedText = text.trim();
    if (!trimmedText) return;

    const resolution = resolveRouteSelection(routeKind, routeAgent, routeWorktree);
    if (resolution.error) {
      setRouteError(resolution.error);
      routeValueRef.current?.focus();
      return;
    }
    setRouteError('');

    const input: ComposerSendInput = {
      text: trimmedText,
      ...(resolution.route ? { route: resolution.route } : { target: safeTarget }),
      mode,
      priority
    };
    const trimmedProvider = providerId.trim();
    const trimmedModel = model.trim();
    const trimmedEffort = effort.trim();
    if (trimmedProvider) input.providerId = trimmedProvider;
    if (trimmedModel) input.model = trimmedModel;
    if (trimmedEffort) input.effort = trimmedEffort;
    if (replyContext.threadId) input.threadId = replyContext.threadId;
    if (replyContext.parentMessageId) input.parentMessageId = replyContext.parentMessageId;

    const submittedRunId = activeRunIdRef.current;
    setOnlineRecovered(false);
    pendingRef.current = true;
    setPending(true);
    try {
      await props.onSend(input);
      if (submittedRunId) {
        if (activeRunIdRef.current === submittedRunId) cancelDraftTimer();
        clearDraft(submittedRunId);
      }
      if (mountedRef.current && activeRunIdRef.current === submittedRunId) {
        setText('');
        latestDraftRef.current = {
          ...latestDraftRef.current,
          text: '',
          updatedAt: Date.now()
        };
        setDraftRestored(false);
        setReplyContext(EMPTY_REPLY_CONTEXT);
        setRouteKind('');
        setRouteAgent('');
        setRouteWorktree('');
        setRouteError('');
        props.onClearPrefill?.();
      }
    } catch {
      // Keep the draft so the user can retry after props.error is shown.
      if (submittedRunId && activeRunIdRef.current === submittedRunId) {
        flushActiveDraft();
      }
    } finally {
      pendingRef.current = false;
      if (mountedRef.current) setPending(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit();
  }

  function handleTextareaKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === 'Enter' &&
      (event.ctrlKey || event.metaKey) &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void submit();
    }
  }

  function clearReplyContext(): void {
    if (pendingRef.current || props.sending) return;
    setReplyContext(EMPTY_REPLY_CONTEXT);
    props.onClearPrefill?.();
    textareaRef.current?.focus();
  }

  function changeRouteKind(value: string): void {
    if (!ROUTE_OPTIONS.some((option) => option.value === value)) return;
    setRouteKind(value as ComposerRouteKind);
    setRouteError('');
  }

  function handleTextChange(value: string): void {
    const nextText = value.slice(0, MAX_COMPOSER_DRAFT_TEXT_LENGTH);
    setText(nextText);
    persistDraftChange({ text: nextText });
    if (!nextText.trim()) setDraftRestored(false);
  }

  function handleTargetChange(value: string): void {
    setTarget(value);
    persistDraftChange({ target: value });
  }

  function handlePriorityChange(value: MessagePriority): void {
    setPriority(value);
    persistDraftChange({ priority: value });
  }

  function handleModeChange(value: DeliveryMode): void {
    setMode(value);
    persistDraftChange({ mode: value });
  }

  const hasReplyContext = Boolean(replyContext.threadId || replyContext.parentMessageId);

  return (
    <form
      className="ao-composer"
      data-testid="composer"
      aria-label="消息编辑器"
      aria-busy={busy}
      onSubmit={handleSubmit}
    >
      {offline ? (
        <p
          className="ao-composer-feedback ao-composer-offline"
          data-testid="composer-offline"
          role="status"
        >
          当前离线：草稿会保存在本机，恢复网络后可继续发送
        </p>
      ) : onlineRecovered ? (
        <p
          className="ao-composer-feedback ao-composer-online"
          data-testid="composer-online"
          role="status"
        >
          网络已恢复，草稿已保留，可继续发送
        </p>
      ) : null}

      {draftRestored ? (
        <p
          className="ao-composer-feedback ao-composer-draft-restored"
          data-testid="composer-draft-restored"
          role="status"
        >
          已恢复上次未发送的草稿
        </p>
      ) : null}

      <div className="ao-composer-controls">
        <div className="ao-composer-row">
          <label
            className={`ao-composer-field ao-composer-target${
              hasExplicitRoute ? ' is-overridden' : ''
            }`}
          >
            <span>发送给</span>
            <select
              aria-label="消息目标"
              data-testid="composer-target"
              value={safeTarget}
              disabled={busy || hasExplicitRoute}
              title={
                hasExplicitRoute
                  ? `已由投递路由 ${routePreview} 接管，单个发送目标将被忽略`
                  : undefined
              }
              onChange={(event) => handleTargetChange(event.target.value)}
            >
              <option value="coordinator">协调者</option>
              {targets.map((option) => (
                <option
                  key={option.id}
                  value={option.id}
                  title={option.id}
                  data-status={option.status}
                >
                  {targetLabel(option)}
                </option>
              ))}
            </select>
          </label>

          <label className="ao-composer-field ao-composer-priority">
            <span>优先级</span>
            <select
              aria-label="消息优先级"
              data-testid="composer-priority"
              value={priority}
              disabled={busy}
              title={`优先级：${priority}`}
              onChange={(event) => handlePriorityChange(event.target.value as MessagePriority)}
            >
              {PRIORITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value} title={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <fieldset className="ao-composer-mode-field" disabled={busy}>
            <legend>投递方式</legend>
            <div className="ao-composer-modes">
              {DELIVERY_MODES.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className="ao-composer-mode"
                  data-testid={`composer-mode-${option.value}`}
                  aria-pressed={mode === option.value}
                  title={modeDescription(safeTarget, option.value)}
                  onClick={() => handleModeChange(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </fieldset>

          <button
            type="button"
            className="ao-composer-route-toggle"
            aria-expanded={routeOpen}
            aria-controls={routePanelId}
            data-testid="composer-route-toggle"
            disabled={busy}
            onClick={() => setRouteOpen((open) => !open)}
          >
            <span>路由覆盖</span>
            <span aria-hidden="true">{routeOpen ? '收起' : '展开'}</span>
          </button>
        </div>

        <div className="ao-composer-mode-hint" aria-live="polite">
          {modeDescription(hasExplicitRoute ? routeKind : safeTarget, mode)}
        </div>

        <div
          id={routePanelId}
          className="ao-composer-routing"
          data-testid="composer-routing"
          hidden={!routeOpen}
        >
          <div className="ao-composer-route-picker" data-testid="composer-route-picker">
            <label className="ao-composer-field ao-composer-route-field">
              <span>投递路由</span>
              <select
                aria-label="投递路由"
                data-testid="composer-route-select"
                value={routeKind}
                disabled={busy}
                onChange={(event) => changeRouteKind(event.target.value)}
              >
                {ROUTE_OPTIONS.map((option) => (
                  <option key={option.value || 'default'} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            {routeKind === '@agent' ? (
              <label className="ao-composer-field ao-composer-route-value">
                <span>Agent 名称</span>
                <input
                  ref={routeValueRef}
                  type="text"
                  aria-label="目标 Agent 名称"
                  data-testid="composer-route-agent"
                  value={routeAgent}
                  maxLength={80}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Worker agent 名称"
                  disabled={busy}
                  aria-invalid={routeError ? true : undefined}
                  aria-describedby={routeError ? routeErrorId : undefined}
                  onChange={(event) => {
                    setRouteAgent(event.target.value);
                    setRouteError('');
                  }}
                />
              </label>
            ) : null}

            {routeKind === '@worktree' ? (
              <label className="ao-composer-field ao-composer-route-value">
                <span>Worktree</span>
                <input
                  ref={routeValueRef}
                  type="text"
                  aria-label="目标 Worktree"
                  data-testid="composer-route-worktree"
                  value={routeWorktree}
                  maxLength={500}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="分支名或 worktree 路径"
                  disabled={busy}
                  aria-invalid={routeError ? true : undefined}
                  aria-describedby={routeError ? routeErrorId : undefined}
                  onChange={(event) => {
                    setRouteWorktree(event.target.value);
                    setRouteError('');
                  }}
                />
              </label>
            ) : null}
          </div>

          {routeError ? (
            <p
              id={routeErrorId}
              className="ao-composer-route-hint is-error"
              data-testid="composer-route-error"
              role="alert"
            >
              {routeError}
            </p>
          ) : null}

          {isBroadcastRoute ? (
            <p className="ao-composer-route-hint" data-testid="composer-route-broadcast-hint">
              将按路由投递给多个 Worker（忽略单个发送目标）
            </p>
          ) : null}

          <label className="ao-composer-field">
            <span>Provider</span>
            <select
              aria-label="Provider"
              data-testid="composer-provider"
              value={providerId}
              disabled={busy}
              onChange={(event) => setProviderId(event.target.value)}
            >
              <option value="">不改（沿用当前）</option>
              {providerRows.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.name && provider.name !== provider.id
                    ? `${provider.name} · ${provider.id}`
                    : provider.id}
                </option>
              ))}
              {providerId && !providerRows.some((provider) => provider.id === providerId) ? (
                <option value={providerId}>{providerId}（当前值）</option>
              ) : null}
            </select>
          </label>

          <label className="ao-composer-field ao-composer-model">
            <span>模型</span>
            <input
              type="text"
              aria-label="模型"
              data-testid="composer-model"
              value={model}
              maxLength={200}
              autoComplete="off"
              spellCheck={false}
              list={providerModels.length ? modelListId : undefined}
              placeholder="沿用当前模型"
              disabled={busy}
              onChange={(event) => setModel(event.target.value)}
            />
            {providerModels.length ? (
              <datalist id={modelListId}>
                {providerModels.map((item) => (
                  <option key={item} value={item} />
                ))}
              </datalist>
            ) : null}
          </label>

          <label className="ao-composer-field">
            <span>Effort</span>
            <select
              aria-label="Effort"
              data-testid="composer-effort"
              value={effort}
              disabled={busy}
              onChange={(event) => setEffort(event.target.value)}
            >
              <option value="">默认</option>
              {EFFORT_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </label>

          <p
            className="ao-composer-effective"
            data-testid="composer-effective-route"
            role="status"
            aria-live="polite"
          >
            {effectiveSummary}
          </p>
        </div>
      </div>

      {hasReplyContext ? (
        <div
          className="ao-composer-reply-context"
          data-testid="composer-reply-context"
          role="group"
          aria-label="回复上下文"
        >
          <span className="ao-composer-reply-label">回复上下文</span>
          {replyContext.parentMessageId ? (
            <span className="ao-composer-reply-detail">
              回复消息{' '}
              <code data-testid="composer-reply-parent" title={replyContext.parentMessageId}>
                {compactContextId(replyContext.parentMessageId)}
              </code>
            </span>
          ) : null}
          {replyContext.parentMessageId && replyContext.threadId ? (
            <span className="ao-composer-reply-sep" aria-hidden="true">
              ·
            </span>
          ) : null}
          {replyContext.threadId ? (
            <span className="ao-composer-reply-detail">
              线程{' '}
              <code data-testid="composer-reply-thread" title={replyContext.threadId}>
                {compactContextId(replyContext.threadId)}
              </code>
            </span>
          ) : null}
          <button
            type="button"
            className="ao-composer-clear-context"
            data-testid="composer-clear-context"
            aria-label="清除回复上下文"
            title="清除回复上下文"
            disabled={busy}
            onClick={clearReplyContext}
          >
            清除上下文
          </button>
        </div>
      ) : null}

      <div className="ao-composer-input-row">
        <textarea
          ref={textareaRef}
          rows={2}
          aria-label="消息内容"
          data-testid="composer-input"
          value={text}
          maxLength={MAX_COMPOSER_DRAFT_TEXT_LENGTH}
          placeholder={
            hasExplicitRoute
              ? `按 ${routePreview} 投递消息…`
              : selectedTarget
                ? `给 Worker ${selectedTarget.agentName} 发消息…`
                : '给协调者发消息… 继续、改变方向或提问'
          }
          disabled={busy}
          onChange={(event) => handleTextChange(event.target.value)}
          onKeyDown={handleTextareaKeyDown}
        />
        <button
          type="submit"
          className="ao-composer-send"
          data-testid="composer-send"
          aria-busy={busy || undefined}
          disabled={busy || offline || !text.trim()}
          title={offline ? '当前离线，恢复网络后可继续发送' : undefined}
        >
          {busy ? '发送中…' : '发送'}
        </button>
      </div>

      {props.error ? (
        <p
          className="ao-composer-feedback ao-composer-error"
          role="alert"
          data-testid="composer-error"
        >
          {props.error}
        </p>
      ) : null}
      {props.notice ? (
        <p
          className="ao-composer-feedback ao-composer-notice"
          role="status"
          data-testid="composer-notice"
        >
          {props.notice}
        </p>
      ) : null}
    </form>
  );
}
