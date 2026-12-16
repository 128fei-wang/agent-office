import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Task, Transcript } from '../../api/types';
import { SessionStream } from './SessionStream';

const { getStateMock } = vi.hoisted(() => ({
  getStateMock: vi.fn(() => ({ providers: [] }))
}));

vi.mock('../../store/workspaceStore', () => ({
  useWorkspaceStore: {
    getState: getStateMock
  }
}));

vi.mock('../../api/client', () => ({
  api: {
    getRunHistory: vi.fn(),
    retryDispatch: vi.fn()
  }
}));

function makeTranscript(tasks: Task[], overrides: Partial<Transcript> = {}): Transcript {
  return {
    run: { id: 'run-tasks', status: 'running', coordinatorAgent: '协调者' },
    tasks,
    ...overrides
  };
}

function task(id: string, title: string, deps: string[] = [], extra: Partial<Task> = {}): Task {
  return { id, title, status: 'pending', deps, ...extra };
}

describe('SessionStream task views', () => {
  beforeEach(() => {
    getStateMock.mockReset().mockReturnValue({ providers: [] });
  });

  it('defaults to the list, switches views by click and keyboard, and preserves graph selection across updates', async () => {
    const onRetry = vi.fn();
    const initialTasks = [
      task('a', '梳理接口', [], { status: 'done', spec: '接口规格 A' }),
      task('b', '实现依赖图', ['a'], {
        status: 'running',
        spec: '实现流内依赖图',
        result: '工作区已准备',
        winnerDispatchId: 'winner-b'
      })
    ];
    const { rerender } = render(
      <SessionStream
        transcript={makeTranscript(initialTasks)}
        loading={false}
        error=""
        onRetry={onRetry}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const tablist = screen.getByTestId('task-view-tablist');
    expect(tablist).toHaveAttribute('role', 'tablist');
    const listTab = within(tablist).getByRole('tab', { name: '任务列表' });
    const graphTab = within(tablist).getByRole('tab', { name: '依赖图' });
    expect(listTab).toHaveAttribute('aria-selected', 'true');
    expect(graphTab).toHaveAttribute('aria-selected', 'false');
    expect(screen.getAllByTestId('task-card')).toHaveLength(2);
    expect(screen.queryByTestId('task-dag')).not.toBeInTheDocument();

    listTab.focus();
    fireEvent.keyDown(listTab, { key: 'ArrowRight' });
    expect(graphTab).toHaveAttribute('aria-selected', 'true');
    expect(graphTab).toHaveFocus();
    expect(screen.getByTestId('task-dag')).toBeInTheDocument();
    expect(screen.queryByTestId('task-card')).not.toBeInTheDocument();

    fireEvent.click(listTab);
    expect(listTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByTestId('task-card')).toHaveLength(2);

    fireEvent.click(graphTab);
    const node = screen.getByRole('button', { name: /实现依赖图/ });
    fireEvent.click(node);
    expect(node).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('task-dag-detail')).toHaveTextContent('实现流内依赖图');

    rerender(
      <SessionStream
        transcript={makeTranscript([
          task('a', '梳理接口', [], { status: 'done' }),
          task('b', '实现依赖图', ['a'], {
            status: 'running',
            spec: '实现流内依赖图',
            result: '工作区已准备',
            winnerDispatchId: 'winner-b'
          }),
          task('c', '补齐回归', ['b'], { status: 'pending' })
        ])}
        loading={false}
        error=""
        onRetry={onRetry}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(screen.getByTestId('task-view-graph-tab')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: /实现依赖图/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(screen.getByTestId('task-dag-detail')).toHaveTextContent('winner-b');

    rerender(
      <SessionStream
        transcript={makeTranscript([task('a', '梳理接口', [], { status: 'done' })])}
        loading={false}
        error=""
        onRetry={onRetry}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    await waitFor(() => {
      expect(screen.queryByTestId('task-dag-detail')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('task-view-graph-tab')).toHaveAttribute('aria-selected', 'true');
  });

  it('hides task tabs without tasks and gives the empty stream an actionable refresh state', () => {
    const onRetry = vi.fn();
    const { rerender } = render(
      <SessionStream
        transcript={makeTranscript([])}
        loading={false}
        error=""
        onRetry={onRetry}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.queryByTestId('task-view-tablist')).not.toBeInTheDocument();
    expect(screen.getByText('当前运行还没有会话内容。')).toHaveAttribute('role', 'status');
    const refresh = screen.getByRole('button', { name: '刷新会话' });
    fireEvent.click(refresh);
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <SessionStream
        transcript={makeTranscript([])}
        loading
        error=""
        onRetry={onRetry}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    const refreshing = screen.getByRole('button', { name: '正在刷新…' });
    expect(refreshing).toBeDisabled();
    expect(refreshing).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(refreshing);
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <SessionStream
        transcript={makeTranscript([], {
          messages: [{ id: 'm-1', type: 'coordinator', body: '会话已恢复' }]
        })}
        loading={false}
        error="刷新失败"
        onRetry={onRetry}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(screen.getByTestId('stream-error-bar')).toHaveTextContent('刷新失败');
    expect(screen.getByText('会话已恢复')).toBeInTheDocument();
    expect(screen.queryByTestId('stream-empty')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalledTimes(2);
  });
});
