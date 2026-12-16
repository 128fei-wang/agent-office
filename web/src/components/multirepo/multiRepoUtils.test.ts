import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import type {
  CommitMemberResult,
  TaskFolderInspect,
  TaskFolderInspectMember,
  TaskFolderSummary
} from '../../api/types';
import {
  MULTI_REPO_ERROR_COPY,
  extractCommitResults,
  formatInspectMember,
  isReleasedStatus,
  multiRepoErrorText,
  normalizeCommitResults,
  normalizeMultiRepoProjects,
  normalizeReleaseResult,
  normalizeScanResult,
  normalizeTaskFolderDetail,
  normalizeTaskFolders,
  safeRepoBranch,
  skippedReasonLabel,
  summarizeInspect,
  validateCommitMessage
} from './multiRepoUtils';

const BACKEND_ERROR_CODES = [
  'bad_request',
  'bad_id',
  'bad_path',
  'root_not_directory',
  'members_required',
  'too_many_members',
  'bad_member',
  'bad_member_name',
  'duplicate_member',
  'member_not_found',
  'bad_kind',
  'member_kind_mismatch',
  'member_missing',
  'member_changed',
  'member_symlink_outside_root',
  'repo_unborn',
  'base_branch_missing',
  'bad_remote',
  'bad_name',
  'bad_branch',
  'bad_message',
  'bad_force',
  'confirmation_required',
  'project_has_active_task_folders',
  'project_root_missing',
  'task_folder_exists',
  'branch_in_use',
  'branch_exists',
  'task_folder_released',
  'task_folder_path_exists',
  'task_folder_create_failed',
  'worktree_create_failed',
  'workspace_attach_failed',
  'no_code_workspace',
  'git_failed',
  'git_timeout',
  'git_unavailable',
  'git_identity_missing',
  'commit_failed',
  'worktree_dirty',
  'unmerged_commits',
  'release_failed',
  'unsafe_task_folder',
  'corrupt_state',
  'state_write_failed',
  'not_found',
  'unauthorized',
  'no_multi_repo',
  'multi_repo_unavailable',
  'multi_repo_failed',
  'timeout'
];

function makeInspectMember(
  overrides: Partial<TaskFolderInspectMember> = {}
): TaskFolderInspectMember {
  return {
    name: 'service-a',
    kind: 'git',
    path: '/tmp/task/service-a',
    branch: 'feature/multi',
    baseBranch: 'main',
    baseCommit: '0123456789abcdef',
    exists: true,
    head: 'abcdef1234567890',
    dirty: false,
    dirtyFiles: [],
    ahead: 0,
    diffStat: '',
    status: 'worktree',
    ...overrides
  };
}

describe('multiRepoErrorText', () => {
  it('覆盖后端全部稳定错误码并保留原始诊断', () => {
    BACKEND_ERROR_CODES.forEach((code) => {
      expect(MULTI_REPO_ERROR_COPY[code], `缺少 ${code} 的中文映射`).toBeTruthy();
      const err = new ApiError(`${code} (400)：raw diagnostic`, 400, code, {
        code,
        error: 'raw diagnostic'
      });
      const text = multiRepoErrorText(err);
      expect(text).toContain(MULTI_REPO_ERROR_COPY[code]);
      expect(text).toContain('raw diagnostic');
      expect(text).not.toContain(`${code} (400)：`);
    });
  });

  it('不重复中文映射，未知错误回退服务端消息，空错误回退通用文案', () => {
    const friendly = MULTI_REPO_ERROR_COPY.bad_path;
    const duplicated = new ApiError(friendly, 400, 'bad_path', { error: friendly });
    const duplicateText = multiRepoErrorText(duplicated);
    expect(duplicateText.split(friendly)).toHaveLength(2);
    expect(duplicateText).toContain('bad_path');
    expect(duplicateText).toContain('HTTP 400');

    const unknown = new ApiError('custom_code (418)：server said no', 418, 'custom_code', {
      error: 'server said no'
    });
    const unknownText = multiRepoErrorText(unknown);
    expect(unknownText).toContain('custom_code');
    expect(unknownText).toContain('HTTP 418');
    expect(unknownText).toContain('server said no');

    expect(multiRepoErrorText(new Error('network down'))).toBe('network down');
    expect(multiRepoErrorText(null)).toBe('多仓操作失败');
    expect(multiRepoErrorText({})).toBe('多仓操作失败');
  });

  it('从 details 中补充工作树、未合并提交、分支与身份相关成员信息', () => {
    const dirty = new ApiError('worktree has uncommitted changes', 409, 'worktree_dirty', {
      error: 'worktree has uncommitted changes',
      details: { members: ['service-a', 'service-b'] }
    });
    const dirtyText = multiRepoErrorText(dirty);
    expect(dirtyText).toContain('以下成员有未提交改动，已拒绝释放');
    expect(dirtyText).toContain('service-a、service-b');

    const unmerged = new ApiError('worktree contains unmerged commits', 409, 'unmerged_commits', {
      error: 'worktree contains unmerged commits',
      details: { members: ['service-a', 'service-b'] }
    });
    const unmergedText = multiRepoErrorText(unmerged);
    expect(unmergedText).toContain('有未合并提交（2 个成员领先：service-a、service-b）');
    expect(unmergedText).toContain('勾选强制释放');

    const inUse = new ApiError('branch is already checked out', 409, 'branch_in_use', {
      error: 'branch is already checked out for service-a',
      details: { member: 'service-a' }
    });
    expect(multiRepoErrorText(inUse)).toContain('成员 service-a');

    const exists = new ApiError('branch already exists', 409, 'branch_exists', {
      error: 'branch already exists for service-b',
      details: { member: 'service-b' }
    });
    expect(multiRepoErrorText(exists)).toContain('成员 service-b');

    const active = new ApiError(
      'project still has active Task Folders',
      409,
      'project_has_active_task_folders',
      { error: 'project still has active Task Folders' }
    );
    expect(multiRepoErrorText(active)).toContain('仍有使用中的 Task Folder，先释放后再删除项目');
  });
});

describe('inspect 汇总与成员格式化', () => {
  it('统计 clean、dirty、missing、ahead、linked 与 worktree', () => {
    const inspect: TaskFolderInspect = {
      taskFolderId: 'tf-1',
      branch: 'feature/multi',
      path: '/tmp/task',
      clean: false,
      members: [
        makeInspectMember({ name: 'clean-repo' }),
        makeInspectMember({
          name: 'dirty-repo',
          dirty: true,
          dirtyFiles: ['README.md', 'new.txt'],
          ahead: 2
        }),
        makeInspectMember({
          name: 'shared-docs',
          kind: 'dir',
          status: 'linked'
        }),
        makeInspectMember({
          name: 'missing-repo',
          exists: false,
          status: 'missing'
        })
      ]
    };

    expect(summarizeInspect(inspect)).toEqual({
      total: 4,
      clean: 2,
      dirty: 1,
      missing: 1,
      ahead: 1,
      linked: 1,
      worktree: 2
    });
    expect(summarizeInspect(null)).toEqual({
      total: 0,
      clean: 0,
      dirty: 0,
      missing: 0,
      ahead: 0,
      linked: 0,
      worktree: 0
    });
  });

  it('格式化成员状态、未提交数量、领先提交、短 SHA 与 diffStat', () => {
    const dirty = formatInspectMember(
      makeInspectMember({
        dirty: true,
        dirtyFiles: ['README.md', 'new.txt'],
        ahead: 3,
        diffStat: 'README.md | 2 +-\n 1 file changed'
      })
    );
    expect(dirty.kindLabel).toBe('Git');
    expect(dirty.status).toBe('worktree');
    expect(dirty.statusLabel).toBe('worktree · 工作树');
    expect(dirty.dirtyLabel).toBe('有未提交改动 2');
    expect(dirty.aheadLabel).toBe('领先 3 个提交');
    expect(dirty.head).toBe('abcdef123456');
    expect(dirty.diffStat).toContain('1 file changed');

    const linked = formatInspectMember(
      makeInspectMember({
        kind: 'dir',
        status: 'linked',
        dirty: false,
        dirtyFiles: [],
        ahead: 0,
        head: '',
        diffStat: ''
      })
    );
    expect(linked.kindLabel).toBe('目录');
    expect(linked.statusLabel).toBe('linked · 符号链接');
    expect(linked.dirtyLabel).toBe('干净');
    expect(linked.aheadLabel).toBe('');

    const missing = formatInspectMember(makeInspectMember({ status: 'missing', exists: false }));
    expect(missing.statusLabel).toBe('missing · 缺失');
  });
});

describe('校验与状态工具', () => {
  it('识别已释放状态', () => {
    expect(isReleasedStatus('released')).toBe(true);
    expect(isReleasedStatus(' RELEASED ')).toBe(true);
    expect(isReleasedStatus('active')).toBe(false);
    expect(isReleasedStatus(undefined)).toBe(false);
  });

  it('校验安全分支名', () => {
    expect(safeRepoBranch('feature/multi-task')).toBe('');
    expect(safeRepoBranch('release/v1_2.3')).toBe('');

    const invalid = [
      '',
      'feature branch',
      '-bad',
      '/bad',
      '.bad',
      'bad/',
      'bad.',
      'bad..branch',
      'bad@{branch',
      'bad//branch',
      'bad~branch',
      'a'.repeat(121)
    ];
    invalid.forEach((branch) => {
      expect(safeRepoBranch(branch), branch).not.toBe('');
    });
  });

  it('校验提交消息与跳过原因', () => {
    expect(validateCommitMessage('ship it')).toBe('');
    expect(validateCommitMessage('   ')).toContain('请输入');
    expect(validateCommitMessage('a'.repeat(501))).toContain('500');
    expect(validateCommitMessage('a\u0000b')).toContain('空字符');
    expect(skippedReasonLabel('clean')).toBe('干净');
    expect(skippedReasonLabel('non_git')).toBe('非 Git');
    expect(skippedReasonLabel('missing')).toBe('缺失');
    expect(skippedReasonLabel('other')).toBe('other');
  });
});

describe('响应归一化', () => {
  it('空字段或畸形数组不会抛错', () => {
    expect(normalizeScanResult({})).toEqual({ root: '', members: [] });
    expect(
      normalizeScanResult({
        root: '/tmp/root',
        members: [null, { name: '' }, { name: 'service-a', kind: 'git', remote: 'origin' }]
      })
    ).toEqual({
      root: '/tmp/root',
      members: [
        {
          name: 'service-a',
          path: '',
          kind: 'git',
          baseBranch: '',
          remote: 'origin'
        }
      ]
    });
    expect(normalizeMultiRepoProjects({ projects: null })).toEqual([]);
    expect(normalizeTaskFolders({ taskFolders: [null, {}] })).toEqual([]);
    expect(normalizeTaskFolderDetail({}, null)).toBeNull();
    expect(normalizeCommitResults({ results: [null, { name: '' }] })).toEqual([]);
  });

  it('保留提交结果、释放结果与异常 payload 中的已发生结果', () => {
    const results: CommitMemberResult[] = normalizeCommitResults({
      results: [
        { name: 'service-a', kind: 'git', committed: true, sha: 'abcdef123456' },
        { name: 'shared-docs', kind: 'dir', committed: false, skipped: 'non_git' }
      ]
    });
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ name: 'service-a', committed: true });
    expect(results[1]).toMatchObject({ name: 'shared-docs', skipped: 'non_git' });

    const error = Object.assign(new Error('commit failed'), {
      code: 'commit_failed',
      payload: { results: [{ name: 'service-a', kind: 'git', committed: true }] }
    });
    expect(extractCommitResults(error)).toHaveLength(1);

    const folder: TaskFolderSummary = {
      id: 'tf-1',
      projectId: 'mp-1',
      branch: 'feature/a',
      path: '/tmp/task',
      workspaceId: 'ws-1',
      status: 'active',
      createdAt: '',
      updatedAt: '',
      releasedAt: '',
      members: []
    };
    expect(normalizeReleaseResult({ released: true, residual: true }, folder)).toEqual({
      taskFolder: folder,
      released: true,
      residual: true
    });
    expect(normalizeReleaseResult(null, folder)).toBeNull();
  });
});
