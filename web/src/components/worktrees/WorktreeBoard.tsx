import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import type { WorktreeCleanupRequest, WorktreeCleanupResponse } from '../../api/types';
import { errorMessage, statusLabel } from '../../utils/format';
import { Modal } from '../modal/Modal';
import { isEditableTarget } from '../shell/shortcuts';
import { WorktreeCard } from './WorktreeCard';
import {
  WORKTREE_SORT_OPTIONS,
  WORKTREE_STATUS_FILTERS,
  countWorktreeStatuses,
  filterWorktreeCards,
  formatReclaimableBytes,
  groupCardsByWorkspace,
  loadWorktreeFilterState,
  saveWorktreeFilterState,
  sortWorktreeCards,
  type WorktreeCardData,
  type WorktreeSortMode,
  type WorktreeStatusFilter,
  type WorktreeWorkspaceOption
} from './worktreeUtils';
import './worktrees.css';

export type WorktreeCardsResult =
  WorktreeCardData[] | { cards: WorktreeCardData[]; total?: number };

export interface WorktreeBoardProps {
  open: boolean;
  onClose: () => void;
  active?: boolean;
  workspaces?: WorktreeWorkspaceOption[];
  loadCards: (workspaceId: string) => Promise<WorktreeCardsResult>;
  onOpenCard?: (card: WorktreeCardData) => void;
  onOpenDiff?: (card: WorktreeCardData) => void;
  onOpenDelivery?: (codeRunId: string) => void;
  onOpenRace?: () => void;
  cleanupWorktrees?: (body: WorktreeCleanupRequest) => Promise<WorktreeCleanupResponse>;
  pollMs?: number;
  refreshKey?: number;
}

type CleanupPhase = 'idle' | 'previewing' | 'confirm' | 'running' | 'done' | 'error';

const EMPTY_WORKSPACES: WorktreeWorkspaceOption[] = [];

function isDocumentHidden(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.hidden) || document.visibilityState === 'hidden';
}

function cleanupActiveSummary(preview: WorktreeCleanupResponse): string {
  const base = `未结束 ${preview.keptActive} 个`;
  const counts = preview.keptActiveByStatus;
  if (!counts) return base;
  const parts = Object.entries(counts)
    .filter(([, count]) => Number.isFinite(count) && count > 0)
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    })
    .map(([key, count]) => `${statusLabel(key)} ${count}`);
  if (parts.length === 0) return base;
  return `${base}：${parts.join('、')}`;
}

const RETAIN_REASON_LABELS: Record<string, string> = {
  uncommitted_changes: '含未提交改动',
  unmerged_changes: '含未合入提交',
  unmerged_commits: '含未合入提交',
  shared_worktree: '共享工作树',
  folder_project: '文件夹项目',
  worktree_missing: '工作区缺失',
  release_failed: '释放失败',
  branch_retained: '分支保留'
};

const RETAIN_REASON_OTHER_LABEL = '其他原因';

function retainReasonParts(
  worktreeReasons: Record<string, number> | undefined,
  branchReasons: Record<string, number> | undefined
): string[] {
  const merged = new Map<string, number>();
  for (const reasons of [worktreeReasons, branchReasons]) {
    if (!reasons) continue;
    for (const [key, count] of Object.entries(reasons)) {
      if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) continue;
      const label = RETAIN_REASON_LABELS[key] ?? RETAIN_REASON_OTHER_LABEL;
      merged.set(label, (merged.get(label) ?? 0) + count);
    }
  }
  return Array.from(merged.entries())
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    })
    .map(([label, count]) => `${label} ${count}`);
}

function cleanupConfirmMessage(
  preview: WorktreeCleanupResponse,
  workspaceName = ''
): {
  text: string;
  actionable: boolean;
} {
  const prefix = workspaceName ? `工作区「${workspaceName}」 · ` : '';
  const activePart = cleanupActiveSummary(preview);
  const plan = preview.plan;
  if (plan) {
    const release = plan.releaseWorktrees ?? 0;
    const del = plan.deleteBranches ?? 0;
    const unknown = plan.unknown ?? 0;
    const retain = (plan.retainWorktrees ?? 0) + (plan.retainBranches ?? 0);
    const retainParts = retainReasonParts(plan.retainWorktreeReasons, plan.retainBranchReasons);
    const retainDetail = retainParts.length > 0 ? retainParts.join('、') : '';
    const actionable = release + del + unknown > 0;
    if (actionable) {
      const size = formatReclaimableBytes(plan.reclaimableBytes);
      let text = `扫描 ${preview.scanned} 个运行：可释放 ${release} 个工作树${size ? `（约 ${size}）` : ''}、删除 ${del} 个分支`;
      if (unknown > 0) text += `、${unknown} 个待检查`;
      if (retain > 0) {
        text +=
          retainDetail.length > 0
            ? `；另有 ${retain} 个会自动保留：${retainDetail}`
            : `；另有 ${retain} 个含未提交/未合入改动会自动保留`;
      }
      text += `（${activePart}、保留期内 ${preview.keptRecent} 个会跳过）。`;
      return { text: `${prefix}${text}`, actionable: true };
    }
    let text = `扫描 ${preview.scanned} 个运行：没有可释放的工作树或可删除的分支`;
    if (retain > 0) {
      const retainPart =
        retainDetail.length > 0
          ? `${retain} 个会自动保留：${retainDetail}`
          : `${retain} 个含未提交/未合入改动会自动保留`;
      text += `（${retainPart}；${activePart}、保留期内 ${preview.keptRecent} 个会跳过）。`;
    } else {
      text += `（${activePart}、保留期内 ${preview.keptRecent} 个会跳过）。`;
    }
    return { text: `${prefix}${text}`, actionable: false };
  }
  if (preview.eligible > 0) {
    return {
      text: `${prefix}扫描 ${preview.scanned} 个运行：可清理 ${preview.eligible} 个已结束运行的工作树与分支（${activePart}、保留期内 ${preview.keptRecent} 个会跳过）。含未提交改动或未合入提交的会被自动保留。`,
      actionable: true
    };
  }
  return {
    text: `${prefix}扫描 ${preview.scanned} 个运行：没有需要清理的旧工作树或分支（${activePart}、保留期内 ${preview.keptRecent} 个会跳过）。`,
    actionable: false
  };
}

function loadErrorText(err: unknown): string {
  let detail = '';
  if (err instanceof Error) {
    detail = err.message;
  } else if (typeof err === 'string') {
    detail = err;
  } else if (err && typeof err === 'object' && 'message' in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === 'string') detail = message;
  }
  const trimmed = detail.trim();
  return trimmed ? `加载工作树失败：${trimmed}` : '加载工作树失败，请重试';
}

export function WorktreeBoard({
  open,
  onClose,
  active = true,
  workspaces = EMPTY_WORKSPACES,
  loadCards,
  onOpenCard,
  onOpenDiff,
  onOpenDelivery,
  onOpenRace,
  cleanupWorktrees,
  pollMs = 3000,
  refreshKey
}: WorktreeBoardProps): JSX.Element {
  const baseId = useId();
  const titleId = `${baseId}-title`;

  const [initialFilters] = useState(() => loadWorktreeFilterState());
  const [workspaceFilter, setWorkspaceFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<WorktreeStatusFilter>(initialFilters.status);
  const [searchQuery, setSearchQuery] = useState(initialFilters.query);
  const [sortMode, setSortMode] = useState<WorktreeSortMode>(initialFilters.sort);
  const [cards, setCards] = useState<WorktreeCardData[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [cleanupPhase, setCleanupPhase] = useState<CleanupPhase>('idle');
  const [cleanupPreview, setCleanupPreview] = useState<WorktreeCleanupResponse | null>(null);
  const [cleanupResult, setCleanupResult] = useState<WorktreeCleanupResponse | null>(null);
  const [cleanupError, setCleanupError] = useState('');

  const boardRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const loadCardsRef = useRef(loadCards);
  const cleanupWorktreesRef = useRef(cleanupWorktrees);
  const cleanupSeqRef = useRef(0);
  const filterRef = useRef(workspaceFilter);
  const openRef = useRef(open);
  const inFlightRef = useRef(false);
  const initialDoneRef = useRef(false);
  const seqRef = useRef(0);
  const refreshKeyRef = useRef(refreshKey);

  loadCardsRef.current = loadCards;
  cleanupWorktreesRef.current = cleanupWorktrees;
  openRef.current = open;

  useEffect(() => {
    saveWorktreeFilterState({ status: statusFilter, query: searchQuery, sort: sortMode });
  }, [statusFilter, searchQuery, sortMode]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
      cleanupSeqRef.current += 1;
      inFlightRef.current = false;
    };
  }, []);

  const runLoad = useCallback(
    async (targetWorkspaceId: string, supersede = false): Promise<void> => {
      if (inFlightRef.current && !supersede) return;
      const seq = ++seqRef.current;
      inFlightRef.current = true;
      if (mountedRef.current) {
        setLoading(true);
        setError('');
      }
      try {
        const result = await loadCardsRef.current(targetWorkspaceId);
        if (!mountedRef.current || seq !== seqRef.current) return;
        if (Array.isArray(result)) {
          setCards(result);
          setTotal(null);
        } else if (result && Array.isArray(result.cards)) {
          setCards(result.cards);
          setTotal(
            typeof result.total === 'number' && Number.isFinite(result.total) ? result.total : null
          );
        } else {
          setCards([]);
          setTotal(null);
        }
        setLoaded(true);
      } catch (err) {
        if (!mountedRef.current || seq !== seqRef.current) return;
        setError(loadErrorText(err));
      } finally {
        if (seq === seqRef.current) {
          inFlightRef.current = false;
          if (mountedRef.current) setLoading(false);
          initialDoneRef.current = true;
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!open) {
      seqRef.current += 1;
      cleanupSeqRef.current += 1;
      inFlightRef.current = false;
      initialDoneRef.current = false;
      setLoading(false);
      setCleanupPhase('idle');
      setCleanupPreview(null);
      setCleanupResult(null);
      setCleanupError('');
      return;
    }
    initialDoneRef.current = false;
    void runLoad(filterRef.current, true);
  }, [open, runLoad]);

  useEffect(() => {
    if (refreshKeyRef.current === refreshKey) return;
    refreshKeyRef.current = refreshKey;
    if (!openRef.current) return;
    void runLoad(filterRef.current, true);
  }, [refreshKey, runLoad]);

  useEffect(() => {
    if (!open || !active || !(pollMs > 0)) return;

    let timer: number | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };

    const tick = () => {
      if (!mountedRef.current) return;
      if (isDocumentHidden()) return;
      if (!initialDoneRef.current) return;
      if (inFlightRef.current) return;
      void runLoad(filterRef.current);
    };

    const syncTimer = () => {
      clearTimer();
      if (!mountedRef.current || isDocumentHidden()) return;
      timer = window.setInterval(tick, pollMs);
    };

    syncTimer();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', syncTimer);
    }
    return () => {
      clearTimer();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', syncTimer);
      }
    };
  }, [open, active, pollMs, runLoad]);

  const handleFilterChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      const next = event.target.value;
      filterRef.current = next;
      cleanupSeqRef.current += 1;
      setCleanupPhase('idle');
      setCleanupPreview(null);
      setCleanupResult(null);
      setCleanupError('');
      setWorkspaceFilter(next);
      setCards([]);
      setTotal(null);
      setLoaded(false);
      setError('');
      initialDoneRef.current = false;
      void runLoad(next, true);
    },
    [runLoad]
  );

  const handleRefresh = useCallback(() => {
    void runLoad(filterRef.current);
  }, [runLoad]);

  const handleRetry = useCallback(() => {
    void runLoad(filterRef.current, true);
  }, [runLoad]);

  const handleCleanupOpen = useCallback(async () => {
    const cleanup = cleanupWorktreesRef.current;
    if (!cleanup) return;
    const seq = ++cleanupSeqRef.current;
    setCleanupPhase('previewing');
    setCleanupPreview(null);
    setCleanupResult(null);
    setCleanupError('');
    try {
      const ws = filterRef.current;
      const preview = await cleanup(ws ? { dryRun: true, workspaceId: ws } : { dryRun: true });
      if (!mountedRef.current || seq !== cleanupSeqRef.current) return;
      setCleanupPreview(preview);
      setCleanupPhase('confirm');
    } catch (err) {
      if (!mountedRef.current || seq !== cleanupSeqRef.current) return;
      setCleanupError(errorMessage(err));
      setCleanupPhase('error');
    }
  }, []);

  const handleCleanupCancel = useCallback(() => {
    cleanupSeqRef.current += 1;
    setCleanupPhase('idle');
    setCleanupPreview(null);
    setCleanupError('');
  }, []);

  const handleCleanupConfirm = useCallback(async () => {
    const cleanup = cleanupWorktreesRef.current;
    if (!cleanup) return;
    const seq = ++cleanupSeqRef.current;
    setCleanupPhase('running');
    setCleanupError('');
    try {
      const ws = filterRef.current;
      const result = await cleanup(ws ? { dryRun: false, workspaceId: ws } : { dryRun: false });
      if (!mountedRef.current || seq !== cleanupSeqRef.current) return;
      setCleanupResult(result);
      setCleanupPreview(null);
      setCleanupPhase('done');
      void runLoad(filterRef.current, true);
    } catch (err) {
      if (!mountedRef.current || seq !== cleanupSeqRef.current) return;
      setCleanupError(errorMessage(err));
      setCleanupPhase('error');
    }
  }, [runLoad]);

  const handleCleanupDismiss = useCallback(() => {
    cleanupSeqRef.current += 1;
    setCleanupPhase('idle');
    setCleanupPreview(null);
    setCleanupResult(null);
    setCleanupError('');
  }, []);

  const handleSearchChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    setSearchQuery(event.target.value);
  }, []);

  const handleSortChange = useCallback((event: ChangeEvent<HTMLSelectElement>) => {
    const next = event.target.value;
    const matched = WORKTREE_SORT_OPTIONS.find((option) => option.id === next);
    if (matched) setSortMode(matched.id);
  }, []);

  const clearFilters = useCallback(() => {
    setStatusFilter('all');
    setSearchQuery('');
  }, []);

  const handleBoardKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    // 弹层打开时初始焦点落在工作区下拉（select）。j/k 仍应进入卡片导航；
    // 方向键 / Home / End 留给 select 自身（isEditableTarget 对 select 返回 true）。
    const targetTag = String((event.target as HTMLElement | null)?.tagName || '').toLowerCase();
    const letterNav =
      event.key === 'j' || event.key === 'J' || event.key === 'k' || event.key === 'K';
    if (isEditableTarget(event.target) && !(targetTag === 'select' && letterNav)) return;

    let mode: 'next' | 'prev' | 'first' | 'last' | null = null;
    switch (event.key) {
      case 'j':
      case 'J':
      case 'ArrowDown':
        mode = 'next';
        break;
      case 'k':
      case 'K':
      case 'ArrowUp':
        mode = 'prev';
        break;
      case 'Home':
        mode = 'first';
        break;
      case 'End':
        mode = 'last';
        break;
      default:
        return;
    }

    const buttons = Array.from(
      boardRef.current?.querySelectorAll<HTMLButtonElement>(
        '[data-testid^="worktree-card-open-"]'
      ) ?? []
    ).filter((el) => !el.disabled && el.isConnected);
    if (buttons.length === 0) return;

    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let targetIndex: number;
    if (mode === 'first') {
      targetIndex = 0;
    } else if (mode === 'last') {
      targetIndex = buttons.length - 1;
    } else if (mode === 'next') {
      targetIndex = current < 0 ? 0 : Math.min(buttons.length - 1, current + 1);
    } else {
      targetIndex = current < 0 ? buttons.length - 1 : Math.max(0, current - 1);
    }

    const target = buttons[targetIndex];
    if (!target) return;
    event.preventDefault();
    target.focus();
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'nearest' });
    }
  }, []);

  const statusCounts = useMemo(() => countWorktreeStatuses(cards), [cards]);
  const visibleCards = useMemo(
    () =>
      sortWorktreeCards(
        filterWorktreeCards(cards, { status: statusFilter, query: searchQuery }),
        sortMode
      ),
    [cards, statusFilter, searchQuery, sortMode]
  );
  const hasActiveFilters = statusFilter !== 'all' || searchQuery.trim() !== '';
  const groups = useMemo(
    () => groupCardsByWorkspace(visibleCards, workspaces, { preserveOrder: true }),
    [visibleCards, workspaces]
  );
  const reviewCount = statusCounts.review;
  const summary =
    total !== null && total > cards.length
      ? `${cards.length} / ${total} 个工作树${reviewCount > 0 ? ` · ${reviewCount} 个待验收` : ''}（仅显示前 ${cards.length} 个）`
      : `${cards.length} 个工作树${reviewCount > 0 ? ` · ${reviewCount} 个待验收` : ''}`;
  const cleanupWorkspaceName = workspaceFilter
    ? workspaces.find((w) => w.id === workspaceFilter)?.name || workspaceFilter
    : '';
  const cleanupResultWorkspaceName = cleanupResult?.workspaceId
    ? workspaces.find((w) => w.id === cleanupResult.workspaceId)?.name || cleanupResult.workspaceId
    : '';
  const cleanupConfirm =
    cleanupPhase === 'confirm' && cleanupPreview
      ? cleanupConfirmMessage(cleanupPreview, cleanupWorkspaceName)
      : null;
  const showInitialLoading = !loaded && !error;
  const showEmpty = !showInitialLoading && !error && cards.length === 0;
  const cleanupBusy = cleanupPhase === 'previewing' || cleanupPhase === 'running';

  return (
    <Modal
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      dialogClassName="ao-worktree-dialog"
      overlayClassName="ao-worktree-overlay"
      ariaBusy={loading || undefined}
      testId="worktree-board"
      overlayTestId="worktree-overlay"
    >
      <div
        className="ao-worktree-board"
        data-testid="worktree-board-body"
        ref={boardRef}
        onKeyDown={handleBoardKeyDown}
      >
        <header className="ao-worktree-header">
          <div className="ao-worktree-header__copy">
            <span className="ao-worktree-eyebrow">WORKTREE BOARD · 工作树看板</span>
            <h2 id={titleId} className="ao-worktree-title">
              工作树
            </h2>
            <p className="ao-worktree-summary" data-testid="worktree-summary">
              {summary}
            </p>
          </div>
          <div className="ao-worktree-controls">
            <select
              className="ao-worktree-filter"
              data-testid="worktree-workspace-filter"
              aria-label="按工作区筛选"
              value={workspaceFilter}
              onChange={handleFilterChange}
            >
              <option value="">全部工作区</option>
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name || workspace.id}
                </option>
              ))}
            </select>
            {onOpenRace ? (
              <button
                type="button"
                className="ao-worktree-button is-primary"
                data-testid="worktree-race-open"
                onClick={onOpenRace}
              >
                发起竞速
              </button>
            ) : null}
            <button
              type="button"
              className="ao-worktree-button"
              data-testid="worktree-refresh"
              disabled={loading}
              aria-busy={loading || undefined}
              onClick={handleRefresh}
            >
              刷新
            </button>
            {cleanupWorktrees ? (
              <button
                type="button"
                className="ao-worktree-button is-quiet"
                data-testid="worktree-cleanup-open"
                title="清理已结束的旧工作树与分支（未提交/未合入的会自动保留）"
                disabled={cleanupBusy}
                aria-busy={cleanupBusy || undefined}
                onClick={() => {
                  void handleCleanupOpen();
                }}
              >
                清理旧工作树
              </button>
            ) : null}
            <button
              type="button"
              className="ao-worktree-button is-quiet"
              data-testid="worktree-close"
              aria-label="关闭工作树"
              title="关闭工作树"
              onClick={onClose}
            >
              关闭
            </button>
          </div>
        </header>

        <div className="ao-worktree-body">
          {cleanupPhase === 'previewing' || cleanupPhase === 'running' ? (
            <div
              className="ao-worktree-cleanup is-busy"
              data-testid="worktree-cleanup-busy"
              role="status"
              aria-busy="true"
            >
              <span className="ao-worktree-spinner" aria-hidden="true" />
              <span className="ao-worktree-cleanup__text">
                {cleanupPhase === 'previewing' ? '正在扫描可清理的旧工作树…' : '正在清理旧工作树…'}
              </span>
            </div>
          ) : null}
          {cleanupConfirm ? (
            <div className="ao-worktree-cleanup" data-testid="worktree-cleanup-panel">
              <p className="ao-worktree-cleanup__text">{cleanupConfirm.text}</p>
              <div className="ao-worktree-cleanup__actions">
                <button
                  type="button"
                  className="ao-worktree-button"
                  data-testid="worktree-cleanup-cancel"
                  disabled={cleanupBusy}
                  onClick={handleCleanupCancel}
                >
                  {cleanupConfirm.actionable ? '取消' : '关闭'}
                </button>
                {cleanupConfirm.actionable ? (
                  <button
                    type="button"
                    className="ao-worktree-button is-primary"
                    data-testid="worktree-cleanup-confirm"
                    disabled={cleanupBusy}
                    onClick={() => {
                      void handleCleanupConfirm();
                    }}
                  >
                    确认清理
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          {cleanupPhase === 'done' && cleanupResult ? (
            <div
              className="ao-worktree-cleanup is-result"
              data-testid="worktree-cleanup-result"
              role="status"
            >
              <p className="ao-worktree-cleanup__text">
                {cleanupResultWorkspaceName ? `工作区「${cleanupResultWorkspaceName}」 · ` : ''}
                已释放 {cleanupResult.released} 个工作树（原本已释放 {cleanupResult.alreadyReleased}
                ），保留 {cleanupResult.retained} 个；删除分支 {cleanupResult.branchesDeleted}{' '}
                个，保留分支 {cleanupResult.branchesRetained} 个；错误 {cleanupResult.errors} 个。
              </p>
              <div className="ao-worktree-cleanup__actions">
                <button
                  type="button"
                  className="ao-worktree-button"
                  data-testid="worktree-cleanup-dismiss"
                  onClick={handleCleanupDismiss}
                >
                  知道了
                </button>
              </div>
            </div>
          ) : null}
          {cleanupPhase === 'error' ? (
            <div
              className="ao-worktree-cleanup is-error"
              data-testid="worktree-cleanup-error"
              role="alert"
            >
              <span className="ao-worktree-cleanup__text">{cleanupError}</span>
              <div className="ao-worktree-cleanup__actions">
                <button
                  type="button"
                  className="ao-worktree-button"
                  data-testid="worktree-cleanup-dismiss"
                  onClick={handleCleanupDismiss}
                >
                  知道了
                </button>
              </div>
            </div>
          ) : null}
          <div className="ao-worktree-filter-bar" data-testid="worktree-filter-bar">
            <div className="ao-worktree-status-chips" data-testid="worktree-status-chips">
              {WORKTREE_STATUS_FILTERS.map((filter) => {
                const active = statusFilter === filter.id;
                return (
                  <button
                    key={filter.id}
                    type="button"
                    aria-pressed={active}
                    data-testid={`worktree-status-chip-${filter.id}`}
                    className={active ? 'ao-worktree-chip is-active' : 'ao-worktree-chip'}
                    onClick={() => setStatusFilter(filter.id)}
                  >
                    {filter.label} {statusCounts[filter.id]}
                  </button>
                );
              })}
            </div>
            <input
              type="search"
              className="ao-worktree-search"
              data-testid="worktree-search"
              aria-label="搜索工作树"
              placeholder="搜索标题、分支或 Agent"
              value={searchQuery}
              onChange={handleSearchChange}
            />
            <label className="ao-worktree-sort">
              <span className="ao-worktree-sort__label">排序</span>
              <select
                className="ao-worktree-sort__select"
                data-testid="worktree-sort"
                aria-label="排序方式"
                value={sortMode}
                onChange={handleSortChange}
              >
                {WORKTREE_SORT_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            {hasActiveFilters ? (
              <button
                type="button"
                className="ao-worktree-button is-quiet"
                data-testid="worktree-clear-filters"
                onClick={clearFilters}
              >
                清除筛选
              </button>
            ) : null}
            {hasActiveFilters && cards.length > visibleCards.length ? (
              <span className="ao-worktree-filter-count" data-testid="worktree-filter-count">
                显示 {visibleCards.length} / {cards.length} 个
              </span>
            ) : null}
          </div>

          {error ? (
            <div className="ao-worktree-error" role="alert" data-testid="worktree-error">
              <span className="ao-worktree-error__text">{error}</span>
              <button
                type="button"
                className="ao-worktree-button"
                data-testid="worktree-retry"
                disabled={loading}
                onClick={handleRetry}
              >
                重试
              </button>
            </div>
          ) : null}

          {showInitialLoading ? (
            <div
              className="ao-worktree-loading"
              data-testid="worktree-loading"
              role="status"
              aria-busy="true"
            >
              <span className="ao-worktree-spinner" aria-hidden="true" />
              <p>正在加载工作树…</p>
            </div>
          ) : cards.length > 0 ? (
            visibleCards.length > 0 ? (
              <div className="ao-worktree-groups">
                {groups.map((group) => (
                  <section
                    key={group.workspaceId}
                    className="ao-worktree-group"
                    data-testid={`worktree-group-${group.workspaceId}`}
                  >
                    <div className="ao-worktree-group-head">
                      <h3 className="ao-worktree-group-title">
                        {group.workspaceName || group.workspaceId || '未命名工作区'}
                      </h3>
                      <span className="ao-worktree-group-count">{group.cards.length} 个</span>
                    </div>
                    <div className="ao-worktree-grid">
                      {group.cards.map((card) => (
                        <WorktreeCard
                          key={card.id}
                          card={card}
                          onOpen={onOpenCard}
                          onOpenDiff={onOpenDiff}
                          onOpenDelivery={onOpenDelivery}
                        />
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            ) : (
              <div className="ao-worktree-empty" data-testid="worktree-filter-empty">
                <span className="ao-worktree-empty__glyph" aria-hidden="true">
                  ⌕
                </span>
                <strong>没有符合筛选条件的工作树</strong>
                <p>试试更换关键词，或切换到其他状态筛选。</p>
                <button
                  type="button"
                  className="ao-worktree-button"
                  data-testid="worktree-filter-empty-clear"
                  onClick={clearFilters}
                >
                  清除筛选
                </button>
              </div>
            )
          ) : showEmpty ? (
            <div className="ao-worktree-empty" data-testid="worktree-empty">
              <span className="ao-worktree-empty__glyph" aria-hidden="true">
                ◇
              </span>
              <strong>还没有工作树</strong>
              <p>点击「发起竞速」让多个 Agent 同题竞速，或到主会话派 Worker。</p>
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
