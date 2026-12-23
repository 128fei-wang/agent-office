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
import { Modal } from '../modal/Modal';
import { isEditableTarget } from '../shell/shortcuts';
import { WorktreeCard } from './WorktreeCard';
import {
  WORKTREE_SORT_OPTIONS,
  WORKTREE_STATUS_FILTERS,
  countWorktreeStatuses,
  filterWorktreeCards,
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

export interface WorktreeBoardProps {
  open: boolean;
  onClose: () => void;
  active?: boolean;
  workspaces?: WorktreeWorkspaceOption[];
  loadCards: (workspaceId: string) => Promise<WorktreeCardData[]>;
  onOpenCard?: (card: WorktreeCardData) => void;
  onOpenDiff?: (card: WorktreeCardData) => void;
  onOpenDelivery?: (codeRunId: string) => void;
  onOpenRace?: () => void;
  pollMs?: number;
  refreshKey?: number;
}

const EMPTY_WORKSPACES: WorktreeWorkspaceOption[] = [];

function isDocumentHidden(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(document.hidden) || document.visibilityState === 'hidden';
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
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');

  const boardRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);
  const loadCardsRef = useRef(loadCards);
  const filterRef = useRef(workspaceFilter);
  const openRef = useRef(open);
  const inFlightRef = useRef(false);
  const initialDoneRef = useRef(false);
  const seqRef = useRef(0);
  const refreshKeyRef = useRef(refreshKey);

  loadCardsRef.current = loadCards;
  openRef.current = open;

  useEffect(() => {
    saveWorktreeFilterState({ status: statusFilter, query: searchQuery, sort: sortMode });
  }, [statusFilter, searchQuery, sortMode]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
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
        setCards(Array.isArray(result) ? result : []);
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
      inFlightRef.current = false;
      initialDoneRef.current = false;
      setLoading(false);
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
      setWorkspaceFilter(next);
      setCards([]);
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
  const summary = `${cards.length} 个工作树${reviewCount > 0 ? ` · ${reviewCount} 个待验收` : ''}`;
  const showInitialLoading = !loaded && !error;
  const showEmpty = !showInitialLoading && !error && cards.length === 0;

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
