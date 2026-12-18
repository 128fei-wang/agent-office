import { describe, expect, it } from 'vitest';
import type { Dispatch, Message, Task, Transcript } from '../../api/types';
import {
  analyzeCandidateDivergence,
  buildPendingAcceptanceItems,
  countReviewMessages,
  deriveDurationMs,
  formatDuration,
  mapAcceptanceError,
  mapAcceptanceResult,
  parseChangeStats
} from './acceptanceUtils';

function makeTask(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: `任务 ${id}`,
    status: 'review',
    ...overrides
  };
}

function makeDispatch(id: string, overrides: Partial<Dispatch> = {}): Dispatch {
  return {
    id,
    taskId: 'task-1',
    status: 'completed',
    agentName: 'Codex B',
    branch: 'feature/review',
    diffStat: '2 files changed, 20 insertions(+), 3 deletions(-)',
    startedAt: '2026-12-18T09:00:00Z',
    endedAt: '2026-12-18T09:02:05Z',
    ...overrides
  };
}

function makeTranscript(
  tasks: Task[],
  dispatches: Dispatch[],
  messages: Message[] = []
): Transcript {
  return {
    run: { id: 'run-1', workspaceName: 'Agent Office' },
    tasks,
    dispatches,
    messages
  };
}

describe('buildPendingAcceptanceItems', () => {
  it('筛选 review 或已完成未决定的派发，并排除终态、移除与已有 winner 的任务', () => {
    const tasks = [
      makeTask('review'),
      makeTask('completed-only', { status: 'pending' }),
      makeTask('no-dispatch', { status: 'review' }),
      makeTask('done', { status: 'done' }),
      makeTask('failed', { status: 'failed' }),
      makeTask('cancelled', { status: 'cancelled' }),
      makeTask('removed', { removed: true }),
      makeTask('winner', { winnerDispatchId: 'd-winner' }),
      makeTask('running', { status: 'running' })
    ];
    const dispatches = [
      makeDispatch('d-review', { taskId: 'review' }),
      makeDispatch('d-completed', { taskId: 'completed-only' }),
      makeDispatch('d-done', { taskId: 'done' }),
      makeDispatch('d-failed', { taskId: 'failed' }),
      makeDispatch('d-cancelled', { taskId: 'cancelled' }),
      makeDispatch('d-removed', { taskId: 'removed' }),
      makeDispatch('d-winner', { taskId: 'winner' }),
      makeDispatch('d-running', { taskId: 'running', status: 'running' })
    ];

    const items = buildPendingAcceptanceItems(makeTranscript(tasks, dispatches));

    expect(items.map((item) => item.taskId)).toEqual(['review', 'completed-only', 'no-dispatch']);
    expect(items.find((item) => item.taskId === 'no-dispatch')).toMatchObject({
      dispatchId: '',
      agentName: '未知 Worker',
      durationLabel: '—'
    });
  });

  it('待验收项按完成时间倒序排列，时间相同时保持任务原顺序', () => {
    const tasks = [makeTask('old'), makeTask('tie-1'), makeTask('new'), makeTask('tie-2')];
    const dispatches = [
      makeDispatch('d-old', {
        taskId: 'old',
        endedAt: '2026-12-18T08:00:00Z'
      }),
      makeDispatch('d-tie-1', {
        taskId: 'tie-1',
        endedAt: '2026-12-18T10:00:00Z'
      }),
      makeDispatch('d-new', {
        taskId: 'new',
        endedAt: '2026-12-18T11:00:00Z'
      }),
      makeDispatch('d-tie-2', {
        taskId: 'tie-2',
        endedAt: '2026-12-18T10:00:00Z'
      })
    ];

    const items = buildPendingAcceptanceItems(makeTranscript(tasks, dispatches));

    expect(items.map((item) => item.taskId)).toEqual(['new', 'tie-1', 'tie-2', 'old']);
  });

  it('映射 Agent、工作区、分支、改动统计与审阅意见，并对敏感内容脱敏', () => {
    const task = makeTask('task-1', {
      title: '修复 token=hidden-title'
    });
    const dispatch = makeDispatch('d-1', {
      agentName: 'Codex token=agent-secret',
      branch: 'feature/token=branch-secret',
      diffStat: '3 files changed, +8 -2 token=diff-secret',
      tests: 'PASS unit\nPASS token=test-secret',
      startedAt: '2026-12-18T10:00:00Z',
      endedAt: '2026-12-18T10:05:00Z'
    });
    const messages: Message[] = [
      { id: 'm1', taskId: 'task-1', type: 'review' },
      { id: 'm2', taskId: 'task-1', kind: 'review_comment', body: '请补充测试' },
      { id: 'm3', dispatchId: 'd-1', type: 'feedback' },
      { id: 'm4', taskId: 'task-1', type: 'system' },
      { id: 'm5', taskId: 'other', type: 'review' },
      { id: 'm6', dispatchId: 'other-dispatch', type: 'review' },
      { id: 'm7', taskId: 'task-1', role: 'reviewer' },
      { id: 'm8', taskId: 'task-1', type: 'note', body: '验收前请确认测试' }
    ];

    const [item] = buildPendingAcceptanceItems(makeTranscript([task], [dispatch], messages));

    expect(item).toMatchObject({
      taskId: 'task-1',
      dispatchId: 'd-1',
      workspace: 'Agent Office',
      completedAt: '2026-12-18T10:05:00Z',
      durationMs: 300000,
      durationLabel: '5 分钟',
      reviewCommentCount: 5
    });
    expect(item.changeStats).toEqual({ files: 3, additions: 8, deletions: 2 });
    expect(item.testsSummary).toContain('PASS');
    expect(item.title).toContain('[已脱敏]');
    expect(JSON.stringify(item)).not.toMatch(/hidden-title|agent-secret|branch-secret|diff-secret/);
    expect(JSON.stringify(item)).toContain('[已脱敏]');
  });

  it('多个完成候选按最新完成时间选择优先项，并标记真实分歧', () => {
    const task = makeTask('task-1');
    const older = makeDispatch('d-old', {
      taskId: 'task-1',
      agentName: 'Worker A',
      branch: 'feature/a',
      diffStat: '1 file changed, +3 -1',
      tests: 'PASS A',
      endedAt: '2026-12-18T10:00:00Z'
    });
    const newer = makeDispatch('d-new', {
      taskId: 'task-1',
      agentName: 'Worker B',
      branch: 'feature/b',
      diffStat: '2 files changed, +5 -0',
      tests: 'PASS B',
      endedAt: '2026-12-18T11:00:00Z'
    });

    const [item] = buildPendingAcceptanceItems(makeTranscript([task], [older, newer]));

    expect(item.dispatchId).toBe('d-new');
    expect(item.agentName).toBe('Worker B');
    expect(item.candidates.map((candidate) => candidate.dispatchId)).toEqual(['d-new', 'd-old']);
    expect(item.hasDisagreement).toBe(true);
    expect(item.disagreementFields).toEqual(['branch', 'diffStat', 'tests']);
    expect(analyzeCandidateDivergence(item.candidates)).toEqual(['branch', 'diffStat', 'tests']);
  });

  it('多个完成候选内容一致时不误报分歧', () => {
    const task = makeTask('task-1');
    const first = makeDispatch('d-1', {
      taskId: 'task-1',
      branch: 'feature/same',
      diffStat: '1 file changed, +3 -1',
      tests: 'PASS'
    });
    const second = makeDispatch('d-2', {
      taskId: 'task-1',
      branch: 'feature/same',
      diffStat: '1 file changed, +3 -1',
      tests: 'PASS'
    });

    const [item] = buildPendingAcceptanceItems(makeTranscript([task], [first, second]));

    expect(item.candidates).toHaveLength(2);
    expect(item.hasDisagreement).toBe(false);
    expect(item.disagreementFields).toEqual([]);
  });
});

describe('acceptance metrics', () => {
  it('解析 diffStat 与显式字段，显式值优先', () => {
    expect(parseChangeStats(makeDispatch('d-1'))).toEqual({
      files: 2,
      additions: 20,
      deletions: 3
    });
    expect(
      parseChangeStats(
        makeDispatch('d-2', {
          diffStat: '1 file changed, +2 -1',
          filesChanged: 5,
          additions: 9,
          deletions: 4
        })
      )
    ).toEqual({ files: 5, additions: 9, deletions: 4 });
    expect(parseChangeStats(makeDispatch('d-3', { diffStat: '' }))).toEqual({
      files: null,
      additions: null,
      deletions: null
    });
  });

  it('推导并格式化耗时，缺失或倒序时间返回空值', () => {
    const dispatch = makeDispatch('d-1', {
      startedAt: '2026-12-18T09:00:00Z',
      endedAt: '2026-12-18T09:02:05Z'
    });
    expect(deriveDurationMs(dispatch)).toBe(125000);
    expect(formatDuration(125000)).toBe('2 分 5 秒');
    expect(formatDuration(450)).toBe('不到 1 秒');
    expect(formatDuration(null)).toBe('—');
    expect(
      deriveDurationMs(
        makeDispatch('d-2', {
          startedAt: '2026-12-18T10:00:00Z',
          endedAt: '2026-12-18T09:00:00Z'
        })
      )
    ).toBeNull();
  });

  it('按任务与派发关联统计审阅意见，忽略系统消息和其他任务', () => {
    const messages: Message[] = [
      { id: '1', taskId: 'task-1', type: 'review' },
      { id: '2', taskId: 'task-1', kind: 'comment' },
      { id: '3', dispatchId: 'd-1', type: 'feedback' },
      { id: '4', taskId: 'task-1', type: 'system' },
      { id: '5', taskId: 'task-2', type: 'review' },
      { id: '6', dispatchId: 'd-other', type: 'review' },
      { id: '7', taskId: 'task-1', type: 'note' }
    ];

    expect(countReviewMessages(messages, 'task-1', ['d-1'])).toBe(4);
    expect(countReviewMessages([], 'task-1', ['d-1'])).toBe(0);
  });
});

describe('mapAcceptanceResult', () => {
  it('验收并合入时明确展示分支与 7 位 commit 短哈希', () => {
    const view = mapAcceptanceResult({
      ok: true,
      taskId: 'task-1',
      dispatchId: 'd-1',
      mergedToBase: true,
      mergeCommit: 'abcdef1234567890abcdef',
      baseMerge: {
        ok: true,
        branch: 'dev',
        mergeCommit: 'abcdef1234567890abcdef'
      }
    });

    expect(view).toMatchObject({
      kind: 'merged',
      tone: 'success',
      headline: '已验收并合入 dev（commit abcdef1）',
      branch: 'dev',
      shortCommit: 'abcdef1',
      taskId: 'task-1',
      dispatchId: 'd-1',
      retryable: false
    });
  });

  it('直接接收后端原始响应时从嵌套 task 读取任务与 winner dispatch', () => {
    const view = mapAcceptanceResult({
      task: {
        id: 'task-raw',
        title: '原始响应任务',
        status: 'done',
        winnerDispatchId: 'd-raw'
      },
      mergedToBase: true,
      mergeCommit: '1234567890abcdef',
      baseMerge: {
        ok: true,
        branch: 'dev',
        mergeCommit: '1234567890abcdef'
      }
    });

    expect(view).toMatchObject({
      kind: 'merged',
      taskId: 'task-raw',
      dispatchId: 'd-raw',
      headline: '已验收并合入 dev（commit 1234567）'
    });
  });

  it.each([
    ['worktree_dirty', '工作区有未提交改动', '提交或清理'],
    ['merge_conflict', '无法干净合入/有冲突', '手动解决冲突'],
    ['base_mismatch', '基线分支已变化', '切换到合适分支'],
    ['folder_not_git', '文件夹项目无需合入', '无需执行 Git']
  ])('成功未合入时映射 %s 为中文原因与可操作建议', (code, reason, advice) => {
    const view = mapAcceptanceResult({
      ok: true,
      taskId: 'task-1',
      dispatchId: 'd-1',
      mergedToBase: false,
      baseMerge: {
        ok: false,
        code,
        branch: 'main',
        error: 'server diagnostic'
      }
    });

    expect(view).toMatchObject({
      kind: 'not-merged',
      tone: 'warning',
      headline: '已验收，但未合入',
      reason,
      code,
      retryable: true
    });
    expect(view?.advice).toContain(advice);
    expect(view?.detail).toContain('server diagnostic');
  });

  it('未知合入 code 原样展示，并识别文件夹 skipped 响应', () => {
    const unknown = mapAcceptanceResult({
      ok: true,
      mergedToBase: false,
      baseMerge: { ok: false, code: 'custom_merge_code', error: 'custom detail' }
    });
    expect(unknown).toMatchObject({
      kind: 'not-merged',
      reason: 'custom_merge_code',
      code: 'custom_merge_code'
    });
    expect(unknown?.advice).toContain('切换到合适分支');

    const skipped = mapAcceptanceResult({
      ok: true,
      mergedToBase: false,
      baseMerge: {
        ok: true,
        skipped: true,
        reason: 'folder projects run in place; no Git merge'
      }
    });
    expect(skipped).toMatchObject({
      kind: 'not-merged',
      reason: '文件夹项目无需合入',
      code: 'folder_not_git'
    });
  });

  it('失败结果与异常均返回中文错误、诊断详情和重试能力', () => {
    const failed = mapAcceptanceResult({
      ok: false,
      taskId: 'task-1',
      dispatchId: 'd-1',
      code: 'gate_open',
      error: 'gate_open (409)：task has an open gate'
    });
    expect(failed).toMatchObject({
      kind: 'failed',
      tone: 'danger',
      headline: '验收失败',
      reason: '任务仍有未处理的审批，请先完成审批后再验收',
      code: 'gate_open',
      retryable: true
    });
    expect(failed?.detail).toContain('task has an open gate');

    const thrown = mapAcceptanceError(
      Object.assign(new Error('token=secret-value timeout'), { code: 'timeout' }),
      { taskId: 'task-1', dispatchId: 'd-1' }
    );
    expect(thrown).toMatchObject({
      kind: 'failed',
      reason: '请求超时，请检查服务状态后重试',
      taskId: 'task-1',
      dispatchId: 'd-1',
      retryable: true
    });
    expect(JSON.stringify(thrown)).not.toContain('secret-value');

    expect(mapAcceptanceResult(null)).toBeNull();
    expect(mapAcceptanceResult('unexpected')).toBeNull();
  });
});
