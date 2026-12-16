import type { DeliveryMode, MessagePriority } from '../api/types';

export const COMPOSER_DRAFTS_STORAGE_KEY = 'agent-office.composer-drafts.v1';
export const MAX_COMPOSER_DRAFTS = 50;
export const MAX_COMPOSER_DRAFT_TEXT_LENGTH = 20000;

export interface ComposerDraft {
  text: string;
  target?: string;
  mode?: DeliveryMode;
  priority?: MessagePriority;
  updatedAt: number;
}

export interface ComposerDraftMap {
  [runId: string]: ComposerDraft;
}

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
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

function normalizeDraft(value: unknown, fallbackUpdatedAt?: number): ComposerDraft | null {
  if (!isRecord(value) || typeof value.text !== 'string') return null;

  // 正文超长时截断，避免单个草稿占满 localStorage。
  const text = value.text.slice(0, MAX_COMPOSER_DRAFT_TEXT_LENGTH);
  if (!text.trim()) return null;

  const updatedAt =
    typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt)
      ? value.updatedAt
      : fallbackUpdatedAt;
  if (updatedAt === undefined) return null;

  const draft: ComposerDraft = { text, updatedAt };
  if (typeof value.target === 'string') {
    const target = value.target.trim();
    if (target) draft.target = target;
  }
  if (isDeliveryMode(value.mode)) draft.mode = value.mode;
  if (isMessagePriority(value.priority)) draft.priority = value.priority;
  return draft;
}

function capDrafts(drafts: ComposerDraftMap): ComposerDraftMap {
  const sorted = Object.entries(drafts).sort(
    ([, left], [, right]) => right.updatedAt - left.updatedAt
  );
  const capped: ComposerDraftMap = {};
  for (const [runId, draft] of sorted.slice(0, MAX_COMPOSER_DRAFTS)) {
    capped[runId] = draft;
  }
  return capped;
}

function normalizeDrafts(value: unknown): ComposerDraftMap {
  const drafts: ComposerDraftMap = {};
  if (!isRecord(value)) return drafts;

  for (const [rawRunId, rawDraft] of Object.entries(value)) {
    const runId = rawRunId.trim();
    if (!runId || runId === '__proto__') continue;
    const draft = normalizeDraft(rawDraft);
    if (!draft) continue;
    drafts[runId] = draft;
  }
  return capDrafts(drafts);
}

function resolveStorage(storage?: DraftStorage | null): DraftStorage | null {
  if (storage !== undefined) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * 读取本地草稿映射。
 * 最多保留 50 个 Run（按 updatedAt 淘汰最旧项），超长正文在读取时截断为 20000 字符。
 * 损坏 JSON、非对象或非法字段会安全忽略；存储不可用时返回空映射。
 */
export function readDrafts(storage?: DraftStorage | null): ComposerDraftMap {
  const target = resolveStorage(storage);
  if (!target) return {};
  try {
    const raw = target.getItem(COMPOSER_DRAFTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return normalizeDrafts(parsed);
  } catch {
    return {};
  }
}

export function writeDrafts(drafts: ComposerDraftMap, storage?: DraftStorage | null): void {
  const target = resolveStorage(storage);
  if (!target) return;
  try {
    const normalized = normalizeDrafts(drafts);
    target.setItem(COMPOSER_DRAFTS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // 隐私模式或 quota 超限时静默降级，不阻断输入与发送。
  }
}

export function loadDraft(runId: string, storage?: DraftStorage | null): ComposerDraft | null {
  const id = runId.trim();
  if (!id) return null;
  const drafts = readDrafts(storage);
  return Object.prototype.hasOwnProperty.call(drafts, id) ? drafts[id] : null;
}

export function saveDraft(
  runId: string,
  draft: ComposerDraft,
  storage?: DraftStorage | null
): void {
  try {
    const id = runId.trim();
    if (!id) return;
    const normalized = normalizeDraft(draft, Date.now());
    if (!normalized) {
      clearDraft(id, storage);
      return;
    }
    const target = resolveStorage(storage);
    if (!target) return;
    const drafts = readDrafts(target);
    drafts[id] = normalized;
    writeDrafts(drafts, target);
  } catch {
    // 存储异常静默降级。
  }
}

export function clearDraft(runId: string, storage?: DraftStorage | null): void {
  try {
    const id = runId.trim();
    if (!id) return;
    const target = resolveStorage(storage);
    if (!target) return;
    const drafts = readDrafts(target);
    if (!Object.prototype.hasOwnProperty.call(drafts, id)) return;
    delete drafts[id];
    writeDrafts(drafts, target);
  } catch {
    // 清理失败不向调用方抛出。
  }
}
