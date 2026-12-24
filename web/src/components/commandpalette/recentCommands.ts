import type { CommandPaletteItem } from './commandItems';

export const RECENT_COMMANDS_KEY = 'agent-office.palette.recent.v1';
export const MAX_RECENT_COMMANDS = 5;
export const RECENT_COMMANDS_GROUP = '最近使用';

function normalizeId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeIdList(values: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const value of values) {
    const id = normalizeId(value);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= MAX_RECENT_COMMANDS) break;
  }
  return ids;
}

/**
 * 从 localStorage 读取最近使用的命令 id。
 * 无 window、存储不可用、JSON 损坏或非数组时返回 []；
 * 非字符串项、空白项会被忽略，结果去重并截断到 MAX_RECENT_COMMANDS。
 */
export function loadRecentCommandIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const storage = window.localStorage;
    if (!storage) return [];
    const raw = storage.getItem(RECENT_COMMANDS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return normalizeIdList(parsed);
  } catch {
    return [];
  }
}

/** 写入 localStorage；隐私模式或配额不足时静默失败。 */
export function saveRecentCommandIds(ids: readonly string[]): void {
  if (typeof window === 'undefined') return;
  try {
    const storage = window.localStorage;
    if (!storage) return;
    const list = Array.isArray(ids) ? ids : [];
    storage.setItem(RECENT_COMMANDS_KEY, JSON.stringify(list));
  } catch {
    // localStorage 不可用时静默忽略，不影响面板使用。
  }
}

/** 清空最近使用记录（移除 localStorage 键）；无 window / 存储不可用时静默忽略。 */
export function clearRecentCommandIds(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(RECENT_COMMANDS_KEY);
  } catch {
    // localStorage 不可用时静默忽略，不影响面板使用。
  }
}

/**
 * 记录一次命令执行：把 id 放到最前并移除旧位置，去重后截断到 MAX_RECENT_COMMANDS。
 * 空白 id 返回原列表的浅拷贝；不修改入参数组。
 */
export function recordRecentCommandId(current: readonly string[], id: string): string[] {
  const base = Array.isArray(current) ? current : [];
  const nextId = normalizeId(id);
  if (!nextId) return [...base];
  const merged = [nextId, ...base];
  return normalizeIdList(merged);
}

/**
 * 空查询时将最近执行过的 action 项以「最近使用」分组置顶，
 * 并从原分组移除避免重复；disabled 项、run 项与未知 id 跳过。
 */
export function applyRecentCommands(
  items: CommandPaletteItem[],
  recentIds: readonly string[]
): CommandPaletteItem[] {
  if (!Array.isArray(items)) return [];
  if (!items.length) return [...items];
  const ids = Array.isArray(recentIds) ? recentIds : [];
  if (!ids.length) return [...items];

  const promoted: CommandPaletteItem[] = [];
  const promotedIds = new Set<string>();

  for (const rawId of ids) {
    const id = normalizeId(rawId);
    if (!id || promotedIds.has(id)) continue;
    const match = items.find((item) => item.id === id && item.kind === 'action' && !item.disabled);
    if (!match) continue;
    promotedIds.add(id);
    promoted.push({ ...match, group: RECENT_COMMANDS_GROUP });
  }

  const rest = items.filter((item) => !promotedIds.has(item.id));
  return [...promoted, ...rest];
}
