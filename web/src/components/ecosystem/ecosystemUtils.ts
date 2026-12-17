import type { AutomationAction, AutomationTrigger, McpServer } from '../../api/types';

export type EcosystemTab = 'automations' | 'extensions' | 'agents';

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
  if (trigger.type === 'webhook') return 'Webhook';
  if (trigger.type === 'interval') return `定时 · 每 ${formatInterval(trigger.everySeconds)}`;
  return String(trigger.type || '未知触发');
}

export function actionLabel(action?: AutomationAction): string {
  if (!action) return '未知动作';
  if (action.type === 'start_workflow') {
    return `启动工作流 · ${action.workflowId || '未指定'}`;
  }
  if (action.type === 'create_run') {
    return `创建 Run · ${action.workspaceId || '未指定工作区'}`;
  }
  return String(action.type || '未知动作');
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
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const index = separator === '=' ? line.indexOf('=') : line.indexOf(':');
    if (index <= 0) {
      throw new Error(
        `格式错误：「${line}」需要 ${separator === '=' ? 'KEY=VALUE' : 'Header: Value'}`
      );
    }
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    if (!key || !value) {
      throw new Error(`格式错误：「${line}」键和值都不能为空`);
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
