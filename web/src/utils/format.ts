import type { PermissionMode } from '../api/types';

export const STATUS_LABEL: Record<string, string> = {
  running: '运行中',
  ready: '待命',
  paused: '已暂停',
  done: '已完成',
  failed: '失败',
  queued: '排队中',
  delivering: '投递中',
  delivered: '已投递',
  starting: '启动中',
  dispatched: '已派发',
  review: '待验收',
  completed: '已完成',
  stopped: '已停止',
  superseded: '已被取代',
  pending: '等待中',
  blocked: '已阻塞',
  racing: '对比中',
  cancelled: '已取消',
  canceled: '已取消',
  open: '待处理',
  resolved: '已解决',
  met: '已满足',
  max_reached: '已达上限',
  idle: '空闲',
  waiting: '等待中',
  waiting_input: '等待输入',
  waiting_approval: '等待审批',
  approved: '已批准',
  rejected: '已拒绝',
  revoked: '已撤销',
  expired: '已过期',
  timeout: '已超时',
  not_configured: '未配置',
  succeeded: '成功',
  reused: '已复用',
  skipped: '已跳过',
  passed: '已通过',
  online: '在线',
  offline: '离线',
  unauthorized: '未授权'
};

export const COORDINATOR_STATUS_LABEL: Record<string, string> = {
  working: '工作中…',
  waking: '唤醒中…',
  idle: '待命',
  paused: '已暂停',
  done: '已完成'
};

export const PERMISSION_LABELS: Record<string, string> = {
  supervised: 'Supervised',
  'auto-edits': 'Auto-accept edits',
  auto: 'Auto',
  full: 'Full access'
};

export const PERMISSION_HINTS: Record<string, string> = {
  supervised: 'Worker 改动工作区前需要审批。',
  'auto-edits': 'Worker 可直接修改当前 worktree 内文件。',
  auto: 'Worker 按命令自带权限自主执行。',
  full: '放宽沙箱与限制，请确认任务范围。'
};

export function statusLabel(status?: string | null): string {
  const raw = typeof status === 'string' ? status.trim() : '';
  if (!raw) return '未知';
  return STATUS_LABEL[raw.toLowerCase()] || raw;
}

export function coordinatorStatusLabel(status?: string | null): string {
  const raw = typeof status === 'string' ? status.trim() : '';
  if (!raw) return '待命';
  return COORDINATOR_STATUS_LABEL[raw.toLowerCase()] || raw;
}

export function normalizePermissionMode(mode?: string): PermissionMode {
  if (mode === 'supervised' || mode === 'auto-edits' || mode === 'auto' || mode === 'full') {
    return mode;
  }
  return 'auto-edits';
}

export function permissionLabel(mode?: string): string {
  return PERMISSION_LABELS[normalizePermissionMode(mode)];
}

export function formatTime(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  try {
    return new Date(ts).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return iso;
  }
}

export function formatBytes(size?: number): string {
  const value = Number(size || 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)}K`;
  return `${(value / 1024 / 1024).toFixed(1)}M`;
}

export const NETWORK_UNREACHABLE_MESSAGE = '无法连接本机服务，请确认 Agent Office 正在运行后重试';

const NETWORK_ERROR_PATTERN =
  /failed to fetch|load failed|networkerror|network request failed|err_connection_refused|err_network|err_internet_disconnected|fetch failed/i;

export function isNetworkErrorMessage(message: unknown): boolean {
  if (typeof message !== 'string') return false;
  return NETWORK_ERROR_PATTERN.test(message);
}

export function errorMessage(err: unknown): string {
  let raw: string;
  if (err && typeof err === 'object' && 'message' in err) {
    raw = String((err as { message?: unknown }).message || err);
  } else {
    raw = String(err || '未知错误');
  }
  return isNetworkErrorMessage(raw) ? NETWORK_UNREACHABLE_MESSAGE : raw;
}

export function excerpt(value: unknown, max = 80): string {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

export function createRequestId(prefix = 'web'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
