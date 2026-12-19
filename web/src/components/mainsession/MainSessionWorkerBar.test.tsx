import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentSessionWorkerGate,
  AgentSessionWorkerSummary,
  AgentSessionWorkersResponse
} from '../../api/types';
import { MainSessionWorkerBar } from './MainSessionWorkerBar';

const apiMocks = vi.hoisted(() => ({
  listAgentSessionWorkers: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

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
    elapsedMs: 12000,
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

function makeGate(overrides: Partial<AgentSessionWorkerGate> = {}): AgentSessionWorkerGate {
  return {
    id: 'gate-1',
    kind: 'question',
    question: '是否继续执行？',
    options: [],
    status: 'open',
    taskId: 'task-1',
    ...overrides
  };
}

function calculateSummary(
  workers: AgentSessionWorkerSummary[]
): AgentSessionWorkersResponse['summary'] {
  const summary = {
    total: workers.length,
    active: 0,
    waiting: 0,
    review: 0,
    failed: 0,
    done: 0
  };
  const terminal = new Set(['completed', 'failed', 'stopped', 'superseded']);

  for (const worker of workers) {
    const status = worker.status.trim().toLowerCase();
    if (worker.openGateCount > 0 || (worker.waitingOnHuman && !terminal.has(status))) {
      summary.waiting += 1;
    }
    if (worker.reviewReady) summary.review += 1;
    if (status === 'queued' || status === 'starting' || status === 'running') {
      summary.active += 1;
    }
    if (status === 'failed') summary.failed += 1;
    if (status === 'completed' && !worker.reviewReady) summary.done += 1;
  }

  return summary;
}

function makeResponse(
  workers: AgentSessionWorkerSummary[],
  overrides: Partial<AgentSessionWorkersResponse> = {}
): AgentSessionWorkersResponse {
  return {
    ok: true,
    sessionId: 'sess-1',
    runs: [],
    workers,
    gates: workers.flatMap((worker) => worker.gates),
    summary: calculateSummary(workers),
    ...overrides
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushPromises(turns = 8): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function setDocumentVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state
  });
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    value: state === 'hidden'
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

function renderBar(overrides: Partial<ComponentProps<typeof MainSessionWorkerBar>> = {}) {
  const props: ComponentProps<typeof MainSessionWorkerBar> = {
    sessionId: 'sess-1',
    pollMs: 0,
    onOpenWorker: vi.fn(),
    onOpenDispatch: vi.fn(),
    onOpenBoard: vi.fn(),
    onChanged: vi.fn(),
    ...overrides
  };
  return {
    props,
    ...render(<MainSessionWorkerBar {...props} />)
  };
}

beforeEach(() => {
  apiMocks.listAgentSessionWorkers.mockReset();
  setDocumentVisibility('visible');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible'
  });
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    value: false
  });
});

describe('MainSessionWorkerBar', () => {
  it('shows a compact loading state first, then returns null for an empty response', async () => {
    apiMocks.listAgentSessionWorkers.mockResolvedValue(makeResponse([]));
    const { container } = renderBar();

    expect(screen.getByTestId('main-session-worker-bar')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('main-session-worker-loading')).toHaveAttribute('aria-busy', 'true');

    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledWith('sess-1');
  });

  it('renders summary chips, priority order, card evidence, and conditional actions', async () => {
    const longQuestion = '需要确认是否继续执行回归测试：'.repeat(8);
    const longError = '构建失败：' + '缺少依赖'.repeat(30);
    const waitingWorker = makeWorker({
      dispatchId: 'dispatch-wait',
      taskId: 'task-wait',
      title: '等待确认的任务',
      agentName: 'Codex CLI',
      status: 'running',
      elapsedMs: 192000,
      waitingOnHuman: true,
      gateOpen: true,
      openGateCount: 1,
      gates: [makeGate({ taskId: 'task-wait', question: longQuestion })],
      toolCalls: [
        {
          tool: 'Bash',
          args: { command: 'pnpm test' },
          result: '12 tests passed',
          ok: true
        }
      ],
      changedFiles: ['src/a.ts'],
      diffStat: '1 file changed, +4 -1'
    });
    const reviewWorker = makeWorker({
      dispatchId: 'dispatch-review',
      taskId: 'task-review',
      title: '待验收任务',
      agentName: 'Claude Code',
      status: 'completed',
      elapsedMs: 63000,
      reviewReady: true,
      outputTail: '旧输出\n最新输出摘要',
      changedFiles: ['src/a.ts', 'src/b.ts'],
      diffStat: '2 files changed, +8 -2'
    });
    const failedWorker = makeWorker({
      dispatchId: 'dispatch-failed',
      taskId: 'task-failed',
      title: '失败任务',
      status: 'failed',
      elapsedMs: 999,
      error: longError
    });
    const activeWorker = makeWorker({
      dispatchId: 'dispatch-active',
      taskId: 'task-active',
      title: '运行中任务',
      status: 'running'
    });
    const doneWorker = makeWorker({
      dispatchId: 'dispatch-done',
      taskId: 'task-done',
      title: '已完成任务',
      status: 'completed'
    });

    apiMocks.listAgentSessionWorkers.mockResolvedValue(
      makeResponse([doneWorker, activeWorker, reviewWorker, failedWorker, waitingWorker])
    );
    const { container } = renderBar();

    await screen.findByTestId('worker-card-dispatch-wait');

    expect(screen.getByRole('heading', { name: 'Worker' })).toBeInTheDocument();
    expect(screen.getByTestId('main-session-worker-dispatch-open')).toHaveTextContent('派 Worker');
    const summary = screen.getByTestId('main-session-worker-summary');
    expect(summary).toHaveTextContent('待处理 1');
    expect(summary).toHaveTextContent('运行中 2');
    expect(summary).toHaveTextContent('待验收 1');
    expect(summary).toHaveTextContent('失败 1');
    expect(summary).toHaveTextContent('完成 1');

    const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-worker-status]'));
    expect(cards.map((card) => card.getAttribute('data-testid'))).toEqual([
      'worker-card-dispatch-wait',
      'worker-card-dispatch-review',
      'worker-card-dispatch-failed',
      'worker-card-dispatch-active',
      'worker-card-dispatch-done'
    ]);

    const waitCard = screen.getByTestId('worker-card-dispatch-wait');
    expect(waitCard).toHaveAttribute('data-attention', 'true');
    expect(waitCard).toHaveAttribute('data-tone', 'waiting');
    expect(waitCard).toHaveTextContent('Codex CLI');
    expect(waitCard).toHaveTextContent('等待确认的任务');
    expect(waitCard).toHaveTextContent('耗时 3m 12s');
    expect(within(waitCard).getByTestId('worker-card-status-dispatch-wait')).toHaveTextContent(
      '运行中'
    );
    expect(within(waitCard).getByTestId('worker-card-status-dispatch-wait')).toHaveAttribute(
      'data-tone',
      'waiting'
    );
    const toolText = within(waitCard).getByTestId('worker-card-tool-dispatch-wait').textContent;
    expect(toolText).toContain('Bash');
    expect(toolText).toContain('pnpm test');
    expect(toolText).toContain('12 tests passed');
    const gateText = within(waitCard).getByTestId('worker-card-gate-dispatch-wait').textContent;
    expect(Array.from(gateText || '')).toHaveLength(90);
    expect(gateText?.endsWith('…')).toBe(true);
    expect(within(waitCard).getByTestId('worker-card-answer-dispatch-wait')).toHaveTextContent(
      '回答'
    );

    const reviewCard = screen.getByTestId('worker-card-dispatch-review');
    expect(reviewCard).toHaveAttribute('data-tone', 'review');
    expect(within(reviewCard).getByTestId('worker-card-tool-dispatch-review')).toHaveTextContent(
      '最新输出摘要'
    );
    expect(within(reviewCard).getByTestId('worker-card-changes-dispatch-review')).toHaveTextContent(
      '改动 2 个文件'
    );
    expect(within(reviewCard).getByTestId('worker-card-changes-dispatch-review')).toHaveTextContent(
      '2 files changed, +8 -2'
    );
    expect(within(reviewCard).getByTestId('worker-card-review-dispatch-review')).toHaveTextContent(
      '验收'
    );

    const failedCard = screen.getByTestId('worker-card-dispatch-failed');
    expect(within(failedCard).getByTestId('worker-card-status-dispatch-failed')).toHaveTextContent(
      '失败'
    );
    const errorNode = within(failedCard).getByTestId('worker-card-error-dispatch-failed');
    expect(errorNode).toHaveTextContent('失败原因');
    const errorText = errorNode.querySelector('.ao-worker-card-error-text')?.textContent;
    expect(Array.from(errorText || '')).toHaveLength(100);
    expect(errorText?.endsWith('…')).toBe(true);
  });

  it('opens details, board, dispatch panel, and self-refreshes after quick actions', async () => {
    const actionWorker = makeWorker({
      dispatchId: 'dispatch-action',
      taskId: 'task-action',
      status: 'running',
      waitingOnHuman: true,
      gateOpen: true,
      openGateCount: 1,
      reviewReady: true,
      gates: [makeGate()],
      title: '需要操作的任务'
    });
    const boardWorker = makeWorker({
      dispatchId: '',
      taskId: 'task-board',
      runId: 'run-board',
      title: '尚未派发的任务',
      status: 'pending'
    });
    const response = makeResponse([actionWorker, boardWorker]);
    apiMocks.listAgentSessionWorkers.mockResolvedValue(response);

    const onOpenWorker = vi.fn();
    const onOpenDispatch = vi.fn();
    const onOpenBoard = vi.fn();
    const onChanged = vi.fn();
    renderBar({ onOpenWorker, onOpenDispatch, onOpenBoard, onChanged });

    const actionCard = await screen.findByTestId('worker-card-dispatch-action');
    const boardCard = screen.getByTestId('worker-card-task-board');

    fireEvent.click(actionCard);
    expect(onOpenWorker).toHaveBeenCalledTimes(1);
    expect(onOpenWorker).toHaveBeenLastCalledWith(
      expect.objectContaining({ dispatchId: 'dispatch-action' })
    );

    fireEvent.keyDown(actionCard, { key: 'Enter' });
    fireEvent.keyDown(actionCard, { key: ' ' });
    expect(onOpenWorker).toHaveBeenCalledTimes(3);

    fireEvent.click(screen.getByTestId('worker-card-answer-dispatch-action'));
    expect(onOpenWorker).toHaveBeenCalledTimes(4);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledTimes(2);
    await act(async () => {
      await flushPromises();
    });

    fireEvent.click(screen.getByTestId('worker-card-review-dispatch-action'));
    expect(onOpenWorker).toHaveBeenCalledTimes(5);
    expect(onChanged).toHaveBeenCalledTimes(2);
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledTimes(3);
    await act(async () => {
      await flushPromises();
    });

    fireEvent.click(boardCard);
    expect(onOpenBoard).toHaveBeenCalledWith('run-board');
    expect(onOpenWorker).toHaveBeenCalledTimes(5);

    fireEvent.keyDown(boardCard, { key: ' ' });
    expect(onOpenBoard).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId('main-session-worker-dispatch-open'));
    expect(onOpenDispatch).toHaveBeenCalledTimes(1);
  });

  it('shows an initial failure banner and retries into the success state', async () => {
    const worker = makeWorker({ dispatchId: 'dispatch-retry', title: '重试后的任务' });
    apiMocks.listAgentSessionWorkers
      .mockRejectedValueOnce(new Error('网络暂不可用'))
      .mockResolvedValueOnce(makeResponse([worker]));
    renderBar();

    const errorBar = await screen.findByTestId('main-session-worker-error');
    expect(errorBar).toHaveTextContent('网络暂不可用');
    expect(screen.getByTestId('main-session-worker-retry')).toHaveTextContent('重试');

    fireEvent.click(screen.getByTestId('main-session-worker-retry'));
    expect(screen.getByTestId('main-session-worker-loading')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByTestId('main-session-worker-error')).not.toBeInTheDocument();

    expect(await screen.findByTestId('worker-card-dispatch-retry')).toHaveTextContent(
      '重试后的任务'
    );
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledTimes(2);
  });

  it('keeps the last successful cards when a later load fails', async () => {
    const worker = makeWorker({ dispatchId: 'dispatch-keep', title: '保留的任务' });
    apiMocks.listAgentSessionWorkers
      .mockResolvedValueOnce(makeResponse([worker]))
      .mockRejectedValueOnce(new Error('轮询暂不可用'));
    const view = renderBar();

    expect(await screen.findByTestId('worker-card-dispatch-keep')).toHaveTextContent('保留的任务');

    view.rerender(<MainSessionWorkerBar {...view.props} refreshKey={1} />);
    expect(await screen.findByTestId('main-session-worker-error')).toHaveTextContent(
      '轮询暂不可用'
    );
    expect(screen.getByTestId('worker-card-dispatch-keep')).toHaveTextContent('保留的任务');
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledTimes(2);
  });

  it('polls while visible, pauses while hidden, resumes, and stops after unmount', async () => {
    vi.useFakeTimers();
    const first = makeResponse([makeWorker({ dispatchId: 'dispatch-poll', title: '旧标题' })]);
    const second = makeResponse([makeWorker({ dispatchId: 'dispatch-poll', title: '新标题' })]);
    apiMocks.listAgentSessionWorkers.mockResolvedValueOnce(first).mockResolvedValue(second);

    const view = renderBar({ pollMs: 3000 });
    await act(async () => {
      await flushPromises();
    });
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('worker-card-dispatch-poll')).toHaveTextContent('旧标题');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
      await flushPromises();
    });
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('worker-card-dispatch-poll')).toHaveTextContent('新标题');

    act(() => {
      setDocumentVisibility('hidden');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
      await flushPromises();
    });
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledTimes(2);

    act(() => {
      setDocumentVisibility('visible');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2999);
    });
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await flushPromises();
    });
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledTimes(3);

    view.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
      await flushPromises();
    });
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledTimes(3);
  });

  it('rebuilds the polling timer when pollMs changes', async () => {
    vi.useFakeTimers();
    apiMocks.listAgentSessionWorkers.mockResolvedValue(
      makeResponse([makeWorker({ dispatchId: 'dispatch-interval' })])
    );
    const view = renderBar({ pollMs: 3000 });
    await act(async () => {
      await flushPromises();
    });
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledTimes(1);

    view.rerender(<MainSessionWorkerBar {...view.props} pollMs={1000} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await flushPromises();
    });
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledTimes(2);
  });

  it('reloads on sessionId change and ignores stale responses from the previous session', async () => {
    const first = deferred<AgentSessionWorkersResponse>();
    const second = deferred<AgentSessionWorkersResponse>();
    apiMocks.listAgentSessionWorkers.mockImplementation((sessionId: string) =>
      sessionId === 'sess-1' ? first.promise : second.promise
    );
    const view = renderBar({ sessionId: 'sess-1' });
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledWith('sess-1');

    view.rerender(<MainSessionWorkerBar {...view.props} sessionId="sess-2" />);
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledWith('sess-2');

    await act(async () => {
      second.resolve(
        makeResponse([makeWorker({ dispatchId: 'dispatch-session-2', title: '新会话任务' })], {
          sessionId: 'sess-2'
        })
      );
      await flushPromises();
    });
    expect(screen.getByTestId('worker-card-dispatch-session-2')).toHaveTextContent('新会话任务');
    expect(screen.queryByTestId('worker-card-dispatch-session-1')).not.toBeInTheDocument();

    await act(async () => {
      first.resolve(
        makeResponse([makeWorker({ dispatchId: 'dispatch-session-1', title: '旧会话任务' })], {
          sessionId: 'sess-1'
        })
      );
      await flushPromises();
    });
    expect(screen.getByTestId('worker-card-dispatch-session-2')).toHaveTextContent('新会话任务');
    expect(screen.queryByTestId('worker-card-dispatch-session-1')).not.toBeInTheDocument();
  });

  it('collapses to the summary row, preserves collapsed state across refresh, and expands again', async () => {
    const oldWorker = makeWorker({ dispatchId: 'dispatch-collapse', title: '旧版本任务' });
    const newWorker = makeWorker({ dispatchId: 'dispatch-collapse', title: '新版本任务' });
    apiMocks.listAgentSessionWorkers
      .mockResolvedValueOnce(makeResponse([oldWorker]))
      .mockResolvedValueOnce(makeResponse([newWorker]));
    const view = renderBar();

    expect(await screen.findByTestId('worker-card-dispatch-collapse')).toHaveTextContent(
      '旧版本任务'
    );

    const collapse = screen.getByTestId('main-session-worker-collapse');
    fireEvent.click(collapse);
    expect(collapse).toHaveAttribute('aria-expanded', 'false');
    expect(collapse).toHaveTextContent('展开');
    expect(screen.getByTestId('main-session-worker-summary')).toHaveTextContent('运行中 1');
    expect(screen.queryByTestId('worker-card-dispatch-collapse')).not.toBeInTheDocument();

    view.rerender(<MainSessionWorkerBar {...view.props} refreshKey={1} />);
    await act(async () => {
      await flushPromises();
    });
    expect(apiMocks.listAgentSessionWorkers).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('worker-card-dispatch-collapse')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('main-session-worker-collapse'));
    expect(screen.getByTestId('main-session-worker-collapse')).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getByTestId('worker-card-dispatch-collapse')).toHaveTextContent('新版本任务');
  });
});
