export interface ExternalServerStatus {
  running: boolean;
  host?: string;
  port?: number;
  baseUrl?: string;
  directBaseUrl?: string;
}

export interface ExternalTunnelStatus {
  running: boolean;
  url: string;
  port: number;
  pid?: number;
  startedAt?: string;
  binary?: string;
  available: boolean;
  provider?: string;
}

export interface ExternalA2AInfo {
  enabled: boolean;
  key: string;
  cardUrl: string;
  endpointUrl: string;
}

export interface ExternalAgentInvite {
  id: string;
  status: 'pending' | 'claimed' | 'expired' | 'revoked';
  createdAt: string;
  expiresAt: string;
  usedAt?: string;
  agentId?: string;
}

export interface ExternalAgentInfo {
  id: string;
  name: string;
  note?: string;
  status: 'online' | 'offline';
  capabilities?: string[];
  lastSeenAt?: string;
  createdAt?: string;
  pendingTasks?: number;
}

export interface ExternalAgentResult {
  ok: boolean;
  output: string;
  exitCode?: number;
  durationMs?: number;
}

export interface ExternalAgentTask {
  id: string;
  agentId: string;
  title: string;
  prompt: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  createdAt: string;
  claimedAt?: string;
  completedAt?: string;
  result?: ExternalAgentResult | null;
  acknowledgedAt?: string;
}

export interface ExternalTaskDraft {
  agentId: string;
  title: string;
  prompt: string;
}

export const EXTERNAL_TASK_PROMPT_MAX_LENGTH = 8000;
export const EXTERNAL_TASK_TITLE_MAX_LENGTH = 120;

export function taskStatusLabel(status: string): string {
  switch (status) {
    case 'queued':
      return '排队中';
    case 'running':
      return '执行中';
    case 'completed':
      return '已完成';
    case 'failed':
      return '失败';
    default:
      return status;
  }
}

export function agentStatusLabel(status: string): string {
  switch (status) {
    case 'online':
      return '在线';
    case 'offline':
      return '离线';
    default:
      return status;
  }
}

export function inviteStatusLabel(status: string): string {
  switch (status) {
    case 'pending':
      return '等待接入';
    case 'claimed':
      return '已接入';
    case 'expired':
      return '已过期';
    case 'revoked':
      return '已撤销';
    default:
      return status;
  }
}

export function validateTaskDraft(draft: ExternalTaskDraft): string {
  const agentId = String(draft?.agentId ?? '').trim();
  if (!agentId) return '请选择外部 Agent';
  const prompt = String(draft?.prompt ?? '').trim();
  if (!prompt) return '任务说明不能为空';
  if (prompt.length > EXTERNAL_TASK_PROMPT_MAX_LENGTH) return '任务说明不能超过 8000 字';
  const title = String(draft?.title ?? '').trim();
  if (title.length > EXTERNAL_TASK_TITLE_MAX_LENGTH) return '任务标题不能超过 120 字';
  return '';
}

export function sortTasksDesc(tasks: ExternalAgentTask[]): ExternalAgentTask[] {
  const list = Array.isArray(tasks) ? tasks : [];
  return [...list].sort((a, b) => {
    const aRaw = String(a?.createdAt ?? '');
    const bRaw = String(b?.createdAt ?? '');
    const aTime = Date.parse(aRaw);
    const bTime = Date.parse(bRaw);
    let order = 0;
    if (!Number.isNaN(aTime) && !Number.isNaN(bTime)) {
      order = bTime - aTime;
    } else if (bRaw !== aRaw) {
      order = bRaw < aRaw ? -1 : 1;
    }
    if (order !== 0) return order;
    const aId = String(a?.id ?? '');
    const bId = String(b?.id ?? '');
    if (aId === bId) return 0;
    return aId < bId ? -1 : 1;
  });
}

export function pendingAckTasks(tasks: ExternalAgentTask[]): ExternalAgentTask[] {
  const list = Array.isArray(tasks) ? tasks : [];
  return sortTasksDesc(
    list.filter(
      (task) =>
        (task.status === 'completed' || task.status === 'failed') &&
        !String(task.acknowledgedAt ?? '').trim()
    )
  );
}

export function agentNameById(agents: ExternalAgentInfo[], id: string): string {
  const list = Array.isArray(agents) ? agents : [];
  const agent = list.find((item) => item.id === id);
  const name = agent?.name ? String(agent.name).trim() : '';
  return name || '未知 Agent';
}

export function tunnelStatusLabel(tunnel?: ExternalTunnelStatus | null): string {
  return tunnel?.running ? '已开启' : '未开启';
}

export function tunnelDisplayUrl(tunnel?: ExternalTunnelStatus | null): string {
  if (!tunnel?.running) return '';
  return String(tunnel.url ?? '').trim();
}

export function tunnelProviderLabel(provider?: string | null): string {
  switch (String(provider ?? '').trim()) {
    case 'cloudflared':
      return 'cloudflared';
    case 'localhost_run':
      return 'localhost.run';
    default:
      return '';
  }
}

export function formatTaskTime(value: string | null | undefined): string {
  if (!value) return '';
  const text = String(value).trim();
  if (!text) return '';
  return text.replace('T', ' ').slice(0, 16);
}
