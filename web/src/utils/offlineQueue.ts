import type { DeliveryMode, MessagePriority } from '../api/types';

export const OFFLINE_SEND_QUEUE_STORAGE_KEY = 'agent-office.offline-send-queue.v1';
export const MAX_OFFLINE_QUEUE_ITEMS_PER_RUN = 20;
export const MAX_OFFLINE_QUEUE_RUNS = 50;
export const MAX_OFFLINE_MESSAGE_TEXT_LENGTH = 20000;

export interface OfflineQueueInput {
  text: string;
  target?: string;
  route?: string;
  mode?: DeliveryMode;
  priority?: MessagePriority;
  threadId?: string;
  parentMessageId?: string;
  providerId?: string;
  model?: string;
  effort?: string;
  requestId?: string;
}

export interface OfflineQueueItem {
  runId: string;
  requestId: string;
  text: string;
  target?: string;
  route?: string;
  mode?: DeliveryMode;
  priority?: MessagePriority;
  threadId?: string;
  parentMessageId?: string;
  providerId?: string;
  model?: string;
  effort?: string;
  createdAt: number;
}

export interface OfflineQueueMap {
  [runId: string]: OfflineQueueItem[];
}

export interface OfflineQueueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface EnqueueOfflineResult {
  ok: boolean;
  item?: OfflineQueueItem;
  existing?: boolean;
  error?: 'empty' | 'queue_full' | 'storage_unavailable';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDeliveryMode(value: unknown): value is DeliveryMode {
  return value === 'queue' || value === 'immediate' || value === 'interrupt';
}

function isMessagePriority(value: unknown): value is MessagePriority {
  return value === 'low' || value === 'normal' || value === 'high' || value === 'urgent';
}

function cleanId(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  for (const char of trimmed) {
    const code = char.charCodeAt(0);
    if (code < 32 || code === 127) return '';
  }
  return trimmed.slice(0, maxLength);
}

function cleanOptionalText(value: unknown, maxLength: number): string {
  return cleanId(value, maxLength);
}

export function createOfflineRequestId(prefix = 'offline'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function resolveStorage(storage?: OfflineQueueStorage | null): OfflineQueueStorage | null {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function normalizeItem(
  raw: unknown,
  runId: string,
  fallbackCreatedAt = 0
): OfflineQueueItem | null {
  if (!isRecord(raw) || typeof raw.text !== 'string') return null;
  const safeRunId = cleanId(raw.runId ?? runId, 160) || cleanId(runId, 160);
  if (!safeRunId) return null;
  const text = raw.text.slice(0, MAX_OFFLINE_MESSAGE_TEXT_LENGTH);
  if (!text.trim()) return null;
  const requestId = cleanId(raw.requestId, 160) || createOfflineRequestId();
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) && raw.createdAt >= 0
      ? raw.createdAt
      : fallbackCreatedAt;
  const item: OfflineQueueItem = {
    runId: safeRunId,
    requestId,
    text,
    createdAt
  };
  const target = cleanOptionalText(raw.target, 200);
  const route = cleanOptionalText(raw.route, 500);
  if (route) item.route = route;
  else item.target = target || 'coordinator';
  if (isDeliveryMode(raw.mode)) item.mode = raw.mode;
  if (isMessagePriority(raw.priority)) item.priority = raw.priority;
  const optionalFields: Array<[keyof OfflineQueueItem, unknown, number]> = [
    ['threadId', raw.threadId, 160],
    ['parentMessageId', raw.parentMessageId, 160],
    ['providerId', raw.providerId, 120],
    ['model', raw.model, 200],
    ['effort', raw.effort, 40]
  ];
  for (const [key, value, limit] of optionalFields) {
    const cleaned = cleanOptionalText(value, limit);
    if (cleaned) {
      (item as unknown as Record<string, unknown>)[key] = cleaned;
    }
  }
  return item;
}

function capQueue(queue: OfflineQueueMap): OfflineQueueMap {
  const entries = Object.entries(queue)
    .map(([runId, items]) => {
      const sorted = [...items].sort((left, right) => left.createdAt - right.createdAt);
      return [runId, sorted.slice(-MAX_OFFLINE_QUEUE_ITEMS_PER_RUN)] as const;
    })
    .filter(([, items]) => items.length > 0)
    .sort(([, left], [, right]) => {
      const leftLatest = left[left.length - 1]?.createdAt || 0;
      const rightLatest = right[right.length - 1]?.createdAt || 0;
      return rightLatest - leftLatest;
    })
    .slice(0, MAX_OFFLINE_QUEUE_RUNS);
  const capped: OfflineQueueMap = {};
  for (const [runId, items] of entries) {
    capped[runId] = items;
  }
  return capped;
}

function normalizeQueue(raw: unknown): OfflineQueueMap {
  const queue: OfflineQueueMap = {};
  if (!isRecord(raw)) return queue;
  for (const [rawRunId, rawItems] of Object.entries(raw)) {
    const runId = cleanId(rawRunId, 160);
    if (!runId || runId === '__proto__' || !Array.isArray(rawItems)) continue;
    const seen = new Set<string>();
    const items: OfflineQueueItem[] = [];
    for (const rawItem of rawItems) {
      const item = normalizeItem(rawItem, runId, Date.now());
      if (!item || item.runId !== runId || seen.has(item.requestId)) continue;
      seen.add(item.requestId);
      items.push(item);
    }
    if (items.length) queue[runId] = items;
  }
  return capQueue(queue);
}

export function readOfflineQueue(storage?: OfflineQueueStorage | null): OfflineQueueMap {
  const target = resolveStorage(storage);
  if (!target) return {};
  try {
    const raw = target.getItem(OFFLINE_SEND_QUEUE_STORAGE_KEY);
    if (!raw) return {};
    return normalizeQueue(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function writeOfflineQueue(
  queue: OfflineQueueMap,
  storage?: OfflineQueueStorage | null
): boolean {
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    const normalized = capQueue(queue);
    target.setItem(OFFLINE_SEND_QUEUE_STORAGE_KEY, JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

export function loadOfflineQueue(
  runId: string,
  storage?: OfflineQueueStorage | null
): OfflineQueueItem[] {
  const id = cleanId(runId, 160);
  if (!id) return [];
  return [...(readOfflineQueue(storage)[id] || [])];
}

function buildInputFromItem(
  item: OfflineQueueItem,
  runId: string,
  now: number
): OfflineQueueItem | null {
  return normalizeItem({ ...item, runId, createdAt: now }, runId, now);
}

export function enqueueOfflineItem(
  runId: string,
  input: OfflineQueueInput,
  storage?: OfflineQueueStorage | null,
  now = Date.now()
): EnqueueOfflineResult {
  const safeRunId = cleanId(runId, 160);
  if (!safeRunId) return { ok: false, error: 'empty' };
  const rawText =
    typeof input.text === 'string' ? input.text.slice(0, MAX_OFFLINE_MESSAGE_TEXT_LENGTH) : '';
  if (!rawText.trim()) return { ok: false, error: 'empty' };
  const requestId = cleanId(input.requestId, 160) || createOfflineRequestId();
  const item = buildInputFromItem(
    {
      runId: safeRunId,
      requestId,
      text: rawText.trim(),
      target: input.target,
      route: input.route,
      mode: input.mode,
      priority: input.priority,
      threadId: input.threadId,
      parentMessageId: input.parentMessageId,
      providerId: input.providerId,
      model: input.model,
      effort: input.effort,
      createdAt: now
    },
    safeRunId,
    now
  );
  if (!item) return { ok: false, error: 'empty' };
  const target = resolveStorage(storage);
  if (!target) return { ok: false, error: 'storage_unavailable' };
  const queue = readOfflineQueue(target);
  const items = queue[safeRunId] || [];
  const existing = items.find((row) => row.requestId === item.requestId);
  if (existing) return { ok: true, item: existing, existing: true };
  if (items.length >= MAX_OFFLINE_QUEUE_ITEMS_PER_RUN) {
    return { ok: false, error: 'queue_full' };
  }
  queue[safeRunId] = [...items, item];
  if (!writeOfflineQueue(queue, target)) {
    return { ok: false, error: 'storage_unavailable' };
  }
  return { ok: true, item };
}

export function removeOfflineItem(
  runId: string,
  requestId: string,
  storage?: OfflineQueueStorage | null
): boolean {
  const safeRunId = cleanId(runId, 160);
  const safeRequestId = cleanId(requestId, 160);
  if (!safeRunId || !safeRequestId) return false;
  const target = resolveStorage(storage);
  if (!target) return false;
  const queue = readOfflineQueue(target);
  const items = queue[safeRunId] || [];
  if (!items.some((row) => row.requestId === safeRequestId)) return false;
  const remaining = items.filter((row) => row.requestId !== safeRequestId);
  if (remaining.length) queue[safeRunId] = remaining;
  else delete queue[safeRunId];
  return writeOfflineQueue(queue, target);
}

export function offlineQueueItemToInput(item: OfflineQueueItem): OfflineQueueInput {
  return {
    text: item.text,
    ...(item.route ? { route: item.route } : { target: item.target || 'coordinator' }),
    ...(item.mode ? { mode: item.mode } : {}),
    ...(item.priority ? { priority: item.priority } : {}),
    ...(item.threadId ? { threadId: item.threadId } : {}),
    ...(item.parentMessageId ? { parentMessageId: item.parentMessageId } : {}),
    ...(item.providerId ? { providerId: item.providerId } : {}),
    ...(item.model ? { model: item.model } : {}),
    ...(item.effort ? { effort: item.effort } : {}),
    requestId: item.requestId
  };
}
