import { errorMessage } from '../../utils/format';

const CODE_RUN_ERROR_MESSAGES: Record<string, string> = {
  not_stopped: '当前运行尚未等待审核（可能仍在运行或已结束）',
  worktree_not_frozen: '工作区尚未冻结，请先停止/冻结 Worker 后再提交',
  base_mismatch: '审核后工作区内容发生变化，请重新审阅并重新运行',
  diff_mismatch: '审核后工作区内容发生变化，请重新审阅并重新运行',
  worktree_modified: '审核后工作区内容发生变化，请重新审阅并重新运行',
  folder_not_git: '文件夹项目不适用 Git 操作（提交/推送/PR）',
  run_pending: 'Worker 尚未产出可提交结果',
  not_committed: '请先审核通过并提交',
  not_pushed: '请先推送分支，再创建 PR',
  gh_missing: '未检测到 GitHub CLI (gh)，请安装并登录后重试，或手动创建 PR',
  pr_failed: '创建 PR 失败，请检查 gh 登录/远端/分支',
  push_failed: '推送失败，请检查远端、网络与分支状态',
  push_confirmation_required: '推送前需要明确确认',
  bad_run: '运行缺少有效的工作区或基线，无法提交',
  worktree_missing: '工作区已不存在，无法执行 Git 操作',
  no_remote: '未找到远端仓库，请检查 Git remote 配置',
  worktree_dirty: '项目目录存在未提交改动，请先处理后再继续',
  bad_base: 'base 分支名不合法，请填写如 main 的安全分支名',
  git_add_failed: '暂存变更失败，请检查工作区状态后重试',
  git_commit_failed: '创建提交失败，请检查工作区状态后重试',
  no_db: '运行数据库暂不可用，请稍后重试',
  no_runner: '运行器暂不可用，请稍后重试',
  no_code_workspace: '代码工作区服务暂不可用，请稍后重试',
  timeout: '请求超时，请检查服务状态后重试',
  not_found: '未找到该运行，可能已被移除'
};

export function codeRunErrorCode(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const record = err as { code?: unknown; payload?: unknown };
  if (typeof record.code === 'string' && record.code.trim()) return record.code.trim();
  if (record.payload && typeof record.payload === 'object') {
    const payload = record.payload as { code?: unknown };
    if (typeof payload.code === 'string' && payload.code.trim()) return payload.code.trim();
  }
  return '';
}

export function codeRunErrorMessage(err: unknown): string {
  const raw = errorMessage(err);
  let code = codeRunErrorCode(err);
  if (!code) {
    code =
      Object.keys(CODE_RUN_ERROR_MESSAGES).find(
        (candidate) =>
          raw === candidate ||
          raw.startsWith(`${candidate} `) ||
          raw.startsWith(`${candidate}(`) ||
          raw.startsWith(`${candidate} (`)
      ) || '';
  }
  const friendly = code ? CODE_RUN_ERROR_MESSAGES[code] : '';
  if (!friendly) return raw;
  const diagnostic = raw.includes(code) ? raw : `${code}: ${raw}`;
  return `${friendly}（${diagnostic}）`;
}

export function safeHttpUrl(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? raw : '';
  } catch {
    return '';
  }
}
