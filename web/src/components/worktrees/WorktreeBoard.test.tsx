import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorktreeCleanupPlan, WorktreeCleanupResponse } from '../../api/types';
import { WorktreeBoard } from './WorktreeBoard';
import {
  WORKTREE_FILTER_STORAGE_KEY,
  formatReclaimableBytes,
  type WorktreeCardData
} from './worktreeUtils';

function makeCard(overrides: Partial<WorktreeCardData> = {}): WorktreeCardData {
  return {
    id: 'card-1',
    codeRunId: 'cr-1',
    workspaceId: 'ws-1',
    workspaceName: '工作区一',
    title: '任务',
    status: 'working',
    ...overrides
  };
}

function makeCleanupResponse(
  overrides: Partial<WorktreeCleanupResponse> = {}
): WorktreeCleanupResponse {
  return {
    ok: true,
    dryRun: true,
    keepDays: 0,
    scanned: 7,
    eligible: 4,
    keptActive: 2,
    keptRecent: 1,
    byStatus: { done: 3, failed: 1 },
    released: 0,
    alreadyReleased: 0,
    retained: 0,
    retainReasons: {},
    branchesDeleted: 0,
    branchesRetained: 0,
    branchesAbsent: 0,
    branchRetainReasons: {},
    errors: 0,
    errorSamples: [],
    ...overrides
  };
}

function makeCleanupPlan(overrides: Partial<WorktreeCleanupPlan> = {}): WorktreeCleanupPlan {
  return {
    inspected: 0,
    unknown: 0,
    releaseWorktrees: 0,
    alreadyReleasedWorktrees: 0,
    retainWorktrees: 0,
    retainWorktreeReasons: {},
    deleteBranches: 0,
    retainBranches: 0,
    retainBranchReasons: {},
    absentBranches: 0,
    ...overrides
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushPromises(turns = 8): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function setDocumentVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state
  });
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    value: state === 'hidden'
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

function ensureLocalStorage(): Storage {
  let existing: Storage | undefined;
  try {
    existing = window.localStorage;
  } catch {
    existing = undefined;
  }
  if (existing) return existing;

  const store = new Map<string, string>();
  const fallback: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    writable: true,
    value: fallback
  });
  return fallback;
}

function readStoredFilters(): unknown {
  const raw = ensureLocalStorage().getItem(WORKTREE_FILTER_STORAGE_KEY);
  return raw === null ? null : JSON.parse(raw);
}

function renderedCardIds(): string[] {
  return Array.from(document.querySelectorAll('.ao-worktree-card')).map((element) =>
    (element.getAttribute('data-testid') || '').replace(/^worktree-card-/, '')
  );
}

beforeEach(() => {
  ensureLocalStorage().clear();
  setDocumentVisibility('visible');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  setDocumentVisibility('visible');
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('WorktreeBoard', () => {
  it('open=false 时不渲染也不加载', () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    render(<WorktreeBoard open={false} onClose={vi.fn()} loadCards={loadCards} />);
    expect(screen.queryByTestId('worktree-board')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-overlay')).not.toBeInTheDocument();
    expect(loadCards).not.toHaveBeenCalled();
  });

  it('首次加载显示 loading，完成后按工作区分组渲染、排序并透传回调', async () => {
    const pending = deferred<WorktreeCardData[]>();
    const loadCards = vi.fn().mockReturnValue(pending.promise);
    const workspaces = [
      { id: 'ws-2', name: '工作区二' },
      { id: 'ws-1', name: '工作区一' }
    ];
    const cards: WorktreeCardData[] = [
      makeCard({
        id: 'idle-1',
        workspaceId: 'ws-1',
        title: '空闲任务',
        status: 'idle',
        updatedAt: '2026-12-20T01:00:00Z'
      }),
      makeCard({
        id: 'review-1',
        workspaceId: 'ws-1',
        title: '待验收任务',
        status: 'review',
        updatedAt: '2026-12-20T02:00:00Z'
      }),
      makeCard({
        id: 'working-1',
        workspaceId: 'ws-2',
        title: '进行中任务',
        status: 'working',
        updatedAt: '2026-12-20T03:00:00Z'
      })
    ];
    const onOpenCard = vi.fn();
    const onOpenDiff = vi.fn();
    const onOpenDelivery = vi.fn();
    const onClose = vi.fn();
    render(
      <WorktreeBoard
        open
        onClose={onClose}
        workspaces={workspaces}
        loadCards={loadCards}
        onOpenCard={onOpenCard}
        onOpenDiff={onOpenDiff}
        onOpenDelivery={onOpenDelivery}
        onOpenRace={vi.fn()}
        pollMs={60000}
      />
    );

    expect(screen.getByRole('dialog', { name: '工作树' })).toBe(
      screen.getByTestId('worktree-board')
    );
    expect(screen.getByTestId('worktree-loading')).toHaveTextContent('正在加载工作树…');
    expect(loadCards).toHaveBeenCalledTimes(1);
    expect(loadCards).toHaveBeenCalledWith('');

    await act(async () => {
      pending.resolve(cards);
      await flushPromises();
    });

    expect(screen.queryByTestId('worktree-loading')).not.toBeInTheDocument();
    expect(screen.getByTestId('worktree-summary')).toHaveTextContent('3 个工作树 · 1 个待验收');
    expect(screen.getByTestId('worktree-board')).toHaveTextContent('工作树');

    const group2 = screen.getByTestId('worktree-group-ws-2');
    const group1 = screen.getByTestId('worktree-group-ws-1');
    expect(group2).toHaveTextContent('工作区二');
    expect(group2).toHaveTextContent('1 个');
    expect(group1).toHaveTextContent('工作区一');
    expect(group1).toHaveTextContent('2 个');
    expect(group2.compareDocumentPosition(group1) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const group1Text = group1.textContent || '';
    expect(group1Text.indexOf('待验收任务')).toBeLessThan(group1Text.indexOf('空闲任务'));

    fireEvent.click(screen.getByTestId('worktree-card-open-review-1'));
    expect(onOpenCard).toHaveBeenCalledTimes(1);
    expect(onOpenCard).toHaveBeenCalledWith(cards[1]);

    fireEvent.click(screen.getByTestId('worktree-card-diff-review-1'));
    expect(onOpenDiff).toHaveBeenCalledTimes(1);
    expect(onOpenDiff).toHaveBeenCalledWith(cards[1]);
    expect(onOpenCard).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('worktree-card-delivery-review-1'));
    expect(onOpenDelivery).toHaveBeenCalledTimes(1);
    expect(onOpenDelivery).toHaveBeenCalledWith('cr-1');
    expect(onOpenCard).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '关闭工作树' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('每 3s 轮询当前筛选，请求进行中不重复发，卸载后清理', async () => {
    vi.useFakeTimers();
    const first = [makeCard({ id: 'poll-1', title: '旧标题' })];
    const second = [makeCard({ id: 'poll-1', title: '新标题' })];
    const pending = deferred<WorktreeCardData[]>();
    const loadCards = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(second);

    const view = render(
      <WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={3000} />
    );
    await act(async () => {
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('worktree-card-poll-1')).toHaveTextContent('旧标题');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(2);

    await act(async () => {
      pending.resolve(second);
      await flushPromises();
    });
    expect(screen.getByTestId('worktree-card-poll-1')).toHaveTextContent('新标题');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(3);
    expect(loadCards).toHaveBeenLastCalledWith('');

    view.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(3);
  });

  it('active=false 暂停轮询，恢复后继续；open=false 停止轮询', async () => {
    vi.useFakeTimers();
    const loadCards = vi.fn().mockResolvedValue([makeCard({ id: 'pause-1' })]);
    const onClose = vi.fn();
    const view = render(
      <WorktreeBoard open onClose={onClose} loadCards={loadCards} pollMs={3000} active={false} />
    );
    await act(async () => {
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(1);

    view.rerender(
      <WorktreeBoard open onClose={onClose} loadCards={loadCards} pollMs={3000} active />
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(2);

    view.rerender(
      <WorktreeBoard open={false} onClose={onClose} loadCards={loadCards} pollMs={3000} active />
    );
    expect(screen.queryByTestId('worktree-board')).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(2);
  });

  it('页面隐藏时暂停轮询，恢复可见后继续', async () => {
    vi.useFakeTimers();
    const loadCards = vi.fn().mockResolvedValue([makeCard({ id: 'vis-1' })]);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={3000} />);
    await act(async () => {
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(1);

    act(() => {
      setDocumentVisibility('hidden');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(1);

    act(() => {
      setDocumentVisibility('visible');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2999);
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(2);
  });

  it('首次加载完成前不发轮询', async () => {
    vi.useFakeTimers();
    const pending = deferred<WorktreeCardData[]>();
    const loadCards = vi.fn().mockReturnValue(pending.promise);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={3000} />);
    expect(loadCards).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve([makeCard({ id: 'initial-done' })]);
      await flushPromises();
    });
    expect(screen.getByTestId('worktree-card-initial-done')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(2);
  });

  it('无数据时显示空态', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });
    const empty = screen.getByTestId('worktree-empty');
    expect(empty).toHaveTextContent('还没有工作树');
    expect(empty).toHaveTextContent('发起竞速');
    expect(empty).toHaveTextContent('主会话派 Worker');
    expect(screen.getByTestId('worktree-summary')).toHaveTextContent('0 个工作树');
    expect(screen.queryByTestId('worktree-loading')).not.toBeInTheDocument();
  });

  it('首次加载失败展示错误与重试，重试成功后恢复', async () => {
    const card = makeCard({ id: 'retry-1', title: '重试后的任务' });
    const loadCards = vi
      .fn()
      .mockRejectedValueOnce(new Error('网络暂不可用'))
      .mockResolvedValueOnce([card]);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });
    const error = screen.getByTestId('worktree-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('网络暂不可用');
    expect(screen.queryByTestId('worktree-empty')).not.toBeInTheDocument();
    expect(screen.getByTestId('worktree-retry')).toHaveTextContent('重试');

    fireEvent.click(screen.getByTestId('worktree-retry'));
    expect(loadCards).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('worktree-loading')).toHaveTextContent('正在加载工作树…');
    await act(async () => {
      await flushPromises();
    });
    expect(screen.queryByTestId('worktree-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('worktree-card-retry-1')).toHaveTextContent('重试后的任务');
  });

  it('刷新失败时保留已有卡片并展示错误条', async () => {
    const card = makeCard({ id: 'keep-1', title: '保留的任务' });
    const loadCards = vi
      .fn()
      .mockResolvedValueOnce([card])
      .mockRejectedValueOnce(new Error('刷新失败'));
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });
    expect(screen.getByTestId('worktree-card-keep-1')).toHaveTextContent('保留的任务');

    fireEvent.click(screen.getByTestId('worktree-refresh'));
    await act(async () => {
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('worktree-error')).toHaveTextContent('刷新失败');
    expect(screen.getByTestId('worktree-card-keep-1')).toHaveTextContent('保留的任务');
  });

  it('切换工作区筛选后以 workspaceId 重新加载，轮询沿用当前筛选', async () => {
    vi.useFakeTimers();
    const ws1Card = makeCard({ id: 'ws1-card', workspaceId: 'ws-1', title: '工作区一任务' });
    const ws2Card = makeCard({ id: 'ws2-card', workspaceId: 'ws-2', title: '工作区二任务' });
    const allCards = [ws1Card, ws2Card];
    const loadCards = vi.fn(async (workspaceId: string) =>
      workspaceId === 'ws-1' ? [ws1Card] : allCards
    );
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        workspaces={[
          { id: 'ws-1', name: '工作区一' },
          { id: 'ws-2', name: '工作区二' }
        ]}
        loadCards={loadCards}
        pollMs={3000}
      />
    );
    await act(async () => {
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledWith('');
    expect(screen.getByTestId('worktree-card-ws1-card')).toBeInTheDocument();
    expect(screen.getByTestId('worktree-card-ws2-card')).toBeInTheDocument();

    const filter = screen.getByTestId('worktree-workspace-filter');
    expect(filter.querySelectorAll('option')).toHaveLength(3);
    expect(filter).toHaveTextContent('全部工作区');

    fireEvent.change(filter, { target: { value: 'ws-1' } });
    await act(async () => {
      await flushPromises();
    });
    expect(loadCards).toHaveBeenLastCalledWith('ws-1');
    expect(loadCards).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('worktree-card-ws1-card')).toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-ws2-card')).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(3);
    expect(loadCards).toHaveBeenLastCalledWith('ws-1');
  });

  it('refreshKey 变化时立即刷新', async () => {
    const loadCards = vi.fn().mockResolvedValue([makeCard({ id: 'rk-1' })]);
    const onClose = vi.fn();
    const view = render(
      <WorktreeBoard open onClose={onClose} loadCards={loadCards} pollMs={60000} refreshKey={0} />
    );
    await act(async () => {
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(1);

    view.rerender(
      <WorktreeBoard open onClose={onClose} loadCards={loadCards} pollMs={60000} refreshKey={1} />
    );
    await act(async () => {
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(2);
  });

  it('refreshKey 变化但面板关闭时不加载', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const onClose = vi.fn();
    const view = render(
      <WorktreeBoard
        open={false}
        onClose={onClose}
        loadCards={loadCards}
        pollMs={60000}
        refreshKey={0}
      />
    );
    view.rerender(
      <WorktreeBoard
        open={false}
        onClose={onClose}
        loadCards={loadCards}
        pollMs={60000}
        refreshKey={1}
      />
    );
    await act(async () => {
      await flushPromises();
    });
    expect(loadCards).not.toHaveBeenCalled();
  });

  it('提供 onOpenRace 时显示发起竞速按钮并回调', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const onOpenRace = vi.fn();
    const onClose = vi.fn();
    const view = render(
      <WorktreeBoard
        open
        onClose={onClose}
        loadCards={loadCards}
        onOpenRace={onOpenRace}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });
    const button = screen.getByTestId('worktree-race-open');
    expect(button).toHaveTextContent('发起竞速');
    fireEvent.click(button);
    expect(onOpenRace).toHaveBeenCalledTimes(1);

    view.rerender(<WorktreeBoard open onClose={onClose} loadCards={loadCards} pollMs={60000} />);
    expect(screen.queryByTestId('worktree-race-open')).not.toBeInTheDocument();
  });

  it('状态 chips 渲染数量并仅显示对应状态卡片', async () => {
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'c-review-1', title: '待验收一', status: 'review' }),
      makeCard({ id: 'c-review-2', title: '待验收二', status: 'review' }),
      makeCard({ id: 'c-working', title: '进行中', status: 'working' }),
      makeCard({ id: 'c-blocked', title: '需处理', status: 'blocked' }),
      makeCard({ id: 'c-idle', title: '空闲', status: 'idle' }),
      makeCard({ id: 'c-failed', title: '失败任务', status: 'failed' }),
      makeCard({ id: 'c-done', title: '已完成任务', status: 'done' })
    ];
    const loadCards = vi.fn().mockResolvedValue(cards);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });

    expect(screen.getByTestId('worktree-filter-bar')).toBeInTheDocument();
    expect(screen.getByTestId('worktree-status-chips')).toBeInTheDocument();
    const all = screen.getByTestId('worktree-status-chip-all');
    expect(all).toHaveTextContent('全部 7');
    expect(all).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('worktree-status-chip-review')).toHaveTextContent('待验收 2');
    expect(screen.getByTestId('worktree-status-chip-working')).toHaveTextContent('进行中 3');
    expect(screen.getByTestId('worktree-status-chip-failed')).toHaveTextContent('失败 1');
    expect(screen.getByTestId('worktree-status-chip-done')).toHaveTextContent('已完成 1');
    expect(screen.queryByTestId('worktree-clear-filters')).not.toBeInTheDocument();
    expect(screen.getByTestId('worktree-summary')).toHaveTextContent('7 个工作树 · 2 个待验收');

    fireEvent.click(screen.getByTestId('worktree-status-chip-review'));
    expect(screen.getByTestId('worktree-status-chip-review')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByTestId('worktree-status-chip-all')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('worktree-card-c-review-1')).toBeInTheDocument();
    expect(screen.getByTestId('worktree-card-c-review-2')).toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-c-working')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-c-failed')).not.toBeInTheDocument();
    expect(screen.getByTestId('worktree-filter-count')).toHaveTextContent('显示 2 / 7 个');
    expect(screen.getByTestId('worktree-clear-filters')).toBeInTheDocument();
    // summary 仍显示总卡片数
    expect(screen.getByTestId('worktree-summary')).toHaveTextContent('7 个工作树 · 2 个待验收');

    fireEvent.click(screen.getByTestId('worktree-status-chip-working'));
    expect(screen.getByTestId('worktree-card-c-working')).toBeInTheDocument();
    expect(screen.getByTestId('worktree-card-c-blocked')).toBeInTheDocument();
    expect(screen.getByTestId('worktree-card-c-idle')).toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-c-review-1')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('worktree-status-chip-failed'));
    expect(screen.getByTestId('worktree-card-c-failed')).toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-c-done')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('worktree-status-chip-done'));
    expect(screen.getByTestId('worktree-card-c-done')).toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-c-working')).not.toBeInTheDocument();
  });

  it('搜索按标题/分支/Agent 大小写不敏感过滤，并与状态筛选叠加', async () => {
    const cards: WorktreeCardData[] = [
      makeCard({
        id: 's-1',
        title: 'Fix Auth Flow',
        branch: 'feat/Login',
        agentName: 'Claude',
        agentKind: 'claude',
        status: 'review'
      }),
      makeCard({
        id: 's-2',
        title: '更新 README',
        branch: 'docs/readme',
        agentName: 'Codex',
        agentKind: 'codex',
        status: 'review'
      }),
      makeCard({
        id: 's-3',
        title: 'Auth tests',
        branch: 'test/auth',
        agentName: 'Codebuddy',
        agentKind: 'workbuddy',
        status: 'failed'
      })
    ];
    const loadCards = vi.fn().mockResolvedValue(cards);
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        workspaces={[{ id: 'ws-1', name: '工作区一' }]}
        loadCards={loadCards}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });

    const search = screen.getByTestId('worktree-search');
    expect(search).toHaveAttribute('type', 'search');
    expect(search).toHaveAttribute('aria-label', '搜索工作树');
    expect(search).toHaveAttribute('placeholder', '搜索标题、分支或 Agent');

    fireEvent.change(search, { target: { value: 'LOGIN' } });
    expect(screen.getByTestId('worktree-card-s-1')).toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-s-2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-s-3')).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'codex' } });
    expect(screen.getByTestId('worktree-card-s-2')).toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-s-1')).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'workbuddy' } });
    expect(screen.getByTestId('worktree-card-s-3')).toBeInTheDocument();

    // 状态 + 查询叠加
    fireEvent.click(screen.getByTestId('worktree-status-chip-review'));
    expect(screen.queryByTestId('worktree-card-s-3')).not.toBeInTheDocument();
    fireEvent.change(search, { target: { value: 'auth' } });
    expect(screen.getByTestId('worktree-card-s-1')).toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-s-2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-s-3')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('worktree-clear-filters'));
    expect(screen.getByTestId('worktree-card-s-1')).toBeInTheDocument();
    expect(screen.getByTestId('worktree-card-s-2')).toBeInTheDocument();
    expect(screen.getByTestId('worktree-card-s-3')).toBeInTheDocument();
    expect(search).toHaveValue('');
    expect(screen.getByTestId('worktree-status-chip-all')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByTestId('worktree-clear-filters')).not.toBeInTheDocument();
  });

  it('无匹配结果时显示筛选空态，点击清除筛选恢复全部；cards=[] 仍是原空态', async () => {
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'f-1', title: 'Alpha 任务', status: 'review' }),
      makeCard({ id: 'f-2', title: 'Beta 任务', status: 'failed' })
    ];
    const loadCards = vi.fn().mockResolvedValue(cards);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });

    fireEvent.click(screen.getByTestId('worktree-status-chip-done'));
    const filterEmpty = screen.getByTestId('worktree-filter-empty');
    expect(filterEmpty).toHaveTextContent('没有符合筛选条件的工作树');
    expect(screen.queryByTestId('worktree-empty')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-f-1')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('worktree-filter-empty-clear'));
    expect(screen.queryByTestId('worktree-filter-empty')).not.toBeInTheDocument();
    expect(screen.getByTestId('worktree-card-f-1')).toBeInTheDocument();
    expect(screen.getByTestId('worktree-card-f-2')).toBeInTheDocument();

    // 搜索无结果同样显示筛选空态
    fireEvent.change(screen.getByTestId('worktree-search'), { target: { value: '不存在' } });
    expect(screen.getByTestId('worktree-filter-empty')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('worktree-filter-empty-clear'));
    expect(screen.getByTestId('worktree-card-f-1')).toBeInTheDocument();

    cleanup();

    const emptyLoad = vi.fn().mockResolvedValue([]);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={emptyLoad} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });
    expect(screen.getByTestId('worktree-empty')).toHaveTextContent('还没有工作树');
    expect(screen.queryByTestId('worktree-filter-empty')).not.toBeInTheDocument();
  });

  it('状态/搜索筛选与工作区下拉叠加生效', async () => {
    const ws1 = [
      makeCard({ id: 'w1-review', workspaceId: 'ws-1', title: 'Auth 待验收', status: 'review' }),
      makeCard({ id: 'w1-failed', workspaceId: 'ws-1', title: 'Auth 失败', status: 'failed' })
    ];
    const ws2 = [
      makeCard({ id: 'w2-review', workspaceId: 'ws-2', title: 'Auth 待验收二', status: 'review' })
    ];
    const loadCards = vi.fn(async (workspaceId: string) =>
      workspaceId === 'ws-1' ? ws1 : [...ws1, ...ws2]
    );
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        workspaces={[
          { id: 'ws-1', name: '工作区一' },
          { id: 'ws-2', name: '工作区二' }
        ]}
        loadCards={loadCards}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });

    fireEvent.click(screen.getByTestId('worktree-status-chip-review'));
    expect(screen.getByTestId('worktree-card-w1-review')).toBeInTheDocument();
    expect(screen.getByTestId('worktree-card-w2-review')).toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-w1-failed')).not.toBeInTheDocument();

    fireEvent.change(screen.getByTestId('worktree-workspace-filter'), {
      target: { value: 'ws-1' }
    });
    await act(async () => {
      await flushPromises();
    });
    expect(loadCards).toHaveBeenLastCalledWith('ws-1');
    expect(screen.getByTestId('worktree-card-w1-review')).toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-w2-review')).not.toBeInTheDocument();
    expect(screen.getByTestId('worktree-status-chip-review')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('挂载时从 localStorage 恢复状态筛选与搜索词，并应用过滤', async () => {
    window.localStorage.setItem(
      WORKTREE_FILTER_STORAGE_KEY,
      JSON.stringify({ status: 'review', query: 'feat' })
    );
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'p-1', title: 'Feat Auth', branch: 'feat/auth', status: 'review' }),
      makeCard({ id: 'p-2', title: 'Feat Docs', branch: 'feat/docs', status: 'review' }),
      makeCard({ id: 'p-3', title: 'Fix Bug', branch: 'fix/bug', status: 'review' }),
      makeCard({ id: 'p-4', title: 'Feat Working', branch: 'feat/working', status: 'working' })
    ];
    const loadCards = vi.fn().mockResolvedValue(cards);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });

    expect(screen.getByTestId('worktree-status-chip-review')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByTestId('worktree-status-chip-all')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('worktree-search')).toHaveValue('feat');
    expect(screen.getByTestId('worktree-card-p-1')).toBeInTheDocument();
    expect(screen.getByTestId('worktree-card-p-2')).toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-p-3')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-p-4')).not.toBeInTheDocument();
    expect(screen.getByTestId('worktree-filter-count')).toHaveTextContent('显示 2 / 4 个');
    expect(screen.getByTestId('worktree-clear-filters')).toBeInTheDocument();
  });

  it('筛选变更写回 localStorage，清除筛选保存默认值', async () => {
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'w-1', title: '待验收任务', status: 'review' }),
      makeCard({ id: 'w-2', title: '失败任务', status: 'failed' })
    ];
    const loadCards = vi.fn().mockResolvedValue(cards);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });
    expect(readStoredFilters()).toEqual({ status: 'all', query: '', sort: 'recent' });

    fireEvent.click(screen.getByTestId('worktree-status-chip-failed'));
    expect(readStoredFilters()).toEqual({ status: 'failed', query: '', sort: 'recent' });

    fireEvent.change(screen.getByTestId('worktree-search'), { target: { value: ' 失败 ' } });
    expect(screen.getByTestId('worktree-search')).toHaveValue(' 失败 ');
    expect(readStoredFilters()).toEqual({ status: 'failed', query: '失败', sort: 'recent' });

    fireEvent.click(screen.getByTestId('worktree-clear-filters'));
    expect(readStoredFilters()).toEqual({ status: 'all', query: '', sort: 'recent' });
    expect(screen.getByTestId('worktree-search')).toHaveValue('');
    expect(screen.getByTestId('worktree-status-chip-all')).toHaveAttribute('aria-pressed', 'true');
  });

  it('localStorage 中为非法 JSON 时以默认筛选正常渲染', async () => {
    window.localStorage.setItem(WORKTREE_FILTER_STORAGE_KEY, '{broken');
    const cards: WorktreeCardData[] = [makeCard({ id: 'bad-1', title: '任务', status: 'review' })];
    const loadCards = vi.fn().mockResolvedValue(cards);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });

    expect(screen.getByTestId('worktree-board')).toBeInTheDocument();
    expect(screen.getByTestId('worktree-status-chip-all')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('worktree-search')).toHaveValue('');
    expect(screen.getByTestId('worktree-card-bad-1')).toBeInTheDocument();
    expect(readStoredFilters()).toEqual({ status: 'all', query: '', sort: 'recent' });
  });

  it('筛选变更不重置已验证的排序，清除筛选保留排序', async () => {
    window.localStorage.setItem(
      WORKTREE_FILTER_STORAGE_KEY,
      JSON.stringify({ status: 'all', query: '', sort: 'title' })
    );
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'k1', title: '乙任务', status: 'review', updatedAt: '2026-12-20T01:00:00Z' }),
      makeCard({ id: 'k2', title: '甲任务', status: 'review', updatedAt: '2026-12-20T02:00:00Z' })
    ];
    const loadCards = vi.fn().mockResolvedValue(cards);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });
    expect(renderedCardIds()).toEqual(['k2', 'k1']);

    fireEvent.click(screen.getByTestId('worktree-status-chip-review'));
    expect(readStoredFilters()).toEqual({ status: 'review', query: '', sort: 'title' });
    fireEvent.click(screen.getByTestId('worktree-clear-filters'));
    expect(readStoredFilters()).toEqual({ status: 'all', query: '', sort: 'title' });
    expect(screen.getByTestId('worktree-sort')).toHaveValue('title');
    expect(renderedCardIds()).toEqual(['k2', 'k1']);
  });

  it('切换排序下拉按最近更新/状态优先/名称重排，并写入 sort 到 localStorage', async () => {
    const cards: WorktreeCardData[] = [
      makeCard({
        id: 'sort-a',
        title: 'Beta 任务',
        status: 'done',
        updatedAt: '2026-12-20T05:00:00Z'
      }),
      makeCard({
        id: 'sort-b',
        title: 'Alpha 10',
        status: 'review',
        updatedAt: '2026-12-20T01:00:00Z'
      }),
      makeCard({
        id: 'sort-c',
        title: 'Alpha 2',
        status: 'working',
        updatedAt: '2026-12-20T03:00:00Z'
      }),
      makeCard({
        id: 'sort-d',
        title: '',
        status: 'review',
        updatedAt: '2026-12-20T02:00:00Z'
      })
    ];
    const loadCards = vi.fn().mockResolvedValue(cards);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });

    const sortSelect = screen.getByTestId('worktree-sort');
    expect(sortSelect).toHaveAttribute('aria-label', '排序方式');
    expect(sortSelect.querySelectorAll('option')).toHaveLength(3);
    expect(sortSelect).toHaveValue('recent');
    expect(renderedCardIds()).toEqual(['sort-a', 'sort-c', 'sort-d', 'sort-b']);
    expect(readStoredFilters()).toEqual({ status: 'all', query: '', sort: 'recent' });

    fireEvent.change(sortSelect, { target: { value: 'status' } });
    expect(sortSelect).toHaveValue('status');
    expect(renderedCardIds()).toEqual(['sort-d', 'sort-b', 'sort-c', 'sort-a']);
    expect(readStoredFilters()).toEqual({ status: 'all', query: '', sort: 'status' });

    fireEvent.change(sortSelect, { target: { value: 'title' } });
    expect(sortSelect).toHaveValue('title');
    expect(renderedCardIds()).toEqual(['sort-c', 'sort-b', 'sort-a', 'sort-d']);
    expect(readStoredFilters()).toEqual({ status: 'all', query: '', sort: 'title' });

    // 排序与状态筛选叠加：先过滤再排序
    fireEvent.click(screen.getByTestId('worktree-status-chip-review'));
    expect(renderedCardIds()).toEqual(['sort-b', 'sort-d']);
    expect(readStoredFilters()).toEqual({ status: 'review', query: '', sort: 'title' });
  });

  it('挂载时从 localStorage 恢复排序 title，初始即名称序', async () => {
    window.localStorage.setItem(
      WORKTREE_FILTER_STORAGE_KEY,
      JSON.stringify({ status: 'all', query: '', sort: 'title' })
    );
    const cards: WorktreeCardData[] = [
      makeCard({
        id: 't-1',
        title: '任务 10',
        status: 'review',
        updatedAt: '2026-12-20T05:00:00Z'
      }),
      makeCard({ id: 't-2', title: '任务 2', status: 'done', updatedAt: '2026-12-20T01:00:00Z' }),
      makeCard({ id: 't-3', title: '', status: 'working', updatedAt: '2026-12-20T03:00:00Z' }),
      makeCard({ id: 't-4', title: '啊任务', status: 'review', updatedAt: '2026-12-20T02:00:00Z' })
    ];
    const loadCards = vi.fn().mockResolvedValue(cards);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });

    expect(screen.getByTestId('worktree-sort')).toHaveValue('title');
    expect(renderedCardIds()).toEqual(['t-4', 't-2', 't-1', 't-3']);
  });

  it('旧存储无 sort 字段时回退最近更新，并写回 sort', async () => {
    window.localStorage.setItem(
      WORKTREE_FILTER_STORAGE_KEY,
      JSON.stringify({ status: 'all', query: '' })
    );
    const cards: WorktreeCardData[] = [
      makeCard({ id: 'o-1', title: '旧卡', status: 'review', updatedAt: '2026-12-20T01:00:00Z' }),
      makeCard({ id: 'o-2', title: '新卡', status: 'done', updatedAt: '2026-12-20T04:00:00Z' })
    ];
    const loadCards = vi.fn().mockResolvedValue(cards);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });

    expect(screen.getByTestId('worktree-sort')).toHaveValue('recent');
    expect(renderedCardIds()).toEqual(['o-2', 'o-1']);
    expect(readStoredFilters()).toEqual({ status: 'all', query: '', sort: 'recent' });
  });

  it('样式仅使用设计令牌且 390px 无横向溢出约束', () => {
    const css = readFileSync(
      resolve(process.cwd(), 'src/components/worktrees/worktrees.css'),
      'utf8'
    );
    expect(css).toContain('.ao-worktree-card');
    expect(css).toContain('@media (max-width: 640px)');
    expect(css).toContain('max-width: min(920px, 100%)');
    expect(css).toContain('overflow-x: hidden');
    expect(css).toContain('min-width: 0');
    expect(css).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    const fontSizes = Array.from(css.matchAll(/font-size\s*:\s*([^;]+);/g), (match) =>
      match[1].trim()
    );
    expect(fontSizes.length).toBeGreaterThan(0);
    expect(fontSizes.every((value) => value.startsWith('var(--ao-') && value.endsWith(')'))).toBe(
      true
    );
    const colorValues = Array.from(css.matchAll(/(?:^|[;\s])color\s*:\s*([^;]+);/g), (match) =>
      match[1].trim()
    );
    expect(colorValues.length).toBeGreaterThan(0);
    expect(
      colorValues.every(
        (value) => value === 'transparent' || (value.startsWith('var(--ao-') && value.endsWith(')'))
      )
    ).toBe(true);
  });
});

describe('WorktreeBoard 旧工作树清理（T2130-2）', () => {
  it('未提供 cleanupWorktrees 时不渲染清理入口', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });
    expect(screen.queryByTestId('worktree-cleanup-open')).not.toBeInTheDocument();
  });

  it('点击清理以 dryRun:true 预览，面板显示 scanned/eligible/keptActive/keptRecent，取消回到初始且不执行', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const preview = makeCleanupResponse({
      scanned: 9,
      eligible: 5,
      keptActive: 3,
      keptRecent: 1
    });
    const cleanupWorktrees = vi.fn().mockResolvedValue(preview);
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });

    const openButton = screen.getByTestId('worktree-cleanup-open');
    expect(openButton).toHaveTextContent('清理旧工作树');
    expect(openButton).toHaveAttribute(
      'title',
      '清理已结束的旧工作树与分支（未提交/未合入的会自动保留）'
    );

    await act(async () => {
      fireEvent.click(openButton);
      await flushPromises();
    });
    expect(cleanupWorktrees).toHaveBeenCalledTimes(1);
    expect(cleanupWorktrees).toHaveBeenCalledWith({ dryRun: true });

    const panel = screen.getByTestId('worktree-cleanup-panel');
    expect(panel).toHaveTextContent('扫描 9 个运行');
    expect(panel).toHaveTextContent('可清理 5 个已结束运行的工作树与分支');
    expect(panel).toHaveTextContent('未结束 3 个');
    expect(panel).toHaveTextContent('保留期内 1 个');
    expect(panel).toHaveTextContent('含未提交改动或未合入提交的会被自动保留');
    expect(screen.getByTestId('worktree-cleanup-confirm')).toHaveTextContent('确认清理');
    expect(screen.getByTestId('worktree-cleanup-cancel')).toHaveTextContent('取消');

    fireEvent.click(screen.getByTestId('worktree-cleanup-cancel'));
    expect(screen.queryByTestId('worktree-cleanup-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-cleanup-result')).not.toBeInTheDocument();
    expect(cleanupWorktrees).toHaveBeenCalledTimes(1);
    expect(cleanupWorktrees).not.toHaveBeenCalledWith({ dryRun: false });
  });

  it('预览 eligible:0 时显示空态文案、不显示确认清理，关闭按钮回到初始且不执行', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const preview = makeCleanupResponse({
      ok: true,
      dryRun: true,
      keepDays: 0,
      scanned: 172,
      eligible: 0,
      keptActive: 5,
      keptRecent: 0,
      alreadyClean: 167,
      released: 0,
      alreadyReleased: 0,
      retained: 0,
      branchesDeleted: 0,
      branchesRetained: 0,
      branchesAbsent: 0,
      errors: 0
    });
    const cleanupWorktrees = vi.fn().mockResolvedValue(preview);
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    expect(cleanupWorktrees).toHaveBeenCalledTimes(1);
    expect(cleanupWorktrees).toHaveBeenCalledWith({ dryRun: true });

    const panel = screen.getByTestId('worktree-cleanup-panel');
    expect(panel).toHaveTextContent('没有需要清理的旧工作树或分支');
    expect(panel).toHaveTextContent('扫描 172 个运行');
    expect(panel).toHaveTextContent('未结束 5 个');
    expect(panel).toHaveTextContent('保留期内 0 个会跳过');
    expect(panel).not.toHaveTextContent('可清理 167 个已结束运行的工作树与分支');
    expect(screen.queryAllByTestId('worktree-cleanup-confirm')).toHaveLength(0);
    expect(screen.queryByTestId('worktree-cleanup-confirm')).not.toBeInTheDocument();

    const cancel = screen.getByTestId('worktree-cleanup-cancel');
    expect(cancel).toBeVisible();
    expect(cancel).toHaveTextContent('关闭');
    fireEvent.click(cancel);
    expect(screen.queryByTestId('worktree-cleanup-panel')).not.toBeInTheDocument();
    expect(cleanupWorktrees).toHaveBeenCalledTimes(1);
    expect(cleanupWorktrees).not.toHaveBeenCalledWith({ dryRun: false });
  });

  it('预览进行中禁用清理按钮并显示忙碌状态，完成后恢复', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const pending = deferred<WorktreeCleanupResponse>();
    const cleanupWorktrees = vi.fn().mockReturnValue(pending.promise);
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });

    const openButton = screen.getByTestId('worktree-cleanup-open');
    fireEvent.click(openButton);
    expect(openButton).toBeDisabled();
    expect(screen.getByTestId('worktree-cleanup-busy')).toBeInTheDocument();
    expect(cleanupWorktrees).toHaveBeenCalledWith({ dryRun: true });

    await act(async () => {
      pending.resolve(makeCleanupResponse());
      await flushPromises();
    });
    expect(openButton).toBeEnabled();
    expect(screen.queryByTestId('worktree-cleanup-busy')).not.toBeInTheDocument();
    expect(screen.getByTestId('worktree-cleanup-panel')).toBeInTheDocument();
  });

  it('确认后以 dryRun:false 执行，展示结果并刷新卡片列表', async () => {
    const cards = [makeCard({ id: 'clean-1', title: '剩余任务' })];
    const loadCards = vi.fn().mockResolvedValue(cards);
    const preview = makeCleanupResponse({
      scanned: 6,
      eligible: 3,
      keptActive: 2,
      keptRecent: 1
    });
    const result = makeCleanupResponse({
      dryRun: false,
      scanned: 6,
      eligible: 3,
      keptActive: 2,
      keptRecent: 1,
      released: 3,
      alreadyReleased: 1,
      retained: 2,
      branchesDeleted: 4,
      branchesRetained: 1,
      branchesAbsent: 2,
      errors: 1
    });
    const cleanupWorktrees = vi.fn().mockResolvedValueOnce(preview).mockResolvedValueOnce(result);
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    expect(screen.getByTestId('worktree-cleanup-panel')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-confirm'));
      await flushPromises();
    });
    expect(cleanupWorktrees).toHaveBeenCalledTimes(2);
    expect(cleanupWorktrees).toHaveBeenNthCalledWith(2, { dryRun: false });

    const resultEl = screen.getByTestId('worktree-cleanup-result');
    expect(resultEl).toHaveTextContent('已释放 3 个工作树（原本已释放 1），保留 2 个');
    expect(resultEl).toHaveTextContent('删除分支 4 个，保留分支 1 个');
    expect(resultEl).toHaveTextContent('错误 1 个');
    expect(screen.queryByTestId('worktree-cleanup-panel')).not.toBeInTheDocument();
    expect(loadCards).toHaveBeenCalledTimes(2);
    expect(loadCards).toHaveBeenLastCalledWith('');
    expect(screen.getByTestId('worktree-card-clean-1')).toHaveTextContent('剩余任务');

    fireEvent.click(screen.getByTestId('worktree-cleanup-dismiss'));
    expect(screen.queryByTestId('worktree-cleanup-result')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-cleanup-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('worktree-cleanup-open')).toBeEnabled();
  });

  it('预览失败展示 errorMessage 文案（不露英文网络错误），点 dismiss 关闭', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const cleanupWorktrees = vi.fn().mockRejectedValue(new Error('Failed to fetch'));
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    const errorEl = screen.getByTestId('worktree-cleanup-error');
    expect(errorEl).toHaveAttribute('role', 'alert');
    expect(errorEl).toHaveTextContent('无法连接本机服务，请确认 Agent Office 正在运行后重试');
    expect(errorEl).not.toHaveTextContent('Failed to fetch');
    expect(screen.queryByTestId('worktree-cleanup-panel')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('worktree-cleanup-dismiss'));
    expect(screen.queryByTestId('worktree-cleanup-error')).not.toBeInTheDocument();
  });

  it('执行失败展示错误、不刷新卡片，点 dismiss 关闭', async () => {
    const cards = [makeCard({ id: 'fail-1', title: '保留卡片' })];
    const loadCards = vi.fn().mockResolvedValue(cards);
    const cleanupWorktrees = vi
      .fn()
      .mockResolvedValueOnce(makeCleanupResponse())
      .mockRejectedValueOnce(new Error('清理服务暂不可用'));
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });
    expect(loadCards).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-confirm'));
      await flushPromises();
    });

    expect(cleanupWorktrees).toHaveBeenNthCalledWith(2, { dryRun: false });
    const errorEl = screen.getByTestId('worktree-cleanup-error');
    expect(errorEl).toHaveAttribute('role', 'alert');
    expect(errorEl).toHaveTextContent('清理服务暂不可用');
    expect(screen.queryByTestId('worktree-cleanup-result')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-cleanup-panel')).not.toBeInTheDocument();
    expect(loadCards).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('worktree-card-fail-1')).toHaveTextContent('保留卡片');

    fireEvent.click(screen.getByTestId('worktree-cleanup-dismiss'));
    expect(screen.queryByTestId('worktree-cleanup-error')).not.toBeInTheDocument();
  });

  it('清理后联动当前工作区筛选与搜索，不破坏已有筛选状态', async () => {
    const ws1Card = makeCard({ id: 'ws1-live', workspaceId: 'ws-1', title: '工作区一任务' });
    const loadCards = vi.fn().mockResolvedValue([ws1Card]);
    const cleanupWorktrees = vi
      .fn()
      .mockResolvedValueOnce(makeCleanupResponse())
      .mockResolvedValueOnce(makeCleanupResponse({ dryRun: false, released: 1 }));
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        workspaces={[
          { id: 'ws-1', name: '工作区一' },
          { id: 'ws-2', name: '工作区二' }
        ]}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });
    fireEvent.change(screen.getByTestId('worktree-workspace-filter'), {
      target: { value: 'ws-1' }
    });
    await act(async () => {
      await flushPromises();
    });
    expect(loadCards).toHaveBeenLastCalledWith('ws-1');

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-confirm'));
      await flushPromises();
    });
    expect(loadCards).toHaveBeenLastCalledWith('ws-1');
    expect(loadCards).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('worktree-card-ws1-live')).toBeInTheDocument();
  });
});

describe('WorktreeBoard 清理跟随工作区筛选与未结束文案（T2180-2）', () => {
  it('筛选工作区后清理请求带 workspaceId，预览文案以工作区名称开头且使用「未结束」', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const preview = makeCleanupResponse({
      workspaceId: 'ws-a',
      scanned: 6,
      eligible: 1,
      keptActive: 5,
      keptRecent: 0,
      plan: makeCleanupPlan({
        inspected: 5,
        unknown: 0,
        releaseWorktrees: 1,
        deleteBranches: 0
      })
    });
    const result = makeCleanupResponse({
      workspaceId: 'ws-a',
      dryRun: false,
      scanned: 6,
      eligible: 1,
      keptActive: 5,
      keptRecent: 0,
      released: 1
    });
    const cleanupWorktrees = vi.fn().mockResolvedValueOnce(preview).mockResolvedValueOnce(result);
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        workspaces={[{ id: 'ws-a', name: 'Alpha' }]}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });
    fireEvent.change(screen.getByTestId('worktree-workspace-filter'), {
      target: { value: 'ws-a' }
    });
    await act(async () => {
      await flushPromises();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    expect(cleanupWorktrees).toHaveBeenCalledTimes(1);
    expect(cleanupWorktrees).toHaveBeenNthCalledWith(1, { dryRun: true, workspaceId: 'ws-a' });

    const panel = screen.getByTestId('worktree-cleanup-panel');
    expect(panel.textContent || '').toMatch(/^工作区「Alpha」 · 扫描 6 个运行：/);
    expect(panel).toHaveTextContent('可释放 1 个工作树、删除 0 个分支');
    expect(panel).toHaveTextContent('未结束 5 个、保留期内 0 个会跳过');
    expect(panel).not.toHaveTextContent('进行中 5 个');

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-confirm'));
      await flushPromises();
    });
    expect(cleanupWorktrees).toHaveBeenCalledTimes(2);
    expect(cleanupWorktrees).toHaveBeenNthCalledWith(2, { dryRun: false, workspaceId: 'ws-a' });
    expect(screen.getByTestId('worktree-cleanup-result')).toBeInTheDocument();
  });

  it('无工作区筛选时请求体不带 workspaceId，预览文案不含工作区前缀', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const cleanupWorktrees = vi
      .fn()
      .mockResolvedValueOnce(makeCleanupResponse())
      .mockResolvedValueOnce(makeCleanupResponse({ dryRun: false, released: 1 }));
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        workspaces={[{ id: 'ws-a', name: 'Alpha' }]}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    expect(cleanupWorktrees).toHaveBeenNthCalledWith(1, { dryRun: true });
    expect(
      Object.prototype.hasOwnProperty.call(cleanupWorktrees.mock.calls[0][0], 'workspaceId')
    ).toBe(false);
    const panel = screen.getByTestId('worktree-cleanup-panel');
    expect(panel).not.toHaveTextContent('工作区「');
    expect(panel).toHaveTextContent('未结束 2 个');
    expect(panel.textContent || '').toMatch(/^扫描 7 个运行：/);

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-confirm'));
      await flushPromises();
    });
    expect(cleanupWorktrees).toHaveBeenNthCalledWith(2, { dryRun: false });
    expect(
      Object.prototype.hasOwnProperty.call(cleanupWorktrees.mock.calls[1][0], 'workspaceId')
    ).toBe(false);
  });

  it('筛选 id 不在 workspaces 列表里时文案回退使用 id 本身', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const cleanupWorktrees = vi.fn().mockResolvedValueOnce(
      makeCleanupResponse({
        workspaceId: 'ws-x',
        scanned: 3,
        eligible: 0,
        keptActive: 3,
        keptRecent: 0
      })
    );
    const view = render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        workspaces={[{ id: 'ws-x', name: 'X 工作区' }]}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });
    fireEvent.change(screen.getByTestId('worktree-workspace-filter'), {
      target: { value: 'ws-x' }
    });
    await act(async () => {
      await flushPromises();
    });
    // 工作区列表更新后不再包含当前筛选 id
    view.rerender(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        workspaces={[]}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    expect(cleanupWorktrees).toHaveBeenCalledWith({ dryRun: true, workspaceId: 'ws-x' });
    const panel = screen.getByTestId('worktree-cleanup-panel');
    expect(panel.textContent || '').toMatch(/^工作区「ws-x」 · 扫描 3 个运行：/);
    expect(panel).toHaveTextContent('未结束 3 个');
  });
});

describe('WorktreeBoard 切换工作区筛选重置清理状态（T2180-3）', () => {
  it('确认态下切换工作区筛选重置预览，再次清理按新工作区请求', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const preview = makeCleanupResponse({
      scanned: 4,
      eligible: 2,
      keptActive: 2,
      keptRecent: 0
    });
    const cleanupWorktrees = vi.fn().mockResolvedValue(preview);
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        workspaces={[{ id: 'ws-a', name: 'Alpha' }]}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    expect(cleanupWorktrees).toHaveBeenCalledTimes(1);
    expect(cleanupWorktrees).toHaveBeenNthCalledWith(1, { dryRun: true });
    expect(screen.getByTestId('worktree-cleanup-panel')).toBeInTheDocument();

    await act(async () => {
      fireEvent.change(screen.getByTestId('worktree-workspace-filter'), {
        target: { value: 'ws-a' }
      });
      await flushPromises();
    });
    expect(screen.queryByTestId('worktree-cleanup-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-cleanup-busy')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-cleanup-result')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-cleanup-error')).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    expect(cleanupWorktrees).toHaveBeenCalledTimes(2);
    expect(cleanupWorktrees).toHaveBeenNthCalledWith(2, { dryRun: true, workspaceId: 'ws-a' });
    expect(screen.getByTestId('worktree-cleanup-panel')).toHaveTextContent('工作区「Alpha」 · ');
  });

  it('结果态下切换工作区筛选重置清理结果', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const cleanupWorktrees = vi
      .fn()
      .mockResolvedValueOnce(makeCleanupResponse())
      .mockResolvedValueOnce(makeCleanupResponse({ dryRun: false, released: 1 }));
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        workspaces={[{ id: 'ws-a', name: 'Alpha' }]}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-confirm'));
      await flushPromises();
    });
    expect(screen.getByTestId('worktree-cleanup-result')).toBeInTheDocument();

    await act(async () => {
      fireEvent.change(screen.getByTestId('worktree-workspace-filter'), {
        target: { value: 'ws-a' }
      });
      await flushPromises();
    });
    expect(screen.queryByTestId('worktree-cleanup-result')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-cleanup-panel')).not.toBeInTheDocument();
  });

  it('错误态下切换工作区筛选重置清理错误', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const cleanupWorktrees = vi.fn().mockRejectedValue(new Error('清理服务暂不可用'));
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        workspaces={[{ id: 'ws-a', name: 'Alpha' }]}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    expect(screen.getByTestId('worktree-cleanup-error')).toBeInTheDocument();

    await act(async () => {
      fireEvent.change(screen.getByTestId('worktree-workspace-filter'), {
        target: { value: 'ws-a' }
      });
      await flushPromises();
    });
    expect(screen.queryByTestId('worktree-cleanup-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-cleanup-panel')).not.toBeInTheDocument();
  });
});

describe('WorktreeBoard 清理预览未结束细分与结果工作区前缀（T2190-2）', () => {
  async function openCleanupPanel(preview: WorktreeCleanupResponse, workspaces = []) {
    const loadCards = vi.fn().mockResolvedValue([]);
    const cleanupWorktrees = vi.fn().mockResolvedValueOnce(preview);
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        workspaces={workspaces}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    return screen.getByTestId('worktree-cleanup-panel');
  }

  async function runCleanupToResult(
    result: WorktreeCleanupResponse,
    workspaces: { id: string; name: string }[] = []
  ): Promise<HTMLElement> {
    const loadCards = vi.fn().mockResolvedValue([]);
    const cleanupWorktrees = vi
      .fn()
      .mockResolvedValueOnce(makeCleanupResponse())
      .mockResolvedValueOnce(result);
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        workspaces={workspaces}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-confirm'));
      await flushPromises();
    });
    return screen.getByTestId('worktree-cleanup-result');
  }

  it('plan 可执行且 keptActiveByStatus 有正数项时展示未结束细分', async () => {
    const preview = makeCleanupResponse({
      scanned: 6,
      eligible: 1,
      keptActive: 5,
      keptRecent: 0,
      keptActiveByStatus: { waiting_approval: 5 },
      plan: makeCleanupPlan({
        inspected: 5,
        unknown: 0,
        releaseWorktrees: 1,
        deleteBranches: 0
      })
    });
    const panel = await openCleanupPanel(preview);
    expect(panel).toHaveTextContent('未结束 5 个：等待审批 5');
    expect(panel).toHaveTextContent('（未结束 5 个：等待审批 5、保留期内 0 个会跳过）');
  });

  it('keptActiveByStatus 按数量降序拼接；空对象保持原样不含冒号', async () => {
    const sorted = makeCleanupResponse({
      scanned: 7,
      eligible: 4,
      keptActive: 3,
      keptRecent: 1,
      keptActiveByStatus: { running: 1, waiting_approval: 2 }
    });
    const firstPanel = await openCleanupPanel(sorted);
    expect(firstPanel).toHaveTextContent('未结束 3 个：等待审批 2、运行中 1');
    cleanup();

    const empty = makeCleanupResponse({
      scanned: 7,
      eligible: 4,
      keptActive: 3,
      keptRecent: 1,
      keptActiveByStatus: {}
    });
    const secondPanel = await openCleanupPanel(empty);
    expect(secondPanel).toHaveTextContent('未结束 3 个、');
    expect(secondPanel).not.toHaveTextContent('未结束 3 个：');
  });

  it('执行结果带 workspaceId 时以工作区名前缀开头，无 workspaceId 仍以已释放开头', async () => {
    const withWorkspace = await runCleanupToResult(
      makeCleanupResponse({ dryRun: false, workspaceId: 'ws-a', released: 2 }),
      [{ id: 'ws-a', name: 'Alpha' }]
    );
    expect(withWorkspace.textContent || '').toMatch(/^工作区「Alpha」 · 已释放 2 个工作树/);
    cleanup();

    const withoutWorkspace = await runCleanupToResult(
      makeCleanupResponse({ dryRun: false, released: 2 })
    );
    expect(withoutWorkspace.textContent || '').toMatch(/^已释放 2 个工作树/);
  });

  it('结果 workspaceId 不在 workspaces 列表时回退使用 id', async () => {
    const result = await runCleanupToResult(
      makeCleanupResponse({ dryRun: false, workspaceId: 'ws-x', released: 1 }),
      [{ id: 'ws-a', name: 'Alpha' }]
    );
    expect(result.textContent || '').toMatch(/^工作区「ws-x」 · 已释放 1 个工作树/);
  });
});

describe('WorktreeBoard 工作树总数与截断提示（T2140-3）', () => {
  function threeWorkingCards(): WorktreeCardData[] {
    return [
      makeCard({ id: 'total-1', title: '任务一', status: 'working' }),
      makeCard({ id: 'total-2', title: '任务二', status: 'working' }),
      makeCard({ id: 'total-3', title: '任务三', status: 'working' })
    ];
  }

  it('loadCards 返回 { cards, total } 且截断时摘要显示总数与前 N 提示', async () => {
    const loadCards = vi.fn().mockResolvedValue({ cards: threeWorkingCards(), total: 174 });
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });
    expect(screen.getByTestId('worktree-summary')).toHaveTextContent(
      '3 / 174 个工作树（仅显示前 3 个）'
    );
  });

  it('loadCards 返回数组时不显示截断提示', async () => {
    const loadCards = vi.fn().mockResolvedValue(threeWorkingCards());
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });
    const summary = screen.getByTestId('worktree-summary');
    expect(summary).toHaveTextContent('3 个工作树');
    expect(summary).not.toHaveTextContent('/');
    expect(summary).not.toHaveTextContent('仅显示前');
  });

  it('total 等于已加载数量（未截断）时不显示截断提示', async () => {
    const loadCards = vi.fn().mockResolvedValue({ cards: threeWorkingCards(), total: 3 });
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });
    const summary = screen.getByTestId('worktree-summary');
    expect(summary).toHaveTextContent('3 个工作树');
    expect(summary).not.toHaveTextContent('仅显示前');
  });
});

describe('WorktreeBoard 清理预览 plan（T2140-3）', () => {
  it('plan 可执行时如实展示可释放/可删除/自动保留，并允许确认清理', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const preview = makeCleanupResponse({
      scanned: 174,
      eligible: 5,
      keptActive: 5,
      keptRecent: 0,
      plan: makeCleanupPlan({
        inspected: 5,
        unknown: 0,
        releaseWorktrees: 1,
        deleteBranches: 2,
        retainWorktrees: 1,
        retainBranches: 4
      })
    });
    const cleanupWorktrees = vi
      .fn()
      .mockResolvedValueOnce(preview)
      .mockResolvedValueOnce(makeCleanupResponse({ dryRun: false }));
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });

    const panel = screen.getByTestId('worktree-cleanup-panel');
    expect(panel).toHaveTextContent('扫描 174 个运行');
    expect(panel).toHaveTextContent('可释放 1 个工作树、删除 2 个分支');
    expect(panel).toHaveTextContent('另有 5 个含未提交/未合入改动会自动保留');
    expect(panel).toHaveTextContent('未结束 5 个');
    expect(panel).toHaveTextContent('保留期内 0 个会跳过');
    expect(screen.getByTestId('worktree-cleanup-confirm')).toHaveTextContent('确认清理');
    expect(screen.getByTestId('worktree-cleanup-cancel')).toHaveTextContent('取消');

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-confirm'));
      await flushPromises();
    });
    expect(cleanupWorktrees).toHaveBeenNthCalledWith(2, { dryRun: false });
  });

  it('plan 无可释放/可删除时显示空态、不提供确认清理，关闭按钮回到初始且不执行', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const preview = makeCleanupResponse({
      scanned: 174,
      eligible: 5,
      keptActive: 5,
      keptRecent: 0,
      plan: makeCleanupPlan({
        inspected: 5,
        unknown: 0,
        releaseWorktrees: 0,
        deleteBranches: 0,
        retainWorktrees: 0,
        retainBranches: 4
      })
    });
    const cleanupWorktrees = vi.fn().mockResolvedValue(preview);
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });

    const panel = screen.getByTestId('worktree-cleanup-panel');
    expect(panel).toHaveTextContent('没有可释放的工作树或可删除的分支');
    expect(panel).toHaveTextContent('4 个含未提交/未合入改动会自动保留');
    expect(panel).toHaveTextContent('未结束 5 个');
    expect(screen.queryByTestId('worktree-cleanup-confirm')).not.toBeInTheDocument();

    const cancel = screen.getByTestId('worktree-cleanup-cancel');
    expect(cancel).toBeVisible();
    expect(cancel).toHaveTextContent('关闭');
    fireEvent.click(cancel);
    expect(screen.queryByTestId('worktree-cleanup-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-cleanup-result')).not.toBeInTheDocument();
    expect(cleanupWorktrees).toHaveBeenCalledTimes(1);
    expect(cleanupWorktrees).not.toHaveBeenCalledWith({ dryRun: false });
  });

  it('plan 有待检查项（unknown > 0）时仍显示确认清理并提示待检查数量', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const preview = makeCleanupResponse({
      scanned: 174,
      eligible: 5,
      keptActive: 5,
      keptRecent: 0,
      plan: makeCleanupPlan({
        inspected: 5,
        unknown: 2,
        releaseWorktrees: 0,
        deleteBranches: 0
      })
    });
    const cleanupWorktrees = vi.fn().mockResolvedValue(preview);
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });

    const panel = screen.getByTestId('worktree-cleanup-panel');
    expect(panel).toHaveTextContent('2 个待检查');
    expect(screen.getByTestId('worktree-cleanup-confirm')).toHaveTextContent('确认清理');
  });

  it('plan 可执行但无需自动保留时文案不出现「会自动保留」', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    const preview = makeCleanupResponse({
      scanned: 174,
      eligible: 5,
      keptActive: 5,
      keptRecent: 0,
      plan: makeCleanupPlan({
        inspected: 5,
        unknown: 0,
        releaseWorktrees: 2,
        deleteBranches: 1,
        retainWorktrees: 0,
        retainBranches: 0
      })
    });
    const cleanupWorktrees = vi.fn().mockResolvedValue(preview);
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });

    const panel = screen.getByTestId('worktree-cleanup-panel');
    expect(panel).toHaveTextContent('可释放 2 个工作树、删除 1 个分支');
    expect(panel).not.toHaveTextContent('会自动保留');
    expect(screen.getByTestId('worktree-cleanup-confirm')).toBeInTheDocument();
  });
});

describe('WorktreeBoard 清理预览可释放体积（T2150-3）', () => {
  it('formatReclaimableBytes 按规则格式化字节数', () => {
    expect(formatReclaimableBytes(undefined)).toBe('');
    expect(formatReclaimableBytes(Number.NaN)).toBe('');
    expect(formatReclaimableBytes(Number.POSITIVE_INFINITY)).toBe('');
    expect(formatReclaimableBytes(0)).toBe('');
    expect(formatReclaimableBytes(-1)).toBe('');
    expect(formatReclaimableBytes(512)).toBe('512 B');
    expect(formatReclaimableBytes(1536)).toBe('1.5 KB');
    expect(formatReclaimableBytes(1572864)).toBe('1.5 MB');
    expect(formatReclaimableBytes(134217728)).toBe('128 MB');
    expect(formatReclaimableBytes(2147483648)).toBe('2.0 GB');
  });

  async function openCleanupPreview(preview: WorktreeCleanupResponse): Promise<{
    panel: HTMLElement;
    cleanupWorktrees: ReturnType<typeof vi.fn>;
  }> {
    const loadCards = vi.fn().mockResolvedValue([]);
    const cleanupWorktrees = vi
      .fn()
      .mockResolvedValueOnce(preview)
      .mockResolvedValueOnce(makeCleanupResponse({ dryRun: false }));
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    return { panel: screen.getByTestId('worktree-cleanup-panel'), cleanupWorktrees };
  }

  it('plan 可执行且含 reclaimableBytes 时展示约数并允许确认清理', async () => {
    const preview = makeCleanupResponse({
      scanned: 174,
      eligible: 5,
      keptActive: 5,
      keptRecent: 0,
      plan: makeCleanupPlan({
        inspected: 5,
        unknown: 0,
        releaseWorktrees: 1,
        deleteBranches: 2,
        reclaimableBytes: 1572864
      })
    });
    const { panel, cleanupWorktrees } = await openCleanupPreview(preview);
    expect(panel).toHaveTextContent('可释放 1 个工作树（约 1.5 MB）、删除 2 个分支');

    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-confirm'));
      await flushPromises();
    });
    expect(cleanupWorktrees).toHaveBeenNthCalledWith(2, { dryRun: false });
  });

  it.each([
    ['为 0', 0],
    ['缺失', undefined]
  ])('plan 可执行且 reclaimableBytes %s 时不显示约数', async (_label, reclaimableBytes) => {
    const preview = makeCleanupResponse({
      scanned: 174,
      eligible: 5,
      keptActive: 5,
      keptRecent: 0,
      plan: makeCleanupPlan({
        inspected: 5,
        unknown: 0,
        releaseWorktrees: 1,
        deleteBranches: 2,
        reclaimableBytes
      })
    });
    const { panel } = await openCleanupPreview(preview);
    expect(panel).toHaveTextContent('可释放 1 个工作树、删除 2 个分支');
    expect(panel).not.toHaveTextContent('（约');
  });

  it('plan 空态即使带 reclaimableBytes 也不出现约数', async () => {
    const preview = makeCleanupResponse({
      scanned: 174,
      eligible: 5,
      keptActive: 5,
      keptRecent: 0,
      plan: makeCleanupPlan({
        inspected: 5,
        unknown: 0,
        releaseWorktrees: 0,
        deleteBranches: 0,
        retainBranches: 4,
        reclaimableBytes: 99999
      })
    });
    // 空态不加载/不展示确认按钮
    const loadCards = vi.fn().mockResolvedValue([]);
    const cleanupWorktrees = vi.fn().mockResolvedValue(preview);
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    const panel = screen.getByTestId('worktree-cleanup-panel');
    expect(panel).toHaveTextContent('没有可释放的工作树或可删除的分支');
    expect(panel).not.toHaveTextContent('（约');
    expect(screen.queryByTestId('worktree-cleanup-confirm')).not.toBeInTheDocument();
  });
});

describe('WorktreeBoard 清理预览保留原因细分（T2200-2）', () => {
  async function openCleanupPreview(preview: WorktreeCleanupResponse): Promise<HTMLElement> {
    const loadCards = vi.fn().mockResolvedValue([]);
    const cleanupWorktrees = vi.fn().mockResolvedValueOnce(preview);
    render(
      <WorktreeBoard
        open
        onClose={vi.fn()}
        loadCards={loadCards}
        cleanupWorktrees={cleanupWorktrees}
        pollMs={60000}
      />
    );
    await act(async () => {
      await flushPromises();
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('worktree-cleanup-open'));
      await flushPromises();
    });
    return screen.getByTestId('worktree-cleanup-panel');
  }

  it('可执行且两表均有原因时按 count 降序展示细分并合并计数', async () => {
    const preview = makeCleanupResponse({
      scanned: 192,
      eligible: 5,
      keptActive: 5,
      keptRecent: 0,
      plan: makeCleanupPlan({
        inspected: 5,
        releaseWorktrees: 1,
        deleteBranches: 2,
        retainWorktrees: 1,
        retainWorktreeReasons: { uncommitted_changes: 1 },
        retainBranches: 2,
        retainBranchReasons: { unmerged_commits: 2 }
      })
    });
    const panel = await openCleanupPreview(preview);
    expect(panel).toHaveTextContent('另有 3 个会自动保留：含未合入提交 2、含未提交改动 1');
    expect(panel).not.toHaveTextContent('含未提交/未合入改动会自动保留');
  });

  it('同标签原因跨两表合并计数后再排序', async () => {
    const preview = makeCleanupResponse({
      scanned: 192,
      eligible: 5,
      keptActive: 5,
      keptRecent: 0,
      plan: makeCleanupPlan({
        inspected: 5,
        releaseWorktrees: 1,
        deleteBranches: 2,
        retainWorktrees: 1,
        retainWorktreeReasons: { unmerged_changes: 1, uncommitted_changes: 1 },
        retainBranches: 2,
        retainBranchReasons: { unmerged_commits: 2 }
      })
    });
    const panel = await openCleanupPreview(preview);
    expect(panel).toHaveTextContent('另有 3 个会自动保留：含未合入提交 3、含未提交改动 1');
  });

  it('不可执行且仅分支有原因时展示细分文案', async () => {
    const preview = makeCleanupResponse({
      scanned: 192,
      eligible: 5,
      keptActive: 5,
      keptActiveByStatus: { waiting_approval: 5 },
      keptRecent: 0,
      plan: makeCleanupPlan({
        inspected: 5,
        releaseWorktrees: 0,
        deleteBranches: 0,
        retainWorktrees: 0,
        retainWorktreeReasons: {},
        retainBranches: 12,
        retainBranchReasons: { unmerged_commits: 12 }
      })
    });
    const panel = await openCleanupPreview(preview);
    expect(panel).toHaveTextContent(
      '扫描 192 个运行：没有可释放的工作树或可删除的分支（12 个会自动保留：含未合入提交 12；未结束 5 个：等待审批 5、保留期内 0 个会跳过）。'
    );
    expect(panel).not.toHaveTextContent('含未提交/未合入改动会自动保留');
    expect(screen.queryByTestId('worktree-cleanup-confirm')).not.toBeInTheDocument();
  });

  it('未知原因 key 归入「其他原因」并累加', async () => {
    const preview = makeCleanupResponse({
      scanned: 192,
      eligible: 5,
      keptActive: 5,
      keptRecent: 0,
      plan: makeCleanupPlan({
        inspected: 5,
        releaseWorktrees: 0,
        deleteBranches: 0,
        retainWorktrees: 2,
        retainWorktreeReasons: { weird_reason: 2 },
        retainBranches: 0,
        retainBranchReasons: {}
      })
    });
    const panel = await openCleanupPreview(preview);
    expect(panel).toHaveTextContent('2 个会自动保留：其他原因 2');
  });

  it('原因表为空时保留旧文案', async () => {
    const preview = makeCleanupResponse({
      scanned: 174,
      eligible: 5,
      keptActive: 5,
      keptRecent: 0,
      plan: makeCleanupPlan({
        inspected: 5,
        releaseWorktrees: 0,
        deleteBranches: 0,
        retainWorktrees: 0,
        retainWorktreeReasons: {},
        retainBranches: 4,
        retainBranchReasons: {}
      })
    });
    const panel = await openCleanupPreview(preview);
    expect(panel).toHaveTextContent('4 个含未提交/未合入改动会自动保留');
    expect(panel).not.toHaveTextContent('会自动保留：');
  });

  it('原因表缺失时保留旧文案', async () => {
    const planWithoutReasons: Partial<WorktreeCleanupPlan> = {
      ...makeCleanupPlan({
        inspected: 5,
        releaseWorktrees: 1,
        deleteBranches: 2,
        retainWorktrees: 1,
        retainBranches: 4
      })
    };
    delete planWithoutReasons.retainWorktreeReasons;
    delete planWithoutReasons.retainBranchReasons;
    const preview = makeCleanupResponse({
      scanned: 174,
      eligible: 5,
      keptActive: 5,
      keptRecent: 0,
      plan: planWithoutReasons as WorktreeCleanupPlan
    });
    const panel = await openCleanupPreview(preview);
    expect(panel).toHaveTextContent('另有 5 个含未提交/未合入改动会自动保留');
    expect(panel).not.toHaveTextContent('会自动保留：');
  });
});

describe('WorktreeBoard 键盘导航（j/k/↑/↓/Home/End）', () => {
  function threeCards(): WorktreeCardData[] {
    return [
      makeCard({ id: 'kbd-1', title: '第一张', updatedAt: '2026-12-20T03:00:00Z' }),
      makeCard({ id: 'kbd-2', title: '第二张', updatedAt: '2026-12-20T02:00:00Z' }),
      makeCard({ id: 'kbd-3', title: '第三张', updatedAt: '2026-12-20T01:00:00Z' })
    ];
  }

  async function renderThreeCards(cards: WorktreeCardData[] = threeCards()) {
    const loadCards = vi.fn().mockResolvedValue(cards);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });
    const board = screen.getByTestId('worktree-board-body');
    const openButtons = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid^="worktree-card-open-"]')
    );
    return { board, openButtons };
  }

  function blurToBody(): void {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    expect(document.activeElement).toBe(document.body);
  }

  it('j/k/↑/↓/Home/End/J/K 在卡片打开按钮间移动焦点并阻止默认行为', async () => {
    const { board, openButtons } = await renderThreeCards();
    const [first, second, third] = openButtons;
    expect(openButtons).toHaveLength(3);
    blurToBody();

    expect(fireEvent.keyDown(board, { key: 'j' })).toBe(false);
    expect(document.activeElement).toBe(first);

    expect(fireEvent.keyDown(board, { key: 'j' })).toBe(false);
    expect(document.activeElement).toBe(second);

    expect(fireEvent.keyDown(board, { key: 'k' })).toBe(false);
    expect(document.activeElement).toBe(first);

    // 越界停在第一张（不环绕）
    expect(fireEvent.keyDown(board, { key: 'k' })).toBe(false);
    expect(document.activeElement).toBe(first);

    expect(fireEvent.keyDown(board, { key: 'End' })).toBe(false);
    expect(document.activeElement).toBe(third);

    // 越界停在最后一张（不环绕）
    expect(fireEvent.keyDown(board, { key: 'j' })).toBe(false);
    expect(document.activeElement).toBe(third);

    expect(fireEvent.keyDown(board, { key: 'Home' })).toBe(false);
    expect(document.activeElement).toBe(first);

    expect(fireEvent.keyDown(board, { key: 'ArrowDown' })).toBe(false);
    expect(document.activeElement).toBe(second);

    expect(fireEvent.keyDown(board, { key: 'ArrowUp' })).toBe(false);
    expect(document.activeElement).toBe(first);

    expect(fireEvent.keyDown(board, { key: 'J' })).toBe(false);
    expect(document.activeElement).toBe(second);

    expect(fireEvent.keyDown(board, { key: 'K' })).toBe(false);
    expect(document.activeElement).toBe(first);
  });

  it('从容器外按 k/ArrowUp 进入末张，按 j 进入首张', async () => {
    const { board, openButtons } = await renderThreeCards();
    const [first, , third] = openButtons;

    blurToBody();
    expect(fireEvent.keyDown(board, { key: 'k' })).toBe(false);
    expect(document.activeElement).toBe(third);

    blurToBody();
    expect(fireEvent.keyDown(board, { key: 'ArrowUp' })).toBe(false);
    expect(document.activeElement).toBe(third);

    blurToBody();
    expect(fireEvent.keyDown(board, { key: 'j' })).toBe(false);
    expect(document.activeElement).toBe(first);

    blurToBody();
    expect(fireEvent.keyDown(board, { key: 'ArrowDown' })).toBe(false);
    expect(document.activeElement).toBe(first);
  });

  it('在搜索输入框上按任何导航键都不移动焦点', async () => {
    await renderThreeCards();
    const search = screen.getByTestId('worktree-search');
    search.focus();
    expect(document.activeElement).toBe(search);

    fireEvent.keyDown(search, { key: 'j' });
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: 'End' });
    expect(document.activeElement).toBe(search);
  });

  it('焦点在工作区/排序下拉（弹层初始焦点）时 j/k 进入卡片导航，方向键留给下拉', async () => {
    const { openButtons } = await renderThreeCards();
    const workspaceFilter = screen.getByTestId('worktree-workspace-filter');
    workspaceFilter.focus();
    expect(document.activeElement).toBe(workspaceFilter);

    // 方向键 / Home / End 仍属于 select 自身（不拦截）
    fireEvent.keyDown(workspaceFilter, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(workspaceFilter);
    fireEvent.keyDown(workspaceFilter, { key: 'End' });
    expect(document.activeElement).toBe(workspaceFilter);

    // j 从 select 进入第一张卡
    fireEvent.keyDown(workspaceFilter, { key: 'j' });
    expect(document.activeElement).toBe(openButtons[0]);

    const sort = screen.getByTestId('worktree-sort');
    sort.focus();
    fireEvent.keyDown(sort, { key: 'k' });
    expect(document.activeElement).toBe(openButtons[2]);

    // 卡片按钮上的裸按键仍可导航
    openButtons[1].focus();
    fireEvent.keyDown(openButtons[1], { key: 'j' });
    expect(document.activeElement).toBe(openButtons[2]);
  });

  it('带 ctrlKey/metaKey/altKey 修饰键的按 j/k 不移动焦点', async () => {
    const { board, openButtons } = await renderThreeCards();
    const [first, second] = openButtons;
    first.focus();
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(board, { key: 'j', ctrlKey: true });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(board, { key: 'j', metaKey: true });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(board, { key: 'j', altKey: true });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(board, { key: 'ArrowDown', metaKey: true });
    expect(document.activeElement).toBe(first);

    // 不在卡片上时同样不移动
    blurToBody();
    fireEvent.keyDown(board, { key: 'k', ctrlKey: true });
    expect(document.activeElement).toBe(document.body);
    fireEvent.keyDown(board, { key: 'j', metaKey: true });
    expect(document.activeElement).toBe(document.body);

    fireEvent.keyDown(board, { key: 'j' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(board, { key: 'j' });
    expect(document.activeElement).toBe(second);
  });

  it('筛选后焦点列表只包含当前可见卡片', async () => {
    const cards = [
      makeCard({
        id: 'flt-1',
        title: '待验收一',
        status: 'review',
        updatedAt: '2026-12-20T03:00:00Z'
      }),
      makeCard({
        id: 'flt-2',
        title: '待验收二',
        status: 'review',
        updatedAt: '2026-12-20T02:00:00Z'
      }),
      makeCard({
        id: 'flt-3',
        title: '进行中',
        status: 'working',
        updatedAt: '2026-12-20T01:00:00Z'
      })
    ];
    const { board, openButtons } = await renderThreeCards(cards);
    expect(openButtons).toHaveLength(3);
    const reviewSecond = screen.getByTestId('worktree-card-open-flt-2');

    fireEvent.click(screen.getByTestId('worktree-status-chip-review'));
    const visibleReview = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-testid^="worktree-card-open-"]')
    );
    expect(visibleReview.map((el) => el.getAttribute('data-testid'))).toEqual([
      'worktree-card-open-flt-1',
      'worktree-card-open-flt-2'
    ]);

    blurToBody();
    fireEvent.keyDown(board, { key: 'End' });
    expect(document.activeElement).toBe(reviewSecond);

    // 只剩一张卡时 End/Home/j/k 都停在那一张
    fireEvent.click(screen.getByTestId('worktree-status-chip-working'));
    const onlyWorking = screen.getByTestId('worktree-card-open-flt-3');
    expect(document.querySelectorAll('[data-testid^="worktree-card-open-"]')).toHaveLength(1);

    blurToBody();
    expect(fireEvent.keyDown(board, { key: 'End' })).toBe(false);
    expect(document.activeElement).toBe(onlyWorking);
    fireEvent.keyDown(board, { key: 'Home' });
    expect(document.activeElement).toBe(onlyWorking);
    fireEvent.keyDown(board, { key: 'j' });
    expect(document.activeElement).toBe(onlyWorking);
    fireEvent.keyDown(board, { key: 'k' });
    expect(document.activeElement).toBe(onlyWorking);
  });

  it('空列表或无卡片时不拦截默认行为', async () => {
    const loadCards = vi.fn().mockResolvedValue([]);
    render(<WorktreeBoard open onClose={vi.fn()} loadCards={loadCards} pollMs={60000} />);
    await act(async () => {
      await flushPromises();
    });
    const board = screen.getByTestId('worktree-board-body');
    expect(fireEvent.keyDown(board, { key: 'j' })).toBe(true);
  });
});
