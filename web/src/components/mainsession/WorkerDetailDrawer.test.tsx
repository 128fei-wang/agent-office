import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AcceptTaskResult,
  AgentSessionWorkerDetail,
  AgentSessionWorkerDetailResponse,
  AgentSessionWorkerEvent,
  AgentSessionWorkerEventsResponse,
  AgentSessionWorkerSummary
} from '../../api/types';
import { WorkerDetailDrawer, type WorkerDetailDrawerProps } from './WorkerDetailDrawer';

const apiMocks = vi.hoisted(() => ({
  getAgentSessionWorker: vi.fn(),
  getAgentSessionWorkerEvents: vi.fn(),
  resolveGate: vi.fn(),
  acceptTask: vi.fn(),
  stopDispatch: vi.fn(),
  retryDispatch: vi.fn(),
  releaseOrchestrationWorker: vi.fn(),
  sendMessage: vi.fn(),
  getWorkbenchDelivery: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

function makeWorker(overrides: Partial<AgentSessionWorkerSummary> = {}): AgentSessionWorkerSummary {
  return {
    dispatchId: 'disp-1',
    runId: 'run-1',
    runObjective: '优化主会话',
    taskId: 'task-1',
    title: '修复登录回跳',
    specPreview: '实现 Worker 详情抽屉',
    agentName: 'Codex CLI',
    status: 'running',
    taskStatus: 'in_progress',
    attempt: 1,
    createdAt: '2026-12-19T08:00:00.000Z',
    startedAt: '2026-12-19T08:00:01.000Z',
    elapsedMs: 65000,
    liveness: { state: 'live', proof: 'pid_alive' },
    waitingOnHuman: false,
    gateOpen: false,
    openGateCount: 0,
    gates: [],
    toolCount: 1,
    toolCalls: [],
    outputTail: 'last output line',
    diffStat: '2 files changed, 12 insertions(+), 3 deletions(-)',
    changedFiles: ['src/a.ts', 'src/b.ts'],
    tests: '12 tests passed',
    error: '',
    failedStage: '',
    codeRunId: 'cr-1',
    retryOf: '',
    circuitBroken: false,
    released: false,
    releaseState: '',
    reviewReady: false,
    permissionMode: 'auto-edits',
    model: 'gpt-5',
    effort: 'high',
    baseBranch: 'main',
    ...overrides
  };
}

function makeDetail(overrides: Partial<AgentSessionWorkerDetail> = {}): AgentSessionWorkerDetail {
  return {
    dispatch: {
      id: 'disp-1',
      branch: 'ao/disp-1',
      worktree: '/tmp/worktree-disp-1',
      diff: 'diff --git a/src/a.ts b/src/a.ts\n-old\n+new',
      tests: 'vitest: 12 passed'
    },
    codeRun: { id: 'cr-1', branch: 'ao/disp-1' },
    outputTail: 'last output line',
    resource: { state: 'in_use' },
    helpers: [],
    liveness: { state: 'live', proof: 'pid_alive' },
    observation: { waitingOnHuman: false },
    files: ['src/a.ts', 'src/b.ts'],
    ...overrides
  };
}

function makeResponse(
  overrides: Partial<AgentSessionWorkerDetailResponse> = {}
): AgentSessionWorkerDetailResponse {
  const worker = overrides.worker ?? makeWorker();
  const detail = overrides.detail ?? makeDetail();
  const events = overrides.events ?? [
    { kind: 'text' as const, text: '开始执行任务' },
    {
      kind: 'tool' as const,
      tool: 'Bash',
      input: { command: 'pnpm test' },
      output: '12 passed',
      ok: true
    }
  ];
  return {
    ok: true,
    dispatchId: 'disp-1',
    runId: 'run-1',
    taskId: 'task-1',
    events,
    cursor: overrides.cursor ?? events.length,
    nextCursor: overrides.nextCursor ?? null,
    total: overrides.total ?? events.length,
    liveness: overrides.liveness ?? worker.liveness ?? { state: 'live', proof: 'pid_alive' },
    observation: overrides.observation ?? {
      waitingOnHuman: worker.waitingOnHuman,
      reason: worker.waitingOnHuman ? '等待人工回答' : ''
    },
    worker,
    detail
  };
}

function makeEventsResponse(
  events: AgentSessionWorkerEvent[],
  cursor: number,
  nextCursor: number | null = null,
  total = events.length
): AgentSessionWorkerEventsResponse {
  return {
    ok: true,
    dispatchId: 'disp-1',
    runId: 'run-1',
    taskId: 'task-1',
    events,
    cursor,
    nextCursor,
    total,
    liveness: { state: 'live', proof: 'pid_alive' },
    observation: { waitingOnHuman: false }
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function settleMicrotasks(rounds = 8): Promise<void> {
  await act(async () => {
    for (let index = 0; index < rounds; index += 1) {
      await Promise.resolve();
    }
  });
}

function renderDrawer(overrides: Partial<WorkerDetailDrawerProps> = {}) {
  const props: WorkerDetailDrawerProps = {
    open: true,
    sessionId: 'sess-1',
    dispatchId: 'disp-1',
    pollMs: 0,
    onClose: vi.fn(),
    onChanged: vi.fn(),
    onOpenBoard: vi.fn(),
    ...overrides
  };
  return {
    props,
    ...render(<WorkerDetailDrawer {...props} />)
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: undefined
  });
  apiMocks.getAgentSessionWorker.mockResolvedValue(makeResponse());
  apiMocks.getAgentSessionWorkerEvents.mockResolvedValue(makeEventsResponse([], 0, null, 0));
  apiMocks.resolveGate.mockResolvedValue({ ok: true });
  apiMocks.acceptTask.mockResolvedValue({
    mergedToBase: true,
    mergeCommit: 'abcdef1234567890'
  });
  apiMocks.stopDispatch.mockResolvedValue({ ok: true });
  apiMocks.retryDispatch.mockResolvedValue({ ok: true });
  apiMocks.releaseOrchestrationWorker.mockResolvedValue({ ok: true });
  apiMocks.sendMessage.mockResolvedValue({ ok: true, status: 'sent' });
  apiMocks.getWorkbenchDelivery.mockResolvedValue({
    ok: true,
    delivery: makeDeliveryResponse()
  });
});

function makeDeliveryResponse() {
  return {
    target: {
      codeRunId: 'cr-1',
      workspaceId: 'ws-1',
      title: '交付卡测试任务',
      agentKind: 'claude',
      model: 'claude-opus-5',
      status: 'review',
      branch: 'ao/disp-1',
      worktree: '/tmp/worktree-disp-1',
      createdAt: '2026-12-19T08:00:00Z',
      endedAt: '',
      mainSessionId: 'sess-1'
    },
    diff: {
      scope: 'turn',
      files: ['src/a.ts'],
      filesChanged: 1,
      additions: 2,
      deletions: 1,
      truncated: false
    },
    checks: {
      commit: '',
      pushedAt: '',
      pushedRemote: '',
      prUrl: '',
      prWatch: null,
      tests: { command: 'vitest', outputTail: '12 passed' }
    },
    comments: { total: 1, open: 1, sent: 0 },
    annotations: { count: 2 },
    verdicts: [],
    rework: { attempts: 0, max: 3, history: [] },
    evidence: [
      { id: 'diff', label: '改动', value: '1 个文件 +2 -1' },
      { id: 'tests', label: '测试', value: 'vitest' }
    ],
    actions: [
      { id: 'copy_summary', label: '复制摘要' },
      { id: 'open_worker', label: '查看 Worker 详情' }
    ]
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('WorkerDetailDrawer 交付卡入口', () => {
  it('头部交付卡按钮打开加载态 → 展示交付卡 → 关闭恢复', async () => {
    const pending = deferred<{ ok: boolean; delivery: ReturnType<typeof makeDeliveryResponse> }>();
    apiMocks.getWorkbenchDelivery.mockReturnValueOnce(pending.promise);
    renderDrawer();
    await screen.findByTestId('worker-changes-section');

    const openButton = screen.getByTestId('worker-detail-delivery-open');
    expect(openButton).toHaveTextContent('交付卡');
    fireEvent.click(openButton);

    expect(apiMocks.getWorkbenchDelivery).toHaveBeenCalledWith('cr-1');
    expect(await screen.findByTestId('worker-delivery-modal')).toBeInTheDocument();
    expect(screen.getByTestId('delivery-loading')).toBeInTheDocument();

    await act(async () => {
      pending.resolve({ ok: true, delivery: makeDeliveryResponse() });
      await Promise.resolve();
    });
    expect(await screen.findByTestId('delivery-title')).toHaveTextContent('交付卡测试任务');
    expect(screen.getByTestId('delivery-diff-stats')).toHaveTextContent('1 个文件 +2 -1');
    expect(screen.getAllByTestId('delivery-evidence-item')).toHaveLength(2);
    expect(screen.getByTestId('delivery-action-copy_summary')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('delivery-close'));
    await waitFor(() =>
      expect(screen.queryByTestId('worker-delivery-modal')).not.toBeInTheDocument()
    );
    expect(screen.getByTestId('worker-detail-drawer')).toBeInTheDocument();
  });

  it('交付卡加载失败显示错误并可重试', async () => {
    apiMocks.getWorkbenchDelivery
      .mockRejectedValueOnce(new Error('delivery offline'))
      .mockResolvedValueOnce({ ok: true, delivery: makeDeliveryResponse() });
    renderDrawer();
    await screen.findByTestId('worker-changes-section');

    fireEvent.click(screen.getByTestId('worker-detail-delivery-open'));
    const error = await screen.findByTestId('delivery-error');
    expect(error).toHaveTextContent('加载交付卡失败，请重试');

    fireEvent.click(screen.getByTestId('delivery-retry'));
    expect(await screen.findByTestId('delivery-title')).toHaveTextContent('交付卡测试任务');
    expect(apiMocks.getWorkbenchDelivery).toHaveBeenCalledTimes(2);
  });

  it('缺少 codeRunId 时不显示交付卡按钮', async () => {
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(
      makeResponse({
        worker: makeWorker({ codeRunId: '' }),
        detail: makeDetail({ codeRun: { id: '', branch: 'ao/disp-1' } })
      })
    );
    renderDrawer();
    await screen.findByTestId('worker-changes-section');
    expect(screen.queryByTestId('worker-detail-delivery-open')).not.toBeInTheDocument();
  });
});

describe('WorkerDetailDrawer 加载、日志与结构', () => {
  it('open=false 或 dispatchId 为空时返回 null 且不请求接口', () => {
    const closed = renderDrawer({ open: false });
    expect(closed.container).toBeEmptyDOMElement();
    closed.unmount();

    renderDrawer({ dispatchId: null });
    expect(screen.queryByTestId('worker-detail-drawer')).not.toBeInTheDocument();
    expect(apiMocks.getAgentSessionWorker).not.toHaveBeenCalled();
  });

  it('加载中显示 loading，并按 nextCursor 补齐历史页后合并事件', async () => {
    const first = deferred<AgentSessionWorkerDetailResponse>();
    apiMocks.getAgentSessionWorker.mockReturnValueOnce(first.promise);
    apiMocks.getAgentSessionWorkerEvents.mockResolvedValueOnce(
      makeEventsResponse([{ kind: 'text', text: '第二页事件' }], 2, null, 2)
    );

    renderDrawer();
    expect(screen.getByTestId('worker-detail-loading')).toHaveTextContent('正在加载 Worker 详情');

    await act(async () => {
      first.resolve(
        makeResponse({
          events: [{ kind: 'text', text: '第一页事件' }],
          cursor: 1,
          nextCursor: 1,
          total: 2
        })
      );
      await Promise.resolve();
    });

    const logList = await screen.findByTestId('worker-log-list');
    expect(within(logList).getByText('第一页事件')).toBeInTheDocument();
    expect(within(logList).getByText('第二页事件')).toBeInTheDocument();
    expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledWith('sess-1', 'disp-1', {
      cursor: 0,
      limit: 100
    });
    expect(apiMocks.getAgentSessionWorkerEvents).toHaveBeenCalledWith('sess-1', 'disp-1', {
      cursor: 1,
      limit: 100
    });
    expect(screen.getByTestId('worker-detail-drawer')).toHaveAttribute('data-cursor', '2');
    expect(screen.getByTestId('worker-detail-status')).toHaveTextContent('运行中');
    expect(screen.getByText('Codex CLI')).toBeInTheDocument();
    expect(screen.getByText('1 分 5 秒')).toBeInTheDocument();
  });

  it('展示改动文件、diff、测试、输出尾部与元信息，并可打开任务板', async () => {
    const response = makeResponse({
      worker: makeWorker({
        changedFiles: ['src/a.ts', 'src/b.ts'],
        codeRunId: 'cr-1'
      }),
      detail: makeDetail({
        files: ['src/a.ts', 'src/b.ts'],
        dispatch: {
          id: 'disp-1',
          branch: 'ao/disp-1',
          worktree: '/tmp/worktree-disp-1',
          diff: 'diff --git a/src/a.ts b/src/a.ts\n-old\n+new',
          tests: 'vitest: 12 passed'
        }
      })
    });
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(response);

    const { props } = renderDrawer();
    await screen.findByTestId('worker-changes-section');

    expect(screen.getAllByTestId('worker-changes-file')).toHaveLength(2);
    expect(screen.getByTestId('worker-diff')).toHaveTextContent('diff --git a/src/a.ts');
    expect(screen.getByTestId('worker-tests-output')).toHaveTextContent('12 tests passed');
    expect(screen.getByTestId('worker-output-tail')).toHaveTextContent('last output line');
    expect(screen.getByText('ao/disp-1')).toBeInTheDocument();
    expect(screen.getByText('/tmp/worktree-disp-1')).toBeInTheDocument();
    expect(screen.getByText('live · pid_alive')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('worker-detail-open-board'));
    expect(props.onOpenBoard).toHaveBeenCalledWith('run-1');
  });

  it('日志支持大小写不敏感搜索、无匹配与剪贴板复制', async () => {
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(
      makeResponse({
        events: [
          { kind: 'text', text: 'Build Started' },
          {
            kind: 'tool',
            tool: 'Bash',
            input: { command: 'pnpm TEST' },
            output: 'All green',
            ok: true
          },
          { kind: 'text', text: 'Done' }
        ]
      })
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    });

    renderDrawer();
    const list = await screen.findByTestId('worker-log-list');
    expect(screen.getAllByTestId('worker-log-event')).toHaveLength(3);

    const search = screen.getByTestId('worker-log-search');
    fireEvent.change(search, { target: { value: 'bash' } });
    expect(screen.getAllByTestId('worker-log-event')).toHaveLength(1);
    expect(within(list).getByText('Bash')).toBeInTheDocument();
    expect(within(list).getByText('All green')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'not-present' } });
    expect(screen.getByTestId('worker-log-no-match')).toHaveTextContent('没有匹配的日志');

    fireEvent.change(search, { target: { value: 'test' } });
    fireEvent.click(screen.getByTestId('worker-log-copy'));
    await waitFor(() => expect(screen.getByTestId('worker-log-copy')).toHaveTextContent('已复制'));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain('[tool] Bash');
    expect(writeText.mock.calls[0][0]).toContain('输出：\nAll green');
    expect(writeText.mock.calls[0][0]).not.toContain('Build Started');
  });

  it('剪贴板不存在时复制显示错误且不抛异常；无日志显示空态', async () => {
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(
      makeResponse({ events: [{ kind: 'text', text: '唯一日志' }], total: 1 })
    );
    const firstView = renderDrawer();
    await screen.findByTestId('worker-log-list');
    expect(() => fireEvent.click(screen.getByTestId('worker-log-copy'))).not.toThrow();
    expect(await screen.findByTestId('worker-log-copy-error')).toHaveTextContent('无法访问剪贴板');
    expect(screen.getByTestId('worker-log-copy')).toHaveTextContent('复制');
    firstView.unmount();

    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(makeResponse({ events: [], total: 0 }));
    renderDrawer();
    expect(await screen.findByTestId('worker-log-empty')).toHaveTextContent('暂无日志');
    expect(screen.getByTestId('worker-log-copy')).toBeDisabled();
  });

  it('等待人工且无 open gate 时显示 observation 截断提示', async () => {
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(
      makeResponse({
        worker: makeWorker({ waitingOnHuman: true, gates: [] }),
        observation: {
          waitingOnHuman: true,
          reason: `需要人工确认：${'很长的原因'.repeat(60)}`
        }
      })
    );

    renderDrawer();
    const hint = await screen.findByTestId('worker-detail-waiting-hint');
    expect(hint).toHaveTextContent('等待你处理');
    expect(hint.textContent?.length).toBeLessThan(200);
    expect(hint).toHaveTextContent('…');
  });

  it('加载失败显示中文错误并可通过重试恢复', async () => {
    apiMocks.getAgentSessionWorker
      .mockRejectedValueOnce({ code: 'worker_not_found', status: 404, message: 'missing' })
      .mockResolvedValueOnce(makeResponse({ events: [], total: 0 }));

    renderDrawer();
    const error = await screen.findByTestId('worker-detail-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('Worker 不存在或不属于当前会话');

    fireEvent.click(screen.getByTestId('worker-detail-retry-load'));
    expect(await screen.findByTestId('worker-log-empty')).toBeInTheDocument();
    expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledTimes(2);
  });
});

describe('WorkerDetailDrawer Gate、验收与追问', () => {
  it('点击 gate 选项填入答案并高亮，提交期间 busy，成功后刷新并显示成功提示', async () => {
    const first = makeResponse({
      worker: makeWorker({
        status: 'running',
        waitingOnHuman: true,
        gateOpen: true,
        openGateCount: 1,
        gates: [
          {
            id: 'gate-1',
            kind: 'question',
            question: '选择目标分支？',
            options: ['main', 'release'],
            status: 'open',
            taskId: 'task-1'
          }
        ]
      }),
      observation: { waitingOnHuman: true, reason: '选择目标分支？' }
    });
    const refreshed = makeResponse({
      worker: makeWorker({ status: 'running', waitingOnHuman: false, gates: [] }),
      observation: { waitingOnHuman: false }
    });
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(first).mockResolvedValueOnce(refreshed);
    const gateResult = deferred<{ ok: boolean }>();
    apiMocks.resolveGate.mockReturnValueOnce(gateResult.promise);

    const { props } = renderDrawer();
    const gate = await screen.findByTestId('worker-gate-gate-1');
    const option = within(gate).getByRole('button', { name: 'release' });
    fireEvent.click(option);
    expect(option).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('worker-gate-answer-gate-1')).toHaveValue('release');

    const submit = screen.getByTestId('worker-gate-submit-gate-1');
    fireEvent.click(submit);
    expect(apiMocks.resolveGate).toHaveBeenCalledWith('gate-1', 'release');
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(submit).toHaveTextContent('提交中…');

    await act(async () => {
      gateResult.resolve({ ok: true });
      await Promise.resolve();
    });
    expect(await screen.findByTestId('worker-gate-success')).toHaveTextContent('回答已提交');
    await waitFor(() => expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledTimes(2));
    expect(props.onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('worker-gate-gate-1')).not.toBeInTheDocument();
  });

  it('验收成功显示合入短哈希，期间 busy 并刷新 task/worker 状态', async () => {
    const first = makeResponse({
      worker: makeWorker({
        status: 'completed',
        taskStatus: 'review',
        reviewReady: true,
        liveness: { state: 'exited', proof: 'dispatch_status' }
      })
    });
    const refreshed = makeResponse({
      worker: makeWorker({
        status: 'completed',
        taskStatus: 'done',
        reviewReady: false,
        liveness: { state: 'exited', proof: 'dispatch_status' }
      })
    });
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(first).mockResolvedValueOnce(refreshed);
    const acceptDeferred = deferred<AcceptTaskResult>();
    apiMocks.acceptTask.mockReturnValueOnce(acceptDeferred.promise);

    const { props } = renderDrawer();
    const submit = await screen.findByTestId('worker-accept-submit');
    fireEvent.click(submit);
    expect(apiMocks.acceptTask).toHaveBeenCalledWith('task-1', 'disp-1');
    expect(submit).toBeDisabled();
    expect(submit).toHaveAttribute('aria-busy', 'true');
    expect(submit).toHaveTextContent('验收中…');

    await act(async () => {
      acceptDeferred.resolve({
        mergedToBase: true,
        mergeCommit: 'abcdef1234567890'
      });
      await Promise.resolve();
    });

    const result = await screen.findByTestId('worker-accept-result');
    expect(result).toHaveAttribute('data-tone', 'success');
    expect(result).toHaveTextContent('已合入 base 分支');
    expect(result).toHaveTextContent('abcdef1');
    expect(props.onChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('worker-accept-panel')).toBeInTheDocument();
  });

  it('验收冲突返回 warning，展示中文原因并刷新详情', async () => {
    const first = makeResponse({
      worker: makeWorker({
        status: 'completed',
        taskStatus: 'review',
        reviewReady: true,
        liveness: { state: 'exited' }
      })
    });
    const refreshed = makeResponse({
      worker: makeWorker({
        status: 'completed',
        taskStatus: 'review',
        reviewReady: true,
        liveness: { state: 'exited' }
      })
    });
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(first).mockResolvedValueOnce(refreshed);
    apiMocks.acceptTask.mockResolvedValueOnce({
      mergedToBase: false,
      baseMerge: {
        ok: false,
        code: 'merge_conflict',
        error: 'conflict'
      }
    });

    const { props } = renderDrawer();
    fireEvent.click(await screen.findByTestId('worker-accept-submit'));

    const result = await screen.findByTestId('worker-accept-result');
    expect(result).toHaveAttribute('data-tone', 'warning');
    expect(result).toHaveTextContent('合入 base 分支发生冲突，请到任务板处理或手动合并');
    expect(props.onChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledTimes(2));
  });

  it('追问发送调用 sendMessage 传入 target/mode，处理中 busy，成功后清空并显示中文状态', async () => {
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(
      makeResponse({ worker: makeWorker({ status: 'running' }) })
    );
    const sendDeferred = deferred<Record<string, unknown>>();
    apiMocks.sendMessage.mockReturnValueOnce(sendDeferred.promise);

    const { props } = renderDrawer();
    const input = await screen.findByTestId('worker-followup-input');
    expect(input).toHaveAttribute('placeholder', 'Worker 运行中：发送会打断当前回合并执行新指令…');
    expect(screen.getByText('发送将打断 Worker 当前回合。')).toBeInTheDocument();
    const send = screen.getByTestId('worker-followup-send');
    expect(send).toBeDisabled();

    fireEvent.change(input, { target: { value: '  请补充测试  ' } });
    fireEvent.click(send);
    expect(apiMocks.sendMessage).toHaveBeenCalledWith('run-1', {
      text: '请补充测试',
      target: 'disp-1',
      mode: 'interrupt'
    });
    expect(send).toBeDisabled();
    expect(send).toHaveAttribute('aria-busy', 'true');
    expect(send).toHaveTextContent('发送中…');

    await act(async () => {
      sendDeferred.resolve({ ok: true, status: 'queued' });
      await Promise.resolve();
    });
    expect(await screen.findByTestId('worker-followup-status')).toHaveTextContent('已排队');
    expect(input).toHaveValue('');
    expect(props.onChanged).toHaveBeenCalledTimes(1);
  });

  it('追问失败展示中文错误并保留用户输入', async () => {
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(
      makeResponse({ worker: makeWorker({ status: 'completed', liveness: { state: 'exited' } }) })
    );
    apiMocks.sendMessage.mockRejectedValueOnce({
      code: 'concurrency_limit',
      status: 409,
      message: 'active worker limit reached'
    });

    renderDrawer();
    const input = await screen.findByTestId('worker-followup-input');
    fireEvent.change(input, { target: { value: '再检查一次' } });
    fireEvent.click(screen.getByTestId('worker-followup-send'));

    expect(await screen.findByTestId('worker-followup-error')).toHaveTextContent('当前并发已满');
    expect(input).toHaveValue('再检查一次');
    expect(apiMocks.sendMessage).toHaveBeenCalledWith('run-1', {
      text: '再检查一次',
      target: 'disp-1',
      mode: 'immediate'
    });
  });
});

describe('WorkerDetailDrawer 操作栏与轮询', () => {
  it('停止需要二次确认，确认按钮立即 busy，成功后刷新 Worker', async () => {
    const first = makeResponse({ worker: makeWorker({ status: 'running' }) });
    const refreshed = makeResponse({
      worker: makeWorker({
        status: 'stopped',
        liveness: { state: 'exited', proof: 'dispatch_status' }
      }),
      liveness: { state: 'exited', proof: 'dispatch_status' }
    });
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(first).mockResolvedValueOnce(refreshed);
    const stopDeferred = deferred<Record<string, unknown>>();
    apiMocks.stopDispatch.mockReturnValueOnce(stopDeferred.promise);

    const { props } = renderDrawer();
    fireEvent.click(await screen.findByTestId('worker-detail-stop'));
    expect(apiMocks.stopDispatch).not.toHaveBeenCalled();
    const confirm = screen.getByTestId('worker-detail-stop-confirm');
    expect(confirm).toHaveTextContent('确认停止');
    expect(screen.getByTestId('worker-detail-stop-cancel')).toBeInTheDocument();

    fireEvent.click(confirm);
    expect(apiMocks.stopDispatch).toHaveBeenCalledWith('disp-1');
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(confirm).toHaveTextContent('停止中…');

    await act(async () => {
      stopDeferred.resolve({ ok: true });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByTestId('worker-detail-status')).toHaveTextContent('已停止')
    );
    expect(props.onChanged).toHaveBeenCalledTimes(1);
    expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledTimes(2);
  });

  it('停止确认可取消或 4 秒超时自动取消', async () => {
    renderDrawer();
    await screen.findByTestId('worker-detail-stop');

    fireEvent.click(screen.getByTestId('worker-detail-stop'));
    fireEvent.click(screen.getByTestId('worker-detail-stop-cancel'));
    expect(screen.queryByTestId('worker-detail-stop-confirm')).not.toBeInTheDocument();

    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId('worker-detail-stop'));
    expect(screen.getByTestId('worker-detail-stop-confirm')).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(4000);
      await Promise.resolve();
    });
    expect(screen.queryByTestId('worker-detail-stop-confirm')).not.toBeInTheDocument();
  });

  it('重试调用 retryDispatch(dispatchId, {})，期间禁用并刷新详情', async () => {
    const first = makeResponse({
      worker: makeWorker({
        status: 'failed',
        liveness: { state: 'exited', proof: 'dispatch_status' }
      })
    });
    const refreshed = makeResponse({
      worker: makeWorker({
        status: 'superseded',
        liveness: { state: 'exited', proof: 'dispatch_status' }
      })
    });
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(first).mockResolvedValueOnce(refreshed);
    const retryDeferred = deferred<Record<string, unknown>>();
    apiMocks.retryDispatch.mockReturnValueOnce(retryDeferred.promise);

    const { props } = renderDrawer();
    const retry = await screen.findByTestId('worker-detail-retry');
    fireEvent.click(retry);
    expect(apiMocks.retryDispatch).toHaveBeenCalledWith('disp-1', {});
    expect(retry).toBeDisabled();
    expect(retry).toHaveAttribute('aria-busy', 'true');
    expect(retry).toHaveTextContent('重试中…');

    await act(async () => {
      retryDeferred.resolve({ ok: true });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByTestId('worker-detail-status')).toHaveTextContent('已被替代')
    );
    expect(props.onChanged).toHaveBeenCalledTimes(1);
    expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledTimes(2);
  });

  it('释放需要二次确认，调用 release 后刷新并隐藏释放入口', async () => {
    const first = makeResponse({
      worker: makeWorker({
        status: 'completed',
        taskStatus: 'done',
        reviewReady: false,
        liveness: { state: 'exited', proof: 'pid_gone' }
      }),
      liveness: { state: 'exited', proof: 'pid_gone' }
    });
    const refreshed = makeResponse({
      worker: makeWorker({
        status: 'completed',
        taskStatus: 'done',
        released: true,
        releaseState: 'released',
        liveness: { state: 'exited', proof: 'pid_gone' }
      }),
      liveness: { state: 'exited', proof: 'pid_gone' }
    });
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(first).mockResolvedValueOnce(refreshed);
    const releaseDeferred = deferred<Record<string, unknown>>();
    apiMocks.releaseOrchestrationWorker.mockReturnValueOnce(releaseDeferred.promise);

    const { props } = renderDrawer();
    fireEvent.click(await screen.findByTestId('worker-detail-release'));
    expect(apiMocks.releaseOrchestrationWorker).not.toHaveBeenCalled();
    const confirm = screen.getByTestId('worker-detail-release-confirm');
    expect(confirm).toHaveTextContent('确认释放并清理 worktree');
    fireEvent.click(confirm);

    expect(apiMocks.releaseOrchestrationWorker).toHaveBeenCalledWith('disp-1');
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(confirm).toHaveTextContent('释放中…');

    await act(async () => {
      releaseDeferred.resolve({ ok: true });
      await Promise.resolve();
    });
    await waitFor(() => expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledTimes(2));
    expect(props.onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('worker-detail-release')).not.toBeInTheDocument();
  });

  it('动作失败展示 worker-detail-action-error 且恢复可操作状态', async () => {
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(
      makeResponse({ worker: makeWorker({ status: 'running' }) })
    );
    apiMocks.stopDispatch.mockRejectedValueOnce({
      code: 'worker_start_failed',
      status: 500,
      message: 'failed'
    });

    renderDrawer();
    fireEvent.click(await screen.findByTestId('worker-detail-stop'));
    fireEvent.click(screen.getByTestId('worker-detail-stop-confirm'));

    expect(await screen.findByTestId('worker-detail-action-error')).toHaveTextContent(
      'Worker 启动失败'
    );
    expect(screen.getByTestId('worker-detail-stop')).toBeEnabled();
    expect(screen.queryByTestId('worker-detail-stop-confirm')).not.toBeInTheDocument();
  });

  it('活跃 Worker 按 pollMs 增量轮询并合并新事件，进入终态后停止自动轮询', async () => {
    vi.useFakeTimers();
    const initial = makeResponse({
      worker: makeWorker({ status: 'running' }),
      events: [{ kind: 'text', text: '初始事件' }],
      cursor: 1,
      total: 1
    });
    const polled = makeResponse({
      worker: makeWorker({
        status: 'completed',
        taskStatus: 'review',
        reviewReady: true,
        liveness: { state: 'exited', proof: 'dispatch_status' }
      }),
      events: [
        { kind: 'text', text: '初始事件' },
        { kind: 'tool', tool: 'Bash', input: { command: 'pnpm test' }, output: 'ok' }
      ],
      cursor: 2,
      total: 2,
      liveness: { state: 'exited', proof: 'dispatch_status' }
    });
    apiMocks.getAgentSessionWorker.mockResolvedValueOnce(initial).mockResolvedValueOnce(polled);

    renderDrawer({ pollMs: 100 });
    await settleMicrotasks();
    expect(screen.getByText('初始事件')).toBeInTheDocument();
    expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(100);
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });
    expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledTimes(2);
    expect(apiMocks.getAgentSessionWorker).toHaveBeenLastCalledWith('sess-1', 'disp-1', {
      cursor: 1,
      limit: 100
    });
    expect(screen.getByText('Bash')).toBeInTheDocument();
    expect(screen.getByTestId('worker-detail-status')).toHaveTextContent('已完成');

    await act(async () => {
      vi.advanceTimersByTime(300);
      for (let index = 0; index < 4; index += 1) await Promise.resolve();
    });
    expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledTimes(2);
  });

  it('活跃 Worker 进入终态后补拉一次最终日志并合并到列表', async () => {
    vi.useFakeTimers();
    const initial = makeResponse({
      worker: makeWorker({ status: 'running' }),
      events: [{ kind: 'text', text: 'Worker 开始处理任务' }],
      cursor: 1,
      total: 1
    });
    const polled = makeResponse({
      worker: makeWorker({
        status: 'completed',
        taskStatus: 'review',
        reviewReady: true,
        liveness: { state: 'exited', proof: 'dispatch_status' }
      }),
      events: [{ kind: 'text', text: 'Worker 提问：要使用蓝色主题吗？' }],
      cursor: 2,
      nextCursor: null,
      total: 2,
      liveness: { state: 'exited', proof: 'dispatch_status' }
    });
    const settled = makeResponse({
      worker: makeWorker({
        status: 'completed',
        taskStatus: 'review',
        reviewReady: true,
        liveness: { state: 'exited', proof: 'dispatch_status' }
      }),
      events: [{ kind: 'text', text: 'Worker 完成：answer=蓝色' }],
      cursor: 3,
      nextCursor: null,
      total: 3,
      liveness: { state: 'exited', proof: 'dispatch_status' }
    });
    apiMocks.getAgentSessionWorker
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(polled)
      .mockResolvedValueOnce(settled);

    renderDrawer({ pollMs: 100 });
    await settleMicrotasks();
    expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(100);
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });
    expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('worker-detail-status')).toHaveTextContent('已完成');
    expect(screen.queryByText('Worker 完成：answer=蓝色')).not.toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(700);
      for (let index = 0; index < 8; index += 1) await Promise.resolve();
    });
    expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Worker 完成：answer=蓝色')).toBeInTheDocument();
  });
});
