import type {
  CreateWorkflowBody,
  WorkflowDefinition,
  WorkflowPrTrigger,
  WorkflowRun,
  WorkflowStep
} from '../../api/types';
import {
  NETWORK_UNREACHABLE_MESSAGE,
  errorMessage,
  isNetworkErrorMessage
} from '../../utils/format';

const WORKFLOW_STATUS_LABELS: Record<string, string> = {
  queued: '排队中',
  running: '运行中',
  waiting_ask: '等待回答',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  timed_out: '已超时',
  pending: '待执行',
  retrying: '重试中',
  skipped: '已跳过'
};

const WORKFLOW_STATUS_TONES: Record<string, string> = {
  queued: 'neutral',
  pending: 'neutral',
  running: 'busy',
  retrying: 'busy',
  waiting_ask: 'warn',
  succeeded: 'success',
  failed: 'danger',
  timed_out: 'danger',
  cancelled: 'neutral',
  skipped: 'neutral'
};

const WORKFLOW_ERROR_MESSAGES: Record<string, string> = {
  unauthorized: '浏览器会话无效或已过期，请刷新页面后重试',
  bad_request: '请求格式无效，请检查后重试',
  bad_name: '请填写工作流名称',
  bad_description: '用途说明格式不正确或内容过长',
  bad_workspace: '工作区目录不存在或格式不正确',
  bad_everySeconds: '自动运行间隔填写不正确',
  bad_timeoutSeconds: '单次超时时间填写不正确',
  bad_maxConcurrency: '最多同时运行数填写不正确',
  bad_steps: '请至少添加一个有效步骤',
  bad_step_type: '步骤类型只支持智能体（agent）、代码（code）、人工确认（ask）或并行组（parallel）',
  bad_step_id: '步骤 ID 只能包含字母、数字及 ._:-',
  duplicate_step_id: '步骤 ID 不能重复',
  bad_when: '条件格式无效，请检查 path、operator 和 value',
  bad_when_step: '条件只能引用之前的顶层步骤结果',
  bad_next_step: 'next 必须指向存在的工作流步骤或 end',
  bad_onFailure: 'onFailure 必须指向存在的工作流步骤或 end',
  workflow_cycle: '步骤跳转不能形成循环',
  bad_parallel_steps: '并行组至少需要一个子步骤',
  bad_parallel_step: '并行组里的子步骤只支持智能体或代码，且不能嵌套或跳转',
  bad_parallel_failure_mode:
    '并行组的失败处理方式只支持 failFast（任一失败就停止）或 collect（等待全部结束）',
  bad_pr_trigger: 'PR 自动响应规则不正确',
  bad_pr_event: 'PR 自动响应的触发事件不支持',
  bad_argv: '代码步骤需要填写命令参数列表（argv），不能直接写一整段命令',
  bad_command: 'Agent 启动命令格式不正确',
  bad_provider: 'Agent 提供方名称不正确',
  bad_required_reason: '“是否必须填写理由”只能填写 true 或 false',
  bad_cwd: '步骤工作目录必须位于当前工作区内',
  bad_prompt: '智能体步骤需要填写提示词',
  bad_question: '人工确认步骤需要填写问题',
  bad_options: '选项需要填写为若干非空文本',
  reason_required: '这个回答必须填写理由',
  bad_answer: '请填写回答',
  ask_not_pending: '问题已经处理，请刷新列表',
  ask_not_found: '未找到待处理问题，请刷新列表',
  not_found: '未找到对应工作流或运行，可能已被删除',
  run_not_terminal: '运行仍在进行中，请先取消后再重试',
  run_not_retryable: '只有失败、超时或已取消的运行可以重试',
  workflow_active: '工作流仍有进行中的运行，暂时不能删除',
  no_workflows: '工作流服务暂不可用，请确认 bridge 正常运行',
  workflow_failed: '工作流操作失败，请稍后重试',
  bad_status: '工作流状态不正确',
  bad_reason: '填写理由格式不正确',
  bad_idempotency_key: '重复提交标识格式不正确',
  payload_too_large: '请求内容过大',
  timeout: '请求超时，请检查服务状态后重试'
};

const TERMINAL_RUN_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'timed_out']);
const ACTIVE_RUN_STATUSES = new Set(['queued', 'running', 'waiting_ask']);
const STEP_TYPE_LABELS: Record<string, string> = {
  agent: '智能体',
  code: '代码',
  ask: '人工确认',
  parallel: '并行组'
};

const CONDITION_OPERATORS = new Set([
  'equals',
  'notEquals',
  'contains',
  'notContains',
  'exists',
  'truthy',
  'falsy',
  'in',
  'gt',
  'lt'
]);

const PR_EVENT_NAMES = new Set([
  'pull_request',
  'check_run',
  'check_suite',
  'issue_comment',
  'pull_request_review',
  'pull_request_review_comment',
  'status',
  'workflow_run'
]);

const PR_EVENT_LABELS: Record<string, string> = {
  pull_request: 'PR 更新',
  check_run: '检查运行',
  check_suite: '检查套件',
  issue_comment: 'PR 评论',
  pull_request_review: 'PR 审阅',
  pull_request_review_comment: '审阅评论',
  status: '状态更新',
  workflow_run: '关联工作流运行'
};

const PR_SIGNAL_LABELS: Record<string, string> = {
  update: '有新更新',
  failure: '检查失败',
  recovery: '从失败恢复'
};

export interface WorkflowFormValues {
  name: string;
  description: string;
  workspace: string;
  everySeconds: string;
  timeoutSeconds: string;
  maxConcurrency: string;
  stepsJson: string;
  prTriggerJson?: string;
}

export interface WorkflowStepsParseSuccess {
  ok: true;
  steps: WorkflowStep[];
}

export interface WorkflowStepsParseFailure {
  ok: false;
  error: string;
}

export type WorkflowStepsParseResult = WorkflowStepsParseSuccess | WorkflowStepsParseFailure;

export interface WorkflowCreateParseSuccess {
  ok: true;
  body: CreateWorkflowBody;
}

export interface WorkflowCreateParseFailure {
  ok: false;
  error: string;
}

export type WorkflowCreateParseResult = WorkflowCreateParseSuccess | WorkflowCreateParseFailure;

export function workflowStatusLabel(status?: string | null): string {
  const raw = String(status || '')
    .trim()
    .toLowerCase();
  if (!raw) return '未知';
  return WORKFLOW_STATUS_LABELS[raw] || raw;
}

export function workflowStatusTone(status?: string | null): string {
  const raw = String(status || '')
    .trim()
    .toLowerCase();
  return WORKFLOW_STATUS_TONES[raw] || 'neutral';
}

export function isTerminalWorkflowStatus(status?: string | null): boolean {
  return TERMINAL_RUN_STATUSES.has(
    String(status || '')
      .trim()
      .toLowerCase()
  );
}

export function isActiveWorkflowRun(run: WorkflowRun | null | undefined): boolean {
  if (!run) return false;
  return ACTIVE_RUN_STATUSES.has(
    String(run.status || '')
      .trim()
      .toLowerCase()
  );
}

export function workflowTriggerLabel(trigger?: WorkflowRun['trigger']): string {
  const type = String(trigger?.type || 'manual')
    .trim()
    .toLowerCase();
  if (type === 'schedule') return '定时运行';
  if (type === 'webhook') return 'Webhook 触发';
  if (type === 'pr') return 'PR 自动响应';
  if (type === 'retry') return '重试运行';
  return '手动启动';
}

const RETRYABLE_RUN_STATUSES = new Set(['failed', 'timed_out', 'cancelled']);

export function canRetryWorkflowRun(run: WorkflowRun | null | undefined): boolean {
  if (!run) return false;
  const status = String(run.status || '')
    .trim()
    .toLowerCase();
  return RETRYABLE_RUN_STATUSES.has(status);
}

export function workflowStepTypeLabel(type?: string): string {
  return STEP_TYPE_LABELS[String(type || '').toLowerCase()] || '步骤';
}

export function summarizeWorkflowSteps(steps: WorkflowStep[] | undefined): string {
  const rows = Array.isArray(steps) ? steps : [];
  if (!rows.length) return '未配置步骤';
  return rows
    .map((step) => {
      let label = workflowStepTypeLabel(step.type);
      if (step.type === 'parallel') {
        label = `并行组(${Array.isArray(step.steps) ? step.steps.length : 0})`;
      }
      const markers: string[] = [];
      if (step.when) markers.push('条件');
      if (step.next) markers.push(`→${step.next}`);
      if (step.onFailure) markers.push(`失败→${step.onFailure}`);
      return markers.length ? `${label}[${markers.join(' ')}]` : label;
    })
    .join(' → ');
}

export function summarizePrTrigger(trigger?: WorkflowPrTrigger | null): string {
  if (!trigger || trigger.enabled === false) return '未开启 PR 自动响应';
  const events =
    Array.isArray(trigger.events) && trigger.events.length
      ? trigger.events.map((event) => PR_EVENT_LABELS[event] || event).join(' / ')
      : '任意事件';
  const signals =
    Array.isArray(trigger.signals) && trigger.signals.length
      ? trigger.signals.map((signal) => PR_SIGNAL_LABELS[signal] || signal).join(' / ')
      : '任意信号';
  const repos =
    Array.isArray(trigger.repositories) && trigger.repositories.length
      ? ` · ${trigger.repositories.join(' / ')}`
      : '';
  return `PR 自动响应：${events} · ${signals}${repos}`;
}

export function formatWorkflowSchedule(everySeconds?: number | null): string {
  if (!everySeconds || everySeconds <= 0) return '仅手动启动';
  if (everySeconds < 60) return `每 ${everySeconds} 秒`;
  if (everySeconds < 3600) return `每 ${Math.round(everySeconds / 60)} 分钟`;
  return `每 ${Math.round(everySeconds / 3600)} 小时`;
}

export function workflowErrorCode(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const record = err as { code?: unknown; payload?: unknown };
  if (typeof record.code === 'string' && record.code.trim()) return record.code.trim();
  if (record.payload && typeof record.payload === 'object') {
    const payload = record.payload as { code?: unknown };
    if (typeof payload.code === 'string' && payload.code.trim()) return payload.code.trim();
  }
  return '';
}

export function workflowErrorText(err: unknown): string {
  const raw = errorMessage(err).trim();
  if (raw === NETWORK_UNREACHABLE_MESSAGE || isNetworkErrorMessage(raw)) {
    return NETWORK_UNREACHABLE_MESSAGE;
  }
  let code = workflowErrorCode(err);
  if (!code) {
    code =
      Object.keys(WORKFLOW_ERROR_MESSAGES).find(
        (candidate) =>
          raw === candidate ||
          raw.startsWith(`${candidate} `) ||
          raw.startsWith(`${candidate}(`) ||
          raw.startsWith(`${candidate} (`) ||
          raw.startsWith(`${candidate}:`)
      ) || '';
  }
  const timeoutFriendly = /abort|timed out|timeout/i.test(raw)
    ? '请求超时，请检查服务状态后重试'
    : '';
  const friendly =
    (code ? WORKFLOW_ERROR_MESSAGES[code] || '操作没有完成，请检查填写内容后重试' : '') ||
    timeoutFriendly;
  if (!friendly) return raw || '工作流操作失败，请重试';
  const diagnostic = code ? (raw.includes(code) ? raw : `${code}: ${raw}`) : raw;
  return `${friendly}（${diagnostic}）`;
}

function validateCondition(raw: unknown, label: string): string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return `${label}的条件（when）格式不正确，应填写为 { ... }`;
  }
  const condition = raw as Record<string, unknown>;
  const path = typeof condition.path === 'string' ? condition.path.trim() : '';
  if (
    !path ||
    (path !== 'payload' &&
      !/^payload(?:\.[A-Za-z0-9_-]+)+$/.test(path) &&
      !/^steps\.[A-Za-z0-9][A-Za-z0-9._:-]{0,63}\.(?:output|answer|status|exitCode)$/.test(path))
  ) {
    return `${label}的条件引用了不存在的值（when.path），可填写 payload 或前序步骤结果`;
  }
  const operator = String(condition.operator || condition.op || 'equals').trim();
  if (!CONDITION_OPERATORS.has(operator)) {
    return `${label}的条件判断方式不受支持（when.operator）`;
  }
  if (
    ['equals', 'notEquals', 'contains', 'notContains', 'in', 'gt', 'lt'].includes(operator) &&
    !Object.prototype.hasOwnProperty.call(condition, 'value')
  ) {
    return `${label}的条件还缺少要比较的值（when.value）`;
  }
  if (operator === 'in' && !Array.isArray(condition.value)) {
    return `${label}在使用 in 判断时，比较值（when.value）需要写成数组`;
  }
  if (
    (operator === 'gt' || operator === 'lt') &&
    (typeof condition.value !== 'number' || !Number.isFinite(condition.value))
  ) {
    return `${label}在做大小比较时，比较值（when.value）需要填写数字`;
  }
  return '';
}

function validateStepList(raw: unknown[], prefix: string): string {
  const topIds = new Set<string>();
  const childIds = new Set<string>();
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    const label = `${prefix}第 ${index + 1} 个步骤`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return `${label}格式不正确，应填写为 { ... }`;
    }
    const record = item as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    if (id) {
      if (topIds.has(id) || childIds.has(id)) return `步骤编号（id）不能重复：${id}`;
      topIds.add(id);
    }
    const type = String(record.type || '')
      .trim()
      .toLowerCase();
    if (!['agent', 'code', 'ask', 'parallel'].includes(type)) {
      return `${label}的类型不支持，请填写 agent（智能体）、code（代码）、ask（人工确认）或 parallel（并行组）`;
    }
    if (record.when !== undefined) {
      const error = validateCondition(record.when, label);
      if (error) return error;
    }
    for (const field of ['next', 'onFailure'] as const) {
      if (
        record[field] !== undefined &&
        (typeof record[field] !== 'string' || !String(record[field]).trim())
      ) {
        const fieldLabel = field === 'next' ? '下一步（next）' : '失败后跳转（onFailure）';
        return `${label}的${fieldLabel}需要填写步骤编号或 end`;
      }
    }
    if (type === 'parallel') {
      const children = record.steps;
      if (!Array.isArray(children) || !children.length) {
        return `${label}（并行组）至少需要一个子步骤`;
      }
      if (children.length > 20) return `${label}（并行组）最多 20 个子步骤`;
      if (
        record.maxConcurrency !== undefined &&
        (typeof record.maxConcurrency !== 'number' ||
          !Number.isInteger(record.maxConcurrency) ||
          record.maxConcurrency < 1 ||
          record.maxConcurrency > 16)
      ) {
        return `${label}的并行数量（maxConcurrency）需要填写 1 到 16 的整数`;
      }
      if (
        record.failureMode !== undefined &&
        !['failFast', 'collect'].includes(String(record.failureMode))
      ) {
        return `${label}的失败处理方式（failureMode）只能填写 failFast（任一失败就停止）或 collect（等待全部结束）`;
      }
      const localChildIds = new Set<string>();
      for (let childIndex = 0; childIndex < children.length; childIndex += 1) {
        const child = children[childIndex];
        const childLabel = `${label}的子步骤 ${childIndex + 1}`;
        if (!child || typeof child !== 'object' || Array.isArray(child)) {
          return `${childLabel}格式不正确，应填写为 { ... }`;
        }
        const childRecord = child as Record<string, unknown>;
        const childId = typeof childRecord.id === 'string' ? childRecord.id.trim() : '';
        if (childId) {
          if (topIds.has(childId) || childIds.has(childId) || localChildIds.has(childId)) {
            return `步骤编号（id）不能重复：${childId}`;
          }
          localChildIds.add(childId);
        }
        const childType = String(childRecord.type || '')
          .trim()
          .toLowerCase();
        if (!['agent', 'code'].includes(childType)) {
          return `${childLabel}只支持 agent（智能体）或 code（代码），不能嵌套并行组`;
        }
        if (childRecord.next !== undefined || childRecord.onFailure !== undefined) {
          return `${childLabel}不能设置下一步（next）或失败跳转（onFailure）`;
        }
        if (childRecord.when !== undefined) {
          const error = validateCondition(childRecord.when, childLabel);
          if (error) return error;
        }
      }
      for (const childId of localChildIds) childIds.add(childId);
    }
  }
  for (const item of raw) {
    const record = item as Record<string, unknown>;
    for (const field of ['next', 'onFailure'] as const) {
      const target = typeof record[field] === 'string' ? String(record[field]).trim() : '';
      if (target && target !== 'end' && !topIds.has(target)) {
        const fieldLabel = field === 'next' ? '下一步（next）' : '失败后跳转（onFailure）';
        return `步骤 ${String(record.id || '')} 的${fieldLabel}指向了不存在的步骤 ${target}`;
      }
    }
  }
  return '';
}

export function parseWorkflowStepsJson(raw: string): WorkflowStepsParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: '执行步骤无法读取，请检查括号、引号和逗号' };
  }
  if (!Array.isArray(parsed) || !parsed.length) {
    return { ok: false, error: '至少需要填写一个执行步骤，整体格式应为 [ ... ]' };
  }
  const steps: WorkflowStep[] = [];
  for (let index = 0; index < parsed.length; index += 1) {
    const item = parsed[index];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `第 ${index + 1} 个步骤格式不正确，应填写为 { ... }` };
    }
    const record = item as Record<string, unknown>;
    const type = String(record.type || '')
      .trim()
      .toLowerCase();
    if (!['agent', 'code', 'ask', 'parallel'].includes(type)) {
      return {
        ok: false,
        error: `第 ${index + 1} 个步骤的类型不支持，请填写 agent（智能体）、code（代码）、ask（人工确认）或 parallel（并行组）`
      };
    }
    if (type === 'agent' && !String(record.prompt || '').trim()) {
      return { ok: false, error: `第 ${index + 1} 个智能体步骤缺少提示词（prompt）` };
    }
    if (type === 'code') {
      const argv = record.argv;
      if (
        !Array.isArray(argv) ||
        !argv.length ||
        argv.some((arg) => typeof arg !== 'string' || !arg.trim())
      ) {
        return {
          ok: false,
          error: `第 ${index + 1} 个代码步骤需要填写命令参数列表（argv），例如 ["python3", "script.py"]`
        };
      }
    }
    if (type === 'ask' && !String(record.question || '').trim()) {
      return { ok: false, error: `第 ${index + 1} 个人工确认步骤缺少问题（question）` };
    }
    if (
      record.options !== undefined &&
      (!Array.isArray(record.options) ||
        record.options.some((option) => typeof option !== 'string' || !option.trim()))
    ) {
      return { ok: false, error: `第 ${index + 1} 个步骤的选项（options）需要填写为文本列表` };
    }
    if (record.requiredReason !== undefined && typeof record.requiredReason !== 'boolean') {
      return {
        ok: false,
        error: `第 ${index + 1} 个步骤的“是否必须填写理由”（requiredReason）只能填写 true 或 false`
      };
    }
    steps.push(record as WorkflowStep);
  }
  const flowError = validateStepList(parsed, '');
  if (flowError) return { ok: false, error: flowError };
  return { ok: true, steps };
}

export function parseWorkflowPrTrigger(
  raw: string
): { ok: true; value: WorkflowPrTrigger | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: 'PR 自动响应规则无法读取，请检查括号和引号' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'PR 自动响应规则需要填写为 { ... } 格式' };
  }
  const record = parsed as Record<string, unknown>;
  if (record.enabled !== undefined && typeof record.enabled !== 'boolean') {
    return { ok: false, error: '“启用 PR 自动响应”（enabled）只能填写 true 或 false' };
  }
  const fieldLabels: Record<string, string> = {
    events: '触发事件（events）',
    signals: '触发信号（signals）',
    actions: '动作类型（actions）',
    repositories: '仓库范围（repositories）',
    branches: '分支范围（branches）'
  };
  const checkList = (
    key: string,
    allowed?: Set<string>
  ): { ok: true; value?: string[] } | { ok: false; error: string } => {
    if (record[key] === undefined) return { ok: true };
    const fieldLabel = fieldLabels[key] || key;
    if (!Array.isArray(record[key])) {
      return { ok: false, error: `PR 自动响应的${fieldLabel}需要填写为文本列表` };
    }
    const values: string[] = [];
    for (const item of record[key] as unknown[]) {
      if (typeof item !== 'string' || !item.trim()) {
        return { ok: false, error: `PR 自动响应的${fieldLabel}里不能有空值` };
      }
      const value = item.trim();
      if (allowed && value !== '*' && !allowed.has(value)) {
        return { ok: false, error: `PR 自动响应的${fieldLabel}包含不支持的取值 ${value}` };
      }
      if (!values.includes(value)) values.push(value);
    }
    return { ok: true, value: values };
  };
  const events = checkList('events', PR_EVENT_NAMES);
  if (!events.ok) return events;
  const signals = checkList('signals', new Set(['update', 'failure', 'recovery']));
  if (!signals.ok) return signals;
  const actions = checkList('actions');
  if (!actions.ok) return actions;
  const repositories = checkList('repositories');
  if (!repositories.ok) return repositories;
  const branches = checkList('branches');
  if (!branches.ok) return branches;
  const value: WorkflowPrTrigger = {
    enabled: record.enabled !== false,
    events: events.value || [],
    signals: signals.value || [],
    actions: actions.value || [],
    repositories: repositories.value || [],
    branches: branches.value || []
  };
  return { ok: true, value };
}

function parseOptionalInteger(
  value: string,
  label: string,
  minimum: number,
  maximum: number
): { ok: true; value?: number } | { ok: false; error: string } {
  const trimmed = value.trim();
  if (!trimmed) return { ok: true };
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: `${label}需要填写整数` };
  }
  const number = Number(trimmed);
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
    return { ok: false, error: `${label}需要在 ${minimum} 到 ${maximum} 之间` };
  }
  return { ok: true, value: number };
}

export function parseWorkflowCreateForm(
  values: WorkflowFormValues,
  mode: 'create' | 'edit' = 'create'
): WorkflowCreateParseResult {
  const name = values.name.trim();
  if (!name) return { ok: false, error: '请填写工作流名称' };
  if (name.length > 120) return { ok: false, error: '工作流名称不能超过 120 个字符' };
  const parsedSteps = parseWorkflowStepsJson(values.stepsJson);
  if (!parsedSteps.ok) return parsedSteps;
  const concurrency = parseOptionalInteger(values.maxConcurrency, '最多同时运行数', 1, 16);
  if (!concurrency.ok) return concurrency;
  const timeout = parseOptionalInteger(values.timeoutSeconds, '单次超时时间（秒）', 1, 604800);
  if (!timeout.ok) return timeout;
  const every = parseOptionalInteger(values.everySeconds, '自动运行间隔（秒）', 1, 604800);
  if (!every.ok) return every;
  const body: CreateWorkflowBody = {
    name,
    description: values.description.trim(),
    workspace: values.workspace.trim(),
    steps: parsedSteps.steps
  };
  if (concurrency.value !== undefined) body.maxConcurrency = concurrency.value;
  if (timeout.value !== undefined) body.timeoutSeconds = timeout.value;
  if (every.value !== undefined) body.everySeconds = every.value;
  else if (mode === 'edit') body.everySeconds = null;
  if (values.prTriggerJson !== undefined) {
    const prTrigger = parseWorkflowPrTrigger(values.prTriggerJson);
    if (!prTrigger.ok) return prTrigger;
    if (prTrigger.value) body.prTrigger = prTrigger.value;
    else if (mode === 'edit') body.prTrigger = null;
  }
  return { ok: true, body };
}

export function workflowDefinitionToForm(definition: WorkflowDefinition): WorkflowFormValues {
  return {
    name: definition.name || '',
    description: definition.description || '',
    workspace: definition.workspace || '',
    everySeconds:
      typeof definition.everySeconds === 'number' && definition.everySeconds > 0
        ? String(definition.everySeconds)
        : '',
    timeoutSeconds:
      typeof definition.timeoutSeconds === 'number' ? String(definition.timeoutSeconds) : '',
    maxConcurrency:
      typeof definition.maxConcurrency === 'number' ? String(definition.maxConcurrency) : '1',
    stepsJson: JSON.stringify(Array.isArray(definition.steps) ? definition.steps : [], null, 2),
    prTriggerJson:
      definition.prTrigger && definition.prTrigger.enabled
        ? JSON.stringify(definition.prTrigger, null, 2)
        : ''
  };
}

export function createWorkflowIdempotencyKey(prefix = 'ui'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function answerFromWorkflowForm(selectedOption: string, customAnswer: string): string {
  const custom = customAnswer.trim();
  return custom || selectedOption.trim();
}

export function mergeWorkflowRun(runs: WorkflowRun[], updated: WorkflowRun): WorkflowRun[] {
  const exists = runs.some((run) => run.id === updated.id);
  const next = exists
    ? runs.map((run) => (run.id === updated.id ? updated : run))
    : [updated, ...runs];
  return next.slice(0, 100);
}

export const DEFAULT_WORKFLOW_STEPS_JSON = JSON.stringify(
  [
    {
      id: 'confirm',
      type: 'ask',
      question: '请确认是否继续执行？',
      options: ['继续', '取消'],
      requiredReason: false
    }
  ],
  null,
  2
);

export const BRANCH_WORKFLOW_STEPS_TEMPLATE = JSON.stringify(
  [
    {
      id: 'branch-gate',
      type: 'code',
      argv: ['python3', '-c', "print('branch')"],
      when: {
        path: 'payload.mode',
        operator: 'equals',
        value: 'full'
      },
      next: 'branch-done'
    },
    {
      id: 'branch-done',
      type: 'code',
      argv: ['python3', '-c', "print('done')"]
    }
  ],
  null,
  2
);

export const PARALLEL_WORKFLOW_STEPS_TEMPLATE = JSON.stringify(
  [
    {
      id: 'parallel-1',
      type: 'parallel',
      maxConcurrency: 2,
      failureMode: 'collect',
      timeoutSeconds: 120,
      steps: [
        {
          id: 'lint',
          type: 'code',
          argv: ['python3', '-m', 'compileall', '.']
        },
        {
          id: 'test',
          type: 'code',
          argv: ['python3', '-m', 'unittest']
        }
      ]
    }
  ],
  null,
  2
);

export const PR_TRIGGER_TEMPLATE = JSON.stringify(
  {
    enabled: true,
    events: ['pull_request', 'check_run'],
    actions: [],
    signals: ['failure', 'update', 'recovery'],
    repositories: [],
    branches: []
  },
  null,
  2
);

export function appendWorkflowStepTemplate(currentJson: string, templateJson: string): string {
  let current: unknown;
  let template: unknown;
  try {
    current = JSON.parse(currentJson);
    template = JSON.parse(templateJson);
  } catch {
    return templateJson;
  }
  if (!Array.isArray(current) || !Array.isArray(template)) return templateJson;
  return JSON.stringify([...current, ...template], null, 2);
}
