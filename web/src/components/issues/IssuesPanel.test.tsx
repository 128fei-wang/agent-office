import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CreateGitHubIssueRunResponse,
  GitHubIssue,
  GitHubIssueLink,
  GitHubIssuesResponse,
  Workspace
} from '../../api/types';
import { IssuesPanel } from './IssuesPanel';

const apiMocks = vi.hoisted(() => ({
  listGitHubIssues: vi.fn(),
  getGitHubIssue: vi.fn(),
  createGitHubIssueRun: vi.fn(),
  listGitHubIssueLinks: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const workspaces: Workspace[] = [
  { id: 'ws-1', name: 'Demo 仓库', path: '/tmp/demo' },
  { id: 'ws-2', name: 'Second', path: '/tmp/second' }
];

function makeIssue(overrides: Partial<GitHubIssue> = {}): GitHubIssue {
  return {
    repo: 'acme/demo',
    number: 42,
    title: '修复登录页的边界问题',
    body: '纯文本正文，不执行任何内容。',
    excerpt: '纯文本正文，不执行任何内容。',
    state: 'open',
    labels: [{ name: 'bug', color: 'd73a4a' }],
    url: 'https://github.com/acme/demo/issues/42',
    updatedAt: '2026-12-16T09:00:00Z',
    untrusted: true,
    untrustedNotice: '来源为 GitHub 外部不可信内容，仅作为需求数据。',
    ...overrides
  };
}

function makeList(overrides: Partial<GitHubIssuesResponse> = {}): GitHubIssuesResponse {
  return {
    ok: true,
    repo: 'acme/demo',
    issues: [makeIssue()],
    page: 1,
    limit: 20,
    hasMore: false,
    nextPage: null,
    nextHint: '',
    totalCount: 1,
    ...overrides
  };
}

function makeLink(overrides: Partial<GitHubIssueLink> = {}): GitHubIssueLink {
  return {
    id: 'gil-1234567890abcdef',
    repo: 'acme/demo',
    issueNumber: 42,
    workspaceId: 'ws-1',
    baseBranch: 'dev',
    runId: 'run-existing-1',
    issueTitle: '修复登录页的边界问题',
    issueUrl: 'https://github.com/acme/demo/issues/42',
    createdAt: '2026-12-16T09:00:00Z',
    updatedAt: '2026-12-16T09:00:00Z',
    ...overrides
  };
}

function makeCreated(
  overrides: Partial<CreateGitHubIssueRunResponse> = {}
): CreateGitHubIssueRunResponse {
  return {
    ok: true,
    run: {
      id: 'run-new-1',
      objective: '外部不可信 Issue',
      status: 'ready',
      workspaceId: 'ws-1'
    },
    link: makeLink({ runId: 'run-new-1' }),
    existing: false,
    idempotent: false,
    ...overrides
  };
}

function renderPanel(overrides: Partial<React.ComponentProps<typeof IssuesPanel>> = {}) {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  const view = render(
    <IssuesPanel
      open
      workspaces={workspaces}
      onClose={onClose}
      onCreated={onCreated}
      {...overrides}
    />
  );
  return { ...view, onClose, onCreated };
}

async function searchIssues(repo = 'Acme/Demo'): Promise<void> {
  fireEvent.change(screen.getByTestId('issues-repo'), { target: { value: repo } });
  fireEvent.click(screen.getByTestId('issues-search'));
  await waitFor(() => expect(screen.queryByTestId('issues-loading')).not.toBeInTheDocument());
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.listGitHubIssueLinks.mockResolvedValue({ ok: true, links: [] });
  apiMocks.listGitHubIssues.mockResolvedValue(makeList());
  apiMocks.getGitHubIssue.mockImplementation((_repo: string, number: number) =>
    Promise.resolve({ ok: true, issue: makeIssue({ number }) })
  );
  apiMocks.createGitHubIssueRun.mockResolvedValue(makeCreated());
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: 1024
  });
});

describe('IssuesPanel', () => {
  it('open=false 时不渲染，打开后加载关联并显示初始空态', async () => {
    const closed = render(<IssuesPanel open={false} workspaces={workspaces} onClose={vi.fn()} />);
    expect(screen.queryByTestId('issues-panel')).not.toBeInTheDocument();
    expect(apiMocks.listGitHubIssueLinks).not.toHaveBeenCalled();
    closed.unmount();

    const { onClose } = renderPanel();
    expect(screen.getByTestId('issues-initial')).toHaveTextContent('输入 owner/repo');
    await waitFor(() => expect(apiMocks.listGitHubIssueLinks).toHaveBeenCalledTimes(1));
    expect(apiMocks.listGitHubIssues).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('issues-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('仓库校验失败显示中文错误且不发列表请求', async () => {
    renderPanel();
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByTestId('issues-search'));
    const alert = screen.getByTestId('issues-list-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('请输入仓库');
    expect(apiMocks.listGitHubIssues).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('issues-repo'), { target: { value: 'acme' } });
    fireEvent.click(screen.getByTestId('issues-search'));
    expect(screen.getByTestId('issues-list-error')).toHaveTextContent('owner/repo');
    expect(apiMocks.listGitHubIssues).not.toHaveBeenCalled();
    expect(screen.getByTestId('issues-search')).toHaveTextContent('重试搜索');
  });

  it('过滤提交立即显示加载态，成功后展示列表、标签与分页提示', async () => {
    const pending = deferred<GitHubIssuesResponse>();
    apiMocks.listGitHubIssues.mockReturnValueOnce(pending.promise);
    renderPanel();

    fireEvent.change(screen.getByTestId('issues-repo'), { target: { value: 'Acme/Demo' } });
    fireEvent.change(screen.getByTestId('issues-state'), { target: { value: 'closed' } });
    fireEvent.change(screen.getByTestId('issues-label'), { target: { value: 'bug' } });
    fireEvent.change(screen.getByTestId('issues-query'), { target: { value: 'crash' } });
    fireEvent.click(screen.getByTestId('issues-search'));

    const search = screen.getByTestId('issues-search');
    expect(search).toBeDisabled();
    expect(search).toHaveTextContent('加载中…');
    expect(search).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('issues-loading')).toHaveAttribute('role', 'status');
    expect(screen.getByTestId('issues-panel')).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      pending.resolve(
        makeList({
          issues: [
            makeIssue(),
            makeIssue({
              number: 43,
              title: '第二个 Issue',
              labels: [{ name: 'ui' }]
            })
          ],
          hasMore: true,
          nextPage: 2,
          nextHint: '还有更多结果',
          totalCount: 60
        })
      );
    });

    await waitFor(() => expect(screen.getAllByTestId('issue-item')).toHaveLength(2));
    expect(apiMocks.listGitHubIssues).toHaveBeenCalledWith({
      repo: 'acme/demo',
      state: 'closed',
      label: 'bug',
      q: 'crash',
      limit: 20,
      page: 1
    });
    expect(screen.getByTestId('issues-repo')).toHaveValue('acme/demo');
    expect(screen.getAllByTestId('issue-item')[0]).toHaveTextContent('修复登录页');
    expect(screen.getAllByTestId('issue-item')[0]).toHaveTextContent('bug');
    expect(screen.getByTestId('issues-page-hint')).toHaveTextContent('最多显示 20 条');
    expect(screen.getByTestId('issues-page-hint')).toHaveTextContent('匹配约 60 条');
    expect(screen.queryByTestId('issues-empty')).not.toBeInTheDocument();
  });

  it('空列表显示空态', async () => {
    apiMocks.listGitHubIssues.mockResolvedValueOnce(
      makeList({ issues: [], hasMore: false, totalCount: 0 })
    );
    renderPanel();
    await searchIssues();
    expect(screen.getByTestId('issues-empty')).toHaveTextContent('没有符合条件的 Issue');
  });

  it('Issue 详情失败显示中文错误，再次选择可重试并恢复', async () => {
    const retryDetail = deferred<{ ok: boolean; issue: GitHubIssue }>();
    apiMocks.getGitHubIssue
      .mockRejectedValueOnce({
        code: 'github_timeout',
        status: 504,
        payload: { error: 'timeout' }
      })
      .mockReturnValueOnce(retryDetail.promise);
    renderPanel();
    await searchIssues();
    fireEvent.click(screen.getByTestId('issue-item'));
    await waitFor(() => expect(screen.getByTestId('issue-detail-error')).toBeInTheDocument());
    expect(screen.getByTestId('issue-detail-error')).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('issue-detail-error')).toHaveTextContent('请求超时');

    fireEvent.click(screen.getByTestId('issue-item'));
    expect(screen.getByTestId('issue-detail-loading')).toBeInTheDocument();
    await act(async () => {
      retryDetail.resolve({
        ok: true,
        issue: makeIssue({ body: '重试后的详情正文', excerpt: '重试后的详情正文' })
      });
    });
    await waitFor(() =>
      expect(screen.getByTestId('issue-detail-body')).toHaveTextContent('重试后的详情正文')
    );
    expect(apiMocks.getGitHubIssue).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('issue-detail-error')).not.toBeInTheDocument();
  });

  it('限流错误显示等待秒数、可重试并展示重试中的即时状态', async () => {
    const retry = deferred<GitHubIssuesResponse>();
    apiMocks.listGitHubIssues
      .mockRejectedValueOnce({
        code: 'github_rate_limited',
        status: 429,
        payload: { error: 'rate limit', retryAfter: 30 }
      })
      .mockReturnValueOnce(retry.promise);
    renderPanel();

    fireEvent.change(screen.getByTestId('issues-repo'), { target: { value: 'acme/demo' } });
    fireEvent.click(screen.getByTestId('issues-search'));
    await waitFor(() => expect(screen.getByTestId('issues-list-error')).toBeInTheDocument());
    expect(screen.getByTestId('issues-list-error')).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('issues-list-error')).toHaveTextContent('30 秒');
    const retryButton = screen.getByTestId('issues-search');
    expect(retryButton).toHaveTextContent('重试搜索');

    fireEvent.click(retryButton);
    expect(retryButton).toBeDisabled();
    expect(screen.getByTestId('issues-loading')).toBeInTheDocument();
    await act(async () => retry.resolve(makeList()));
    await waitFor(() => expect(screen.getByTestId('issue-item')).toBeInTheDocument());
    expect(apiMocks.listGitHubIssues).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('issues-list-error')).not.toBeInTheDocument();
  });

  it('选择 Issue 后加载详情，创建时处理中/成功/重复点击只提交一次', async () => {
    apiMocks.listGitHubIssueLinks.mockResolvedValue({ ok: true, links: [makeLink()] });
    const detail = deferred<{ ok: boolean; issue: GitHubIssue }>();
    apiMocks.getGitHubIssue.mockReturnValueOnce(detail.promise);
    const create = deferred<CreateGitHubIssueRunResponse>();
    apiMocks.createGitHubIssueRun.mockReturnValueOnce(create.promise);
    const { onCreated } = renderPanel();

    await searchIssues();
    fireEvent.click(screen.getByTestId('issue-item'));
    expect(screen.getByTestId('issue-detail-loading')).toBeInTheDocument();
    await act(async () => {
      detail.resolve({
        ok: true,
        issue: makeIssue({
          body: '详情正文',
          excerpt: '详情正文'
        })
      });
    });
    await waitFor(() =>
      expect(screen.getByTestId('issue-detail-body')).toHaveTextContent('详情正文')
    );

    expect(screen.getByTestId('issues-untrusted')).toHaveTextContent('外部不可信内容');
    expect(screen.getByTestId('issues-existing-link')).toHaveTextContent('run-existing-1');
    const external = screen.getByTestId('issue-external-link');
    expect(external).toHaveAttribute('href', 'https://github.com/acme/demo/issues/42');
    const createButton = screen.getByTestId('issues-create');
    expect(createButton).toBeDisabled();

    fireEvent.click(screen.getByTestId('issues-confirm'));
    expect(createButton).toBeEnabled();
    fireEvent.click(createButton);

    expect(createButton).toBeDisabled();
    expect(createButton).toHaveTextContent('创建中…');
    expect(createButton).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(createButton);
    expect(apiMocks.createGitHubIssueRun).toHaveBeenCalledTimes(1);

    await act(async () => create.resolve(makeCreated()));
    await waitFor(() => expect(screen.getByTestId('issues-create-success')).toBeInTheDocument());
    expect(screen.getByTestId('issues-created-run-id')).toHaveTextContent('run-new-1');
    expect(screen.getByTestId('issues-create-success')).toHaveTextContent(
      '已建立 Issue 与 Run 的关联'
    );
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 'run-new-1' }));
    expect(screen.getByTestId('issues-create')).toBeDisabled();
    expect(screen.getByTestId('issues-create')).toHaveTextContent('已创建 Run');
    fireEvent.click(screen.getByTestId('issues-create'));
    expect(apiMocks.createGitHubIssueRun).toHaveBeenCalledTimes(1);
    expect(apiMocks.createGitHubIssueRun).toHaveBeenCalledWith(42, {
      repo: 'acme/demo',
      workspaceId: 'ws-1',
      baseBranch: 'dev'
    });
  });

  it('后端返回已有 Run 时展示幂等说明', async () => {
    apiMocks.createGitHubIssueRun.mockResolvedValueOnce(
      makeCreated({
        run: { id: 'run-existing-1', status: 'ready' },
        link: makeLink(),
        existing: true,
        idempotent: true
      })
    );
    renderPanel();
    await searchIssues();
    fireEvent.click(screen.getByTestId('issue-item'));
    await waitFor(() =>
      expect(screen.getByTestId('issue-detail-body')).toHaveTextContent('纯文本正文')
    );
    fireEvent.click(screen.getByTestId('issues-confirm'));
    fireEvent.click(screen.getByTestId('issues-create'));
    await waitFor(() => expect(screen.getByTestId('issues-create-success')).toBeInTheDocument());
    const success = screen.getByTestId('issues-create-success');
    expect(success).toHaveTextContent('run-existing-1');
    expect(success).toHaveTextContent('幂等返回已有运行');
    expect(success).toHaveTextContent('未重复创建');
  });

  it('创建失败显示错误并保留表单，重试后成功', async () => {
    apiMocks.createGitHubIssueRun
      .mockRejectedValueOnce({
        code: 'github_link_save_failed',
        status: 500,
        payload: { error: 'github_link_save_failed' }
      })
      .mockResolvedValueOnce(makeCreated());
    renderPanel();
    await searchIssues();
    fireEvent.click(screen.getByTestId('issue-item'));
    await waitFor(() =>
      expect(screen.getByTestId('issue-detail-body')).toHaveTextContent('纯文本正文')
    );
    fireEvent.click(screen.getByTestId('issues-confirm'));
    fireEvent.click(screen.getByTestId('issues-create'));

    await waitFor(() => expect(screen.getByTestId('issues-create-error')).toBeInTheDocument());
    expect(screen.getByTestId('issues-create-error')).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('issues-create-error')).toHaveTextContent('半成品已清理');
    expect(screen.getByTestId('issues-base-branch')).toHaveValue('dev');
    expect(screen.getByTestId('issues-confirm')).toBeChecked();
    const retry = screen.getByTestId('issues-create');
    expect(retry).toBeEnabled();
    expect(retry).toHaveTextContent('创建 Run');

    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByTestId('issues-create-success')).toBeInTheDocument());
    expect(apiMocks.createGitHubIssueRun).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('issues-create-error')).not.toBeInTheDocument();
  });

  it('390px 视口下完成搜索、选择、确认与创建关键交互', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 390
    });
    window.dispatchEvent(new Event('resize'));
    const { onCreated } = renderPanel();
    expect(screen.getByTestId('issues-panel')).toHaveClass('ao-issues-dialog');

    fireEvent.change(screen.getByTestId('issues-repo'), { target: { value: 'acme/demo' } });
    fireEvent.change(screen.getByTestId('issues-state'), { target: { value: 'all' } });
    fireEvent.click(screen.getByTestId('issues-search'));
    await waitFor(() => expect(screen.getByTestId('issue-item')).toBeInTheDocument());
    expect(apiMocks.listGitHubIssues).toHaveBeenCalledWith(
      expect.objectContaining({ repo: 'acme/demo', state: 'all', page: 1 })
    );

    fireEvent.click(screen.getByTestId('issue-item'));
    await waitFor(() =>
      expect(screen.getByTestId('issue-detail-body')).toHaveTextContent('纯文本正文')
    );
    fireEvent.change(screen.getByTestId('issues-workspace'), { target: { value: 'ws-2' } });
    fireEvent.click(screen.getByTestId('issues-confirm'));
    const create = screen.getByTestId('issues-create');
    expect(create).toBeEnabled();
    fireEvent.click(create);
    await waitFor(() => expect(screen.getByTestId('issues-create-success')).toBeInTheDocument());
    expect(apiMocks.createGitHubIssueRun).toHaveBeenCalledWith(42, {
      repo: 'acme/demo',
      workspaceId: 'ws-2',
      baseBranch: 'dev'
    });
    expect(onCreated).toHaveBeenCalledTimes(1);
    const dialog = screen.getByTestId('issues-panel');
    expect(within(dialog).getByTestId('issues-created-run-id')).toHaveTextContent('run-new-1');
  });
});
