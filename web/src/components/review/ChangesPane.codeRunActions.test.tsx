import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import type { CodeRunDetail, CommitRunResult, Worker } from '../../api/types';
import { ChangesPane } from '../inspector/ChangesPane';

vi.mock('../../api/client', () => ({
  api: {
    getCodeRunDetail: vi.fn(),
    commitRun: vi.fn(),
    createPr: vi.fn(),
    pushRun: vi.fn(),
    getRunDiff: vi.fn(),
    listRunCommits: vi.fn(),
    listComments: vi.fn(),
    addComment: vi.fn(),
    listPrWatches: vi.fn(),
    createPrWatch: vi.fn(),
    getPrWatch: vi.fn(),
    checkPrWatch: vi.fn(),
    togglePrWatch: vi.fn(),
    deletePrWatch: vi.fn()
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

const worker: Worker = {
  id: 'dispatch-1',
  runId: 'orch-1',
  taskId: 'task-1',
  codeRunId: 'cr-1',
  branch: 'feature/review-actions',
  status: 'done'
};

const sampleDiff = `diff --git a/src/review.ts b/src/review.ts
index 1111111..2222222 100644
--- a/src/review.ts
+++ b/src/review.ts
@@ -0,0 +1 @@
+export const reviewed = true;`;

function makeRun(overrides: Partial<CodeRunDetail> = {}): CodeRunDetail {
  return {
    id: 'cr-1',
    status: 'waiting_approval',
    prompt: '审阅闭环集成测试',
    branch: 'feature/review-actions',
    baseBranch: 'dev',
    committedAt: '',
    pushedAt: '',
    prUrl: '',
    mergeCommit: '',
    ...overrides
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getRunDiff).mockResolvedValue({
    diff: sampleDiff,
    diffStat: '1 file changed, +1 -0',
    branch: worker.branch,
    ignoreWhitespace: false
  });
  vi.mocked(api.listComments).mockResolvedValue({ comments: [] });
  vi.mocked(api.listRunCommits).mockResolvedValue({ commits: [] });
  vi.mocked(api.listPrWatches).mockResolvedValue({ watches: [] });
});

afterEach(() => {
  cleanup();
});

describe('ChangesPane 与 CodeRunActions', () => {
  it('提交后刷新 diff，Push 成功后刷新动作区到 PR 入口，并保留旧 open-push', async () => {
    let currentRun = makeRun();
    vi.mocked(api.getCodeRunDetail).mockImplementation(async () => ({ run: currentRun }));
    const pendingCommit = deferred<CommitRunResult>();
    vi.mocked(api.commitRun).mockReturnValueOnce(pendingCommit.promise);

    render(<ChangesPane codeRunId="cr-1" orchestrationRunId="orch-1" worker={worker} />);

    expect(await screen.findByTestId('open-push')).toBeInTheDocument();
    await waitFor(() => expect(api.getRunDiff).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('code-run-commit')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Commits' }));
    await waitFor(() => expect(api.listRunCommits).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: '本轮' }));
    await waitFor(() => expect(api.getRunDiff).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByTestId('code-run-commit'));
    fireEvent.click(screen.getByTestId('code-run-commit-confirm'));
    expect(api.commitRun).toHaveBeenCalledWith('cr-1');

    currentRun = makeRun({
      status: 'done',
      committedAt: '2026-12-16T03:00:00Z',
      mergeCommit: 'abcdef1234567890abcdef1234567890abcdef12'
    });
    await act(async () => {
      pendingCommit.resolve({
        ok: true,
        run: currentRun,
        mergeCommit: currentRun.mergeCommit
      });
    });

    expect(await screen.findByTestId('code-run-commit-result')).toHaveTextContent('abcdef1');
    await waitFor(() => {
      expect(api.getRunDiff).toHaveBeenCalledTimes(3);
      expect(api.listRunCommits).toHaveBeenCalledTimes(2);
    });
    fireEvent.click(screen.getByTestId('code-run-commit-cancel'));
    expect(await screen.findByTestId('code-run-push')).toBeInTheDocument();
    expect(screen.getByTestId('open-push')).toBeInTheDocument();

    const pendingPush = deferred<Record<string, unknown>>();
    vi.mocked(api.pushRun).mockReturnValueOnce(pendingPush.promise);
    fireEvent.click(screen.getByTestId('code-run-push'));
    expect(screen.getByRole('dialog', { name: '确认推送' })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('confirm-push'));
    expect(api.pushRun).toHaveBeenCalledWith('cr-1', { remote: 'origin', confirm: true });

    currentRun = makeRun({
      status: 'done',
      committedAt: '2026-12-16T03:00:00Z',
      pushedAt: '2026-12-16T03:05:00Z',
      pushedRemote: 'origin',
      pushedBranch: 'feature/review-actions'
    });
    await act(async () => {
      pendingPush.resolve({
        ok: true,
        run: currentRun,
        output: 'Everything up-to-date'
      });
    });

    expect(await screen.findByTestId('push-success')).toHaveTextContent('推送成功');
    await waitFor(() => {
      expect(api.getCodeRunDetail).toHaveBeenCalledTimes(3);
    });
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(await screen.findByTestId('code-run-open-pr')).toBeInTheDocument();
    expect(screen.queryByTestId('code-run-push')).not.toBeInTheDocument();
    expect(screen.getByTestId('open-push')).toBeInTheDocument();
  });

  it('已有 PR 时将 orchestrationRunId 传给 PR 看护面板并查询 watches', async () => {
    const prUrl = 'https://github.com/acme/office/pull/9';
    vi.mocked(api.getCodeRunDetail).mockResolvedValue({
      run: makeRun({
        status: 'done',
        committedAt: '2026-12-16T03:00:00Z',
        pushedAt: '2026-12-16T03:05:00Z',
        prUrl
      })
    });
    vi.mocked(api.listPrWatches).mockResolvedValue({
      watches: [
        {
          id: 'watch-integration',
          runId: 'orch-1',
          codeRunId: 'cr-1',
          prUrl,
          branch: 'feature/review-actions',
          enabled: true,
          createdAt: '2026-12-16T03:00:00Z',
          updatedAt: '2026-12-16T03:00:00Z',
          lastStatus: {
            state: 'OPEN',
            reviewDecision: 'APPROVED',
            checks: { total: 1, passing: 1, failing: 0, pending: 0, skipped: 0 },
            failingChecks: [],
            commentsCount: 0,
            reviewsCount: 1
          }
        }
      ]
    });
    render(<ChangesPane codeRunId="cr-1" orchestrationRunId="orch-1" worker={worker} />);

    const card = await screen.findByTestId('pr-watch-card');
    expect(card).toHaveAttribute('data-watch-id', 'watch-integration');
    expect(card).toHaveTextContent('看护中');
    expect(api.listPrWatches).toHaveBeenCalledTimes(1);
    expect(api.listPrWatches).toHaveBeenCalledWith('orch-1');
    expect(screen.getByTestId('pr-watch-panel')).toBeInTheDocument();
    expect(screen.getByTestId('code-run-pr-link')).toHaveAttribute('href', prUrl);
  });
});
