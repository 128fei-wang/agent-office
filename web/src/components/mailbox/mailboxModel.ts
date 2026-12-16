import type { Message, RunSummary } from '../../api/types';
import { coordinatorStatusLabel, errorMessage, statusLabel } from '../../utils/format';

export const MAILBOX_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;

const PRIORITY_LABELS: Record<string, string> = {
  low: '低',
  normal: '普通',
  high: '高',
  urgent: '紧急'
};

const DELIVERY_STATUS_LABELS: Record<string, string> = {
  queued: '等待投递',
  delivering: '投递中',
  delivered: '已投递',
  cancelled: '已撤回',
  failed: '投递失败'
};

const DELIVERY_MODE_LABELS: Record<string, string> = {
  queue: '排队',
  immediate: '立即',
  interrupt: '打断'
};

const ROLE_LABELS: Record<string, string> = {
  user: '用户',
  coordinator: '协调者',
  worker: 'Worker',
  system: '系统',
  agent: 'Agent',
  assistant: '助手',
  dispatch: 'Worker'
};

export interface MailboxFilters {
  threadId: string;
  priority: string;
  unreadOnly: boolean;
}

export interface ThreadSummary {
  threadId: string;
  count: number;
  unreadCount: number;
  latestAt: string;
  priorities: string[];
  targets: string[];
}

export interface MailboxViewState {
  runId: string;
  messages: Message[];
  threads: ThreadSummary[];
  unreadCount: number;
  filteredUnreadCount: number;
  loading: boolean;
  loaded: boolean;
  error: string;
}

export interface ReadFailure {
  runId: string;
  payload: Record<string, unknown>;
  busyKey: string;
  label: string;
}

export interface UseRunResult {
  run: RunSummary | null;
  currentRunId: string;
}

export const EMPTY_MAILBOX_FILTERS: MailboxFilters = {
  threadId: '',
  priority: '',
  unreadOnly: false
};

export const EMPTY_MAILBOX_STATE: MailboxViewState = {
  runId: '',
  messages: [],
  threads: [],
  unreadCount: 0,
  filteredUnreadCount: 0,
  loading: false,
  loaded: false,
  error: ''
};

export function emptyMailboxForRun(runId: string): MailboxViewState {
  return {
    ...EMPTY_MAILBOX_STATE,
    runId,
    messages: [],
    threads: [],
    loading: Boolean(runId)
  };
}

export function formatMailboxError(err: unknown): string {
  return errorMessage(err) || '未知错误';
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function errorCode(err: unknown): string {
  const record = asRecord(err);
  const payload = asRecord(record.payload);
  return String(record.code || payload.code || '').trim();
}

export function isNoCurrentRunError(err: unknown): boolean {
  return errorCode(err) === 'no_current_run';
}

export function runTitle(run?: RunSummary | null): string {
  const raw = String(run?.objective || '未命名运行')
    .replace(/\s+/g, ' ')
    .trim();
  const value = raw || '未命名运行';
  return value.length > 96 ? `${value.slice(0, 96)}…` : value;
}

export function runStatusText(run?: RunSummary | null): string {
  if (!run) return '未知';
  if (run.status) return statusLabel(run.status);
  if (run.coordinatorStatus) return coordinatorStatusLabel(run.coordinatorStatus);
  return '未知';
}

export function runUnreadCount(run: RunSummary): number | null {
  const value = run.unreadCount;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.trunc(value));
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, Math.trunc(parsed));
  }
  return null;
}

export function normalizePriority(value: unknown): string {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  return (MAILBOX_PRIORITIES as readonly string[]).includes(raw) ? raw : 'normal';
}

export function priorityLabel(value: unknown): string {
  const priority = normalizePriority(value);
  return `${PRIORITY_LABELS[priority] || priority} · ${priority}`;
}

export function roleLabel(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '未知';
  return ROLE_LABELS[raw.toLowerCase()] || raw;
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

export function messageSenderLabel(message: Message): string {
  return roleLabel(
    firstText(message.createdBy, message.source, message.from, message.role, message.type, 'user')
  );
}

export function messageRecipientLabel(message: Message): string {
  const target = firstText(message.target, '');
  const targetType = firstText(message.targetType, message.type, message.role, '');
  const role = roleLabel(targetType || target || 'coordinator');
  const detail = firstText(message.targetLabel, '');
  if (!detail || detail === target || detail === 'coordinator' || detail === 'worker') return role;
  return `${role} · ${detail}`;
}

export function messageTypeLabel(message: Message): string {
  const raw = firstText(message.type, message.role, '');
  return raw ? roleLabel(raw) : '';
}

export function messageStatusLabel(value: unknown): string {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!raw) return '';
  return DELIVERY_STATUS_LABELS[raw] || raw;
}

export function deliveryModeLabel(value: unknown): string {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  if (!raw) return '';
  return DELIVERY_MODE_LABELS[raw] || raw;
}

export function isMessageUnread(message: Message): boolean {
  if (typeof message.read === 'boolean') return !message.read;
  if (typeof message.unread === 'boolean') return message.unread;
  return true;
}

export function messageText(message: Message): string {
  if (typeof message.text === 'string' && message.text.length > 0) return message.text;
  if (typeof message.body === 'string') return message.body;
  return '';
}

export function normalizeUnreadCount(value: unknown, fallback: number | null): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.trunc(value));
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, Math.trunc(parsed));
  }
  return fallback;
}

export function buildMailboxParams(filters: MailboxFilters): {
  threadId?: string;
  unread?: boolean;
  priority?: string;
} {
  const params: { threadId?: string; unread?: boolean; priority?: string } = {};
  if (filters.threadId) params.threadId = filters.threadId;
  if (filters.unreadOnly) params.unread = true;
  if (filters.priority) params.priority = filters.priority;
  return params;
}

function uniqueStrings(values: unknown[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    const text = String(value ?? '').trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

export function normalizeThreadRows(rows: unknown): ThreadSummary[] {
  if (!Array.isArray(rows)) return [];
  const summaries: ThreadSummary[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const record = asRecord(row);
    const threadId = firstText(record.threadId, record.id, record.thread, '');
    if (!threadId || seen.has(threadId)) continue;
    seen.add(threadId);
    summaries.push({
      threadId,
      count: normalizeUnreadCount(record.count, 0) ?? 0,
      unreadCount: normalizeUnreadCount(record.unreadCount, 0) ?? 0,
      latestAt: firstText(record.latestAt, record.updatedAt, record.createdAt, ''),
      priorities: uniqueStrings(
        Array.isArray(record.priorities) ? record.priorities.map(normalizePriority) : []
      ),
      targets: uniqueStrings(Array.isArray(record.targets) ? record.targets : [])
    });
  }
  return summaries;
}

export interface ThreadOption {
  threadId: string;
  count: number | null;
  unreadCount: number | null;
}

export function buildThreadOptions(
  threads: ThreadSummary[],
  messages: Message[],
  selectedThreadId: string
): ThreadOption[] {
  const byId = new Map<string, ThreadOption>();
  for (const thread of threads) {
    byId.set(thread.threadId, {
      threadId: thread.threadId,
      count: thread.count,
      unreadCount: thread.unreadCount
    });
  }
  for (const message of messages) {
    const threadId = firstText(message.threadId, message.id, '');
    if (!threadId) continue;
    const existing = byId.get(threadId);
    if (existing) continue;
    byId.set(threadId, { threadId, count: null, unreadCount: null });
  }
  if (selectedThreadId && !byId.has(selectedThreadId)) {
    byId.set(selectedThreadId, {
      threadId: selectedThreadId,
      count: null,
      unreadCount: null
    });
  }
  return Array.from(byId.values());
}

function looksLikeRun(value: unknown): value is RunSummary {
  const record = asRecord(value);
  return typeof record.id === 'string' && record.id.trim().length > 0;
}

export function parseUseRunResult(
  data: Record<string, unknown>,
  fallbackRun: RunSummary
): UseRunResult {
  const run = looksLikeRun(data.run) ? data.run : fallbackRun;
  const currentRunId = firstText(data.currentRunId, run.id, fallbackRun.id);
  return { run, currentRunId };
}

export function parseCurrentRun(data: { run?: RunSummary }): UseRunResult {
  const run = looksLikeRun(data.run) ? data.run : null;
  const currentRunId = firstText(asRecord(data).currentRunId, run?.id, '');
  return { run, currentRunId };
}
