import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgentEvent,
  AgentPermissionSettingsBody,
  AgentRuntimeInfo,
  AgentSessionAgentsResponse,
  AgentSessionDiff,
  AgentSessionSummary,
  AgentSessionWorkerDetailResponse,
  AgentSessionWorkerSummary,
  AgentTrustReceipt,
  Workspace
} from '../../api/types';
import { MainSessionView } from './MainSessionView';
import { useMainSessionActivityStore } from './mainSessionActivityStore';

const apiMocks = vi.hoisted(() => ({
  listAgentSessions: vi.fn(),
  listAgentSessionAgents: vi.fn(),
  createAgentSession: vi.fn(),
  getAgentSessionEvents: vi.fn(),
  sendAgentSessionMessage: vi.fn(),
  respondAgentSessionPermission: vi.fn(),
  interruptAgentSession: vi.fn(),
  stopAgentSession: vi.fn(),
  resumeAgentSession: vi.fn(),
  getAgentSessionDiff: vi.fn(),
  renameAgentSession: vi.fn(),
  archiveAgentSession: vi.fn(),
  unarchiveAgentSession: vi.fn(),
  getAgentSessionWork: vi.fn(),
  listPermissionRules: vi.fn(),
  revokePermissionRule: vi.fn(),
  getPermissionSettings: vi.fn(),
  setPermissionSettings: vi.fn(),
  getPermissionForecast: vi.fn(),
  getAgentSessionAudit: vi.fn(),
  listAgentSessionWorkers: vi.fn(),
  dispatchAgentSessionWorker: vi.fn(),
  getAgentSessionWorker: vi.fn(),
  getAgentSessionWorkerEvents: vi.fn(),
  releaseOrchestrationWorker: vi.fn(),
  listAgentSessionFiles: vi.fn(),
  readAgentSessionFile: vi.fn(),
  writeAgentSessionFile: vi.fn(),
  getAgentSessionCommands: vi.fn(),
  startAgentSessionTerminal: vi.fn(),
  listAgentSessionTerminals: vi.fn(),
  attachAgentSessionTerminal: vi.fn(),
  readAgentSessionTerminal: vi.fn(),
  writeAgentSessionTerminal: vi.fn(),
  resizeAgentSessionTerminal: vi.fn(),
  stopAgentSessionTerminal: vi.fn(),
  getAgentSessionContext: vi.fn(),
  quickAskAgentSession: vi.fn(),
  buildAgentSessionHandoff: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

const workspaces: Workspace[] = [
  { id: 'ws-1', name: 'Alpha', path: '/tmp/alpha' },
  { id: 'ws-2', name: 'Beta', path: '/tmp/beta' }
];

const baseAgents: AgentRuntimeInfo[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    found: true,
    available: true,
    version: '1.2.3',
    supportedEfforts: ['low', 'medium', 'high']
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    found: false,
    available: false,
    reason: '尚未安装 Codex CLI'
  }
];

function makeSession(overrides: Partial<AgentSessionSummary> = {}): AgentSessionSummary {
  return {
    id: 'sess-1',
    workspaceId: 'ws-1',
    workspaceName: 'Alpha',
    workspacePath: '/tmp/alpha',
    title: '修复登录回跳',
    agentKind: 'claude',
    agentName: 'Claude Code',
    model: 'sonnet',
    effort: 'medium',
    permissionMode: 'auto-edits',
    status: 'idle',
    lastSeq: 0,
    queuedCount: 0,
    createdAt: '2026-12-18T07:50:00.000Z',
    updatedAt: '2026-12-18T08:00:00.000Z',
    ...overrides
  };
}

function makeEvent(seq: number, type: string, extra: Record<string, unknown> = {}): AgentEvent {
  return {
    seq,
    ts: `2026-12-18T08:00:${String(seq).padStart(2, '0')}.000Z`,
    type,
    ...extra
  };
}

function makeTrustReceipt(overrides: Partial<AgentTrustReceipt> = {}): AgentTrustReceipt {
  return {
    startedAt: '2026-12-28T10:00:00Z',
    endedAt: '2026-12-28T10:12:00Z',
    durationSeconds: 720,
    predictedRequests: 3,
    predictedHighRisk: 1,
    actualAutoAllowed: 2,
    actualHighRisk: 1,
    byTool: [{ toolKey: 'Bash', count: 2, highRisk: 1 }],
    reason: 'user',
    ...overrides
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

function makeWorkerSummary(
  overrides: Partial<AgentSessionWorkerSummary> = {}
): AgentSessionWorkerSummary {
  return {
    dispatchId: 'disp-w',
    runId: 'run-w',
    runObjective: '主会话 Worker 任务',
    taskId: 'task-w',
    title: '写结果文件',
    specPreview: 'WORKER_ASK 请写入文件',
    agentName: 'Claude Code',
    status: 'running',
    taskStatus: 'dispatched',
    attempt: 1,
    createdAt: '2026-12-19T08:00:00.000Z',
    startedAt: '2026-12-19T08:00:01.000Z',
    elapsedMs: 12000,
    liveness: { state: 'live', proof: 'pid_alive' },
    waitingOnHuman: false,
    gateOpen: false,
    openGateCount: 0,
    gates: [],
    toolCount: 1,
    toolCalls: [{ id: 'call-1', tool: 'Read', args: { path: 'README.md' }, result: 'ok' }],
    outputTail: 'Worker 开始处理任务',
    diffStat: '1 file changed',
    changedFiles: ['worker-result.txt'],
    tests: '',
    error: '',
    failedStage: '',
    codeRunId: 'cr-w',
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

function makeWorkerDetailResponse(
  worker: AgentSessionWorkerSummary
): AgentSessionWorkerDetailResponse {
  return {
    ok: true,
    dispatchId: worker.dispatchId,
    runId: worker.runId,
    taskId: worker.taskId,
    events: [{ kind: 'text', text: 'Worker 开始处理任务' }],
    cursor: 1,
    nextCursor: null,
    total: 1,
    liveness: { state: 'live', proof: 'pid_alive' },
    observation: { waitingOnHuman: worker.openGateCount > 0 },
    worker,
    detail: {
      dispatch: {
        id: worker.dispatchId,
        branch: 'ao/worker',
        diff: 'diff --git a/worker-result.txt b/worker-result.txt'
      },
      codeRun: { id: 'cr-w', branch: 'ao/worker' },
      outputTail: 'Worker 开始处理任务',
      resource: {},
      helpers: [],
      liveness: { state: 'live', proof: 'pid_alive' },
      observation: { waitingOnHuman: worker.openGateCount > 0 },
      files: worker.changedFiles
    }
  };
}

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    }
  };
}

function eventsResponse(
  session: AgentSessionSummary,
  events: AgentEvent[] = [],
  nextSeq = events.length ? Math.max(...events.map((event) => event.seq)) : session.lastSeq
) {
  return { ok: true, session, events, nextSeq };
}

function mockAgents(agents: AgentRuntimeInfo[], defaultAgentKind = 'claude') {
  const response: AgentSessionAgentsResponse = {
    ok: true,
    agents,
    defaultAgentKind
  };
  apiMocks.listAgentSessionAgents.mockResolvedValue(response);
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  await act(async () => {
    for (let index = 0; index < rounds; index += 1) {
      await Promise.resolve();
    }
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  useMainSessionActivityStore.setState({
    sessions: [],
    eventsBySession: {},
    selectedSessionId: ''
  });
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: createMemoryStorage()
  });
  window.history.replaceState({}, '', '/');
  apiMocks.listAgentSessionAgents.mockResolvedValue({
    ok: true,
    agents: baseAgents,
    defaultAgentKind: 'claude'
  });
  apiMocks.listAgentSessions.mockResolvedValue({
    ok: true,
    sessions: [makeSession()]
  });
  apiMocks.getAgentSessionEvents.mockResolvedValue(eventsResponse(makeSession()));
  apiMocks.createAgentSession.mockResolvedValue({
    ok: true,
    session: makeSession({ id: 'created-1' })
  });
  apiMocks.sendAgentSessionMessage.mockResolvedValue({
    ok: true,
    accepted: true,
    session: makeSession()
  });
  apiMocks.respondAgentSessionPermission.mockResolvedValue({
    ok: true,
    session: makeSession()
  });
  apiMocks.interruptAgentSession.mockResolvedValue({
    ok: true,
    session: makeSession({ status: 'idle' })
  });
  apiMocks.stopAgentSession.mockResolvedValue({
    ok: true,
    session: makeSession({ status: 'stopped' })
  });
  apiMocks.resumeAgentSession.mockResolvedValue({
    ok: true,
    session: makeSession({ status: 'starting' })
  });
  apiMocks.getAgentSessionDiff.mockResolvedValue({
    ok: true,
    diff: { files: [] }
  });
  apiMocks.renameAgentSession.mockResolvedValue({
    ok: true,
    session: makeSession()
  });
  apiMocks.archiveAgentSession.mockResolvedValue({
    ok: true,
    session: makeSession({ archivedAt: '2026-12-19T00:00:00Z' })
  });
  apiMocks.unarchiveAgentSession.mockResolvedValue({
    ok: true,
    session: makeSession({ archivedAt: '' })
  });
  apiMocks.getAgentSessionWork.mockResolvedValue({
    ok: true,
    sessionId: 'sess-1',
    runs: [],
    activity: [],
    summary: { activeRuns: 0, activeWorkers: 0, waitingGates: 0, failedWorkers: 0 }
  });
  apiMocks.listPermissionRules.mockResolvedValue({ ok: true, rules: [] });
  apiMocks.revokePermissionRule.mockResolvedValue({ ok: true, rule: { id: 'rule-1' } });
  apiMocks.getPermissionSettings.mockResolvedValue({
    ok: true,
    settings: { autoAllowAll: false }
  });
  apiMocks.getPermissionForecast.mockResolvedValue({
    ok: true,
    forecast: {
      windowDays: 7,
      scopeUsed: 'all',
      sampleSize: 0,
      confidence: 'none',
      requests: 0,
      highRisk: 0,
      allowed: 0,
      denied: 0,
      autoAllowed: 0,
      autoAllowedHighRisk: 0,
      avgDecisionSeconds: null,
      byTool: [],
      predicted: {
        ifAutoAllowAll: { autoAllowed: 0, autoAllowedHighRisk: 0 },
        ifSafeOnly: { autoAllowed: 0, stillAsk: 0 }
      },
      generatedAt: '2026-12-28T10:00:00Z'
    }
  });
  apiMocks.setPermissionSettings.mockImplementation((body: AgentPermissionSettingsBody) => {
    if (!body.autoAllowAll) {
      return Promise.resolve({
        ok: true,
        settings: {
          autoAllowAll: false,
          autoAllowHighRisk: body.autoAllowHighRisk !== false,
          trustUntil: null,
          trustRemainingSeconds: null,
          trustExpired: false,
          lastReceipt: null
        }
      });
    }
    const ttl = typeof body.ttlMinutes === 'number' ? body.ttlMinutes : 0;
    const trustUntil = ttl > 0 ? new Date(Date.now() + ttl * 60000).toISOString() : null;
    return Promise.resolve({
      ok: true,
      settings: {
        autoAllowAll: true,
        autoAllowHighRisk: body.autoAllowHighRisk !== false,
        trustUntil,
        trustRemainingSeconds: ttl > 0 ? ttl * 60 : null,
        trustExpired: false,
        lastReceipt: null
      }
    });
  });
  apiMocks.getAgentSessionAudit.mockResolvedValue({
    ok: true,
    entries: [],
    nextCursor: '',
    chain: { ok: true, count: 0, brokenAt: 0 }
  });
  apiMocks.listAgentSessionWorkers.mockResolvedValue({
    ok: true,
    sessionId: 'sess-1',
    runs: [],
    workers: [],
    gates: [],
    summary: { total: 0, active: 0, waiting: 0, review: 0, failed: 0, done: 0 }
  });
  apiMocks.listAgentSessionFiles.mockResolvedValue({
    ok: true,
    sessionId: 'sess-1',
    path: '',
    entries: [],
    truncated: false
  });
  apiMocks.readAgentSessionFile.mockResolvedValue({
    ok: true,
    sessionId: 'sess-1',
    file: { path: 'README.md', content: '# hi', size: 4, hash: 'hash-1', language: 'markdown' }
  });
  apiMocks.writeAgentSessionFile.mockResolvedValue({
    ok: true,
    sessionId: 'sess-1',
    file: { path: 'README.md', size: 6, hash: 'hash-2' }
  });
  apiMocks.getAgentSessionCommands.mockResolvedValue({
    ok: true,
    sessionId: 'sess-1',
    source: 'none',
    configFile: 'orca.yaml',
    commands: [],
    errors: [],
    errorMessage: ''
  });
  apiMocks.listAgentSessionTerminals.mockResolvedValue({ ok: true, terminals: [] });
  apiMocks.startAgentSessionTerminal.mockResolvedValue({
    ok: true,
    terminal: { id: 'term-1', alive: false, cols: 100, rows: 30 },
    terminals: []
  });
  apiMocks.getAgentSessionContext.mockResolvedValue({
    ok: true,
    context: {
      estimatedTokens: 4000,
      budgetTokens: 16000,
      usageRatio: 0.25,
      source: 'estimate',
      lastTurn: null,
      eventCount: 12,
      scannedEvents: 12
    }
  });
  apiMocks.quickAskAgentSession.mockResolvedValue({
    ok: true,
    answer: '当前进展：正在修复登录回跳',
    model: 'claude-sonnet',
    provider: 'anthropic',
    tokensIn: 320,
    tokensOut: 48,
    durationMs: 850,
    pack: { estimatedTokens: 280, eventCount: 12 }
  });
  apiMocks.buildAgentSessionHandoff.mockResolvedValue({
    ok: true,
    handoff: {
      text: '## 原请求\n修复登录回跳\n\n## 最近轮次\n助手（#2）：已完成\n\n## 关键工具结果\n（无）',
      estimatedTokens: 120,
      budgetTokens: 16000,
      included: { userMessages: 1, assistantMessages: 1, toolResults: 0 },
      omitted: { userMessages: 0, assistantMessages: 0, toolResults: 0 },
      sourceSeq: { from: 1, to: 2 }
    }
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('MainSessionView', () => {
  it('挂载时并行加载 agents 与 sessions，显示 loading 并自动选中首个会话', async () => {
    const agentsDeferred = deferred<AgentSessionAgentsResponse>();
    const sessionsDeferred = deferred<{ ok: boolean; sessions: AgentSessionSummary[] }>();
    apiMocks.listAgentSessionAgents.mockReturnValue(agentsDeferred.promise);
    apiMocks.listAgentSessions.mockReturnValue(sessionsDeferred.promise);

    render(<MainSessionView workspaces={workspaces} />);

    expect(apiMocks.listAgentSessionAgents).toHaveBeenCalledTimes(1);
    expect(apiMocks.listAgentSessions).toHaveBeenCalledWith({ includeArchived: true });
    expect(screen.getByTestId('main-session-loading')).toHaveTextContent('正在加载主会话');

    agentsDeferred.resolve({ ok: true, agents: baseAgents, defaultAgentKind: 'claude' });
    sessionsDeferred.resolve({ ok: true, sessions: [makeSession()] });

    await screen.findByTestId('main-session-view');
    await waitFor(() => expect(apiMocks.getAgentSessionEvents).toHaveBeenCalledWith('sess-1', 0));
    expect(screen.getByTestId('main-session-item-sess-1')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('main-session-status')).toHaveTextContent('空闲');
  });

  it('会话列表首次加载失败时显示中文错误并支持重试', async () => {
    apiMocks.listAgentSessions.mockReset();
    apiMocks.listAgentSessions
      .mockRejectedValueOnce(new Error('HTTP 500'))
      .mockResolvedValueOnce({ ok: true, sessions: [makeSession()] });

    render(<MainSessionView workspaces={workspaces} />);

    const error = await screen.findByTestId('main-session-load-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('主会话列表加载失败');
    expect(error).not.toHaveTextContent('HTTP 500');

    fireEvent.click(screen.getByTestId('main-session-retry'));

    await screen.findByTestId('main-session-view');
    expect(apiMocks.listAgentSessions).toHaveBeenCalledTimes(2);
    expect(apiMocks.listAgentSessionAgents).toHaveBeenCalledTimes(2);
  });

  it('Agent 检测失败不阻断已有会话，并能单独重试', async () => {
    apiMocks.listAgentSessionAgents.mockReset();
    apiMocks.listAgentSessionAgents
      .mockRejectedValueOnce({ code: 'AGENT_SCAN_FAILED' })
      .mockResolvedValueOnce({ ok: true, agents: baseAgents, defaultAgentKind: 'claude' });

    render(<MainSessionView workspaces={workspaces} />);

    await screen.findByTestId('main-session-view');
    const banner = await screen.findByTestId('main-session-agents-error');
    expect(banner).toHaveAttribute('role', 'alert');
    expect(banner).toHaveTextContent('加载本机 Agent 失败，请重试');
    expect(banner).toHaveTextContent('AGENT_SCAN_FAILED');

    fireEvent.click(screen.getByTestId('main-session-agents-retry'));

    await waitFor(() =>
      expect(screen.queryByTestId('main-session-agents-error')).not.toBeInTheDocument()
    );
    expect(apiMocks.listAgentSessionAgents).toHaveBeenLastCalledWith(true);
  });

  it('无会话时进入 Onboarding；工作区为空时给出中文引导并禁用创建', async () => {
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [] });

    render(<MainSessionView workspaces={[]} />);

    await screen.findByTestId('main-session-onboarding');
    expect(screen.getByTestId('main-session-workspace-empty')).toHaveTextContent(
      '请先在侧栏或「主机/工作区/多仓」添加工作区'
    );
    expect(screen.getByTestId('main-session-workspace')).toBeDisabled();
    expect(screen.getByTestId('main-session-create')).toBeDisabled();
  });

  it('全部 Agent 不可用时展示安装登录引导并禁用创建', async () => {
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [] });
    mockAgents(
      [
        {
          id: 'claude',
          name: 'Claude Code',
          found: false,
          available: false,
          reason: '未安装 Claude Code CLI'
        },
        {
          id: 'codex',
          name: 'Codex CLI',
          found: true,
          available: false,
          reason: '尚未登录 Codex CLI'
        }
      ],
      ''
    );

    render(<MainSessionView workspaces={workspaces} />);

    await screen.findByTestId('main-session-onboarding');
    expect(screen.getByTestId('main-session-agent-claude')).toBeDisabled();
    expect(screen.getByTestId('main-session-agent-claude')).toHaveTextContent('未安装');
    expect(screen.getByTestId('main-session-agent-codex')).toBeDisabled();
    expect(screen.getByTestId('main-session-agent-codex')).toHaveTextContent('不可用');
    expect(screen.getByTestId('main-session-no-agents')).toHaveTextContent(
      '请先安装并登录 Claude Code 或 Codex CLI'
    );
    expect(screen.getByTestId('main-session-create')).toBeDisabled();
  });

  it('创建会话提交正确 payload，显示 busy，成功后自动选中并拉取事件', async () => {
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [] });
    mockAgents([
      ...baseAgents.slice(0, 1),
      {
        id: 'codex',
        name: 'Codex CLI',
        found: true,
        available: true,
        supportedEfforts: ['low', 'high']
      }
    ]);
    const created = makeSession({
      id: 'created-1',
      workspaceId: 'ws-2',
      workspaceName: 'Beta',
      title: '实现主会话',
      agentKind: 'codex',
      agentName: 'Codex CLI',
      model: 'gpt-5',
      effort: 'high',
      permissionMode: 'auto',
      status: 'starting'
    });
    const createDeferred = deferred<{ ok: boolean; session: AgentSessionSummary }>();
    apiMocks.createAgentSession.mockReturnValue(createDeferred.promise);
    apiMocks.getAgentSessionEvents.mockResolvedValue(eventsResponse(created));

    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-onboarding');

    fireEvent.change(screen.getByTestId('main-session-workspace'), {
      target: { value: 'ws-2' }
    });
    fireEvent.click(screen.getByTestId('main-session-agent-codex'));
    fireEvent.change(screen.getByTestId('main-session-title'), {
      target: { value: '实现主会话' }
    });
    fireEvent.change(screen.getByTestId('main-session-model'), {
      target: { value: 'gpt-5' }
    });
    fireEvent.change(screen.getByTestId('main-session-effort'), {
      target: { value: 'high' }
    });
    fireEvent.change(screen.getByTestId('main-session-permission'), {
      target: { value: 'auto' }
    });

    const createButton = screen.getByTestId('main-session-create');
    expect(createButton).toBeEnabled();
    fireEvent.click(createButton);

    expect(apiMocks.createAgentSession).toHaveBeenCalledWith({
      workspaceId: 'ws-2',
      agentKind: 'codex',
      title: '实现主会话',
      model: 'gpt-5',
      effort: 'high',
      permissionMode: 'auto'
    });
    expect(createButton).toBeDisabled();
    expect(createButton).toHaveTextContent('创建中…');
    expect(createButton).toHaveAttribute('aria-busy', 'true');

    createDeferred.resolve({ ok: true, session: created });

    await screen.findByTestId('main-session-view');
    await waitFor(() =>
      expect(apiMocks.getAgentSessionEvents).toHaveBeenCalledWith('created-1', 0)
    );
    expect(screen.queryByTestId('main-session-onboarding')).not.toBeInTheDocument();
    expect(screen.getByTestId('main-session-item-created-1')).toHaveAttribute(
      'aria-current',
      'true'
    );
    expect(screen.getByTestId('main-session-status')).toHaveTextContent('启动中');
    expect(await screen.findByText('正在启动 Agent 会话…')).toBeInTheDocument();
    expect(
      screen.getByText('向主 Agent 描述你的目标，它会直接修改代码、运行测试，也可以帮你派 Worker。')
    ).toBeInTheDocument();
  });

  it('创建失败时显示中文错误、恢复按钮并保留表单内容', async () => {
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [] });
    const createDeferred = deferred<{ ok: boolean; session: AgentSessionSummary }>();
    apiMocks.createAgentSession.mockReturnValue(createDeferred.promise);

    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-onboarding');
    fireEvent.change(screen.getByTestId('main-session-title'), {
      target: { value: '不要丢失的标题' }
    });
    fireEvent.click(screen.getByTestId('main-session-create'));

    expect(screen.getByTestId('main-session-create')).toBeDisabled();
    createDeferred.reject(new Error('backend unavailable'));

    const error = await screen.findByTestId('main-session-create-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('创建会话失败，请重试');
    expect(error).not.toHaveTextContent('backend unavailable');
    expect(screen.getByTestId('main-session-title')).toHaveValue('不要丢失的标题');
    expect(screen.getByTestId('main-session-create')).toBeEnabled();
  });

  it('按 seq 渲染用户、助手、工具及结果、审批、完成、错误、退出事件并忽略未知事件', async () => {
    const exitedSession = makeSession({ status: 'exited', lastSeq: 11 });
    const events: AgentEvent[] = [
      makeEvent(1, 'user_message', { text: '修复登录\n保留输入' }),
      makeEvent(2, 'assistant_text', { text: '**完成** 与 `pnpm test`' }),
      makeEvent(3, 'tool_use', {
        toolUseId: 'tool-1',
        name: 'Bash',
        input: { command: 'pnpm test\n--watch' }
      }),
      makeEvent(4, 'tool_result', {
        toolUseId: 'tool-1',
        content: 'ok\nPASS',
        isError: false
      }),
      makeEvent(5, 'tool_use', {
        toolUseId: 'tool-2',
        name: 'Edit',
        input: { file_path: 'web/src/App.tsx' }
      }),
      makeEvent(6, 'tool_result', {
        toolUseId: 'tool-2',
        content: '写入失败',
        isError: true
      }),
      makeEvent(7, 'permission_request', {
        requestId: 'perm-1',
        toolName: 'Edit',
        input: { file_path: 'web/src/App.tsx' },
        description: '修改入口文件'
      }),
      makeEvent(8, 'turn_complete', { durationMs: 1200, costUsd: 0.08 }),
      makeEvent(9, 'error', {
        message: '启动失败\n    at Object.run (/tmp/bridge.js:9:1)',
        code: 'start_failed'
      }),
      makeEvent(10, 'exited', { code: 1, signal: 'SIGTERM' }),
      makeEvent(11, 'unknown_event', { ignored: true })
    ];
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [exitedSession] });
    apiMocks.getAgentSessionEvents.mockResolvedValue(eventsResponse(exitedSession, events));
    const onOpenLegacyRun = vi.fn();

    render(<MainSessionView workspaces={workspaces} onOpenLegacyRun={onOpenLegacyRun} />);

    const thread = await screen.findByTestId('main-session-thread');
    expect(thread).toHaveAttribute('role', 'log');
    expect(thread).toHaveAttribute('aria-live', 'polite');
    await waitFor(() => expect(screen.getByTestId('main-event-user-1')).toBeInTheDocument());

    expect(screen.getByTestId('main-event-user-1')).toHaveTextContent('修复登录');
    const assistant = screen.getByTestId('main-event-assistant-2');
    expect(within(assistant).getByText('完成').tagName).toBe('STRONG');
    expect(within(assistant).getByText('pnpm test').tagName).toBe('CODE');

    const bashTool = screen.getByTestId('main-event-tool-3');
    expect(bashTool).toHaveTextContent('Bash');
    expect(bashTool).toHaveTextContent('pnpm test');
    expect(screen.getByTestId('main-event-tool-result-4')).toHaveTextContent('PASS');
    expect(screen.getByTestId('main-event-tool-5')).toHaveTextContent('web/src/App.tsx');
    expect(screen.getByTestId('main-event-tool-result-6')).toHaveClass('is-error');
    expect(screen.getByTestId('main-event-tool-result-6')).toHaveTextContent('写入失败');

    const permissionCard = screen.getByTestId('permission-card-perm-1');
    expect(permissionCard).toHaveAttribute('role', 'group');
    expect(permissionCard).toHaveTextContent('需要你确认');
    expect(permissionCard).toHaveTextContent('修改入口文件');
    expect(screen.getByTestId('permission-allow-perm-1')).toBeEnabled();
    expect(screen.getByTestId('permission-allow-always-perm-1')).toBeEnabled();
    expect(screen.getByTestId('permission-deny-perm-1')).toBeEnabled();

    const complete = screen.getByTestId('main-event-complete-8');
    expect(complete).toHaveTextContent('本轮完成');
    expect(complete).toHaveTextContent('1.2s');
    expect(complete).toHaveTextContent('$0.08');

    const errorCard = screen.getByTestId('main-event-error-9');
    expect(errorCard).toHaveAttribute('role', 'alert');
    expect(errorCard).toHaveTextContent('启动失败');
    expect(errorCard).toHaveTextContent('start_failed');
    expect(errorCard).not.toHaveTextContent('Object.run');

    const exited = screen.getByTestId('main-event-exited-10');
    expect(exited).toHaveTextContent('Agent 进程已退出');
    expect(exited).toHaveTextContent('退出码 1');
    expect(screen.queryByText('unknown_event')).not.toBeInTheDocument();
    expect(screen.getByTestId('main-session-status')).toHaveTextContent('已退出');
    expect(screen.getByTestId('main-session-resume')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('main-session-legacy'));
    expect(onOpenLegacyRun).toHaveBeenCalledTimes(1);
  });

  it('收到 permission_resolved 后审批卡变为轻量状态行', async () => {
    const session = makeSession({ status: 'waiting_permission', lastSeq: 2 });
    const events = [
      makeEvent(1, 'permission_request', {
        requestId: 'perm-server',
        toolName: 'Bash',
        input: { command: 'pnpm build' }
      }),
      makeEvent(2, 'permission_resolved', {
        requestId: 'perm-server',
        decision: 'allow_always'
      })
    ];
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [session] });
    apiMocks.getAgentSessionEvents.mockResolvedValue(eventsResponse(session, events));

    render(<MainSessionView workspaces={workspaces} />);

    const card = await screen.findByTestId('permission-card-perm-server');
    expect(card).toHaveAttribute('data-resolved', 'true');
    expect(card).toHaveTextContent('已始终允许');
    expect(screen.queryByTestId('permission-allow-perm-server')).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /需要你确认/ })).not.toBeInTheDocument();
  });

  it('多个待审批请求可分别允许、始终允许、拒绝；处理中防重复，失败可重试', async () => {
    const session = makeSession({ status: 'waiting_permission', lastSeq: 3 });
    const events = [
      makeEvent(1, 'permission_request', {
        requestId: 'p-allow',
        toolName: 'Bash',
        input: { command: 'pnpm test' }
      }),
      makeEvent(2, 'permission_request', {
        requestId: 'p-always',
        toolName: 'Read',
        input: { file_path: 'README.md' }
      }),
      makeEvent(3, 'permission_request', {
        requestId: 'p-deny',
        toolName: 'Write',
        input: { file_path: 'secret.ts' }
      })
    ];
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [session] });
    apiMocks.getAgentSessionEvents.mockResolvedValue(eventsResponse(session, events));

    const allowDeferred = deferred<{ ok: boolean; session: AgentSessionSummary }>();
    let denyAttempts = 0;
    apiMocks.respondAgentSessionPermission.mockImplementation((_id, requestId) => {
      if (requestId === 'p-allow') return allowDeferred.promise;
      if (requestId === 'p-deny') {
        denyAttempts += 1;
        if (denyAttempts === 1) return Promise.reject(new Error('网络失败'));
      }
      return Promise.resolve({ ok: true, session });
    });

    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('permission-card-p-allow');
    await screen.findByTestId('permission-card-p-always');
    await screen.findByTestId('permission-card-p-deny');

    const allowButton = screen.getByTestId('permission-allow-p-allow');
    fireEvent.click(allowButton);
    expect(allowButton).toBeDisabled();
    expect(allowButton).toHaveTextContent('提交中…');
    expect(allowButton).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(allowButton);
    expect(apiMocks.respondAgentSessionPermission).toHaveBeenCalledTimes(1);
    expect(apiMocks.respondAgentSessionPermission).toHaveBeenCalledWith('sess-1', 'p-allow', {
      decision: 'allow'
    });
    allowDeferred.resolve({ ok: true, session });
    await waitFor(() =>
      expect(screen.getByTestId('permission-card-p-allow')).toHaveAttribute('data-resolved', 'true')
    );
    expect(screen.getByTestId('permission-card-p-allow')).toHaveTextContent('已允许');

    fireEvent.click(screen.getByTestId('permission-allow-always-p-always'));
    await waitFor(() =>
      expect(screen.getByTestId('permission-card-p-always')).toHaveAttribute(
        'data-resolved',
        'true'
      )
    );
    expect(screen.getByTestId('permission-card-p-always')).toHaveTextContent('已始终允许');
    expect(apiMocks.respondAgentSessionPermission).toHaveBeenCalledWith('sess-1', 'p-always', {
      decision: 'allow_always'
    });

    fireEvent.click(screen.getByTestId('permission-deny-p-deny'));
    const denyError = await screen.findByTestId('permission-error-p-deny');
    expect(denyError).toHaveAttribute('role', 'alert');
    expect(denyError).toHaveTextContent('审批提交失败，请重试');
    expect(screen.getByTestId('permission-deny-p-deny')).toBeEnabled();

    fireEvent.click(screen.getByTestId('permission-retry-p-deny'));
    await waitFor(() =>
      expect(screen.getByTestId('permission-card-p-deny')).toHaveAttribute('data-resolved', 'true')
    );
    expect(screen.getByTestId('permission-card-p-deny')).toHaveTextContent('已拒绝');
    expect(apiMocks.respondAgentSessionPermission).toHaveBeenCalledWith('sess-1', 'p-deny', {
      decision: 'deny'
    });
    expect(denyAttempts).toBe(2);
  });

  it('运行中发送默认 queue，勾选打断后发送 interrupt；Shift+Enter 不发送；打断请求防重复', async () => {
    const runningSession = makeSession({ status: 'running', queuedCount: 2, lastSeq: 0 });
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [runningSession] });
    apiMocks.getAgentSessionEvents.mockResolvedValue(eventsResponse(runningSession));
    apiMocks.sendAgentSessionMessage.mockResolvedValue({
      ok: true,
      accepted: true,
      session: runningSession,
      event: makeEvent(1, 'user_message', { text: '继续修复', queued: true })
    });
    const interruptDeferred = deferred<{ ok: boolean; session: AgentSessionSummary }>();
    apiMocks.interruptAgentSession.mockReturnValue(interruptDeferred.promise);

    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    await screen.findByTestId('main-session-thread');

    expect(screen.getByText(/已排队，等待当前回合结束/)).toBeInTheDocument();
    const composer = screen.getByTestId('main-session-composer');
    expect(composer).toHaveTextContent('权限：自动接受文件编辑');
    expect(composer).toHaveTextContent('sonnet');
    expect(composer).toHaveTextContent('medium');
    expect(screen.getByTestId('main-session-composer-send')).toBeDisabled();
    expect(screen.getByTestId('main-session-composer-input')).toBeEnabled();

    const input = screen.getByTestId('main-session-composer-input');
    fireEvent.change(input, { target: { value: '继续修复' } });
    expect(screen.getByTestId('main-session-composer-send')).toBeEnabled();
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(apiMocks.sendAgentSessionMessage).not.toHaveBeenCalled();
    expect(input).toHaveValue('继续修复');

    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(apiMocks.sendAgentSessionMessage).toHaveBeenCalledWith(
        'sess-1',
        expect.objectContaining({
          text: '继续修复',
          mode: 'queue',
          requestId: expect.any(String)
        })
      )
    );
    await waitFor(() => expect(input).toHaveValue(''));

    fireEvent.change(input, { target: { value: '先打断再修复' } });
    fireEvent.click(screen.getByTestId('main-session-mode-interrupt'));
    expect(screen.getByTestId('main-session-mode-interrupt')).toBeChecked();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(apiMocks.sendAgentSessionMessage).toHaveBeenLastCalledWith(
        'sess-1',
        expect.objectContaining({
          text: '先打断再修复',
          mode: 'interrupt',
          requestId: expect.any(String)
        })
      )
    );

    const interruptButton = screen.getByTestId('main-session-interrupt');
    fireEvent.click(interruptButton);
    expect(interruptButton).toBeDisabled();
    expect(interruptButton).toHaveTextContent('打断中…');
    fireEvent.click(interruptButton);
    expect(apiMocks.interruptAgentSession).toHaveBeenCalledTimes(1);
    interruptDeferred.resolve({ ok: true, session: makeSession({ status: 'idle' }) });

    await waitFor(() =>
      expect(screen.getByTestId('main-session-status')).toHaveTextContent('空闲')
    );
    expect(screen.queryByTestId('main-session-interrupt')).not.toBeInTheDocument();
  });

  it('空闲发送使用 immediate；发送中禁用，失败保留文本并可重试', async () => {
    const idleSession = makeSession({ status: 'idle' });
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [idleSession] });
    apiMocks.getAgentSessionEvents.mockResolvedValue(eventsResponse(idleSession));
    const sendDeferred = deferred<{ ok: boolean; session: AgentSessionSummary }>();
    apiMocks.sendAgentSessionMessage.mockReset();
    apiMocks.sendAgentSessionMessage
      .mockReturnValueOnce(sendDeferred.promise)
      .mockResolvedValueOnce({ ok: true, accepted: true, session: idleSession });

    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    expect(
      await screen.findByText(
        '向主 Agent 描述你的目标，它会直接修改代码、运行测试，也可以帮你派 Worker。'
      )
    ).toBeInTheDocument();

    const input = screen.getByTestId('main-session-composer-input');
    const sendButton = screen.getByTestId('main-session-composer-send');
    fireEvent.change(input, { target: { value: '请直接开始' } });
    fireEvent.click(sendButton);

    expect(sendButton).toBeDisabled();
    expect(sendButton).toHaveTextContent('发送中…');
    expect(sendButton).toHaveAttribute('aria-busy', 'true');
    expect(input).toBeDisabled();
    expect(apiMocks.sendAgentSessionMessage.mock.calls[0][1]).toMatchObject({
      text: '请直接开始',
      mode: 'immediate',
      requestId: expect.any(String)
    });

    sendDeferred.reject(new Error('网络异常'));
    const error = await screen.findByTestId('main-session-composer-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('网络异常');
    expect(input).toBeEnabled();
    expect(input).toHaveValue('请直接开始');
    expect(sendButton).toBeEnabled();

    fireEvent.click(screen.getByTestId('main-session-composer-retry'));
    await waitFor(() => expect(input).toHaveValue(''));
    expect(apiMocks.sendAgentSessionMessage).toHaveBeenCalledTimes(2);
  });

  it('activity store 外部切换：存在则切换且不循环，不存在则不切换', async () => {
    vi.useFakeTimers();
    const firstSession = makeSession({ id: 'sess-1', title: '第一会话' });
    const secondSession = makeSession({ id: 'sess-2', title: '第二会话' });
    apiMocks.listAgentSessions.mockResolvedValue({
      ok: true,
      sessions: [firstSession, secondSession]
    });
    apiMocks.getAgentSessionEvents.mockImplementation((sessionId: string, since: number) => {
      const session = sessionId === 'sess-2' ? secondSession : firstSession;
      return Promise.resolve(eventsResponse(session, [], since));
    });

    render(<MainSessionView workspaces={workspaces} />);
    await flushMicrotasks(10);
    expect(screen.getByTestId('main-session-item-sess-1')).toHaveAttribute('aria-current', 'true');

    await act(async () => {
      useMainSessionActivityStore.getState().setSelectedSessionId('sess-2');
      await Promise.resolve();
    });
    await flushMicrotasks(8);

    expect(screen.getByTestId('main-session-item-sess-2')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('main-session-item-sess-1')).not.toHaveAttribute(
      'aria-current',
      'true'
    );
    expect(apiMocks.getAgentSessionEvents).toHaveBeenLastCalledWith('sess-2', 0);
    expect(
      apiMocks.getAgentSessionEvents.mock.calls.filter((call) => call[0] === 'sess-2')
    ).toHaveLength(1);
    expect(useMainSessionActivityStore.getState().selectedSessionId).toBe('sess-2');

    await act(async () => {
      useMainSessionActivityStore.getState().setSelectedSessionId('sess-missing');
      await Promise.resolve();
    });
    await flushMicrotasks(8);

    expect(screen.getByTestId('main-session-item-sess-2')).toHaveAttribute('aria-current', 'true');
    expect(
      apiMocks.getAgentSessionEvents.mock.calls.filter((call) => call[0] === 'sess-missing')
    ).toHaveLength(0);
    expect(
      apiMocks.getAgentSessionEvents.mock.calls.filter((call) => call[0] === 'sess-2')
    ).toHaveLength(1);

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    await flushMicrotasks(4);
    expect(
      apiMocks.getAgentSessionEvents.mock.calls.filter((call) => call[0] === 'sess-2')
    ).toHaveLength(2);
  });

  it('用户点击切换会话不回弹，快速连续切换停留在最后点击目标', async () => {
    const firstSession = makeSession({ id: 'sess-1', title: '第一会话' });
    const secondSession = makeSession({ id: 'sess-2', title: '第二会话' });
    const thirdSession = makeSession({ id: 'sess-3', title: '第三会话' });
    apiMocks.listAgentSessions.mockResolvedValue({
      ok: true,
      sessions: [firstSession, secondSession, thirdSession]
    });
    apiMocks.getAgentSessionEvents.mockImplementation((sessionId: string, since: number) => {
      const session =
        [firstSession, secondSession, thirdSession].find((item) => item.id === sessionId) ||
        firstSession;
      return Promise.resolve(eventsResponse(session, [], since));
    });

    render(<MainSessionView workspaces={workspaces} />);
    await flushMicrotasks(10);
    expect(screen.getByTestId('main-session-item-sess-1')).toHaveAttribute('aria-current', 'true');

    fireEvent.click(screen.getByTestId('main-session-item-sess-2'));
    await flushMicrotasks(8);

    expect(screen.getByTestId('main-session-item-sess-2')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('main-session-item-sess-1')).not.toHaveAttribute(
      'aria-current',
      'true'
    );
    expect(apiMocks.getAgentSessionEvents).toHaveBeenLastCalledWith('sess-2', 0);
    expect(
      apiMocks.getAgentSessionEvents.mock.calls.filter((call) => call[0] === 'sess-2')
    ).toHaveLength(1);

    fireEvent.click(screen.getByTestId('main-session-item-sess-1'));
    fireEvent.click(screen.getByTestId('main-session-item-sess-3'));
    await flushMicrotasks(8);

    expect(screen.getByTestId('main-session-item-sess-3')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('main-session-item-sess-1')).not.toHaveAttribute(
      'aria-current',
      'true'
    );
    expect(screen.getByTestId('main-session-item-sess-2')).not.toHaveAttribute(
      'aria-current',
      'true'
    );
    expect(apiMocks.getAgentSessionEvents).toHaveBeenLastCalledWith('sess-3', 0);
    expect(
      apiMocks.getAgentSessionEvents.mock.calls.filter((call) => call[0] === 'sess-3')
    ).toHaveLength(1);
  });

  it('增量轮询使用 since=lastSeq，去重排序并恢复上次选中；切换/卸载后清理定时器', async () => {
    vi.useFakeTimers();
    window.localStorage.setItem('agent-office.main-session.selected', 'sess-2');
    const firstSession = makeSession({ id: 'sess-1', title: '第一会话', lastSeq: 1 });
    const secondSession = makeSession({ id: 'sess-2', title: '第二会话', lastSeq: 2 });
    apiMocks.listAgentSessions.mockResolvedValue({
      ok: true,
      sessions: [firstSession, secondSession]
    });
    apiMocks.getAgentSessionEvents.mockImplementation((sessionId: string, since: number) => {
      if (sessionId === 'sess-2' && since === 0) {
        return Promise.resolve(
          eventsResponse(
            secondSession,
            [
              makeEvent(2, 'assistant_text', { text: '第二条' }),
              makeEvent(1, 'user_message', { text: '第一条' })
            ],
            2
          )
        );
      }
      if (sessionId === 'sess-2' && since === 2) {
        return Promise.resolve(
          eventsResponse(
            secondSession,
            [
              makeEvent(2, 'assistant_text', { text: '第二条-重复' }),
              makeEvent(3, 'assistant_text', { text: '第三条' })
            ],
            3
          )
        );
      }
      if (sessionId === 'sess-1') {
        return Promise.resolve(eventsResponse(firstSession, [], 1));
      }
      return Promise.resolve(eventsResponse(secondSession, [], since));
    });

    const view = render(<MainSessionView workspaces={workspaces} />);
    await flushMicrotasks(10);

    expect(screen.getByTestId('main-session-item-sess-2')).toHaveAttribute('aria-current', 'true');
    expect(apiMocks.getAgentSessionEvents).toHaveBeenNthCalledWith(1, 'sess-2', 0);
    expect(screen.getByTestId('main-event-user-1')).toBeInTheDocument();
    expect(screen.getByTestId('main-event-assistant-2')).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
      await Promise.resolve();
    });
    await flushMicrotasks(6);

    expect(apiMocks.getAgentSessionEvents).toHaveBeenNthCalledWith(2, 'sess-2', 2);
    expect(screen.getAllByTestId('main-event-assistant-2')).toHaveLength(1);
    const firstEvent = screen.getByTestId('main-event-user-1');
    const thirdEvent = screen.getByTestId('main-event-assistant-3');
    expect(
      firstEvent.compareDocumentPosition(thirdEvent) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    fireEvent.click(screen.getByTestId('main-session-item-sess-1'));
    await flushMicrotasks(8);
    expect(apiMocks.getAgentSessionEvents).toHaveBeenLastCalledWith('sess-1', 0);

    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });
    await flushMicrotasks(4);
    expect(
      apiMocks.getAgentSessionEvents.mock.calls.filter((call) => call[0] === 'sess-2')
    ).toHaveLength(2);

    const callCountBeforeUnmount = apiMocks.getAgentSessionEvents.mock.calls.length;
    view.unmount();
    await act(async () => {
      vi.advanceTimersByTime(3000);
      await Promise.resolve();
    });
    expect(apiMocks.getAgentSessionEvents).toHaveBeenCalledTimes(callCountBeforeUnmount);
  });

  it('active=false 暂停轮询，不重叠请求；恢复可见和卸载后正确收口', async () => {
    vi.useFakeTimers();
    const session = makeSession({ lastSeq: 1 });
    const pollDeferred = deferred<ReturnType<typeof eventsResponse>>();
    apiMocks.getAgentSessionEvents.mockImplementation((_sessionId: string, since: number) => {
      if (since === 0) {
        return Promise.resolve(
          eventsResponse(session, [makeEvent(1, 'user_message', { text: '初始' })], 1)
        );
      }
      if (since === 1) {
        return pollDeferred.promise;
      }
      return Promise.resolve(
        eventsResponse(session, [makeEvent(3, 'assistant_text', { text: '轮询后' })], 3)
      );
    });

    const view = render(<MainSessionView workspaces={workspaces} active={false} />);
    await flushMicrotasks(10);
    expect(apiMocks.getAgentSessionEvents).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(2500);
      await Promise.resolve();
    });
    await flushMicrotasks(4);
    expect(apiMocks.getAgentSessionEvents).toHaveBeenCalledTimes(1);

    view.rerender(<MainSessionView workspaces={workspaces} active />);
    await flushMicrotasks(4);
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    await flushMicrotasks(4);
    expect(apiMocks.getAgentSessionEvents).toHaveBeenNthCalledWith(2, 'sess-1', 1);

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    await flushMicrotasks(2);
    expect(apiMocks.getAgentSessionEvents).toHaveBeenCalledTimes(2);

    pollDeferred.resolve(
      eventsResponse(session, [makeEvent(2, 'assistant_text', { text: '增量' })], 2)
    );
    await flushMicrotasks(6);
    expect(screen.getByTestId('main-event-assistant-2')).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    await flushMicrotasks(4);
    expect(apiMocks.getAgentSessionEvents).toHaveBeenNthCalledWith(3, 'sess-1', 2);

    const count = apiMocks.getAgentSessionEvents.mock.calls.length;
    view.unmount();
    await act(async () => {
      vi.advanceTimersByTime(4000);
      await Promise.resolve();
    });
    expect(apiMocks.getAgentSessionEvents).toHaveBeenCalledTimes(count);
  });

  it('停止会话需二次确认，处理中防重复，失败显示可重试错误，成功进入已停止', async () => {
    const stopDeferred = deferred<{ ok: boolean; session: AgentSessionSummary }>();
    apiMocks.stopAgentSession.mockReset();
    apiMocks.stopAgentSession
      .mockReturnValueOnce(stopDeferred.promise)
      .mockResolvedValueOnce({ ok: true, session: makeSession({ status: 'stopped' }) });

    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    const stopButton = screen.getByTestId('main-session-stop');

    fireEvent.click(stopButton);
    expect(apiMocks.stopAgentSession).not.toHaveBeenCalled();
    expect(stopButton).toHaveTextContent('确认停止');

    fireEvent.click(stopButton);
    expect(stopButton).toBeDisabled();
    expect(stopButton).toHaveTextContent('停止中…');
    expect(stopButton).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(stopButton);
    expect(apiMocks.stopAgentSession).toHaveBeenCalledTimes(1);

    stopDeferred.reject(new Error('停止请求超时'));
    const headerError = await screen.findByTestId('main-session-error');
    expect(headerError).toHaveAttribute('role', 'alert');
    expect(headerError).toHaveTextContent('停止请求超时');
    expect(screen.getByTestId('main-session-error-retry')).toBeInTheDocument();
    expect(screen.getByTestId('main-session-error-close')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('main-session-error-retry'));
    await waitFor(() =>
      expect(screen.getByTestId('main-session-status')).toHaveTextContent('已停止')
    );
    expect(screen.getByTestId('main-session-stop')).toBeDisabled();
    expect(screen.getByTestId('main-session-stop')).toHaveTextContent('已停止');
    expect(screen.queryByTestId('main-session-error')).not.toBeInTheDocument();
    expect(apiMocks.stopAgentSession).toHaveBeenCalledTimes(2);
  });

  it('已退出/失败会话可恢复，显示 busy 并在成功后更新状态', async () => {
    const exited = makeSession({ status: 'exited' });
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [exited] });
    apiMocks.getAgentSessionEvents.mockResolvedValue(eventsResponse(exited));
    const resumeDeferred = deferred<{ ok: boolean; session: AgentSessionSummary }>();
    apiMocks.resumeAgentSession.mockReturnValue(resumeDeferred.promise);

    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-resume');
    const resumeButton = screen.getByTestId('main-session-resume');
    fireEvent.click(resumeButton);

    expect(apiMocks.resumeAgentSession).toHaveBeenCalledWith('sess-1');
    expect(resumeButton).toBeDisabled();
    expect(resumeButton).toHaveTextContent('恢复中…');

    resumeDeferred.resolve({ ok: true, session: makeSession({ status: 'starting' }) });
    await waitFor(() =>
      expect(screen.getByTestId('main-session-status')).toHaveTextContent('启动中')
    );
    expect(screen.queryByTestId('main-session-resume')).not.toBeInTheDocument();
  });

  it('改动面板加载 summary、stat、文件与 patch，支持刷新和关闭', async () => {
    const diff: AgentSessionDiff = {
      summary: '2 个文件已修改',
      stat: ' web/src/App.tsx | 2 +-',
      patch: 'diff --git a/web/src/App.tsx b/web/src/App.tsx',
      truncated: true,
      files: [{ path: 'web/src/App.tsx', status: 'M', additions: 2, deletions: 1 }]
    };
    const diffDeferred = deferred<{ ok: boolean; diff: AgentSessionDiff }>();
    apiMocks.getAgentSessionDiff.mockReset();
    apiMocks.getAgentSessionDiff
      .mockReturnValueOnce(diffDeferred.promise)
      .mockResolvedValueOnce({ ok: true, diff });

    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    fireEvent.click(screen.getByTestId('main-session-diff-toggle'));

    const panel = screen.getByTestId('main-session-diff-panel');
    expect(apiMocks.getAgentSessionDiff).toHaveBeenCalledWith('sess-1');
    expect(panel).toHaveTextContent('正在读取工作区改动…');

    diffDeferred.resolve({ ok: true, diff });
    await waitFor(() => expect(panel).toHaveTextContent('2 个文件已修改'));
    expect(screen.getByTestId('main-session-diff-stat')).toHaveTextContent('web/src/App.tsx');
    expect(panel).toHaveTextContent('web/src/App.tsx');
    expect(panel).toHaveTextContent('M +2 -1');
    expect(screen.getByTestId('main-session-diff-patch')).toHaveTextContent(
      'diff --git a/web/src/App.tsx'
    );
    expect(panel).toHaveTextContent('当前结果已截断');

    fireEvent.click(screen.getByTestId('main-session-diff-refresh'));
    await waitFor(() => expect(apiMocks.getAgentSessionDiff).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByTestId('main-session-diff-close'));
    expect(screen.queryByTestId('main-session-diff-panel')).not.toBeInTheDocument();
  });

  it('改动面板失败显示中文错误和重试，空 diff 显示暂无未提交改动', async () => {
    apiMocks.getAgentSessionDiff.mockReset();
    apiMocks.getAgentSessionDiff
      .mockRejectedValueOnce(new Error('git failed'))
      .mockResolvedValueOnce({ ok: true, diff: { files: [] } });

    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    fireEvent.click(screen.getByTestId('main-session-diff-toggle'));

    const error = await screen.findByTestId('main-session-diff-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('加载改动失败，请重试');
    expect(error).not.toHaveTextContent('git failed');

    fireEvent.click(screen.getByTestId('main-session-diff-retry'));
    const empty = await screen.findByTestId('main-session-diff-empty');
    expect(empty).toHaveTextContent('工作区暂无未提交改动');
  });

  it('重命名会话：菜单打开内联编辑，保存后更新头部标题', async () => {
    const renamed = makeSession({ id: 'sess-1', title: '新标题' });
    apiMocks.renameAgentSession.mockResolvedValue({ ok: true, session: renamed });
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    fireEvent.click(screen.getByTestId('main-session-item-menu-sess-1'));
    fireEvent.click(screen.getByTestId('main-session-rename-sess-1'));
    const input = await screen.findByTestId('main-session-rename-input-sess-1');
    fireEvent.change(input, { target: { value: '新标题' } });
    fireEvent.click(screen.getByTestId('main-session-rename-save-sess-1'));
    await waitFor(() =>
      expect(apiMocks.renameAgentSession).toHaveBeenCalledWith('sess-1', '新标题')
    );
    await waitFor(() =>
      expect(screen.getByTestId('main-session-view').querySelector('h1')).toHaveTextContent(
        '新标题'
      )
    );
  });

  it('归档当前会话后切到下一个活跃会话；已归档会话只读并可取消归档', async () => {
    const active = makeSession({ id: 'sess-1', title: '活跃会话' });
    const archived = makeSession({
      id: 'sess-2',
      title: '旧会话',
      archivedAt: '2026-12-18T09:00:00Z',
      updatedAt: '2026-12-18T08:00:00Z'
    });
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [active, archived] });
    apiMocks.archiveAgentSession.mockResolvedValue({
      ok: true,
      session: { ...active, archivedAt: '2026-12-19T00:00:00Z' }
    });
    apiMocks.unarchiveAgentSession.mockResolvedValue({
      ok: true,
      session: { ...archived, archivedAt: '' }
    });
    window.history.replaceState({}, '', '/?session=sess-2');
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    expect(screen.getByTestId('main-session-archived-badge')).toBeInTheDocument();
    expect(screen.getByTestId('main-session-archived-note')).toBeInTheDocument();
    expect(screen.queryByTestId('main-session-composer')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('main-session-unarchive'));
    await waitFor(() => expect(apiMocks.unarchiveAgentSession).toHaveBeenCalledWith('sess-2'));
    await waitFor(() =>
      expect(screen.queryByTestId('main-session-archived-badge')).not.toBeInTheDocument()
    );
    expect(screen.getByTestId('main-session-composer')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('main-session-item-menu-sess-1'));
    fireEvent.click(screen.getByTestId('main-session-archive-sess-1'));
    await waitFor(() => expect(apiMocks.archiveAgentSession).toHaveBeenCalledWith('sess-1'));
  });

  it('任务与活动抽屉：展示绑定 Run 与活动、打开任务板、新建 Run 传入会话绑定', async () => {
    const onOpenLegacyRun = vi.fn();
    const onCreateRun = vi.fn();
    apiMocks.getAgentSessionWork.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      runs: [
        {
          id: 'run-1',
          objective: '实现会话中心',
          status: 'running',
          taskCount: 2,
          activeCount: 1,
          reviewCount: 1,
          updatedAt: '2026-12-19T00:00:00Z'
        }
      ],
      activity: [
        {
          id: 'tool:1',
          kind: 'worker_tool',
          runId: 'run-1',
          taskId: 'task-1',
          dispatchId: 'disp-1',
          label: 'Bash',
          detail: 'echo hi',
          status: 'ok',
          at: '2026-12-19T00:00:00Z'
        }
      ],
      summary: { activeRuns: 1, activeWorkers: 1, waitingGates: 0, failedWorkers: 0 }
    });
    render(
      <MainSessionView
        workspaces={workspaces}
        onOpenLegacyRun={onOpenLegacyRun}
        onCreateRun={onCreateRun}
      />
    );
    await screen.findByTestId('main-session-view');
    const toggle = screen.getByTestId('main-session-work-toggle');
    await waitFor(() => expect(toggle).toHaveTextContent('任务与活动'));
    fireEvent.click(toggle);
    const panel = await screen.findByTestId('main-session-work-panel');
    expect(panel).toHaveTextContent('实现会话中心');
    expect(panel).toHaveTextContent('Bash');
    fireEvent.click(screen.getByTestId('main-session-work-open-run-run-1'));
    expect(onOpenLegacyRun).toHaveBeenCalledWith('run-1');
    fireEvent.click(screen.getByTestId('main-session-work-create-run'));
    expect(onCreateRun).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      mainSessionId: 'sess-1'
    });
  });

  it('历史事件超过一页时按 nextSeq 连续补齐，不跳过中间事件', async () => {
    const session = makeSession({ id: 'sess-1', lastSeq: 5 });
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [session] });
    apiMocks.getAgentSessionEvents.mockImplementation((_id: string, since: number) => {
      if (since === 0) {
        return Promise.resolve({
          ok: true,
          session,
          events: [
            makeEvent(1, 'user_message', { text: '一' }),
            makeEvent(2, 'assistant_text', { text: '二' }),
            makeEvent(3, 'assistant_text', { text: '三' })
          ],
          nextSeq: 3,
          latestSeq: 5,
          hasMore: true
        });
      }
      if (since === 3) {
        return Promise.resolve({
          ok: true,
          session,
          events: [
            makeEvent(4, 'assistant_text', { text: '四' }),
            makeEvent(5, 'assistant_text', { text: '五' })
          ],
          nextSeq: 5,
          latestSeq: 5,
          hasMore: false
        });
      }
      return Promise.resolve({
        ok: true,
        session,
        events: [],
        nextSeq: since,
        latestSeq: 5,
        hasMore: false
      });
    });
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    await waitFor(() => expect(apiMocks.getAgentSessionEvents).toHaveBeenCalledWith('sess-1', 3));
    expect(screen.getByTestId('main-event-user-1')).toBeInTheDocument();
    expect(screen.getByTestId('main-event-assistant-5')).toBeInTheDocument();
  });

  it('URL ?session= 优先恢复指定会话', async () => {
    const first = makeSession({ id: 'sess-1', title: '第一会话' });
    const second = makeSession({ id: 'sess-2', title: '第二会话' });
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [first, second] });
    window.history.replaceState({}, '', '/?session=sess-2');
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    expect(screen.getByTestId('main-session-item-sess-2')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('main-session-view').querySelector('h1')).toHaveTextContent(
      '第二会话'
    );
  });

  it('审批卡展示风险与作用域：高风险只能允许一次，中风险按所选范围提交', async () => {
    const session = makeSession({ status: 'waiting_permission', lastSeq: 4 });
    const events = [
      makeEvent(1, 'permission_request', {
        requestId: 'p-high',
        toolName: 'Bash',
        toolKey: 'Bash',
        input: { command: 'sudo rm -rf /tmp/x' },
        risk: 'high',
        allowedScopes: ['once'],
        resourceLabel: 'Bash · sudo rm -rf /tmp/x'
      }),
      makeEvent(2, 'permission_request', {
        requestId: 'p-medium',
        toolName: 'Edit',
        toolKey: 'Edit',
        input: { file_path: 'src/a.ts' },
        risk: 'medium',
        allowedScopes: ['once', 'session', 'project'],
        resourceLabel: 'Edit · src/a.ts'
      })
    ];
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [session] });
    apiMocks.getAgentSessionEvents.mockResolvedValue(eventsResponse(session, events));
    apiMocks.respondAgentSessionPermission.mockResolvedValue({ ok: true, session });
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('permission-card-p-high');
    expect(screen.getByTestId('permission-risk-p-high')).toHaveTextContent('高风险');
    expect(screen.getByTestId('permission-allow-always-p-high')).toBeDisabled();
    expect(screen.getByTestId('permission-risk-p-medium')).toHaveTextContent('中风险');
    const scopeSelect = screen.getByTestId('permission-scope-p-medium');
    fireEvent.change(scopeSelect, { target: { value: 'project' } });
    fireEvent.click(screen.getByTestId('permission-allow-always-p-medium'));
    await waitFor(() =>
      expect(apiMocks.respondAgentSessionPermission).toHaveBeenCalledWith('sess-1', 'p-medium', {
        decision: 'allow_always',
        scope: 'project'
      })
    );
  });

  it('头部权限与审计入口打开规则管理和审计面板', async () => {
    apiMocks.listPermissionRules.mockResolvedValue({
      ok: true,
      rules: [
        {
          id: 'rule-1',
          scope: 'session',
          action: 'allow',
          toolKey: 'Bash',
          resourceLabel: 'Bash · printf hi',
          risk: 'medium',
          createdAt: '2026-12-19T00:00:00Z'
        }
      ]
    });
    apiMocks.getAgentSessionAudit.mockResolvedValue({
      ok: true,
      entries: [
        {
          seq: 1,
          ts: '2026-12-19T00:00:00Z',
          auditId: 'aud-1',
          sessionId: 'sess-1',
          event: 'requested',
          toolKey: 'Bash',
          risk: 'medium',
          decision: 'allow',
          scope: 'session'
        }
      ],
      nextCursor: '',
      chain: { ok: true, count: 1, brokenAt: 0 }
    });
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    fireEvent.click(screen.getByTestId('main-session-permissions-open'));
    const policy = await screen.findByTestId('permission-policy-modal');
    await waitFor(() => expect(policy).toHaveTextContent('Bash · printf hi'));
    fireEvent.click(screen.getByTestId('permission-policy-close'));
    await waitFor(() =>
      expect(screen.queryByTestId('permission-policy-modal')).not.toBeInTheDocument()
    );
    fireEvent.click(screen.getByTestId('main-session-audit-open'));
    const audit = await screen.findByTestId('permission-audit-panel');
    await waitFor(() =>
      expect(screen.getAllByTestId('permission-audit-entry-aud-1').length).toBeGreaterThan(0)
    );
    expect(audit).toHaveTextContent('Bash');
  });

  it('Composer 自动允许快捷开关默认关闭，点击切换调用设置接口', async () => {
    apiMocks.setPermissionSettings
      .mockResolvedValueOnce({ ok: true, settings: { autoAllowAll: true } })
      .mockResolvedValueOnce({ ok: true, settings: { autoAllowAll: false } });
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    const toggle = await screen.findByTestId('main-session-auto-allow-switch');
    expect(toggle).toHaveAttribute('role', 'switch');
    expect(toggle).toHaveAttribute('aria-label', '自动允许所有权限请求');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('main-session-composer')).toHaveTextContent('自动允许');
    expect(screen.getByTestId('main-session-composer')).toHaveTextContent('权限：自动接受文件编辑');
    await waitFor(() => expect(toggle).toBeEnabled());

    fireEvent.click(toggle);
    expect(apiMocks.setPermissionSettings).toHaveBeenCalledWith({ autoAllowAll: true });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(toggle).toHaveClass('is-on');

    fireEvent.click(toggle);
    expect(apiMocks.setPermissionSettings).toHaveBeenLastCalledWith({ autoAllowAll: false });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
    expect(toggle).not.toHaveClass('is-on');
  });

  it('Composer 快捷开关保存失败保持原状态并显示错误', async () => {
    apiMocks.setPermissionSettings.mockRejectedValueOnce(new Error('offline'));
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    const toggle = await screen.findByTestId('main-session-auto-allow-switch');
    await waitFor(() => expect(toggle).toBeEnabled());

    fireEvent.click(toggle);
    const error = await screen.findByTestId('main-session-auto-allow-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('切换失败，请重试');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toBeEnabled();
  });

  it('总开关开启时自动允许未解决的权限请求且不重复提交', async () => {
    vi.useFakeTimers();
    const session = makeSession({ status: 'waiting_permission', lastSeq: 2 });
    const events = [
      makeEvent(1, 'permission_request', {
        requestId: 'p-auto-1',
        toolName: 'Bash',
        input: { command: 'ls' }
      }),
      makeEvent(2, 'permission_request', {
        requestId: 'p-auto-2',
        toolName: 'Edit',
        input: { file_path: 'a.ts' }
      })
    ];
    apiMocks.getPermissionSettings.mockResolvedValue({
      ok: true,
      settings: { autoAllowAll: true }
    });
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [session] });
    apiMocks.getAgentSessionEvents.mockResolvedValue(eventsResponse(session, events));
    apiMocks.respondAgentSessionPermission.mockResolvedValue({ ok: true, session });

    render(<MainSessionView workspaces={workspaces} />);
    await flushMicrotasks(12);

    expect(screen.getByTestId('main-session-auto-allow-switch')).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(apiMocks.respondAgentSessionPermission).toHaveBeenCalledWith('sess-1', 'p-auto-1', {
      decision: 'allow'
    });
    expect(apiMocks.respondAgentSessionPermission).toHaveBeenCalledWith('sess-1', 'p-auto-2', {
      decision: 'allow'
    });
    expect(apiMocks.respondAgentSessionPermission).toHaveBeenCalledTimes(2);

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    await flushMicrotasks(6);
    expect(apiMocks.respondAgentSessionPermission).toHaveBeenCalledTimes(2);
  });

  it('自动允许开启时不向已退出会话的残留权限条目自动应答', async () => {
    const session = makeSession({ status: 'exited', lastSeq: 1 });
    const events = [
      makeEvent(1, 'permission_request', {
        requestId: 'p-stale',
        toolName: 'Bash',
        input: { command: 'ls' }
      })
    ];
    apiMocks.getPermissionSettings.mockResolvedValue({
      ok: true,
      settings: { autoAllowAll: true }
    });
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [session] });
    apiMocks.getAgentSessionEvents.mockResolvedValue(eventsResponse(session, events));

    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-auto-allow-switch');
    await flushMicrotasks(12);
    expect(apiMocks.respondAgentSessionPermission).not.toHaveBeenCalled();
  });

  it('总开关关闭时不自动应答，权限卡片仍可手动允许', async () => {
    const session = makeSession({ status: 'waiting_permission', lastSeq: 1 });
    const events = [
      makeEvent(1, 'permission_request', {
        requestId: 'p-manual',
        toolName: 'Bash',
        input: { command: 'ls' }
      })
    ];
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [session] });
    apiMocks.getAgentSessionEvents.mockResolvedValue(eventsResponse(session, events));
    apiMocks.respondAgentSessionPermission.mockResolvedValue({ ok: true, session });

    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('permission-card-p-manual');
    const toggle = screen.getByTestId('main-session-auto-allow-switch');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await flushMicrotasks();
    expect(apiMocks.respondAgentSessionPermission).not.toHaveBeenCalled();
    expect(screen.getByTestId('permission-allow-p-manual')).toBeEnabled();

    fireEvent.click(screen.getByTestId('permission-allow-p-manual'));
    await waitFor(() =>
      expect(apiMocks.respondAgentSessionPermission).toHaveBeenCalledWith('sess-1', 'p-manual', {
        decision: 'allow'
      })
    );
  });

  it('权限面板切换总开关后 Composer 快捷开关同步', async () => {
    apiMocks.setPermissionSettings.mockImplementation((body: { autoAllowAll: boolean }) =>
      Promise.resolve({ ok: true, settings: { autoAllowAll: body.autoAllowAll } })
    );
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    const quickToggle = await screen.findByTestId('main-session-auto-allow-switch');
    await waitFor(() => expect(quickToggle).toBeEnabled());
    expect(quickToggle).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(screen.getByTestId('main-session-permissions-open'));
    const modal = await screen.findByTestId('permission-policy-modal');
    const modalToggle = within(modal).getByTestId('permission-auto-allow-switch');
    await waitFor(() => expect(modalToggle).toBeEnabled());
    fireEvent.click(modalToggle);

    await waitFor(() =>
      expect(screen.getByTestId('main-session-auto-allow-switch')).toHaveAttribute(
        'aria-checked',
        'true'
      )
    );
    expect(apiMocks.setPermissionSettings).toHaveBeenCalledWith({
      autoAllowAll: true,
      autoAllowHighRisk: true,
      ttlMinutes: 0,
      sessionId: 'sess-1'
    });
    expect(within(modal).getByTestId('permission-auto-allow-state')).toHaveTextContent('已开启');
  });

  it('安全档加载时显示仅低/中风险，自动应答跳过高风险但放行低中风险请求', async () => {
    vi.useFakeTimers();
    const session = makeSession({ status: 'waiting_permission', lastSeq: 3 });
    const events = [
      makeEvent(1, 'permission_request', {
        requestId: 'p-high',
        toolName: 'Bash',
        risk: 'high',
        input: { command: 'rm -rf' }
      }),
      makeEvent(2, 'permission_request', {
        requestId: 'p-low',
        toolName: 'Read',
        risk: 'low',
        input: { file_path: 'a.ts' }
      }),
      makeEvent(3, 'permission_request', {
        requestId: 'p-medium',
        toolName: 'Edit',
        risk: 'medium',
        input: { file_path: 'b.ts' }
      })
    ];
    apiMocks.getPermissionSettings.mockResolvedValue({
      ok: true,
      settings: {
        autoAllowAll: true,
        autoAllowHighRisk: false,
        trustUntil: null,
        trustRemainingSeconds: null,
        trustExpired: false,
        lastReceipt: null
      }
    });
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [session] });
    apiMocks.getAgentSessionEvents.mockResolvedValue(eventsResponse(session, events));
    apiMocks.respondAgentSessionPermission.mockResolvedValue({ ok: true, session });

    render(<MainSessionView workspaces={workspaces} />);
    await flushMicrotasks(12);

    expect(screen.getByTestId('main-session-auto-allow-switch')).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(screen.getByTestId('main-session-trust-mode')).toHaveTextContent('仅低 / 中风险');
    expect(apiMocks.respondAgentSessionPermission).toHaveBeenCalledWith('sess-1', 'p-low', {
      decision: 'allow'
    });
    expect(apiMocks.respondAgentSessionPermission).toHaveBeenCalledWith('sess-1', 'p-medium', {
      decision: 'allow'
    });
    expect(apiMocks.respondAgentSessionPermission).not.toHaveBeenCalledWith(
      'sess-1',
      'p-high',
      expect.anything()
    );
    expect(apiMocks.respondAgentSessionPermission).toHaveBeenCalledTimes(2);
  });

  it('限时信任显示倒计时，到期后自动关闭并刷新回执与到期提示', async () => {
    vi.useFakeTimers();
    const session = makeSession();
    const receipt = makeTrustReceipt({ reason: 'expired', durationSeconds: 1800 });
    const expiresAtMs = Date.now() + 3000;
    const trustUntil = new Date(expiresAtMs).toISOString();
    apiMocks.getPermissionSettings.mockImplementation(() =>
      Promise.resolve({
        ok: true,
        settings:
          Date.now() >= expiresAtMs
            ? {
                autoAllowAll: false,
                autoAllowHighRisk: true,
                trustUntil: null,
                trustRemainingSeconds: 0,
                trustExpired: true,
                lastReceipt: receipt
              }
            : {
                autoAllowAll: true,
                autoAllowHighRisk: true,
                trustUntil,
                trustRemainingSeconds: 3,
                trustExpired: false,
                lastReceipt: null
              }
      })
    );
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [session] });
    apiMocks.getAgentSessionEvents.mockResolvedValue(eventsResponse(session));

    render(<MainSessionView workspaces={workspaces} />);
    await flushMicrotasks(12);

    const toggle = screen.getByTestId('main-session-auto-allow-switch');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('main-session-trust-mode')).toHaveTextContent('含高风险');
    const countdown = screen.getByTestId('main-session-trust-countdown');
    expect(countdown).toHaveTextContent('信任剩余 00:03');
    expect(countdown.getAttribute('title')).toContain('到期自动恢复逐项确认');
    expect(countdown.getAttribute('aria-label')).toContain('到期自动恢复逐项确认');

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(screen.getByTestId('main-session-trust-countdown')).toHaveTextContent('信任剩余 00:02');

    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });
    await flushMicrotasks(10);

    expect(screen.getByTestId('main-session-auto-allow-switch')).toHaveAttribute(
      'aria-checked',
      'false'
    );
    expect(screen.queryByTestId('main-session-trust-countdown')).not.toBeInTheDocument();
    expect(screen.getByTestId('main-session-trust-notice')).toHaveTextContent(
      '信任已到期，已恢复逐项确认'
    );
    expect(screen.getByTestId('main-session-trust-receipt')).toHaveTextContent(
      '上次信任回执：推演 3（高风险 1）· 实际放行 2（高风险 1）'
    );
    expect(apiMocks.getPermissionSettings.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it('Composer 快捷开关关闭响应带 receipt 时显示信任回执', async () => {
    const receipt = makeTrustReceipt();
    apiMocks.setPermissionSettings
      .mockResolvedValueOnce({
        ok: true,
        settings: {
          autoAllowAll: true,
          autoAllowHighRisk: true,
          trustUntil: null,
          trustRemainingSeconds: null,
          trustExpired: false,
          lastReceipt: null
        }
      })
      .mockResolvedValueOnce({
        ok: true,
        settings: { autoAllowAll: false, lastReceipt: receipt },
        receipt
      });
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    const toggle = await screen.findByTestId('main-session-auto-allow-switch');
    await waitFor(() => expect(toggle).toBeEnabled());
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(screen.getByTestId('main-session-trust-mode')).toHaveTextContent('含高风险');

    fireEvent.click(toggle);
    await waitFor(() =>
      expect(screen.getByTestId('main-session-trust-receipt')).toHaveTextContent(
        '上次信任回执：推演 3（高风险 1）· 实际放行 2（高风险 1）'
      )
    );
    expect(screen.getByTestId('main-session-trust-receipt')).toHaveAttribute('role', 'status');
  });

  it('加载设置时 trustExpired 为真则开关保持关闭并显示到期提示', async () => {
    apiMocks.getPermissionSettings.mockResolvedValue({
      ok: true,
      settings: {
        autoAllowAll: false,
        autoAllowHighRisk: true,
        trustUntil: null,
        trustRemainingSeconds: 0,
        trustExpired: true,
        lastReceipt: null
      }
    });
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    const toggle = await screen.findByTestId('main-session-auto-allow-switch');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('main-session-trust-notice')).toHaveTextContent(
      '信任已到期，已恢复逐项确认'
    );
  });

  it('主会话「派 Worker」打开派工面板，成功后刷新 Worker 条并打开详情抽屉', async () => {
    apiMocks.listAgentSessionAgents.mockResolvedValue({
      ok: true,
      agents: [
        {
          ...baseAgents[0],
          state: 'ready',
          command: '/usr/local/bin/claude -p "$AGENT_OFFICE_PROMPT"'
        },
        { ...baseAgents[1], state: 'not_installed', command: '' }
      ],
      defaultAgentKind: 'claude'
    });
    apiMocks.dispatchAgentSessionWorker.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      run: { id: 'run-w', objective: '写结果文件', status: 'ready', mainSessionId: 'sess-1' },
      task: { id: 'task-w', title: '写结果文件', status: 'dispatched' },
      dispatch: { id: 'disp-w', status: 'running' },
      codeRun: {}
    });
    const worker = makeWorkerSummary();
    apiMocks.listAgentSessionWorkers.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      runs: [
        {
          id: 'run-w',
          objective: '写结果文件',
          status: 'ready',
          taskCount: 1,
          workers: 1,
          updatedAt: '2026-12-19T08:00:00.000Z',
          createdAt: '2026-12-19T08:00:00.000Z'
        }
      ],
      workers: [worker],
      gates: [],
      summary: { total: 1, active: 1, waiting: 0, review: 0, failed: 0, done: 0 }
    });
    apiMocks.getAgentSessionWorker.mockResolvedValue(makeWorkerDetailResponse(worker));
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    fireEvent.click(screen.getByTestId('main-session-dispatch-open'));
    const panel = await screen.findByTestId('worker-dispatch-panel');
    const agentButton = await within(panel).findByTestId('worker-dispatch-agent-claude');
    await waitFor(() => expect(agentButton).toBeEnabled());
    fireEvent.click(agentButton);
    fireEvent.change(within(panel).getByTestId('worker-dispatch-title'), {
      target: { value: '写结果文件' }
    });
    fireEvent.change(within(panel).getByTestId('worker-dispatch-spec'), {
      target: { value: '请写 worker-result.txt' }
    });
    fireEvent.click(within(panel).getByTestId('worker-dispatch-submit'));
    await waitFor(() =>
      expect(apiMocks.dispatchAgentSessionWorker).toHaveBeenCalledWith(
        'sess-1',
        expect.objectContaining({
          title: '写结果文件',
          spec: '请写 worker-result.txt',
          agentKind: 'claude'
        })
      )
    );
    expect(await screen.findByTestId('worker-detail-drawer')).toBeInTheDocument();
    await waitFor(() =>
      expect(apiMocks.listAgentSessionWorkers.mock.calls.length).toBeGreaterThanOrEqual(2)
    );
    await waitFor(() =>
      expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledWith(
        'sess-1',
        'disp-w',
        expect.anything()
      )
    );
  });

  it('Worker 条展示等待你的 Worker，点击卡片打开详情抽屉与提问', async () => {
    const waiting = makeWorkerSummary({
      dispatchId: 'disp-wait',
      taskId: 'task-wait',
      title: '等待回答的任务',
      openGateCount: 1,
      gateOpen: true,
      waitingOnHuman: true,
      gates: [
        {
          id: 'gate-1',
          kind: 'question',
          question: '要使用蓝色主题吗？',
          options: ['蓝色', '红色'],
          status: 'open',
          taskId: 'task-wait',
          dispatchId: 'disp-wait'
        }
      ]
    });
    apiMocks.listAgentSessionWorkers.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      runs: [
        {
          id: 'run-w',
          objective: '主会话 Worker 任务',
          status: 'running',
          taskCount: 1,
          workers: 1,
          updatedAt: '2026-12-19T08:00:00.000Z',
          createdAt: '2026-12-19T08:00:00.000Z'
        }
      ],
      workers: [waiting],
      gates: waiting.gates,
      summary: { total: 1, active: 1, waiting: 1, review: 0, failed: 0, done: 0 }
    });
    apiMocks.getAgentSessionWorker.mockResolvedValue(makeWorkerDetailResponse(waiting));
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    const card = await screen.findByTestId('worker-card-disp-wait');
    expect(card).toHaveTextContent('等待回答的任务');
    fireEvent.click(card);
    expect(await screen.findByTestId('worker-detail-drawer')).toBeInTheDocument();
    await waitFor(() =>
      expect(apiMocks.getAgentSessionWorker).toHaveBeenCalledWith(
        'sess-1',
        'disp-wait',
        expect.anything()
      )
    );
    expect(await screen.findByTestId('worker-gate-gate-1')).toHaveTextContent('要使用蓝色主题吗？');
  });

  it('头部文件入口打开文件面板并可保存，工作区切换跳转已有会话或带入创建', async () => {
    const first = makeSession({ id: 'sess-1', title: '第一会话' });
    const second = makeSession({
      id: 'sess-2',
      workspaceId: 'ws-2',
      workspaceName: 'Beta',
      title: '第二会话'
    });
    apiMocks.listAgentSessions.mockResolvedValue({ ok: true, sessions: [first, second] });
    apiMocks.listAgentSessionFiles.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      path: '',
      entries: [{ path: 'README.md', name: 'README.md', kind: 'file', size: 5 }],
      truncated: false
    });
    apiMocks.readAgentSessionFile.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      file: { path: 'README.md', content: '# hi', size: 4, hash: 'hash-1', language: 'markdown' }
    });
    apiMocks.writeAgentSessionFile.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      file: { path: 'README.md', size: 7, hash: 'hash-2' }
    });
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    fireEvent.click(screen.getByTestId('main-session-files-open'));
    const panel = await screen.findByTestId('main-session-files-panel');
    const entry = await within(panel).findByTestId('files-entry-README.md');
    fireEvent.click(entry);
    const editor = await within(panel).findByTestId('files-editor');
    await waitFor(() => expect(editor).toHaveValue('# hi'));
    fireEvent.change(editor, { target: { value: '# hello' } });
    fireEvent.click(within(panel).getByTestId('files-editor-save'));
    await waitFor(() =>
      expect(apiMocks.writeAgentSessionFile).toHaveBeenCalledWith('sess-1', {
        path: 'README.md',
        content: '# hello',
        expectedHash: 'hash-1'
      })
    );
    expect(await within(panel).findByTestId('files-editor-success')).toBeInTheDocument();
    fireEvent.click(within(panel).getByTestId('files-panel-close'));
    await waitFor(() =>
      expect(screen.queryByTestId('main-session-files-panel')).not.toBeInTheDocument()
    );
    fireEvent.change(screen.getByTestId('main-session-workspace-switch'), {
      target: { value: 'ws-2' }
    });
    await waitFor(() =>
      expect(screen.getByTestId('main-session-item-sess-2')).toHaveAttribute('aria-current', 'true')
    );
    expect(screen.getByTestId('main-session-view').querySelector('h1')).toHaveTextContent(
      '第二会话'
    );
  });

  it('头部终端入口打开终端面板并展示 orca.yaml 命令按钮', async () => {
    apiMocks.getAgentSessionCommands.mockResolvedValue({
      ok: true,
      sessionId: 'sess-1',
      source: 'orca.yaml',
      configFile: 'orca.yaml',
      commands: [{ id: 'test', label: '运行测试', command: 'echo ok' }],
      errors: [],
      errorMessage: ''
    });
    apiMocks.listAgentSessionTerminals.mockResolvedValue({ ok: true, terminals: [] });
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    fireEvent.click(screen.getByTestId('main-session-terminal-open'));
    const panel = await screen.findByTestId('main-session-terminal-panel');
    const commandButton = await within(panel).findByTestId('terminal-command-test');
    expect(commandButton).toHaveTextContent('运行测试');
    await waitFor(() =>
      expect(apiMocks.startAgentSessionTerminal).toHaveBeenCalledWith('sess-1', expect.anything())
    );
    fireEvent.click(within(panel).getByTestId('terminal-panel-close'));
    await waitFor(() =>
      expect(screen.queryByTestId('main-session-terminal-panel')).not.toBeInTheDocument()
    );
  });

  it('上下文仪表显示估算值，快问快答提交问题并展示回答与元数据', async () => {
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    await waitFor(() => expect(apiMocks.getAgentSessionContext).toHaveBeenCalledWith('sess-1'));
    const meter = await screen.findByTestId('context-meter');
    await waitFor(() => {
      expect(meter).toHaveTextContent('上下文');
      expect(meter).toHaveTextContent('4k');
    });
    expect(meter).toHaveTextContent('16k');

    fireEvent.click(screen.getByTestId('main-session-quick-ask-open'));
    const panel = await screen.findByTestId('quick-ask-panel');
    fireEvent.change(within(panel).getByTestId('quick-ask-input'), {
      target: { value: '现在进展如何？' }
    });
    fireEvent.click(within(panel).getByTestId('quick-ask-submit'));

    await waitFor(() =>
      expect(apiMocks.quickAskAgentSession).toHaveBeenCalledWith('sess-1', {
        question: '现在进展如何？'
      })
    );
    const answer = await within(panel).findByTestId('quick-ask-answer');
    expect(answer).toHaveTextContent('当前进展：正在修复登录回跳');
    const meta = within(panel).getByTestId('quick-ask-meta');
    expect(meta).toHaveTextContent('Provider：anthropic');
    expect(meta).toHaveTextContent('模型：claude-sonnet');
    expect(meta).toHaveTextContent('输入 320 / 输出 48');
    expect(meta).toHaveTextContent('850ms');
    expect(meta).toHaveTextContent('摘要包');
  });

  it('从上下文仪表打开交接对话框并展示交接文本与统计', async () => {
    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    const meter = await screen.findByTestId('context-meter');
    fireEvent.click(meter);
    const detail = await screen.findByTestId('context-meter-detail');
    fireEvent.click(within(detail).getByTestId('context-meter-handoff'));

    const dialog = await screen.findByTestId('handoff-dialog');
    await waitFor(() =>
      expect(apiMocks.buildAgentSessionHandoff).toHaveBeenCalledWith('sess-1', {
        budgetTokens: 16000
      })
    );
    const handoffText = (await within(dialog).findByTestId('handoff-text')) as HTMLTextAreaElement;
    expect(handoffText.value).toContain('## 原请求');
    expect(handoffText.value).toContain('修复登录回跳');
    expect(within(dialog).getByTestId('handoff-stats')).toHaveTextContent(
      '估算 120 / 16000 tokens'
    );
  });

  it('用交接新建会话时先创建会话再发送交接文本，并选中新会话', async () => {
    const handoffText = '## 原请求\n修复登录回跳\n\n## 最近轮次\n助手（#2）：已完成';
    const createdSession = makeSession({
      id: 'sess-handoff',
      title: '修复登录回跳 · 续'
    });
    const order: string[] = [];
    apiMocks.buildAgentSessionHandoff.mockResolvedValue({
      ok: true,
      handoff: {
        text: handoffText,
        estimatedTokens: 120,
        budgetTokens: 16000,
        included: { userMessages: 1, assistantMessages: 1, toolResults: 0 },
        omitted: { userMessages: 0, assistantMessages: 0, toolResults: 0 },
        sourceSeq: { from: 1, to: 2 }
      }
    });
    apiMocks.createAgentSession.mockImplementation(async () => {
      order.push('create');
      return { ok: true, session: createdSession };
    });
    apiMocks.sendAgentSessionMessage.mockImplementation(async () => {
      order.push('send');
      return { ok: true, accepted: true, session: createdSession };
    });
    apiMocks.listAgentSessions.mockResolvedValueOnce({
      ok: true,
      sessions: [makeSession()]
    });
    apiMocks.listAgentSessions.mockResolvedValue({
      ok: true,
      sessions: [makeSession(), createdSession]
    });
    apiMocks.getAgentSessionEvents.mockImplementation(async (sessionId: string) =>
      sessionId === 'sess-handoff' ? eventsResponse(createdSession) : eventsResponse(makeSession())
    );

    render(<MainSessionView workspaces={workspaces} />);
    await screen.findByTestId('main-session-view');
    fireEvent.click(await screen.findByTestId('context-meter'));
    const detail = await screen.findByTestId('context-meter-detail');
    fireEvent.click(within(detail).getByTestId('context-meter-handoff'));
    const dialog = await screen.findByTestId('handoff-dialog');
    await within(dialog).findByTestId('handoff-text');
    fireEvent.click(within(dialog).getByTestId('handoff-create-session'));

    await waitFor(() =>
      expect(apiMocks.sendAgentSessionMessage).toHaveBeenCalledWith('sess-handoff', {
        text: handoffText,
        mode: 'queue'
      })
    );
    expect(order).toEqual(['create', 'send']);
    expect(apiMocks.createAgentSession).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      agentKind: 'claude',
      title: '修复登录回跳 · 续',
      model: 'sonnet',
      effort: 'medium',
      permissionMode: 'auto-edits',
      providerId: undefined
    });
    await waitFor(() =>
      expect(screen.getByTestId('main-session-view').querySelector('h1')).toHaveTextContent(
        '修复登录回跳 · 续'
      )
    );
    await waitFor(() => expect(screen.queryByTestId('handoff-dialog')).not.toBeInTheDocument());
    expect(apiMocks.listAgentSessions).toHaveBeenCalledWith({ includeArchived: true });
  });
});
