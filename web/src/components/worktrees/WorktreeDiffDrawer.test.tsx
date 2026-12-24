import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import type { WorkbenchWorktreeCard } from '../../api/types';
import { WorktreeDiffDrawer } from './WorktreeDiffDrawer';

vi.mock('../../api/client', () => ({
  api: {
    getRunDiff: vi.fn()
  }
}));

const SAMPLE_DIFF = [
  'diff --git a/race-claude.txt b/race-claude.txt',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/race-claude.txt',
  '@@ -0,0 +1 @@',
  '+race worker output'
].join('\n');

function makeCard(overrides: Partial<WorkbenchWorktreeCard> = {}): WorkbenchWorktreeCard {
  return {
    id: 'cr-1',
    codeRunId: 'cr-1',
    workspaceId: 'ws-1',
    workspaceName: '工作区一',
    title: '同题竞速：修复登录',
    branch: 'ao/cr-1',
    status: 'review',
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

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('WorktreeDiffDrawer', () => {
  it('card 为空时不渲染', () => {
    render(<WorktreeDiffDrawer card={null} onClose={vi.fn()} />);
    expect(screen.queryByTestId('worktree-diff-drawer')).not.toBeInTheDocument();
    expect(api.getRunDiff).not.toHaveBeenCalled();
  });

  it('加载中显示只读标题、分支与加载状态', async () => {
    const pending = deferred<{ diff?: string; diffStat?: string }>();
    vi.mocked(api.getRunDiff).mockReturnValue(pending.promise);
    render(<WorktreeDiffDrawer card={makeCard()} onClose={vi.fn()} />);

    expect(screen.getByTestId('worktree-diff-drawer')).toBeInTheDocument();
    expect(screen.getByTestId('worktree-diff-title')).toHaveTextContent('同题竞速：修复登录');
    expect(screen.getByTestId('worktree-diff-branch')).toHaveTextContent('ao/cr-1');
    expect(screen.getByTestId('worktree-diff-readonly')).toHaveTextContent('只读视图');
    expect(screen.getByTestId('diff-viewer')).toHaveTextContent('正在加载 diff…');
    expect(api.getRunDiff).toHaveBeenCalledWith('cr-1');

    pending.resolve({ diff: SAMPLE_DIFF, diffStat: '1 file changed, 1 insertion(+)' });
    await waitFor(() =>
      expect(screen.getByTestId('diff-viewer')).toHaveTextContent('race-claude.txt')
    );
    expect(screen.queryByText('正在加载 diff…')).not.toBeInTheDocument();
  });

  it('成功加载后展示 diff、diffStat 与截断提示', async () => {
    vi.mocked(api.getRunDiff).mockResolvedValue({
      diff: SAMPLE_DIFF,
      diffStat: '1 file changed, 1 insertion(+)',
      truncated: true
    });
    render(<WorktreeDiffDrawer card={makeCard()} onClose={vi.fn()} />);

    await waitFor(() =>
      expect(screen.getByTestId('diff-viewer')).toHaveTextContent('race-claude.txt')
    );
    expect(screen.getByTestId('worktree-diff-stat')).toHaveTextContent(
      '1 file changed, 1 insertion(+)'
    );
    expect(screen.getByTestId('diff-viewer')).toHaveTextContent('已截断显示前部分内容');
    expect(screen.getByTestId('diff-viewer')).toHaveTextContent('race worker output');
  });

  it('失败后显示错误并可重试成功', async () => {
    vi.mocked(api.getRunDiff)
      .mockRejectedValueOnce(new Error('网络中断'))
      .mockResolvedValueOnce({ diff: SAMPLE_DIFF, diffStat: '1 file changed' });
    render(<WorktreeDiffDrawer card={makeCard()} onClose={vi.fn()} />);

    await waitFor(() =>
      expect(screen.getByTestId('diff-viewer')).toHaveTextContent('加载改动失败：网络中断')
    );
    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    await waitFor(() =>
      expect(screen.getByTestId('diff-viewer')).toHaveTextContent('race-claude.txt')
    );
    expect(api.getRunDiff).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/加载改动失败/)).not.toBeInTheDocument();
  });

  it('worktree_missing 错误显示中文提示并保留诊断信息，重试仍可用', async () => {
    vi.mocked(api.getRunDiff)
      .mockRejectedValueOnce(
        Object.assign(new Error('worktree_missing (409)：worktree is missing'), {
          code: 'worktree_missing',
          status: 409
        })
      )
      .mockResolvedValueOnce({ diff: SAMPLE_DIFF, diffStat: '1 file changed' });
    render(<WorktreeDiffDrawer card={makeCard()} onClose={vi.fn()} />);

    await waitFor(() =>
      expect(screen.getByTestId('diff-viewer')).toHaveTextContent('加载改动失败：')
    );
    const viewer = screen.getByTestId('diff-viewer');
    expect(viewer).toHaveTextContent('加载改动失败：工作区已不存在，无法执行 Git 操作');
    expect(viewer).toHaveTextContent('worktree_missing');
    expect(viewer).toHaveTextContent('worktree_missing (409)：worktree is missing');

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() =>
      expect(screen.getByTestId('diff-viewer')).toHaveTextContent('race-claude.txt')
    );
    expect(api.getRunDiff).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/加载改动失败/)).not.toBeInTheDocument();
  });

  it('点击关闭按钮调用 onClose', async () => {
    vi.mocked(api.getRunDiff).mockResolvedValue({ diff: SAMPLE_DIFF, diffStat: '1 file changed' });
    const onClose = vi.fn();
    render(<WorktreeDiffDrawer card={makeCard()} onClose={onClose} />);

    await waitFor(() =>
      expect(screen.getByTestId('diff-viewer')).toHaveTextContent('race-claude.txt')
    );
    fireEvent.click(screen.getByTestId('worktree-diff-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
