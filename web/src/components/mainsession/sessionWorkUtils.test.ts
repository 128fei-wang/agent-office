import { describe, expect, it } from 'vitest';
import { activityKindLabel, activityTone, normalizeSessionWork } from './sessionWorkUtils';

const EMPTY_SUMMARY = {
  activeRuns: 0,
  activeWorkers: 0,
  waitingGates: 0,
  failedWorkers: 0
};

describe('normalizeSessionWork', () => {
  it('returns safe defaults for invalid payloads and preserves explicit failure', () => {
    expect(normalizeSessionWork(null)).toEqual({
      ok: false,
      sessionId: '',
      runs: [],
      activity: [],
      summary: EMPTY_SUMMARY
    });
    expect(normalizeSessionWork('unexpected')).toEqual({
      ok: false,
      sessionId: '',
      runs: [],
      activity: [],
      summary: EMPTY_SUMMARY
    });
    expect(normalizeSessionWork({}).ok).toBe(true);
    expect(normalizeSessionWork({ ok: false }).ok).toBe(false);
  });

  it('filters malformed arrays, normalizes numbers, deduplicates ids, and sorts activity descending', () => {
    const result = normalizeSessionWork({
      ok: 'true',
      sessionId: ' sess-1 ',
      runs: [
        null,
        'invalid',
        {},
        { id: '   ' },
        {
          id: ' run-1 ',
          objective: ' 收口主会话 ',
          status: 'running',
          taskCount: '3.9',
          activeCount: 2,
          reviewCount: -4,
          updatedAt: ' 2026-12-18T09:00:00Z '
        },
        { id: 'run-1', objective: '重复项' },
        {
          id: 'run-2',
          objective: 42,
          status: null,
          taskCount: 'bad',
          activeCount: Number.POSITIVE_INFINITY,
          reviewCount: null,
          updatedAt: 123
        }
      ],
      activity: [
        {
          id: 'act-old',
          kind: 'run_created',
          runId: 'run-1',
          label: '旧活动',
          detail: '',
          status: 'done',
          at: '2026-12-18T08:00:00Z'
        },
        { id: '' },
        null,
        {
          id: 'act-new',
          kind: ' worker-tool ',
          runId: ' run-1 ',
          taskId: ' task-1 ',
          dispatchId: ' dispatch-1 ',
          label: ' pnpm test ',
          detail: ' 全部通过 ',
          status: ' running ',
          at: ' 2026-12-18T10:00:00Z '
        },
        {
          id: 'act-invalid-time',
          kind: 'tool',
          at: 'not-a-date'
        }
      ],
      summary: {
        activeRuns: '2.8',
        activeWorkers: -1,
        waitingGates: null,
        failedWorkers: '1'
      }
    });

    expect(result).toEqual({
      ok: true,
      sessionId: 'sess-1',
      runs: [
        {
          id: 'run-1',
          objective: '收口主会话',
          status: 'running',
          taskCount: 3,
          activeCount: 2,
          reviewCount: 0,
          updatedAt: '2026-12-18T09:00:00Z'
        },
        {
          id: 'run-2',
          objective: '',
          status: '',
          taskCount: 0,
          activeCount: 0,
          reviewCount: 0,
          updatedAt: ''
        }
      ],
      activity: [
        {
          id: 'act-new',
          kind: 'worker-tool',
          runId: 'run-1',
          taskId: 'task-1',
          dispatchId: 'dispatch-1',
          label: 'pnpm test',
          detail: '全部通过',
          status: 'running',
          at: '2026-12-18T10:00:00Z'
        },
        {
          id: 'act-old',
          kind: 'run_created',
          runId: 'run-1',
          taskId: '',
          dispatchId: '',
          label: '旧活动',
          detail: '',
          status: 'done',
          at: '2026-12-18T08:00:00Z'
        },
        {
          id: 'act-invalid-time',
          kind: 'tool',
          runId: '',
          taskId: '',
          dispatchId: '',
          label: '',
          detail: '',
          status: '',
          at: 'not-a-date'
        }
      ],
      summary: {
        activeRuns: 2,
        activeWorkers: 0,
        waitingGates: 0,
        failedWorkers: 1
      }
    });
  });
});

describe('activityKindLabel', () => {
  it('maps known activity kinds to Chinese labels and leaves unknown kinds visible', () => {
    expect(activityKindLabel('run_created')).toBe('创建 Run');
    expect(activityKindLabel('worker_tool')).toBe('Worker 工具');
    expect(activityKindLabel('worker-ask')).toBe('Worker 提问');
    expect(activityKindLabel(' worker.done ')).toBe('Worker 完成');
    expect(activityKindLabel('gate_open')).toBe('待处理 Gate');
    expect(activityKindLabel('')).toBe('活动');
    expect(activityKindLabel('custom_kind')).toBe('custom_kind');
  });
});

describe('activityTone', () => {
  it('maps waiting, failed, active, done, and idle statuses with explicit priority', () => {
    expect(activityTone('waiting_gates')).toBe('waiting');
    expect(activityTone('waiting_permission')).toBe('waiting');
    expect(activityTone('failed')).toBe('failed');
    expect(activityTone('active')).toBe('active');
    expect(activityTone('running')).toBe('active');
    expect(activityTone('worker_done')).toBe('done');
    expect(activityTone('completed')).toBe('done');
    expect(activityTone('idle')).toBe('idle');
    expect(activityTone('unknown')).toBe('idle');
    expect(activityTone(null)).toBe('idle');
  });

  it('applies waiting > failed > active > done > idle to arrays and summary objects', () => {
    expect(activityTone(['done', 'active', 'failed', 'waiting'])).toBe('waiting');
    expect(activityTone(['done', 'active', 'failed'])).toBe('failed');
    expect(activityTone(['done', 'active'])).toBe('active');
    expect(activityTone(['idle', 'done'])).toBe('done');
    expect(
      activityTone({
        activeRuns: 2,
        failedWorkers: 1,
        waitingGates: 1
      })
    ).toBe('waiting');
    expect(activityTone({ activeRuns: 2, failedWorkers: 1 })).toBe('failed');
    expect(activityTone({ activeRuns: 2, completed: 3 })).toBe('active');
    expect(activityTone({ status: 'error' })).toBe('failed');
  });
});
