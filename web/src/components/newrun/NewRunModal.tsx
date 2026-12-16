import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import type { PermissionMode } from '../../api/types';
import type { CreateRunInput, NewRunModalProps } from '../contracts';
import './newrun.css';

const EFFORT_OPTIONS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const CONCURRENCY_OPTIONS = [1, 2, 3, 4] as const;

const PERMISSION_OPTIONS: ReadonlyArray<{
  value: PermissionMode;
  label: string;
  description: string;
}> = [
  {
    value: 'supervised',
    label: '受监督 · supervised',
    description: '逐步审批文件修改与命令，适合敏感任务。'
  },
  {
    value: 'auto-edits',
    label: '自动接受编辑 · auto-edits',
    description: '自动接受文件编辑，命令与高风险操作仍需确认。'
  },
  {
    value: 'auto',
    label: '自动执行 · auto',
    description: '自动执行常规步骤，仅在必要时请求确认。'
  },
  {
    value: 'full',
    label: '完全访问 · full',
    description: '允许更广的文件与命令权限；Worker 权限仍不能高于 Run。'
  }
];

interface FormState {
  objective: string;
  workspaceId: string;
  coordinatorAgentId: string;
  workerAgentId: string;
  workerCmd: string;
  concurrency: number;
  permissionMode: PermissionMode;
  testCommand: string;
  allowedPathsText: string;
  coordinatorProviderId: string;
  coordinatorModel: string;
  coordinatorEffort: string;
  providerId: string;
  model: string;
  effort: string;
}

interface FormErrors {
  objective?: string;
  workspaceId?: string;
  coordinator?: string;
  workerCmd?: string;
}

function preferredAgent(agents: NewRunModalProps['agents'], preferredId: string) {
  return agents.find((agent) => agent.id === preferredId) || agents[0] || null;
}

function initialForm(props: NewRunModalProps): FormState {
  const coordinator = preferredAgent(props.agents, 'claude');
  const worker = preferredAgent(props.agents, 'codex');
  return {
    objective: '',
    workspaceId: props.workspaces[0]?.id || '',
    coordinatorAgentId: coordinator?.id || '',
    workerAgentId: worker?.id || '',
    workerCmd: worker?.command || '',
    concurrency: 2,
    permissionMode: 'auto-edits',
    testCommand: '',
    allowedPathsText: '',
    coordinatorProviderId: '',
    coordinatorModel: '',
    coordinatorEffort: '',
    providerId: '',
    model: '',
    effort: ''
  };
}

function workspaceOptionLabel(workspace: NewRunModalProps['workspaces'][number]): string {
  const name = String(workspace.name || '').trim();
  const path = String(workspace.path || '').trim();
  if (name && path && name !== path) return `${name} · ${path}`;
  return name || path || workspace.id;
}

function agentOptionLabel(agent: NewRunModalProps['agents'][number]): string {
  const name = String(agent.name || agent.id);
  return agent.version ? `${name} ${agent.version}` : name;
}

function providerOptionLabel(provider: NewRunModalProps['providers'][number]): string {
  const name = String(provider.name || '').trim();
  return name && name !== provider.id ? `${name} · ${provider.id}` : provider.id;
}

function parseAllowedPaths(value: string): string[] {
  return value
    .split(/[,，]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function NewRunModal(props: NewRunModalProps) {
  const { open, creating, onClose } = props;
  const [form, setForm] = useState<FormState>(() => initialForm(props));
  const [errors, setErrors] = useState<FormErrors>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [pending, setPending] = useState(false);

  const baseId = useId();
  const objectiveId = `${baseId}-objective`;
  const workspaceId = `${baseId}-workspace`;
  const coordinatorId = `${baseId}-coordinator`;
  const workerId = `${baseId}-worker`;
  const workerCmdId = `${baseId}-worker-cmd`;
  const concurrencyId = `${baseId}-concurrency`;
  const permissionId = `${baseId}-permission`;
  const testCommandId = `${baseId}-test-command`;
  const allowedPathsId = `${baseId}-allowed-paths`;
  const advancedId = `${baseId}-advanced`;

  const objectiveRef = useRef<HTMLTextAreaElement>(null);
  const workspaceRef = useRef<HTMLSelectElement>(null);
  const coordinatorRef = useRef<HTMLSelectElement>(null);
  const workerCmdRef = useRef<HTMLInputElement>(null);
  const pendingRef = useRef(false);
  const mountedRef = useRef(true);
  const wasOpenRef = useRef(false);
  const latestPropsRef = useRef(props);
  latestPropsRef.current = props;

  const busy = creating || pending;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      const latest = latestPropsRef.current;
      setForm(initialForm(latest));
      setErrors({});
      setAdvancedOpen(false);
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setForm((previous) => {
      let next = previous;
      const workspaceValid = props.workspaces.some(
        (workspace) => workspace.id === previous.workspaceId
      );
      if (!workspaceValid) {
        next = {
          ...next,
          workspaceId: props.workspaces[0]?.id || ''
        };
      }

      const currentCoordinator = props.agents.find(
        (agent) => agent.id === previous.coordinatorAgentId
      );
      const nextCoordinator = currentCoordinator || preferredAgent(props.agents, 'claude');
      const nextCoordinatorId = nextCoordinator?.id || '';

      const currentWorker = props.agents.find((agent) => agent.id === previous.workerAgentId);
      const nextWorker = currentWorker || preferredAgent(props.agents, 'codex');
      const nextWorkerId = nextWorker?.id || '';
      const workerChanged = nextWorkerId !== previous.workerAgentId;

      if (nextCoordinatorId !== previous.coordinatorAgentId) {
        next = { ...next, coordinatorAgentId: nextCoordinatorId };
      }
      if (workerChanged) {
        next = {
          ...next,
          workerAgentId: nextWorkerId,
          workerCmd: nextWorker?.command || ''
        };
      }
      return next;
    });
  }, [open, props.workspaces, props.agents]);

  useEffect(() => {
    if (!open) return;
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    objectiveRef.current?.focus();
    return () => {
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      if (!creating && !pendingRef.current) onClose();
    }
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, creating, onClose]);

  if (!open) return null;

  const coordinator = props.agents.find((agent) => agent.id === form.coordinatorAgentId) || null;
  const workerAgent = props.agents.find((agent) => agent.id === form.workerAgentId) || null;
  const permissionDescription =
    PERMISSION_OPTIONS.find((option) => option.value === form.permissionMode)?.description || '';

  function clearError(key: keyof FormErrors) {
    setErrors((previous) => {
      if (!previous[key]) return previous;
      return { ...previous, [key]: undefined };
    });
  }

  function handleOverlayClick(event: MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget && !busy) onClose();
  }

  function handleCoordinatorChange(id: string) {
    setForm((previous) => ({ ...previous, coordinatorAgentId: id }));
    clearError('coordinator');
  }

  function handleWorkerChange(id: string) {
    const agent = props.agents.find((option) => option.id === id);
    setForm((previous) => ({
      ...previous,
      workerAgentId: id,
      workerCmd: agent?.command || ''
    }));
    clearError('workerCmd');
  }

  function validate(): FormErrors {
    const next: FormErrors = {};
    if (!form.objective.trim()) next.objective = '请填写运行目标';
    if (
      !form.workspaceId ||
      !props.workspaces.some((workspace) => workspace.id === form.workspaceId)
    ) {
      next.workspaceId = '请选择项目工作区';
    }
    if (!coordinator) next.coordinator = '请选择协调者 Agent';
    if (!form.workerCmd.trim()) next.workerCmd = '请填写 Worker 命令';
    return next;
  }

  function buildInput(): CreateRunInput {
    const workerCmd = form.workerCmd.trim();
    const input: CreateRunInput = {
      objective: form.objective.trim(),
      workspaceId: form.workspaceId,
      coordinatorAgent: coordinator ? coordinator.name?.trim() || coordinator.id : '',
      coordinatorCmd: coordinator
        ? coordinator.coordinatorCommand || coordinator.command || ''
        : '',
      workerCmd,
      agentCmd: workerCmd,
      agentName: workerAgent?.name?.trim() || workerAgent?.id || 'worker',
      concurrency: form.concurrency,
      permissionMode: form.permissionMode,
      testCommand: form.testCommand.trim(),
      allowedPaths: parseAllowedPaths(form.allowedPathsText)
    };

    const coordinatorProviderId = form.coordinatorProviderId.trim();
    const coordinatorModel = form.coordinatorModel.trim();
    const coordinatorEffort = form.coordinatorEffort.trim();
    const providerId = form.providerId.trim();
    const model = form.model.trim();
    const effort = form.effort.trim();

    if (coordinatorProviderId) input.coordinatorProviderId = coordinatorProviderId;
    if (coordinatorModel) input.coordinatorModel = coordinatorModel;
    if (coordinatorEffort) input.coordinatorEffort = coordinatorEffort;
    if (providerId) input.providerId = providerId;
    if (model) input.model = model;
    if (effort) input.effort = effort;

    return input;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || pendingRef.current) return;

    const nextErrors = validate();
    setErrors(nextErrors);
    if (nextErrors.objective) {
      objectiveRef.current?.focus();
      return;
    }
    if (nextErrors.workspaceId) {
      workspaceRef.current?.focus();
      return;
    }
    if (nextErrors.coordinator) {
      coordinatorRef.current?.focus();
      return;
    }
    if (nextErrors.workerCmd) {
      workerCmdRef.current?.focus();
      return;
    }

    pendingRef.current = true;
    setPending(true);
    try {
      await props.onCreate(buildInput());
    } catch {
      // Server errors are rendered from props.error by the parent.
    } finally {
      pendingRef.current = false;
      if (mountedRef.current) setPending(false);
    }
  }

  return (
    <div
      className="ao-newrun-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="新建运行"
      data-testid="new-run-modal"
      onClick={handleOverlayClick}
    >
      <section className="ao-newrun-card">
        <header className="ao-newrun-header">
          <div>
            <h2>新建运行</h2>
            <p>写下目标，选好项目、协调者与 Worker，创建后立即开始协作。</p>
          </div>
          <button
            type="button"
            className="ao-newrun-close"
            aria-label="关闭"
            data-testid="new-run-close"
            disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
          >
            ×
          </button>
        </header>

        <form
          className="ao-newrun-form"
          data-testid="new-run-form"
          noValidate
          onSubmit={handleSubmit}
        >
          <div className="ao-newrun-body">
            <div className="ao-newrun-field">
              <label htmlFor={objectiveId}>
                目标
                <span className="ao-newrun-required" aria-hidden="true">
                  *
                </span>
              </label>
              <textarea
                id={objectiveId}
                ref={objectiveRef}
                data-testid="new-run-objective"
                aria-label="目标"
                rows={4}
                maxLength={4000}
                required
                aria-required="true"
                aria-invalid={Boolean(errors.objective)}
                aria-describedby={errors.objective ? `${objectiveId}-error` : undefined}
                placeholder="例如：修掉登录页移动端溢出并补回归测试"
                value={form.objective}
                disabled={busy}
                onChange={(event) => {
                  const value = event.target.value;
                  setForm((previous) => ({ ...previous, objective: value }));
                  clearError('objective');
                }}
              />
              {errors.objective ? (
                <p id={`${objectiveId}-error`} className="ao-newrun-field-error" role="alert">
                  {errors.objective}
                </p>
              ) : null}
            </div>

            <div className="ao-newrun-field">
              <label htmlFor={workspaceId}>
                项目
                <span className="ao-newrun-required" aria-hidden="true">
                  *
                </span>
              </label>
              <select
                id={workspaceId}
                ref={workspaceRef}
                data-testid="new-run-workspace"
                aria-label="项目"
                required
                aria-required="true"
                aria-invalid={Boolean(errors.workspaceId)}
                aria-describedby={errors.workspaceId ? `${workspaceId}-error` : undefined}
                value={form.workspaceId}
                disabled={busy}
                onChange={(event) => {
                  const value = event.target.value;
                  setForm((previous) => ({ ...previous, workspaceId: value }));
                  clearError('workspaceId');
                }}
              >
                {props.workspaces.length ? (
                  props.workspaces.map((workspace) => (
                    <option key={workspace.id} value={workspace.id}>
                      {workspaceOptionLabel(workspace)}
                    </option>
                  ))
                ) : (
                  <option value="">还没有代码工作区</option>
                )}
              </select>
              {!props.workspaces.length ? (
                <p className="ao-newrun-hint">还没有可用的项目工作区，请先添加项目。</p>
              ) : null}
              {errors.workspaceId ? (
                <p id={`${workspaceId}-error`} className="ao-newrun-field-error" role="alert">
                  {errors.workspaceId}
                </p>
              ) : null}
            </div>

            <div className="ao-newrun-grid">
              <div className="ao-newrun-field">
                <label htmlFor={coordinatorId}>
                  协调者
                  <span className="ao-newrun-required" aria-hidden="true">
                    *
                  </span>
                </label>
                <select
                  id={coordinatorId}
                  ref={coordinatorRef}
                  data-testid="new-run-coordinator"
                  aria-label="协调者"
                  required
                  aria-required="true"
                  aria-invalid={Boolean(errors.coordinator)}
                  aria-describedby={errors.coordinator ? `${coordinatorId}-error` : undefined}
                  value={form.coordinatorAgentId}
                  disabled={busy}
                  onChange={(event) => handleCoordinatorChange(event.target.value)}
                >
                  {props.agents.length ? (
                    props.agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agentOptionLabel(agent)}
                      </option>
                    ))
                  ) : (
                    <option value="">没有可用的本机 Agent</option>
                  )}
                </select>
                {!props.agents.length ? (
                  <p className="ao-newrun-hint">未检测到可用的本机 Agent。</p>
                ) : null}
                {errors.coordinator ? (
                  <p id={`${coordinatorId}-error`} className="ao-newrun-field-error" role="alert">
                    {errors.coordinator}
                  </p>
                ) : null}
              </div>

              <div className="ao-newrun-field">
                <label htmlFor={workerId}>Worker</label>
                <select
                  id={workerId}
                  data-testid="new-run-worker"
                  aria-label="Worker"
                  value={form.workerAgentId}
                  disabled={busy}
                  onChange={(event) => handleWorkerChange(event.target.value)}
                >
                  {props.agents.length ? (
                    props.agents.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agentOptionLabel(agent)}
                      </option>
                    ))
                  ) : (
                    <option value="">没有可用的本机 Agent</option>
                  )}
                </select>
              </div>
            </div>

            <div className="ao-newrun-field">
              <label htmlFor={workerCmdId}>
                Worker 命令
                <span className="ao-newrun-required" aria-hidden="true">
                  *
                </span>
              </label>
              <input
                id={workerCmdId}
                ref={workerCmdRef}
                type="text"
                data-testid="new-run-worker-command"
                aria-label="Worker 命令"
                value={form.workerCmd}
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                required
                aria-required="true"
                aria-invalid={Boolean(errors.workerCmd)}
                aria-describedby={errors.workerCmd ? `${workerCmdId}-error` : undefined}
                placeholder='codex exec --sandbox workspace-write "$AGENT_OFFICE_PROMPT"'
                onChange={(event) => {
                  const value = event.target.value;
                  setForm((previous) => ({ ...previous, workerCmd: value }));
                  clearError('workerCmd');
                }}
              />
              {errors.workerCmd ? (
                <p id={`${workerCmdId}-error`} className="ao-newrun-field-error" role="alert">
                  {errors.workerCmd}
                </p>
              ) : null}
            </div>

            <div className="ao-newrun-grid">
              <div className="ao-newrun-field">
                <label htmlFor={concurrencyId}>并发数</label>
                <select
                  id={concurrencyId}
                  data-testid="new-run-concurrency"
                  aria-label="并发数"
                  value={form.concurrency}
                  disabled={busy}
                  onChange={(event) => {
                    const concurrency = Number(event.target.value);
                    setForm((previous) => ({
                      ...previous,
                      concurrency: CONCURRENCY_OPTIONS.includes(
                        concurrency as (typeof CONCURRENCY_OPTIONS)[number]
                      )
                        ? concurrency
                        : 2
                    }));
                  }}
                >
                  {CONCURRENCY_OPTIONS.map((count) => (
                    <option key={count} value={count}>
                      {count}
                    </option>
                  ))}
                </select>
              </div>

              <div className="ao-newrun-field">
                <label htmlFor={permissionId}>权限模式</label>
                <select
                  id={permissionId}
                  data-testid="new-run-permission"
                  aria-label="权限模式"
                  value={form.permissionMode}
                  disabled={busy}
                  aria-describedby={`${permissionId}-hint`}
                  onChange={(event) => {
                    const permissionMode = event.target.value as PermissionMode;
                    setForm((previous) => ({ ...previous, permissionMode }));
                  }}
                >
                  {PERMISSION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <p id={`${permissionId}-hint`} className="ao-newrun-hint">
                  {permissionDescription}
                </p>
              </div>
            </div>

            <div className="ao-newrun-grid">
              <div className="ao-newrun-field">
                <label htmlFor={testCommandId}>测试命令（可选）</label>
                <input
                  id={testCommandId}
                  type="text"
                  data-testid="new-run-test-command"
                  aria-label="测试命令（可选）"
                  value={form.testCommand}
                  disabled={busy}
                  autoComplete="off"
                  placeholder="python3 -m unittest"
                  onChange={(event) => {
                    const value = event.target.value;
                    setForm((previous) => ({ ...previous, testCommand: value }));
                  }}
                />
              </div>

              <div className="ao-newrun-field">
                <label htmlFor={allowedPathsId}>允许路径（可选）</label>
                <input
                  id={allowedPathsId}
                  type="text"
                  data-testid="new-run-allowed-paths"
                  aria-label="允许路径（可选）"
                  value={form.allowedPathsText}
                  disabled={busy}
                  autoComplete="off"
                  placeholder="src/**, tests/**"
                  onChange={(event) => {
                    const value = event.target.value;
                    setForm((previous) => ({ ...previous, allowedPathsText: value }));
                  }}
                />
              </div>
            </div>

            <div className="ao-newrun-advanced">
              <button
                type="button"
                className="ao-newrun-advanced-toggle"
                aria-expanded={advancedOpen}
                aria-controls={advancedId}
                data-testid="new-run-advanced-toggle"
                disabled={busy}
                onClick={() => setAdvancedOpen((open) => !open)}
              >
                <span>高级 / 路由设置</span>
                <span className="ao-newrun-advanced-state">
                  {advancedOpen ? '收起' : '可选 · 展开'}
                </span>
              </button>

              <div
                id={advancedId}
                className="ao-newrun-advanced-panel"
                data-testid="new-run-advanced-panel"
                hidden={!advancedOpen}
              >
                <p className="ao-newrun-hint">
                  留空沿用命令默认；填写的 Provider、模型与 Effort
                  会原样交给服务端，不会被静默丢弃。
                </p>

                <fieldset className="ao-newrun-route-group">
                  <legend>协调者路由</legend>
                  <div className="ao-newrun-route-grid">
                    <label className="ao-newrun-field">
                      <span>协调者 Provider</span>
                      <select
                        aria-label="协调者 Provider"
                        data-testid="new-run-coordinator-provider"
                        value={form.coordinatorProviderId}
                        disabled={busy}
                        onChange={(event) => {
                          const value = event.target.value;
                          setForm((previous) => ({
                            ...previous,
                            coordinatorProviderId: value
                          }));
                        }}
                      >
                        <option value="">不改（沿用命令默认）</option>
                        {props.providers.map((provider) => (
                          <option key={provider.id} value={provider.id}>
                            {providerOptionLabel(provider)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="ao-newrun-field">
                      <span>协调者模型</span>
                      <input
                        type="text"
                        aria-label="协调者模型"
                        data-testid="new-run-coordinator-model"
                        value={form.coordinatorModel}
                        maxLength={200}
                        disabled={busy}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="沿用命令默认"
                        onChange={(event) => {
                          const value = event.target.value;
                          setForm((previous) => ({
                            ...previous,
                            coordinatorModel: value
                          }));
                        }}
                      />
                    </label>
                    <label className="ao-newrun-field">
                      <span>协调者 Effort</span>
                      <select
                        aria-label="协调者 Effort"
                        data-testid="new-run-coordinator-effort"
                        value={form.coordinatorEffort}
                        disabled={busy}
                        onChange={(event) => {
                          const value = event.target.value;
                          setForm((previous) => ({
                            ...previous,
                            coordinatorEffort: value
                          }));
                        }}
                      >
                        <option value="">默认</option>
                        {EFFORT_OPTIONS.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </fieldset>

                <fieldset className="ao-newrun-route-group">
                  <legend>Worker 路由</legend>
                  <div className="ao-newrun-route-grid">
                    <label className="ao-newrun-field">
                      <span>Worker Provider</span>
                      <select
                        aria-label="Worker Provider"
                        data-testid="new-run-worker-provider"
                        value={form.providerId}
                        disabled={busy}
                        onChange={(event) => {
                          const value = event.target.value;
                          setForm((previous) => ({ ...previous, providerId: value }));
                        }}
                      >
                        <option value="">不改（沿用命令默认）</option>
                        {props.providers.map((provider) => (
                          <option key={provider.id} value={provider.id}>
                            {providerOptionLabel(provider)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="ao-newrun-field">
                      <span>Worker 模型</span>
                      <input
                        type="text"
                        aria-label="Worker 模型"
                        data-testid="new-run-worker-model"
                        value={form.model}
                        maxLength={200}
                        disabled={busy}
                        autoComplete="off"
                        spellCheck={false}
                        placeholder="沿用命令默认"
                        onChange={(event) => {
                          const value = event.target.value;
                          setForm((previous) => ({ ...previous, model: value }));
                        }}
                      />
                    </label>
                    <label className="ao-newrun-field">
                      <span>Worker Effort</span>
                      <select
                        aria-label="Worker Effort"
                        data-testid="new-run-worker-effort"
                        value={form.effort}
                        disabled={busy}
                        onChange={(event) => {
                          const value = event.target.value;
                          setForm((previous) => ({ ...previous, effort: value }));
                        }}
                      >
                        <option value="">默认</option>
                        {EFFORT_OPTIONS.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </fieldset>
              </div>
            </div>
          </div>

          <footer className="ao-newrun-footer">
            {props.error ? (
              <p className="ao-newrun-feedback" role="alert" data-testid="new-run-error">
                {props.error}
              </p>
            ) : null}
            <div className="ao-newrun-actions">
              <button
                type="button"
                className="ao-newrun-button ao-newrun-button-secondary"
                data-testid="new-run-cancel"
                disabled={busy}
                onClick={() => {
                  if (!busy) onClose();
                }}
              >
                取消
              </button>
              <button
                type="submit"
                className="ao-newrun-button ao-newrun-button-primary"
                data-testid="new-run-submit"
                aria-busy={busy || undefined}
                disabled={busy}
              >
                {busy ? '创建中…' : '创建运行'}
              </button>
            </div>
          </footer>
        </form>
      </section>
    </div>
  );
}
