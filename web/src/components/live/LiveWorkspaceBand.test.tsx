import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary, Transcript } from '../../api/types';
import { LiveWorkspaceBand } from './LiveWorkspaceBand';

const NOW_ISO = '2026-12-17T10:08:00Z';

const run: RunSummary = {
  id: 'run-live-band',
  objective: '实时状态带',
  status: 'running',
  coordinatorStatus: 'idle',
  createdAt: '2026-12-17T10:00:00Z',
  updatedAt: '2026-12-17T10:08:00Z'
};

const transcript: Transcript = {
  run,
  tasks: [
    {
      id: 't1',
      title: '完成任务',
      status: 'done',
      createdAt: '2026-12-17T10:00:00Z',
      updatedAt: '2026-12-17T10:05:00Z'
    },
    {
      id: 't2',
      title: '失败任务',
      status: 'failed',
      createdAt: '2026-12-17T10:00:30Z',
      updatedAt: '2026-12-17T10:04:00Z'
    },
    {
      id: 't3',
      title: '运行中任务',
      status: 'dispatched',
      createdAt: '2026-12-17T10:01:00Z',
      updatedAt: '2026-12-17T10:01:00Z'
    },
    {
      id: 't4',
      title: '待处理任务',
      status: 'pending',
      createdAt: '2026-12-17T10:02:00Z',
      updatedAt: '2026-12-17T10:02:00Z'
    }
  ],
  workers: [
    {
      id: 'w1',
      agentName: 'Codex',
      taskId: 't1',
      status: 'completed',
      startedAt: '2026-12-17T10:00:30Z',
      endedAt: '2026-12-17T10:05:30Z'
    },
    {
      id: 'w2',
      agentName: 'Claude',
      taskId: 't2',
      status: 'failed',
      startedAt: '2026-12-17T10:01:00Z',
      endedAt: '2026-12-17T10:04:00Z'
    },
    {
      id: 'w3',
      agentName: 'Codex',
      taskId: 't3',
      status: 'running',
      startedAt: '2026-12-17T10:07:00Z'
    }
  ],
  gates: [
    {
      id: 'g1',
      kind: 'approval',
      status: 'open',
      agentName: 'Codex',
      createdAt: '2026-12-17T10:04:30Z',
      question: 'SECRET_BODY_SHOULD_NOT_SHOW'
    },
    {
      id: 'g2',
      kind: 'question',
      status: 'resolved',
      agentName: 'Claude',
      createdAt: '2026-12-17T10:00:30Z',
      resolvedAt: '2026-12-17T10:02:00Z'
    }
  ]
};

function renderBand(overrides: Partial<ComponentProps<typeof LiveWorkspaceBand>> = {}) {
  return render(
    <LiveWorkspaceBand
      run={run}
      transcript={transcript}
      streamStatus="live"
      lastUpdatedAt={Date.parse('2026-12-17T10:07:50Z')}
      {...overrides}
    />
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW_ISO));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('LiveWorkspaceBand', () => {
  it('shows live sync state, ticking session timer, task progress and active work', () => {
    const { container } = renderBand();
    expect(screen.getByTestId('live-workspace-band')).toBeInTheDocument();
    expect(screen.getByTestId('live-sync-label')).toHaveTextContent('实时同步');
    expect(screen.getByTestId('live-sync')).toHaveAttribute('data-status', 'live');
    expect(screen.getByTestId('live-updated')).toHaveTextContent('更新于 10 秒前');

    expect(screen.getByTestId('live-session-timer')).toHaveTextContent('会话计时');
    expect(screen.getByTestId('live-session-timer-value')).toHaveTextContent('08:00');
    expect(container.querySelector('.ao-live-timer.is-live')).not.toBeNull();

    expect(screen.getByTestId('live-progress-percent')).toHaveTextContent('25%');
    expect(screen.getByTestId('live-progress-counts')).toHaveTextContent(
      '完成 1/4 · 失败 1 · 进行中 1 · 待处理 1'
    );
    const progressbar = screen.getByRole('progressbar', { name: '任务进度' });
    expect(progressbar).toHaveAttribute('aria-valuenow', '25');
    expect(progressbar).toHaveAttribute('aria-valuemin', '0');
    expect(progressbar).toHaveAttribute('aria-valuemax', '100');
    expect(progressbar).toHaveAttribute('aria-valuetext', '任务进度 25%：完成 1/4，失败 1');

    const current = screen.getByTestId('live-current-work');
    expect(current).toHaveTextContent('正在执行');
    expect(current).toHaveTextContent('Codex · 运行中任务');
    expect(current).toHaveTextContent('01:00');

    const latest = screen.getByTestId('live-latest-activity');
    expect(latest).toHaveTextContent('Worker 正在执行');
    expect(latest).toHaveTextContent('Codex · 运行中任务');
    expect(latest).toHaveTextContent('进行中');

    const toggle = screen.getByTestId('live-activity-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveTextContent('任务动态');
    expect(toggle).toHaveTextContent('13');
    expect(screen.queryByTestId('live-activity-panel')).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('live-session-timer-value')).toHaveTextContent('08:01');
    expect(screen.getByTestId('live-current-work')).toHaveTextContent('01:01');
    expect(screen.getByTestId('live-updated')).toHaveTextContent('更新于 11 秒前');
  });

  it('maps stream statuses and bridge errors to honest sync labels', () => {
    const { rerender } = renderBand({ streamStatus: 'connecting' });
    expect(screen.getByTestId('live-sync-label')).toHaveTextContent('正在连接');
    expect(screen.getByTestId('live-sync')).toHaveAttribute('data-status', 'connecting');

    rerender(
      <LiveWorkspaceBand
        run={run}
        transcript={transcript}
        streamStatus="reconnecting"
        lastUpdatedAt={0}
      />
    );
    expect(screen.getByTestId('live-sync-label')).toHaveTextContent('重连中 · 轮询兜底');
    expect(screen.getByTestId('live-sync')).toHaveAttribute('data-status', 'reconnecting');
    expect(screen.getByTestId('live-updated')).toHaveTextContent('等待更新');

    rerender(
      <LiveWorkspaceBand
        run={run}
        transcript={transcript}
        streamStatus="stopped"
        lastUpdatedAt={0}
      />
    );
    expect(screen.getByTestId('live-sync-label')).toHaveTextContent('轮询同步');
    expect(screen.getByTestId('live-sync')).toHaveAttribute('data-status', 'polling');

    rerender(
      <LiveWorkspaceBand
        run={run}
        transcript={transcript}
        streamStatus="reconnecting"
        lastUpdatedAt={0}
        error="请求超时"
      />
    );
    expect(screen.getByTestId('live-sync-label')).toHaveTextContent('连接异常 · 轮询中');
    expect(screen.getByTestId('live-sync')).toHaveAttribute('data-status', 'error');
  });

  it('expands the task activity panel with live and historical real events', () => {
    renderBand();
    const toggle = screen.getByTestId('live-activity-toggle');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    const panel = screen.getByTestId('live-activity-panel');
    expect(panel).toBeInTheDocument();
    expect(screen.getByTestId('live-activity-summary')).toHaveTextContent('进行中 1');
    expect(screen.getByTestId('live-activity-summary')).toHaveTextContent('实时更新');

    const liveList = within(panel).getByRole('list', { name: '进行中的任务' });
    expect(within(liveList).getAllByTestId('live-activity-item')).toHaveLength(1);
    expect(liveList).toHaveTextContent('Worker 正在执行');
    expect(liveList).toHaveTextContent('Codex · 运行中任务');
    expect(liveList).toHaveTextContent('已执行 01:00');
    expect(liveList).toHaveTextContent('进行中');

    const historyList = within(panel).getByRole('list', { name: '最近任务动态' });
    const historyItems = within(historyList).getAllByTestId('live-activity-item');
    expect(historyItems.length).toBeGreaterThanOrEqual(10);
    expect(historyList).toHaveTextContent('执行完成');
    expect(historyList).toHaveTextContent('耗时 5 分钟');
    expect(historyList).toHaveTextContent('任务完成');
    expect(historyList).toHaveTextContent('任务失败');
    expect(historyList).toHaveTextContent('等待你处理');
    expect(historyList).toHaveTextContent('审批 · Codex');
    expect(historyList).toHaveTextContent('已处理');
    expect(historyList).not.toHaveTextContent('SECRET_BODY_SHOULD_NOT_SHOW');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('live-activity-panel')).not.toBeInTheDocument();
  });

  it('shows worker action snippets, review progress and live ticker updates', () => {
    const richRun: RunSummary = { ...run, status: 'ready', activeCount: 1 };
    const rich: Transcript = {
      run: richRun,
      tasks: [
        {
          id: 't1',
          title: '包A',
          status: 'review',
          createdAt: '2026-12-17T10:00:00Z',
          updatedAt: '2026-12-17T10:05:00Z'
        },
        {
          id: 't2',
          title: '包B',
          status: 'dispatched',
          createdAt: '2026-12-17T10:00:00Z',
          updatedAt: '2026-12-17T10:00:01Z'
        },
        {
          id: 't3',
          title: '包C',
          status: 'pending',
          createdAt: '2026-12-17T10:00:00Z'
        },
        {
          id: 't4',
          title: '包D',
          status: 'running',
          createdAt: '2026-12-17T10:00:00Z'
        }
      ],
      workers: [
        {
          id: 'w1',
          taskId: 't2',
          agentName: 'Codex CLI',
          status: 'running',
          startedAt: '2026-12-17T10:07:00Z',
          events: [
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
    const { container } = render(
      <LiveWorkspaceBand
        run={richRun}
        transcript={rich}
        streamStatus="live"
        lastUpdatedAt={Date.parse(NOW_ISO)}
      />
    );
    expect(screen.getByTestId('live-progress-percent')).toHaveTextContent('25%');
    expect(screen.getByTestId('live-progress-counts')).toHaveTextContent(
      '完成 0/4 · 待验收 1 · 进行中 2 · 待处理 1'
    );
    expect(screen.getByRole('progressbar', { name: '任务进度' })).toHaveAttribute(
      'aria-valuetext',
      '任务进度 25%：完成 0/4，待验收 1'
    );
    expect(container.querySelector('.ao-live-progress-segment.is-review')).not.toBeNull();
    const current = screen.getByTestId('live-current-work');
    expect(current).toHaveTextContent('Codex CLI · 运行 Bash · 包B');
    const latest = screen.getByTestId('live-latest-activity');
    expect(latest).toHaveTextContent('运行 Bash');
    expect(latest).toHaveTextContent('cd web && pnpm exec vitest run');
    expect(latest).toHaveTextContent('进行中');

    fireEvent.click(screen.getByTestId('live-activity-toggle'));
    expect(screen.getByTestId('live-activity-snippet')).toHaveTextContent(
      'cd web && pnpm exec vitest run'
    );
    const panel = screen.getByTestId('live-activity-panel');
    expect(panel).toHaveTextContent('任务待验收');
  });

  it('shows open gates when no worker is active and updates after transcript changes', () => {
    const waiting: Transcript = {
      run,
      tasks: transcript.tasks,
      workers: [
        {
          id: 'w1',
          agentName: 'Codex',
          taskId: 't1',
          status: 'completed',
          startedAt: '2026-12-17T10:00:30Z',
          endedAt: '2026-12-17T10:05:30Z'
        }
      ],
      gates: [transcript.gates![0]]
    };
    const { rerender } = render(
      <LiveWorkspaceBand
        run={run}
        transcript={waiting}
        streamStatus="live"
        lastUpdatedAt={Date.parse(NOW_ISO)}
      />
    );
    const current = screen.getByTestId('live-current-work');
    expect(current).toHaveTextContent('等待你处理');
    expect(current).toHaveTextContent('1 项 Gate');
    expect(current).toHaveClass('ao-live-current');

    const next: Transcript = {
      ...waiting,
      tasks: waiting.tasks!.map((task) =>
        task.id === 't4' ? { ...task, status: 'done', updatedAt: '2026-12-17T10:08:00Z' } : task
      ),
      gates: [],
      workers: [
        ...waiting.workers!,
        {
          id: 'w4',
          agentName: 'Gemini',
          taskId: 't4',
          status: 'running',
          startedAt: '2026-12-17T10:08:00Z'
        }
      ]
    };
    rerender(
      <LiveWorkspaceBand
        run={run}
        transcript={next}
        streamStatus="live"
        lastUpdatedAt={Date.parse(NOW_ISO)}
      />
    );
    expect(screen.getByTestId('live-progress-percent')).toHaveTextContent('50%');
    const updatedCurrent = screen.getByTestId('live-current-work');
    expect(updatedCurrent).toHaveTextContent('正在执行');
    expect(updatedCurrent).toHaveTextContent('Gemini · 待处理任务');
    expect(updatedCurrent).toHaveTextContent('00:00');
  });

  it('uses an active coordinator session timer and freezes terminal runs', () => {
    const workingRun: RunSummary = {
      ...run,
      coordinatorStatus: 'working',
      coordinatorAgent: 'Claude Code',
      coordinatorSessionStartedAt: '2026-12-17T10:07:30Z'
    };
    const { rerender } = render(
      <LiveWorkspaceBand
        run={workingRun}
        transcript={{ run: workingRun, tasks: [], workers: [], gates: [] }}
        streamStatus="live"
        lastUpdatedAt={Date.parse(NOW_ISO)}
      />
    );
    expect(screen.getByTestId('live-session-timer')).toHaveTextContent('本轮计时');
    expect(screen.getByTestId('live-session-timer-value')).toHaveTextContent('00:30');
    expect(screen.getByTestId('live-current-work')).toHaveTextContent('协调者工作中…');
    expect(screen.getByTestId('live-current-work')).toHaveTextContent('Claude Code');
    expect(screen.getByTestId('live-progress-percent')).toHaveTextContent('0%');
    expect(screen.getByTestId('live-progress-counts')).toHaveTextContent('暂无任务');
    expect(screen.getByTestId('live-latest-activity')).toHaveTextContent('协调者工作中…');
    expect(screen.getByTestId('live-latest-activity')).toHaveTextContent('Claude Code');

    const doneRun: RunSummary = {
      ...run,
      status: 'done',
      updatedAt: '2026-12-17T10:05:00Z'
    };
    rerender(
      <LiveWorkspaceBand
        run={doneRun}
        transcript={{ run: doneRun, tasks: [], workers: [], gates: [] }}
        streamStatus="stopped"
        lastUpdatedAt={Date.parse(NOW_ISO)}
      />
    );
    expect(screen.getByTestId('live-session-timer-value')).toHaveTextContent('05:00');
    expect(screen.getByTestId('live-current-work')).toHaveTextContent('已完成');
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByTestId('live-session-timer-value')).toHaveTextContent('05:00');
  });

  it('renders an honest empty state when no run is selected', () => {
    render(
      <LiveWorkspaceBand run={null} transcript={null} streamStatus="stopped" lastUpdatedAt={0} />
    );
    const band = screen.getByTestId('live-workspace-band');
    expect(band).toHaveClass('is-empty');
    expect(screen.getByTestId('live-sync-label')).toHaveTextContent('轮询同步');
    expect(screen.getByText(/未选择运行/)).toBeInTheDocument();
    expect(screen.queryByTestId('live-session-timer')).not.toBeInTheDocument();
    expect(screen.queryByTestId('live-task-progress')).not.toBeInTheDocument();
  });
});
