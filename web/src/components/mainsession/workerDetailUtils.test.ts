import { describe, expect, it } from 'vitest';
import type {
  AcceptTaskResult,
  AgentSessionWorkerDetailResponse,
  AgentSessionWorkerEvent,
  AgentSessionWorkerSummary
} from '../../api/types';
import { NETWORK_UNREACHABLE_MESSAGE } from '../../utils/format';
import {
  canFollowUp,
  canRelease,
  canRetry,
  canStop,
  describeAcceptResult,
  describeWorkerError,
  eventTextSummary,
  filterWorkerEvents,
  followupMode,
  formatLogForCopy,
  formatWorkerDuration,
  gateKindLabel,
  mergeWorkerEvents,
  normalizeWorkerDetailResponse,
  normalizeWorkerEventsResponse,
  summarizeToolInput,
  toolEventTitle,
  workerStatusLabel,
  workerStatusTone
} from './workerDetailUtils';

function makeWorker(overrides: Partial<AgentSessionWorkerSummary> = {}): AgentSessionWorkerSummary {
  return {
    dispatchId: 'disp-1',
    runId: 'run-1',
    runObjective: '优化主会话',
    taskId: 'task-1',
    title: '实现 Worker 详情',
    specPreview: '完整日志与验收',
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
    outputTail: 'tail',
    diffStat: '2 files changed',
    changedFiles: ['a.ts', 'b.ts'],
    tests: '2 passed',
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

function makeFullResponse(
  overrides: Partial<AgentSessionWorkerDetailResponse> = {}
): AgentSessionWorkerDetailResponse {
  return {
    ok: true,
    dispatchId: 'disp-1',
    runId: 'run-1',
    taskId: 'task-1',
    events: [
      { kind: 'text', text: '开始执行' },
      { kind: 'tool', tool: 'Bash', input: { command: 'pnpm test' }, output: 'ok', ok: true }
    ],
    cursor: 2,
    nextCursor: null,
    total: 2,
    liveness: { state: 'live', proof: 'pid_alive' },
    observation: { waitingOnHuman: false },
    worker: makeWorker(),
    detail: {
      dispatch: {
        id: 'disp-1',
        branch: 'ao/disp-1',
        worktree: '/tmp/worktree',
        diff: 'diff --git a/a.ts b/a.ts',
        tests: 'vitest ok'
      },
      codeRun: { id: 'cr-1', branch: 'ao/disp-1' },
      outputTail: 'full tail',
      resource: { state: 'in_use' },
      helpers: [],
      liveness: { state: 'live', proof: 'pid_alive' },
      observation: { waitingOnHuman: false },
      files: ['a.ts', 'b.ts']
    },
    ...overrides
  };
}

describe('workerDetailUtils 归一化与日志', () => {
  it('非对象响应归一化为 null，events 非数组容错为空数组', () => {
    expect(normalizeWorkerDetailResponse(null)).toBeNull();
    expect(normalizeWorkerDetailResponse('bad')).toBeNull();
    expect(normalizeWorkerDetailResponse([])).toBeNull();
    expect(normalizeWorkerEventsResponse(null)).toBeNull();
    expect(normalizeWorkerEventsResponse(42)).toBeNull();

    const normalized = normalizeWorkerEventsResponse({
      events: 'not-an-array',
      cursor: '3',
      nextCursor: '5',
      total: '9'
    });
    expect(normalized).not.toBeNull();
    expect(normalized?.events).toEqual([]);
    expect(normalized?.cursor).toBe(3);
    expect(normalized?.nextCursor).toBe(5);
    expect(normalized?.total).toBe(9);
  });

  it('归一化 Worker 详情，补齐 worker/detail 默认字段并过滤无效事件', () => {
    const normalized = normalizeWorkerDetailResponse({
      ok: true,
      dispatchId: 'disp-1',
      runId: 'run-1',
      taskId: 'task-1',
      events: [
        '纯文本事件',
        null,
        { kind: 'tool', tool: 'Edit', input: { path: 'a.ts' }, ok: false },
        { kind: 'text', text: 12 }
      ],
      cursor: '2',
      nextCursor: null,
      total: 4,
      liveness: { state: 'live', proof: 'pid_alive' },
      observation: { waitingOnHuman: true, reason: '等待确认' },
      worker: {
        dispatchId: 'disp-1',
        runId: 'run-1',
        taskId: 'task-1',
        title: '修复登录',
        status: 'running',
        gates: [
          {
            id: 'gate-1',
            kind: 'approval',
            question: '是否继续？',
            options: ['继续', '停止'],
            status: 'open',
            taskId: 'task-1'
          }
        ],
        changedFiles: ['a.ts', 'a.ts', 'b.ts']
      },
      detail: {
        dispatch: { id: 'disp-1', branch: 'ao/disp-1' },
        codeRun: { id: 'cr-1', branch: 'ao/disp-1' },
        files: ['a.ts', 'b.ts']
      }
    });

    expect(normalized).not.toBeNull();
    expect(normalized?.events).toHaveLength(3);
    expect(normalized?.events[0]).toEqual({ kind: 'text', text: '纯文本事件' });
    expect(normalized?.events[2]).toMatchObject({ kind: 'text', text: '12' });
    expect(normalized?.worker.title).toBe('修复登录');
    expect(normalized?.worker.agentName).toBe('');
    expect(normalized?.worker.gates).toHaveLength(1);
    expect(normalized?.worker.openGateCount).toBe(1);
    expect(normalized?.worker.waitingOnHuman).toBe(true);
    expect(normalized?.worker.changedFiles).toEqual(['a.ts', 'b.ts']);
    expect(normalized?.detail.files).toEqual(['a.ts', 'b.ts']);
    expect(normalized?.detail.codeRun).toMatchObject({ id: 'cr-1', branch: 'ao/disp-1' });
    expect(normalized?.observation.waitingOnHuman).toBe(true);
  });

  it('生成工具名称、思考与错误摘要，并将 input JSON 字段截断到 100 字符', () => {
    const command = 'x'.repeat(140);
    const toolEvent: AgentSessionWorkerEvent = {
      kind: 'tool',
      tool: 'Bash',
      input: { command, cwd: '/tmp/project' },
      output: 'done',
      ok: true
    };
    const inputSummary = summarizeToolInput(toolEvent.input);
    expect(toolEventTitle(toolEvent)).toBe('Bash');
    expect(inputSummary).toContain('command');
    expect(inputSummary).toContain('…');
    expect(inputSummary).not.toContain('x'.repeat(101));
    expect(eventTextSummary(toolEvent)).toContain('Bash');
    expect(eventTextSummary(toolEvent)).toContain('command');
    expect(eventTextSummary({ kind: 'thinking', text: '分析依赖' })).toBe('思考：分析依赖');
    expect(eventTextSummary({ kind: 'error', text: '命令失败' })).toBe('错误：命令失败');
    expect(eventTextSummary({ kind: 'text', text: '普通文本' })).toBe('普通文本');
  });

  it('过滤日志忽略大小写并覆盖 text/kind/tool/output/input/args', () => {
    const events: AgentSessionWorkerEvent[] = [
      { kind: 'text', text: 'Build Started' },
      { kind: 'tool', tool: 'Bash', input: { command: 'pnpm TEST' }, output: 'All green' },
      { kind: 'meta', args: { branch: 'Feature/Login' }, text: 'branch info' }
    ];

    expect(filterWorkerEvents(events, '')).toBe(events);
    expect(filterWorkerEvents(events, 'started')).toEqual([events[0]]);
    expect(filterWorkerEvents(events, 'bash')).toEqual([events[1]]);
    expect(filterWorkerEvents(events, 'all green')).toEqual([events[1]]);
    expect(filterWorkerEvents(events, 'pnpm test')).toEqual([events[1]]);
    expect(filterWorkerEvents(events, 'feature/login')).toEqual([events[2]]);
    expect(filterWorkerEvents(events, 'META')).toEqual([events[2]]);
    expect(filterWorkerEvents(events, 'not-found')).toEqual([]);
  });

  it('合并日志时保留顺序并去重，空 incoming 不改变顺序', () => {
    const first: AgentSessionWorkerEvent = { kind: 'text', text: 'first' };
    const second: AgentSessionWorkerEvent = { kind: 'tool', tool: 'Read', input: { path: 'a' } };
    const third: AgentSessionWorkerEvent = { kind: 'text', text: 'third' };

    expect(mergeWorkerEvents([first, second], [second, third])).toEqual([first, second, third]);
    expect(mergeWorkerEvents([first, second], [])).toEqual([first, second]);
    expect(mergeWorkerEvents([], [first, first])).toEqual([first]);
  });

  it('formatLogForCopy 生成带 kind 的纯文本并包含工具输出', () => {
    const text = formatLogForCopy([
      { kind: 'text', text: '开始执行' },
      { kind: 'tool', tool: 'Bash', input: { command: 'pnpm test' }, output: '2 passed' }
    ]);
    expect(text).toContain('[text] 开始执行');
    expect(text).toContain('[tool] Bash');
    expect(text).toContain('pnpm test');
    expect(text).toContain('输出：\n2 passed');
  });
});

describe('workerDetailUtils 状态、动作与错误映射', () => {
  it('状态中文与 tone 映射覆盖全部 Worker 状态', () => {
    expect(workerStatusLabel('queued')).toBe('排队中');
    expect(workerStatusLabel('starting')).toBe('启动中');
    expect(workerStatusLabel('running')).toBe('运行中');
    expect(workerStatusLabel('completed')).toBe('已完成');
    expect(workerStatusLabel('failed')).toBe('失败');
    expect(workerStatusLabel('stopped')).toBe('已停止');
    expect(workerStatusLabel('superseded')).toBe('已被替代');
    expect(workerStatusLabel('pending')).toBe('待派发');

    expect(workerStatusTone('queued')).toBe('waiting');
    expect(workerStatusTone('starting')).toBe('active');
    expect(workerStatusTone('running')).toBe('active');
    expect(workerStatusTone('completed')).toBe('done');
    expect(workerStatusTone('failed')).toBe('failed');
    expect(workerStatusTone('stopped')).toBe('muted');
    expect(workerStatusTone('superseded')).toBe('muted');
  });

  it('判断 stop/retry/release/follow-up 可用性与追问模式', () => {
    expect(canStop(makeWorker({ status: 'queued' }))).toBe(true);
    expect(canStop(makeWorker({ status: 'starting' }))).toBe(true);
    expect(canStop(makeWorker({ status: 'running' }))).toBe(true);
    expect(canStop(makeWorker({ status: 'completed' }))).toBe(false);

    expect(canRetry(makeWorker({ status: 'failed' }))).toBe(true);
    expect(canRetry(makeWorker({ status: 'stopped' }))).toBe(true);
    expect(canRetry(makeWorker({ status: 'completed' }))).toBe(true);
    expect(canRetry(makeWorker({ status: 'completed', taskStatus: 'done' }))).toBe(false);
    expect(canRetry(makeWorker({ status: 'failed', released: true }))).toBe(false);
    expect(canRetry(makeWorker({ status: 'running' }))).toBe(false);

    const releasable = makeWorker({
      status: 'completed',
      liveness: { state: 'exited', proof: 'pid_gone' }
    });
    expect(canRelease(releasable)).toBe(true);
    expect(canRelease({ ...releasable, released: true })).toBe(false);
    expect(canRelease({ ...releasable, abandoned: true } as AgentSessionWorkerSummary)).toBe(false);
    expect(canRelease({ ...releasable, liveness: { state: 'live', proof: 'pid_alive' } })).toBe(
      false
    );
    expect(canRelease(makeWorker({ status: 'running', liveness: { state: 'exited' } }))).toBe(
      false
    );

    expect(canFollowUp(makeWorker(), '继续')).toBe(true);
    expect(canFollowUp(makeWorker(), '   ')).toBe(false);
    expect(canFollowUp(makeWorker({ dispatchId: '' }), '继续')).toBe(false);
    expect(followupMode(makeWorker({ status: 'running' }))).toBe('interrupt');
    expect(followupMode(makeWorker({ status: 'completed' }))).toBe('immediate');
  });

  it('映射 gate 类型与耗时格式', () => {
    expect(gateKindLabel('question')).toBe('提问');
    expect(gateKindLabel('approval')).toBe('审批');
    expect(gateKindLabel('push')).toBe('推送确认');
    expect(gateKindLabel('custom')).toBe('确认');
    expect(formatWorkerDuration(65000)).toBe('1 分 5 秒');
    expect(formatWorkerDuration(3665000)).toBe('1 小时 1 分钟');
  });

  it('describeAcceptResult 覆盖合入成功、冲突/脏工作区警告与缺省提示', () => {
    const merged: AcceptTaskResult = {
      mergedToBase: true,
      mergeCommit: 'abcdef1234567890'
    };
    expect(describeAcceptResult(merged)).toEqual({
      tone: 'success',
      message: '已合入 base 分支（abcdef1）'
    });

    const dirty = describeAcceptResult({
      mergedToBase: false,
      baseMerge: { ok: false, code: 'worktree_dirty', error: 'dirty worktree' }
    });
    expect(dirty.tone).toBe('warning');
    expect(dirty.message).toContain('Worker 工作区有未提交改动');

    const conflict = describeAcceptResult({
      mergedToBase: false,
      baseMerge: {
        ok: false,
        code: 'merge_conflict',
        reason: 'conflict'
      }
    });
    expect(conflict.tone).toBe('warning');
    expect(conflict.message).toContain('请到任务板处理或手动合并');

    const mismatch = describeAcceptResult({
      baseMerge: { ok: false, error: 'base_mismatch' }
    });
    expect(mismatch.tone).toBe('warning');
    expect(mismatch.message).toContain('基于的分支与当前 base 不一致');

    const notGit = describeAcceptResult({
      mergedToBase: false,
      baseMerge: { ok: false, code: 'folder_not_git' }
    });
    expect(notGit.message).toContain('当前工作区不是 Git 仓库');

    expect(describeAcceptResult({})).toEqual({
      tone: 'warning',
      message: '验收已提交，未能自动合入 base 分支'
    });
    expect(describeAcceptResult({ code: 'base_mismatch' }).tone).toBe('error');
  });

  it('describeWorkerError 将 API code/status/message 映射为中文', () => {
    expect(describeWorkerError({ code: 'concurrency_limit', status: 409 })).toContain(
      '当前并发已满'
    );
    expect(describeWorkerError(new Error('provider_not_configured (400)'))).toContain(
      'Provider 尚未配置'
    );
    expect(describeWorkerError({ code: 'worker_start_failed' })).toContain('Worker 启动失败');
    expect(describeWorkerError({ code: 'worker_not_found' })).toContain(
      'Worker 不存在或不属于当前会话'
    );
    expect(describeWorkerError({ code: 'session_archived' })).toContain('当前会话已归档');
    expect(describeWorkerError({ status: 503, message: 'upstream unavailable' })).toBe(
      '服务暂时不可用，请稍后重试'
    );
    expect(describeWorkerError({ status: 400, message: '字段无效' })).toBe('字段无效');
    expect(describeWorkerError(null, '自定义失败')).toBe('自定义失败');

    const networkError = describeWorkerError(new TypeError('Failed to fetch'), '自定义失败');
    expect(networkError).toBe(NETWORK_UNREACHABLE_MESSAGE);
    expect(networkError).not.toContain('Failed to fetch');
    expect(describeWorkerError('Load failed', '自定义失败')).toBe(NETWORK_UNREACHABLE_MESSAGE);
  });
});

describe('normalizeWorkerDetailResponse 完整响应', () => {
  it('保留完整 diff、测试、文件与 liveness 信息', () => {
    const normalized = normalizeWorkerDetailResponse(makeFullResponse());
    expect(normalized?.detail.dispatch.diff).toContain('diff --git');
    expect(normalized?.detail.dispatch.tests).toBe('vitest ok');
    expect(normalized?.worker.tests).toBe('2 passed');
    expect(normalized?.detail.files).toEqual(['a.ts', 'b.ts']);
    expect(normalized?.liveness).toEqual({ state: 'live', proof: 'pid_alive' });
  });
});
