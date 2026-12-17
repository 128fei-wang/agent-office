import { describe, expect, it } from 'vitest';
import type { RunSummary, Task, Transcript } from '../api/types';
import {
  buildTaskActivity,
  computeActiveWork,
  computeTaskProgress,
  countOpenGates,
  findLatestActivity,
  formatAbsoluteTime,
  formatCompactDuration,
  formatElapsed,
  formatRelativeTime,
  parseTimestamp,
  selectSessionTimer
} from './liveWorkspace';

const NOW = Date.parse('2026-12-17T10:08:00Z');

describe('liveWorkspace formatters', () => {
  it('formats elapsed durations across seconds, minutes, hours and days', () => {
    expect(formatElapsed(0)).toBe('00:00');
    expect(formatElapsed(9_500)).toBe('00:09');
    expect(formatElapsed(61_000)).toBe('01:01');
    expect(formatElapsed(3_661_000)).toBe('01:01:01');
    expect(formatElapsed(90_061_000)).toBe('1天 01:01:01');
    expect(formatElapsed(-500)).toBe('00:00');
    expect(formatElapsed(Number.NaN)).toBe('00:00');
  });

  it('formats compact durations for activity rows', () => {
    expect(formatCompactDuration(42_000)).toBe('42 秒');
    expect(formatCompactDuration(95_000)).toBe('1 分 35 秒');
    expect(formatCompactDuration(120_000)).toBe('2 分钟');
    expect(formatCompactDuration(3_900_000)).toBe('1 小时 5 分');
    expect(formatCompactDuration(7_200_000)).toBe('2 小时');
    expect(formatCompactDuration(-1)).toBe('0 秒');
  });

  it('formats relative time thresholds and falls back to local date', () => {
    const now = new Date(2026, 11, 17, 10, 0, 0).getTime();
    expect(formatRelativeTime(null, now)).toBe('');
    expect(formatRelativeTime(now - 4_999, now)).toBe('刚刚');
    expect(formatRelativeTime(now - 12_000, now)).toBe('12 秒前');
    expect(formatRelativeTime(now - 5 * 60_000, now)).toBe('5 分钟前');
    expect(formatRelativeTime(now - 2 * 3_600_000, now)).toBe('2 小时前');
    expect(formatRelativeTime(new Date(2026, 11, 15, 21, 3, 0).getTime(), now)).toBe(
      '12月15日 21:03'
    );
    expect(formatRelativeTime(new Date(2025, 0, 2, 8, 7, 0).getTime(), now)).toBe(
      '2025年1月2日 08:07'
    );
  });

  it('parses timestamps safely and formats absolute time', () => {
    expect(parseTimestamp('2026-12-17T10:00:00Z')).toBe(Date.parse('2026-12-17T10:00:00Z'));
    expect(parseTimestamp('')).toBeNull();
    expect(parseTimestamp(undefined)).toBeNull();
    expect(parseTimestamp('not-a-date')).toBeNull();
    expect(parseTimestamp(123)).toBeNull();
    const local = new Date(2026, 11, 17, 9, 5, 7).getTime();
    expect(formatAbsoluteTime(local)).toBe('2026-12-17 09:05:07');
    expect(formatAbsoluteTime(null)).toBe('');
  });
});

describe('computeTaskProgress', () => {
  it('returns zeroed progress for missing or empty task lists', () => {
    expect(computeTaskProgress(undefined)).toEqual({
      total: 0,
      done: 0,
      review: 0,
      failed: 0,
      active: 0,
      pending: 0,
      percent: 0
    });
    expect(computeTaskProgress([]).percent).toBe(0);
  });

  it('groups task statuses and rounds completion percent', () => {
    const tasks: Task[] = [
      { id: 't1', status: 'done' },
      { id: 't2', status: 'completed' },
      { id: 't3', status: 'failed' },
      { id: 't4', status: 'running' },
      { id: 't5', status: 'review' },
      { id: 't6', status: 'pending' },
      { id: 't7', status: 'blocked' }
    ];
    expect(computeTaskProgress(tasks)).toEqual({
      total: 7,
      done: 2,
      review: 1,
      failed: 1,
      active: 1,
      pending: 2,
      percent: 43
    });
    expect(computeTaskProgress([{ id: 'a', status: 'done' }]).percent).toBe(100);
  });
});

describe('worker activity enrichment', () => {
  it('builds live worker actions from tool events and skips code-like text', () => {
    const transcript: Transcript = {
      run: { id: 'run-rich', status: 'running', coordinatorStatus: 'idle' },
      tasks: [{ id: 't1', title: '实现功能', status: 'dispatched' }],
      workers: [
        {
          id: 'w1',
          taskId: 't1',
          agentName: 'Codex CLI',
          status: 'running',
          startedAt: '2026-12-17T10:00:00Z',
          events: [
            { kind: 'text', text: '+        const x = compute();\n+      return x;' },
            {
              kind: 'tool',
              name: 'Bash',
              command:
                '/bin/zsh -lc \'export PATH="$HOME/.local/bin:$PATH"; cd web && pnpm exec vitest run src/a.test.ts\'',
              output: 'ok'
            }
          ]
        }
      ],
      gates: []
    };
    const activity = buildTaskActivity(transcript, NOW);
    expect(activity.live).toHaveLength(1);
    expect(activity.live[0]).toMatchObject({
      id: 'live:w1',
      title: '运行 Bash',
      detail: 'Codex CLI · 实现功能',
      active: true,
      durationMs: 8 * 60_000
    });
    expect(activity.live[0].snippet).toContain('cd web && pnpm exec vitest run src/a.test.ts');
    expect(activity.live[0].snippet).not.toContain('export PATH');
  });

  it('uses persisted worker messages for start/end timing, snippets and review events', () => {
    const transcript: Transcript = {
      run: { id: 'run-msg', status: 'ready', mode: 'board' },
      tasks: [
        {
          id: 't1',
          title: '包A',
          status: 'review',
          createdAt: '2026-12-17T10:00:00Z',
          updatedAt: '2026-12-17T10:12:00Z'
        },
        {
          id: 't2',
          title: '包B',
          status: 'dispatched',
          createdAt: '2026-12-17T10:00:00Z',
          updatedAt: '2026-12-17T10:00:01Z'
        }
      ],
      workers: [
        {
          id: 'd1',
          taskId: 't1',
          agentName: 'Codex CLI',
          status: 'completed',
          events: [
            { kind: 'tool', name: 'Bash', command: 'python3 -m unittest' },
            { kind: 'text', text: '包A 已实现，测试全部通过。' }
          ]
        },
        {
          id: 'd2',
          taskId: 't2',
          agentName: 'Codex CLI',
          status: 'running',
          events: [
            { kind: 'text', text: 'await page.goto();\n+ const x = 1;' },
            { kind: 'tool', name: 'Bash', command: 'cd web && pnpm test' }
          ]
        }
      ],
      messages: [
        {
          id: 'm1',
          dispatchId: 'd1',
          subject: 'Worker started',
          type: 'note',
          body: 'Codex CLI · ao/cr-1',
          createdAt: '2026-12-17T10:00:10Z'
        },
        {
          id: 'm2',
          dispatchId: 'd1',
          subject: 'Dispatch completed',
          type: 'completion',
          body: 'completed',
          createdAt: '2026-12-17T10:12:10Z'
        },
        {
          id: 'm3',
          dispatchId: 'd2',
          subject: 'Worker started',
          type: 'note',
          body: 'Codex CLI · ao/cr-2',
          createdAt: '2026-12-17T10:01:00Z'
        }
      ],
      gates: []
    };
    const activity = buildTaskActivity(transcript, NOW);

    const review = activity.history.find((item) => item.id === 'task-review:t1');
    expect(review).toMatchObject({
      title: '任务待验收',
      detail: '包A',
      tone: 'warning',
      timestamp: '2026-12-17T10:12:00Z'
    });

    const completed = activity.history.find((item) => item.id === 'worker-completed:d1');
    expect(completed).toMatchObject({
      title: '执行完成',
      detail: 'Codex CLI · 包A',
      timestamp: '2026-12-17T10:12:10Z',
      durationMs: 12 * 60_000
    });
    expect(completed?.snippet).toBe('包A 已实现，测试全部通过。');

    const started = activity.history.find((item) => item.id === 'worker-start:d1');
    expect(started?.timestamp).toBe('2026-12-17T10:00:10Z');

    const live = activity.live.find((item) => item.id === 'live:d2');
    expect(live).toMatchObject({
      title: '运行 Bash',
      detail: 'Codex CLI · 包B',
      snippet: 'cd web && pnpm test'
    });
    expect(live?.durationMs).toBe(7 * 60_000);
  });
});

describe('selectSessionTimer', () => {
  it('returns null without a run or timestamps', () => {
    expect(selectSessionTimer(null, NOW)).toBeNull();
    expect(selectSessionTimer({ id: 'run-empty' }, NOW)).toBeNull();
  });

  it('counts session age from run creation for an active run without a coordinator turn', () => {
    const run: RunSummary = {
      id: 'run-active',
      status: 'running',
      coordinatorStatus: 'idle',
      createdAt: '2026-12-17T10:00:00Z',
      updatedAt: '2026-12-17T10:00:00Z'
    };
    const timer = selectSessionTimer(run, NOW);
    expect(timer).toEqual({
      label: '会话计时',
      anchor: 'run',
      live: true,
      startAtMs: Date.parse('2026-12-17T10:00:00Z'),
      endAtMs: null,
      elapsedMs: 8 * 60_000
    });
  });

  it('prefers the live coordinator session anchor while working', () => {
    const run: RunSummary = {
      id: 'run-working',
      status: 'running',
      coordinatorStatus: 'working',
      createdAt: '2026-12-17T09:00:00Z',
      updatedAt: '2026-12-17T10:00:00Z',
      coordinatorSessionStartedAt: '2026-12-17T10:07:30Z',
      coordinatorSessionEndedAt: '2026-12-17T10:07:50Z'
    };
    const timer = selectSessionTimer(run, NOW);
    expect(timer?.label).toBe('本轮计时');
    expect(timer?.anchor).toBe('session');
    expect(timer?.live).toBe(true);
    expect(timer?.elapsedMs).toBe(30_000);
    expect(timer?.endAtMs).toBeNull();
  });

  it('freezes the timer at updatedAt for terminal runs', () => {
    const run: RunSummary = {
      id: 'run-done',
      status: 'done',
      coordinatorStatus: 'idle',
      createdAt: '2026-12-17T10:00:00Z',
      updatedAt: '2026-12-17T10:10:00Z'
    };
    const timer = selectSessionTimer(run, NOW + 3_600_000);
    expect(timer).toMatchObject({
      label: '会话计时',
      live: false,
      elapsedMs: 10 * 60_000,
      endAtMs: Date.parse('2026-12-17T10:10:00Z')
    });
  });
});

describe('computeActiveWork', () => {
  it('returns active coordinator and workers with elapsed time and task title', () => {
    const transcript: Transcript = {
      run: {
        id: 'run-live',
        status: 'running',
        coordinatorStatus: 'working',
        coordinatorAgent: 'Claude Code',
        coordinatorSessionStartedAt: '2026-12-17T10:07:30Z'
      },
      tasks: [
        { id: 't1', title: '实现实时状态带', status: 'dispatched' },
        { id: 't2', title: '补齐测试', status: 'pending' }
      ],
      workers: [
        {
          id: 'w1',
          agentName: 'Codex',
          taskId: 't1',
          status: 'running',
          startedAt: '2026-12-17T10:06:00Z'
        },
        { id: 'w2', agentName: 'Gemini', taskId: 't2', status: 'queued' },
        { id: 'w3', agentName: 'Codex', taskId: 't1', status: 'completed' },
        { id: 'w4', agentName: 'Codex', taskId: 't1', status: 'failed' }
      ]
    };
    const items = computeActiveWork(transcript, NOW);
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      id: 'coordinator',
      kind: 'coordinator',
      label: 'Claude Code',
      status: 'working',
      elapsedMs: 30_000
    });
    expect(items[1]).toMatchObject({
      id: 'w1',
      kind: 'worker',
      label: 'Codex',
      taskTitle: '实现实时状态带',
      elapsedMs: 120_000
    });
    expect(items[2]).toMatchObject({ id: 'w2', status: 'queued', elapsedMs: null });
  });

  it('falls back to dispatches and ignores missing transcripts', () => {
    expect(computeActiveWork(null, NOW)).toEqual([]);
    const transcript: Transcript = {
      run: { id: 'run-1', status: 'running', coordinatorStatus: 'idle' },
      dispatches: [
        { id: 'd1', agentName: 'Codex', status: 'starting', startedAt: '2026-12-17T10:07:00Z' }
      ]
    };
    expect(computeActiveWork(transcript, NOW)).toEqual([
      {
        id: 'd1',
        kind: 'worker',
        label: 'Codex',
        status: 'starting',
        taskTitle: '',
        startedAtMs: Date.parse('2026-12-17T10:07:00Z'),
        elapsedMs: 60_000
      }
    ]);
  });
});

describe('buildTaskActivity', () => {
  const transcript: Transcript = {
    run: { id: 'run-activity', status: 'running', coordinatorStatus: 'idle' },
    tasks: [
      {
        id: 't1',
        title: '实现实时状态带',
        status: 'done',
        createdAt: '2026-12-17T10:00:00Z',
        updatedAt: '2026-12-17T10:05:00Z'
      },
      {
        id: 't2',
        title: '补齐测试',
        status: 'failed',
        createdAt: '2026-12-17T10:01:00Z',
        updatedAt: '2026-12-17T10:04:00Z'
      },
      { id: 't3', title: '联调', status: 'pending', createdAt: '2026-12-17T10:02:00Z' },
      { id: 't4', title: '运行中任务', status: 'dispatched', createdAt: '2026-12-17T10:03:00Z' }
    ],
    workers: [
      {
        id: 'w1',
        agentName: 'Codex',
        taskId: 't1',
        status: 'completed',
        startedAt: '2026-12-17T10:01:00Z',
        endedAt: '2026-12-17T10:06:00Z'
      },
      {
        id: 'w2',
        agentName: 'Claude',
        taskId: 't2',
        status: 'failed',
        startedAt: '2026-12-17T10:02:00Z',
        endedAt: '2026-12-17T10:04:30Z'
      },
      {
        id: 'w3',
        agentName: 'Codex',
        taskId: 't4',
        status: 'running',
        startedAt: '2026-12-17T10:07:00Z'
      },
      { id: 'w4', agentName: 'Gemini', taskId: 't3', status: 'queued' }
    ],
    gates: [
      {
        id: 'g1',
        kind: 'approval',
        status: 'open',
        agentName: 'Codex',
        createdAt: '2026-12-17T10:04:30Z',
        question: 'SECRET_QUESTION_BODY'
      },
      {
        id: 'g2',
        kind: 'question',
        status: 'resolved',
        agentName: 'Claude',
        createdAt: '2026-12-17T10:00:00Z',
        resolvedAt: '2026-12-17T10:02:10Z'
      }
    ]
  };

  it('separates live work from chronological history with real timestamps', () => {
    const activity = buildTaskActivity(transcript, NOW);
    expect(activity.live).toHaveLength(2);
    expect(activity.live[0]).toMatchObject({
      id: 'live:w3',
      title: 'Worker 正在执行',
      detail: 'Codex · 运行中任务',
      active: true,
      durationMs: 60_000,
      tone: 'accent'
    });
    expect(activity.live[1]).toMatchObject({
      id: 'live:w4',
      title: 'Worker 排队中',
      detail: 'Gemini · 联调',
      active: true,
      durationMs: null
    });

    const ids = activity.history.map((item) => item.id);
    expect(ids[0]).toBe('worker-completed:w1');
    expect(ids).toContain('worker-failed:w2');
    expect(ids).toContain('task-done:t1');
    expect(ids).toContain('task-failed:t2');
    expect(ids).toContain('gate-open:g1');
    expect(ids).toContain('gate-resolved:g2');
    expect(ids).not.toContain('worker-start:w3');
    expect(ids).not.toContain('worker-start:w4');

    const completed = activity.history.find((item) => item.id === 'worker-completed:w1');
    expect(completed).toMatchObject({
      tone: 'success',
      title: '执行完成',
      detail: 'Codex · 实现实时状态带',
      durationMs: 5 * 60_000
    });
    const doneTask = activity.history.find((item) => item.id === 'task-done:t1');
    expect(doneTask).toMatchObject({
      tone: 'success',
      title: '任务完成',
      detail: '实现实时状态带',
      durationMs: 5 * 60_000
    });
    const failedWorker = activity.history.find((item) => item.id === 'worker-failed:w2');
    expect(failedWorker).toMatchObject({
      tone: 'danger',
      title: '执行失败',
      durationMs: 150_000
    });
    const openGate = activity.history.find((item) => item.id === 'gate-open:g1');
    expect(openGate).toMatchObject({
      tone: 'warning',
      title: '等待你处理',
      detail: '审批 · Codex'
    });
    expect(JSON.stringify(activity)).not.toContain('SECRET_QUESTION_BODY');

    for (let index = 1; index < activity.history.length; index += 1) {
      const previous = activity.history[index - 1].timeMs ?? -Infinity;
      const current = activity.history[index].timeMs ?? -Infinity;
      expect(previous).toBeGreaterThanOrEqual(current);
    }
    expect(activity.total).toBe(activity.live.length + activity.history.length);
    expect(findLatestActivity(activity)).toBe(activity.live[0]);
  });

  it('returns an empty activity for missing transcripts and caps history', () => {
    expect(buildTaskActivity(null, NOW)).toEqual({ live: [], history: [], total: 0 });
    expect(findLatestActivity(buildTaskActivity(null, NOW))).toBeNull();

    const tasks: Task[] = Array.from({ length: 70 }, (_, index) => {
      const minute = String(index % 60).padStart(2, '0');
      return {
        id: `t${index}`,
        title: `任务 ${index}`,
        status: 'done',
        createdAt: `2026-12-17T09:${minute}:00Z`,
        updatedAt: `2026-12-17T10:${minute}:00Z`
      };
    });
    const activity = buildTaskActivity(
      { run: { id: 'run-many' }, tasks, workers: [], gates: [] },
      NOW
    );
    expect(activity.history).toHaveLength(60);
    expect(activity.total).toBe(140);
    expect(findLatestActivity(activity)).toBe(activity.history[0]);
  });

  it('counts only unresolved gates', () => {
    expect(countOpenGates(undefined)).toBe(0);
    expect(
      countOpenGates([
        { id: 'a', status: 'open' },
        { id: 'b', status: 'resolved', resolvedAt: '2026-12-17T10:00:00Z' },
        { id: 'c', status: 'waiting' }
      ])
    ).toBe(2);
  });
});
