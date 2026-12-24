import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { AgentRuntimeInfo, DispatchAgentSessionWorkerResponse } from '../../api/types';
import { Modal } from '../modal/Modal';
import {
  PERMISSION_OPTIONS,
  agentReadinessView,
  buildWorkerDispatchPayload,
  defaultWorkerDispatchDraft,
  formatWorkerDispatchError,
  validateWorkerDispatchDraft,
  type WorkerDispatchDraft,
  type WorkerDispatchDraftErrors
} from './workerDispatchUtils';
import './workerDispatch.css';

export interface WorkerDispatchPanelProps {
  open: boolean;
  sessionId: string;
  workspaceName?: string;
  defaultAgentKind?: string;
  onClose: () => void;
  onDispatched: (result: DispatchAgentSessionWorkerResponse) => void;
}

type BadgeTone = 'success' | 'accent' | 'active' | 'danger' | 'muted';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function agentBadgeTone(agent: AgentRuntimeInfo, selectable: boolean): BadgeTone {
  const state = readText(agent.state).toLowerCase();
  if (state === 'ready') return 'success';
  if (state === 'needs_login') return selectable ? 'active' : 'accent';
  if (state === 'unknown') return selectable ? 'active' : 'muted';
  if (!state) return selectable ? 'success' : 'danger';
  return selectable ? 'active' : state === 'not_installed' ? 'muted' : 'danger';
}

function hasChineseText(value: string): boolean {
  return /[\u3400-\u9fff]/u.test(value);
}

function createInitialDraft(defaultAgentKind?: string): WorkerDispatchDraft {
  return {
    title: '',
    spec: '',
    agentKind: readText(defaultAgentKind),
    permissionMode: 'auto-edits',
    model: '',
    baseBranch: ''
  };
}

export function WorkerDispatchPanel({
  open,
  sessionId,
  workspaceName,
  defaultAgentKind,
  onClose,
  onDispatched
}: WorkerDispatchPanelProps): JSX.Element | null {
  const baseId = useId();
  const dialogTitleId = `${baseId}-title`;
  const dialogDescriptionId = `${baseId}-description`;
  const agentHeadingId = `${baseId}-agents-heading`;
  const titleInputId = `${baseId}-task-title`;
  const titleErrorId = `${baseId}-task-title-error`;
  const specInputId = `${baseId}-task-spec`;
  const specErrorId = `${baseId}-task-spec-error`;
  const agentErrorId = `${baseId}-agent-error`;
  const permissionId = `${baseId}-permission`;
  const modelId = `${baseId}-model`;
  const modelErrorId = `${baseId}-model-error`;
  const baseBranchId = `${baseId}-base-branch`;
  const baseBranchErrorId = `${baseId}-base-branch-error`;

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const sessionIdRef = useRef(sessionId);
  const defaultAgentKindRef = useRef(defaultAgentKind);
  const agentsRequestRef = useRef(0);
  const submitRequestRef = useRef(0);
  const submitInFlightRef = useRef(false);
  const titleInputRef = useRef<HTMLInputElement>(null);

  const [agents, setAgents] = useState<AgentRuntimeInfo[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(false);
  const [agentsLoaded, setAgentsLoaded] = useState(false);
  const [agentsError, setAgentsError] = useState('');
  const [draft, setDraft] = useState<WorkerDispatchDraft>(() =>
    createInitialDraft(defaultAgentKind)
  );
  const [fieldErrors, setFieldErrors] = useState<WorkerDispatchDraftErrors>({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  openRef.current = open;
  sessionIdRef.current = sessionId;
  defaultAgentKindRef.current = defaultAgentKind;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      agentsRequestRef.current += 1;
      submitRequestRef.current += 1;
      submitInFlightRef.current = false;
    };
  }, []);

  const loadAgents = useCallback(async (): Promise<void> => {
    if (!openRef.current) return;
    const targetSessionId = sessionIdRef.current;
    const requestId = agentsRequestRef.current + 1;
    agentsRequestRef.current = requestId;
    setAgentsLoading(true);
    setAgentsError('');

    try {
      const response = await api.listAgentSessionAgents(false);
      if (
        !mountedRef.current ||
        !openRef.current ||
        sessionIdRef.current !== targetSessionId ||
        agentsRequestRef.current !== requestId
      ) {
        return;
      }

      if (isRecord(response) && response.ok === false) {
        const mapped = formatWorkerDispatchError(response, '');
        setAgents([]);
        setAgentsLoaded(true);
        setDraft((current) => ({ ...current, agentKind: '' }));
        setAgentsError(hasChineseText(mapped) ? mapped : '加载本机 Agent 失败，请重试');
        return;
      }

      const normalizedAgents = Array.isArray(response?.agents) ? response.agents : [];
      const responseDefault = readText(isRecord(response) ? response.defaultAgentKind : '');
      const preferredAgent = readText(defaultAgentKindRef.current) || responseDefault;
      const initialDraft = defaultWorkerDispatchDraft(normalizedAgents, preferredAgent);
      setAgents(normalizedAgents);
      setAgentsLoaded(true);
      setDraft((current) => ({
        ...current,
        agentKind: initialDraft.agentKind
      }));
    } catch (err: unknown) {
      if (
        !mountedRef.current ||
        !openRef.current ||
        sessionIdRef.current !== targetSessionId ||
        agentsRequestRef.current !== requestId
      ) {
        return;
      }
      const mapped = formatWorkerDispatchError(err, '');
      setAgents([]);
      setAgentsLoaded(true);
      setDraft((current) => ({ ...current, agentKind: '' }));
      setAgentsError(hasChineseText(mapped) ? mapped : '加载本机 Agent 失败，请重试');
    } finally {
      if (
        mountedRef.current &&
        openRef.current &&
        sessionIdRef.current === targetSessionId &&
        agentsRequestRef.current === requestId
      ) {
        setAgentsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) {
      agentsRequestRef.current += 1;
      submitRequestRef.current += 1;
      submitInFlightRef.current = false;
      setAgentsLoading(false);
      setAgentsLoaded(false);
      setSubmitting(false);
      return;
    }

    agentsRequestRef.current += 1;
    submitRequestRef.current += 1;
    submitInFlightRef.current = false;
    setSubmitting(false);
    setAgents([]);
    setAgentsLoading(true);
    setAgentsLoaded(false);
    setAgentsError('');
    setFieldErrors({});
    setSubmitError('');
    setDraft(createInitialDraft(defaultAgentKindRef.current));
    void loadAgents();

    return () => {
      agentsRequestRef.current += 1;
    };
  }, [loadAgents, open, sessionId]);

  const agentRows = useMemo(
    () =>
      agents.map((agent) => ({
        agent,
        readiness: agentReadinessView(agent)
      })),
    [agents]
  );
  const hasSelectableAgent = agentRows.some((row) => row.readiness.selectable);
  const selectedPermission =
    PERMISSION_OPTIONS.find((option) => option.value === draft.permissionMode) ||
    PERMISSION_OPTIONS[0];
  const canSubmit = !submitting && !agentsLoading && !agentsError && hasSelectableAgent;
  const firstFieldError = Object.values(fieldErrors).find(Boolean) || '';
  const visibleError = submitError || agentsError || firstFieldError;

  function updateDraftField<K extends keyof WorkerDispatchDraft>(
    field: K,
    value: WorkerDispatchDraft[K]
  ): void {
    setDraft((current) => ({ ...current, [field]: value }));
    setFieldErrors((current) => {
      if (!(field in current)) return current;
      const next = { ...current };
      delete next[field as keyof WorkerDispatchDraftErrors];
      return next;
    });
    setSubmitError('');
  }

  function handleClose(): void {
    if (submitInFlightRef.current) return;
    onClose();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (submitInFlightRef.current) return;
    if (!hasSelectableAgent || agentsLoading || agentsError) return;

    const nextErrors = validateWorkerDispatchDraft(draft);
    const selectedAgentAvailable = agentRows.some(
      (row) => readText(row.agent.id) === readText(draft.agentKind) && row.readiness.selectable
    );
    if (!nextErrors.agentKind && !selectedAgentAvailable) {
      nextErrors.agentKind = '请选择可用的 Agent';
    }

    const firstError = Object.values(nextErrors).find(Boolean) || '';
    if (firstError) {
      setFieldErrors(nextErrors);
      setSubmitError(firstError);
      return;
    }

    const targetSessionId = sessionIdRef.current;
    const requestId = submitRequestRef.current + 1;
    submitRequestRef.current = requestId;
    submitInFlightRef.current = true;
    setSubmitting(true);
    setFieldErrors({});
    setSubmitError('');

    let result: DispatchAgentSessionWorkerResponse;
    try {
      result = await api.dispatchAgentSessionWorker(
        targetSessionId,
        buildWorkerDispatchPayload(draft)
      );
    } catch (err: unknown) {
      if (
        mountedRef.current &&
        openRef.current &&
        sessionIdRef.current === targetSessionId &&
        submitRequestRef.current === requestId
      ) {
        submitInFlightRef.current = false;
        setSubmitting(false);
        setSubmitError(formatWorkerDispatchError(err, '派发 Worker 失败，请重试'));
      }
      return;
    }

    if (
      !mountedRef.current ||
      !openRef.current ||
      sessionIdRef.current !== targetSessionId ||
      submitRequestRef.current !== requestId
    ) {
      return;
    }

    submitInFlightRef.current = false;
    setSubmitting(false);
    setDraft((current) => ({
      ...current,
      title: '',
      spec: '',
      model: current.model.trim(),
      baseBranch: current.baseBranch.trim()
    }));
    setFieldErrors({});
    setSubmitError('');
    onDispatched(result);
  }

  if (!open) return null;

  return (
    <Modal
      open
      onClose={handleClose}
      labelledBy={dialogTitleId}
      describedBy={dialogDescriptionId}
      initialFocusRef={titleInputRef}
      busy={submitting}
      dialogClassName="ao-worker-dispatch-dialog"
      testId="worker-dispatch-modal"
    >
      <form
        className="ao-worker-dispatch-panel"
        data-testid="worker-dispatch-panel"
        onSubmit={(event) => void handleSubmit(event)}
        noValidate
      >
        <header className="ao-worker-dispatch-header">
          <div className="ao-worker-dispatch-header__copy">
            <span className="ao-worker-dispatch-eyebrow">主会话派工</span>
            <h2 id={dialogTitleId}>派 Worker</h2>
            <p id={dialogDescriptionId}>选择本机 Agent 与权限，在隔离 worktree 中执行任务</p>
          </div>
          <button
            type="button"
            className="ao-worker-dispatch-close"
            data-testid="worker-dispatch-close"
            disabled={submitting}
            aria-label="关闭派 Worker 面板"
            onClick={handleClose}
          >
            关闭
          </button>
        </header>

        <div className="ao-worker-dispatch-body">
          {visibleError ? (
            <div
              className="ao-worker-dispatch-error"
              role="alert"
              data-testid="worker-dispatch-error"
            >
              <span>{visibleError}</span>
              {agentsError && !agentsLoading ? (
                <button
                  type="button"
                  className="ao-worker-dispatch-button is-primary"
                  data-testid="worker-dispatch-agents-retry"
                  disabled={agentsLoading || submitting}
                  aria-busy={agentsLoading || undefined}
                  onClick={() => void loadAgents()}
                >
                  {agentsLoading ? '加载中…' : '重试'}
                </button>
              ) : null}
            </div>
          ) : null}

          <section className="ao-worker-dispatch-section" aria-labelledby={agentHeadingId}>
            <div className="ao-worker-dispatch-section__head">
              <h3 id={agentHeadingId}>执行 Agent</h3>
              <span>仅可选择当前可用的本机 Agent</span>
            </div>

            {agentsLoading ? (
              <div
                className="ao-worker-dispatch-loading"
                role="status"
                aria-busy="true"
                data-testid="worker-dispatch-agents-loading"
              >
                <span className="ao-worker-dispatch-spinner" aria-hidden="true" />
                <span>正在加载本机 Agent…</span>
              </div>
            ) : null}

            {!agentsLoading && !agentsError && agentRows.length > 0 ? (
              <div
                className="ao-worker-dispatch-agent-grid"
                role="group"
                aria-labelledby={agentHeadingId}
              >
                {agentRows.map(({ agent, readiness }) => {
                  const agentId = readText(agent.id);
                  const agentName = readText(agent.name) || agentId || 'Agent';
                  const selected = readiness.selectable && draft.agentKind === agentId;
                  const reason = readText(agent.reason);
                  const unavailableHint =
                    !readiness.selectable &&
                    !reason &&
                    (readText(agent.state).toLowerCase() === 'ready' ||
                      readText(agent.state).toLowerCase() === 'unknown')
                      ? '缺少启动命令，请在设置中检查'
                      : reason;
                  return (
                    <button
                      key={agentId || agentName}
                      type="button"
                      className={`ao-worker-dispatch-agent${selected ? ' is-selected' : ''}`}
                      data-testid={`worker-dispatch-agent-${agentId}`}
                      aria-pressed={selected}
                      disabled={!readiness.selectable || submitting}
                      onClick={() => updateDraftField('agentKind', agentId)}
                    >
                      <span className="ao-worker-dispatch-agent-indicator" aria-hidden="true" />
                      <span className="ao-worker-dispatch-agent__body">
                        <span className="ao-worker-dispatch-agent__top">
                          <span className="ao-worker-dispatch-agent__name">{agentName}</span>
                          <span
                            className="ao-worker-dispatch-badge"
                            data-tone={agentBadgeTone(agent, readiness.selectable)}
                            data-testid={`worker-dispatch-agent-state-${agentId}`}
                          >
                            {readiness.stateLabel}
                          </span>
                        </span>
                        {unavailableHint ? (
                          <span className="ao-worker-dispatch-agent__reason">
                            {unavailableHint}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {!agentsLoading && !agentsError && agentsLoaded && !hasSelectableAgent ? (
              <p
                className="ao-worker-dispatch-no-agents"
                role="status"
                data-testid="worker-dispatch-no-agents"
              >
                当前没有可用的本机 Agent，请先在设置中完成安装、登录或 Provider 配置。
              </p>
            ) : null}

            {fieldErrors.agentKind ? (
              <p
                id={agentErrorId}
                className="ao-worker-dispatch-field-error"
                data-testid="worker-dispatch-agent-error"
              >
                {fieldErrors.agentKind}
              </p>
            ) : null}
          </section>

          <section className="ao-worker-dispatch-section">
            <div className="ao-worker-dispatch-field">
              <label className="ao-worker-dispatch-label" htmlFor={titleInputId}>
                任务标题
              </label>
              <input
                ref={titleInputRef}
                id={titleInputId}
                className="ao-worker-dispatch-input"
                data-testid="worker-dispatch-title"
                type="text"
                value={draft.title}
                maxLength={120}
                placeholder="一句话说明要做什么"
                required
                disabled={submitting}
                aria-invalid={fieldErrors.title ? 'true' : undefined}
                aria-describedby={fieldErrors.title ? titleErrorId : undefined}
                onChange={(event) => updateDraftField('title', event.target.value)}
              />
              {fieldErrors.title ? (
                <p
                  id={titleErrorId}
                  className="ao-worker-dispatch-field-error"
                  data-testid="worker-dispatch-title-error"
                >
                  {fieldErrors.title}
                </p>
              ) : null}
            </div>

            <div className="ao-worker-dispatch-field">
              <label className="ao-worker-dispatch-label" htmlFor={specInputId}>
                任务说明
              </label>
              <textarea
                id={specInputId}
                className="ao-worker-dispatch-textarea"
                data-testid="worker-dispatch-spec"
                rows={6}
                value={draft.spec}
                maxLength={8000}
                placeholder="任务说明：目标、验收标准、涉及文件/命令…（Worker 在独立 worktree 中执行）"
                required
                disabled={submitting}
                aria-invalid={fieldErrors.spec ? 'true' : undefined}
                aria-describedby={fieldErrors.spec ? specErrorId : undefined}
                onChange={(event) => updateDraftField('spec', event.target.value)}
              />
              {fieldErrors.spec ? (
                <p
                  id={specErrorId}
                  className="ao-worker-dispatch-field-error"
                  data-testid="worker-dispatch-spec-error"
                >
                  {fieldErrors.spec}
                </p>
              ) : null}
            </div>

            <div className="ao-worker-dispatch-field">
              <label className="ao-worker-dispatch-label" htmlFor={permissionId}>
                权限模式
              </label>
              <select
                id={permissionId}
                className="ao-worker-dispatch-select"
                data-testid="worker-dispatch-permission"
                value={draft.permissionMode}
                disabled={submitting}
                onChange={(event) => updateDraftField('permissionMode', event.target.value)}
              >
                {PERMISSION_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <p className="ao-worker-dispatch-hint" data-testid="worker-dispatch-permission-hint">
                {selectedPermission.hint}
              </p>
            </div>
          </section>

          <section className="ao-worker-dispatch-section">
            <div className="ao-worker-dispatch-section__head">
              <h3>更多选项</h3>
              <span>留空时使用 Agent 与工作区默认值</span>
            </div>
            <div className="ao-worker-dispatch-grid">
              <div className="ao-worker-dispatch-field">
                <label className="ao-worker-dispatch-label" htmlFor={modelId}>
                  <span>模型</span>
                  <span className="ao-worker-dispatch-label__optional">可选</span>
                </label>
                <input
                  id={modelId}
                  className="ao-worker-dispatch-input"
                  data-testid="worker-dispatch-model"
                  type="text"
                  value={draft.model}
                  placeholder="留空使用 Agent 默认模型"
                  disabled={submitting}
                  aria-invalid={fieldErrors.model ? 'true' : undefined}
                  aria-describedby={fieldErrors.model ? modelErrorId : undefined}
                  onChange={(event) => updateDraftField('model', event.target.value)}
                />
                {fieldErrors.model ? (
                  <p
                    id={modelErrorId}
                    className="ao-worker-dispatch-field-error"
                    data-testid="worker-dispatch-model-error"
                  >
                    {fieldErrors.model}
                  </p>
                ) : null}
              </div>

              <div className="ao-worker-dispatch-field">
                <label className="ao-worker-dispatch-label" htmlFor={baseBranchId}>
                  <span>Base 分支</span>
                  <span className="ao-worker-dispatch-label__optional">可选</span>
                </label>
                <input
                  id={baseBranchId}
                  className="ao-worker-dispatch-input"
                  data-testid="worker-dispatch-base-branch"
                  type="text"
                  value={draft.baseBranch}
                  placeholder="留空使用仓库当前分支，如 dev"
                  title="留空时以仓库当前分支（HEAD）为基准创建 worktree"
                  disabled={submitting}
                  aria-invalid={fieldErrors.baseBranch ? 'true' : undefined}
                  aria-describedby={fieldErrors.baseBranch ? baseBranchErrorId : undefined}
                  onChange={(event) => updateDraftField('baseBranch', event.target.value)}
                />
                {fieldErrors.baseBranch ? (
                  <p
                    id={baseBranchErrorId}
                    className="ao-worker-dispatch-field-error"
                    data-testid="worker-dispatch-base-branch-error"
                  >
                    {fieldErrors.baseBranch}
                  </p>
                ) : null}
              </div>
            </div>
          </section>

          <section className="ao-worker-dispatch-workspace" data-testid="worker-dispatch-workspace">
            <span className="ao-worker-dispatch-workspace__label">工作区</span>
            <strong className="ao-worker-dispatch-workspace__name">
              {readText(workspaceName) || '当前会话工作区'}
            </strong>
            <p className="ao-worker-dispatch-workspace__hint">
              将在独立 worktree 中运行，不修改当前会话工作区
            </p>
          </section>
        </div>

        <footer className="ao-worker-dispatch-footer">
          <button
            type="button"
            className="ao-worker-dispatch-button is-quiet"
            data-testid="worker-dispatch-cancel"
            disabled={submitting}
            onClick={handleClose}
          >
            取消
          </button>
          <button
            type="submit"
            className="ao-worker-dispatch-button is-primary"
            data-testid="worker-dispatch-submit"
            disabled={!canSubmit}
            aria-busy={submitting || undefined}
          >
            {submitting ? <span className="ao-worker-dispatch-spinner" aria-hidden="true" /> : null}
            <span>{submitting ? '派发中…' : '派发 Worker'}</span>
          </button>
        </footer>
      </form>
    </Modal>
  );
}
