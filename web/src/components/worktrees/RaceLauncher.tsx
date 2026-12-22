import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { Modal } from '../modal/Modal';
import {
  RACE_DEFAULT_PERMISSION_MODE,
  RACE_MAX_AGENTS,
  RACE_MIN_AGENTS,
  RACE_PROMPT_MAX,
  buildRaceRequest,
  raceErrorMessage,
  summarizeRaceResult,
  validateRaceDraft,
  type RaceAgentDraft,
  type RaceAgentOption,
  type RaceRequest,
  type RaceResult
} from './raceUtils';

export interface RaceLauncherProps {
  open: boolean;
  onClose: () => void;
  workspaces: { id: string; name: string }[];
  defaultWorkspaceId?: string;
  loadAgents: (refresh?: boolean) => Promise<RaceAgentOption[]>;
  launchRace: (body: RaceRequest) => Promise<RaceResult>;
  onLaunched?: (result: RaceResult) => void;
}

interface AdvancedDraft {
  model: string;
  effort: string;
  permissionMode: string;
}

const DEFAULT_ADVANCED: AdvancedDraft = {
  model: '',
  effort: '',
  permissionMode: RACE_DEFAULT_PERMISSION_MODE
};

const PERMISSION_CHOICES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'supervised', label: '监督模式' },
  { value: RACE_DEFAULT_PERMISSION_MODE, label: '自动编辑' }
];

function resolveInitialWorkspace(
  workspaces: { id: string; name: string }[],
  defaultWorkspaceId?: string
): string {
  const preferred = typeof defaultWorkspaceId === 'string' ? defaultWorkspaceId.trim() : '';
  if (preferred) return preferred;
  const list = Array.isArray(workspaces) ? workspaces : [];
  const first = list.find(
    (workspace) => workspace && typeof workspace.id === 'string' && workspace.id
  );
  return first ? first.id : '';
}

export function RaceLauncher({
  open,
  onClose,
  workspaces,
  defaultWorkspaceId,
  loadAgents,
  launchRace,
  onLaunched
}: RaceLauncherProps): JSX.Element | null {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const workspaceSelectId = `${baseId}-workspace`;
  const promptId = `${baseId}-prompt`;
  const agentsHeadingId = `${baseId}-agents-heading`;
  const promptRef = useRef<HTMLTextAreaElement>(null);

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const loadAgentsRef = useRef(loadAgents);
  const launchRaceRef = useRef(launchRace);
  const onLaunchedRef = useRef(onLaunched);
  const loadSeqRef = useRef(0);
  const submitSeqRef = useRef(0);
  const submitInFlightRef = useRef(false);

  openRef.current = open;
  loadAgentsRef.current = loadAgents;
  launchRaceRef.current = launchRace;
  onLaunchedRef.current = onLaunched;

  const [workspaceId, setWorkspaceId] = useState(() =>
    resolveInitialWorkspace(Array.isArray(workspaces) ? workspaces : [], defaultWorkspaceId)
  );
  const [prompt, setPrompt] = useState('');
  const [agents, setAgents] = useState<RaceAgentOption[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(false);
  const [agentsLoaded, setAgentsLoaded] = useState(false);
  const [agentsError, setAgentsError] = useState('');
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [advanced, setAdvanced] = useState<Record<string, AdvancedDraft>>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [result, setResult] = useState<RaceResult | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSeqRef.current += 1;
      submitSeqRef.current += 1;
      submitInFlightRef.current = false;
    };
  }, []);

  useEffect(() => {
    setWorkspaceId((current) => {
      if (current) return current;
      return resolveInitialWorkspace(
        Array.isArray(workspaces) ? workspaces : [],
        defaultWorkspaceId
      );
    });
  }, [workspaces, defaultWorkspaceId]);

  const runLoadAgents = useCallback(async (refresh: boolean): Promise<void> => {
    const seq = loadSeqRef.current + 1;
    loadSeqRef.current = seq;
    setAgentsLoading(true);
    setAgentsError('');
    try {
      const list = await loadAgentsRef.current(refresh);
      if (!mountedRef.current || !openRef.current || loadSeqRef.current !== seq) return;
      const safeList = Array.isArray(list)
        ? list.filter((item): item is RaceAgentOption => Boolean(item) && typeof item === 'object')
        : [];
      setAgents(safeList);
      setAgentsLoaded(true);
    } catch (err: unknown) {
      if (!mountedRef.current || !openRef.current || loadSeqRef.current !== seq) return;
      setAgents([]);
      setAgentsLoaded(true);
      setAgentsError(raceErrorMessage(err));
    } finally {
      if (mountedRef.current && loadSeqRef.current === seq) {
        setAgentsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setSubmitError('');
    setResult(null);
    setAdvancedOpen(false);
    if (!open) {
      loadSeqRef.current += 1;
      submitSeqRef.current += 1;
      submitInFlightRef.current = false;
      setSubmitting(false);
      setAgentsLoading(false);
      return;
    }
    submitInFlightRef.current = false;
    setSubmitting(false);
    void runLoadAgents(false);
    return () => {
      loadSeqRef.current += 1;
    };
  }, [open, runLoadAgents]);

  const agentEntries = useMemo(() => {
    const counts = new Map<string, number>();
    const list = Array.isArray(agents) ? agents : [];
    return list.map((option, index) => {
      const id = typeof option?.id === 'string' ? option.id : '';
      const occurrence = counts.get(id) || 0;
      counts.set(id, occurrence + 1);
      const key = occurrence === 0 ? id : `${id}#${occurrence}`;
      return { option, id, key, index };
    });
  }, [agents]);

  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys]);
  const selectedEntries = useMemo(
    () => agentEntries.filter((entry) => selectedSet.has(entry.key)),
    [agentEntries, selectedSet]
  );

  function toggleAgent(key: string): void {
    if (submitInFlightRef.current) return;
    setSelectedKeys((current) =>
      current.includes(key) ? current.filter((item) => item !== key) : [...current, key]
    );
  }

  function updateAdvanced(key: string, field: keyof AdvancedDraft, value: string): void {
    setAdvanced((current) => {
      const existing = current[key] || DEFAULT_ADVANCED;
      return { ...current, [key]: { ...existing, [field]: value } };
    });
  }

  function buildDrafts(): RaceAgentDraft[] {
    return selectedEntries.map(({ option, id, key }) => {
      const adv = advanced[key] || DEFAULT_ADVANCED;
      const draft: RaceAgentDraft = {
        agentKind: id,
        permissionMode: adv.permissionMode || RACE_DEFAULT_PERMISSION_MODE
      };
      if (option.supportsModel) {
        const model = adv.model.trim();
        if (model) draft.model = model;
      }
      const efforts = Array.isArray(option.supportedEfforts) ? option.supportedEfforts : [];
      if (option.supportsEffort && efforts.length > 0) {
        const effort = adv.effort.trim();
        if (effort) draft.effort = effort;
      }
      return draft;
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitInFlightRef.current) return;

    const drafts = buildDrafts();
    const validation = validateRaceDraft({ workspaceId, prompt, agents: drafts });
    if (validation) {
      setResult(null);
      setSubmitError(validation);
      return;
    }

    const request = buildRaceRequest({ workspaceId, prompt, agents: drafts });
    const seq = submitSeqRef.current + 1;
    submitSeqRef.current = seq;
    submitInFlightRef.current = true;
    setSubmitting(true);
    setSubmitError('');
    setResult(null);

    let response: RaceResult;
    try {
      response = await launchRaceRef.current(request);
    } catch (err: unknown) {
      if (!mountedRef.current || !openRef.current || submitSeqRef.current !== seq) return;
      submitInFlightRef.current = false;
      setSubmitting(false);
      setResult(null);
      setSubmitError(raceErrorMessage(err));
      return;
    }

    if (!mountedRef.current || !openRef.current || submitSeqRef.current !== seq) return;
    const safeResult: RaceResult = response && typeof response === 'object' ? response : {};
    submitInFlightRef.current = false;
    setSubmitting(false);
    setResult(safeResult);
    onLaunchedRef.current?.(safeResult);
  }

  if (!open) return null;

  const readyCount = agentEntries.filter(({ option }) => option.ready === true).length;
  const visibleError = submitError || agentsError;

  return (
    <Modal
      open
      onClose={onClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={promptRef}
      dialogClassName="ao-modal--lg ao-race-dialog"
      ariaBusy={submitting || agentsLoading || undefined}
      testId="race-launcher"
      overlayTestId="race-overlay"
    >
      <form
        className="ao-race-launcher"
        data-testid="race-launcher-form"
        onSubmit={(event) => void handleSubmit(event)}
        noValidate
      >
        <header className="ao-race-header">
          <div className="ao-race-header__copy">
            <span className="ao-race-eyebrow">WORKTREE RACE · 同题竞速</span>
            <h2 id={titleId} className="ao-race-title">
              同题竞速
            </h2>
            <p id={descriptionId} className="ao-race-subtitle">
              同一题目在各自 worktree 并行走 2–4 个 Agent，对比 diff 后择优验收
            </p>
          </div>
          <button
            type="button"
            className="ao-modal-close"
            data-testid="race-close"
            title="关闭同题竞速"
            onClick={onClose}
          >
            关闭
          </button>
        </header>

        <div className="ao-race-body">
          {visibleError ? (
            <div className="ao-race-error" role="alert" data-testid="race-error">
              <span
                className="ao-race-error__text"
                data-testid={agentsError && !submitError ? 'race-agents-error' : undefined}
              >
                {visibleError}
              </span>
              {agentsError && !agentsLoading ? (
                <button
                  type="button"
                  className="ao-race-button"
                  data-testid="race-agents-retry"
                  disabled={agentsLoading || submitting}
                  onClick={() => void runLoadAgents(true)}
                >
                  重试
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="ao-race-field">
            <label htmlFor={workspaceSelectId} className="ao-race-label">
              工作区
            </label>
            <select
              id={workspaceSelectId}
              className="ao-race-select"
              data-testid="race-workspace"
              value={workspaceId}
              disabled={submitting}
              onChange={(event) => setWorkspaceId(event.target.value)}
            >
              <option value="">请选择工作区</option>
              {(Array.isArray(workspaces) ? workspaces : []).map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name || workspace.id}
                </option>
              ))}
            </select>
          </div>

          <div className="ao-race-field">
            <label htmlFor={promptId} className="ao-race-label">
              竞速题目
            </label>
            <textarea
              ref={promptRef}
              id={promptId}
              className="ao-race-textarea"
              data-testid="race-prompt"
              rows={6}
              value={prompt}
              maxLength={RACE_PROMPT_MAX}
              placeholder="描述同一个题目，各 Agent 将在各自 worktree 中独立完成"
              disabled={submitting}
              onChange={(event) => setPrompt(event.target.value)}
            />
            <span className="ao-race-counter" data-testid="race-prompt-count">
              {prompt.length}/{RACE_PROMPT_MAX}
            </span>
          </div>

          <section className="ao-race-section" aria-labelledby={agentsHeadingId}>
            <div className="ao-race-section__head">
              <h3 id={agentsHeadingId} className="ao-race-section__title">
                选择 Agent
              </h3>
              <span className="ao-race-hint">
                勾选 {RACE_MIN_AGENTS}–{RACE_MAX_AGENTS} 个已就绪的 Agent
                {agentsLoaded && !agentsLoading ? `（可用 ${readyCount} 个）` : ''}
              </span>
            </div>

            {agentsLoading ? (
              <div
                className="ao-race-loading"
                role="status"
                aria-busy="true"
                data-testid="race-agents-loading"
              >
                正在加载 Agent…
              </div>
            ) : null}

            {!agentsLoading && !agentsError ? (
              agentEntries.length > 0 ? (
                <div className="ao-race-agent-list" role="group" aria-labelledby={agentsHeadingId}>
                  {agentEntries.map(({ option, id, key, index }) => {
                    const selected = selectedSet.has(key);
                    const ready = option.ready === true;
                    const reason = typeof option.reason === 'string' ? option.reason.trim() : '';
                    const label = option.name || id || 'Agent';
                    return (
                      <label
                        key={`${key}-${index}`}
                        className={`ao-race-agent${selected ? ' is-selected' : ''}`}
                      >
                        <input
                          type="checkbox"
                          className="ao-race-agent__checkbox"
                          data-testid={`race-agent-${id}`}
                          checked={selected}
                          disabled={!ready || submitting}
                          onChange={() => toggleAgent(key)}
                        />
                        <span className="ao-race-agent__body">
                          <span className="ao-race-agent__top">
                            <span className="ao-race-agent__name">{label}</span>
                            <span
                              className="ao-race-agent__state"
                              data-testid={`race-agent-state-${id}`}
                            >
                              {ready ? '已就绪' : '未就绪'}
                            </span>
                          </span>
                          {!ready ? (
                            <span className="ao-race-agent__reason">
                              未就绪：{reason || '不可用'}
                            </span>
                          ) : null}
                        </span>
                      </label>
                    );
                  })}
                </div>
              ) : agentsLoaded ? (
                <p className="ao-race-empty" role="status" data-testid="race-agents-empty">
                  当前没有可选的 Agent。
                </p>
              ) : null
            ) : null}
          </section>

          <section className="ao-race-section ao-race-advanced">
            <button
              type="button"
              className="ao-race-button ao-race-advanced__toggle"
              data-testid="race-advanced-toggle"
              aria-expanded={advancedOpen}
              disabled={submitting}
              onClick={() => setAdvancedOpen((current) => !current)}
            >
              {advancedOpen ? '收起高级选项' : '展开高级选项'}
            </button>

            {advancedOpen && selectedEntries.length > 0 ? (
              <div className="ao-race-advanced__list">
                {selectedEntries.map(({ option, id, key }) => {
                  const adv = advanced[key] || DEFAULT_ADVANCED;
                  const label = option.name || id || 'Agent';
                  const efforts = Array.isArray(option.supportedEfforts)
                    ? option.supportedEfforts.filter(
                        (item): item is string => typeof item === 'string' && item.trim() !== ''
                      )
                    : [];
                  return (
                    <div
                      key={`advanced-${key}`}
                      className="ao-race-advanced__agent"
                      data-testid={`race-advanced-${id}`}
                    >
                      <h4 className="ao-race-advanced__name">{label}</h4>
                      {option.supportsModel ? (
                        <label className="ao-race-advanced__field">
                          <span>模型</span>
                          <input
                            type="text"
                            className="ao-race-input"
                            data-testid={`race-model-${id}`}
                            value={adv.model}
                            placeholder="留空使用 Agent 默认模型"
                            disabled={submitting}
                            onChange={(event) => updateAdvanced(key, 'model', event.target.value)}
                          />
                        </label>
                      ) : null}
                      {option.supportsEffort && efforts.length > 0 ? (
                        <label className="ao-race-advanced__field">
                          <span>Effort</span>
                          <select
                            className="ao-race-select"
                            data-testid={`race-effort-${id}`}
                            value={adv.effort}
                            disabled={submitting}
                            onChange={(event) => updateAdvanced(key, 'effort', event.target.value)}
                          >
                            <option value="">默认</option>
                            {efforts.map((effort) => (
                              <option key={effort} value={effort}>
                                {effort}
                              </option>
                            ))}
                          </select>
                        </label>
                      ) : null}
                      <label className="ao-race-advanced__field">
                        <span>权限模式</span>
                        <select
                          className="ao-race-select"
                          data-testid={`race-permission-${id}`}
                          value={adv.permissionMode || RACE_DEFAULT_PERMISSION_MODE}
                          disabled={submitting}
                          onChange={(event) =>
                            updateAdvanced(key, 'permissionMode', event.target.value)
                          }
                        >
                          {PERMISSION_CHOICES.map((choice) => (
                            <option key={choice.value} value={choice.value}>
                              {choice.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>

          {result ? (
            <section className="ao-race-result" data-testid="race-result" aria-live="polite">
              <p className="ao-race-result__summary">{summarizeRaceResult(result)}</p>
              {result.run?.id ? (
                <p className="ao-race-result__run">运行 ID：{result.run.id}</p>
              ) : null}
              {Array.isArray(result.items) && result.items.length > 0 ? (
                <ul className="ao-race-result__items">
                  {result.items.map((item, index) => {
                    const itemError = typeof item?.error === 'string' ? item.error.trim() : '';
                    const agentKind = item?.agentKind || '';
                    const agentName = item?.agentName || '';
                    const name = agentName || agentKind || 'Agent';
                    return (
                      <li
                        key={`${agentKind || name}-${index}`}
                        className="ao-race-result__item"
                        data-testid={`race-result-item-${index}`}
                      >
                        <span className="ao-race-result__name">{name}</span>
                        {agentName && agentKind ? (
                          <span className="ao-race-result__kind">{agentKind}</span>
                        ) : null}
                        <span className={`ao-race-result__status${itemError ? ' is-error' : ''}`}>
                          {itemError ? raceErrorMessage(itemError) : '已启动'}
                        </span>
                        {item?.codeRunId ? (
                          <span className="ao-race-result__meta">codeRunId：{item.codeRunId}</span>
                        ) : null}
                        {item?.taskId ? (
                          <span className="ao-race-result__meta">taskId：{item.taskId}</span>
                        ) : null}
                        {item?.dispatchId ? (
                          <span className="ao-race-result__meta">
                            dispatchId：{item.dispatchId}
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </section>
          ) : null}
        </div>

        <footer className="ao-race-footer">
          <button
            type="submit"
            className="ao-race-button is-primary"
            data-testid="race-submit"
            disabled={submitting}
            aria-busy={submitting || undefined}
          >
            {submitting ? '正在启动…' : '启动竞速'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
