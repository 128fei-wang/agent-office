import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CommitResult,
  CreateMultiRepoPrRollupResult,
  CreateTaskFolderResult,
  MultiRepoPrRollup,
  MultiRepoPrRollupRecord,
  MultiRepoProject,
  ReleaseResult,
  ScanResult,
  TaskFolderDetail,
  TaskFolderInspect,
  TaskFolderSummary
} from '../../api/types';
import { MultiRepoModal } from './MultiRepoModal';

const apiMocks = vi.hoisted(() => ({
  scanMultiRepo: vi.fn(),
  createMultiRepoProject: vi.fn(),
  listMultiRepoProjects: vi.fn(),
  getMultiRepoProject: vi.fn(),
  deleteMultiRepoProject: vi.fn(),
  listMultiRepoTaskFolders: vi.fn(),
  createMultiRepoTaskFolder: vi.fn(),
  getMultiRepoTaskFolder: vi.fn(),
  commitMultiRepoTaskFolder: vi.fn(),
  releaseMultiRepoTaskFolder: vi.fn(),
  getMultiRepoPrRollup: vi.fn(),
  createMultiRepoPrRollup: vi.fn()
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

function apiError(
  code: string,
  message: string,
  payload: Record<string, unknown> = {},
  status = 409
): Error {
  return Object.assign(new Error(message), {
    code,
    status,
    payload: { error: message, code, ...payload }
  });
}

const scannedMembers: ScanResult['members'] = [
  {
    name: 'service-a',
    path: '/workspace-parent/service-a',
    kind: 'git',
    baseBranch: 'main',
    remote: 'origin'
  },
  {
    name: 'service-b',
    path: '/workspace-parent/service-b',
    kind: 'git',
    baseBranch: 'develop',
    remote: ''
  },
  {
    name: 'shared-docs',
    path: '/workspace-parent/shared-docs',
    kind: 'dir',
    baseBranch: '',
    remote: ''
  }
];

const scanResult: ScanResult = {
  root: '/workspace-parent',
  members: scannedMembers
};

const projectA: MultiRepoProject = {
  id: 'mp-a',
  name: 'workspace-parent',
  root: '/workspace-parent',
  members: scannedMembers,
  createdAt: '2026-12-16T09:00:00Z',
  updatedAt: '2026-12-16T09:00:00Z',
  activeTaskFolderCount: 1
};

const projectB: MultiRepoProject = {
  id: 'mp-b',
  name: 'workspace-beta',
  root: '/workspace-beta',
  members: [
    {
      name: 'web',
      path: '/workspace-beta/web',
      kind: 'git',
      baseBranch: 'dev',
      remote: 'origin'
    }
  ],
  createdAt: '2026-12-16T09:10:00Z',
  updatedAt: '2026-12-16T09:10:00Z',
  activeTaskFolderCount: 0
};

const activeFolder: TaskFolderSummary = {
  id: 'tf-active',
  projectId: projectA.id,
  branch: 'feature/a',
  path: '/state/multi/mp-a/tf-active',
  workspaceId: 'ws-a',
  status: 'active',
  createdAt: '2026-12-16T09:20:00Z',
  updatedAt: '2026-12-16T09:20:00Z',
  releasedAt: '',
  members: [
    {
      name: 'service-a',
      path: '/state/multi/mp-a/tf-active/service-a',
      kind: 'git',
      baseBranch: 'main',
      remote: 'origin',
      sourcePath: '/workspace-parent/service-a',
      branch: 'feature/a',
      baseCommit: '0123456789abcdef0123456789abcdef01234567'
    }
  ]
};

const releasedFolder: TaskFolderSummary = {
  ...activeFolder,
  id: 'tf-released',
  branch: 'feature/old',
  path: '/state/multi/mp-a/tf-released',
  workspaceId: 'ws-old',
  status: 'released',
  releasedAt: '2026-12-15T09:20:00Z'
};

const activeInspect: TaskFolderInspect = {
  taskFolderId: activeFolder.id,
  branch: activeFolder.branch,
  path: activeFolder.path,
  clean: false,
  members: [
    {
      name: 'service-a',
      kind: 'git',
      path: `${activeFolder.path}/service-a`,
      branch: 'feature/a',
      baseBranch: 'main',
      baseCommit: '0123456789abcdef0123456789abcdef01234567',
      exists: true,
      head: 'abc1234',
      dirty: true,
      dirtyFiles: ['README.md'],
      ahead: 2,
      diffStat: 'README.md | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)',
      status: 'worktree'
    },
    {
      name: 'service-b',
      kind: 'git',
      path: `${activeFolder.path}/service-b`,
      branch: 'feature/a',
      baseBranch: 'develop',
      baseCommit: 'fedcba9876543210fedcba9876543210fedcba98',
      exists: true,
      head: 'def5678',
      dirty: false,
      dirtyFiles: [],
      ahead: 0,
      diffStat: '',
      status: 'worktree'
    },
    {
      name: 'shared-docs',
      kind: 'dir',
      path: `${activeFolder.path}/shared-docs`,
      branch: '',
      baseBranch: '',
      baseCommit: '',
      exists: true,
      dirty: false,
      dirtyFiles: [],
      status: 'linked'
    }
  ]
};

const activeDetail: TaskFolderDetail = {
  taskFolder: activeFolder,
  inspect: activeInspect
};

const releasedInspect: TaskFolderInspect = {
  taskFolderId: releasedFolder.id,
  branch: releasedFolder.branch,
  path: releasedFolder.path,
  clean: false,
  members: [
    {
      ...activeInspect.members[0],
      path: `${releasedFolder.path}/service-a`,
      exists: false,
      dirty: false,
      dirtyFiles: [],
      ahead: 0,
      diffStat: '',
      status: 'missing'
    }
  ]
};

const releasedDetail: TaskFolderDetail = {
  taskFolder: releasedFolder,
  inspect: releasedInspect
};

const prRollupFixture: MultiRepoPrRollup = {
  taskFolderId: activeFolder.id,
  branch: activeFolder.branch,
  path: activeFolder.path,
  clean: false,
  summary: {
    total: 3,
    git: 2,
    dir: 1,
    dirty: 1,
    missing: 0,
    createable: 1,
    existing: 1,
    blocked: 0,
    commits: 2,
    files: 3,
    additions: 4,
    deletions: 1
  },
  members: [
    {
      name: 'service-a',
      kind: 'git',
      path: `${activeFolder.path}/service-a`,
      status: 'worktree',
      exists: true,
      branch: 'feature/a',
      baseBranch: 'main',
      baseCommit: '0123456789abcdef0123456789abcdef01234567',
      head: 'abc1234',
      headSha: '1111111111111111111111111111111111111111',
      dirty: true,
      dirtyFiles: ['README.md'],
      ahead: 1,
      commits: [
        {
          sha: '1111111111111111111111111111111111111111',
          shortSha: 'abc1234',
          subject: 'ready feature'
        }
      ],
      remote: 'origin',
      remoteStatus: 'present',
      remoteBranchExists: true,
      remoteHead: '1111111111111111111111111111111111111111',
      remoteMatchesHead: true,
      changes: {
        files: 2,
        additions: 4,
        deletions: 1,
        binary: 0,
        items: [{ path: 'README.md', additions: 4, deletions: 1, binary: false }],
        ignoredPaths: 0,
        truncated: false,
        diffStat: 'README.md | 5 +++--'
      },
      diffStat: 'README.md | 5 +++--',
      prState: 'ready',
      createable: true,
      reason: '',
      prUrl: 'javascript:alert(1)'
    },
    {
      name: 'service-b',
      kind: 'git',
      path: `${activeFolder.path}/service-b`,
      status: 'worktree',
      exists: true,
      branch: 'feature/a',
      baseBranch: 'develop',
      baseCommit: 'fedcba9876543210fedcba9876543210fedcba98',
      head: 'def5678',
      headSha: '2222222222222222222222222222222222222222',
      dirty: false,
      dirtyFiles: [],
      ahead: 1,
      commits: [
        {
          sha: '2222222222222222222222222222222222222222',
          shortSha: 'def5678',
          subject: 'existing pr'
        }
      ],
      remote: 'origin',
      remoteStatus: 'present',
      remoteBranchExists: true,
      remoteHead: '2222222222222222222222222222222222222222',
      remoteMatchesHead: true,
      changes: {
        files: 1,
        additions: 0,
        deletions: 0,
        binary: 1,
        items: [],
        ignoredPaths: 0,
        truncated: false,
        diffStat: ''
      },
      diffStat: '',
      prState: 'existing',
      createable: false,
      reason: 'existing_pr',
      prUrl: 'https://github.com/acme/service-b/pull/12'
    },
    {
      name: 'shared-docs',
      kind: 'dir',
      path: `${activeFolder.path}/shared-docs`,
      status: 'linked',
      exists: true,
      branch: '',
      baseBranch: '',
      baseCommit: '',
      head: '',
      headSha: '',
      dirty: false,
      dirtyFiles: [],
      ahead: 0,
      commits: [],
      remote: '',
      remoteStatus: 'no_remote',
      remoteBranchExists: false,
      remoteHead: '',
      remoteMatchesHead: false,
      changes: {
        files: 0,
        additions: 0,
        deletions: 0,
        binary: 0,
        items: [],
        ignoredPaths: 0,
        truncated: false,
        diffStat: ''
      },
      diffStat: '',
      prState: 'non_git',
      createable: false,
      reason: 'non_git',
      prUrl: ''
    }
  ],
  lastRollup: null,
  history: []
};

const createdRollupFixture: MultiRepoPrRollup = {
  ...prRollupFixture,
  summary: {
    ...prRollupFixture.summary,
    createable: 0,
    existing: 2,
    blocked: 0
  },
  members: prRollupFixture.members.map((member) =>
    member.name === 'service-a'
      ? {
          ...member,
          prState: 'existing',
          createable: false,
          reason: 'created',
          prUrl: 'https://github.com/acme/service-a/pull/41'
        }
      : member
  )
};

const createRollupRecord: MultiRepoPrRollupRecord = {
  id: 'prr-11111111111111111111111111111111',
  taskFolderId: activeFolder.id,
  branch: activeFolder.branch,
  createdAt: '2026-12-17T04:00:00Z',
  completedAt: '2026-12-17T04:00:00Z',
  results: [
    {
      name: 'service-a',
      kind: 'git' as const,
      status: 'created',
      branch: 'feature/a',
      head: '1111111111111111111111111111111111111111',
      shortHead: 'abc1234',
      reason: 'created',
      prState: 'OPEN',
      prUrl: 'https://github.com/acme/service-a/pull/41'
    },
    {
      name: 'shared-docs',
      kind: 'dir' as const,
      status: 'skipped',
      reason: 'non_git'
    }
  ]
};

function renderModal() {
  const onClose = vi.fn();
  const view = render(<MultiRepoModal open onClose={onClose} />);
  return { ...view, onClose };
}

async function resolveDeferred<T>(value: Deferred<T>, payload: T): Promise<void> {
  await act(async () => {
    value.resolve(payload);
    await Promise.resolve();
  });
}

async function rejectDeferred<T>(value: Deferred<T>, error: unknown): Promise<void> {
  await act(async () => {
    value.reject(error);
    await Promise.resolve();
  });
}

async function waitForProjectLoaded(): Promise<void> {
  await screen.findByTestId('multi-repo-project-item');
  await waitFor(() => expect(apiMocks.listMultiRepoTaskFolders).toHaveBeenCalledWith(projectA.id));
}

async function openFolder(folderId = activeFolder.id): Promise<void> {
  const item = await waitFor(() => {
    const element = screen
      .getAllByTestId('multi-repo-task-folder-item')
      .find((row) => row.getAttribute('data-folder-id') === folderId);
    if (!element) throw new Error(`未找到 Task Folder ${folderId}`);
    return element;
  });
  fireEvent.click(item);
  await waitFor(() => expect(apiMocks.getMultiRepoTaskFolder).toHaveBeenCalledWith(folderId));
}

beforeEach(() => {
  vi.resetAllMocks();
  apiMocks.scanMultiRepo.mockResolvedValue(scanResult);
  apiMocks.createMultiRepoProject.mockResolvedValue({ project: projectA });
  apiMocks.listMultiRepoProjects.mockResolvedValue({ projects: [projectA] });
  apiMocks.getMultiRepoProject.mockResolvedValue({ project: projectA });
  apiMocks.deleteMultiRepoProject.mockResolvedValue({ ok: true, project: projectA });
  apiMocks.listMultiRepoTaskFolders.mockResolvedValue({ taskFolders: [activeFolder] });
  apiMocks.createMultiRepoTaskFolder.mockResolvedValue({
    taskFolder: activeFolder,
    workspace: { id: 'ws-a', name: 'workspace-parent · feature/a', projectMode: 'folder' }
  });
  apiMocks.getMultiRepoTaskFolder.mockResolvedValue(activeDetail);
  apiMocks.commitMultiRepoTaskFolder.mockResolvedValue({
    taskFolder: activeFolder,
    results: [],
    inspect: activeInspect
  });
  apiMocks.releaseMultiRepoTaskFolder.mockResolvedValue({
    taskFolder: { ...activeFolder, status: 'released', releasedAt: '2026-12-16T10:00:00Z' },
    released: true,
    residual: false
  });
  apiMocks.getMultiRepoPrRollup.mockResolvedValue({ rollup: prRollupFixture });
  apiMocks.createMultiRepoPrRollup.mockResolvedValue({
    rollup: createdRollupFixture,
    record: createRollupRecord,
    results: createRollupRecord.results
  });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('MultiRepoModal 初始加载与项目 CRUD', () => {
  it('open=false 时返回 null，不加载项目', () => {
    const view = render(<MultiRepoModal open={false} onClose={vi.fn()} />);
    expect(view.container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('multi-repo-modal')).not.toBeInTheDocument();
    expect(apiMocks.listMultiRepoProjects).not.toHaveBeenCalled();
  });

  it('打开时显示加载态，失败可重试并最终显示空态', async () => {
    const pending = deferred<{ projects: MultiRepoProject[] }>();
    apiMocks.listMultiRepoProjects
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ projects: [] });
    renderModal();

    const dialog = screen.getByRole('dialog', { name: '多仓 Task Folder' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    const loading = screen.getByTestId('multi-repo-projects-loading');
    expect(loading).toHaveAttribute('role', 'status');
    expect(loading).toHaveTextContent('正在加载多仓项目…');
    expect(screen.queryByTestId('multi-repo-projects-empty')).not.toBeInTheDocument();

    await rejectDeferred(
      pending,
      apiError('no_multi_repo', 'multi-repo backend is not available', {}, 503)
    );
    const error = await screen.findByTestId('multi-repo-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('当前 bridge 未提供多仓后端功能');
    expect(error).toHaveTextContent('multi-repo backend is not available');
    const retry = screen.getByTestId('multi-repo-retry');
    expect(retry).toBeEnabled();

    fireEvent.click(retry);
    const empty = await screen.findByTestId('multi-repo-projects-empty');
    expect(empty).toHaveTextContent('暂无多仓项目，输入父目录扫描创建');
    expect(apiMocks.listMultiRepoProjects).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('multi-repo-error')).not.toBeInTheDocument();
  });

  it('扫描校验、默认勾选 Git、创建 payload、busy 防重与成功刷新选中', async () => {
    const scanPending = deferred<ScanResult>();
    const createPending = deferred<{ project: MultiRepoProject }>();
    const createdProject: MultiRepoProject = {
      ...projectA,
      id: 'mp-created',
      name: 'my-multi',
      activeTaskFolderCount: 0,
      members: [scannedMembers[0], { ...scannedMembers[2], baseBranch: '' }]
    };
    apiMocks.listMultiRepoProjects
      .mockResolvedValueOnce({ projects: [] })
      .mockResolvedValueOnce({ projects: [createdProject] });
    apiMocks.listMultiRepoTaskFolders.mockResolvedValue({ taskFolders: [] });
    apiMocks.scanMultiRepo.mockReturnValueOnce(scanPending.promise);
    apiMocks.createMultiRepoProject.mockReturnValueOnce(createPending.promise);
    renderModal();
    await screen.findByTestId('multi-repo-projects-empty');

    fireEvent.click(screen.getByTestId('multi-repo-scan'));
    expect(screen.getByTestId('multi-repo-scan-error')).toHaveTextContent(
      '请输入多仓父目录绝对路径'
    );
    expect(apiMocks.scanMultiRepo).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('multi-repo-root-input'), {
      target: { value: '/workspace-parent' }
    });
    const scanButton = screen.getByTestId('multi-repo-scan');
    fireEvent.click(scanButton);
    expect(scanButton).toBeDisabled();
    expect(scanButton).toHaveTextContent('扫描中…');
    expect(scanButton).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(scanButton);
    expect(apiMocks.scanMultiRepo).toHaveBeenCalledTimes(1);

    await resolveDeferred(scanPending, scanResult);
    const options = await screen.findAllByTestId('multi-repo-member-option');
    expect(options).toHaveLength(3);
    expect(screen.getByTestId('multi-repo-scan-status')).toHaveAttribute('role', 'status');

    const optionA = options.find((row) => row.getAttribute('data-member-name') === 'service-a')!;
    const optionB = options.find((row) => row.getAttribute('data-member-name') === 'service-b')!;
    const optionDir = options.find(
      (row) => row.getAttribute('data-member-name') === 'shared-docs'
    )!;
    expect(within(optionA).getByRole('checkbox', { name: '选择成员 service-a' })).toBeChecked();
    expect(within(optionB).getByRole('checkbox', { name: '选择成员 service-b' })).toBeChecked();
    expect(
      within(optionDir).getByRole('checkbox', { name: '选择成员 shared-docs' })
    ).not.toBeChecked();
    expect(within(optionA).getByText('Git')).toBeInTheDocument();
    expect(within(optionDir).getByText('目录')).toBeInTheDocument();
    expect(within(optionA).getByText('remote: origin')).toBeInTheDocument();
    expect(screen.getByTestId('multi-repo-base-branch-service-a')).toHaveValue('main');
    expect(screen.queryByTestId('multi-repo-base-branch-shared-docs')).not.toBeInTheDocument();

    fireEvent.click(within(optionB).getByRole('checkbox', { name: '选择成员 service-b' }));
    fireEvent.change(screen.getByTestId('multi-repo-base-branch-service-a'), {
      target: { value: 'release/1' }
    });
    fireEvent.click(within(optionDir).getByRole('checkbox', { name: '选择成员 shared-docs' }));
    fireEvent.change(screen.getByTestId('multi-repo-project-name'), {
      target: { value: 'my-multi' }
    });

    const createButton = screen.getByTestId('multi-repo-create-project');
    fireEvent.click(createButton);
    fireEvent.click(createButton);
    expect(createButton).toBeDisabled();
    expect(createButton).toHaveTextContent('创建中…');
    expect(createButton).toHaveAttribute('aria-busy', 'true');
    expect(apiMocks.createMultiRepoProject).toHaveBeenCalledTimes(1);
    expect(apiMocks.createMultiRepoProject).toHaveBeenCalledWith({
      root: '/workspace-parent',
      name: 'my-multi',
      members: [
        {
          name: 'service-a',
          kind: 'git',
          baseBranch: 'release/1',
          remote: 'origin'
        },
        { name: 'shared-docs', kind: 'dir' }
      ]
    });

    await resolveDeferred(createPending, { project: createdProject });
    const success = await screen.findByTestId('multi-repo-project-success');
    expect(success).toHaveAttribute('role', 'status');
    expect(success).toHaveTextContent('已创建多仓项目“my-multi”');
    const projectItem = await screen.findByTestId('multi-repo-project-item');
    expect(projectItem).toHaveClass('is-active');
    expect(projectItem).toHaveAttribute('aria-pressed', 'true');
    expect(projectItem).toHaveAttribute('data-project-id', 'mp-created');
    expect(screen.getByTestId('multi-repo-root-input')).toHaveValue('');
    expect(screen.queryByTestId('multi-repo-member-option')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(apiMocks.listMultiRepoTaskFolders).toHaveBeenCalledWith('mp-created')
    );
    expect(await screen.findByTestId('multi-repo-task-folders-empty')).toBeInTheDocument();
  });

  it('扫描与创建项目失败显示中文映射和服务端诊断，并保留扫描表单', async () => {
    apiMocks.listMultiRepoProjects.mockResolvedValue({ projects: [] });
    apiMocks.scanMultiRepo
      .mockRejectedValueOnce(apiError('root_not_directory', 'root must be a directory', {}, 400))
      .mockResolvedValueOnce(scanResult);
    apiMocks.createMultiRepoProject.mockRejectedValueOnce(
      apiError('member_not_found', 'member must be a direct child: service-a', {
        details: { member: 'service-a' }
      })
    );
    renderModal();
    await screen.findByTestId('multi-repo-projects-empty');

    const rootInput = screen.getByTestId('multi-repo-root-input');
    fireEvent.change(rootInput, { target: { value: '/workspace-parent/file.txt' } });
    fireEvent.click(screen.getByTestId('multi-repo-scan'));
    const scanError = await screen.findByTestId('multi-repo-scan-error');
    expect(scanError).toHaveAttribute('role', 'alert');
    expect(scanError).toHaveTextContent('多仓父目录路径必须是目录');
    expect(scanError).toHaveTextContent('root must be a directory');
    expect(rootInput).toHaveValue('/workspace-parent/file.txt');

    fireEvent.change(rootInput, { target: { value: '/workspace-parent' } });
    fireEvent.click(screen.getByTestId('multi-repo-scan'));
    await screen.findAllByTestId('multi-repo-member-option');
    fireEvent.change(screen.getByTestId('multi-repo-project-name'), {
      target: { value: 'my-multi' }
    });
    fireEvent.click(screen.getByTestId('multi-repo-create-project'));
    const projectError = await screen.findByTestId('multi-repo-project-error');
    expect(projectError).toHaveAttribute('role', 'alert');
    expect(projectError).toHaveTextContent('所选成员不在扫描结果中');
    expect(projectError).toHaveTextContent('service-a');
    expect(screen.getAllByTestId('multi-repo-member-option')).toHaveLength(3);
    expect(rootInput).toHaveValue('/workspace-parent');
    expect(screen.getByTestId('multi-repo-project-name')).toHaveValue('my-multi');
  });

  it('项目列表显示元数据并支持切换项目及清空已选 Task Folder', async () => {
    apiMocks.listMultiRepoProjects.mockResolvedValue({ projects: [projectA, projectB] });
    apiMocks.listMultiRepoTaskFolders.mockImplementation((projectId: string) =>
      Promise.resolve(
        projectId === projectA.id ? { taskFolders: [activeFolder] } : { taskFolders: [] }
      )
    );
    renderModal();
    const projectItems = await screen.findAllByTestId('multi-repo-project-item');
    expect(projectItems).toHaveLength(2);
    const itemA = projectItems.find((item) => item.getAttribute('data-project-id') === 'mp-a')!;
    const itemB = projectItems.find((item) => item.getAttribute('data-project-id') === 'mp-b')!;
    expect(itemA).toHaveClass('is-active');
    expect(itemA).toHaveAttribute('aria-pressed', 'true');
    expect(itemA).toHaveAttribute('aria-current', 'true');
    expect(itemA).toHaveTextContent('workspace-parent');
    expect(itemA).toHaveTextContent('/workspace-parent');
    expect(itemA).toHaveTextContent('3 个成员');
    expect(itemA).toHaveTextContent('使用中 1');
    expect(itemB).toHaveAttribute('aria-pressed', 'false');

    const detail = screen.getByTestId('multi-repo-project-detail');
    expect(detail).toHaveTextContent('/workspace-parent');
    expect(detail).toHaveTextContent('使用中的 Task Folder');
    expect(within(detail).getByText('service-a')).toBeInTheDocument();
    expect(within(detail).getByText('基线分支：main · remote：origin')).toBeInTheDocument();
    expect(await screen.findAllByTestId('multi-repo-task-folder-item')).toHaveLength(1);

    fireEvent.click(itemB);
    await waitFor(() =>
      expect(apiMocks.listMultiRepoTaskFolders).toHaveBeenCalledWith(projectB.id)
    );
    await waitFor(() => expect(itemB).toHaveClass('is-active'));
    expect(itemB).toHaveAttribute('aria-pressed', 'true');
    expect(itemA).not.toHaveClass('is-active');
    expect(screen.getByTestId('multi-repo-project-detail')).toHaveTextContent('/workspace-beta');
    expect(await screen.findByTestId('multi-repo-task-folders-empty')).toBeInTheDocument();
    expect(screen.getByTestId('multi-repo-inspect')).toHaveTextContent(
      '选择一个 Task Folder 查看成员状态与操作'
    );
  });
});

describe('MultiRepoModal Task Folder 创建与检查', () => {
  it('客户端校验分支名，创建成功展示 workspace 提示并刷新选中', async () => {
    const createdFolder: TaskFolderSummary = {
      ...activeFolder,
      id: 'tf-new',
      branch: 'feature/new',
      path: '/state/multi/mp-a/tf-new',
      workspaceId: 'ws-new'
    };
    const createdInspect: TaskFolderInspect = {
      ...activeInspect,
      taskFolderId: createdFolder.id,
      branch: createdFolder.branch,
      path: createdFolder.path
    };
    const createPending = deferred<CreateTaskFolderResult>();
    apiMocks.listMultiRepoTaskFolders
      .mockResolvedValueOnce({ taskFolders: [] })
      .mockResolvedValueOnce({ taskFolders: [createdFolder] });
    apiMocks.getMultiRepoTaskFolder.mockResolvedValue({
      taskFolder: createdFolder,
      inspect: createdInspect
    });
    apiMocks.createMultiRepoTaskFolder.mockReturnValue(createPending.promise);
    renderModal();
    await waitForProjectLoaded();
    await screen.findByTestId('multi-repo-task-folders-empty');

    const branchInput = screen.getByTestId('multi-repo-branch-input');
    const createButton = screen.getByTestId('multi-repo-create-folder');
    fireEvent.click(createButton);
    expect(screen.getByTestId('multi-repo-folder-error')).toHaveTextContent('请输入分支名');
    expect(apiMocks.createMultiRepoTaskFolder).not.toHaveBeenCalled();

    fireEvent.change(branchInput, { target: { value: 'feature/../bad' } });
    fireEvent.click(createButton);
    expect(screen.getByTestId('multi-repo-folder-error')).toHaveTextContent('..');
    expect(apiMocks.createMultiRepoTaskFolder).not.toHaveBeenCalled();

    fireEvent.change(branchInput, { target: { value: 'feature/new' } });
    fireEvent.click(createButton);
    fireEvent.click(createButton);
    expect(createButton).toBeDisabled();
    expect(createButton).toHaveTextContent('创建中…');
    expect(createButton).toHaveAttribute('aria-busy', 'true');
    expect(apiMocks.createMultiRepoTaskFolder).toHaveBeenCalledTimes(1);
    expect(apiMocks.createMultiRepoTaskFolder).toHaveBeenCalledWith(projectA.id, {
      branch: 'feature/new'
    });

    await resolveDeferred(createPending, {
      taskFolder: createdFolder,
      workspace: {
        id: 'ws-new',
        name: 'workspace-parent · feature/new',
        projectMode: 'folder'
      }
    });
    const success = await screen.findByTestId('multi-repo-folder-success');
    expect(success).toHaveAttribute('role', 'status');
    expect(success).toHaveAttribute('data-workspace-id', 'ws-new');
    expect(success).toHaveAttribute('data-branch', 'feature/new');
    expect(success).toHaveTextContent('feature/new');
    expect(success).toHaveTextContent(
      '已注册为文件夹项目：workspace-parent · feature/new，可在新建运行中选择'
    );
    expect(branchInput).toHaveValue('');
    const folderItem = await screen.findByTestId('multi-repo-task-folder-item');
    expect(folderItem).toHaveAttribute('data-folder-id', 'tf-new');
    expect(folderItem).toHaveClass('is-active');
    await waitFor(() => expect(apiMocks.getMultiRepoTaskFolder).toHaveBeenCalledWith('tf-new'));
    expect(await screen.findAllByTestId('multi-repo-inspect-member')).toHaveLength(3);
    expect(screen.getByTestId('multi-repo-project-item')).toHaveTextContent('使用中 2');
  });

  it('创建 Task Folder 失败映射 branch_in_use 并保留成员与分支信息', async () => {
    apiMocks.listMultiRepoTaskFolders.mockResolvedValue({ taskFolders: [] });
    apiMocks.createMultiRepoTaskFolder.mockRejectedValue(
      apiError('branch_in_use', 'branch is already checked out for service-a', {
        details: { member: 'service-a', branch: 'feature/new' }
      })
    );
    renderModal();
    await waitForProjectLoaded();
    const branchInput = screen.getByTestId('multi-repo-branch-input');
    fireEvent.change(branchInput, { target: { value: 'feature/new' } });
    fireEvent.click(screen.getByTestId('multi-repo-create-folder'));
    const error = await screen.findByTestId('multi-repo-folder-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('成员 service-a');
    expect(error).toHaveTextContent('branch is already checked out for service-a');
    expect(branchInput).toHaveValue('feature/new');
  });

  it('选中文件夹加载 inspect，显示成员 dirty/ahead/head/diffStat 并支持刷新', async () => {
    apiMocks.listMultiRepoTaskFolders.mockResolvedValue({
      taskFolders: [activeFolder]
    });
    const firstInspect = deferred<TaskFolderDetail>();
    const secondInspect = deferred<TaskFolderDetail>();
    apiMocks.getMultiRepoTaskFolder
      .mockReturnValueOnce(firstInspect.promise)
      .mockReturnValueOnce(secondInspect.promise);
    renderModal();
    await waitForProjectLoaded();

    await openFolder(activeFolder.id);
    expect(screen.getByTestId('multi-repo-inspect-loading')).toHaveAttribute('role', 'status');
    const refresh = screen.getByTestId('multi-repo-refresh');
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveTextContent('刷新中…');
    expect(refresh).toHaveAttribute('aria-busy', 'true');

    await resolveDeferred(firstInspect, activeDetail);
    const summary = await screen.findByTestId('multi-repo-inspect-summary');
    expect(summary).toHaveTextContent('有未提交改动（1）');
    const inspect = screen.getByTestId('multi-repo-inspect');
    expect(inspect).toHaveTextContent('feature/a');
    expect(inspect).toHaveTextContent(activeFolder.path);
    expect(inspect).toHaveTextContent('ws-a');
    expect(inspect).toHaveTextContent('领先 1 个成员');

    const members = screen.getAllByTestId('multi-repo-inspect-member');
    expect(members).toHaveLength(3);
    const serviceA = members.find((row) => row.getAttribute('data-member-name') === 'service-a')!;
    const serviceB = members.find((row) => row.getAttribute('data-member-name') === 'service-b')!;
    const sharedDocs = members.find(
      (row) => row.getAttribute('data-member-name') === 'shared-docs'
    )!;
    expect(within(serviceA).getByText('Git')).toBeInTheDocument();
    expect(within(serviceA).getByText('worktree')).toBeInTheDocument();
    expect(within(serviceA).getByText('有未提交改动 1')).toBeInTheDocument();
    expect(within(serviceA).getByText('领先 2 个提交')).toBeInTheDocument();
    expect(within(serviceA).getByText('abc1234')).toBeInTheDocument();
    expect(within(serviceA).getByText(/README\.md \| 2/)).toBeInTheDocument();
    expect(within(serviceB).getByText('干净')).toBeInTheDocument();
    expect(within(sharedDocs).getByText('目录')).toBeInTheDocument();
    expect(within(sharedDocs).getByText('linked')).toBeInTheDocument();
    expect(within(sharedDocs).getByText('干净')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('multi-repo-refresh'));
    expect(screen.getByTestId('multi-repo-refresh')).toBeDisabled();
    expect(apiMocks.getMultiRepoTaskFolder).toHaveBeenCalledTimes(2);
    await resolveDeferred(secondInspect, activeDetail);
    await waitFor(() => expect(screen.getByTestId('multi-repo-refresh')).toBeEnabled());
  });

  it('inspect 失败显示错误并支持重试', async () => {
    apiMocks.getMultiRepoTaskFolder
      .mockRejectedValueOnce(apiError('no_multi_repo', 'backend missing', {}, 503))
      .mockResolvedValueOnce(activeDetail);
    renderModal();
    await waitForProjectLoaded();
    await openFolder(activeFolder.id);

    const error = await screen.findByTestId('multi-repo-inspect-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('当前 bridge 未提供多仓后端功能');
    expect(error).toHaveTextContent('backend missing');
    const retry = screen.getByTestId('multi-repo-inspect-retry');
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    expect(await screen.findAllByTestId('multi-repo-inspect-member')).toHaveLength(3);
    expect(screen.queryByTestId('multi-repo-inspect-error')).not.toBeInTheDocument();
  });

  it('已释放的 Task Folder 允许查看但禁用提交与释放并显示提示', async () => {
    apiMocks.listMultiRepoTaskFolders.mockResolvedValue({
      taskFolders: [activeFolder, releasedFolder]
    });
    apiMocks.getMultiRepoTaskFolder.mockResolvedValue(releasedDetail);
    renderModal();
    await waitForProjectLoaded();
    await screen.findAllByTestId('multi-repo-task-folder-item');
    await openFolder(releasedFolder.id);
    await screen.findAllByTestId('multi-repo-inspect-member');

    expect(screen.getByTestId('multi-repo-released-hint')).toHaveTextContent(
      '该 Task Folder 已释放'
    );
    expect(screen.getByTestId('multi-repo-commit')).toBeDisabled();
    expect(screen.getByTestId('multi-repo-release')).toBeDisabled();
    expect(screen.getByTestId('multi-repo-refresh')).toBeEnabled();
    expect(screen.getByTestId('multi-repo-inspect-member')).toHaveTextContent('missing');
    expect(screen.getByTestId('multi-repo-inspect')).toHaveTextContent('已释放');
  });
});

describe('MultiRepoModal PR Rollup', () => {
  async function prepareActiveFolderWithInspect(): Promise<void> {
    renderModal();
    await waitForProjectLoaded();
    await openFolder(activeFolder.id);
    await screen.findAllByTestId('multi-repo-inspect-member');
  }

  it('汇总加载/失败重试、逐仓原因与安全链接可用，危险链接不渲染', async () => {
    const pending = deferred<{ rollup: MultiRepoPrRollup }>();
    apiMocks.getMultiRepoPrRollup
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ rollup: prRollupFixture });
    await prepareActiveFolderWithInspect();

    const trigger = screen.getByTestId('multi-repo-pr-rollup');
    fireEvent.click(trigger);
    expect(apiMocks.getMultiRepoPrRollup).toHaveBeenCalledWith(activeFolder.id);
    expect(screen.getByTestId('multi-repo-pr-rollup-loading')).toHaveTextContent(
      '正在检查各仓分支'
    );
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveTextContent('汇总中…');
    expect(trigger).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(trigger);
    expect(apiMocks.getMultiRepoPrRollup).toHaveBeenCalledTimes(1);

    await rejectDeferred(pending, apiError('git_timeout', 'Git command timed out', {}, 504));
    const error = await screen.findByTestId('multi-repo-pr-rollup-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('Git 操作超时');
    const retry = screen.getByTestId('multi-repo-pr-rollup-retry');
    expect(retry).toBeEnabled();
    fireEvent.click(retry);

    const summary = await screen.findByTestId('multi-repo-pr-rollup-summary');
    expect(summary).toHaveTextContent('可创建 1');
    expect(summary).toHaveTextContent('已有 PR 1');
    expect(apiMocks.getMultiRepoPrRollup).toHaveBeenCalledTimes(2);

    const memberA = screen
      .getAllByTestId('multi-repo-pr-rollup-member')
      .find((row) => row.getAttribute('data-member-name') === 'service-a')!;
    expect(memberA).toHaveTextContent('可创建 PR');
    expect(memberA).toHaveTextContent('满足创建条件');
    expect(memberA).toHaveTextContent('领先 1 个提交');
    expect(memberA).toHaveTextContent('变更：2 个文件');
    expect(memberA).toHaveTextContent('远端分支已存在');
    expect(memberA).not.toHaveTextContent('javascript:');
    const memberB = screen
      .getAllByTestId('multi-repo-pr-rollup-member')
      .find((row) => row.getAttribute('data-member-name') === 'service-b')!;
    expect(memberB).toHaveTextContent('已有 PR');
    expect(memberB).toHaveTextContent('已存在 PR');
    const links = screen.getAllByTestId('multi-repo-pr-link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', 'https://github.com/acme/service-b/pull/12');
    expect(links[0]).toHaveAttribute('target', '_blank');
    expect(links[0]).toHaveAttribute('rel', 'noopener noreferrer');

    const create = screen.getByTestId('multi-repo-pr-create');
    expect(create).toHaveTextContent('创建 PR（1）');
    fireEvent.click(create);
    const confirmPanel = screen.getByTestId('multi-repo-pr-confirm-panel');
    expect(confirmPanel).toHaveTextContent('不会自动 push、merge');
    expect(confirmPanel).toHaveTextContent('hooks 不会被执行');
    fireEvent.click(screen.getByTestId('multi-repo-pr-cancel'));
    expect(screen.queryByTestId('multi-repo-pr-confirm-panel')).not.toBeInTheDocument();
    expect(apiMocks.createMultiRepoPrRollup).not.toHaveBeenCalled();
  });

  it('创建 PR 需二次确认，处理中防重，成功后逐仓展示结果与安全链接', async () => {
    const pending = deferred<CreateMultiRepoPrRollupResult>();
    apiMocks.createMultiRepoPrRollup.mockReturnValueOnce(pending.promise);
    await prepareActiveFolderWithInspect();
    fireEvent.click(screen.getByTestId('multi-repo-pr-rollup'));
    await screen.findByTestId('multi-repo-pr-rollup-summary');

    fireEvent.click(screen.getByTestId('multi-repo-pr-create'));
    const confirm = screen.getByTestId('multi-repo-pr-confirm');
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(apiMocks.createMultiRepoPrRollup).toHaveBeenCalledTimes(1);
    expect(apiMocks.createMultiRepoPrRollup).toHaveBeenCalledWith(activeFolder.id, {
      confirm: true
    });
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent('创建中…');
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('multi-repo-pr-cancel')).toBeDisabled();

    await resolveDeferred(pending, {
      rollup: createdRollupFixture,
      record: createRollupRecord,
      results: createRollupRecord.results
    });
    expect(await screen.findByTestId('multi-repo-pr-notice')).toHaveTextContent(
      'PR Rollup 完成：新建 1，已有 0，跳过 1'
    );
    expect(screen.queryByTestId('multi-repo-pr-confirm-panel')).not.toBeInTheDocument();
    const results = screen.getByTestId('multi-repo-pr-results');
    expect(results).toHaveTextContent('已创建');
    expect(results).toHaveTextContent('跳过');
    expect(within(results).getByTestId('multi-repo-pr-link').getAttribute('href')).toBe(
      'https://github.com/acme/service-a/pull/41'
    );
    expect(screen.getByTestId('multi-repo-pr-create')).toBeDisabled();
  });

  it('部分创建失败保留汇总与逐仓失败原因，危险 URL 不作为链接展示', async () => {
    apiMocks.createMultiRepoPrRollup.mockRejectedValueOnce(
      apiError('pr_rollup_failed', 'one or more repositories could not create pull requests', {
        rollup: {
          ...prRollupFixture,
          summary: { ...prRollupFixture.summary, createable: 1, existing: 1 }
        },
        record: {
          ...createRollupRecord,
          results: [
            createRollupRecord.results[0],
            {
              name: 'service-b',
              kind: 'git',
              status: 'failed',
              branch: 'feature/a',
              head: '2222222222222222222222222222222222222222',
              shortHead: 'def5678',
              reason: 'gh_failed',
              error: 'gh_failed: token=[redacted]',
              prUrl: 'https://user:pass@github.com/acme/service-b/pull/7'
            }
          ]
        },
        results: [
          createRollupRecord.results[0],
          {
            name: 'service-b',
            kind: 'git',
            status: 'failed',
            branch: 'feature/a',
            head: '2222222222222222222222222222222222222222',
            shortHead: 'def5678',
            reason: 'gh_failed',
            error: 'gh_failed: token=[redacted]',
            prUrl: 'https://user:pass@github.com/acme/service-b/pull/7'
          }
        ]
      })
    );
    await prepareActiveFolderWithInspect();
    fireEvent.click(screen.getByTestId('multi-repo-pr-rollup'));
    await screen.findByTestId('multi-repo-pr-rollup-summary');
    fireEvent.click(screen.getByTestId('multi-repo-pr-create'));
    fireEvent.click(screen.getByTestId('multi-repo-pr-confirm'));

    const error = await screen.findByTestId('multi-repo-pr-create-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('一个或多个仓库创建 PR 失败');
    const results = screen.getByTestId('multi-repo-pr-results');
    expect(results).toHaveTextContent('部分失败');
    expect(results).toHaveTextContent('gh_failed');
    expect(results).toHaveTextContent('token=[redacted]');
    expect(results).not.toHaveTextContent('user:pass');
    expect(within(results).getAllByTestId('multi-repo-pr-link')).toHaveLength(1);
    expect(screen.getByTestId('multi-repo-pr-rollup-refresh')).toBeEnabled();
    expect(screen.getByTestId('multi-repo-pr-create')).toBeEnabled();
  });

  it('PR Rollup 控件均为显式按钮并具备可收缩的移动端结构', async () => {
    await prepareActiveFolderWithInspect();
    fireEvent.click(screen.getByTestId('multi-repo-pr-rollup'));
    await screen.findByTestId('multi-repo-pr-rollup-summary');
    fireEvent.click(screen.getByTestId('multi-repo-pr-create'));
    const panel = screen.getByTestId('multi-repo-pr-rollup-panel');
    expect(panel.closest('.ao-multi-inspect-pane')).not.toBeNull();
    expect(panel.querySelector('.ao-multi-pr-members')).not.toBeNull();
    within(panel)
      .getAllByRole('button')
      .forEach((button) => {
        expect(button).toHaveAttribute('type', 'button');
      });
  });
});

describe('MultiRepoModal 提交与释放', () => {
  async function prepareActiveFolder(): Promise<void> {
    renderModal();
    await waitForProjectLoaded();
    await openFolder(activeFolder.id);
    await screen.findAllByTestId('multi-repo-inspect-member');
  }

  it('提交确认支持取消、默认消息、编辑校验、busy 防重与结果展示', async () => {
    const commitPending = deferred<CommitResult>();
    apiMocks.commitMultiRepoTaskFolder.mockReturnValue(commitPending.promise);
    await prepareActiveFolder();

    fireEvent.click(screen.getByTestId('multi-repo-commit'));
    const panel = screen.getByTestId('multi-repo-commit-panel');
    expect(panel).toHaveTextContent('git add -A && git commit');
    expect(panel).toHaveTextContent('非 Git 成员跳过');
    expect(panel).toHaveTextContent('仓库需已配置 git 身份');
    const input = screen.getByTestId('multi-repo-commit-message');
    expect(screen.getByLabelText('提交消息')).toBe(input);
    expect(input).toHaveValue('Multi-repo task: feature/a');
    expect(input).toHaveAttribute('maxLength', '500');

    fireEvent.click(screen.getByTestId('multi-repo-commit-cancel'));
    expect(screen.queryByTestId('multi-repo-commit-panel')).not.toBeInTheDocument();
    expect(apiMocks.commitMultiRepoTaskFolder).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('multi-repo-commit'));
    fireEvent.change(screen.getByTestId('multi-repo-commit-message'), {
      target: { value: '   ' }
    });
    fireEvent.click(screen.getByTestId('multi-repo-commit-confirm'));
    expect(screen.getByTestId('multi-repo-commit-message-error')).toHaveTextContent(
      '请输入提交消息'
    );
    expect(apiMocks.commitMultiRepoTaskFolder).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('multi-repo-commit-message'), {
      target: { value: 'x'.repeat(501) }
    });
    fireEvent.click(screen.getByTestId('multi-repo-commit-confirm'));
    expect(screen.getByTestId('multi-repo-commit-message-error')).toHaveTextContent('不能超过 500');
    expect(apiMocks.commitMultiRepoTaskFolder).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('multi-repo-commit-message'), {
      target: { value: '实现多仓提交' }
    });
    const confirm = screen.getByTestId('multi-repo-commit-confirm');
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent('提交中…');
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('multi-repo-commit-cancel')).toBeDisabled();
    expect(apiMocks.commitMultiRepoTaskFolder).toHaveBeenCalledTimes(1);
    expect(apiMocks.commitMultiRepoTaskFolder).toHaveBeenCalledWith(activeFolder.id, {
      message: '实现多仓提交',
      confirm: true
    });

    await resolveDeferred(commitPending, {
      taskFolder: activeFolder,
      results: [
        {
          name: 'service-a',
          kind: 'git',
          committed: true,
          sha: 'abcdef1234567890abcdef1234567890abcdef12'
        },
        { name: 'service-b', kind: 'git', committed: false, skipped: 'clean' },
        { name: 'shared-docs', kind: 'dir', committed: false, skipped: 'non_git' }
      ],
      inspect: {
        ...activeInspect,
        clean: true,
        members: activeInspect.members.map((member) => ({
          ...member,
          dirty: false,
          dirtyFiles: []
        }))
      }
    });
    const result = await screen.findByTestId('multi-repo-commit-result');
    expect(result).toHaveAttribute('role', 'status');
    expect(result).toHaveTextContent('提交结果');
    expect(result).toHaveTextContent('service-a');
    expect(result).toHaveTextContent('已提交 abcdef1');
    expect(result).toHaveTextContent('service-b');
    expect(result).toHaveTextContent('已跳过：干净');
    expect(result).toHaveTextContent('shared-docs');
    expect(result).toHaveTextContent('已跳过：非 Git');
    expect(screen.queryByTestId('multi-repo-commit-panel')).not.toBeInTheDocument();
    await waitFor(() => expect(apiMocks.listMultiRepoTaskFolders).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(apiMocks.getMultiRepoTaskFolder).toHaveBeenCalledTimes(2));
  });

  it('提交失败展示服务端诊断和部分提交结果，不伪装成全部成功或失败', async () => {
    apiMocks.commitMultiRepoTaskFolder.mockRejectedValue(
      apiError(
        'commit_failed',
        'one or more repositories could not be committed',
        {
          details: { members: ['service-b'] },
          results: [
            {
              name: 'service-a',
              kind: 'git',
              committed: true,
              sha: 'abcdef1234567890'
            },
            {
              name: 'service-b',
              kind: 'git',
              committed: false,
              error: 'pre-commit hook failed'
            }
          ],
          inspect: activeInspect,
          taskFolder: activeFolder
        },
        409
      )
    );
    await prepareActiveFolder();
    fireEvent.click(screen.getByTestId('multi-repo-commit'));
    fireEvent.click(screen.getByTestId('multi-repo-commit-confirm'));

    const error = await screen.findByTestId('multi-repo-action-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('以下成员提交失败：service-b');
    expect(error).toHaveTextContent('已成功的提交不会回滚');
    expect(error).toHaveTextContent('one or more repositories could not be committed');

    const result = await screen.findByTestId('multi-repo-commit-result');
    expect(result).toHaveAttribute('role', 'status');
    expect(result).toHaveTextContent('部分提交结果');
    expect(result).toHaveTextContent('部分成员已提交，已成功的提交不会回滚');
    expect(result).toHaveTextContent('已提交 abcdef1');
    expect(result).toHaveTextContent('失败：pre-commit hook failed');
    expect(screen.getByTestId('multi-repo-commit-panel')).toBeInTheDocument();
    expect(screen.getByTestId('multi-repo-commit-message')).toHaveValue(
      'Multi-repo task: feature/a'
    );
    expect(screen.getByTestId('multi-repo-commit-confirm')).toBeEnabled();
  });

  it('释放取消不调用，默认 payload 不含 force，成功显示 residual 并禁用操作', async () => {
    const releasePending = deferred<ReleaseResult>();
    const released: TaskFolderSummary = {
      ...activeFolder,
      status: 'released',
      releasedAt: '2026-12-16T10:00:00Z'
    };
    apiMocks.listMultiRepoTaskFolders
      .mockResolvedValueOnce({ taskFolders: [activeFolder] })
      .mockResolvedValue({ taskFolders: [released] });
    apiMocks.getMultiRepoTaskFolder
      .mockResolvedValueOnce(activeDetail)
      .mockResolvedValue({ taskFolder: released, inspect: releasedInspect });
    apiMocks.releaseMultiRepoTaskFolder.mockReturnValue(releasePending.promise);
    await prepareActiveFolder();

    fireEvent.click(screen.getByTestId('multi-repo-release'));
    const panel = screen.getByTestId('multi-repo-release-panel');
    expect(panel).toHaveTextContent('将移除各 Git 成员的 worktree 与符号链接');
    expect(panel).toHaveTextContent('保留分支与提交');
    expect(panel).toHaveTextContent('有未提交改动会被拒绝');
    expect(panel).toHaveTextContent('有未合并提交默认拒绝');
    expect(screen.getByTestId('multi-repo-release-force')).not.toBeChecked();

    fireEvent.click(screen.getByTestId('multi-repo-release-cancel'));
    expect(screen.queryByTestId('multi-repo-release-panel')).not.toBeInTheDocument();
    expect(apiMocks.releaseMultiRepoTaskFolder).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('multi-repo-release'));
    const confirm = screen.getByTestId('multi-repo-release-confirm');
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent('释放中…');
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('multi-repo-release-cancel')).toBeDisabled();
    expect(apiMocks.releaseMultiRepoTaskFolder).toHaveBeenCalledTimes(1);
    const payload = apiMocks.releaseMultiRepoTaskFolder.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).toEqual({ confirm: true });
    expect(payload).not.toHaveProperty('force');

    await resolveDeferred(releasePending, {
      taskFolder: released,
      released: true,
      residual: true
    });
    const success = await screen.findByTestId('multi-repo-release-success');
    expect(success).toHaveAttribute('role', 'status');
    expect(success).toHaveTextContent('已释放 Task Folder，分支已保留');
    expect(success).toHaveTextContent('根目录仍有文件保留');
    expect(screen.getByTestId('multi-repo-release')).toBeDisabled();
    expect(screen.getByTestId('multi-repo-commit')).toBeDisabled();
    expect(screen.getByTestId('multi-repo-released-hint')).toBeInTheDocument();
    await waitFor(() => expect(apiMocks.listMultiRepoTaskFolders).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(apiMocks.getMultiRepoTaskFolder).toHaveBeenCalledTimes(2));
  });

  it('勾选 force 时释放 payload 带 force:true，residual=false 不显示保留提示', async () => {
    const released: TaskFolderSummary = {
      ...activeFolder,
      status: 'released',
      releasedAt: '2026-12-16T10:00:00Z'
    };
    apiMocks.listMultiRepoTaskFolders
      .mockResolvedValueOnce({ taskFolders: [activeFolder] })
      .mockResolvedValue({ taskFolders: [released] });
    apiMocks.getMultiRepoTaskFolder
      .mockResolvedValueOnce(activeDetail)
      .mockResolvedValue({ taskFolder: released, inspect: releasedInspect });
    apiMocks.releaseMultiRepoTaskFolder.mockResolvedValue({
      taskFolder: released,
      released: true,
      residual: false
    });
    await prepareActiveFolder();
    fireEvent.click(screen.getByTestId('multi-repo-release'));
    fireEvent.click(screen.getByTestId('multi-repo-release-force'));
    expect(screen.getByTestId('multi-repo-release-force')).toBeChecked();
    fireEvent.click(screen.getByTestId('multi-repo-release-confirm'));
    await waitFor(() =>
      expect(apiMocks.releaseMultiRepoTaskFolder).toHaveBeenCalledWith(activeFolder.id, {
        confirm: true,
        force: true
      })
    );
    const success = await screen.findByTestId('multi-repo-release-success');
    expect(success).not.toHaveTextContent('根目录仍有文件保留');
  });

  it('释放失败展示 worktree_dirty/unmerged_commits 成员信息并允许勾选 force 重试', async () => {
    apiMocks.releaseMultiRepoTaskFolder
      .mockRejectedValueOnce(
        apiError('worktree_dirty', 'worktree has uncommitted changes', {
          details: { members: ['service-a', 'service-b'] }
        })
      )
      .mockRejectedValueOnce(
        apiError('unmerged_commits', 'worktree contains unmerged commits', {
          details: { members: ['service-a', 'service-b'] }
        })
      );
    await prepareActiveFolder();
    fireEvent.click(screen.getByTestId('multi-repo-release'));
    fireEvent.click(screen.getByTestId('multi-repo-release-confirm'));
    let error = await screen.findByTestId('multi-repo-action-error');
    expect(error).toHaveTextContent('以下成员有未提交改动，已拒绝释放');
    expect(error).toHaveTextContent('service-a、service-b');
    expect(screen.getByTestId('multi-repo-release-panel')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('multi-repo-release-confirm'));
    await waitFor(() => {
      error = screen.getByTestId('multi-repo-action-error');
      expect(error).toHaveTextContent('有未合并提交（2 个成员领先');
      expect(error).toHaveTextContent('勾选强制释放');
    });
    expect(screen.getByTestId('multi-repo-release-force')).toBeEnabled();
    fireEvent.click(screen.getByTestId('multi-repo-release-force'));
    expect(screen.getByTestId('multi-repo-release-force')).toBeChecked();
  });
});

describe('MultiRepoModal 删除项目与可访问性', () => {
  it('删除项目支持取消、active 冲突错误、busy 防重与成功清空选中', async () => {
    const deletePending = deferred<{ ok: boolean; project: MultiRepoProject }>();
    apiMocks.listMultiRepoProjects
      .mockResolvedValueOnce({ projects: [projectA] })
      .mockResolvedValue({ projects: [] });
    apiMocks.deleteMultiRepoProject
      .mockRejectedValueOnce(
        apiError('project_has_active_task_folders', 'project still has active Task Folders', {
          details: { activeTaskFolderIds: [activeFolder.id] }
        })
      )
      .mockReturnValueOnce(deletePending.promise);
    renderModal();
    await waitForProjectLoaded();
    await screen.findByTestId('multi-repo-task-folder-item');

    fireEvent.click(screen.getByTestId('multi-repo-delete-project'));
    expect(screen.getByTestId('multi-repo-delete-panel')).toHaveTextContent(
      '不会删除任何源目录、磁盘文件'
    );
    fireEvent.click(screen.getByTestId('multi-repo-delete-cancel'));
    expect(screen.queryByTestId('multi-repo-delete-panel')).not.toBeInTheDocument();
    expect(apiMocks.deleteMultiRepoProject).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('multi-repo-delete-project'));
    fireEvent.click(screen.getByTestId('multi-repo-delete-confirm'));
    const error = await screen.findByTestId('multi-repo-action-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('仍有使用中的 Task Folder，先释放后再删除项目');
    expect(screen.getByTestId('multi-repo-project-item')).toBeInTheDocument();
    expect(screen.getByTestId('multi-repo-delete-panel')).toBeInTheDocument();
    expect(screen.getByTestId('multi-repo-delete-confirm')).toBeEnabled();

    const confirm = screen.getByTestId('multi-repo-delete-confirm');
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent('删除中…');
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(apiMocks.deleteMultiRepoProject).toHaveBeenCalledTimes(2);

    await resolveDeferred(deletePending, { ok: true, project: projectA });
    const deleted = await screen.findByTestId('multi-repo-project-deleted');
    expect(deleted).toHaveAttribute('role', 'status');
    expect(deleted).toHaveTextContent('不会删除磁盘文件');
    expect(screen.queryByTestId('multi-repo-project-detail')).not.toBeInTheDocument();
    expect(await screen.findByTestId('multi-repo-projects-empty')).toBeInTheDocument();
    expect(apiMocks.listMultiRepoProjects).toHaveBeenCalledTimes(2);
  });

  it('按钮均显式 type=button，表单标签关联且具备桌面双栏/移动单列布局结构', async () => {
    renderModal();
    await waitForProjectLoaded();
    await screen.findByTestId('multi-repo-task-folder-item');
    await openFolder(activeFolder.id);
    await screen.findAllByTestId('multi-repo-inspect-member');
    fireEvent.click(screen.getByTestId('multi-repo-commit'));

    screen.getAllByRole('button').forEach((button) => {
      expect(button).toHaveAttribute('type', 'button');
    });
    expect(screen.getByLabelText('多仓父目录绝对路径')).toBe(
      screen.getByTestId('multi-repo-root-input')
    );
    expect(screen.getByLabelText('Task Folder 分支')).toBe(
      screen.getByTestId('multi-repo-branch-input')
    );
    expect(screen.getByLabelText('提交消息')).toBe(screen.getByTestId('multi-repo-commit-message'));
    expect(document.querySelector('.ao-multi-modal')).toBeInTheDocument();
    expect(document.querySelector('.ao-multi-layout')).toBeInTheDocument();
    expect(document.querySelector('.ao-multi-project-pane')).toBeInTheDocument();
    expect(document.querySelector('.ao-multi-inspect-pane')).toBeInTheDocument();
  });
});
