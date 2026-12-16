import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import type { CodeRunDetail, CommitRunResult, CreatePrResult } from '../../api/types';
import { CodeRunActions } from './CodeRunActions';

vi.mock('../../api/client', () => ({
  api: {
    getCodeRunDetail: vi.fn(),
    commitRun: vi.fn(),
    createPr: vi.fn(),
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

function makeRun(overrides: Partial<CodeRunDetail> = {}): CodeRunDetail {
  return {
    id: 'cr-1',
    status: 'waiting_approval',
    prompt: '实现审阅闭环',
    branch: 'feature/review-actions',
    baseBranch: 'dev',
    committedAt: '',
    pushedAt: '',
    prUrl: '',
    mergeCommit: '',
    ...overrides
  };
}

async function waitForCommitButton(): Promise<HTMLElement> {
  return screen.findByTestId('code-run-commit');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getCodeRunDetail).mockResolvedValue({ run: makeRun() });
  vi.mocked(api.listPrWatches).mockResolvedValue({ watches: [] });
});

afterEach(() => {
  cleanup();
});

describe('CodeRunActions', () => {
  it('展示加载中态，加载失败可重试且不阻塞后续状态', async () => {
    const pending = deferred<{ run: CodeRunDetail }>();
    vi.mocked(api.getCodeRunDetail)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ run: makeRun() });
    render(<CodeRunActions codeRunId="cr-1" />);

    expect(screen.getByTestId('code-run-status')).toHaveTextContent('正在加载运行状态…');
    expect(screen.getByTestId('code-run-refresh')).toBeDisabled();

    await act(async () => {
      pending.reject(
        Object.assign(new Error('worktree_missing (409)：worktree is missing'), {
          code: 'worktree_missing',
          status: 409
        })
      );
    });

    const alert = await screen.findByTestId('code-run-load-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('工作区已不存在');
    expect(alert).toHaveTextContent('worktree_missing');
    expect(screen.getByTestId('code-run-status')).toHaveTextContent('运行状态加载失败');

    fireEvent.click(within(alert).getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(screen.getByTestId('code-run-status')).toHaveTextContent('等待审批');
    });
    expect(screen.getByTestId('code-run-status')).toHaveTextContent('待审核提交');
    expect(api.getCodeRunDetail).toHaveBeenCalledTimes(2);
  });

  it('等待审核时确认提交：取消不发请求，处理中防重复，成功展示 mergeCommit 并刷新', async () => {
    let currentRun = makeRun();
    vi.mocked(api.getCodeRunDetail).mockImplementation(async () => ({ run: currentRun }));
    const pending = deferred<CommitRunResult>();
    vi.mocked(api.commitRun).mockReturnValueOnce(pending.promise);
    const onChanged = vi.fn();
    const updatedRun = makeRun({
      status: 'done',
      committedAt: '2026-12-16T03:00:00Z',
      mergeCommit: 'abcdef1234567890abcdef1234567890abcdef12'
    });

    render(<CodeRunActions codeRunId="cr-1" onChanged={onChanged} />);
    const commitButton = await waitForCommitButton();
    expect(screen.getByTestId('code-run-status')).toHaveTextContent('等待审批');
    expect(screen.getByTestId('code-run-status')).toHaveTextContent('待审核提交');

    fireEvent.click(commitButton);
    let dialog = screen.getByRole('dialog', { name: '确认提交审核结果' });
    expect(dialog).toHaveTextContent('将校验审批绑定');
    expect(dialog).toHaveTextContent('feature/review-actions');
    expect(dialog).toHaveTextContent('dev');
    fireEvent.click(screen.getByTestId('code-run-commit-cancel'));
    expect(screen.queryByTestId('code-run-commit-modal')).not.toBeInTheDocument();
    expect(api.commitRun).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('code-run-commit'));
    dialog = screen.getByRole('dialog', { name: '确认提交审核结果' });
    fireEvent.click(screen.getByTestId('code-run-commit-confirm'));

    expect(api.commitRun).toHaveBeenCalledTimes(1);
    expect(api.commitRun).toHaveBeenCalledWith('cr-1');
    const busyButton = within(dialog).getByRole('button', { name: '提交中…' });
    expect(busyButton).toBeDisabled();
    expect(busyButton).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('code-run-commit-cancel')).toBeDisabled();
    fireEvent.click(busyButton);
    expect(api.commitRun).toHaveBeenCalledTimes(1);

    currentRun = updatedRun;
    await act(async () => {
      pending.resolve({
        ok: true,
        run: updatedRun,
        mergeCommit: updatedRun.mergeCommit
      });
    });

    const result = await screen.findByTestId('code-run-commit-result');
    expect(result).toHaveAttribute('role', 'status');
    expect(result).toHaveTextContent('提交成功');
    expect(result).toHaveTextContent('abcdef1');
    expect(screen.getByTestId('code-run-commit-confirm')).toBeDisabled();
    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledWith(
        expect.objectContaining({
          committedAt: '2026-12-16T03:00:00Z',
          mergeCommit: updatedRun.mergeCommit
        })
      );
      expect(api.getCodeRunDetail).toHaveBeenCalledTimes(2);
    });

    fireEvent.click(screen.getByTestId('code-run-commit-cancel'));
    expect(await screen.findByTestId('code-run-push')).toBeInTheDocument();
    expect(screen.queryByTestId('code-run-commit')).not.toBeInTheDocument();
  });

  it.each([
    ['not_stopped', '当前运行尚未等待审核'],
    ['worktree_not_frozen', '工作区尚未冻结'],
    ['base_mismatch', '审核后工作区内容发生变化'],
    ['diff_mismatch', '审核后工作区内容发生变化'],
    ['worktree_modified', '审核后工作区内容发生变化'],
    ['folder_not_git', '文件夹项目不适用 Git 操作']
  ])('提交错误 %s 映射为中文并保留诊断文本且可重试', async (code, friendly) => {
    vi.mocked(api.commitRun).mockRejectedValueOnce(
      Object.assign(new Error(`${code} (409)：server detail`), { code, status: 409 })
    );
    render(<CodeRunActions codeRunId="cr-1" />);

    fireEvent.click(await waitForCommitButton());
    fireEvent.click(screen.getByTestId('code-run-commit-confirm'));

    const alert = await screen.findByTestId('code-run-action-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent(friendly);
    expect(alert).toHaveTextContent(code);
    expect(alert).toHaveTextContent('server detail');
    const retry = screen.getByTestId('code-run-commit-confirm');
    expect(retry).not.toBeDisabled();
    expect(retry).toHaveTextContent('确认提交');
    expect(screen.queryByTestId('code-run-commit-result')).not.toBeInTheDocument();
  });

  it('已提交未推送时显示 Push 并调用 onOpenPush；未提供回调时禁用', async () => {
    vi.mocked(api.getCodeRunDetail).mockResolvedValue({
      run: makeRun({
        status: 'done',
        committedAt: '2026-12-16T03:00:00Z',
        mergeCommit: 'abcdef1234567'
      })
    });
    const onOpenPush = vi.fn();
    const { rerender } = render(<CodeRunActions codeRunId="cr-1" onOpenPush={onOpenPush} />);

    const pushButton = await screen.findByTestId('code-run-push');
    expect(screen.getByTestId('code-run-status')).toHaveTextContent('已提交，待推送');
    expect(screen.queryByTestId('code-run-commit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('code-run-open-pr')).not.toBeInTheDocument();
    fireEvent.click(pushButton);
    expect(onOpenPush).toHaveBeenCalledTimes(1);

    rerender(<CodeRunActions codeRunId="cr-1" />);
    expect(screen.getByTestId('code-run-push')).toBeDisabled();
  });

  it('已推送未创建 PR 时打开对话框，成功后展示安全链接并刷新详情', async () => {
    let currentRun = makeRun({
      status: 'done',
      committedAt: '2026-12-16T03:00:00Z',
      pushedAt: '2026-12-16T03:05:00Z',
      pushedRemote: 'origin',
      pushedBranch: 'feature/review-actions'
    });
    vi.mocked(api.getCodeRunDetail).mockImplementation(async () => ({ run: currentRun }));
    const pending = deferred<CreatePrResult>();
    vi.mocked(api.createPr).mockReturnValueOnce(pending.promise);
    const onChanged = vi.fn();
    const prUrl = 'https://github.com/acme/office/pull/42';

    render(<CodeRunActions codeRunId="cr-1" onChanged={onChanged} />);
    const openPr = await screen.findByTestId('code-run-open-pr');
    expect(screen.getByTestId('code-run-status')).toHaveTextContent('已推送，可创建 PR');
    expect(screen.queryByTestId('code-run-push')).not.toBeInTheDocument();
    expect(screen.queryByTestId('code-run-pr-link')).not.toBeInTheDocument();

    fireEvent.click(openPr);
    expect(screen.getByRole('dialog', { name: '创建 Pull Request' })).toBeInTheDocument();
    expect(screen.getByTestId('pr-title-input')).toHaveValue('实现审阅闭环');
    expect((screen.getByTestId('pr-body-input') as HTMLTextAreaElement).value).toContain(
      'Run: `cr-1`'
    );
    fireEvent.change(screen.getByTestId('pr-title-input'), { target: { value: '新 PR 标题' } });
    fireEvent.change(screen.getByTestId('pr-body-input'), { target: { value: 'PR 说明' } });
    fireEvent.change(screen.getByTestId('pr-base-input'), { target: { value: 'main' } });
    fireEvent.click(screen.getByTestId('pr-draft-checkbox'));
    fireEvent.click(screen.getByTestId('pr-submit'));

    expect(api.createPr).toHaveBeenCalledWith('cr-1', {
      title: '新 PR 标题',
      body: 'PR 说明',
      base: 'main',
      draft: true
    });
    expect(screen.getByTestId('pr-submit')).toBeDisabled();
    fireEvent.click(screen.getByTestId('pr-submit'));
    expect(api.createPr).toHaveBeenCalledTimes(1);

    currentRun = makeRun({
      status: 'done',
      committedAt: '2026-12-16T03:00:00Z',
      pushedAt: '2026-12-16T03:05:00Z',
      prUrl
    });
    await act(async () => {
      pending.resolve({ ok: true, url: prUrl, run: currentRun });
    });

    const resultLink = await screen.findByTestId('pr-result-link');
    expect(resultLink).toHaveAttribute('href', prUrl);
    expect(resultLink).toHaveAttribute('target', '_blank');
    expect(resultLink).toHaveAttribute('rel', 'noopener noreferrer');
    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ prUrl }));
      expect(api.getCodeRunDetail).toHaveBeenCalledTimes(2);
    });
    fireEvent.click(screen.getByTestId('pr-cancel'));

    const prLink = await screen.findByTestId('code-run-pr-link');
    expect(prLink).toHaveAttribute('href', prUrl);
    expect(prLink).toHaveAttribute('title', prUrl);
    expect(prLink).toHaveAttribute('target', '_blank');
    expect(prLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(prLink).toHaveTextContent('在 GitHub 查看 PR');
    expect(prLink).toHaveTextContent(prUrl);
    expect(screen.queryByTestId('code-run-open-pr')).not.toBeInTheDocument();
  });

  it('已有 https prUrl 时展示外链且不显示重复创建按钮', async () => {
    const prUrl = 'https://github.com/acme/office/pull/7';
    vi.mocked(api.getCodeRunDetail).mockResolvedValue({
      run: makeRun({ prUrl })
    });
    render(<CodeRunActions codeRunId="cr-1" />);

    const link = await screen.findByTestId('code-run-pr-link');
    expect(screen.getByTestId('code-run-status')).toHaveTextContent('PR 已创建');
    expect(link).toHaveAttribute('href', prUrl);
    expect(link).toHaveAttribute('title', prUrl);
    expect(screen.queryByTestId('code-run-open-pr')).not.toBeInTheDocument();
    expect(screen.queryByTestId('code-run-push')).not.toBeInTheDocument();
  });

  it('有安全 PR 链接时挂载 PR 看护并传入 runId，缺 runId 不自动请求', async () => {
    const prUrl = 'https://github.com/acme/office/pull/8';
    vi.mocked(api.getCodeRunDetail).mockResolvedValue({
      run: makeRun({ prUrl })
    });
    vi.mocked(api.listPrWatches).mockResolvedValue({ watches: [] });
    const { rerender } = render(<CodeRunActions codeRunId="cr-1" runId="orch-1" />);

    expect(await screen.findByTestId('pr-watch-start')).toBeInTheDocument();
    expect(api.listPrWatches).toHaveBeenCalledTimes(1);
    expect(api.listPrWatches).toHaveBeenCalledWith('orch-1');

    rerender(<CodeRunActions codeRunId="cr-1" runId="" />);
    await waitFor(() => {
      expect(screen.getByTestId('pr-watch-start')).toBeDisabled();
    });
    expect(screen.getByText(/缺少运行 ID/)).toBeInTheDocument();
    expect(api.listPrWatches).toHaveBeenCalledTimes(1);
  });

  it('没有 PR 链接时不渲染 PR 看护也不查询 watch', async () => {
    render(<CodeRunActions codeRunId="cr-1" runId="orch-1" />);

    expect(await screen.findByTestId('code-run-status')).toHaveTextContent('待审核提交');
    expect(screen.queryByTestId('pr-watch-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('pr-watch-start')).not.toBeInTheDocument();
    expect(api.listPrWatches).not.toHaveBeenCalled();
  });

  it.each(['javascript:alert(1)', 'file:///tmp/pr', 'data:text/html,pr'])(
    '危险 prUrl %s 不生成可点击链接',
    async (prUrl) => {
      vi.mocked(api.getCodeRunDetail).mockResolvedValue({
        run: makeRun({ prUrl })
      });
      render(<CodeRunActions codeRunId="cr-1" />);

      const invalid = await screen.findByTestId('code-run-pr-invalid');
      expect(invalid).toHaveTextContent('PR 已创建');
      expect(invalid).toHaveTextContent(prUrl);
      expect(screen.queryByTestId('code-run-pr-link')).not.toBeInTheDocument();
      expect(within(screen.getByTestId('code-run-actions')).queryByRole('link')).toBeNull();
    }
  );

  it('folder 项目不误显示 Git 操作按钮', async () => {
    vi.mocked(api.getCodeRunDetail).mockResolvedValue({
      run: makeRun({
        projectMode: 'folder',
        worktreeMode: 'folder',
        worktreeState: 'folder'
      })
    });
    render(<CodeRunActions codeRunId="cr-1" />);

    expect(await screen.findByTestId('code-run-status')).toHaveTextContent(
      '文件夹项目，不支持 Git 提交/推送/PR'
    );
    expect(screen.queryByTestId('code-run-commit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('code-run-push')).not.toBeInTheDocument();
    expect(screen.queryByTestId('code-run-open-pr')).not.toBeInTheDocument();
  });

  it('codeRunId 变化时忽略旧请求响应', async () => {
    const oldRequest = deferred<{ run: CodeRunDetail }>();
    const newRequest = deferred<{ run: CodeRunDetail }>();
    vi.mocked(api.getCodeRunDetail)
      .mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(newRequest.promise);
    const { rerender } = render(<CodeRunActions codeRunId="cr-old" />);

    rerender(<CodeRunActions codeRunId="cr-new" />);
    await act(async () => {
      newRequest.resolve({ run: makeRun({ id: 'cr-new', status: 'waiting_approval' }) });
    });
    expect(await screen.findByTestId('code-run-commit')).toBeInTheDocument();

    await act(async () => {
      oldRequest.resolve({
        run: makeRun({
          id: 'cr-old',
          status: 'done',
          committedAt: '2026-12-16T03:00:00Z',
          pushedAt: '2026-12-16T03:05:00Z'
        })
      });
    });
    expect(screen.queryByTestId('code-run-open-pr')).not.toBeInTheDocument();
    expect(screen.getByTestId('code-run-status')).toHaveTextContent('待审核提交');
  });

  it('390px 结构下状态、刷新与长链接均使用可收缩容器', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const longUrl =
      'https://github.com/acme/office/pull/12345678901234567890?review=very-long-query-value';
    vi.mocked(api.getCodeRunDetail).mockResolvedValue({
      run: makeRun({ branch: 'feature/very-long-branch-name', prUrl: longUrl })
    });
    try {
      render(<CodeRunActions codeRunId="cr-1" />);
      const root = await screen.findByTestId('code-run-actions');
      expect(root.querySelector('.ao-run-actions__status-row')).not.toBeNull();
      expect(root.querySelector('.ao-run-actions__controls')).not.toBeNull();
      const link = screen.getByTestId('code-run-pr-link');
      expect(link).toHaveAttribute('title', longUrl);
      expect(link.closest('.ao-run-actions__controls')).not.toBeNull();
      expect(link).not.toHaveStyle({ width: '500px' });
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });
});
