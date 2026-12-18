import type { AutomationAction, AutomationTrigger, McpServer } from '../../api/types';

export type EcosystemTab = 'automations' | 'extensions' | 'agents';

const ECOSYSTEM_ERROR_MESSAGES: Record<string, string> = {
  unauthorized: '浏览器会话无效或已过期，请刷新页面后重试',
  bad_request: '请求内容不符合要求，请检查后重试',
  bad_input: '填写内容不符合要求，请检查后重试',
  bad_name: '请填写正确的名称',
  bad_trigger: '自动化的触发设置不正确',
  bad_action: '自动化的执行动作不正确',
  bad_payload: '附加数据格式不正确',
  bad_scope: '请选择全局或工作区',
  bad_workspace: '请选择有效的工作区',
  bad_transport: '请选择 HTTP 或 stdio 传输方式',
  not_found: '未找到对应内容，可能已被删除',
  not_webhook: '这个自动化不是 Webhook 触发，无法轮换地址',
  no_workflows: '工作流服务暂不可用，请确认 bridge 正在运行',
  no_orchestration: '运行服务暂不可用，请确认 bridge 正在运行',
  action_failed: '自动化执行失败，请稍后重试',
  duplicate_name: '当前作用域已有同名 MCP 服务器，请更换名称',
  too_many: '数量已达上限，请先清理不需要的条目',
  no_extensions: '扩展服务暂不可用，请确认 bridge 正在运行',
  extension_failed: '扩展操作失败，请稍后重试',
  method_not_allowed: '当前操作不受支持',
  timeout: '请求超时，请检查服务状态后重试'
};

const ECOSYSTEM_FIELD_ERROR_MESSAGES: Array<[RegExp, string]> = [
  [/name is required/i, '请填写名称'],
  [/name may only contain/i, '名称只能包含字母、数字、点、下划线、短横线和空格'],
  [/everySeconds must be between/i, '运行间隔必须在 1 秒到 7 天之间'],
  [/everySeconds must be a number/i, '运行间隔必须填写秒数'],
  [/trigger\.type must be/i, '请选择定时运行或 Webhook 触发'],
  [/action\.workflowId is required/i, '请填写要启动的工作流编号'],
  [/action\.workspaceId is required/i, '请选择要创建运行的工作区'],
  [/action\.baseBranch is not a valid branch/i, '基线分支格式不正确，例如 dev 或 feature/xxx'],
  [/action\.type must be/i, '请选择要执行的动作'],
  [/url is required for http servers/i, '请填写 HTTP 地址（URL）'],
  [/url must be an http\(s\) URL/i, 'URL 必须以 http:// 或 https:// 开头'],
  [/url must not contain credentials/i, 'URL 不能包含用户名或密码'],
  [/url must not contain whitespace/i, 'URL 不能包含空格'],
  [/command is required for stdio servers/i, '请填写本地启动命令'],
  [/workspaceId is required/i, '请选择工作区'],
  [/scope must be/i, '请选择全局或工作区'],
  [/transport must be/i, '请选择 HTTP 或 stdio 传输方式'],
  [/headers has an invalid key/i, 'Headers 名称格式不正确，请使用字母、数字和短横线'],
  [/env has an invalid key/i, 'Env 变量名格式不正确，请使用字母、数字和下划线'],
  [/headers cannot use the masked placeholder/i, 'Headers 不能填写 *** 作为新密钥'],
  [/env cannot use the masked placeholder/i, 'Env 不能填写 *** 作为新密钥'],
  [/value exceeds/i, '填写内容过长，请精简后重试']
];

function errorCode(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const record = value as { code?: unknown; payload?: unknown };
  if (typeof record.code === 'string' && record.code.trim()) return record.code.trim();
  if (record.payload && typeof record.payload === 'object') {
    const payload = record.payload as { code?: unknown };
    if (typeof payload.code === 'string' && payload.code.trim()) return payload.code.trim();
  }
  return '';
}

function errorRawMessage(value: unknown): string {
  if (value instanceof Error && value.message) return value.message;
  if (value && typeof value === 'object' && 'message' in value) {
    return String((value as { message?: unknown }).message || '');
  }
  return String(value || '').trim();
}

export function ecosystemErrorText(error: unknown): string {
  const raw = errorRawMessage(error);
  const code = errorCode(error);
  const patternMatch = ECOSYSTEM_FIELD_ERROR_MESSAGES.find(([pattern]) => pattern.test(raw));
  const friendly = patternMatch?.[1] || (code ? ECOSYSTEM_ERROR_MESSAGES[code] : '') || '';
  if (!friendly) return raw || '操作失败，请稍后重试';
  const diagnostic = code ? (raw.includes(code) ? raw : `${code}: ${raw}`) : raw;
  return diagnostic ? `${friendly}（${diagnostic}）` : friendly;
}

export function formatInterval(seconds?: number): string {
  const value = Number(seconds || 0);
  if (!Number.isFinite(value) || value <= 0) return '未设置';
  if (value < 60) return `${value} 秒`;
  if (value < 3600) return `${Math.round(value / 60)} 分钟`;
  if (value < 86400) return `${Math.round((value / 3600) * 10) / 10} 小时`;
  return `${Math.round((value / 86400) * 10) / 10} 天`;
}

export function triggerLabel(trigger?: AutomationTrigger): string {
  if (!trigger) return '未知触发';
  if (trigger.type === 'webhook') return '收到 Webhook 请求';
  if (trigger.type === 'interval') return `每 ${formatInterval(trigger.everySeconds)}自动运行`;
  return String(trigger.type || '未知触发');
}

export function actionLabel(action?: AutomationAction): string {
  if (!action) return '未知动作';
  if (action.type === 'start_workflow') {
    return `启动工作流 · ${action.workflowId || '未指定'}`;
  }
  if (action.type === 'create_run') {
    return `创建运行任务 · ${action.workspaceId || '未指定工作区'}`;
  }
  return String(action.type || '未知动作');
}

export function automationRunStatusLabel(status?: string): string {
  if (status === 'ok') return '成功';
  if (status === 'failed') return '失败';
  if (status === 'running') return '运行中';
  if (status === 'queued') return '排队中';
  return status || '未知';
}

export function automationRunTriggerLabel(trigger?: string): string {
  if (trigger === 'webhook') return 'Webhook 触发';
  if (trigger === 'interval') return '定时触发';
  if (trigger === 'manual') return '手动触发';
  return trigger || '未知触发';
}

export function automationRunActionLabel(actionType?: string): string {
  if (actionType === 'create_run') return '创建运行任务';
  if (actionType === 'start_workflow') return '启动工作流';
  return actionType || '未知动作';
}

export function formatDateTime(value?: string): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}`;
}

export function parseArgLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function parseKeyValueLines(
  text: string,
  separator: '=' | ':' = '='
): Record<string, string> {
  const out: Record<string, string> = {};
  const formatHint =
    separator === '='
      ? 'Env 每行请填写 KEY=VALUE，例如 GITHUB_TOKEN=your-token'
      : 'Headers 每行请填写 Name: Value，例如 Authorization: Bearer your-token';
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const line = raw.trim();
    if (!line) continue;
    const lineNumber = index + 1;
    const separatorIndex = separator === '=' ? line.indexOf('=') : line.indexOf(':');
    if (separatorIndex <= 0) {
      throw new Error(`第 ${lineNumber} 行格式不正确：${formatHint}`);
    }
    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim();
    if (!key || !value) {
      throw new Error(`第 ${lineNumber} 行缺少键或值：${formatHint}`);
    }
    out[key] = value;
  }
  return out;
}

export function mcpTransportSummary(server: McpServer): string {
  if (server.transport === 'stdio') {
    const args = Array.isArray(server.args) ? server.args : [];
    return [server.command || '未配置命令', ...args].join(' ');
  }
  return server.url || '未配置 URL';
}

export function mcpSecretKeys(server: McpServer): string[] {
  return [...Object.keys(server.headers || {}), ...Object.keys(server.env || {})];
}
