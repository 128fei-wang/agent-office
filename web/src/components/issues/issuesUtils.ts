import { excerpt } from '../../utils/format';

const REPO_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/[A-Za-z0-9._-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,200}$/;

const FRIENDLY_ERRORS: Record<string, string> = {
  github_unauthorized: 'GitHub 认证失败，请检查服务端配置的 token。',
  github_forbidden: 'GitHub 拒绝访问，请检查 token 是否具备该仓库权限。',
  github_not_found: '未找到对应仓库或 Issue，请检查 owner/repo、编号和访问权限。',
  github_timeout: 'GitHub 请求超时，请稍后重试。',
  github_unreachable: '无法连接 GitHub API，请检查网络或企业主机配置。',
  github_response_too_large: 'GitHub 响应超过大小上限，已拒绝读取。',
  github_upstream_error: 'GitHub 服务暂时不可用，请稍后重试。',
  github_config_insecure: 'GitHub 凭据文件权限不安全，请将 github.json 权限设为 600。',
  github_config_invalid: 'GitHub 集成配置无效，请检查 github.json 或环境变量。',
  github_host_not_allowed: 'GitHub API 主机未列入显式 HTTPS 白名单。',
  github_not_issue: '该编号对应 Pull Request，不是 Issue。',
  bad_repo: '仓库格式应为 owner/repo，例如 acme/demo。',
  bad_limit: '每次最多显示 50 条 Issue，请重新搜索。',
  bad_state: '筛选状态只能是 open、closed 或 all。',
  bad_query: '搜索内容不能包含 repo、org 或 user 限定符。',
  bad_base_branch: '基础分支名不合法，请检查分支格式。',
  workspace_not_found: '项目工作区不存在或已被移除。',
  workspace_unavailable: '项目工作区服务暂不可用。',
  forbidden_run_field: '请求包含不支持的字段，不能注入 Worker 命令、权限或模型。',
  github_link_save_failed: 'Run 已创建，但保存关联失败；半成品已清理，请重试。',
  github_run_create_failed: '创建 Run 失败，请检查工作区与分支后重试。',
  no_github_issues: '当前 bridge 未启用 GitHub Issues 集成。'
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asStatus(value: unknown): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : 0;
}

export function issuesErrorText(err: unknown): string {
  const row = asRecord(err);
  const payload = asRecord(row?.payload) || {};
  const code = asText(row?.code) || asText(payload.code);
  const status = asStatus(row?.status) || asStatus(payload.status);
  const retryRaw = payload.retryAfter ?? row?.retryAfter;
  const retryAfter = Number(retryRaw);
  const raw = (
    asText(payload.error) ||
    asText(payload.message) ||
    asText(row?.error) ||
    asText(row?.message)
  ).replace(/^[A-Za-z0-9_.-]+\s*\(\d+\)：/, '');

  if (code === 'github_rate_limited' || status === 429) {
    if (Number.isFinite(retryAfter) && retryAfter > 0) {
      return `GitHub 请求频率受限，请在 ${Math.floor(retryAfter)} 秒后重试。`;
    }
    return 'GitHub 请求频率受限，请稍后重试。';
  }
  if (code && FRIENDLY_ERRORS[code]) return FRIENDLY_ERRORS[code];
  if (status === 401) return FRIENDLY_ERRORS.github_unauthorized;
  if (status === 403) return FRIENDLY_ERRORS.github_forbidden;
  if (status === 404) return FRIENDLY_ERRORS.github_not_found;
  if (raw) return excerpt(raw, 260);
  return 'GitHub Issues 请求失败，请稍后重试。';
}

export function validateRepoInput(value: string): string {
  const raw = value.trim();
  if (!raw) return '请输入仓库，例如 acme/demo。';
  if (raw.length > 140 || !REPO_RE.test(raw)) {
    return '仓库格式应为 owner/repo，不能包含协议、空格或额外路径。';
  }
  if (raw.endsWith('/.') || raw.endsWith('/..')) {
    return '仓库路径不能指向当前或上级目录。';
  }
  return '';
}

export function normalizedRepo(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizedBaseBranch(value: string): string {
  return value.trim() || 'dev';
}

export function validateBaseBranchInput(value: string): string {
  const branch = value.trim();
  if (!branch) return '';
  if (branch.length > 200) return '基础分支名不能超过 200 个字符。';
  if (
    branch.startsWith('-') ||
    branch.startsWith('/') ||
    branch.startsWith('.') ||
    branch.endsWith('/') ||
    branch.endsWith('.') ||
    branch.endsWith('.lock')
  ) {
    return '基础分支名不能以 -、/ 或 . 开头，也不能以 /、. 或 .lock 结尾。';
  }
  if (
    branch.includes('..') ||
    branch.includes('//') ||
    branch.includes('@{') ||
    branch === 'HEAD' ||
    branch === '@' ||
    !BRANCH_RE.test(branch) ||
    branch.split('/').some((part) => !part || part === '.' || part === '..')
  ) {
    return '基础分支名只能包含字母、数字和 ._/-，且不能包含 ..、// 或 @{。';
  }
  return '';
}

export function isSafeHttpsUrl(value: string): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}
