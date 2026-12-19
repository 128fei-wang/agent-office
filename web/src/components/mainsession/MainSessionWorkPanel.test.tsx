import type { ComponentProps } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentSessionWorkActivity,
  AgentSessionWorkResponse,
  AgentSessionWorkRun
} from '../../api/types';
import { MainSessionWorkPanel } from './MainSessionWorkPanel';

function makeRun(overrides: Partial<AgentSessionWorkRun> = {}): AgentSessionWorkRun {
  return {
    id: 'run-1',
    objective: '收口主会话体验',
    status: 'running',
    taskCount: 3,
    activeCount: 1,
    reviewCount: 2,
    updatedAt: '2026-12-18T10:05:00Z',
    ...overrides
  };
}

function makeActivity(overrides: Partial<AgentSessionWorkActivity> = {}): AgentSessionWorkActivity {
  return {
    id: 'activity-1',
    kind: 'worker_tool',
    runId: 'run-1',
    taskId: 'task-1',
    dispatchId: 'dispatch-1',
    label: 'pnpm test',
    detail: '3 files changed, 12 tests passed',
    status: 'running',
    at: '2026-12-18T10:03:00Z',
    ...overrides
  };
}

function makeWork(overrides: Partial<AgentSessionWorkResponse> = {}): AgentSessionWorkResponse {
  return {
    ok: true,
    sessionId: 'sess-1',
    runs: [makeRun()],
    activity: [
      makeActivity(),
      makeActivity({
        id: 'activity-old',
        kind: 'run_created',
        label: '旧的活动',
        detail: '',
        status: 'done',
        at: '2026-12-18T09:00:00Z'
      })
    ],
    summary: {
      activeRuns: 1,
      activeWorkers: 2,
      waitingGates: 1,
      failedWorkers: 1
    },
    ...overrides
  };
}

function renderPanel(overrides: Partial<ComponentProps<typeof MainSessionWorkPanel>> = {}) {
  const props: ComponentProps<typeof MainSessionWorkPanel> = {
    open: true,
    sessionId: 'sess-1',
    work: makeWork(),
    loading: false,
    error: null,
    onClose: vi.fn(),
    onRetry: vi.fn(),
    onOpenRun: vi.fn(),
    ...overrides
  };
  return {
    props,
    ...render(<MainSessionWorkPanel {...props} />)
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('MainSessionWorkPanel', () => {
  it('renders nothing when closed', () => {
    const view = renderPanel({ open: false });
    expect(view.container).toBeEmptyDOMElement();
  });

  it('shows initial loading state and exposes the dialog title', () => {
    renderPanel({ work: null, loading: true });

    expect(screen.getByRole('dialog', { name: '任务与活动' })).toBeInTheDocument();
    expect(screen.getByTestId('main-session-work-panel')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('main-session-work-loading')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('main-session-work-close')).toHaveFocus();
    expect(screen.queryByTestId('main-session-work-empty')).not.toBeInTheDocument();
  });

  it('renders summary chips, runs, activity order, and expandable tool details', () => {
    const work = makeWork({
      runs: [
        makeRun(),
        makeRun({
          id: 'run-2',
          objective: '补充回归测试',
          status: 'review',
          taskCount: 5,
          activeCount: 0,
          reviewCount: 1
        })
      ],
      activity: [
        makeActivity({
          id: 'act-old',
          kind: 'run_created',
          label: '创建绑定 Run',
          detail: '',
          status: 'done',
          at: '2026-12-18T08:00:00Z'
        }),
        makeActivity({
          id: 'act-tool',
          kind: 'worker-tool',
          label: 'pnpm test',
          detail: '3 files changed, 12 tests passed',
          status: 'running',
          at: '2026-12-18T10:00:00Z'
        }),
        makeActivity({
          id: 'act-done',
          kind: 'worker_done',
          label: 'Worker 已汇报',
          detail: '',
          status: 'completed',
          at: '2026-12-18T09:00:00Z'
        })
      ]
    });
    renderPanel({ work });

    const summary = screen.getByTestId('main-session-work-summary');
    expect(summary).toHaveTextContent('运行中 1');
    expect(summary).toHaveTextContent('待处理 1');
    expect(summary).toHaveTextContent('失败 1');

    const firstRun = screen.getByTestId('main-session-work-run-run-1');
    expect(firstRun).toHaveTextContent('收口主会话体验');
    expect(firstRun).toHaveTextContent('运行中');
    expect(firstRun).toHaveTextContent('Task 完成 3');
    expect(firstRun).toHaveTextContent('活跃 Worker 1');
    expect(firstRun).toHaveTextContent('待验收 2');
    expect(screen.getByTestId('main-session-work-open-run-run-2')).toHaveTextContent(
      '在任务板打开'
    );

    const activities = screen.getAllByTestId(/^main-session-work-activity-/);
    expect(activities.map((node) => node.getAttribute('data-testid'))).toEqual([
      'main-session-work-activity-act-tool',
      'main-session-work-activity-act-done',
      'main-session-work-activity-act-old'
    ]);
    expect(activities[0]).toHaveTextContent('Worker 工具');
    expect(activities[1]).toHaveTextContent('Worker 完成');
    expect(activities[2]).toHaveTextContent('创建 Run');
    expect(activities[0].querySelector('.ao-work-panel-dot')).toHaveAttribute(
      'data-tone',
      'active'
    );
    expect(activities[1].querySelector('.ao-work-panel-dot')).toHaveAttribute('data-tone', 'done');

    const toolButton = screen.getByTestId('main-session-work-activity-act-tool');
    expect(toolButton).toHaveAttribute('aria-expanded', 'false');
    expect(toolButton).not.toHaveTextContent('12 tests passed');

    fireEvent.click(toolButton);
    expect(toolButton).toHaveAttribute('aria-expanded', 'true');
    expect(toolButton).toHaveTextContent('12 tests passed');

    fireEvent.click(toolButton);
    expect(toolButton).toHaveAttribute('aria-expanded', 'false');
    expect(toolButton).not.toHaveTextContent('12 tests passed');
  });

  it('handles close, escape, retry, create, and run/activity actions without touching main scroll', () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView
    });
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const onClose = vi.fn();
    const onRetry = vi.fn();
    const onOpenRun = vi.fn();
    const onCreateRun = vi.fn();
    const view = renderPanel({
      work: makeWork(),
      onClose,
      onRetry,
      onOpenRun,
      onCreateRun
    });

    fireEvent.click(screen.getByTestId('main-session-work-run-run-1'));
    expect(onOpenRun).toHaveBeenLastCalledWith('run-1');

    fireEvent.click(screen.getByTestId('main-session-work-open-run-run-1'));
    expect(onOpenRun).toHaveBeenLastCalledWith('run-1');

    const toolButton = screen.getByTestId('main-session-work-activity-activity-1');
    fireEvent.click(toolButton);
    expect(toolButton).toHaveAttribute('aria-expanded', 'true');
    const toolItem = toolButton.closest('li');
    expect(toolItem).not.toBeNull();
    fireEvent.click(within(toolItem as HTMLElement).getByRole('button', { name: '查看 Run' }));
    expect(onOpenRun).toHaveBeenLastCalledWith('run-1');

    fireEvent.click(screen.getByTestId('main-session-work-activity-activity-old'));
    expect(onOpenRun).toHaveBeenLastCalledWith('run-1');

    fireEvent.click(screen.getByTestId('main-session-work-create-run'));
    expect(onCreateRun).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('main-session-work-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onRetry).not.toHaveBeenCalled();
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(scrollTo).not.toHaveBeenCalled();
    expect(view.getByTestId('main-session-work-panel')).toBeInTheDocument();
  });

  it('shows empty state and only shows create action when a callback exists', () => {
    const emptyWork = makeWork({
      runs: [],
      activity: [],
      summary: { activeRuns: 0, activeWorkers: 0, waitingGates: 0, failedWorkers: 0 }
    });
    const first = renderPanel({ work: emptyWork });
    expect(screen.getByTestId('main-session-work-empty')).toHaveTextContent(
      '当前主会话尚未关联 Run'
    );
    expect(screen.queryByTestId('main-session-work-create-run')).not.toBeInTheDocument();
    first.unmount();

    renderPanel({ work: emptyWork, onCreateRun: vi.fn() });
    expect(screen.getByTestId('main-session-work-create-run')).toHaveTextContent('新建 Run');
  });

  it('shows initial failure and starts retry immediately', () => {
    const onRetry = vi.fn();
    const baseProps: ComponentProps<typeof MainSessionWorkPanel> = {
      open: true,
      sessionId: 'sess-1',
      work: null,
      loading: false,
      error: '网络暂不可用',
      onClose: vi.fn(),
      onRetry,
      onOpenRun: vi.fn()
    };
    const view = render(<MainSessionWorkPanel {...baseProps} />);
    expect(screen.getByTestId('main-session-work-error')).toHaveTextContent('网络暂不可用');
    fireEvent.click(screen.getByTestId('main-session-work-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);

    view.rerender(<MainSessionWorkPanel {...baseProps} loading error={null} />);
    expect(screen.getByTestId('main-session-work-loading')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByTestId('main-session-work-retry')).not.toBeInTheDocument();
  });

  it('retains the last snapshot during loading and failure, then replaces it after retry', () => {
    const work = makeWork();
    const updatedWork = makeWork({
      runs: [makeRun({ id: 'run-new', objective: '重试成功后的 Run' })],
      activity: []
    });
    const baseProps: ComponentProps<typeof MainSessionWorkPanel> = {
      open: true,
      sessionId: 'sess-1',
      work,
      loading: false,
      error: null,
      onClose: vi.fn(),
      onRetry: vi.fn(),
      onOpenRun: vi.fn()
    };
    const view = render(<MainSessionWorkPanel {...baseProps} />);
    expect(screen.getByTestId('main-session-work-run-run-1')).toBeInTheDocument();

    view.rerender(<MainSessionWorkPanel {...baseProps} work={null} loading />);
    expect(screen.getByTestId('main-session-work-run-run-1')).toBeInTheDocument();
    expect(screen.getByTestId('main-session-work-refreshing')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByTestId('main-session-work-empty')).not.toBeInTheDocument();

    view.rerender(
      <MainSessionWorkPanel {...baseProps} work={null} loading={false} error="刷新失败" />
    );
    expect(screen.getByTestId('main-session-work-run-run-1')).toBeInTheDocument();
    expect(screen.getByTestId('main-session-work-error')).toHaveTextContent('刷新失败');
    const retry = screen.getByTestId('main-session-work-retry');
    fireEvent.click(retry);
    expect(baseProps.onRetry).toHaveBeenCalledTimes(1);

    view.rerender(<MainSessionWorkPanel {...baseProps} work={null} loading error={null} />);
    expect(screen.queryByTestId('main-session-work-retry')).not.toBeInTheDocument();
    expect(screen.getByTestId('main-session-work-refreshing')).toBeInTheDocument();

    view.rerender(<MainSessionWorkPanel {...baseProps} work={updatedWork} />);
    expect(screen.getByTestId('main-session-work-run-run-new')).toHaveTextContent(
      '重试成功后的 Run'
    );
    expect(screen.queryByTestId('main-session-work-run-run-1')).not.toBeInTheDocument();
  });

  it('does not leak a snapshot into another session', () => {
    const baseProps: ComponentProps<typeof MainSessionWorkPanel> = {
      open: true,
      sessionId: 'sess-1',
      work: makeWork(),
      loading: false,
      error: null,
      onClose: vi.fn(),
      onRetry: vi.fn(),
      onOpenRun: vi.fn()
    };
    const view = render(<MainSessionWorkPanel {...baseProps} />);
    expect(screen.getByTestId('main-session-work-run-run-1')).toBeInTheDocument();

    view.rerender(<MainSessionWorkPanel {...baseProps} sessionId="sess-2" work={null} loading />);
    expect(screen.queryByTestId('main-session-work-run-run-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('main-session-work-loading')).toBeInTheDocument();
  });

  it('treats an explicit failed response as an error with retry', () => {
    renderPanel({ work: makeWork({ ok: false }), error: null });
    expect(screen.getByTestId('main-session-work-error')).toHaveTextContent(
      '加载任务与活动失败，请重试'
    );
    expect(screen.getByTestId('main-session-work-retry')).toBeInTheDocument();
  });
});
