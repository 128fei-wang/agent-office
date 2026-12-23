import { describe, expect, it } from 'vitest';
import type { AgentCheckpoint, AgentSessionDiff } from '../../api/types';
import { NETWORK_UNREACHABLE_MESSAGE } from '../../utils/format';
import {
  MAX_COMMIT_MESSAGE_CHARS,
  diffHasChanges,
  emptyDiffMessage,
  emptyPatchMessage,
  formatChangesError,
  formatCheckpointTime,
  formatCommitError,
  formatGitStatus,
  formatLoadError,
  formatRollbackError,
  isNonGitDiff,
  normalizeAgentSessionDiff,
  pickLatestCheckpoint,
  sortCheckpointsDescending,
  summarizeCheckpoint,
  truncate,
  validateCommitMessage
} from './changesUtils';

function checkpoint(
  id: string,
  createdAt: string,
  overrides: Partial<AgentCheckpoint> = {}
): AgentCheckpoint {
  return {
    id,
    createdAt,
    hasChanges: true,
    untracked: [],
    ...overrides
  };
}

describe('changesUtils', () => {
  it('formats known, M-style, alias and unknown git statuses', () => {
    expect(formatGitStatus('M')).toBe('已修改');
    expect(formatGitStatus('A')).toBe('新增');
    expect(formatGitStatus('D')).toBe('已删除');
    expect(formatGitStatus('R')).toBe('重命名');
    expect(formatGitStatus('C')).toBe('已复制');
    expect(formatGitStatus('U')).toBe('冲突');
    expect(formatGitStatus('??')).toBe('未跟踪');
    expect(formatGitStatus('modified')).toBe('已修改');
    expect(formatGitStatus('AD')).toBe('新增');
    expect(formatGitStatus('')).toBe('已修改');
    expect(formatGitStatus('X')).toContain('X');
  });

  it('validates required and length-limited commit messages in Chinese', () => {
    expect(validateCommitMessage('feat: 收口主会话')).toBe('');
    expect(validateCommitMessage(` ${'改'.repeat(MAX_COMMIT_MESSAGE_CHARS)} `)).toBe('');
    expect(validateCommitMessage('')).toContain('请输入');
    expect(validateCommitMessage('   ')).toContain('请输入');
    expect(validateCommitMessage('改'.repeat(MAX_COMMIT_MESSAGE_CHARS + 1))).toContain('200');
    expect(validateCommitMessage(null)).toContain('请输入');
  });

  it('summarizes checkpoints, sorts by time descending and defaults to the latest', () => {
    const older = checkpoint('cp-old', '2026-12-18T08:00:00.000Z', {
      seq: 10,
      summary: '  回合前检查点  '
    });
    const newer = checkpoint('cp-new', '2026-12-18T09:00:00.000Z', {
      seq: 11,
      summary: '  修复登录  '
    });
    const noTimeHighSeq = checkpoint('cp-seq', 'not-a-date', { seq: 99 });
    const noTimeLowSeq = checkpoint('cp-seq-low', 'not-a-date', { seq: 1 });

    expect(summarizeCheckpoint(newer)).toBe('修复登录');
    expect(summarizeCheckpoint(checkpoint('cp-empty', '2026-12-18T08:00:00.000Z'))).toBe(
      '回合前检查点'
    );

    const sorted = sortCheckpointsDescending([noTimeLowSeq, older, noTimeHighSeq, newer]);
    expect(sorted.map((item) => item.id)).toEqual(['cp-new', 'cp-old', 'cp-seq', 'cp-seq-low']);
    expect(pickLatestCheckpoint([older, newer])?.id).toBe('cp-new');
    expect(pickLatestCheckpoint([])).toBeNull();
  });

  it('truncates by Unicode code point and keeps output within the requested budget', () => {
    expect(truncate('abcdef', 6)).toBe('abcdef');
    expect(truncate('abcdef', 4)).toBe('abc…');
    expect(truncate('一二三四', 3)).toBe('一二…');
    expect(truncate('😀😀😀', 2)).toBe('😀…');
    expect(truncate('abc', 1)).toBe('…');
    expect(truncate('abc', 0)).toBe('');
    expect(truncate(null, 3)).toBe('');
    expect(truncate('abc', -1)).toBe('abc');
  });

  it('normalizes diffs, detects non-git and change presence, and supplies empty copy', () => {
    expect(normalizeAgentSessionDiff(undefined)).toEqual({
      summary: '',
      stat: '',
      patch: '',
      truncated: false,
      files: []
    });

    const changed: AgentSessionDiff = {
      summary: '1 个文件已修改',
      stat: ' web/a.ts | 2 +-',
      patch: 'diff --git a/web/a.ts b/web/a.ts',
      files: [{ path: 'web/a.ts', status: 'M', additions: 2, deletions: 1 }]
    };
    expect(diffHasChanges(changed)).toBe(true);
    expect(isNonGitDiff(changed)).toBe(false);
    expect(emptyPatchMessage(changed)).toBe(
      '当前改动没有文本补丁（例如仅涉及未跟踪文件）；可直接填写说明提交。'
    );

    const empty: AgentSessionDiff = { files: [] };
    expect(diffHasChanges(empty)).toBe(false);
    expect(emptyDiffMessage(empty)).toBe('工作区暂无未提交改动');
    expect(emptyDiffMessage({ files: [], patch: 'diff --git a/a b/a' })).toBe('未返回改动文件列表');
    expect(diffHasChanges({ files: [], patch: '   ' })).toBe(false);

    const nonGit: AgentSessionDiff = { summary: '非 Git 工作区', files: [] };
    expect(isNonGitDiff(nonGit)).toBe(true);
    expect(diffHasChanges(nonGit)).toBe(false);
    expect(emptyDiffMessage(nonGit)).toBe('非 Git 工作区');
    expect(emptyPatchMessage(nonGit)).toBe('非 Git 工作区');
  });

  it('formats local checkpoint time and maps operation errors to Chinese', () => {
    const localIso = new Date(2026, 11, 18, 16, 5, 9).toISOString();
    expect(formatCheckpointTime(localIso)).toBe('2026-12-18 16:05:09');
    expect(formatCheckpointTime('')).toBe('时间未知');
    expect(formatCheckpointTime('invalid-time')).toBe('invalid-time');

    expect(formatCommitError({ code: 'no_changes', message: 'no_changes (409)' })).toBe(
      '没有可提交的改动'
    );
    expect(formatRollbackError({ code: 'checkpoint_not_found', error: 'checkpoint missing' })).toBe(
      '所选检查点不存在或已被清理，请刷新后重试'
    );
    expect(formatChangesError(new Error('连接超时'), '加载失败，请重试')).toBe(
      '加载失败，请重试：连接超时'
    );
    expect(
      formatChangesError(new Error('ECONNRESET'), '加载失败，请重试', {
        ECONNRESET: '网络连接中断'
      })
    ).toBe('网络连接中断');

    const networkError = new TypeError('Failed to fetch');
    expect(formatLoadError(networkError)).toBe(NETWORK_UNREACHABLE_MESSAGE);
    expect(formatCommitError(networkError)).toBe(NETWORK_UNREACHABLE_MESSAGE);
    expect(formatRollbackError(networkError)).toBe(NETWORK_UNREACHABLE_MESSAGE);
    expect(formatLoadError(networkError)).not.toContain('Failed to fetch');
  });
});
