import type {
  AgentRuntimeInfo,
  DispatchAgentSessionWorkerInput,
  DispatchAgentSessionWorkerResponse
} from '../../api/types';

export interface WorkerDispatchDraft {
  title: string;
  spec: string;
  agentKind: string;
  permissionMode: string;
  model: string;
  baseBranch: string;
}

export interface WorkerDispatchDraftErrors {
  title?: string;
  spec?: string;
  agentKind?: string;
  model?: string;
  baseBranch?: string;
}

export interface WorkerAgentReadinessView {
  selectable: boolean;
  statusLabel: string;
  stateLabel: string;
}

export interface WorkerPermissionOption {
  value: string;
  label: string;
  hint: string;
}

type WorkerAgentState =
  'ready' | 'not_installed' | 'needs_login' | 'version_unusable' | 'permission_denied' | 'unknown';

const WORKER_AGENT_STATE_LABELS: Record<WorkerAgentState, string> = {
  ready: '已就绪',
  not_installed: '未安装',
  needs_login: '需要登录',
  version_unusable: '版本不可用',
  permission_denied: '无权限',
  unknown: '可用（未验证登录）'
};

const WORKER_AGENT_STATES = new Set<string>(Object.keys(WORKER_AGENT_STATE_LABELS));
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;
const BASE_BRANCH_PATTERN = new RegExp('^[A-Za-z0-9._/-]+$');

export const PERMISSION_OPTIONS: ReadonlyArray<WorkerPermissionOption> = [
  {
    value: 'auto-edits',
    label: '自动编辑（推荐）',
    hint: '自动接受文件编辑，其余操作仍按策略确认'
  },
  {
    value: 'supervised',
    label: '每次操作前确认',
    hint: '每个工具/命令都先询问'
  },
  {
    value: 'auto',
    label: '自动',
    hint: '更少打断，适合熟悉的仓库'
  }
];

const WORKER_DISPATCH_ERROR_MESSAGES: Record<string, string> = {
  invalid_worker_request: '任务信息不完整，请检查标题与说明',
  agent_unavailable: '所选 Agent 当前不可用，请在设置中检查',
  agent_needs_login: '所选 Agent 尚未登录，请先在设置中登录或配置 Provider 密钥',
  workspace_required: '当前会话未关联工作区，无法派 Worker',
  session_archived: '已归档会话不能派 Worker',
  concurrency_limit: '当前并发已满，请等待运行中的 Worker 完成后再派',
  provider_not_configured: 'Provider 未配置密钥，无法启动 Worker',
  worker_start_failed: 'Worker 启动失败，请查看详情或重试',
  worker_service_unavailable: 'Worker 服务暂不可用',
  orchestration_unavailable: '编排服务暂不可用'
};

const KNOWN_ERROR_CODES = Object.keys(WORKER_DISPATCH_ERROR_MESSAGES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function readBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
    return undefined;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
    if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  }
  return undefined;
}

function firstNonEmptyText(...values: unknown[]): string {
  for (const value of values) {
    const text = readText(value).trim();
    if (text) return text;
  }
  return '';
}

function readAgentState(value: unknown): WorkerAgentState | null {
  const state = readText(value).trim().toLowerCase();
  return WORKER_AGENT_STATES.has(state) ? (state as WorkerAgentState) : null;
}

function inferLegacyAgentState(
  agent: Record<string, unknown>,
  hasCommand: boolean
): WorkerAgentState {
  if (!hasCommand) return 'not_installed';
  const available = readBoolean(agent.available);
  const found = readBoolean(agent.found);
  if (available === false || found === false) return 'not_installed';
  return 'ready';
}

export function agentReadinessView(
  agent: AgentRuntimeInfo | Record<string, unknown> | null | undefined
): WorkerAgentReadinessView {
  const row = isRecord(agent) ? agent : {};
  const command = readText(row.command).trim();
  const hasCommand = command.length > 0;
  const explicitState = readAgentState(row.state);
  const state = explicitState || inferLegacyAgentState(row, hasCommand);
  const found = readBoolean(row.found);

  let selectable = false;
  if (state === 'ready') {
    selectable = hasCommand;
  } else if (state === 'unknown') {
    selectable = found === true && hasCommand;
  }

  const stateLabel = state === 'unknown' && !selectable ? '未知' : WORKER_AGENT_STATE_LABELS[state];
  return {
    selectable,
    statusLabel: stateLabel,
    stateLabel
  };
}

export function defaultWorkerDispatchDraft(
  agents: ReadonlyArray<AgentRuntimeInfo> | null | undefined,
  defaultAgentKind?: string
): WorkerDispatchDraft {
  const list = Array.isArray(agents) ? agents : [];
  const selectable = list.filter((agent) => agentReadinessView(agent).selectable);
  const preferred = readText(defaultAgentKind).trim();
  const selected =
    (preferred ? selectable.find((agent) => readText(agent.id).trim() === preferred) : undefined) ||
    selectable[0];

  return {
    title: '',
    spec: '',
    agentKind: selected ? readText(selected.id).trim() : '',
    permissionMode: 'auto-edits',
    model: '',
    baseBranch: ''
  };
}

export function validateWorkerDispatchDraft(draft: WorkerDispatchDraft): WorkerDispatchDraftErrors {
  const errors: WorkerDispatchDraftErrors = {};
  const title = readText(draft.title).trim();
  const spec = readText(draft.spec).trim();
  const agentKind = readText(draft.agentKind).trim();
  const model = readText(draft.model).trim();
  const baseBranch = readText(draft.baseBranch).trim();

  if (!title) {
    errors.title = '请填写任务标题';
  } else if (title.length > 120) {
    errors.title = '任务标题不能超过 120 个字符';
  }

  if (!spec) {
    errors.spec = '请填写任务说明';
  } else if (spec.length > 8000) {
    errors.spec = '任务说明不能超过 8000 个字符';
  }

  if (!agentKind) {
    errors.agentKind = '请选择可用的 Agent';
  }

  if (model && !MODEL_PATTERN.test(model)) {
    errors.model = '模型名称格式不正确，最多 200 个字符，且需以字母或数字开头';
  }

  if (baseBranch) {
    if (baseBranch.length > 200) {
      errors.baseBranch = 'Base 分支不能超过 200 个字符';
    } else if (/\s/.test(baseBranch)) {
      errors.baseBranch = 'Base 分支不能包含空白字符';
    } else if (!BASE_BRANCH_PATTERN.test(baseBranch)) {
      errors.baseBranch = 'Base 分支仅支持字母、数字、点、下划线、斜杠和连字符';
    }
  }

  return errors;
}

export function buildWorkerDispatchPayload(
  draft: WorkerDispatchDraft
): DispatchAgentSessionWorkerInput {
  const payload: DispatchAgentSessionWorkerInput = {
    title: readText(draft.title).trim(),
    spec: readText(draft.spec).trim(),
    agentKind: readText(draft.agentKind).trim(),
    permissionMode: readText(draft.permissionMode).trim()
  };
  const model = readText(draft.model).trim();
  const baseBranch = readText(draft.baseBranch).trim();

  if (model) payload.model = model;
  if (baseBranch) payload.baseBranch = baseBranch;
  return payload;
}

function nestedErrorRecords(value: unknown): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  const seen = new Set<Record<string, unknown>>();

  const visit = (candidate: unknown, depth: number): void => {
    if (!isRecord(candidate) || seen.has(candidate) || depth > 2) return;
    seen.add(candidate);
    records.push(candidate);
    for (const key of ['payload', 'details', 'data', 'response']) {
      visit(candidate[key], depth + 1);
    }
  };

  visit(value, 0);
  return records;
}

function findKnownErrorCode(message: string): string {
  const normalized = message.toLowerCase();
  return (
    KNOWN_ERROR_CODES.find((code) => {
      const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?:^|[^a-z0-9_])${escaped}(?:$|[^a-z0-9_])`, 'i').test(normalized);
    }) || ''
  );
}

export function formatWorkerDispatchError(
  errOrResponse: unknown,
  fallback = '派发失败，请重试'
): string {
  const records = nestedErrorRecords(errOrResponse);
  const directMessage = typeof errOrResponse === 'string' ? errOrResponse.trim() : '';
  const message =
    directMessage ||
    firstNonEmptyText(...records.flatMap((record) => [record.message, record.error]));
  const explicitCode = firstNonEmptyText(
    ...records.flatMap((record) => [record.code])
  ).toLowerCase();
  const code = explicitCode || findKnownErrorCode(message);

  if (code && WORKER_DISPATCH_ERROR_MESSAGES[code]) {
    return WORKER_DISPATCH_ERROR_MESSAGES[code];
  }
  if (message) return message;
  return fallback;
}

function shortRunId(runId: string): string {
  const raw = runId.trim();
  if (!raw) return '';
  const compact = raw.replace(/^run[-_]/i, '');
  if (!compact) return raw;
  return compact.length > 8 ? compact.slice(0, 8) : compact;
}

export function formatDispatchSuccess(result: DispatchAgentSessionWorkerResponse): string {
  const record: Record<string, unknown> = isRecord(result) ? result : {};
  const run = isRecord(record.run) ? record.run : {};
  const task = isRecord(record.task) ? record.task : {};
  const dispatch = isRecord(record.dispatch) ? record.dispatch : {};
  const codeRun = isRecord(record.codeRun) ? record.codeRun : {};

  const agentName = firstNonEmptyText(dispatch.agentName, dispatch.agent, codeRun.agentName);
  const title = firstNonEmptyText(task.title, run.objective, dispatch.title);
  const branch = firstNonEmptyText(codeRun.branch, dispatch.branch, dispatch.worktreeBranch);
  const runId = firstNonEmptyText(run.id, dispatch.runId);
  const reference = branch || shortRunId(runId) || '已启动';
  return `已派发 Worker：${agentName || title || 'Worker'}（${reference}）`;
}
