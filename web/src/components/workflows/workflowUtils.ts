import type { CreateWorkflowBody, WorkflowRun, WorkflowStep } from '../../api/types';
import { errorMessage } from '../../utils/format';

const WORKFLOW_STATUS_LABELS: Record<string, string> = {
  queued: '排队中',
  running: '运行中',
  waiting_ask: '等待回答',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  timed_out: '已超时',
  pending: '待执行',
  retrying: '重试中'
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
  cancelled: 'neutral'
};

const WORKFLOW_ERROR_MESSAGES: Record<string, string> = {
  unauthorized: '浏览器会话无效或已过期，请刷新页面后重试',
  bad_request: '请求格式无效，请检查后重试',
  bad_name: '请填写工作流名称',
  bad_steps: '请至少添加一个有效步骤',
  bad_step_type: '步骤类型只支持 agent、code 或 ask',
  bad_step_id: '步骤 ID 只能包含字母、数字及 ._:-',
  duplicate_step_id: '步骤 ID 不能重复',
  bad_argv: '代码步骤需要非空 argv 字符串数组，不能使用 shell 字符串',
  bad_cwd: '步骤工作目录必须位于工作流工作区内',
  bad_workspace: '工作区必须是已存在的目录',
  bad_prompt: 'Agent 步骤需要填写提示词',
  bad_question: '人工问答步骤需要填写问题',
  bad_options: '选项必须是若干非空文本',
  reason_required: '这个回答必须填写理由',
  bad_answer: '请填写回答',
  ask_not_pending: '问题已经处理，请刷新列表',
  ask_not_found: '未找到待处理问题，请刷新列表',
  not_found: '未找到对应工作流或运行，可能已被删除',
  workflow_active: '工作流仍有进行中的运行，暂时不能删除',
  no_workflows: '工作流服务暂不可用，请确认 bridge 正常运行',
  workflow_failed: '工作流操作失败，请稍后重试',
  payload_too_large: '请求内容过大',
  timeout: '请求超时，请检查服务状态后重试'
};

const TERMINAL_RUN_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'timed_out']);
const ACTIVE_RUN_STATUSES = new Set(['queued', 'running', 'waiting_ask']);
const STEP_TYPE_LABELS: Record<string, string> = {
  agent: 'Agent',
  code: '代码',
  ask: '人工问答'
};

export interface WorkflowFormValues {
  name: string;
  description: string;
  workspace: string;
  everySeconds: string;
  timeoutSeconds: string;
  maxConcurrency: string;
  stepsJson: string;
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
  if (type === 'schedule') return '定时';
  if (type === 'webhook') return 'Webhook';
  return '手动';
}

export function workflowStepTypeLabel(type?: string): string {
  return STEP_TYPE_LABELS[String(type || '').toLowerCase()] || '步骤';
}

export function summarizeWorkflowSteps(steps: WorkflowStep[] | undefined): string {
  const rows = Array.isArray(steps) ? steps : [];
  if (!rows.length) return '未配置步骤';
  return rows.map((step) => workflowStepTypeLabel(step.type)).join(' → ');
}

export function formatWorkflowSchedule(everySeconds?: number | null): string {
  if (!everySeconds || everySeconds <= 0) return '仅手动触发';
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
  let code = workflowErrorCode(err);
  if (!code) {
    code =
      Object.keys(WORKFLOW_ERROR_MESSAGES).find(
        (candidate) =>
          raw === candidate ||
          raw.startsWith(`${candidate} `) ||
          raw.startsWith(`${candidate}(`) ||
          raw.startsWith(`${candidate} (`)
      ) || '';
  }
  const friendly = code ? WORKFLOW_ERROR_MESSAGES[code] : '';
  if (!friendly) return raw || '工作流操作失败，请重试';
  const diagnostic = raw.includes(code) ? raw : `${code}: ${raw}`;
  return `${friendly}（${diagnostic}）`;
}

export function parseWorkflowStepsJson(raw: string): WorkflowStepsParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: '步骤 JSON 无法解析，请检查括号、引号和逗号' };
  }
  if (!Array.isArray(parsed) || !parsed.length) {
    return { ok: false, error: '步骤必须是至少包含一项的 JSON 数组' };
  }
  const steps: WorkflowStep[] = [];
  for (let index = 0; index < parsed.length; index += 1) {
    const item = parsed[index];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: `第 ${index + 1} 个步骤必须是 JSON 对象` };
    }
    const record = item as Record<string, unknown>;
    const type = String(record.type || '')
      .trim()
      .toLowerCase();
    if (!['agent', 'code', 'ask'].includes(type)) {
      return { ok: false, error: `第 ${index + 1} 个步骤 type 只能是 agent、code 或 ask` };
    }
    if (type === 'agent' && !String(record.prompt || '').trim()) {
      return { ok: false, error: `第 ${index + 1} 个 Agent 步骤缺少 prompt` };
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
          error: `第 ${index + 1} 个代码步骤需要非空 argv 字符串数组`
        };
      }
    }
    if (type === 'ask' && !String(record.question || '').trim()) {
      return { ok: false, error: `第 ${index + 1} 个人工问答步骤缺少 question` };
    }
    if (
      record.options !== undefined &&
      (!Array.isArray(record.options) ||
        record.options.some((option) => typeof option !== 'string' || !option.trim()))
    ) {
      return { ok: false, error: `第 ${index + 1} 个步骤的 options 必须是字符串数组` };
    }
    if (record.requiredReason !== undefined && typeof record.requiredReason !== 'boolean') {
      return { ok: false, error: `第 ${index + 1} 个步骤的 requiredReason 必须是布尔值` };
    }
    steps.push(record as WorkflowStep);
  }
  return { ok: true, steps };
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
    return { ok: false, error: `${label}必须是整数` };
  }
  const number = Number(trimmed);
  if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
    return { ok: false, error: `${label}必须在 ${minimum} 到 ${maximum} 之间` };
  }
  return { ok: true, value: number };
}

export function parseWorkflowCreateForm(values: WorkflowFormValues): WorkflowCreateParseResult {
  const name = values.name.trim();
  if (!name) return { ok: false, error: '请填写工作流名称' };
  if (name.length > 120) return { ok: false, error: '工作流名称不能超过 120 个字符' };
  const parsedSteps = parseWorkflowStepsJson(values.stepsJson);
  if (!parsedSteps.ok) return parsedSteps;
  const concurrency = parseOptionalInteger(values.maxConcurrency, '最大并发', 1, 16);
  if (!concurrency.ok) return concurrency;
  const timeout = parseOptionalInteger(values.timeoutSeconds, '运行超时（秒）', 1, 604800);
  if (!timeout.ok) return timeout;
  const every = parseOptionalInteger(values.everySeconds, '定时秒数', 1, 604800);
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
  return { ok: true, body };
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
