/**
 * 统一 Needs You 收件箱纯函数工具。
 *
 * 后端 `GET /extensions/needs-you` 返回的 items 由这里做运行时归一化，
 * 并提供分区、文案、徽标、风险、深链动作与未读判断；组件只消费这些结果，
 * 不直接依赖任何请求层。
 */

export type NeedsYouKind =
  | 'permission'
  | 'gate'
  | 'dispatch_failed'
  | 'dispatch_waiting'
  | 'workflow_ask'
  | 'external_result'
  | 'rework_exhausted';

export type NeedsYouSource =
  'main_session' | 'orchestration' | 'workflows' | 'external_agents' | 'rework';

export interface NeedsYouAction {
  id: string;
  label: string;
}

export interface NeedsYouDeepLink {
  view: 'main' | 'worktrees' | 'workflows' | 'external';
  [key: string]: string | undefined;
}

export interface NeedsYouItem {
  id: string;
  kind: NeedsYouKind;
  source: NeedsYouSource;
  workspaceId?: string;
  title: string;
  detail?: string;
  createdAt?: string;
  actions?: NeedsYouAction[];
  risk?: string;
  options?: string[];
  deepLink?: NeedsYouDeepLink;
}

export interface NeedsYouCounts {
  total: number;
  byKind: Partial<Record<NeedsYouKind, number>>;
}

export interface NeedsYouResponse {
  ok?: boolean;
  items: NeedsYouItem[];
  counts: NeedsYouCounts;
  generatedAt?: string;
}

export type NeedsYouTone = 'accent' | 'warn' | 'danger' | 'neutral' | 'success';

export type NeedsYouKindFilter =
  | 'all'
  | 'permission'
  | 'gate'
  | 'dispatch_failed'
  | 'dispatch_waiting'
  | 'workflow_ask'
  | 'external_result'
  | 'rework_exhausted';

export const NEEDS_YOU_KIND_FILTERS: { id: NeedsYouKindFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'permission', label: '审批' },
  { id: 'gate', label: 'Gate' },
  { id: 'dispatch_failed', label: '失败' },
  { id: 'dispatch_waiting', label: '等待' },
  { id: 'workflow_ask', label: '工作流' },
  { id: 'external_result', label: '外部结果' },
  { id: 'rework_exhausted', label: '返工升级' }
];

export function countNeedsYouKinds(items: NeedsYouItem[]): Record<NeedsYouKindFilter, number> {
  const counts: Record<NeedsYouKindFilter, number> = {
    all: 0,
    permission: 0,
    gate: 0,
    dispatch_failed: 0,
    dispatch_waiting: 0,
    workflow_ask: 0,
    external_result: 0,
    rework_exhausted: 0
  };
  if (!Array.isArray(items)) return counts;
  for (const item of items) {
    const kind = item?.kind;
    if (kind && (NEEDS_YOU_KINDS as readonly string[]).includes(kind)) {
      counts[kind] += 1;
    }
  }
  counts.all = items.length;
  return counts;
}

export function filterNeedsYouItems(
  items: NeedsYouItem[],
  filter: NeedsYouKindFilter
): NeedsYouItem[] {
  const safeItems = Array.isArray(items) ? items : [];
  if (filter === 'all') return safeItems.slice();
  return safeItems.filter((item) => item?.kind === filter);
}

export const NEEDS_YOU_FILTER_STORAGE_KEY = 'agent-office.needsyou.kindFilter.v1';

export function normalizeNeedsYouKindFilter(value: unknown): NeedsYouKindFilter {
  if (typeof value === 'string' && NEEDS_YOU_KIND_FILTERS.some((filter) => filter.id === value)) {
    return value as NeedsYouKindFilter;
  }
  return 'all';
}

function defaultFilterStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadNeedsYouKindFilter(
  storage?: Pick<Storage, 'getItem'> | null
): NeedsYouKindFilter {
  const target = storage === undefined ? defaultFilterStorage() : storage;
  if (!target) return 'all';
  try {
    const raw = target.getItem(NEEDS_YOU_FILTER_STORAGE_KEY);
    if (typeof raw !== 'string' || !raw) return 'all';
    let parsed: unknown = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = raw;
    }
    return normalizeNeedsYouKindFilter(parsed);
  } catch {
    return 'all';
  }
}

export function saveNeedsYouKindFilter(
  filter: NeedsYouKindFilter,
  storage?: Pick<Storage, 'setItem'> | null
): void {
  const target = storage === undefined ? defaultFilterStorage() : storage;
  if (!target) return;
  try {
    target.setItem(
      NEEDS_YOU_FILTER_STORAGE_KEY,
      JSON.stringify(normalizeNeedsYouKindFilter(filter))
    );
  } catch {
    // localStorage may be unavailable or quota-limited; preference is best-effort.
  }
}

export const NEEDS_YOU_KINDS: readonly NeedsYouKind[] = [
  'permission',
  'gate',
  'dispatch_waiting',
  'dispatch_failed',
  'workflow_ask',
  'external_result',
  'rework_exhausted'
];

const NEEDS_YOU_SOURCES: readonly NeedsYouSource[] = [
  'main_session',
  'orchestration',
  'workflows',
  'external_agents',
  'rework'
];

const KIND_GROUPS: readonly NeedsYouKind[] = [
  'permission',
  'gate',
  'dispatch_waiting',
  'dispatch_failed',
  'workflow_ask',
  'external_result',
  'rework_exhausted'
];

const KIND_LABELS: Record<NeedsYouKind, string> = {
  permission: '主会话审批',
  gate: 'Worker 提问',
  dispatch_waiting: 'Worker 等待',
  dispatch_failed: 'Worker 失败',
  workflow_ask: '工作流提问',
  external_result: '外部结果',
  rework_exhausted: '返工升级'
};

const GROUP_LABELS: Partial<Record<NeedsYouKind, string>> = {
  external_result: '外部 Agent 结果',
  rework_exhausted: '返工升级'
};

const KIND_BADGES: Record<NeedsYouKind, string> = {
  permission: '审批',
  gate: '提问',
  dispatch_waiting: '等待',
  dispatch_failed: '失败',
  workflow_ask: '工作流',
  external_result: '外部',
  rework_exhausted: '返工'
};

const KIND_TONES: Record<NeedsYouKind, NeedsYouTone> = {
  permission: 'accent',
  gate: 'warn',
  dispatch_waiting: 'neutral',
  dispatch_failed: 'danger',
  workflow_ask: 'success',
  external_result: 'accent',
  rework_exhausted: 'danger'
};

const SOURCE_DEFAULTS: Record<NeedsYouKind, NeedsYouSource> = {
  permission: 'main_session',
  gate: 'orchestration',
  dispatch_waiting: 'orchestration',
  dispatch_failed: 'orchestration',
  workflow_ask: 'workflows',
  external_result: 'external_agents',
  rework_exhausted: 'rework'
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function trimmedText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isNeedsYouKind(value: unknown): value is NeedsYouKind {
  return (
    typeof value === 'string' &&
    (NEEDS_YOU_KINDS as readonly string[]).includes(value as NeedsYouKind)
  );
}

function isNeedsYouSource(value: unknown): value is NeedsYouSource {
  return (
    typeof value === 'string' &&
    (NEEDS_YOU_SOURCES as readonly string[]).includes(value as NeedsYouSource)
  );
}

function normalizeActions(value: unknown): NeedsYouAction[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const actions: NeedsYouAction[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const id = trimmedText(raw.id);
    const label = trimmedText(raw.label);
    if (!id || !label || seen.has(id)) continue;
    seen.add(id);
    actions.push({ id, label });
  }
  return actions.length > 0 ? actions : undefined;
}

function normalizeOptionsList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const options: string[] = [];
  for (const raw of value) {
    const option = trimmedText(raw);
    if (!option || seen.has(option)) continue;
    seen.add(option);
    options.push(option);
  }
  return options.length > 0 ? options : undefined;
}

function normalizeDeepLink(value: unknown): NeedsYouDeepLink | undefined {
  if (!isRecord(value)) return undefined;
  const view = value.view;
  if (view !== 'main' && view !== 'worktrees' && view !== 'workflows' && view !== 'external') {
    return undefined;
  }
  const deepLink: NeedsYouDeepLink = { view };
  for (const [key, raw] of Object.entries(value)) {
    if (key === 'view' || typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (trimmed) deepLink[key] = trimmed;
  }
  return deepLink;
}

export function normalizeNeedsYouItem(value: unknown): NeedsYouItem | null {
  if (!isRecord(value)) return null;
  const id = trimmedText(value.id);
  if (!id) return null;
  if (!isNeedsYouKind(value.kind)) return null;
  const kind = value.kind;
  const title = trimmedText(value.title);
  if (!title) return null;
  const source = isNeedsYouSource(value.source) ? value.source : SOURCE_DEFAULTS[kind];

  const item: NeedsYouItem = { id, kind, source, title };

  const workspaceId = trimmedText(value.workspaceId);
  if (workspaceId) item.workspaceId = workspaceId;

  const detail = trimmedText(value.detail);
  if (detail) item.detail = detail;

  const createdAt = trimmedText(value.createdAt);
  if (createdAt) item.createdAt = createdAt;

  const actions = normalizeActions(value.actions);
  if (actions) item.actions = actions;

  const risk = trimmedText(value.risk);
  if (risk) item.risk = risk;

  const options = normalizeOptionsList(value.options);
  if (options) item.options = options;

  const deepLink = normalizeDeepLink(value.deepLink);
  if (deepLink) item.deepLink = deepLink;

  return item;
}

function deriveCounts(items: NeedsYouItem[]): NeedsYouCounts {
  const byKind: Partial<Record<NeedsYouKind, number>> = {};
  for (const item of items) {
    byKind[item.kind] = (byKind[item.kind] ?? 0) + 1;
  }
  return { total: items.length, byKind };
}

function validCount(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

function normalizeCounts(value: unknown, items: NeedsYouItem[]): NeedsYouCounts {
  if (!isRecord(value)) return deriveCounts(items);

  const derived = deriveCounts(items);
  let byKind: Partial<Record<NeedsYouKind, number>> = {};
  let hasByKind = false;
  if (isRecord(value.byKind)) {
    for (const kind of NEEDS_YOU_KINDS) {
      const count = validCount(value.byKind[kind]);
      if (count !== null) {
        byKind[kind] = count;
        hasByKind = true;
      }
    }
  }
  if (!isRecord(value.byKind)) byKind = derived.byKind;

  const totalFromValue = validCount(value.total);
  let total: number;
  if (totalFromValue !== null) {
    total = totalFromValue;
  } else if (hasByKind) {
    total = Object.values(byKind).reduce((sum, count) => sum + (count ?? 0), 0);
  } else {
    total = derived.total;
  }

  return { total, byKind };
}

export function normalizeNeedsYouResponse(value: unknown): NeedsYouResponse {
  if (!isRecord(value)) return { items: [], counts: { total: 0, byKind: {} } };

  const items = Array.isArray(value.items)
    ? value.items
        .map((raw) => normalizeNeedsYouItem(raw))
        .filter((item): item is NeedsYouItem => item !== null)
    : [];

  const response: NeedsYouResponse = {
    items,
    counts: normalizeCounts(value.counts, items)
  };
  if (typeof value.ok === 'boolean') response.ok = value.ok;
  const generatedAt = trimmedText(value.generatedAt);
  if (generatedAt) response.generatedAt = generatedAt;
  return response;
}

export function kindLabel(kind: NeedsYouKind): string {
  return KIND_LABELS[kind] ?? '待处理';
}

export function kindBadge(kind: NeedsYouKind): string {
  return KIND_BADGES[kind] ?? '待处理';
}

export function kindTone(kind: NeedsYouKind): NeedsYouTone {
  return KIND_TONES[kind] ?? 'neutral';
}

function createdAtMs(item: NeedsYouItem): number | null {
  const raw = trimmedText(item.createdAt);
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function compareByCreatedAtDesc(a: NeedsYouItem, b: NeedsYouItem): number {
  const aMs = createdAtMs(a);
  const bMs = createdAtMs(b);
  if (aMs === null && bMs === null) return 0;
  if (aMs === null) return 1;
  if (bMs === null) return -1;
  return bMs - aMs;
}

export function groupNeedsYouItems(
  items: NeedsYouItem[]
): { kind: NeedsYouKind; label: string; items: NeedsYouItem[] }[] {
  const safeItems = Array.isArray(items) ? items : [];
  const groups: { kind: NeedsYouKind; label: string; items: NeedsYouItem[] }[] = [];
  for (const kind of KIND_GROUPS) {
    const matched = safeItems.filter((item) => item?.kind === kind);
    if (matched.length === 0) continue;
    matched.sort(compareByCreatedAtDesc);
    groups.push({ kind, label: GROUP_LABELS[kind] ?? kindLabel(kind), items: matched });
  }
  return groups;
}

export function riskLabel(risk?: string): string {
  const normalized = trimmedText(risk).toLowerCase();
  if (normalized === 'low') return '低风险';
  if (normalized === 'medium') return '中风险';
  if (normalized === 'high') return '高风险';
  return '';
}

export function deepLinkLabel(item: NeedsYouItem): string {
  switch (item?.deepLink?.view) {
    case 'main':
      return '打开主会话';
    case 'worktrees':
      return item?.deepLink?.open === 'delivery' ? '查看交付卡' : '查看 Worker';
    case 'workflows':
      return '去工作流';
    case 'external':
      return '查看结果';
    default:
      return '去处理';
  }
}

export function actionLabel(item: NeedsYouItem): string {
  const action = item?.actions?.[0];
  if (action?.id === 'view') return '查看结果';
  if (item?.deepLink?.view === 'external') return '查看结果';
  const label = trimmedText(action?.label);
  return label || deepLinkLabel(item);
}

export function isSeen(item: NeedsYouItem, seenIds?: readonly string[]): boolean {
  if (!item || !Array.isArray(seenIds)) return false;
  return seenIds.includes(item.id);
}

export function unseenCount(items: NeedsYouItem[], seenIds?: readonly string[]): number {
  if (!Array.isArray(items)) return 0;
  return items.filter((item) => !isSeen(item, seenIds)).length;
}
