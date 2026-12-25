import type { RunSummary } from '../../api/types';
import { excerpt, statusLabel } from '../../utils/format';
import { displayRunTitle } from '../shell/statusMeta';
import type { CommandAction } from './CommandPalette';

export const MAX_COMMAND_ITEMS = 50;
export const COMMAND_ITEM_LABEL_LIMIT = 80;

export interface CommandPaletteItem {
  id: string;
  label: string;
  keywords: string[];
  hint?: string;
  group: string;
  kind: 'run' | 'action';
  runId?: string;
  action?: CommandAction;
  disabled: boolean;
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function uniqueKeywords(values: unknown[]): string[] {
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const value of values) {
    const keyword = cleanText(value);
    if (!keyword || seen.has(keyword)) continue;
    seen.add(keyword);
    keywords.push(keyword);
  }
  return keywords;
}

function buildRunItem(run: RunSummary, selectedRunId: string): CommandPaletteItem | null {
  const runId = cleanText(run.id);
  if (!runId) return null;

  const hint = runId === selectedRunId ? '当前' : undefined;
  const status = cleanText(run.status);
  return {
    id: `run:${runId}`,
    label: excerpt(displayRunTitle(run), COMMAND_ITEM_LABEL_LIMIT - 1),
    keywords: uniqueKeywords([
      run.objective,
      run.workspaceName,
      run.coordinatorAgent,
      run.model,
      run.status,
      ...(status ? [statusLabel(status)] : [])
    ]),
    ...(hint ? { hint } : {}),
    group: '运行',
    kind: 'run',
    runId,
    disabled: false
  };
}

function buildActionItem(action: CommandAction): CommandPaletteItem {
  const hint = cleanText(action.hint);
  const group = cleanText(action.group) || '操作';
  const keywords = uniqueKeywords(Array.isArray(action.keywords) ? action.keywords : []);

  return {
    id: action.id,
    label: cleanText(action.label) || action.id,
    keywords,
    ...(hint ? { hint } : {}),
    group,
    kind: 'action',
    action,
    disabled: action.disabled === true
  };
}

export interface BuildCommandItemsOptions {
  runLimit?: number;
}

export function buildCommandItems(
  runs: RunSummary[],
  actions: CommandAction[] = [],
  selectedRunId?: string,
  options: BuildCommandItemsOptions = {}
): CommandPaletteItem[] {
  const actionItems = (Array.isArray(actions) ? actions : [])
    .slice(0, MAX_COMMAND_ITEMS)
    .map(buildActionItem);
  const rawRunLimit = options?.runLimit;
  const hasRunLimit = typeof rawRunLimit === 'number' && Number.isFinite(rawRunLimit);
  const runCapacity = hasRunLimit
    ? Math.max(0, Math.floor(rawRunLimit))
    : Math.max(0, MAX_COMMAND_ITEMS - actionItems.length);
  const runItems: CommandPaletteItem[] = [];
  const selectedId = cleanText(selectedRunId);

  if (runCapacity > 0 && Array.isArray(runs)) {
    for (const run of runs) {
      if (runItems.length >= runCapacity) break;
      const item = buildRunItem(run, selectedId);
      if (item) runItems.push(item);
    }
  }

  const items = [...runItems, ...actionItems];
  return hasRunLimit ? items : items.slice(0, MAX_COMMAND_ITEMS);
}

function commandSortScore(item: CommandPaletteItem, tokens: string[], query: string): number {
  if (item.kind === 'run') return 5;

  const label = item.label.trim().toLowerCase();
  if (label === query) return 0;
  if (label.startsWith(query)) return 1;
  if (label.includes(query)) return 2;
  if (tokens.every((token) => label.includes(token))) return 3;
  return 4;
}

export function filterCommandItems(
  items: CommandPaletteItem[],
  query: string,
  limit = MAX_COMMAND_ITEMS
): CommandPaletteItem[] {
  const cappedLimit = Number.isFinite(limit)
    ? Math.max(0, Math.min(MAX_COMMAND_ITEMS, Math.floor(limit)))
    : MAX_COMMAND_ITEMS;
  if (cappedLimit === 0 || !Array.isArray(items)) return [];

  const tokens = String(query ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length) {
    return items.slice(0, cappedLimit);
  }

  const queryText = tokens.join(' ');
  const matched: Array<{ item: CommandPaletteItem; index: number; score: number }> = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const searchable = [item.id, item.label, ...(item.keywords ?? [])].join('\n').toLowerCase();
    if (!tokens.every((token) => searchable.includes(token))) continue;
    matched.push({ item, index, score: commandSortScore(item, tokens, queryText) });
  }
  matched.sort((a, b) => a.score - b.score || a.index - b.index);
  return matched.slice(0, cappedLimit).map((entry) => entry.item);
}
