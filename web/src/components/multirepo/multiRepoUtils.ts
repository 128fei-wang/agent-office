import type {
  CommitMemberResult,
  CreateMultiRepoPrRollupResult,
  MultiRepoChangeStats,
  MultiRepoMember,
  MultiRepoProject,
  MultiRepoPrRollup,
  MultiRepoPrRollupMember,
  MultiRepoPrRollupRecord,
  MultiRepoPrRollupResult,
  MultiRepoPrRollupSummary,
  ReleaseResult,
  ScanResult,
  TaskFolderDetail,
  TaskFolderInspect,
  TaskFolderInspectMember,
  TaskFolderMember,
  TaskFolderSummary
} from '../../api/types';

export const MULTI_REPO_ERROR_COPY: Record<string, string> = {
  bad_request: '请求格式无效',
  bad_id: '项目或 Task Folder ID 无效',
  bad_path: '多仓父目录路径无效、不存在或无法访问',
  root_not_directory: '多仓父目录路径必须是目录',
  members_required: '至少需要选择一个项目成员',
  too_many_members: '项目成员数量超过 100 个上限',
  bad_member: '成员参数无效',
  bad_member_name: '成员名称不合法',
  duplicate_member: '项目成员名称重复',
  member_not_found: '所选成员不在扫描结果中，或已不是父目录的直接子目录',
  bad_kind: '成员类型必须是 git 或 dir',
  member_kind_mismatch: '成员类型与磁盘实际类型不一致',
  member_missing: '项目成员目录缺失',
  member_changed: '项目成员路径或状态已变化，请重新扫描',
  member_symlink_outside_root: '成员符号链接指向项目父目录之外',
  repo_unborn: 'Git 成员仓库还没有任何提交',
  base_branch_missing: 'Git 成员无法解析基线分支，请检查 baseBranch',
  bad_remote: 'remote 名称不合法',
  bad_name: '项目或 Task Folder 名称不合法',
  bad_branch: '分支名不合法或已被 Git 拒绝',
  bad_message: '提交消息必须为 1..500 个字符',
  bad_force: 'force 参数必须是布尔值',
  confirmation_required: '操作需要明确确认后才能执行',
  project_has_active_task_folders: '仍有使用中的 Task Folder，先释放后再删除项目',
  project_root_missing: '项目父目录已不存在或已变化',
  task_folder_exists: '该项目已有相同分支的使用中 Task Folder',
  branch_in_use: '分支已在 Git 成员的 worktree 中使用',
  branch_exists: '分支在 Git 成员中已存在，请先处理旧分支',
  task_folder_released: '该 Task Folder 已释放，不能再次提交或释放（分支仍保留）',
  task_folder_path_exists: 'Task Folder 成员目标路径已存在',
  task_folder_create_failed: '创建 Task Folder 目录失败',
  worktree_create_failed: '创建 Git worktree 失败',
  workspace_attach_failed: 'Task Folder 已创建，但注册为 Code Workspace 失败',
  no_code_workspace: 'Code Workspace 服务不可用，无法创建 Task Folder',
  git_failed: 'Git 命令执行失败',
  git_timeout: 'Git 操作超时',
  git_unavailable: '本机未找到可用的 Git',
  git_identity_missing: 'Git 提交身份未配置，请先设置 user.name 和 user.email',
  commit_failed: '一个或多个仓库提交失败，已成功的提交不会回滚',
  pr_rollup_failed: '一个或多个仓库创建 PR 失败，已成功或已存在的 PR 不会重复创建',
  bad_title: 'PR 标题必须为 1..160 个单行字符',
  bad_body: 'PR 描述必须为 1..8000 个安全字符',
  bad_draft: '草稿参数必须是布尔值',
  gh_missing: '未检测到 GitHub CLI (gh) 或未登录',
  gh_failed: 'GitHub CLI 执行失败',
  gh_timeout: 'GitHub CLI 执行超时',
  gh_invalid_json: 'GitHub CLI 返回了无法解析的结果',
  unsafe_pr_url: 'GitHub 返回的 PR 链接不安全，已拒绝展示',
  worktree_dirty: '以下成员有未提交改动，已拒绝释放',
  unmerged_commits: '有未合并提交，请先处理或勾选强制释放（保留分支）',
  release_failed: '释放 Task Folder 失败，已移除的部分不会自动恢复',
  unsafe_task_folder: 'Task Folder 受管路径不安全，已拒绝操作',
  corrupt_state: '多仓状态文件损坏或与受管路径不一致',
  state_write_failed: '无法保存多仓状态，请检查本机状态目录权限',
  not_found: '未找到对应项目或 Task Folder，可能已被删除',
  unauthorized: '浏览器会话无效或已过期，请刷新页面',
  no_multi_repo: '当前 bridge 未提供多仓后端功能',
  multi_repo_unavailable: '当前 bridge 未提供多仓后端功能',
  multi_repo_failed: '多仓操作失败',
  timeout: '请求超时，请检查本机 bridge 后重试'
};

const INSPECT_STATUS_LABELS: Record<string, string> = {
  worktree: '工作树',
  linked: '符号链接',
  missing: '缺失'
};

const SKIPPED_REASON_LABELS: Record<string, string> = {
  clean: '干净',
  non_git: '非 Git',
  missing: '缺失'
};

const ROLLUP_REASON_LABELS: Record<string, string> = {
  non_git: '非 Git 成员，不创建 PR',
  missing: '工作树缺失',
  dirty_worktree: '存在未提交改动',
  detached_head: '当前不在分支上',
  head_unresolved: '无法读取当前 HEAD',
  no_commits: '相对基线没有新提交',
  same_as_base: '当前分支与基线分支相同',
  no_remote: '未配置 remote',
  remote_unavailable: '无法确认远端分支状态',
  not_pushed: '分支尚未 push 到远端',
  existing_pr: '已存在 PR',
  idempotent_replay: '同一分支与 HEAD 已创建过 PR',
  created: '已创建 PR',
  gh_missing: '未检测到 GitHub CLI (gh)',
  gh_timeout: 'GitHub CLI 执行超时',
  gh_failed: 'GitHub CLI 执行失败',
  gh_invalid_json: 'GitHub CLI 返回格式无效',
  unsafe_pr_url: 'PR 链接不安全，已拒绝'
};

export interface MultiRepoInspectSummary {
  total: number;
  clean: number;
  dirty: number;
  missing: number;
  ahead: number;
  linked: number;
  worktree: number;
}

export interface FormattedInspectMember {
  name: string;
  kindLabel: 'Git' | '目录';
  status: string;
  statusLabel: string;
  dirty: boolean;
  dirtyCount: number;
  dirtyLabel: string;
  dirtyFiles: string[];
  ahead: number;
  aheadLabel: string;
  head: string;
  diffStat: string;
  path: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripCodePrefix(raw: string, code: string): string {
  let text = raw.trim();
  if (!code || !text) return text;
  const pattern = new RegExp(`^${escapeRegExp(code)}\\s*(?:\\(\\d+\\))?[：:]\\s*`, 'i');
  text = text.replace(pattern, '').trim();
  return text;
}

function diagnosticDetail(raw: string, friendly: string, code: string): string {
  let detail = stripCodePrefix(raw, code);
  if (!detail || detail === code) return '';
  if (!friendly) return detail;
  if (detail === friendly) return '';
  if (friendly.includes(detail)) return '';
  if (detail.includes(friendly)) {
    detail = detail
      .replace(friendly, '')
      .replace(/^[：:；;，,\s-]+/, '')
      .trim();
  }
  return detail;
}

function parseMemberFromDiagnostic(raw: string): string {
  const match = raw.match(/(?:for|成员)\s+([A-Za-z0-9._-]{1,80})/i);
  return match ? match[1] : '';
}

function friendlyMultiRepoError(
  code: string,
  details: Record<string, unknown>,
  raw: string
): string {
  const member = asString(details.member).trim() || parseMemberFromDiagnostic(raw);
  const members = asStringArray(details.members);
  switch (code) {
    case 'branch_in_use':
      return member ? `分支已在成员 ${member} 的 worktree 中使用` : MULTI_REPO_ERROR_COPY[code];
    case 'branch_exists':
      return member ? `分支在成员 ${member} 中已存在，请先处理旧分支` : MULTI_REPO_ERROR_COPY[code];
    case 'worktree_dirty':
      return members.length
        ? `以下成员有未提交改动，已拒绝释放：${members.join('、')}`
        : MULTI_REPO_ERROR_COPY[code];
    case 'unmerged_commits':
      return members.length
        ? `有未合并提交（${members.length} 个成员领先：${members.join(
            '、'
          )}）；请先处理或勾选强制释放（保留分支）`
        : MULTI_REPO_ERROR_COPY[code];
    case 'git_identity_missing':
      return members.length
        ? `以下成员未配置 Git 提交身份（user.name 和 user.email）：${members.join('、')}`
        : MULTI_REPO_ERROR_COPY[code];
    case 'commit_failed':
      return members.length
        ? `以下成员提交失败：${members.join('、')}；已成功的提交不会回滚`
        : MULTI_REPO_ERROR_COPY[code];
    case 'release_failed':
      return member
        ? `释放 Task Folder 失败（成员 ${member}），已移除的 worktree 不会自动恢复`
        : MULTI_REPO_ERROR_COPY[code];
    default:
      return MULTI_REPO_ERROR_COPY[code] || '';
  }
}

export function extractErrorPayload(err: unknown): Record<string, unknown> | null {
  const row = asRecord(err);
  if (!row) return null;
  const payload = asRecord(row.payload);
  if (payload && Object.keys(payload).length) return payload;
  if ('results' in row || 'inspect' in row || 'details' in row) return row;
  return payload;
}

export function multiRepoErrorText(err: unknown): string {
  const row = asRecord(err);
  if (!row) {
    const raw = err === null || err === undefined ? '' : String(err).trim();
    return raw || '多仓操作失败';
  }

  const payload = asRecord(row.payload) || {};
  const details = asRecord(payload.details) || asRecord(row.details) || {};
  const code = asString(row.code).trim() || asString(payload.code).trim();
  const status = asNumber(row.status) || asNumber(payload.status);
  let raw =
    asString(payload.error) ||
    asString(payload.message) ||
    asString(row.error) ||
    asString(row.message);
  raw = stripCodePrefix(raw, code);

  const friendly = friendlyMultiRepoError(code, details, raw);
  const detail = diagnosticDetail(raw, friendly, code);
  if (friendly) {
    const meta = [code, status ? `HTTP ${status}` : ''].filter(Boolean).join(' · ');
    let formatted = meta ? `${friendly}（${meta}）` : friendly;
    if (detail) formatted += `：${detail}`;
    return formatted;
  }
  if (code && status) return `${code}（HTTP ${status}）：${detail || '请求失败'}`;
  if (code) return `${code}：${detail || '请求失败'}`;
  if (status) return `HTTP ${status}：${detail || '请求失败'}`;
  return detail || '多仓操作失败';
}

export function isReleasedStatus(status: unknown): boolean {
  return typeof status === 'string' && status.trim().toLowerCase() === 'released';
}

export function safeRepoBranch(value: unknown): string {
  const branch = typeof value === 'string' ? value : '';
  if (!branch) return '请输入分支名';
  if (branch.length > 120) return '分支名不能超过 120 个字符';
  if (
    Array.from(branch).some((char) => {
      const code = char.codePointAt(0) || 0;
      return /\s/.test(char) || code < 32 || code === 127;
    })
  ) {
    return '分支名不能包含空白或控制字符';
  }
  if (branch.startsWith('-')) return '分支名不能以 - 开头';
  if (branch.startsWith('/') || branch.startsWith('.')) return '分支名不能以 / 或 . 开头';
  if (branch.endsWith('/') || branch.endsWith('.')) return '分支名不能以 / 或 . 结尾';
  if (branch.includes('..')) return '分支名不能包含 ..';
  if (branch.includes('@{')) return '分支名不能包含 @{';
  if (branch.includes('//')) return '分支名不能包含连续的 //';
  if (!/^[A-Za-z0-9._/-]+$/.test(branch)) {
    return '分支名只能包含字母、数字、点、下划线、斜杠和连字符';
  }
  return '';
}

export function validateCommitMessage(value: unknown): string {
  const raw = typeof value === 'string' ? value : '';
  const message = raw.trim();
  if (!message) return '请输入提交消息';
  if (message.length > 500) return '提交消息不能超过 500 个字符';
  if (message.includes('\u0000')) return '提交消息不能包含空字符';
  return '';
}

export function normalizeScanResult(value: unknown): ScanResult {
  const record = asRecord(value) || {};
  const rawMembers = Array.isArray(value)
    ? value
    : Array.isArray(record.members)
      ? record.members
      : [];
  const members = rawMembers
    .map(normalizeMultiRepoMember)
    .filter((member): member is MultiRepoMember => Boolean(member));
  return {
    root: asString(record.root),
    members
  };
}

function normalizeMultiRepoMember(value: unknown): MultiRepoMember | null {
  const row = asRecord(value);
  if (!row) return null;
  const name = asString(row.name).trim();
  if (!name) return null;
  return {
    name,
    path: asString(row.path),
    kind: row.kind === 'git' ? 'git' : 'dir',
    baseBranch: asString(row.baseBranch),
    remote: asString(row.remote)
  };
}

function normalizeTaskFolderMember(value: unknown): TaskFolderMember | null {
  const base = normalizeMultiRepoMember(value);
  const row = asRecord(value);
  if (!base || !row) return null;
  return {
    ...base,
    sourcePath: asString(row.sourcePath),
    branch: asString(row.branch),
    baseCommit: asString(row.baseCommit)
  };
}

export function normalizeMultiRepoProject(value: unknown): MultiRepoProject | null {
  const row = asRecord(value);
  if (!row) return null;
  const id = asString(row.id).trim();
  if (!id) return null;
  const members = Array.isArray(row.members)
    ? row.members
        .map(normalizeMultiRepoMember)
        .filter((member): member is MultiRepoMember => Boolean(member))
    : [];
  return {
    id,
    name: asString(row.name).trim() || id,
    root: asString(row.root),
    members,
    createdAt: asString(row.createdAt),
    updatedAt: asString(row.updatedAt),
    activeTaskFolderCount: Math.max(0, Math.floor(asNumber(row.activeTaskFolderCount, 0)))
  };
}

export function normalizeMultiRepoProjects(value: unknown): MultiRepoProject[] {
  const record = asRecord(value);
  const raw = Array.isArray(value)
    ? value
    : record && Array.isArray(record.projects)
      ? record.projects
      : [];
  return raw
    .map(normalizeMultiRepoProject)
    .filter((project): project is MultiRepoProject => Boolean(project));
}

export function normalizeTaskFolderSummary(value: unknown): TaskFolderSummary | null {
  const row = asRecord(value);
  if (!row) return null;
  const id = asString(row.id).trim();
  if (!id) return null;
  const members = Array.isArray(row.members)
    ? row.members
        .map(normalizeTaskFolderMember)
        .filter((member): member is TaskFolderMember => Boolean(member))
    : [];
  const summary: TaskFolderSummary = {
    id,
    projectId: asString(row.projectId),
    branch: asString(row.branch),
    path: asString(row.path),
    workspaceId: asString(row.workspaceId),
    status: asString(row.status).trim() || 'active',
    createdAt: asString(row.createdAt),
    updatedAt: asString(row.updatedAt),
    releasedAt: asString(row.releasedAt),
    members
  };
  const lastCommitAt = asString(row.lastCommitAt);
  const lastCommitMessage = asString(row.lastCommitMessage);
  if (lastCommitAt) summary.lastCommitAt = lastCommitAt;
  if (lastCommitMessage) summary.lastCommitMessage = lastCommitMessage;
  return summary;
}

export function normalizeTaskFolders(value: unknown): TaskFolderSummary[] {
  const record = asRecord(value);
  const raw = Array.isArray(value)
    ? value
    : record && Array.isArray(record.taskFolders)
      ? record.taskFolders
      : [];
  return raw
    .map(normalizeTaskFolderSummary)
    .filter((folder): folder is TaskFolderSummary => Boolean(folder));
}

function normalizeTaskFolderInspectMember(value: unknown): TaskFolderInspectMember | null {
  const row = asRecord(value);
  if (!row) return null;
  const name = asString(row.name).trim();
  if (!name) return null;
  const kind = row.kind === 'git' ? 'git' : 'dir';
  const status = asString(row.status).trim().toLowerCase() || 'missing';
  const member: TaskFolderInspectMember = {
    name,
    kind,
    path: asString(row.path),
    branch: asString(row.branch),
    baseBranch: asString(row.baseBranch),
    baseCommit: asString(row.baseCommit),
    exists: asBoolean(row.exists),
    dirty: asBoolean(row.dirty),
    dirtyFiles: asStringArray(row.dirtyFiles),
    status
  };
  const head = asString(row.head);
  const diffStat = asString(row.diffStat);
  if (head) member.head = head;
  if (diffStat) member.diffStat = diffStat;
  if (row.ahead !== undefined) {
    member.ahead = Math.max(0, Math.floor(asNumber(row.ahead, 0)));
  }
  return member;
}

export function normalizeTaskFolderInspect(value: unknown): TaskFolderInspect | null {
  const row = asRecord(value);
  if (!row) return null;
  const hasKnownField =
    Boolean(asString(row.taskFolderId)) ||
    Boolean(asString(row.branch)) ||
    Boolean(asString(row.path)) ||
    Array.isArray(row.members);
  if (!hasKnownField) return null;
  const members = Array.isArray(row.members)
    ? row.members
        .map(normalizeTaskFolderInspectMember)
        .filter((member): member is TaskFolderInspectMember => Boolean(member))
    : [];
  return {
    taskFolderId: asString(row.taskFolderId),
    branch: asString(row.branch),
    path: asString(row.path),
    clean: asBoolean(row.clean),
    members
  };
}

export function normalizeTaskFolderDetail(
  value: unknown,
  fallbackTaskFolder?: TaskFolderSummary | null
): TaskFolderDetail | null {
  const row = asRecord(value);
  if (!row) return null;
  const inspect = normalizeTaskFolderInspect(row.inspect);
  if (!inspect) return null;
  const normalizedFolder = normalizeTaskFolderSummary(row.taskFolder);
  const matchingFallback =
    fallbackTaskFolder && fallbackTaskFolder.id === inspect.taskFolderId
      ? fallbackTaskFolder
      : null;
  const folder: TaskFolderSummary = normalizedFolder ||
    matchingFallback || {
      id: inspect.taskFolderId,
      projectId: '',
      branch: inspect.branch,
      path: inspect.path,
      workspaceId: '',
      status: 'active',
      createdAt: '',
      updatedAt: '',
      releasedAt: '',
      members: []
    };
  return {
    taskFolder: {
      ...folder,
      branch: inspect.branch || folder.branch,
      path: inspect.path || folder.path
    },
    inspect
  };
}

export function normalizeCommitResults(value: unknown): CommitMemberResult[] {
  const record = asRecord(value);
  const raw = Array.isArray(value)
    ? value
    : record && Array.isArray(record.results)
      ? record.results
      : [];
  return raw
    .map((item) => {
      const row = asRecord(item);
      if (!row) return null;
      const name = asString(row.name).trim();
      if (!name) return null;
      const result: CommitMemberResult = {
        name,
        kind: row.kind === 'git' ? 'git' : 'dir',
        committed: asBoolean(row.committed)
      };
      const skipped = asString(row.skipped).trim();
      const sha = asString(row.sha).trim();
      const error = asString(row.error).trim();
      if (skipped) result.skipped = skipped;
      if (sha) result.sha = sha;
      if (error) result.error = error;
      return result;
    })
    .filter((item): item is CommitMemberResult => Boolean(item));
}

export function extractCommitResults(err: unknown): CommitMemberResult[] {
  const payload = extractErrorPayload(err);
  if (!payload) return [];
  const direct = asRecord(err);
  const details = asRecord(payload.details);
  return normalizeCommitResults(payload.results ?? direct?.results ?? details?.results);
}

export function normalizeReleaseResult(
  value: unknown,
  fallbackTaskFolder?: TaskFolderSummary | null
): ReleaseResult | null {
  const row = asRecord(value);
  if (!row) return null;
  const folder = normalizeTaskFolderSummary(row.taskFolder) || fallbackTaskFolder || null;
  if (!folder) return null;
  const result: ReleaseResult = {
    taskFolder: folder,
    released: asBoolean(row.released)
  };
  if (row.residual !== undefined) result.residual = asBoolean(row.residual);
  if (row.removed !== undefined) result.removed = asStringArray(row.removed);
  if (row.remaining !== undefined) result.remaining = asStringArray(row.remaining);
  return result;
}

export function summarizeInspect(
  inspect: TaskFolderInspect | null | undefined
): MultiRepoInspectSummary {
  const summary: MultiRepoInspectSummary = {
    total: 0,
    clean: 0,
    dirty: 0,
    missing: 0,
    ahead: 0,
    linked: 0,
    worktree: 0
  };
  const members = inspect && Array.isArray(inspect.members) ? inspect.members : [];
  members.forEach((member) => {
    summary.total += 1;
    const status = asString(member.status).trim().toLowerCase() || 'missing';
    if (status === 'missing') {
      summary.missing += 1;
    } else {
      if (status === 'linked') summary.linked += 1;
      if (status === 'worktree') summary.worktree += 1;
      if (asBoolean(member.dirty)) summary.dirty += 1;
      else summary.clean += 1;
    }
    if (asNumber(member.ahead, 0) > 0) summary.ahead += 1;
  });
  return summary;
}

export function formatInspectMember(member: TaskFolderInspectMember): FormattedInspectMember {
  const status = asString(member.status).trim().toLowerCase() || 'missing';
  const statusLabel = INSPECT_STATUS_LABELS[status] || status;
  const dirtyFiles = asStringArray(member.dirtyFiles);
  const dirty = asBoolean(member.dirty);
  const ahead = Math.max(0, Math.floor(asNumber(member.ahead, 0)));
  return {
    name: asString(member.name).trim(),
    kindLabel: member.kind === 'git' ? 'Git' : '目录',
    status,
    statusLabel: `${status} · ${statusLabel}`,
    dirty,
    dirtyCount: dirtyFiles.length,
    dirtyLabel: dirty
      ? dirtyFiles.length
        ? `有未提交改动 ${dirtyFiles.length}`
        : '有未提交改动'
      : '干净',
    dirtyFiles,
    ahead,
    aheadLabel: ahead > 0 ? `领先 ${ahead} 个提交` : '',
    head: asString(member.head).trim().slice(0, 12),
    diffStat: asString(member.diffStat),
    path: asString(member.path)
  };
}

export function skippedReasonLabel(reason: unknown): string {
  const raw = asString(reason).trim();
  return SKIPPED_REASON_LABELS[raw] || raw || '未提交';
}

export function safePrUrl(value: unknown): string {
  const raw = asString(value).trim();
  const hasUnsafeChar = Array.from(raw).some((char) => {
    const code = char.codePointAt(0) || 0;
    return /\s/.test(char) || code < 32 || code === 127;
  });
  if (!raw || raw.length > 500 || hasUnsafeChar || raw.includes('\\')) {
    return '';
  }
  try {
    const parsed = new URL(raw);
    if (
      parsed.protocol !== 'https:' ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      return '';
    }
    if (!/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9]\d{0,11}$/.test(parsed.pathname)) {
      return '';
    }
    return raw;
  } catch {
    return '';
  }
}

export function rollupReasonLabel(reason: unknown): string {
  const raw = asString(reason).trim();
  if (!raw) return '';
  return ROLLUP_REASON_LABELS[raw] || raw;
}

function normalizePrCommit(value: unknown) {
  const row = asRecord(value);
  if (!row) return null;
  const sha = asString(row.sha).trim();
  if (!sha) return null;
  return {
    sha,
    shortSha: asString(row.shortSha).trim() || sha.slice(0, 7),
    subject: asString(row.subject).trim()
  };
}

function normalizeChangeStats(value: unknown): MultiRepoChangeStats {
  const row = asRecord(value) || {};
  const items = (Array.isArray(row.items) ? row.items : [])
    .map((item) => {
      const entry = asRecord(item);
      if (!entry) return null;
      const path = asString(entry.path).trim();
      if (!path) return null;
      return {
        path,
        additions: Math.max(0, Math.floor(asNumber(entry.additions, 0))),
        deletions: Math.max(0, Math.floor(asNumber(entry.deletions, 0))),
        binary: asBoolean(entry.binary)
      };
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  return {
    files: Math.max(0, Math.floor(asNumber(row.files, items.length))),
    additions: Math.max(0, Math.floor(asNumber(row.additions, 0))),
    deletions: Math.max(0, Math.floor(asNumber(row.deletions, 0))),
    binary: Math.max(0, Math.floor(asNumber(row.binary, 0))),
    items,
    ignoredPaths: Math.max(0, Math.floor(asNumber(row.ignoredPaths, 0))),
    truncated: asBoolean(row.truncated),
    diffStat: asString(row.diffStat)
  };
}

function normalizePrRollupMember(value: unknown): MultiRepoPrRollupMember | null {
  const row = asRecord(value);
  if (!row) return null;
  const name = asString(row.name).trim();
  if (!name) return null;
  const kind = row.kind === 'git' ? 'git' : 'dir';
  const dirtyFiles = asStringArray(row.dirtyFiles);
  const commits = (Array.isArray(row.commits) ? row.commits : [])
    .map(normalizePrCommit)
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  const changes = normalizeChangeStats(row.changes);
  const createable = asBoolean(row.createable);
  const status = asString(row.status).trim().toLowerCase() || 'missing';
  return {
    name,
    kind,
    path: asString(row.path),
    status,
    exists: row.exists === undefined ? status !== 'missing' : asBoolean(row.exists),
    branch: asString(row.branch),
    baseBranch: asString(row.baseBranch),
    baseCommit: asString(row.baseCommit),
    head: asString(row.head),
    headSha: asString(row.headSha),
    dirty: asBoolean(row.dirty),
    dirtyFiles,
    ahead: Math.max(0, Math.floor(asNumber(row.ahead, commits.length))),
    commits,
    remote: asString(row.remote),
    remoteStatus:
      asString(row.remoteStatus).trim().toLowerCase() || (row.remote ? 'unavailable' : 'no_remote'),
    remoteBranchExists: asBoolean(row.remoteBranchExists),
    remoteHead: asString(row.remoteHead),
    remoteMatchesHead: asBoolean(row.remoteMatchesHead),
    changes,
    diffStat: asString(row.diffStat) || changes.diffStat,
    prState: asString(row.prState).trim().toLowerCase() || (createable ? 'ready' : 'blocked'),
    createable,
    reason: asString(row.reason).trim(),
    prUrl: safePrUrl(row.prUrl)
  };
}

function normalizePrRollupSummary(
  value: unknown,
  members: MultiRepoPrRollupMember[]
): MultiRepoPrRollupSummary {
  const row = asRecord(value) || {};
  return {
    total: Math.max(0, Math.floor(asNumber(row.total, members.length))),
    git: Math.max(0, Math.floor(asNumber(row.git, members.filter((m) => m.kind === 'git').length))),
    dir: Math.max(0, Math.floor(asNumber(row.dir, members.filter((m) => m.kind === 'dir').length))),
    dirty: Math.max(0, Math.floor(asNumber(row.dirty, members.filter((m) => m.dirty).length))),
    missing: Math.max(
      0,
      Math.floor(asNumber(row.missing, members.filter((m) => m.status === 'missing').length))
    ),
    createable: Math.max(
      0,
      Math.floor(asNumber(row.createable, members.filter((m) => m.createable).length))
    ),
    existing: Math.max(
      0,
      Math.floor(asNumber(row.existing, members.filter((m) => m.prState === 'existing').length))
    ),
    blocked: Math.max(
      0,
      Math.floor(asNumber(row.blocked, members.filter((m) => m.prState === 'blocked').length))
    ),
    commits: Math.max(
      0,
      Math.floor(
        asNumber(
          row.commits,
          members.reduce((sum, item) => sum + item.ahead, 0)
        )
      )
    ),
    files: Math.max(
      0,
      Math.floor(
        asNumber(
          row.files,
          members.reduce((sum, item) => sum + item.changes.files, 0)
        )
      )
    ),
    additions: Math.max(
      0,
      Math.floor(
        asNumber(
          row.additions,
          members.reduce((sum, item) => sum + item.changes.additions, 0)
        )
      )
    ),
    deletions: Math.max(
      0,
      Math.floor(
        asNumber(
          row.deletions,
          members.reduce((sum, item) => sum + item.changes.deletions, 0)
        )
      )
    )
  };
}

export function normalizePrRollupResults(value: unknown): MultiRepoPrRollupResult[] {
  const record = asRecord(value);
  const raw = Array.isArray(value)
    ? value
    : record && Array.isArray(record.results)
      ? record.results
      : [];
  return raw
    .map((item) => {
      const row = asRecord(item);
      if (!row) return null;
      const name = asString(row.name).trim();
      if (!name) return null;
      const rawStatus = asString(row.status).trim().toLowerCase();
      const status = ['created', 'existing', 'failed', 'skipped'].includes(rawStatus)
        ? rawStatus
        : 'failed';
      const result: MultiRepoPrRollupResult = {
        name,
        kind: row.kind === 'git' ? 'git' : 'dir',
        status,
        reason: asString(row.reason).trim(),
        error: asString(row.error).trim()
      };
      const branch = asString(row.branch).trim();
      const head = asString(row.head).trim();
      const shortHead = asString(row.shortHead).trim();
      const prState = asString(row.prState).trim().toUpperCase();
      const prUrl = safePrUrl(row.prUrl);
      if (branch) result.branch = branch;
      if (head) result.head = head;
      if (shortHead) result.shortHead = shortHead;
      if (prState) result.prState = prState;
      if (prUrl) result.prUrl = prUrl;
      if (!result.reason) delete result.reason;
      if (!result.error) delete result.error;
      return result;
    })
    .filter((item): item is MultiRepoPrRollupResult => Boolean(item));
}

export function extractPrRollupResults(err: unknown): MultiRepoPrRollupResult[] {
  const payload = extractErrorPayload(err);
  if (!payload) return [];
  const record = asRecord(payload.record);
  return normalizePrRollupResults(payload.results ?? record?.results);
}

function normalizePrRollupRecord(value: unknown): MultiRepoPrRollupRecord | null {
  const row = asRecord(value);
  if (!row) return null;
  const id = asString(row.id).trim();
  const taskFolderId = asString(row.taskFolderId).trim();
  if (!id || !taskFolderId) return null;
  return {
    id,
    taskFolderId,
    branch: asString(row.branch),
    createdAt: asString(row.createdAt),
    completedAt: asString(row.completedAt),
    results: normalizePrRollupResults(row.results)
  };
}

export function normalizeMultiRepoPrRollup(value: unknown): MultiRepoPrRollup | null {
  const outer = asRecord(value);
  if (!outer) return null;
  const row = asRecord(outer.rollup) || outer;
  const members = (Array.isArray(row.members) ? row.members : [])
    .map(normalizePrRollupMember)
    .filter((item): item is MultiRepoPrRollupMember => Boolean(item));
  if (!members.length && !asString(row.taskFolderId)) return null;
  const summary = normalizePrRollupSummary(row.summary, members);
  const history = (Array.isArray(row.history) ? row.history : [])
    .map(normalizePrRollupRecord)
    .filter((item): item is MultiRepoPrRollupRecord => Boolean(item));
  return {
    taskFolderId: asString(row.taskFolderId),
    branch: asString(row.branch),
    path: asString(row.path),
    clean: asBoolean(row.clean),
    summary,
    members,
    lastRollup: normalizePrRollupRecord(row.lastRollup) || history[history.length - 1] || null,
    history
  };
}

export function normalizeCreatePrRollupResult(
  value: unknown
): CreateMultiRepoPrRollupResult | null {
  const row = asRecord(value);
  if (!row) return null;
  const rollup = normalizeMultiRepoPrRollup(row.rollup);
  const record = normalizePrRollupRecord(row.record) || rollup?.lastRollup || null;
  if (!rollup || !record) return null;
  return {
    rollup,
    record,
    results: normalizePrRollupResults(row.results ?? record.results)
  };
}
