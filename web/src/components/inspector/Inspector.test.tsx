import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiffResponse, FileTree, ReviewComment, Transcript, Worker } from '../../api/types';
import { api } from '../../api/client';
import { Inspector } from './Inspector';

const requestIdMock = vi.hoisted(() => vi.fn((prefix = 'web') => `${prefix}-test-id`));

vi.mock('../../utils/format', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/format')>();
  return {
    ...actual,
    createRequestId: requestIdMock
  };
});

vi.mock('../../api/client', () => ({
  api: {
    listRunFiles: vi.fn(),
    readRunFile: vi.fn(),
    getRunDiff: vi.fn(),
    listRunCommits: vi.fn(),
    listComments: vi.fn(),
    addComment: vi.fn(),
    pushRun: vi.fn(),
    getRunGoal: vi.fn(),
    listCheckpoints: vi.fn(),
    setRunGoal: vi.fn(),
    pauseRunGoal: vi.fn(),
    clearRunGoal: vi.fn(),
    createCheckpoint: vi.fn(),
    restoreCheckpoint: vi.fn(),
    deleteCheckpoint: vi.fn()
  }
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const run = {
  id: 'orch-1',
  objective: '检查 Inspector',
  status: 'running',
  workspaceId: 'ws-1'
};

const workerOne: Worker = {
  id: 'worker-1',
  runId: 'orch-1',
  codeRunId: 'cr-1',
  agentName: 'Worker One',
  branch: 'feat/one',
  status: 'running'
};

const workerTwo: Worker = {
  id: 'worker-2',
  runId: 'orch-1',
  codeRunId: 'cr-2',
  agentName: 'Worker Two',
  branch: 'feat/two',
  status: 'running'
};

function makeTranscript(workers: Worker[], dispatches: Worker[] = workers): Transcript {
  return {
    run,
    workers,
    dispatches,
    tasks: [],
    gates: [],
    messages: [],
    queue: []
  };
}

const sampleDiff = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,3 +1,4 @@
 const a = 1;
-const b = 2;
+const b = 3;
+const c = 4;
 const d = 5;`;

const withoutWhitespaceLine = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,2 +1,3 @@
 const a = 1;
-const b = 2;
+const b = 3;
 const d = 5;`;

const commitDiff = `diff --git a/src/commit.ts b/src/commit.ts
index 1111111..2222222 100644
--- a/src/commit.ts
+++ b/src/commit.ts
@@ -0,0 +1,2 @@
+const commitOnly = true;
+const secondCommitLine = 2;`;

const savedComment: ReviewComment = {
  id: 'comment-1',
  file: 'src/app.ts',
  line: 2,
  lineEnd: 3,
  side: 'new',
  body: '请补充边界测试',
  lineContent: '2 | +const b = 3;\n3 | +const c = 4;',
  scope: 'turn',
  dispatchId: 'worker-1',
  target: 'worker-1',
  targetType: 'worker',
  mode: 'immediate',
  requestId: 'review-test-id',
  deliveryStatus: 'delivered',
  replyStatus: 'replied',
  replySummary: '已补充两个边界用例',
  error: '',
  createdAt: '2026-12-16T01:00:00Z'
};

beforeEach(() => {
  vi.clearAllMocks();
  requestIdMock.mockImplementation((prefix = 'web') => `${prefix}-test-id`);

  vi.mocked(api.listRunFiles).mockImplementation(async (_codeRunId, path = '') => {
    if (path === '') {
      return {
        tree: {
          worktree: '/mock/worktree',
          path: '',
          entries: [
            { name: 'src', path: 'src', type: 'dir' },
            { name: 'README.md', path: 'README.md', type: 'file', size: 12, gitStatus: 'M' }
          ],
          truncated: false
        }
      };
    }
    if (path === 'src') {
      return {
        tree: {
          worktree: '/mock/worktree',
          path: 'src',
          entries: [{ name: 'index.ts', path: 'src/index.ts', type: 'file' }],
          truncated: false
        }
      };
    }
    return { tree: { path, entries: [], truncated: false } };
  });

  vi.mocked(api.readRunFile).mockResolvedValue({
    file: {
      path: 'README.md',
      name: 'README.md',
      size: 12,
      binary: false,
      truncated: false,
      content: '# Mock README'
    }
  });

  vi.mocked(api.getRunDiff).mockResolvedValue({
    diff: sampleDiff,
    scope: 'turn',
    diffStat: '1 file changed, +2 -1',
    branch: 'feat/one',
    truncated: false,
    ignoreWhitespace: false
  });

  vi.mocked(api.listRunCommits).mockResolvedValue({
    commits: [
      {
        sha: 'abcdef1234567',
        shortSha: 'abcdef1',
        subject: 'Add feature',
        author: 'Tester',
        date: '2026-12-16',
        additions: 2,
        deletions: 0
      }
    ]
  });

  vi.mocked(api.listComments).mockResolvedValue({ comments: [] });

  vi.mocked(api.addComment).mockImplementation(async (_codeRunId, body) => ({
    comment: {
      ...savedComment,
      id: 'comment-1',
      file: String(body.file || ''),
      line: Number(body.line || 0),
      lineEnd: Number(body.lineEnd || body.line || 0),
      body: String(body.body || ''),
      scope: String(body.scope || 'turn'),
      commit: typeof body.commit === 'string' ? body.commit : '',
      requestId: String(body.requestId || '')
    },
    delivery: { status: 'delivered' }
  }));

  vi.mocked(api.pushRun).mockResolvedValue({
    ok: true,
    run: {
      pushConfirmedAt: '2026-12-16T01:02:03Z',
      pushedRemote: 'origin',
      pushedBranch: 'feat/one'
    }
  });
  vi.mocked(api.getRunGoal).mockResolvedValue({ runId: 'orch-1', goal: null });
  vi.mocked(api.listCheckpoints).mockResolvedValue({
    runId: 'orch-1',
    checkpoints: [],
    limits: { max: 30, labelMax: 120 }
  });
});

afterEach(() => {
  cleanup();
});

describe('Inspector', () => {
  it('没有带 codeRunId 的 Worker 时显示清晰空态', async () => {
    const { rerender } = render(<Inspector transcript={null} />);

    expect(screen.getByTestId('inspector')).toBeInTheDocument();
    expect(screen.getByText('Worker 启动后显示 worktree 文件')).toBeInTheDocument();
    expect(api.listRunFiles).not.toHaveBeenCalled();

    rerender(<Inspector transcript={makeTranscript([], [])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));

    expect(screen.getByText('Worker 启动后显示 worktree 文件')).toBeInTheDocument();
    expect(api.getRunDiff).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('tab', { name: '目标' }));
    expect(await screen.findByTestId('goal-panel')).toBeInTheDocument();
    await waitFor(() => expect(api.getRunGoal).toHaveBeenCalledWith('orch-1'));
    await waitFor(() => expect(screen.getByTestId('goal-refresh')).toBeEnabled());
  });

  it('Inspector 页签支持方向键、Home 与 End 切换并维持单一 Tab 停靠点', () => {
    render(<Inspector transcript={null} />);
    const filesTab = screen.getByRole('tab', { name: '文件' });
    const changesTab = screen.getByRole('tab', { name: 'Changes' });
    const goalTab = screen.getByRole('tab', { name: '目标' });
    const checkpointsTab = screen.getByRole('tab', { name: '检查点' });
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
      '文件',
      'Changes',
      '目标',
      '检查点'
    ]);

    expect(filesTab).toHaveAttribute('tabindex', '0');
    expect(changesTab).toHaveAttribute('tabindex', '-1');
    expect(goalTab).toHaveAttribute('tabindex', '-1');
    expect(checkpointsTab).toHaveAttribute('tabindex', '-1');

    filesTab.focus();
    fireEvent.keyDown(filesTab, { key: 'ArrowRight' });
    expect(changesTab).toHaveFocus();
    expect(changesTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(changesTab, { key: 'ArrowRight' });
    expect(goalTab).toHaveFocus();
    expect(goalTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(goalTab, { key: 'ArrowRight' });
    expect(checkpointsTab).toHaveFocus();
    expect(checkpointsTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(checkpointsTab, { key: 'Home' });
    expect(filesTab).toHaveFocus();
    expect(filesTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(filesTab, { key: 'End' });
    expect(checkpointsTab).toHaveFocus();
    expect(checkpointsTab).toHaveAttribute('aria-selected', 'true');
  });

  it('无选中 run 时目标与检查点显示空态，不发起无谓请求', () => {
    render(<Inspector transcript={null} />);

    fireEvent.click(screen.getByRole('tab', { name: '目标' }));
    expect(screen.getByTestId('inspector-empty')).toHaveTextContent('选择运行后查看目标');
    expect(api.getRunGoal).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('tab', { name: '检查点' }));
    expect(screen.getByTestId('inspector-empty')).toHaveTextContent('选择运行后查看检查点');
    expect(api.listCheckpoints).not.toHaveBeenCalled();
  });

  it('目标与检查点仅在页签激活时加载，切换 run 后重置面板数据', async () => {
    const oldGoal = {
      criteria: '旧运行目标',
      verifyCommand: '',
      maxIterations: 5,
      iterations: 0,
      status: 'active',
      lastCheck: null,
      history: [],
      createdAt: '2026-12-16T09:00:00Z',
      updatedAt: '2026-12-16T09:00:00Z'
    };
    const newGoal = { ...oldGoal, criteria: '新运行目标' };
    vi.mocked(api.getRunGoal).mockImplementation(async (runId) => ({
      runId,
      goal: runId === 'orch-2' ? newGoal : oldGoal
    }));
    vi.mocked(api.listCheckpoints).mockImplementation(async (runId) => ({
      runId,
      checkpoints:
        runId === 'orch-1'
          ? [
              {
                id: 'cp-old',
                runId,
                label: '旧运行检查点',
                kind: 'manual',
                createdAt: '2026-12-16T09:00:00Z',
                head: '1111111111111111111111111111111111111111',
                commit: '2222222222222222222222222222222222222222',
                branch: 'feature/old'
              }
            ]
          : [],
      limits: { max: 30, labelMax: 120 }
    }));
    const first = {
      ...makeTranscript([], []),
      run: { ...run, id: 'orch-1', goal: oldGoal }
    };
    const { rerender } = render(<Inspector transcript={first} />);
    expect(api.getRunGoal).not.toHaveBeenCalled();
    expect(api.listCheckpoints).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('tab', { name: '目标' }));
    expect(await screen.findByTestId('goal-panel')).toHaveTextContent('旧运行目标');
    await waitFor(() => expect(api.getRunGoal).toHaveBeenCalledWith('orch-1'));

    fireEvent.click(screen.getByRole('tab', { name: '检查点' }));
    expect(await screen.findByText('旧运行检查点')).toBeInTheDocument();
    expect(api.listCheckpoints).toHaveBeenCalledWith('orch-1');

    rerender(
      <Inspector
        transcript={{
          ...makeTranscript([], []),
          run: { ...run, id: 'orch-2', goal: newGoal }
        }}
      />
    );
    expect(await screen.findByTestId('checkpoints-empty')).toBeInTheDocument();
    expect(api.listCheckpoints).toHaveBeenCalledWith('orch-2');
    expect(screen.queryByText('旧运行检查点')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: '目标' }));
    expect(await screen.findByText('新运行目标')).toBeInTheDocument();
    await waitFor(() => expect(api.getRunGoal).toHaveBeenCalledWith('orch-2'));
    expect(screen.queryByText('旧运行目标')).not.toBeInTheDocument();
  });

  it('多 Worker 切换会加载新 codeRunId，并忽略旧 Worker 的过期响应', async () => {
    const first = deferred<{ tree: FileTree }>();
    const second = deferred<{ tree: FileTree }>();
    vi.mocked(api.listRunFiles).mockImplementation((codeRunId) =>
      codeRunId === 'cr-1' ? first.promise : second.promise
    );

    render(<Inspector transcript={makeTranscript([workerOne, workerTwo])} />);

    await waitFor(() => {
      expect(api.listRunFiles).toHaveBeenCalledWith('cr-1', '');
    });
    fireEvent.change(screen.getByLabelText('选择 Worker'), {
      target: { value: 'worker-2' }
    });
    await waitFor(() => {
      expect(api.listRunFiles).toHaveBeenCalledWith('cr-2', '');
    });

    await act(async () => {
      second.resolve({
        tree: {
          entries: [{ name: 'fresh.ts', path: 'fresh.ts', type: 'file' }],
          truncated: false
        }
      });
    });
    expect(await screen.findByRole('button', { name: 'fresh.ts' })).toBeInTheDocument();

    await act(async () => {
      first.resolve({
        tree: {
          entries: [{ name: 'stale.ts', path: 'stale.ts', type: 'file' }],
          truncated: false
        }
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'stale.ts' })).not.toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'fresh.ts' })).toBeInTheDocument();
  });

  it('切换 Worker 后忽略旧 Worker 的 diff 与评论过期响应', async () => {
    const staleDiff = deferred<DiffResponse>();
    const staleComments = deferred<{ comments: ReviewComment[] }>();
    vi.mocked(api.getRunDiff).mockImplementation((codeRunId) => {
      if (codeRunId === 'cr-1') return staleDiff.promise;
      return Promise.resolve({
        diff: `diff --git a/fresh.ts b/fresh.ts
--- a/fresh.ts
+++ b/fresh.ts
@@ -0,0 +1 @@
+const freshWorkerDiff = true;`,
        scope: 'turn',
        diffStat: '1 file changed, +1 -0',
        ignoreWhitespace: false
      });
    });
    vi.mocked(api.listComments).mockImplementation((codeRunId) => {
      if (codeRunId === 'cr-1') return staleComments.promise;
      return Promise.resolve({
        comments: [
          {
            id: 'fresh-comment',
            file: 'fresh.ts',
            line: 1,
            lineEnd: 1,
            side: 'new',
            body: '新 Worker 的评论',
            deliveryStatus: 'delivered'
          }
        ]
      });
    });

    render(<Inspector transcript={makeTranscript([workerOne, workerTwo])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
    await waitFor(() => {
      expect(api.getRunDiff).toHaveBeenCalledWith('cr-1', {
        scope: 'turn',
        ignoreWhitespace: false
      });
      expect(api.listComments).toHaveBeenCalledWith('cr-1');
    });

    fireEvent.change(screen.getByLabelText('选择 Worker'), {
      target: { value: 'worker-2' }
    });
    expect(await screen.findByText('const freshWorkerDiff = true;')).toBeInTheDocument();
    expect(await screen.findByTestId('review-comment-fresh-comment')).toHaveTextContent(
      '新 Worker 的评论'
    );

    await act(async () => {
      staleDiff.resolve({
        diff: `diff --git a/stale.ts b/stale.ts
--- a/stale.ts
+++ b/stale.ts
@@ -0,0 +1 @@
+const staleWorkerDiff = true;`,
        scope: 'turn',
        diffStat: '1 file changed, +1 -0',
        ignoreWhitespace: false
      });
      staleComments.resolve({
        comments: [
          {
            id: 'stale-comment',
            file: 'stale.ts',
            line: 1,
            lineEnd: 1,
            side: 'new',
            body: '旧 Worker 的评论',
            deliveryStatus: 'delivered'
          }
        ]
      });
    });

    await waitFor(() => {
      expect(screen.queryByText('const staleWorkerDiff = true;')).not.toBeInTheDocument();
      expect(screen.queryByTestId('review-comment-stale-comment')).not.toBeInTheDocument();
    });
    expect(screen.getByText('const freshWorkerDiff = true;')).toBeInTheDocument();
    expect(screen.getByTestId('review-comment-fresh-comment')).toBeInTheDocument();
  });

  it('懒加载目录、重试目录错误并预览文件', async () => {
    let srcAttempts = 0;
    const firstSrcLoad = deferred<{ tree: FileTree }>();
    vi.mocked(api.listRunFiles).mockImplementation(async (_codeRunId, path = '') => {
      if (path === '') {
        return {
          tree: {
            worktree: '/mock/worktree',
            entries: [
              { name: 'src', path: 'src', type: 'dir' },
              { name: 'README.md', path: 'README.md', type: 'file', gitStatus: 'M' }
            ],
            truncated: false
          }
        };
      }
      if (path === 'src') {
        srcAttempts += 1;
        if (srcAttempts === 1) return firstSrcLoad.promise;
        return {
          tree: {
            path: 'src',
            entries: [{ name: 'index.ts', path: 'src/index.ts', type: 'file' }],
            truncated: false
          }
        };
      }
      return { tree: { path, entries: [], truncated: false } };
    });

    render(<Inspector transcript={makeTranscript([workerOne])} />);

    const srcButton = await screen.findByRole('button', { name: 'src' });
    expect(screen.queryByLabelText('选择 Worker')).not.toBeInTheDocument();
    expect(srcButton).toHaveAttribute('aria-expanded', 'false');
    expect(srcButton).toHaveAttribute('title', 'src');
    expect(document.querySelector('[data-git-status="M"]')).toHaveTextContent('M');

    fireEvent.click(srcButton);
    expect(await screen.findByText('正在加载目录…')).toBeInTheDocument();

    await act(async () => {
      firstSrcLoad.reject(new Error('目录读取失败'));
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('目录读取失败');
    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));

    expect(await screen.findByRole('button', { name: 'index.ts' })).toBeInTheDocument();
    expect(srcButton).toHaveAttribute('aria-expanded', 'true');
    expect(srcAttempts).toBe(2);

    fireEvent.click(screen.getByRole('button', { name: 'README.md' }));
    expect(await screen.findByTestId('file-preview-content')).toHaveTextContent('# Mock README');
    expect(api.readRunFile).toHaveBeenCalledWith('cr-1', 'README.md');
    const backButton = screen.getByRole('button', { name: '返回文件树' });
    await waitFor(() => expect(backButton).toHaveFocus());

    fireEvent.click(backButton);
    const restoredFile = await screen.findByRole('button', { name: 'README.md' });
    await waitFor(() => expect(restoredFile).toHaveFocus());
  });

  it('显示二进制与截断提示，并展示空 worktree 状态', async () => {
    vi.mocked(api.listRunFiles).mockResolvedValue({
      tree: {
        entries: [{ name: 'archive.bin', path: 'archive.bin', type: 'file' }],
        truncated: false
      }
    });
    vi.mocked(api.readRunFile).mockResolvedValue({
      file: {
        path: 'archive.bin',
        name: 'archive.bin',
        size: 2048,
        binary: true,
        truncated: true,
        content: ''
      }
    });

    const { unmount } = render(<Inspector transcript={makeTranscript([workerOne])} />);
    fireEvent.click(await screen.findByRole('button', { name: 'archive.bin' }));

    expect(await screen.findByTestId('binary-hint')).toHaveTextContent(
      '二进制文件，无法预览文本内容。'
    );
    expect(screen.getByTestId('truncated-hint')).toHaveTextContent('仅显示前部分内容');
    expect(screen.queryByTestId('file-preview-content')).not.toBeInTheDocument();
    unmount();

    vi.mocked(api.listRunFiles).mockResolvedValue({
      tree: { entries: [], truncated: false }
    });
    render(<Inspector transcript={makeTranscript([workerOne])} />);
    expect(await screen.findByTestId('file-tree-empty')).toHaveTextContent('当前 worktree 为空');
  });

  it('切换 scope 与隐藏空白时保留旧 diff，并展示空 diff 与 commit diff', async () => {
    const whitespacePending = deferred<DiffResponse>();
    vi.mocked(api.getRunDiff).mockImplementation(async (_codeRunId, params = {}) => {
      if (params.scope === 'turn' && !params.ignoreWhitespace) {
        return {
          diff: sampleDiff,
          scope: 'turn',
          diffStat: '1 file changed, +2 -1',
          branch: 'feat/one',
          ignoreWhitespace: false
        };
      }
      if (params.scope === 'turn' && params.ignoreWhitespace) {
        return whitespacePending.promise;
      }
      if (params.scope === 'uncommitted') {
        return {
          diff: '',
          scope: 'uncommitted',
          diffStat: '0 files changed',
          branch: 'feat/one',
          ignoreWhitespace: true
        };
      }
      if (params.scope === 'commit') {
        return {
          diff: commitDiff,
          scope: 'commit',
          diffStat: '1 file changed, +2 -0',
          branch: 'feat/one',
          ignoreWhitespace: true
        };
      }
      return {
        diff: sampleDiff,
        scope: 'branch',
        diffStat: '1 file changed, +2 -1',
        branch: 'feat/one',
        ignoreWhitespace: true
      };
    });

    render(<Inspector transcript={makeTranscript([workerOne])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));

    expect(await screen.findByText('const b = 3;')).toBeInTheDocument();
    expect(screen.getByTestId('diff-stat')).toHaveTextContent('1 file changed, +2 -1');
    expect(api.getRunDiff).toHaveBeenCalledWith('cr-1', {
      scope: 'turn',
      ignoreWhitespace: false
    });

    fireEvent.click(screen.getByLabelText('隐藏空白'));

    expect(await screen.findByText('正在更新 diff，暂留当前内容…')).toBeInTheDocument();
    expect(screen.getByText('const c = 4;')).toBeInTheDocument();
    await waitFor(() => {
      expect(api.getRunDiff).toHaveBeenCalledWith('cr-1', {
        scope: 'turn',
        ignoreWhitespace: true
      });
    });

    await act(async () => {
      whitespacePending.resolve({
        diff: withoutWhitespaceLine,
        scope: 'turn',
        diffStat: '1 file changed, +1 -1',
        branch: 'feat/one',
        ignoreWhitespace: true
      });
    });
    await waitFor(() => {
      expect(screen.queryByText('const c = 4;')).not.toBeInTheDocument();
    });
    expect(screen.getByText('const d = 5;')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '未提交' }));
    await waitFor(() => {
      expect(api.getRunDiff).toHaveBeenCalledWith('cr-1', {
        scope: 'uncommitted',
        ignoreWhitespace: true
      });
    });
    expect(await screen.findByTestId('diff-empty')).toHaveTextContent('当前范围没有差异');

    fireEvent.click(screen.getByRole('button', { name: 'Commits' }));
    await waitFor(() => {
      expect(api.listRunCommits).toHaveBeenCalledWith('cr-1');
    });
    fireEvent.click(await screen.findByRole('button', { name: /Add feature/ }));

    await waitFor(() => {
      expect(api.getRunDiff).toHaveBeenCalledWith('cr-1', {
        scope: 'commit',
        commit: 'abcdef1234567',
        ignoreWhitespace: true
      });
    });
    expect(await screen.findByText('const commitOnly = true;')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '← commits' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '分支' }));
    await waitFor(() => {
      expect(api.getRunDiff).toHaveBeenCalledWith('cr-1', {
        scope: 'branch',
        ignoreWhitespace: true
      });
    });
    expect(await screen.findByText('const c = 4;')).toBeInTheDocument();
  });

  it('diff 请求失败时保留当前内容，并可重试恢复', async () => {
    let uncommittedAttempts = 0;
    vi.mocked(api.getRunDiff).mockImplementation(async (_codeRunId, params = {}) => {
      if (params.scope === 'uncommitted') {
        uncommittedAttempts += 1;
        if (uncommittedAttempts === 1) {
          throw new Error('worktree_missing (409)：worktree is missing');
        }
        return {
          diff: `diff --git a/src/recovered.ts b/src/recovered.ts
--- a/src/recovered.ts
+++ b/src/recovered.ts
@@ -0,0 +1 @@
+const recovered = true;`,
          scope: 'uncommitted',
          diffStat: '1 file changed, +1 -0',
          ignoreWhitespace: false
        };
      }
      return {
        diff: sampleDiff,
        scope: 'turn',
        diffStat: '1 file changed, +2 -1',
        ignoreWhitespace: false
      };
    });

    render(<Inspector transcript={makeTranscript([workerOne])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
    expect(await screen.findByText('const b = 3;')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '未提交' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('worktree_missing (409)：worktree is missing');
    expect(screen.getByText('const b = 3;')).toBeInTheDocument();

    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    expect(await screen.findByText('const recovered = true;')).toBeInTheDocument();
    expect(
      screen.queryByText('worktree_missing (409)：worktree is missing')
    ).not.toBeInTheDocument();
    expect(uncommittedAttempts).toBe(2);
  });

  it('Shift 选择行范围后发送评论，校验 payload 并展示投递与回复回执', async () => {
    const pendingComment = deferred<{
      comment: ReviewComment;
      delivery: Record<string, unknown>;
    }>();
    vi.mocked(api.addComment).mockReturnValueOnce(pendingComment.promise);

    render(<Inspector transcript={makeTranscript([workerOne])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
    expect(await screen.findByText('const b = 3;')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: /第 2 行/ }));
    fireEvent.click(screen.getByRole('option', { name: /第 3 行/ }), { shiftKey: true });

    expect(screen.getByTestId('comment-composer')).toHaveTextContent('src/app.ts:2-3');
    fireEvent.change(screen.getByLabelText('行内评论内容'), {
      target: { value: '请补充边界测试' }
    });

    fireEvent.click(screen.getByTestId('send-comment'));
    expect(api.addComment).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '发送中…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '发送中…' })).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(screen.getByRole('button', { name: '发送中…' }));
    expect(api.addComment).toHaveBeenCalledTimes(1);

    const [codeRunId, payload] = vi.mocked(api.addComment).mock.calls[0];
    expect(codeRunId).toBe('cr-1');
    expect(payload).toEqual(
      expect.objectContaining({
        file: 'src/app.ts',
        line: 2,
        lineEnd: 3,
        side: 'new',
        body: '请补充边界测试',
        lineContent: expect.stringContaining('const b = 3'),
        scope: 'turn',
        send: true,
        orchestrationRunId: 'orch-1',
        dispatchId: 'worker-1',
        target: 'worker-1',
        targetType: 'worker',
        mode: 'immediate',
        requestId: 'review-test-id'
      })
    );
    expect(payload).not.toHaveProperty('commit');
    expect(requestIdMock).toHaveBeenCalledWith('review');

    vi.mocked(api.listComments).mockResolvedValue({ comments: [savedComment] });
    await act(async () => {
      pendingComment.resolve({
        comment: savedComment,
        delivery: { status: 'delivered' }
      });
    });

    expect(await screen.findByTestId('comment-submit-notice')).toHaveTextContent(
      '评论已提交 · 已投递'
    );
    const receipt = await screen.findByTestId('review-comment-comment-1');
    expect(receipt).toHaveTextContent('请补充边界测试');
    expect(receipt).toHaveTextContent('投递：已投递');
    expect(receipt).toHaveTextContent('回复：已回复');
    expect(receipt).toHaveTextContent('已补充两个边界用例');
    expect(screen.queryByTestId('comment-composer')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('option', { name: /第 2 行/ })).toHaveFocus());
  });

  it('取消行内评论后把焦点归还到已选择的 diff 行', async () => {
    render(<Inspector transcript={makeTranscript([workerOne])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
    expect(await screen.findByText('const b = 3;')).toBeInTheDocument();

    const selectedRow = screen.getByRole('option', { name: /第 2 行/ });
    fireEvent.click(selectedRow);
    expect(screen.getByTestId('comment-composer')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '取消行内评论' }));

    expect(screen.queryByTestId('comment-composer')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('option', { name: /第 2 行/ })).toHaveFocus());
  });

  it('选择 commit 后评论 payload 包含 scope=commit 与 commit', async () => {
    vi.mocked(api.getRunDiff).mockImplementation(async (_codeRunId, params = {}) => {
      if (params.scope === 'commit') {
        return {
          diff: commitDiff,
          scope: 'commit',
          diffStat: '1 file changed, +2 -0',
          ignoreWhitespace: false
        };
      }
      return {
        diff: sampleDiff,
        scope: 'turn',
        diffStat: '1 file changed, +2 -1',
        ignoreWhitespace: false
      };
    });
    vi.mocked(api.addComment).mockImplementation(async (_codeRunId, body) => ({
      comment: {
        ...savedComment,
        id: 'comment-commit',
        file: String(body.file || ''),
        line: Number(body.line || 0),
        lineEnd: Number(body.lineEnd || body.line || 0),
        body: String(body.body || ''),
        scope: 'commit',
        commit: String(body.commit || '')
      },
      delivery: { status: 'delivered' }
    }));

    render(<Inspector transcript={makeTranscript([workerOne])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Commits' }));
    fireEvent.click(await screen.findByRole('button', { name: /Add feature/ }));
    expect(await screen.findByText('const commitOnly = true;')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('option', { name: /第 1 行/ }));
    fireEvent.click(screen.getByRole('option', { name: /第 2 行/ }), { shiftKey: true });
    fireEvent.change(screen.getByLabelText('行内评论内容'), {
      target: { value: '提交内评论' }
    });
    fireEvent.click(screen.getByTestId('send-comment'));

    await waitFor(() => {
      expect(api.addComment).toHaveBeenCalledTimes(1);
    });
    const payload = vi.mocked(api.addComment).mock.calls[0][1];
    expect(payload).toEqual(
      expect.objectContaining({
        file: 'src/commit.ts',
        line: 1,
        lineEnd: 2,
        side: 'new',
        scope: 'commit',
        commit: 'abcdef1234567'
      })
    );
  });

  it('发送评论失败时显示 alert、保留草稿，重试复用 requestId 并成功', async () => {
    let attempts = 0;
    vi.mocked(api.addComment).mockImplementation(async (_codeRunId, body) => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error('target_not_found (404)：target dispatch not found');
      }
      return {
        comment: {
          ...savedComment,
          id: 'comment-retry',
          body: String(body.body || ''),
          requestId: String(body.requestId || ''),
          deliveryStatus: 'delivered'
        },
        delivery: { status: 'delivered' }
      };
    });

    render(<Inspector transcript={makeTranscript([workerOne])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
    expect(await screen.findByText('const b = 3;')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: /第 2 行/ }));
    const textarea = screen.getByLabelText('行内评论内容');
    fireEvent.change(textarea, { target: { value: '请保留这段草稿' } });
    fireEvent.click(screen.getByTestId('send-comment'));

    const error = await screen.findByTestId('comment-submit-error');
    expect(error).toHaveTextContent('target_not_found (404)：target dispatch not found');
    expect(textarea).toHaveValue('请保留这段草稿');
    expect(screen.getByTestId('comment-composer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '发送评论' })).not.toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '发送评论' }));
    expect(await screen.findByTestId('comment-submit-notice')).toHaveTextContent('评论已提交');
    expect(api.addComment).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.addComment).mock.calls[0][1].requestId).toBe(
      vi.mocked(api.addComment).mock.calls[1][1].requestId
    );
    expect(requestIdMock).toHaveBeenCalledTimes(1);
  });

  it('在 Changes 中打开 Push 确认：取消不发请求，确认后显示 pushConfirmedAt', async () => {
    render(<Inspector transcript={makeTranscript([workerOne])} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Changes' }));
    expect(await screen.findByText('const b = 3;')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Push…' }));
    const dialog = screen.getByRole('dialog', { name: '确认推送' });
    expect(dialog).toHaveTextContent('origin');
    expect(dialog).toHaveTextContent('feat/one');
    expect(dialog).toHaveTextContent('推送将发送提交到远端，需要明确确认');

    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByTestId('push-confirm')).not.toBeInTheDocument();
    expect(api.pushRun).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Push…' }));
    fireEvent.click(screen.getByRole('button', { name: '确认推送' }));

    await waitFor(() => {
      expect(api.pushRun).toHaveBeenCalledWith('cr-1', {
        remote: 'origin',
        confirm: true
      });
    });
    expect(await screen.findByTestId('push-success')).toHaveTextContent(
      'pushConfirmedAt：2026-12-16T01:02:03Z'
    );
  });

  it('focusRequest jumps to the requested worker and Changes tab', async () => {
    (api.listRunCommits as ReturnType<typeof vi.fn>).mockResolvedValue({ commits: [] });
    (api.listComments as ReturnType<typeof vi.fn>).mockResolvedValue({ comments: [] });
    (api.getRunDiff as ReturnType<typeof vi.fn>).mockResolvedValue({
      diff: '',
      files: [],
      range: 'turn'
    });
    const transcript = makeTranscript([workerOne, workerTwo]);
    const { rerender } = render(<Inspector transcript={transcript} />);
    expect(screen.getByTestId('inspector')).toHaveAttribute('data-active-tab', 'files');

    rerender(
      <Inspector
        transcript={transcript}
        focusRequest={{ codeRunId: 'cr-2', tab: 'changes', nonce: 10 }}
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('inspector')).toHaveAttribute('data-active-tab', 'changes');
    });
    expect(screen.getByLabelText('选择 Worker')).toHaveValue('worker-2');
  });
});
