import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { PermissionMode, RemoteHost } from '../../api/types';
import type { CreateRunInput, NewRunModalProps } from '../contracts';
import { Modal } from '../modal/Modal';
import './newrun.css';
import {
  RUN_TEMPLATES,
  applyRunTemplate,
  selectedRunTemplateId,
  type RunTemplateId
} from './runTemplates';

const EFFORT_OPTIONS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const CONCURRENCY_OPTIONS = [1, 2, 3, 4] as const;
const EMPTY_HOSTS: RemoteHost[] = [];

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
  hostId: string;
}

interface FormErrors {
  objective?: string;
  workspaceId?: string;
  coordinator?: string;
  workerCmd?: string;
  permission?: string;
  host?: string;
}

interface PermissionAdjustment {
  mode: PermissionMode;
  notice: string;
}

interface CreateErrorView {
  code: string;
  status: number;
  message: string;
  raw: string;
  permissionRelated: boolean;
}

const ALL_PERMISSION_MODES = PERMISSION_OPTIONS.map((option) => option.value);
const PERMISSION_ERROR_CODES = new Set([
  'permission_mode_unsupported',
  'bad_permission_mode',
  'permission_mode_invalid',
  'permission_escalation'
]);
const HOST_ERROR_CODES = new Set([
  'host_not_found',
  'host_ambiguous',
  'remote_host_offline',
  'remote_host_unreachable',
  'remote_scope_denied',
  'remote_session_revoked',
  'remote_session_expired',
  'remote_unauthorized',
  'remote_transport_config',
  'remote_project_invalid'
]);

const CREATE_ERROR_COPY: Record<string, string> = {
  permission_mode_unsupported:
    '当前 Worker Agent 不支持所选权限模式，请改选该 Agent 支持的权限后重试。',
  bad_permission_mode: '权限模式无效，请重新选择。',
  permission_mode_invalid: '权限模式无效，请重新选择。',
  permission_escalation: '所选权限模式超过运行或父级上限，请降低权限后重试。',
  unsupported_coordinator_provider: '协调者 Provider 不受支持，请调整高级路由或协调者命令。',
  provider_switch_unsupported: '当前 Agent 命令不支持切换 Provider，请调整高级路由。',
  model_effort_unsupported: '当前 Provider、模型或 Effort 组合不受支持，请调整后重试。',
  objective_required: '运行目标不能为空。',
  workspace_required: '请选择有效的项目工作区。',
  bad_concurrency: '并发数必须是 1–4。',
  unauthorized: '当前会话无权创建运行，请刷新页面后重试。',
  route_no_match: '当前路由没有匹配任何存活 Worker。',
  host_not_found: '所选执行主机不存在，请刷新主机列表后重试。',
  host_ambiguous: '主机名称匹配到多个目标，请改选具体环境或主机 ID。',
  remote_host_offline: '所选执行主机离线或已停用，请恢复连接后重试。',
  remote_host_unreachable: '无法连接所选执行主机，请检查网络后手动重试。',
  remote_scope_denied: '所选主机的授权 scope 不足，远程 Worker 至少需要 supervised。',
  remote_session_revoked: '所选主机的配对会话已撤销，请重新配对。',
  remote_session_expired: '所选主机的配对会话已过期，请重新配对。',
  remote_unauthorized: '所选执行主机认证无效，请重新配对。',
  remote_transport_config: '所选执行主机的传输配置不完整，请检查 SSH 或 Endpoint。',
  remote_project_invalid: '远程主机上的项目路径无效，请检查该主机的项目 Setup。'
};

function agentDisplayName(agent: NewRunModalProps['agents'][number] | null): string {
  if (!agent) return '当前 Agent';
  return String(agent.name || agent.id || '当前 Agent');
}

function permissionLabel(mode: PermissionMode): string {
  return PERMISSION_OPTIONS.find((option) => option.value === mode)?.label || mode;
}

function permissionModeList(modes: PermissionMode[]): string {
  return modes.length ? modes.map(permissionLabel).join('、') : '无';
}

function agentPermissionModes(
  agent: NewRunModalProps['agents'][number] | null
): PermissionMode[] | null {
  const capabilities = agent?.capabilities;
  if (
    !capabilities ||
    typeof capabilities !== 'object' ||
    !Object.prototype.hasOwnProperty.call(capabilities, 'permissionModes')
  ) {
    return null;
  }
  const declared = capabilities.permissionModes;
  if (!Array.isArray(declared)) return null;
  return ALL_PERMISSION_MODES.filter((mode) => declared.includes(mode));
}

function samePermissionSet(left: PermissionMode[], right: PermissionMode[]): boolean {
  return left.length === right.length && left.every((mode) => right.includes(mode));
}

function safePermissionFallback(modes: PermissionMode[]): PermissionMode | '' {
  return ALL_PERMISSION_MODES.find((mode) => modes.includes(mode)) || '';
}

function adjustPermissionForWorker(
  current: PermissionMode,
  worker: NewRunModalProps['agents'][number] | null
): PermissionAdjustment {
  const modes = agentPermissionModes(worker);
  if (modes === null) return { mode: current, notice: '' };
  if (!modes.length) {
    return {
      mode: current,
      notice: `Worker ${agentDisplayName(worker)} 未声明任何可用权限模式，无法创建运行。`
    };
  }
  if (modes.includes(current)) return { mode: current, notice: '' };
  const fallback = safePermissionFallback(modes);
  if (!fallback) return { mode: current, notice: '' };
  return {
    mode: fallback,
    notice: `Worker ${agentDisplayName(worker)} 不支持“${permissionLabel(current)}”，已自动切换为“${permissionLabel(fallback)}”。`
  };
}

function adjustPermissionForCoordinator(
  current: PermissionMode,
  coordinator: NewRunModalProps['agents'][number] | null,
  worker: NewRunModalProps['agents'][number] | null
): PermissionAdjustment {
  const coordinatorModes = agentPermissionModes(coordinator);
  if (coordinatorModes === null) return { mode: current, notice: '' };
  if (!coordinatorModes.length) {
    return {
      mode: current,
      notice: `协调者 ${agentDisplayName(coordinator)} 未声明任何可用权限模式；服务端创建时只校验 Worker 权限，当前保留 Worker 可用模式。`
    };
  }
  if (coordinatorModes.includes(current)) return { mode: current, notice: '' };
  const workerModes = agentPermissionModes(worker);
  const common = coordinatorModes.filter(
    (mode) => workerModes === null || workerModes.includes(mode)
  );
  const fallback = safePermissionFallback(common);
  if (fallback) {
    return {
      mode: fallback,
      notice: `协调者 ${agentDisplayName(coordinator)} 不支持“${permissionLabel(current)}”；服务端创建时只校验 Worker 权限，已自动切换为双方兼容的“${permissionLabel(fallback)}”。`
    };
  }
  return {
    mode: current,
    notice: `协调者 ${agentDisplayName(coordinator)} 不支持“${permissionLabel(current)}”，且与 Worker 没有共同支持的模式；服务端只校验 Worker 权限，已保留 Worker 可用的当前模式。`
  };
}

function createErrorView(input: unknown): CreateErrorView | null {
  if (!input) return null;
  let code = '';
  let status = 0;
  let raw = '';

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return null;
    const match = trimmed.match(/^([a-z][a-z0-9_]*)\s*(?:\((\d+)\))?[：:]\s*([\s\S]*)$/i);
    if (match) {
      code = match[1];
      status = Number(match[2] || 0);
      raw = match[3].trim();
    } else {
      raw = trimmed;
    }
  } else if (typeof input === 'object') {
    const row = input as Record<string, unknown>;
    code = typeof row.code === 'string' ? row.code : '';
    status = typeof row.status === 'number' ? row.status : 0;
    const payload =
      row.payload && typeof row.payload === 'object'
        ? (row.payload as Record<string, unknown>)
        : null;
    if (payload) {
      if (!code && typeof payload.code === 'string') code = payload.code;
      if (!status && typeof payload.status === 'number' && Number.isFinite(payload.status)) {
        status = payload.status;
      }
      raw = String(payload.error || payload.message || '');
    }
    if (!raw) raw = String(row.message || row.error || '');
  }

  raw = raw.trim();
  const friendly = code ? CREATE_ERROR_COPY[code] || '' : '';
  const meta = [code, status ? `HTTP ${status}` : ''].filter(Boolean).join(' · ');
  const message = friendly
    ? `${friendly}${meta ? `（${meta}）` : ''}${
        raw && raw !== friendly && !raw.includes(friendly) ? `：${raw}` : ''
      }`
    : raw || '创建运行失败，请重试。';
  return {
    code,
    status,
    message,
    raw,
    permissionRelated:
      PERMISSION_ERROR_CODES.has(code) ||
      /permission/i.test(code) ||
      /permission|权限模式/i.test(raw)
  };
}

function preferredAgent(agents: NewRunModalProps['agents'], preferredId: string) {
  return agents.find((agent) => agent.id === preferredId) || agents[0] || null;
}

function initialForm(
  agents: NewRunModalProps['agents'],
  workspaces: NewRunModalProps['workspaces'],
  defaults?: NewRunModalProps['defaults']
): FormState {
  const coordinator = preferredAgent(agents, 'claude');
  const worker = preferredAgent(agents, 'codex');
  const preferredWorkspace = String(defaults?.workspaceId || '').trim();
  const workspaceId =
    preferredWorkspace && workspaces.some((workspace) => workspace.id === preferredWorkspace)
      ? preferredWorkspace
      : workspaces[0]?.id || '';
  return {
    objective: '',
    workspaceId,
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
    effort: '',
    hostId: 'local'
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

function isLocalHost(host: RemoteHost): boolean {
  return host.isLocal === true || host.id === 'local' || host.transport === 'local';
}

function hostOptionLabel(host: RemoteHost): string {
  if (isLocalHost(host)) return '本机 · local';
  const environment = String(host.environment || host.id || 'remote').trim();
  const name = String(host.name || host.id || 'remote').trim();
  const transport = String(host.transport || 'lan').trim();
  return `${environment} · ${name} (${transport})`;
}

function hostAvailability(host: RemoteHost): {
  available: boolean;
  retryable: boolean;
  reason: string;
} {
  if (isLocalHost(host)) {
    return { available: true, retryable: false, reason: '' };
  }
  if (host.enabled === false) {
    return { available: false, retryable: false, reason: '主机已停用' };
  }
  if (host.authorized === false) {
    if (
      host.lastError === 'remote_session_revoked' ||
      host.lastError === 'remote_session_expired'
    ) {
      return {
        available: false,
        retryable: false,
        reason: '配对会话已撤销或过期，请重新配对'
      };
    }
    return { available: false, retryable: false, reason: '认证未授权，请重新配对' };
  }
  const scope = String(host.scope || '').toLowerCase();
  if (scope !== 'supervised' && scope !== 'full') {
    return {
      available: false,
      retryable: false,
      reason:
        scope === 'read'
          ? '权限不足：仅 read，至少需要 supervised'
          : '权限不足：至少需要 supervised'
    };
  }
  if (String(host.status || '').toLowerCase() !== 'online') {
    return {
      available: false,
      retryable: true,
      reason: '主机离线或不可达，提交时将重新探测'
    };
  }
  return { available: true, retryable: false, reason: '' };
}

function selectedHostFrom(hosts: RemoteHost[], hostId: string): RemoteHost | null {
  if (!hostId || hostId === 'local') return null;
  return hosts.find((host) => host.id === hostId && !isLocalHost(host)) || null;
}

export function NewRunModal(props: NewRunModalProps) {
  const { open, creating, onClose, workspaces, agents } = props;
  const hosts = props.hosts || EMPTY_HOSTS;
  const [form, setForm] = useState<FormState>(() =>
    initialForm(agents, workspaces, props.defaults)
  );
  const [errors, setErrors] = useState<FormErrors>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [serverError, setServerError] = useState<CreateErrorView | null>(null);
  const [dismissedPropError, setDismissedPropError] = useState('');
  const [permissionNotice, setPermissionNotice] = useState('');

  const baseId = useId();
  const objectiveId = `${baseId}-objective`;
  const workspaceId = `${baseId}-workspace`;
  const hostSelectId = `${baseId}-host`;
  const coordinatorId = `${baseId}-coordinator`;
  const workerId = `${baseId}-worker`;
  const workerCmdId = `${baseId}-worker-cmd`;
  const concurrencyId = `${baseId}-concurrency`;
  const permissionId = `${baseId}-permission`;
  const testCommandId = `${baseId}-test-command`;
  const allowedPathsId = `${baseId}-allowed-paths`;
  const advancedId = `${baseId}-advanced`;
  const permissionCapabilityId = `${baseId}-permission-capability`;
  const serverErrorId = `${baseId}-server-error`;
  const stepObjectiveId = `${baseId}-step-objective`;
  const stepExecutionId = `${baseId}-step-execution`;
  const stepDeliveryId = `${baseId}-step-delivery`;
  const templateGroupId = `${baseId}-templates`;
  const workspaceHintId = `${workspaceId}-hint`;

  const objectiveRef = useRef<HTMLTextAreaElement>(null);
  const workspaceRef = useRef<HTMLSelectElement>(null);
  const hostRef = useRef<HTMLSelectElement>(null);
  const coordinatorRef = useRef<HTMLSelectElement>(null);
  const workerCmdRef = useRef<HTMLInputElement>(null);
  const permissionRef = useRef<HTMLSelectElement>(null);
  const pendingRef = useRef(false);
  const mountedRef = useRef(true);
  const wasOpenRef = useRef(false);
  const formRef = useRef(form);
  formRef.current = form;

  const busy = creating || pending;
  const workspaceMissing = props.workspaces.length === 0;
  const activeTemplateId = selectedRunTemplateId(form.objective);
  const coordinator = agents.find((agent) => agent.id === form.coordinatorAgentId) || null;
  const workerAgent = agents.find((agent) => agent.id === form.workerAgentId) || null;
  const selectedHost = selectedHostFrom(hosts, form.hostId);
  const selectedHostAvailability = selectedHost ? hostAvailability(selectedHost) : null;
  const coordinatorModes = agentPermissionModes(coordinator);
  const workerModes = agentPermissionModes(workerAgent);
  const workerCannotRun = workerModes !== null && workerModes.length === 0;
  const permissionDescription = workerCannotRun
    ? '当前 Worker Agent 未声明任何可用权限模式，无法创建运行。'
    : PERMISSION_OPTIONS.find((option) => option.value === form.permissionMode)?.description || '';

  const propErrorView =
    props.error && props.error !== dismissedPropError ? createErrorView(props.error) : null;
  const displayedServerError = propErrorView || serverError;
  const hostErrorRelated = Boolean(
    displayedServerError && HOST_ERROR_CODES.has(displayedServerError.code)
  );

  const permissionMessages: string[] = [];
  if (permissionNotice) permissionMessages.push(permissionNotice);
  if (workerModes !== null) {
    if (!workerModes.length) {
      permissionMessages.push(
        `Worker ${agentDisplayName(workerAgent)} 未声明任何可用权限模式，无法创建运行。`
      );
    } else if (workerModes.length < PERMISSION_OPTIONS.length) {
      permissionMessages.push(
        `权限选项按 Worker ${agentDisplayName(workerAgent)} 的能力限制：支持 ${permissionModeList(workerModes)}；其余选项已禁用并标注“该 Agent 不支持”。`
      );
    }
  }
  if (coordinatorModes !== null) {
    if (workerModes !== null) {
      if (!samePermissionSet(coordinatorModes, workerModes)) {
        permissionMessages.push(
          `协调者 ${agentDisplayName(coordinator)} 声明支持：${permissionModeList(coordinatorModes)}；Worker ${agentDisplayName(workerAgent)} 声明支持：${permissionModeList(workerModes)}。选择器与提交约束以 Worker 为准，服务端创建时只校验 Worker 权限。`
        );
      }
    } else if (coordinatorModes.length === 0) {
      permissionMessages.push(
        `协调者 ${agentDisplayName(coordinator)} 未声明任何可用权限模式；服务端创建时只校验 Worker 权限，请确认该协调者仍可运行。`
      );
    } else if (coordinatorModes.length < PERMISSION_OPTIONS.length) {
      permissionMessages.push(
        `协调者 ${agentDisplayName(coordinator)} 仅声明支持 ${permissionModeList(coordinatorModes)}；服务端创建时只校验 Worker 权限。`
      );
    }
    if (
      coordinatorModes.length > 0 &&
      !coordinatorModes.includes(form.permissionMode) &&
      !permissionNotice
    ) {
      permissionMessages.push(
        `当前权限模式“${permissionLabel(form.permissionMode)}”不在协调者 ${agentDisplayName(coordinator)} 声明的支持范围内；服务端不会因此拒绝创建，但协调者可能无法按此模式执行。`
      );
    }
  }
  const uniquePermissionMessages = Array.from(new Set(permissionMessages));

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!props.error) setDismissedPropError('');
  }, [props.error]);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    const opening = !wasOpenRef.current;
    wasOpenRef.current = true;
    let next = opening ? initialForm(agents, workspaces, props.defaults) : formRef.current;
    if (opening) {
      setErrors({});
      setAdvancedOpen(false);
      setServerError(null);
      setDismissedPropError('');
      setPermissionNotice('');
    }

    const workspaceValid = workspaces.some((workspace) => workspace.id === next.workspaceId);
    if (!workspaceValid) {
      next = { ...next, workspaceId: workspaces[0]?.id || '' };
    }
    if (next.hostId !== 'local' && !selectedHostFrom(hosts, next.hostId)) {
      next = { ...next, hostId: 'local' };
    }

    const currentCoordinator = agents.find((agent) => agent.id === next.coordinatorAgentId);
    const nextCoordinator = currentCoordinator || preferredAgent(agents, 'claude');
    const nextCoordinatorId = nextCoordinator?.id || '';
    if (nextCoordinatorId !== next.coordinatorAgentId) {
      next = { ...next, coordinatorAgentId: nextCoordinatorId };
    }

    const currentWorker = agents.find((agent) => agent.id === next.workerAgentId);
    const nextWorker = currentWorker || preferredAgent(agents, 'codex');
    const nextWorkerId = nextWorker?.id || '';
    if (nextWorkerId !== next.workerAgentId) {
      next = {
        ...next,
        workerAgentId: nextWorkerId,
        workerCmd: nextWorker?.command || ''
      };
    }

    const workerAdjustment = adjustPermissionForWorker(next.permissionMode, nextWorker);
    next = { ...next, permissionMode: workerAdjustment.mode };
    const coordinatorAdjustment = adjustPermissionForCoordinator(
      next.permissionMode,
      nextCoordinator,
      nextWorker
    );
    next = { ...next, permissionMode: coordinatorAdjustment.mode };
    const notice = [workerAdjustment.notice, coordinatorAdjustment.notice]
      .filter(Boolean)
      .join(' ');
    setForm(next);
    formRef.current = next;
    setPermissionNotice(notice);
  }, [open, workspaces, agents, hosts, props.defaults]);

  useEffect(() => {
    if (open && displayedServerError?.permissionRelated) {
      permissionRef.current?.focus();
    }
  }, [
    open,
    displayedServerError?.permissionRelated,
    displayedServerError?.code,
    displayedServerError?.message
  ]);

  useEffect(() => {
    if (open && hostErrorRelated) {
      hostRef.current?.focus();
    }
  }, [open, hostErrorRelated, displayedServerError?.code, displayedServerError?.message]);

  function clearError(key: keyof FormErrors) {
    setErrors((previous) => {
      if (!previous[key]) return previous;
      return { ...previous, [key]: undefined };
    });
  }

  function dismissServerError() {
    if (props.error) setDismissedPropError(props.error);
    if (serverError) setServerError(null);
  }

  function handleTemplateSelect(templateId: RunTemplateId) {
    setForm((previous) => applyRunTemplate(previous, templateId));
    clearError('objective');
    dismissServerError();
    objectiveRef.current?.focus();
  }

  if (!open) return null;

  const permissionValue = workerCannotRun ? '' : form.permissionMode;
  const permissionAriaInvalid =
    workerCannotRun ||
    Boolean(errors.permission) ||
    Boolean(displayedServerError?.permissionRelated);
  const permissionDescribedBy = [
    `${permissionId}-hint`,
    uniquePermissionMessages.length ? permissionCapabilityId : '',
    errors.permission ? `${permissionId}-error` : '',
    displayedServerError?.permissionRelated ? serverErrorId : ''
  ]
    .filter(Boolean)
    .join(' ');

  function handleCoordinatorChange(id: string) {
    const nextCoordinator = agents.find((agent) => agent.id === id) || null;
    const adjustment = adjustPermissionForCoordinator(
      form.permissionMode,
      nextCoordinator,
      workerAgent
    );
    setForm((previous) => ({
      ...previous,
      coordinatorAgentId: id,
      permissionMode: adjustment.mode
    }));
    setPermissionNotice(adjustment.notice);
    clearError('coordinator');
    dismissServerError();
  }

  function handleWorkerChange(id: string) {
    const agent = agents.find((option) => option.id === id) || null;
    const workerAdjustment = adjustPermissionForWorker(form.permissionMode, agent);
    const coordinatorAdjustment = adjustPermissionForCoordinator(
      workerAdjustment.mode,
      coordinator,
      agent
    );
    const notice = [workerAdjustment.notice, coordinatorAdjustment.notice]
      .filter(Boolean)
      .join(' ');
    setForm((previous) => ({
      ...previous,
      workerAgentId: id,
      workerCmd: agent?.command || '',
      permissionMode: coordinatorAdjustment.mode
    }));
    setPermissionNotice(notice);
    clearError('workerCmd');
    clearError('permission');
    dismissServerError();
  }

  function handleHostChange(id: string) {
    setForm((previous) => ({ ...previous, hostId: id || 'local' }));
    clearError('host');
    dismissServerError();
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
    if (form.hostId !== 'local') {
      const host = selectedHostFrom(hosts, form.hostId);
      if (!host) {
        next.host = '所选执行主机不存在，请刷新主机列表后重试';
      } else {
        const availability = hostAvailability(host);
        if (!availability.available && !availability.retryable) {
          next.host = `无法在 ${hostOptionLabel(host)} 执行：${availability.reason}`;
        }
      }
    }
    if (workerModes !== null) {
      if (!workerModes.length) {
        next.permission = '当前 Worker Agent 未声明任何可用权限模式，无法创建运行';
      } else if (!workerModes.includes(form.permissionMode)) {
        next.permission = '当前 Worker Agent 不支持所选权限模式，请重新选择';
      }
    }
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
    const mainSessionId = String(props.defaults?.mainSessionId || '').trim();
    if (mainSessionId) input.mainSessionId = mainSessionId;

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
    const host = selectedHostFrom(hosts, form.hostId);
    if (host) {
      input.hostId = host.id;
      input.environment = String(host.environment || host.id || '').trim() || host.id;
      input.transport = String(host.transport || '').trim();
    }

    return input;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || pendingRef.current) return;
    if (workerCannotRun) {
      setErrors({
        permission: '当前 Worker Agent 未声明任何可用权限模式，无法创建运行'
      });
      permissionRef.current?.focus();
      return;
    }

    setServerError(null);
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
    if (nextErrors.host) {
      hostRef.current?.focus();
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
    if (nextErrors.permission) {
      permissionRef.current?.focus();
      return;
    }

    pendingRef.current = true;
    setPending(true);
    try {
      await props.onCreate(buildInput());
    } catch (err) {
      const view = createErrorView(err);
      if (mountedRef.current && view) setServerError(view);
    } finally {
      pendingRef.current = false;
      if (mountedRef.current) setPending(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      label="新建运行"
      initialFocusRef={objectiveRef}
      busy={busy}
      overlayClassName="ao-newrun-overlay"
      dialogClassName="ao-newrun-card ao-modal--lg"
      overlayTestId="new-run-modal-overlay"
      testId="new-run-modal"
    >
      <header className="ao-newrun-header">
        <div>
          <h2>新建运行</h2>
          <p>三步完成：写下目标、确认执行方式，创建后立即开始协作。</p>
        </div>
        <button
          type="button"
          className="ao-newrun-close"
          aria-label="关闭"
          title="关闭新建运行弹窗"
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
          <section className="ao-newrun-step">
            <div className="ao-newrun-step-head">
              <span className="ao-newrun-step-index" aria-hidden="true">
                1
              </span>
              <div className="ao-newrun-step-heading">
                <h3 id={stepObjectiveId}>目标</h3>
                <p>先选模板快速起草，也可以直接输入自己的想法。</p>
              </div>
            </div>

            <div className="ao-newrun-template-picker">
              <div className="ao-newrun-template-heading">
                <span id={`${templateGroupId}-label`}>模板</span>
                <span>点击填入示例目标；仓库与高级路由保持当前选择</span>
              </div>
              <div
                id={templateGroupId}
                className="ao-newrun-templates"
                role="group"
                aria-labelledby={`${templateGroupId}-label`}
              >
                {RUN_TEMPLATES.map((template) => {
                  const selected = activeTemplateId === template.id;
                  return (
                    <button
                      key={template.id}
                      type="button"
                      className="ao-newrun-template"
                      data-testid={`new-run-template-${template.id}`}
                      aria-pressed={selected}
                      disabled={busy}
                      onClick={() => handleTemplateSelect(template.id)}
                    >
                      <span className="ao-newrun-template-label">{template.label}</span>
                      <span className="ao-newrun-template-indicator" aria-hidden="true">
                        {selected ? '✓' : ''}
                      </span>
                      <span className="ao-newrun-template-description">{template.description}</span>
                    </button>
                  );
                })}
              </div>
            </div>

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
                  dismissServerError();
                }}
              />
              {errors.objective ? (
                <p id={`${objectiveId}-error`} className="ao-newrun-field-error" role="alert">
                  {errors.objective}
                </p>
              ) : null}
            </div>
          </section>

          <section className="ao-newrun-step">
            <div className="ao-newrun-step-head">
              <span className="ao-newrun-step-index" aria-hidden="true">
                2
              </span>
              <div className="ao-newrun-step-heading">
                <h3 id={stepExecutionId}>项目与执行</h3>
                <p>选择项目与主机，确认协调者与 Worker 分工。</p>
              </div>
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
                aria-describedby={
                  [
                    workspaceMissing ? workspaceHintId : '',
                    errors.workspaceId ? `${workspaceId}-error` : ''
                  ]
                    .filter(Boolean)
                    .join(' ') || undefined
                }
                value={form.workspaceId}
                disabled={busy}
                onChange={(event) => {
                  const value = event.target.value;
                  setForm((previous) => ({ ...previous, workspaceId: value }));
                  clearError('workspaceId');
                  dismissServerError();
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
              {workspaceMissing ? (
                <div id={workspaceHintId} className="ao-newrun-workspace-guide" role="status">
                  <strong>还没有可用的项目工作区</strong>
                  <p>请先到「主机/工作区/多仓」或前往添加工作区，完成后返回这里创建运行。</p>
                </div>
              ) : null}
              {errors.workspaceId ? (
                <p id={`${workspaceId}-error`} className="ao-newrun-field-error" role="alert">
                  {errors.workspaceId}
                </p>
              ) : null}
            </div>

            <div className="ao-newrun-field">
              <label htmlFor={hostSelectId}>Worker 放置主机</label>
              <select
                id={hostSelectId}
                ref={hostRef}
                data-testid="new-run-host"
                aria-label="Worker 放置主机"
                aria-invalid={Boolean(
                  errors.host ||
                  hostErrorRelated ||
                  (selectedHostAvailability &&
                    !selectedHostAvailability.available &&
                    !selectedHostAvailability.retryable)
                )}
                aria-describedby={
                  [
                    selectedHost ? `${hostSelectId}-hint` : '',
                    errors.host ? `${hostSelectId}-error` : '',
                    hostErrorRelated ? serverErrorId : ''
                  ]
                    .filter(Boolean)
                    .join(' ') || undefined
                }
                value={form.hostId}
                disabled={busy}
                onChange={(event) => handleHostChange(event.target.value)}
              >
                <option value="local">本机 · local</option>
                {hosts
                  .filter((host) => !isLocalHost(host))
                  .map((host) => {
                    const availability = hostAvailability(host);
                    return (
                      <option
                        key={host.id}
                        value={host.id}
                        disabled={!availability.available && !availability.retryable}
                        title={availability.available ? undefined : availability.reason}
                      >
                        {availability.available
                          ? hostOptionLabel(host)
                          : availability.retryable
                            ? `${hostOptionLabel(host)}（离线，提交时将重新探测）`
                            : `${hostOptionLabel(host)}（不可用：${availability.reason}）`}
                      </option>
                    );
                  })}
              </select>
              {selectedHost && selectedHostAvailability ? (
                <p
                  id={`${hostSelectId}-hint`}
                  className={
                    selectedHostAvailability.available || selectedHostAvailability.retryable
                      ? 'ao-newrun-hint'
                      : 'ao-newrun-field-error'
                  }
                  role={
                    selectedHostAvailability.available || selectedHostAvailability.retryable
                      ? 'status'
                      : 'alert'
                  }
                >
                  {selectedHostAvailability.available
                    ? `Worker 派发目标：${hostOptionLabel(selectedHost)}；协调者仍在本机运行。`
                    : selectedHostAvailability.retryable
                      ? `上次检测：${selectedHostAvailability.reason}。`
                      : `无法在 ${hostOptionLabel(selectedHost)} 执行：${selectedHostAvailability.reason}`}
                </p>
              ) : null}
              {errors.host ? (
                <p id={`${hostSelectId}-error`} className="ao-newrun-field-error" role="alert">
                  {errors.host}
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
                  clearError('permission');
                  dismissServerError();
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
                    dismissServerError();
                  }}
                >
                  {CONCURRENCY_OPTIONS.map((count) => (
                    <option key={count} value={count}>
                      {count}
                    </option>
                  ))}
                </select>
              </div>

              <div
                className={`ao-newrun-field ao-newrun-permission-field${
                  displayedServerError?.permissionRelated ? ' is-server-error' : ''
                }`}
              >
                <label htmlFor={permissionId}>权限模式</label>
                <select
                  id={permissionId}
                  ref={permissionRef}
                  data-testid="new-run-permission"
                  aria-label="权限模式"
                  value={permissionValue}
                  disabled={busy || workerCannotRun}
                  aria-invalid={permissionAriaInvalid}
                  aria-describedby={permissionDescribedBy}
                  onChange={(event) => {
                    const permissionMode = event.target.value as PermissionMode;
                    if (!ALL_PERMISSION_MODES.includes(permissionMode)) return;
                    if (workerModes !== null && !workerModes.includes(permissionMode)) return;
                    setForm((previous) => ({ ...previous, permissionMode }));
                    setPermissionNotice('');
                    clearError('permission');
                    dismissServerError();
                  }}
                >
                  {workerCannotRun ? <option value="">未声明可用权限模式</option> : null}
                  {PERMISSION_OPTIONS.map((option) => {
                    const unsupported = workerModes !== null && !workerModes.includes(option.value);
                    const label = unsupported ? `${option.label}（该 Agent 不支持）` : option.label;
                    return (
                      <option
                        key={option.value}
                        value={option.value}
                        disabled={unsupported}
                        aria-disabled={unsupported || undefined}
                        title={
                          unsupported
                            ? `Worker ${agentDisplayName(workerAgent)} 不支持此模式；可选：${permissionModeList(
                                workerModes || []
                              )}`
                            : undefined
                        }
                      >
                        {label}
                      </option>
                    );
                  })}
                </select>
                <p id={`${permissionId}-hint`} className="ao-newrun-hint">
                  {permissionDescription}
                </p>
                {uniquePermissionMessages.length ? (
                  <div
                    id={permissionCapabilityId}
                    className="ao-newrun-capability"
                    role="status"
                    aria-live="polite"
                  >
                    {uniquePermissionMessages.map((message) => (
                      <p key={message}>{message}</p>
                    ))}
                  </div>
                ) : null}
                {errors.permission ? (
                  <p id={`${permissionId}-error`} className="ao-newrun-field-error" role="alert">
                    {errors.permission}
                  </p>
                ) : null}
              </div>
            </div>
          </section>

          <section className="ao-newrun-step">
            <div className="ao-newrun-step-head">
              <span className="ao-newrun-step-index" aria-hidden="true">
                3
              </span>
              <div className="ao-newrun-step-heading">
                <h3 id={stepDeliveryId}>校验与交付</h3>
                <p>补充可选校验与改动边界；高级路由默认沿用命令配置。</p>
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
                    dismissServerError();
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
                    dismissServerError();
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
                          dismissServerError();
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
                          dismissServerError();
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
                          dismissServerError();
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
                          dismissServerError();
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
                          dismissServerError();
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
                          dismissServerError();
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
          </section>
        </div>

        <footer className="ao-newrun-footer">
          {displayedServerError ? (
            <p
              id={serverErrorId}
              className="ao-newrun-feedback"
              role="alert"
              data-testid="new-run-error"
            >
              {displayedServerError.message}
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
              aria-describedby={
                [
                  workerCannotRun && uniquePermissionMessages.length ? permissionCapabilityId : '',
                  workspaceMissing ? workspaceHintId : ''
                ]
                  .filter(Boolean)
                  .join(' ') || undefined
              }
              disabled={busy || workerCannotRun}
              title={
                workerCannotRun
                  ? '当前 Worker Agent 未声明任何可用权限模式，无法创建运行。'
                  : workspaceMissing
                    ? '请先添加项目工作区，再创建运行。'
                    : undefined
              }
            >
              {busy ? '创建中…' : '创建运行'}
            </button>
          </div>
        </footer>
      </form>
    </Modal>
  );
}
