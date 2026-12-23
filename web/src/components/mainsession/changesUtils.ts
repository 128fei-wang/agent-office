import type { AgentCheckpoint, AgentSessionDiff, AgentSessionDiffFile } from '../../api/types';
import { NETWORK_UNREACHABLE_MESSAGE, isNetworkErrorMessage } from '../../utils/format';

export const MAX_COMMIT_MESSAGE_CHARS = 200;
export const MAX_PATCH_PREVIEW_CHARS = 60_000;

const GIT_STATUS_LABELS: Record<string, string> = {
  M: '已修改',
  A: '新增',
  D: '已删除',
  R: '重命名',
  C: '已复制',
  U: '冲突',
  '??': '未跟踪'
};

const GIT_STATUS_ALIASES: Record<string, string> = {
  MODIFIED: '已修改',
  ADDED: '新增',
  DELETED: '已删除',
  RENAMED: '重命名',
  COPIED: '已复制',
  UNMERGED: '冲突',
  UNTRACKED: '未跟踪'
};

const COMMIT_ERROR_MESSAGES: Record<string, string> = {
  no_changes: '没有可提交的改动',
  not_a_git_repository: '非 Git 工作区，无法提交',
  not_git: '非 Git 工作区，无法提交',
  git_unavailable: 'Git 不可用，无法提交',
  message_too_long: '提交说明不能超过 200 个字符'
};

const ROLLBACK_ERROR_MESSAGES: Record<string, string> = {
  no_checkpoints: '暂无可回滚检查点',
  checkpoint_not_found: '所选检查点不存在或已被清理，请刷新后重试',
  not_a_git_repository: '非 Git 工作区，无法回滚',
  not_git: '非 Git 工作区，无法回滚',
  rollback_conflict: '工作区状态已变化，请刷新后重试'
};

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function checkpointTimestamp(checkpoint: AgentCheckpoint): number | null {
  const parsed = Date.parse(normalizeText(checkpoint.createdAt));
  return Number.isFinite(parsed) ? parsed : null;
}

function extractErrorCode(error: unknown): string {
  if (error instanceof Error) {
    const message = normalizeText(error.message);
    const match = message.match(/^([a-zA-Z][a-zA-Z0-9_.-]*)\s*\(/);
    if (match) return match[1];
    const singleToken = message.match(/^([A-Z][A-Z0-9_.-]{2,})$/);
    return singleToken ? singleToken[1] : '';
  }

  if (!isRecord(error)) {
    const message = normalizeText(error);
    const match = message.match(/^([a-zA-Z][a-zA-Z0-9_.-]*)\s*\(/);
    if (match) return match[1];
    const singleToken = message.trim().match(/^([A-Z][A-Z0-9_.-]{2,})$/);
    return singleToken ? singleToken[1] : '';
  }

  if (typeof error.code === 'string') {
    const code = normalizeText(error.code);
    if (code) return code;
  }

  if (isRecord(error.payload) && typeof error.payload.code === 'string') {
    const code = normalizeText(error.payload.code);
    if (code) return code;
  }

  const detail =
    typeof error.message === 'string'
      ? error.message
      : typeof error.error === 'string'
        ? error.error
        : '';
  const match = detail.match(/^([a-zA-Z][a-zA-Z0-9_.-]*)\s*\(/);
  return match ? match[1] : '';
}

function extractErrorDetail(error: unknown): string {
  if (error instanceof Error) return normalizeText(error.message);
  if (isRecord(error)) {
    return normalizeText(error.message) || normalizeText(error.error);
  }
  return normalizeText(error);
}

export interface NormalizedSessionDiff extends AgentSessionDiff {
  summary: string;
  stat: string;
  patch: string;
  truncated: boolean;
  files: AgentSessionDiffFile[];
}

export function normalizeAgentSessionDiff(diff?: AgentSessionDiff | null): NormalizedSessionDiff {
  return {
    summary: normalizeText(diff?.summary),
    stat: normalizeText(diff?.stat),
    patch: typeof diff?.patch === 'string' ? diff.patch : '',
    truncated: diff?.truncated === true,
    files: Array.isArray(diff?.files) ? diff.files : []
  };
}

export function formatGitStatus(status: unknown): string {
  const raw = normalizeText(status);
  if (!raw) return '已修改';

  const normalized = raw.toUpperCase();
  if (normalized in GIT_STATUS_LABELS) return GIT_STATUS_LABELS[normalized];
  if (normalized in GIT_STATUS_ALIASES) return GIT_STATUS_ALIASES[normalized];
  if (normalized.length <= 2 && normalized[0] && normalized[0] !== '?') {
    const byCode = GIT_STATUS_LABELS[normalized[0]];
    if (byCode) return byCode;
  }
  return `状态码 ${truncate(raw, 24)}`;
}

export function validateCommitMessage(value: unknown): string {
  const message = typeof value === 'string' ? value.trim() : '';
  if (!message) return '请输入提交说明';
  if (Array.from(message).length > MAX_COMMIT_MESSAGE_CHARS) {
    return `提交说明不能超过 ${MAX_COMMIT_MESSAGE_CHARS} 个字符`;
  }
  return '';
}

export function summarizeCheckpoint(checkpoint: AgentCheckpoint): string {
  return normalizeText(checkpoint.summary) || '回合前检查点';
}

export function sortCheckpointsDescending(
  checkpoints: readonly AgentCheckpoint[]
): AgentCheckpoint[] {
  return checkpoints
    .map((checkpoint, index) => ({
      checkpoint,
      index,
      timestamp: checkpointTimestamp(checkpoint)
    }))
    .sort((left, right) => {
      if (left.timestamp !== right.timestamp) {
        if (left.timestamp === null) return 1;
        if (right.timestamp === null) return -1;
        return right.timestamp - left.timestamp;
      }
      const leftSeq = typeof left.checkpoint.seq === 'number' ? left.checkpoint.seq : -1;
      const rightSeq = typeof right.checkpoint.seq === 'number' ? right.checkpoint.seq : -1;
      if (leftSeq !== rightSeq) return rightSeq - leftSeq;
      return left.index - right.index;
    })
    .map((entry) => entry.checkpoint);
}

export function pickLatestCheckpoint(
  checkpoints: readonly AgentCheckpoint[]
): AgentCheckpoint | null {
  return sortCheckpointsDescending(checkpoints)[0] || null;
}

export function formatCheckpointTime(value: unknown): string {
  const raw = normalizeText(value);
  if (!raw) return '时间未知';
  const timestamp = Date.parse(raw);
  if (!Number.isFinite(timestamp)) return raw;

  const date = new Date(timestamp);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function truncate(value: unknown, maxChars: number): string {
  const text = typeof value === 'string' ? value : '';
  if (!Number.isFinite(maxChars) || maxChars < 0) return text;
  const limit = Math.floor(maxChars);
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  if (limit === 0) return '';
  if (limit === 1) return '…';
  return `${chars.slice(0, limit - 1).join('')}…`;
}

export function isNonGitDiff(diff: AgentSessionDiff): boolean {
  const text = [diff.summary, diff.stat, diff.patch].map(normalizeText).join('\n');
  return /非\s*git|not\s+a\s+git\s+(?:repository|work\s*tree)|不是\s*git/i.test(text);
}

export function diffHasChanges(diff: AgentSessionDiff): boolean {
  const normalized = normalizeAgentSessionDiff(diff);
  if (isNonGitDiff(diff)) return false;
  if (normalized.files.length > 0 || normalized.stat || normalized.patch.trim()) return true;
  if (!normalized.summary || /暂无|没有|无改动|no changes|clean/i.test(normalized.summary)) {
    return false;
  }
  return true;
}

export function emptyDiffMessage(diff: AgentSessionDiff): string {
  if (isNonGitDiff(diff)) return '非 Git 工作区';
  const normalized = normalizeAgentSessionDiff(diff);
  if (normalized.patch.trim() || normalized.stat) return '未返回改动文件列表';
  return '工作区暂无未提交改动';
}

export function emptyPatchMessage(diff: AgentSessionDiff): string {
  if (isNonGitDiff(diff)) return '非 Git 工作区';
  const normalized = normalizeAgentSessionDiff(diff);
  if (normalized.files.length > 0) {
    return '当前改动没有文本补丁（例如仅涉及未跟踪文件）；可直接填写说明提交。';
  }
  return '工作区暂无未提交改动';
}

export function formatChangesError(
  error: unknown,
  fallback: string,
  codeMessages: Record<string, string> = {}
): string {
  const detail = extractErrorDetail(error);
  if (isNetworkErrorMessage(detail)) return NETWORK_UNREACHABLE_MESSAGE;

  const code = extractErrorCode(error);
  if (code && codeMessages[code]) return codeMessages[code];

  const firstLine = detail.split(/\r?\n/)[0] || '';
  if (/[\u3400-\u9fff]/.test(firstLine)) {
    return firstLine.includes(fallback) ? firstLine : `${fallback}：${firstLine}`;
  }
  if (code) return `${fallback}（错误码：${code}）`;
  return `${fallback}。`;
}

export function formatLoadError(error: unknown): string {
  return formatChangesError(error, '加载改动与检查点失败，请重试');
}

export function formatCommitError(error: unknown): string {
  return formatChangesError(error, '提交失败，请重试', COMMIT_ERROR_MESSAGES);
}

export function formatRollbackError(error: unknown): string {
  return formatChangesError(error, '回滚失败，请重试', ROLLBACK_ERROR_MESSAGES);
}
