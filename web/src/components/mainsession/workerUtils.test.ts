import { describe, expect, it } from 'vitest';
import type { AgentSessionWorkerSummary } from '../../api/types';
import {
  formatWorkerCounts,
  formatWorkerDuration,
  groupWorkerSortKey,
  isActiveStatus,
  needsYou,
  normalizeSessionWorkers,
  reviewReady,
  sortWorkers,
  truncateWorkerText,
  workerActionHint,
  workerLatestActivity,
  workerStatusLabel,
  workerStatusTone,
  workerTone
} from './workerUtils';

function makeWorker(overrides: Partial<AgentSessionWorkerSummary> = {}): AgentSessionWorkerSummary {
  return {
    dispatchId: 'dispatch-1',
    runId: 'run-1',
    runObjective: '交付主会话 Worker',
    taskId: 'task-1',
    title: '实现 Worker 条',
    specPreview: '',
    agentName: 'Codex CLI',
    status: 'running',
    taskStatus: 'dispatched',
    attempt: 1,
    createdAt: '2026-12-19T08:00:00.000Z',
    startedAt: '2026-12-19T08:00:01.000Z',
    endedAt: '',
    elapsedMs: 192000,
    liveness: { state: 'live', proof: 'dispatch_status' },
    waitingOnHuman: false,
    gateOpen: false,
    openGateCount: 0,
    gates: [],
    toolCount: 0,
    toolCalls: [],
    outputTail: '',
    diffStat: '',
    changedFiles: [],
    tests: '',
    error: '',
    failedStage: '',
    codeRunId: '',
    retryOf: '',
    circuitBroken: false,
    released: false,
    releaseState: '',
    reviewReady: false,
    permissionMode: 'auto-edits',
    model: '',
    effort: '',
    baseBranch: '',
    ...overrides
  };
}

describe('workerStatusLabel', () => {
  it('maps known worker statuses to Chinese and keeps unknown values visible', () => {
    expect(workerStatusLabel('queued')).toBe('排队中');
    expect(workerStatusLabel('starting')).toBe('启动中');
    expect(workerStatusLabel('running')).toBe('运行中');
    expect(workerStatusLabel('completed')).toBe('已完成');
    expect(workerStatusLabel('failed')).toBe('失败');
    expect(workerStatusLabel('stopped')).toBe('已停止');
    expect(workerStatusLabel('superseded')).toBe('已被替代');
    expect(workerStatusLabel('pending')).toBe('待派发');
    expect(workerStatusLabel('  custom_status ')).toBe('custom_status');
    expect(workerStatusLabel('')).toBe('未知');
  });
});

describe('worker tone and attention helpers', () => {
  it('maps status tone and derives worker tone with Needs You priority', () => {
    expect(workerStatusTone('queued')).toBe('active');
    expect(workerStatusTone('starting')).toBe('active');
    expect(workerStatusTone('running')).toBe('active');
    expect(workerStatusTone('completed')).toBe('done');
    expect(workerStatusTone('failed')).toBe('failed');
    expect(workerStatusTone('stopped')).toBe('idle');
    expect(workerStatusTone('superseded')).toBe('idle');
    expect(workerStatusTone('pending')).toBe('idle');
    expect(workerStatusTone('review')).toBe('review');
    expect(workerStatusTone('waiting')).toBe('waiting');
    expect(workerStatusTone('unknown')).toBe('idle');

    expect(
      workerTone(makeWorker({ status: 'completed', waitingOnHuman: true, openGateCount: 1 }))
    ).toBe('waiting');
    expect(workerTone(makeWorker({ status: 'completed', reviewReady: true }))).toBe('review');
    expect(workerTone(makeWorker({ status: 'failed' }))).toBe('failed');
    expect(workerTone(makeWorker({ status: 'running' }))).toBe('active');
    expect(workerTone(makeWorker({ status: 'completed' }))).toBe('done');
    expect(workerTone(makeWorker({ status: 'stopped' }))).toBe('idle');
  });

  it('detects Needs You, review readiness, and active statuses', () => {
    expect(needsYou(makeWorker({ openGateCount: 1, status: 'completed' }))).toBe(true);
    expect(
      needsYou(makeWorker({ status: 'running', waitingOnHuman: true, openGateCount: 0 }))
    ).toBe(true);
    expect(
      needsYou(makeWorker({ status: 'completed', waitingOnHuman: true, openGateCount: 0 }))
    ).toBe(false);
    expect(reviewReady(makeWorker({ reviewReady: true }))).toBe(true);
    expect(reviewReady(makeWorker({ reviewReady: false }))).toBe(false);
    expect(isActiveStatus('queued')).toBe(true);
    expect(isActiveStatus('starting')).toBe(true);
    expect(isActiveStatus('running')).toBe(true);
    expect(isActiveStatus('pending')).toBe(false);
  });
});

describe('worker sorting', () => {
  it('sorts by attention rank then createdAt descending with stable ties', () => {
    const waitingOld = makeWorker({
      dispatchId: 'wait-old',
      status: 'running',
      openGateCount: 1,
      waitingOnHuman: true,
      createdAt: '2026-12-19T08:00:00.000Z'
    });
    const waitingNew = makeWorker({
      dispatchId: 'wait-new',
      status: 'running',
      openGateCount: 1,
      waitingOnHuman: true,
      createdAt: '2026-12-19T10:00:00.000Z'
    });
    const review = makeWorker({
      dispatchId: 'review',
      status: 'completed',
      reviewReady: true,
      createdAt: '2026-12-19T09:00:00.000Z'
    });
    const failed = makeWorker({
      dispatchId: 'failed',
      status: 'failed',
      createdAt: '2026-12-19T11:00:00.000Z'
    });
    const activeOld = makeWorker({
      dispatchId: 'active-old',
      status: 'running',
      createdAt: '2026-12-19T07:00:00.000Z'
    });
    const pending = makeWorker({
      dispatchId: 'pending',
      status: 'pending',
      createdAt: '2026-12-19T12:00:00.000Z'
    });
    const completed = makeWorker({
      dispatchId: 'completed',
      status: 'completed',
      createdAt: '2026-12-19T13:00:00.000Z'
    });
    const stoppedA = makeWorker({
      dispatchId: 'stopped-a',
      status: 'stopped',
      createdAt: '2026-12-19T14:00:00.000Z'
    });
    const unknown = makeWorker({
      dispatchId: 'unknown',
      status: 'custom',
      createdAt: 'not-a-date'
    });
    const stoppedB = makeWorker({
      dispatchId: 'stopped-b',
      status: 'stopped',
      createdAt: '2026-12-19T14:00:00.000Z'
    });

    const sorted = sortWorkers([
      stoppedA,
      unknown,
      completed,
      activeOld,
      failed,
      pending,
      review,
      waitingOld,
      waitingNew,
      stoppedB
    ]);

    expect(sorted.map((worker) => worker.dispatchId)).toEqual([
      'wait-new',
      'wait-old',
      'review',
      'failed',
      'pending',
      'active-old',
      'completed',
      'stopped-a',
      'stopped-b',
      'unknown'
    ]);
    expect(groupWorkerSortKey(waitingNew)).toBe(0);
    expect(groupWorkerSortKey(review)).toBe(1);
    expect(groupWorkerSortKey(failed)).toBe(2);
    expect(groupWorkerSortKey(pending)).toBe(3);
    expect(groupWorkerSortKey(completed)).toBe(4);
    expect(groupWorkerSortKey(unknown)).toBe(5);
  });
});

describe('worker formatting helpers', () => {
  it('formats elapsed durations across second, minute, and hour ranges', () => {
    expect(formatWorkerDuration(-100)).toBe('<1s');
    expect(formatWorkerDuration(0)).toBe('<1s');
    expect(formatWorkerDuration(999)).toBe('<1s');
    expect(formatWorkerDuration(1000)).toBe('1s');
    expect(formatWorkerDuration(12000)).toBe('12s');
    expect(formatWorkerDuration(59999)).toBe('59s');
    expect(formatWorkerDuration(60000)).toBe('1m 00s');
    expect(formatWorkerDuration(192000)).toBe('3m 12s');
    expect(formatWorkerDuration(3599999)).toBe('59m 59s');
    expect(formatWorkerDuration(3600000)).toBe('1h 00m');
    expect(formatWorkerDuration(3900000)).toBe('1h 05m');
    expect(formatWorkerDuration(Number.NaN)).toBe('<1s');
  });

  it('formats only non-zero summary chips in fixed priority order', () => {
    expect(
      formatWorkerCounts({
        total: 7,
        waiting: 2,
        active: 1,
        review: 1,
        failed: 2,
        done: 1
      })
    ).toEqual(['待处理 2', '运行中 1', '待验收 1', '失败 2', '完成 1']);
    expect(
      formatWorkerCounts({
        total: 0,
        waiting: 0,
        active: 0,
        review: 0,
        failed: 0,
        done: 0
      })
    ).toEqual([]);
  });

  it('derives the latest tool call or output tail summary and truncates to 120 chars', () => {
    const withTools = makeWorker({
      toolCalls: [
        { tool: '旧工具', result: '旧输出', ok: true },
        {
          tool: 'Bash',
          args: { command: 'pnpm test' },
          result: '全部通过',
          ok: true
        }
      ],
      outputTail: '不应覆盖工具调用'
    });
    const toolActivity = workerLatestActivity(withTools);
    expect(toolActivity).toContain('Bash');
    expect(toolActivity).toContain('pnpm test');
    expect(toolActivity).toContain('全部通过');

    const outputWorker = makeWorker({
      toolCalls: [],
      outputTail: '第一条输出\n\n最新输出摘要  '
    });
    expect(workerLatestActivity(outputWorker)).toBe('最新输出摘要');
    expect(workerLatestActivity(makeWorker())).toBe('');

    const longActivity = workerLatestActivity(
      makeWorker({
        toolCalls: [{ tool: 'Bash', result: 'x'.repeat(200), ok: true }]
      })
    );
    expect(Array.from(longActivity)).toHaveLength(120);
    expect(longActivity.endsWith('…')).toBe(true);
    expect(truncateWorkerText('a\n  b', 4)).toBe('a b');
  });

  it('maps worker state to the next action hint', () => {
    expect(workerActionHint(makeWorker({ status: 'running', openGateCount: 1 }))).toBe(
      '回答 Worker 提问'
    );
    expect(workerActionHint(makeWorker({ status: 'completed', reviewReady: true }))).toBe(
      '验收并合入'
    );
    expect(workerActionHint(makeWorker({ status: 'failed' }))).toBe('查看失败原因并重试');
    expect(workerActionHint(makeWorker({ status: 'running' }))).toBe('查看实时日志');
    expect(workerActionHint(makeWorker({ status: 'queued' }))).toBe('查看详情');
    expect(workerActionHint(makeWorker({ status: 'completed' }))).toBe('查看详情');
  });
});

describe('normalizeSessionWorkers', () => {
  it('returns null for invalid payloads and preserves explicit ok values', () => {
    expect(normalizeSessionWorkers(null)).toBeNull();
    expect(normalizeSessionWorkers('unexpected')).toBeNull();
    expect(normalizeSessionWorkers([])).toBeNull();
    expect(normalizeSessionWorkers({})?.ok).toBe(true);
    expect(normalizeSessionWorkers({ ok: false })?.ok).toBe(false);
  });

  it('fills defaults, filters malformed rows, deduplicates ids, and derives missing summary', () => {
    const normalized = normalizeSessionWorkers({
      sessionId: ' sess-1 ',
      runs: [
        null,
        {},
        {
          id: ' run-1 ',
          objective: ' 收口主会话 ',
          status: 'running',
          taskCount: '2.9',
          workers: '3.8',
          updatedAt: ' 2026-12-19T10:00:00Z ',
          createdAt: ' 2026-12-19T09:00:00Z '
        }
      ],
      workers: [
        null,
        {},
        {
          dispatchId: '',
          taskId: ' task-pending ',
          title: ' 待派发任务 '
        },
        {
          dispatchId: ' dispatch-1 ',
          runId: ' run-1 ',
          taskId: ' task-1 ',
          title: ' 修复主会话 ',
          agentName: ' Codex CLI ',
          status: ' completed ',
          taskStatus: ' review ',
          attempt: '2.4',
          elapsedMs: '12000.9',
          waitingOnHuman: 'false',
          gateOpen: false,
          openGateCount: 1,
          reviewReady: 'true',
          changedFiles: [' a.ts ', 1, '', ' b.ts '],
          toolCalls: [
            {
              id: ' call-1 ',
              tool: ' Bash ',
              args: { command: 'pnpm test' },
              result: ' 全部通过 ',
              ok: 'false',
              at: ' 2026-12-19T10:00:00Z '
            },
            null
          ],
          gates: [
            {
              id: ' gate-1 ',
              kind: ' question ',
              question: ' 是否继续？ ',
              options: [' 是 ', 4, ''],
              status: 'open',
              taskId: ' task-1 ',
              createdAt: ' 2026-12-19T10:00:00Z '
            }
          ],
          diffStat: ' 2 files changed ',
          error: ' 失败原因 ',
          liveness: { state: ' live ', proof: ' dispatch_status ' },
          queuePosition: '4.7',
          circuitBroken: 'true'
        },
        { dispatchId: ' dispatch-1 ', taskId: ' duplicate ' },
        {
          taskId: ' task-failed ',
          status: 'failed'
        }
      ],
      gates: [{ id: ' gate-1 ', status: 'open', question: ' 全局问题 ' }, null]
    });

    expect(normalized).not.toBeNull();
    if (!normalized) return;

    expect(normalized.ok).toBe(true);
    expect(normalized.sessionId).toBe('sess-1');
    expect(normalized.runs).toEqual([
      {
        id: 'run-1',
        objective: '收口主会话',
        status: 'running',
        taskCount: 2,
        workers: 3,
        updatedAt: '2026-12-19T10:00:00Z',
        createdAt: '2026-12-19T09:00:00Z'
      }
    ]);
    expect(normalized.workers).toHaveLength(3);

    expect(normalized.workers[0]).toMatchObject({
      dispatchId: '',
      taskId: 'task-pending',
      title: '待派发任务',
      agentName: 'Worker',
      status: 'pending',
      elapsedMs: 0,
      liveness: { state: 'unverifiable', proof: '' },
      waitingOnHuman: false,
      gateOpen: false,
      openGateCount: 0,
      reviewReady: false,
      changedFiles: [],
      toolCalls: []
    });

    expect(normalized.workers[1]).toMatchObject({
      dispatchId: 'dispatch-1',
      runId: 'run-1',
      taskId: 'task-1',
      title: '修复主会话',
      agentName: 'Codex CLI',
      status: 'completed',
      taskStatus: 'review',
      attempt: 2,
      elapsedMs: 12000,
      waitingOnHuman: false,
      gateOpen: false,
      openGateCount: 1,
      reviewReady: true,
      changedFiles: ['a.ts', 'b.ts'],
      diffStat: '2 files changed',
      error: '失败原因',
      circuitBroken: true,
      queuePosition: 4,
      liveness: { state: 'live', proof: 'dispatch_status' }
    });
    expect(normalized.workers[1].gates).toEqual([
      {
        id: 'gate-1',
        kind: 'question',
        question: '是否继续？',
        options: ['是'],
        status: 'open',
        taskId: 'task-1',
        createdAt: '2026-12-19T10:00:00Z'
      }
    ]);
    expect(normalized.workers[1].toolCalls).toEqual([
      {
        id: 'call-1',
        tool: 'Bash',
        args: { command: 'pnpm test' },
        result: '全部通过',
        ok: false,
        at: '2026-12-19T10:00:00Z'
      }
    ]);

    expect(normalized.workers[2]).toMatchObject({
      dispatchId: '',
      taskId: 'task-failed',
      status: 'failed'
    });
    expect(normalized.summary).toEqual({
      total: 3,
      active: 0,
      waiting: 1,
      review: 1,
      failed: 1,
      done: 0
    });
    expect(normalized.gates).toHaveLength(1);
    expect(normalized.gates[0].question).toBe('全局问题');
  });

  it('keeps explicitly provided summary counts and rejects non-true ok markers', () => {
    const normalized = normalizeSessionWorkers({
      ok: 'false',
      sessionId: 'sess-1',
      workers: [makeWorker({ dispatchId: 'dispatch-1' })],
      summary: {
        total: '1.9',
        active: -2,
        waiting: '3',
        review: 0,
        failed: 0,
        done: 0
      }
    });
    expect(normalized?.ok).toBe(false);
    expect(normalized?.summary).toEqual({
      total: 1,
      active: 0,
      waiting: 3,
      review: 0,
      failed: 0,
      done: 0
    });
  });
});
