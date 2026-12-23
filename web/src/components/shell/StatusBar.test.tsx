import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { RunSummary, Transcript } from '../../api/types';
import { NETWORK_UNREACHABLE_MESSAGE } from '../../utils/format';
import { StatusBar } from './StatusBar';

const originalVersion = window.AGENT_OFFICE_VERSION;

afterEach(() => {
  cleanup();
  if (originalVersion === undefined) {
    delete window.AGENT_OFFICE_VERSION;
  } else {
    window.AGENT_OFFICE_VERSION = originalVersion;
  }
});

const run: RunSummary = {
  id: 'run-status-1',
  objective: '状态栏摘要',
  status: 'running',
  coordinatorStatus: 'working',
  permissionMode: 'auto-edits'
};

const transcript: Transcript = {
  run,
  tasks: [
    { id: 'task-1', title: '实现顶栏' },
    { id: 'task-2', title: '实现侧栏' },
    { id: 'task-3', title: '补充测试' }
  ],
  dispatches: [
    { id: 'dispatch-1', agentName: 'codex-1', status: 'completed' },
    { id: 'dispatch-2', agentName: 'codex-2', status: 'failed' }
  ],
  workers: [
    { id: 'worker-1', agentName: 'codex-1', status: 'completed' },
    { id: 'worker-2', agentName: 'codex-2', status: 'running' }
  ]
};

describe('StatusBar', () => {
  it('renders connection, run id, counts, current worker summary and version', () => {
    window.AGENT_OFFICE_VERSION = '1.72.0';
    const { container } = render(<StatusBar run={run} transcript={transcript} error="" />);

    expect(screen.getByText('已连接')).toBeInTheDocument();
    expect(screen.getByText(run.id)).toBeInTheDocument();
    expect(screen.getByText('运行中')).toBeInTheDocument();
    expect(screen.getByText('任务')).toHaveTextContent('任务 3');
    expect(screen.getByText('派发')).toHaveTextContent('派发 2');
    expect(container.querySelector('.ao-statusbar-count.is-workers')).toHaveTextContent('Worker 2');
    expect(screen.getByText('codex-2 · 运行中 +1')).toBeInTheDocument();
    expect(screen.getByText('v1.72.0')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows errors as a titled alert and suppresses the connected state', () => {
    const error = '请求超时：本地 bridge 暂时没有响应，请稍后重试';
    render(<StatusBar run={run} transcript={null} error={error} />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(error);
    expect(alert).toHaveAttribute('title', error);
    expect(screen.queryByText('已连接')).not.toBeInTheDocument();
  });

  it('shows the offline reconnecting state for a fetch failure without English error text', () => {
    render(<StatusBar run={run} transcript={null} error="Failed to fetch" />);

    const offline = screen.getByTestId('statusbar-offline');
    expect(offline).toHaveTextContent('离线 · 正在重连…');
    expect(offline).toHaveAttribute('title', 'Failed to fetch');
    expect(screen.getByRole('status')).toHaveTextContent('离线 · 正在重连…');
    expect(screen.queryByText(/Failed to fetch/)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('已连接')).not.toBeInTheDocument();
  });

  it('shows the offline reconnecting state for the network unreachable message', () => {
    render(<StatusBar run={run} transcript={null} error={NETWORK_UNREACHABLE_MESSAGE} />);

    const offline = screen.getByTestId('statusbar-offline');
    expect(offline).toHaveTextContent('离线 · 正在重连…');
    expect(offline).toHaveAttribute('title', NETWORK_UNREACHABLE_MESSAGE);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('returns to the connected state after recovering from an offline error', () => {
    const { rerender } = render(<StatusBar run={run} transcript={null} error="Failed to fetch" />);

    expect(screen.getByTestId('statusbar-offline')).toBeInTheDocument();

    rerender(<StatusBar run={run} transcript={null} error="" />);

    expect(screen.queryByTestId('statusbar-offline')).not.toBeInTheDocument();
    expect(screen.getByTestId('statusbar-connected')).toHaveTextContent('已连接');
  });

  it('handles an empty workspace without counts or version', () => {
    delete window.AGENT_OFFICE_VERSION;
    const { container } = render(<StatusBar run={null} transcript={null} error="" />);

    expect(screen.getByText('未选择运行')).toBeInTheDocument();
    expect(container.querySelector('.ao-statusbar-count')).toBeNull();
    expect(container.querySelector('.ao-statusbar-worker')).toBeNull();
    expect(container.querySelector('.ao-statusbar-version')).toBeNull();
  });

  it('does not duplicate an existing v prefix and falls back to coordinator status', () => {
    window.AGENT_OFFICE_VERSION = 'v1.73.0';
    render(
      <StatusBar
        run={{ ...run, status: undefined, coordinatorStatus: 'paused' }}
        transcript={null}
        error=""
      />
    );

    expect(screen.getByText('v1.73.0')).toBeInTheDocument();
    expect(screen.getByText('已暂停')).toBeInTheDocument();
  });
});
