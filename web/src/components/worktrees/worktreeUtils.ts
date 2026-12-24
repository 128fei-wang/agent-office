export type WorktreeStatus = 'working' | 'blocked' | 'review' | 'done' | 'failed' | 'idle';

export interface WorktreePrChecks {
  total?: number;
  passing?: number;
  failing?: number;
  pending?: number;
  skipped?: number;
}

export interface WorktreePrInfo {
  url?: string;
  state?: string;
  mergeable?: string;
  reviewDecision?: string;
  checks?: WorktreePrChecks | null;
  failingChecks?: { name?: string; status?: string; conclusion?: string }[];
  watchId?: string;
  updatedAt?: string;
}

export interface WorktreeCardData {
  id: string;
  codeRunId: string;
  runId?: string;
  dispatchId?: string;
  taskId?: string;
  workspaceId: string;
  workspaceName?: string;
  title: string;
  branch?: string;
  worktree?: string;
  agentName?: string;
  agentKind?: string;
  model?: string;
  status: WorktreeStatus;
  statusReason?: string;
  prUrl?: string;
  pr?: WorktreePrInfo | null;
  commentsCount?: number;
  sessionId?: string;
  createdAt?: string;
  updatedAt?: string;
  endedAt?: string;
}

export interface WorktreeWorkspaceOption {
  id: string;
  name: string;
}

export interface WorktreeWorkspaceGroup {
  workspaceId: string;
  workspaceName: string;
  cards: WorktreeCardData[];
}

export type WorktreeStatusFilter = 'all' | 'review' | 'working' | 'failed' | 'done';

export const WORKTREE_STATUS_FILTERS: { id: WorktreeStatusFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'review', label: '待验收' },
  { id: 'working', label: '进行中' },
  { id: 'failed', label: '失败' },
  { id: 'done', label: '已完成' }
];

export type WorktreeSortMode = 'recent' | 'status' | 'title';

export const WORKTREE_SORT_OPTIONS: { id: WorktreeSortMode; label: string }[] = [
  { id: 'recent', label: '最近更新' },
  { id: 'status', label: '状态优先' },
  { id: 'title', label: '名称' }
];

export const WORKTREE_STATUS_PRIORITY: Record<WorktreeStatus, number> = {
  review: 0,
  blocked: 1,
  failed: 2,
  working: 3,
  idle: 4,
  done: 5
};

export const WORKTREE_FILTER_STORAGE_KEY = 'agent-office.worktrees.filters.v1';
export const WORKTREE_FILTER_QUERY_MAX = 200;

export interface WorktreeFilterState {
  status: WorktreeStatusFilter;
  query: string;
  sort: WorktreeSortMode;
}

const WORKTREE_STATUS_FILTER_IDS: ReadonlySet<string> = new Set<string>(
  WORKTREE_STATUS_FILTERS.map((filter) => filter.id)
);

const WORKTREE_SORT_IDS: ReadonlySet<string> = new Set<string>(
  WORKTREE_SORT_OPTIONS.map((option) => option.id)
);

export function defaultWorktreeFilterState(): WorktreeFilterState {
  return { status: 'all', query: '', sort: 'recent' };
}

export function normalizeWorktreeFilterState(raw: unknown): WorktreeFilterState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaultWorktreeFilterState();
  }
  const record = raw as { status?: unknown; query?: unknown; sort?: unknown };
  const status =
    typeof record.status === 'string' && WORKTREE_STATUS_FILTER_IDS.has(record.status)
      ? (record.status as WorktreeStatusFilter)
      : 'all';
  const query =
    typeof record.query === 'string' ? record.query.trim().slice(0, WORKTREE_FILTER_QUERY_MAX) : '';
  const sort =
    typeof record.sort === 'string' && WORKTREE_SORT_IDS.has(record.sort)
      ? (record.sort as WorktreeSortMode)
      : 'recent';
  return { status, query, sort };
}

function resolveWorktreeFilterStorage(storage?: Storage): Storage | null {
  if (storage) return storage;
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadWorktreeFilterState(storage?: Storage): WorktreeFilterState {
  try {
    const target = resolveWorktreeFilterStorage(storage);
    if (!target) return defaultWorktreeFilterState();
    const raw = target.getItem(WORKTREE_FILTER_STORAGE_KEY);
    if (typeof raw !== 'string' || !raw.trim()) return defaultWorktreeFilterState();
    return normalizeWorktreeFilterState(JSON.parse(raw));
  } catch {
    return defaultWorktreeFilterState();
  }
}

export function saveWorktreeFilterState(state: WorktreeFilterState, storage?: Storage): void {
  try {
    const target = resolveWorktreeFilterStorage(storage);
    if (!target) return;
    const normalized = normalizeWorktreeFilterState(state);
    target.setItem(
      WORKTREE_FILTER_STORAGE_KEY,
      JSON.stringify({
        status: normalized.status,
        query: normalized.query,
        sort: normalized.sort
      })
    );
  } catch {
    // 存储不可用或写入受限时静默忽略
  }
}

const STATUS_VALUES: ReadonlySet<string> = new Set<WorktreeStatus>([
  'working',
  'blocked',
  'review',
  'done',
  'failed',
  'idle'
]);

const STATUS_LABELS: Record<WorktreeStatus, string> = {
  working: '进行中',
  blocked: '需处理',
  review: '待验收',
  done: '已完成',
  failed: '失败',
  idle: '空闲'
};

const STATUS_WEIGHTS: Record<WorktreeStatus, number> = {
  blocked: 0,
  review: 1,
  working: 2,
  failed: 3,
  done: 4,
  idle: 5
};

const REASON_LABELS: Record<string, string> = {
  gate_open: '等待回答',
  queued: '排队中',
  starting: '启动中',
  running: '运行中',
  dispatch_failed: '启动或运行失败',
  accepted: '已验收',
  awaiting_acceptance: '等待验收',
  pr_checks_failing: '检查失败',
  pr_conflict: '合并冲突',
  pr_changes_requested: '要求修改',
  pr_merged: '已合并',
  waiting: '等待输入',
  waiting_input: '等待输入',
  waiting_approval: '等待输入',
  run_failed: '运行失败',
  stopped: '已停止',
  no_change_allowed: '只读任务无改动',
  done: '已完成',
  committed: '已提交'
};

function upperValue(value?: string): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function cardTime(card: WorktreeCardData): number {
  const raw = card.updatedAt || card.createdAt || '';
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function isWorktreeStatus(value: string): value is WorktreeStatus {
  return typeof value === 'string' && STATUS_VALUES.has(value);
}

export function statusLabel(status: WorktreeStatus): string {
  return STATUS_LABELS[status] || '';
}

export function statusReasonLabel(reason?: string): string {
  if (typeof reason !== 'string') return '';
  const key = reason.trim();
  if (!key) return '';
  return REASON_LABELS[key] || '';
}

export function prSummary(card: WorktreeCardData): string {
  const pr = card.pr || null;
  const prUrl = typeof card.prUrl === 'string' ? card.prUrl.trim() : '';
  const infoUrl = typeof pr?.url === 'string' ? pr.url.trim() : '';
  if (!pr && !prUrl && !infoUrl) return '';
  if (!pr) return 'PR 已创建';

  const checks = pr.checks || null;
  const failingFromChecks = finiteNumber(checks?.failing) || 0;
  const failingFromList = Array.isArray(pr.failingChecks) ? pr.failingChecks.length : 0;
  const failing = failingFromChecks > 0 ? failingFromChecks : failingFromList;
  if (failing > 0) return `检查 ${failing} 项失败`;

  if (upperValue(pr.mergeable) === 'CONFLICTING') return '有冲突';
  if (upperValue(pr.reviewDecision) === 'CHANGES_REQUESTED') return '要求修改';
  const state = upperValue(pr.state);
  if (state === 'MERGED') return '已合并';
  if (state === 'CLOSED') return '已关闭';

  if (checks) {
    const totalValue = finiteNumber(checks.total);
    const passingValue = finiteNumber(checks.passing);
    const pending = finiteNumber(checks.pending) || 0;
    const skipped = finiteNumber(checks.skipped) || 0;
    const total =
      totalValue !== undefined ? totalValue : (passingValue || 0) + failing + pending + skipped;
    if (total > 0) {
      const passing =
        passingValue !== undefined
          ? passingValue
          : Math.max(total - failing - pending - skipped, 0);
      return `检查 ${passing}/${total} 通过`;
    }
  }

  return 'PR 已创建';
}

export function sortCards(cards: WorktreeCardData[]): WorktreeCardData[] {
  return [...cards].sort((left, right) => {
    const leftWeight = STATUS_WEIGHTS[left.status] ?? 6;
    const rightWeight = STATUS_WEIGHTS[right.status] ?? 6;
    if (leftWeight !== rightWeight) return leftWeight - rightWeight;
    return cardTime(right) - cardTime(left);
  });
}

function worktreeRecencyTime(card: WorktreeCardData): number {
  const raw = card.updatedAt || card.endedAt || card.createdAt || '';
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isBlankTitle(title: unknown): boolean {
  return typeof title !== 'string' || title.trim() === '';
}

export function sortWorktreeCards(
  cards: readonly WorktreeCardData[],
  sort: WorktreeSortMode
): WorktreeCardData[] {
  if (sort !== 'recent' && sort !== 'status' && sort !== 'title') {
    return [...cards];
  }
  return [...cards].sort((left, right) => {
    if (sort === 'status') {
      const leftPriority = WORKTREE_STATUS_PRIORITY[left.status] ?? 6;
      const rightPriority = WORKTREE_STATUS_PRIORITY[right.status] ?? 6;
      if (leftPriority !== rightPriority) return leftPriority - rightPriority;
      return worktreeRecencyTime(right) - worktreeRecencyTime(left);
    }
    if (sort === 'title') {
      const leftBlank = isBlankTitle(left.title);
      const rightBlank = isBlankTitle(right.title);
      if (leftBlank !== rightBlank) return leftBlank ? 1 : -1;
      if (leftBlank && rightBlank) return 0;
      return left.title.localeCompare(right.title, 'zh-Hans-CN', { numeric: true });
    }
    return worktreeRecencyTime(right) - worktreeRecencyTime(left);
  });
}

export function groupCardsByWorkspace(
  cards: WorktreeCardData[],
  workspaces: WorktreeWorkspaceOption[] = [],
  options: { preserveOrder?: boolean } = {}
): WorktreeWorkspaceGroup[] {
  const buckets = new Map<string, WorktreeCardData[]>();
  for (const card of cards) {
    const workspaceId = card.workspaceId || '';
    const bucket = buckets.get(workspaceId);
    if (bucket) {
      bucket.push(card);
    } else {
      buckets.set(workspaceId, [card]);
    }
  }

  const orderGroup = (bucket: WorktreeCardData[]): WorktreeCardData[] =>
    options.preserveOrder ? [...bucket] : sortCards(bucket);

  const groups: WorktreeWorkspaceGroup[] = [];
  for (const workspace of workspaces) {
    const bucket = buckets.get(workspace.id);
    if (!bucket || bucket.length === 0) continue;
    groups.push({
      workspaceId: workspace.id,
      workspaceName: workspace.name || bucket[0]?.workspaceName || workspace.id,
      cards: orderGroup(bucket)
    });
    buckets.delete(workspace.id);
  }

  for (const [workspaceId, bucket] of buckets) {
    if (bucket.length === 0) continue;
    groups.push({
      workspaceId,
      workspaceName: bucket[0]?.workspaceName || workspaceId,
      cards: orderGroup(bucket)
    });
  }
  return groups;
}

export function matchesWorktreeStatus(
  card: WorktreeCardData,
  filter: WorktreeStatusFilter
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'review':
      return card.status === 'review';
    case 'working':
      return card.status === 'working' || card.status === 'blocked' || card.status === 'idle';
    case 'failed':
      return card.status === 'failed';
    case 'done':
      return card.status === 'done';
    default:
      return false;
  }
}

export function countWorktreeStatuses(
  cards: WorktreeCardData[]
): Record<WorktreeStatusFilter, number> {
  const counts: Record<WorktreeStatusFilter, number> = {
    all: cards.length,
    review: 0,
    working: 0,
    failed: 0,
    done: 0
  };
  for (const card of cards) {
    if (matchesWorktreeStatus(card, 'review')) counts.review += 1;
    if (matchesWorktreeStatus(card, 'working')) counts.working += 1;
    if (matchesWorktreeStatus(card, 'failed')) counts.failed += 1;
    if (matchesWorktreeStatus(card, 'done')) counts.done += 1;
  }
  return counts;
}

export function filterWorktreeCards(
  cards: WorktreeCardData[],
  opts: { status: WorktreeStatusFilter; query: string }
): WorktreeCardData[] {
  const query = opts.query.trim().toLowerCase();
  return cards.filter((card) => {
    if (!matchesWorktreeStatus(card, opts.status)) return false;
    if (!query) return true;
    const fields = [
      card.title,
      card.branch,
      card.agentName,
      card.agentKind,
      card.model,
      STATUS_LABELS[card.status]
    ];
    return fields.some((value) => typeof value === 'string' && value.toLowerCase().includes(query));
  });
}

export function formatReclaimableBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const text = value >= 100 ? `${Math.round(value)}` : value.toFixed(1);
  return `${text} ${units[unitIndex]}`;
}

export function formatWorktreeTime(iso?: string, now: number = Date.now()): string {
  if (typeof iso !== 'string' || !iso.trim()) return '';
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return '';
  const diff = Math.max(0, now - timestamp);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return '刚刚';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  return `${Math.floor(diff / day)} 天前`;
}
