export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger';

const DELIVERY_LABELS: Record<string, string> = {
  draft: '未发送',
  sending: '发送中…',
  queued: '排队中',
  delivering: '投递中',
  delivered: '已投递',
  failed: '投递失败',
  cancelled: '已取消'
};

const REPLY_LABELS: Record<string, string> = {
  pending: '等待回复',
  replied: '已回复',
  failed: '回复失败'
};

const SCOPE_LABELS: Record<string, string> = {
  turn: '本轮',
  uncommitted: '未提交',
  branch: '分支',
  commit: '提交',
  commits: '提交'
};

export function normalizeDeliveryStatus(status?: string): string {
  return String(status || '')
    .trim()
    .toLowerCase();
}

export function deliveryStatusLabel(status?: string): string {
  const key = normalizeDeliveryStatus(status);
  if (!key) return '未发送';
  return DELIVERY_LABELS[key] || key;
}

export function deliveryStatusTone(status?: string): StatusTone {
  const key = normalizeDeliveryStatus(status);
  if (key === 'delivered') return 'success';
  if (key === 'failed' || key === 'cancelled') return 'danger';
  if (key === 'sending' || key === 'queued' || key === 'delivering') return 'warning';
  return 'neutral';
}

export function normalizeReplyStatus(status?: string): string {
  return String(status || '')
    .trim()
    .toLowerCase();
}

export function replyStatusLabel(status?: string): string {
  const key = normalizeReplyStatus(status);
  return REPLY_LABELS[key] || key;
}

export function replyStatusTone(status?: string): StatusTone {
  const key = normalizeReplyStatus(status);
  if (key === 'replied') return 'success';
  if (key === 'failed') return 'danger';
  if (key === 'pending') return 'warning';
  return 'neutral';
}

export function reviewScopeLabel(scope?: string): string {
  const key = String(scope || '')
    .trim()
    .toLowerCase();
  return SCOPE_LABELS[key] || key;
}
