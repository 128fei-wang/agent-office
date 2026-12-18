import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary, Transcript } from '../api/types';

const mocks = vi.hoisted(() => ({
  useRun: vi.fn(),
  getTranscript: vi.fn(),
  listRuns: vi.fn(),
  removeRun: vi.fn(),
  listWorkspaces: vi.fn(),
  listLocalAgents: vi.fn(),
  listProviders: vi.fn(),
  getHosts: vi.fn(),
  sendMessage: vi.fn(),
  resolveGate: vi.fn(),
  retryDispatch: vi.fn(),
  stopDispatch: vi.fn(),
  acceptTask: vi.fn(),
  createRun: vi.fn(),
  pauseRun: vi.fn(),
  startRun: vi.fn(),
  getMailbox: vi.fn(),
  setRunGoal: vi.fn(),
  pauseRunGoal: vi.fn(),
  clearRunGoal: vi.fn(),
  createCheckpoint: vi.fn(),
  restoreCheckpoint: vi.fn(),
  deleteCheckpoint: vi.fn()
}));

vi.mock('../api/client', () => ({
  api: {
    useRun: mocks.useRun,
    getTranscript: mocks.getTranscript,
    listRuns: mocks.listRuns,
    removeRun: mocks.removeRun,
    listWorkspaces: mocks.listWorkspaces,
    listLocalAgents: mocks.listLocalAgents,
    listProviders: mocks.listProviders,
    getHosts: mocks.getHosts,
    sendMessage: mocks.sendMessage,
    resolveGate: mocks.resolveGate,
    retryDispatch: mocks.retryDispatch,
    stopDispatch: mocks.stopDispatch,
    acceptTask: mocks.acceptTask,
    createRun: mocks.createRun,
    pauseRun: mocks.pauseRun,
    startRun: mocks.startRun,
    getMailbox: mocks.getMailbox,
    setRunGoal: mocks.setRunGoal,
    pauseRunGoal: mocks.pauseRunGoal,
    clearRunGoal: mocks.clearRunGoal,
    createCheckpoint: mocks.createCheckpoint,
    restoreCheckpoint: mocks.restoreCheckpoint,
    deleteCheckpoint: mocks.deleteCheckpoint
  }
}));

import { buildSendPayload, useWorkspaceStore } from './workspaceStore';

function transcriptFor(runId: string): Transcript {
  return { run: { id: runId, objective: `标题 ${runId}`, unreadCount: 0 } };
}

function runFor(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    id: 'run-a',
    objective: '标题 run-a',
    status: 'running',
    ...overrides
  };
}

function apiFailure(payload: Record<string, unknown>, status = 502): Error {
  return Object.assign(new Error(String(payload.error || '发送失败')), {
    name: 'ApiError',
    code: String(payload.code || ''),
    status,
    payload
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset());
  mocks.getHosts.mockResolvedValue({ hosts: [] });
  window.history.replaceState(null, '', '/');
  useWorkspaceStore.setState({
    runs: [],
    selectedRunId: 'run-a',
    transcript: transcriptFor('run-a'),
    hosts: [],
    loadingTranscript: false,
    loadingRuns: false,
    error: '',
    sending: false,
    composerError: '',
    composerNotice: '',
    unreadCount: 0,
    currentBridgeRunId: '',
    switchingPause: false,
    pausingRunId: '',
    removingRunId: '',
    metaLoaded: true
  });
  window.localStorage.removeItem('agent-office.current-bridge-run');
});

describe('workspaceStore.selectRun', () => {
  it('binds the bridge current run before switching', async () => {
    useWorkspaceStore.setState({ runs: [runFor({ id: 'run-b', unreadCount: 0 })] });
    mocks.useRun.mockResolvedValue({ ok: true });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-b'));
    mocks.getMailbox.mockResolvedValue({ unreadCount: 2 });

    await useWorkspaceStore.getState().selectRun('run-b');

    expect(mocks.useRun).toHaveBeenCalledWith('run-b');
    expect(mocks.getTranscript).toHaveBeenCalledWith('run-b');
    expect(mocks.getMailbox).toHaveBeenCalledWith('run-b');
    expect(useWorkspaceStore.getState().selectedRunId).toBe('run-b');
    expect(useWorkspaceStore.getState().transcript?.run.id).toBe('run-b');
    expect(useWorkspaceStore.getState().unreadCount).toBe(2);
    expect(new URL(window.location.href).searchParams.get('run')).toBe('run-b');
  });

  it('keeps the current run when binding fails', async () => {
    mocks.useRun.mockRejectedValue(new Error('forbidden'));

    await useWorkspaceStore.getState().selectRun('run-b');

    expect(mocks.getTranscript).not.toHaveBeenCalled();
    expect(mocks.getMailbox).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().selectedRunId).toBe('run-a');
    expect(useWorkspaceStore.getState().transcript?.run.id).toBe('run-a');
    expect(useWorkspaceStore.getState().error).toContain('切换运行失败');
  });

  it('does nothing when selecting the already selected run', async () => {
    await useWorkspaceStore.getState().selectRun('run-a');
    expect(mocks.useRun).not.toHaveBeenCalled();
    expect(mocks.getTranscript).not.toHaveBeenCalled();
  });

  it('resets unread on switch and ignores mailbox failures without polluting error', async () => {
    useWorkspaceStore.setState({ unreadCount: 8 });
    useWorkspaceStore.setState({ runs: [runFor({ id: 'run-b', unreadCount: 0 })] });
    mocks.useRun.mockResolvedValue({ ok: true });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-b'));
    mocks.getMailbox.mockRejectedValue(new Error('mailbox down'));

    await useWorkspaceStore.getState().selectRun('run-b');

    expect(useWorkspaceStore.getState().unreadCount).toBe(0);
    expect(useWorkspaceStore.getState().error).toBe('');
  });

  it('records the bound bridge run for the sidebar and persists it across reloads', async () => {
    useWorkspaceStore.setState({ runs: [runFor({ id: 'run-b', unreadCount: 0 })] });
    mocks.useRun.mockResolvedValue({ ok: true });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-b'));

    await useWorkspaceStore.getState().selectRun('run-b');

    expect(useWorkspaceStore.getState().currentBridgeRunId).toBe('run-b');
    expect(window.localStorage.getItem('agent-office.current-bridge-run')).toBe('run-b');
  });

  it('skips duplicate bridge binding when the caller already bound the run', async () => {
    useWorkspaceStore.setState({ runs: [runFor({ id: 'run-b', unreadCount: 0 })] });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-b'));

    await useWorkspaceStore.getState().selectRun('run-b', true);

    expect(mocks.useRun).not.toHaveBeenCalled();
    expect(mocks.getTranscript).toHaveBeenCalledWith('run-b');
    expect(useWorkspaceStore.getState().selectedRunId).toBe('run-b');
  });
});

describe('workspaceStore.removeRun', () => {
  it('removes the selected run, selects the first remaining run and rebinds transcript', async () => {
    const runs = [
      runFor({ id: 'run-a', objective: 'A', unreadCount: 0 }),
      runFor({ id: 'run-b', objective: 'B', unreadCount: 0 }),
      runFor({ id: 'run-c', objective: 'C', unreadCount: 0 })
    ];
    useWorkspaceStore.setState({
      runs,
      selectedRunId: 'run-b',
      transcript: transcriptFor('run-b'),
      currentBridgeRunId: 'run-b'
    });
    window.localStorage.setItem('agent-office.current-bridge-run', 'run-b');
    window.history.replaceState(null, '', '/?run=run-b');
    mocks.removeRun.mockResolvedValue({ ok: true, run: { ...runs[1], removed: true } });
    mocks.useRun.mockResolvedValue({ ok: true });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-a'));

    await expect(useWorkspaceStore.getState().removeRun('run-b')).resolves.toEqual({
      alreadyRemoved: false
    });

    expect(mocks.removeRun).toHaveBeenCalledWith('run-b');
    expect(useWorkspaceStore.getState().runs.map((run) => run.id)).toEqual(['run-a', 'run-c']);
    expect(useWorkspaceStore.getState().selectedRunId).toBe('run-a');
    expect(useWorkspaceStore.getState().transcript?.run.id).toBe('run-a');
    expect(useWorkspaceStore.getState().currentBridgeRunId).toBe('run-a');
    expect(window.localStorage.getItem('agent-office.current-bridge-run')).toBe('run-a');
    expect(new URL(window.location.href).searchParams.get('run')).toBe('run-a');
    expect(useWorkspaceStore.getState().removingRunId).toBe('');
  });

  it('clears selection, transcript, URL and bridge binding when the last run is removed', async () => {
    const onlyRun = runFor({ id: 'run-a', unreadCount: 4 });
    useWorkspaceStore.setState({
      runs: [onlyRun],
      selectedRunId: 'run-a',
      transcript: transcriptFor('run-a'),
      currentBridgeRunId: 'run-a',
      unreadCount: 4,
      error: '旧错误'
    });
    window.localStorage.setItem('agent-office.current-bridge-run', 'run-a');
    window.history.replaceState(null, '', '/?run=run-a');
    mocks.removeRun.mockResolvedValue({ ok: true });

    await useWorkspaceStore.getState().removeRun('run-a');

    const state = useWorkspaceStore.getState();
    expect(state.runs).toEqual([]);
    expect(state.selectedRunId).toBe('');
    expect(state.transcript).toBeNull();
    expect(state.currentBridgeRunId).toBe('');
    expect(state.unreadCount).toBe(0);
    expect(state.error).toBe('');
    expect(state.loadingTranscript).toBe(false);
    expect(window.localStorage.getItem('agent-office.current-bridge-run')).toBeNull();
    expect(new URL(window.location.href).searchParams.get('run')).toBeNull();
    expect(mocks.useRun).not.toHaveBeenCalled();
    expect(mocks.getTranscript).not.toHaveBeenCalled();
  });

  it('removes a non-selected run without changing selection or transcript', async () => {
    const transcript = transcriptFor('run-b');
    useWorkspaceStore.setState({
      runs: [runFor({ id: 'run-a' }), runFor({ id: 'run-b' }), runFor({ id: 'run-c' })],
      selectedRunId: 'run-b',
      transcript,
      currentBridgeRunId: 'run-b'
    });
    window.localStorage.setItem('agent-office.current-bridge-run', 'run-b');
    mocks.removeRun.mockResolvedValue({ ok: true });

    await useWorkspaceStore.getState().removeRun('run-a');

    const state = useWorkspaceStore.getState();
    expect(state.runs.map((run) => run.id)).toEqual(['run-b', 'run-c']);
    expect(state.selectedRunId).toBe('run-b');
    expect(state.transcript).toBe(transcript);
    expect(state.currentBridgeRunId).toBe('run-b');
    expect(window.localStorage.getItem('agent-office.current-bridge-run')).toBe('run-b');
    expect(mocks.useRun).not.toHaveBeenCalled();
    expect(mocks.getTranscript).not.toHaveBeenCalled();
  });

  it('clears persisted currentBridgeRunId when a non-selected removed run was still bound', async () => {
    useWorkspaceStore.setState({
      runs: [runFor({ id: 'run-a' }), runFor({ id: 'run-b' })],
      selectedRunId: 'run-b',
      transcript: transcriptFor('run-b'),
      currentBridgeRunId: 'run-a'
    });
    window.localStorage.setItem('agent-office.current-bridge-run', 'run-a');
    mocks.removeRun.mockResolvedValue({ ok: true });

    await useWorkspaceStore.getState().removeRun('run-a');

    expect(useWorkspaceStore.getState().selectedRunId).toBe('run-b');
    expect(useWorkspaceStore.getState().currentBridgeRunId).toBe('');
    expect(window.localStorage.getItem('agent-office.current-bridge-run')).toBeNull();
  });

  it('treats 404 as an idempotent removal and cleans the local list', async () => {
    const transcript = transcriptFor('run-a');
    useWorkspaceStore.setState({
      runs: [runFor({ id: 'run-a' }), runFor({ id: 'run-b' })],
      selectedRunId: 'run-a',
      transcript,
      currentBridgeRunId: 'run-a'
    });
    window.localStorage.setItem('agent-office.current-bridge-run', 'run-a');
    const missing = apiFailure({ error: 'run not found', code: 'not_found' }, 404);
    mocks.removeRun.mockRejectedValue(missing);
    mocks.useRun.mockResolvedValue({ ok: true });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-b'));

    await expect(useWorkspaceStore.getState().removeRun('run-a')).resolves.toEqual({
      alreadyRemoved: true
    });

    expect(useWorkspaceStore.getState().runs.map((run) => run.id)).toEqual(['run-b']);
    expect(useWorkspaceStore.getState().selectedRunId).toBe('run-b');
    expect(useWorkspaceStore.getState().transcript?.run.id).toBe('run-b');
    expect(useWorkspaceStore.getState().removingRunId).toBe('');
  });

  it('keeps runs and selection unchanged when deletion fails and rejects the error', async () => {
    const transcript = transcriptFor('run-a');
    const runs = [runFor({ id: 'run-a' }), runFor({ id: 'run-b' })];
    useWorkspaceStore.setState({
      runs,
      selectedRunId: 'run-a',
      transcript,
      currentBridgeRunId: 'run-a'
    });
    window.localStorage.setItem('agent-office.current-bridge-run', 'run-a');
    const failure = apiFailure({ error: 'bridge unavailable', code: 'internal_error' }, 500);
    mocks.removeRun.mockRejectedValue(failure);

    await expect(useWorkspaceStore.getState().removeRun('run-a')).rejects.toBe(failure);

    const state = useWorkspaceStore.getState();
    expect(state.runs).toBe(runs);
    expect(state.selectedRunId).toBe('run-a');
    expect(state.transcript).toBe(transcript);
    expect(state.currentBridgeRunId).toBe('run-a');
    expect(window.localStorage.getItem('agent-office.current-bridge-run')).toBe('run-a');
    expect(state.removingRunId).toBe('');
  });

  it('prevents duplicate in-flight requests for the same run', async () => {
    const pending = deferred<{ ok: boolean }>();
    useWorkspaceStore.setState({
      runs: [runFor({ id: 'run-a' })],
      selectedRunId: 'run-a',
      transcript: transcriptFor('run-a')
    });
    mocks.removeRun.mockReturnValue(pending.promise);

    const first = useWorkspaceStore.getState().removeRun('run-a');
    expect(useWorkspaceStore.getState().removingRunId).toBe('run-a');
    const second = useWorkspaceStore.getState().removeRun('run-a');

    await Promise.resolve();
    expect(mocks.removeRun).toHaveBeenCalledTimes(1);
    pending.resolve({ ok: true });
    await expect(Promise.all([first, second])).resolves.toEqual([
      { alreadyRemoved: false },
      { alreadyRemoved: false }
    ]);
    expect(mocks.removeRun).toHaveBeenCalledTimes(1);
    expect(useWorkspaceStore.getState().removingRunId).toBe('');
  });

  it('does not clear a newly selected run when the removed response arrives later', async () => {
    const pending = deferred<{ ok: boolean }>();
    const newTranscript = transcriptFor('run-b');
    useWorkspaceStore.setState({
      runs: [runFor({ id: 'run-a' }), runFor({ id: 'run-b' })],
      selectedRunId: 'run-a',
      transcript: transcriptFor('run-a'),
      currentBridgeRunId: 'run-a'
    });
    mocks.removeRun.mockReturnValue(pending.promise);
    mocks.useRun.mockResolvedValue({ ok: true });
    mocks.getTranscript.mockResolvedValue(newTranscript);

    const removal = useWorkspaceStore.getState().removeRun('run-a');
    await useWorkspaceStore.getState().selectRun('run-b');
    expect(useWorkspaceStore.getState().selectedRunId).toBe('run-b');

    pending.resolve({ ok: true });
    await removal;

    const state = useWorkspaceStore.getState();
    expect(state.runs.map((run) => run.id)).toEqual(['run-b']);
    expect(state.selectedRunId).toBe('run-b');
    expect(state.transcript).toBe(newTranscript);
    expect(state.currentBridgeRunId).toBe('run-b');
    expect(window.localStorage.getItem('agent-office.current-bridge-run')).toBe('run-b');
  });

  it('yields to a pending user switch instead of auto-selecting a fallback', async () => {
    const removalPending = deferred<{ ok: boolean }>();
    const useRunPending = deferred<{ ok: boolean }>();
    const nextTranscript = transcriptFor('run-b');
    useWorkspaceStore.setState({
      runs: [runFor({ id: 'run-a' }), runFor({ id: 'run-b' })],
      selectedRunId: 'run-a',
      transcript: transcriptFor('run-a'),
      currentBridgeRunId: 'run-a'
    });
    mocks.removeRun.mockReturnValue(removalPending.promise);
    mocks.useRun.mockReturnValue(useRunPending.promise);
    mocks.getTranscript.mockResolvedValue(nextTranscript);

    const removal = useWorkspaceStore.getState().removeRun('run-a');
    const switching = useWorkspaceStore.getState().selectRun('run-b');
    removalPending.resolve({ ok: true });
    await removal;

    expect(useWorkspaceStore.getState().runs.map((run) => run.id)).toEqual(['run-b']);
    expect(useWorkspaceStore.getState().selectedRunId).toBe('');
    expect(useWorkspaceStore.getState().transcript).toBeNull();
    expect(mocks.useRun).toHaveBeenCalledTimes(1);

    useRunPending.resolve({ ok: true });
    await switching;
    expect(useWorkspaceStore.getState().selectedRunId).toBe('run-b');
    expect(useWorkspaceStore.getState().transcript).toBe(nextTranscript);
  });
});

describe('workspaceStore.toggleRunPaused', () => {
  it('pauses a running run, blocks duplicate clicks, updates summaries and refreshes', async () => {
    const running = runFor();
    const paused = runFor({ status: 'paused', auto: false });
    useWorkspaceStore.setState({
      runs: [running],
      transcript: { run: running }
    });
    let finishPause!: (value: { run: RunSummary }) => void;
    mocks.pauseRun.mockReturnValue(
      new Promise<{ run: RunSummary }>((resolve) => {
        finishPause = resolve;
      })
    );
    mocks.listRuns.mockResolvedValue({ runs: [paused] });
    mocks.getTranscript.mockResolvedValue({ run: paused });

    const pending = useWorkspaceStore.getState().toggleRunPaused('run-a');
    expect(useWorkspaceStore.getState().switchingPause).toBe(true);
    expect(useWorkspaceStore.getState().pausingRunId).toBe('run-a');
    expect(mocks.pauseRun).toHaveBeenCalledWith('run-a');

    await useWorkspaceStore.getState().toggleRunPaused('run-a');
    expect(mocks.pauseRun).toHaveBeenCalledTimes(1);

    finishPause({ run: paused });
    await pending;

    const state = useWorkspaceStore.getState();
    expect(state.switchingPause).toBe(false);
    expect(state.pausingRunId).toBe('');
    expect(state.runs[0]).toMatchObject({ status: 'paused', auto: false });
    expect(state.transcript?.run).toMatchObject({ status: 'paused', auto: false });
    expect(mocks.getTranscript).toHaveBeenCalledWith('run-a');
    expect(mocks.listRuns).toHaveBeenCalledTimes(1);
  });

  it('keeps run state and reports an error when pausing fails', async () => {
    const running = runFor({ auto: true });
    useWorkspaceStore.setState({
      runs: [running],
      transcript: { run: running }
    });
    mocks.pauseRun.mockRejectedValue(new Error('bridge unavailable'));

    await expect(useWorkspaceStore.getState().toggleRunPaused('run-a')).resolves.toBeUndefined();

    const state = useWorkspaceStore.getState();
    expect(state.error).toBe('暂停调度失败：bridge unavailable');
    expect(state.runs[0]).toMatchObject({ status: 'running', auto: true });
    expect(state.transcript?.run).toMatchObject({ status: 'running', auto: true });
    expect(state.switchingPause).toBe(false);
    expect(mocks.getTranscript).not.toHaveBeenCalled();
  });

  it('resumes when auto is false and applies the returned run', async () => {
    const paused = runFor({ status: 'running', auto: false });
    const running = runFor({ status: 'running', auto: true });
    useWorkspaceStore.setState({
      runs: [paused],
      transcript: { run: paused }
    });
    mocks.startRun.mockResolvedValue({ run: running });
    mocks.listRuns.mockResolvedValue({ runs: [running] });
    mocks.getTranscript.mockResolvedValue({ run: running });

    await useWorkspaceStore.getState().toggleRunPaused('run-a');

    expect(mocks.startRun).toHaveBeenCalledWith('run-a');
    expect(useWorkspaceStore.getState().runs[0].auto).toBe(true);
    expect(useWorkspaceStore.getState().transcript?.run.auto).toBe(true);
  });

  it('treats status paused as paused even when auto is still true', async () => {
    const paused = runFor({ status: 'paused', auto: true });
    useWorkspaceStore.setState({
      runs: [paused],
      transcript: { run: paused }
    });
    mocks.startRun.mockResolvedValue({ run: runFor({ status: 'running', auto: true }) });
    mocks.listRuns.mockResolvedValue({ runs: [paused] });
    mocks.getTranscript.mockResolvedValue({ run: paused });

    await useWorkspaceStore.getState().toggleRunPaused('run-a');

    expect(mocks.startRun).toHaveBeenCalledWith('run-a');
    expect(mocks.pauseRun).not.toHaveBeenCalled();
  });
});

describe('workspaceStore.refreshUnread', () => {
  it('updates the selected run unread count on success', async () => {
    useWorkspaceStore.setState({ unreadCount: 1 });
    mocks.getMailbox.mockResolvedValue({ messages: [], unreadCount: 4 });

    await useWorkspaceStore.getState().refreshUnread();

    expect(mocks.getMailbox).toHaveBeenCalledWith('run-a');
    expect(useWorkspaceStore.getState().unreadCount).toBe(4);
    expect(useWorkspaceStore.getState().error).toBe('');
  });

  it('silently keeps the previous count and error state when mailbox fails', async () => {
    useWorkspaceStore.setState({ unreadCount: 6, error: '' });
    mocks.getMailbox.mockRejectedValue(new Error('mailbox down'));

    await expect(useWorkspaceStore.getState().refreshUnread()).resolves.toBeUndefined();

    expect(useWorkspaceStore.getState().unreadCount).toBe(6);
    expect(useWorkspaceStore.getState().error).toBe('');
  });

  it('refreshes runs and transcript even when the mailbox request fails', async () => {
    useWorkspaceStore.setState({ unreadCount: 6 });
    mocks.listRuns.mockResolvedValue({ runs: [runFor({ objective: '已刷新' })] });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-a'));
    mocks.getMailbox.mockRejectedValue(new Error('mailbox down'));

    await useWorkspaceStore.getState().refreshAll();

    expect(useWorkspaceStore.getState().runs[0].objective).toBe('已刷新');
    expect(useWorkspaceStore.getState().transcript?.run.id).toBe('run-a');
    expect(useWorkspaceStore.getState().unreadCount).toBe(6);
    expect(useWorkspaceStore.getState().error).toBe('');
  });
});

describe('workspaceStore.sendMessage priority', () => {
  it('passes explicit priority through and defaults missing priority to normal', async () => {
    mocks.sendMessage.mockResolvedValue({ action: 'delivered' });
    mocks.listRuns.mockResolvedValue({ runs: [runFor()] });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-a'));

    await useWorkspaceStore.getState().sendMessage({
      text: '紧急消息',
      priority: 'urgent'
    });
    expect(mocks.sendMessage).toHaveBeenNthCalledWith(
      1,
      'run-a',
      expect.objectContaining({ text: '紧急消息', priority: 'urgent' })
    );

    await useWorkspaceStore.getState().sendMessage({ text: '普通消息' });
    expect(mocks.sendMessage).toHaveBeenNthCalledWith(
      2,
      'run-a',
      expect.objectContaining({ text: '普通消息', priority: 'normal' })
    );
    expect(useWorkspaceStore.getState().composerNotice).toBe('已提交');
  });
});

describe('workspaceStore.buildSendPayload reply context', () => {
  it('passes non-empty threadId and parentMessageId through', () => {
    const payload = buildSendPayload({
      text: '回复父消息',
      threadId: '  thr-reply-1  ',
      parentMessageId: '  qmsg-parent-1  '
    });

    expect(payload).toMatchObject({
      text: '回复父消息',
      target: 'coordinator',
      mode: 'immediate',
      priority: 'normal',
      threadId: 'thr-reply-1',
      parentMessageId: 'qmsg-parent-1'
    });
  });

  it('omits missing or blank threadId and parentMessageId', () => {
    const payload = buildSendPayload({
      text: '普通消息',
      threadId: '   ',
      parentMessageId: ''
    });

    expect(payload).not.toHaveProperty('threadId');
    expect(payload).not.toHaveProperty('parentMessageId');
    expect(payload.priority).toBe('normal');
    expect(payload.requestId).toMatch(/^web-/);
  });

  it('preserves an explicit offline requestId for idempotent retries', async () => {
    const input = {
      text: '离线重试',
      target: 'coordinator',
      requestId: 'offline-request-1'
    };
    expect(buildSendPayload(input)).toMatchObject({
      text: '离线重试',
      target: 'coordinator',
      requestId: 'offline-request-1'
    });
    mocks.sendMessage.mockResolvedValue({ action: 'delivered' });
    mocks.listRuns.mockResolvedValue({ runs: [runFor()] });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-a'));
    await useWorkspaceStore.getState().sendMessage(input);
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      'run-a',
      expect.objectContaining({ requestId: 'offline-request-1' })
    );
  });
});

describe('workspaceStore.buildSendPayload route', () => {
  it('trims an explicit route and omits single-target fields while keeping one requestId', () => {
    const payload = buildSendPayload({
      text: '路由消息',
      target: 'dispatch-worker-1',
      route: '  @all  ',
      mode: 'queue',
      priority: 'urgent',
      threadId: '  thr-route  ',
      parentMessageId: '  qmsg-route  ',
      providerId: 'openai',
      model: 'gpt-5.1',
      effort: 'xhigh'
    });

    expect(payload).toMatchObject({
      text: '路由消息',
      route: '@all',
      mode: 'queue',
      priority: 'urgent',
      threadId: 'thr-route',
      parentMessageId: 'qmsg-route',
      providerId: 'openai',
      model: 'gpt-5.1',
      effort: 'xhigh'
    });
    expect(payload).not.toHaveProperty('target');
    expect(payload).not.toHaveProperty('dispatchId');
    expect(payload.requestId).toMatch(/^web-/);
    expect(Object.keys(payload).filter((key) => key === 'requestId')).toHaveLength(1);
  });

  it('falls back to the existing direct-target payload for a blank route', () => {
    const payload = buildSendPayload({
      text: '定向消息',
      target: '  dispatch-worker-1  ',
      route: '   '
    });

    expect(payload.target).toBe('dispatch-worker-1');
    expect(payload.dispatchId).toBe('dispatch-worker-1');
    expect(payload).not.toHaveProperty('route');
  });
});

describe('workspaceStore.sendMessage routed receipts', () => {
  it('summarizes all successful route deliveries with delivered and queued counts', async () => {
    mocks.sendMessage.mockResolvedValue({
      ok: true,
      route: { selector: '@all' },
      count: 3,
      deliveries: [
        { target: 'worker-1', status: 'delivered', ok: true },
        { target: 'worker-2', status: 'delivered', ok: true },
        { target: 'worker-3', status: 'queued', ok: true, deferred: true }
      ]
    });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-a'));
    mocks.listRuns.mockResolvedValue({ runs: [runFor()] });

    await useWorkspaceStore.getState().sendMessage({ text: '全体注意', route: '@all' });

    const sentPayload = mocks.sendMessage.mock.calls[0][1];
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      'run-a',
      expect.objectContaining({ text: '全体注意', route: '@all' })
    );
    expect(sentPayload).not.toHaveProperty('target');
    expect(useWorkspaceStore.getState().composerNotice).toBe(
      '已群发 @all：3 个目标（2 已投递，1 排队）'
    );
    expect(useWorkspaceStore.getState().composerError).toBe('');
  });

  it('keeps partial failures visible in composerError while returning a routed success notice', async () => {
    mocks.sendMessage.mockResolvedValue({
      ok: true,
      route: { selector: '@all' },
      count: 2,
      deliveries: [
        {
          target: 'worker-1',
          message: { targetLabel: 'codex' },
          status: 'delivered',
          ok: true
        },
        {
          target: 'worker-2',
          message: { targetLabel: 'gemini' },
          status: 'failed',
          ok: false,
          error: 'runner unavailable',
          code: 'worker_start_failed'
        }
      ]
    });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-a'));
    mocks.listRuns.mockResolvedValue({ runs: [runFor()] });

    await expect(
      useWorkspaceStore.getState().sendMessage({ text: '部分投递', route: '@all' })
    ).resolves.toBeUndefined();

    const state = useWorkspaceStore.getState();
    expect(state.composerNotice).toBe('已群发 @all：2 个目标（1 已投递，1 失败）');
    expect(state.composerError).toContain('路由 @all 部分失败');
    expect(state.composerError).toContain('2 个目标中 1 个成功、1 个失败');
    expect(state.composerError).toContain('gemini');
    expect(state.composerError).toContain('runner unavailable');
    expect(state.composerError).toContain('worker_start_failed');
  });

  it('builds a Chinese failure summary from ApiError.payload.deliveries when every target fails', async () => {
    const failure = apiFailure({
      ok: false,
      error: 'routed delivery failed',
      code: 'worker_start_failed',
      route: { selector: '@all' },
      deliveries: [
        {
          target: 'worker-1',
          message: { targetLabel: 'codex' },
          status: 'failed',
          ok: false,
          httpStatus: 502,
          error: 'runner unavailable',
          code: 'worker_start_failed'
        },
        {
          target: 'worker-2',
          message: { targetLabel: 'gemini' },
          status: 'failed',
          ok: false,
          httpStatus: 502,
          error: 'runner unavailable',
          code: 'worker_start_failed'
        }
      ]
    });
    mocks.sendMessage.mockRejectedValue(failure);

    await expect(
      useWorkspaceStore.getState().sendMessage({ text: '全部失败', route: '@all' })
    ).rejects.toBe(failure);

    const state = useWorkspaceStore.getState();
    expect(state.sending).toBe(false);
    expect(state.composerNotice).toBe('');
    expect(state.composerError).toContain('路由 @all 投递失败：2 个目标全部失败');
    expect(state.composerError).toContain('codex');
    expect(state.composerError).toContain('gemini');
    expect(state.composerError).toContain('runner unavailable');
    expect(state.composerError).toContain('worker_start_failed');
  });

  it('uses concise legacy notices for a single routed delivery that is delivered or queued', async () => {
    mocks.sendMessage.mockResolvedValueOnce({
      ok: true,
      route: { selector: '@agent:codex' },
      deliveries: [{ target: 'worker-1', status: 'delivered', ok: true }]
    });
    await useWorkspaceStore.getState().sendMessage({ text: '单目标路由', route: '@agent:codex' });
    expect(useWorkspaceStore.getState().composerNotice).toBe('已投递');
    expect(useWorkspaceStore.getState().composerError).toBe('');

    mocks.sendMessage.mockResolvedValueOnce({
      ok: true,
      route: { selector: '@idle' },
      deliveries: [{ target: 'worker-1', status: 'queued', ok: true, deferred: true }]
    });
    await useWorkspaceStore.getState().sendMessage({ text: '空闲目标排队', route: '@idle' });
    expect(useWorkspaceStore.getState().composerNotice).toBe('已加入队列');
  });
});

describe('workspaceStore.createRun unread reset', () => {
  it('resets unread before loading the new run and tolerates mailbox failure', async () => {
    useWorkspaceStore.setState({ unreadCount: 9 });
    const created = runFor({ id: 'run-new', objective: '新运行', unreadCount: 0 });
    mocks.createRun.mockResolvedValue({ run: created });
    mocks.useRun.mockResolvedValue({ ok: true });
    mocks.listRuns.mockResolvedValue({ runs: [created] });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-new'));
    mocks.getMailbox.mockRejectedValue(new Error('mailbox down'));

    await useWorkspaceStore.getState().createRun({
      objective: '新运行',
      workspaceId: 'workspace-1'
    });

    expect(mocks.getMailbox).toHaveBeenCalledWith('run-new');
    expect(useWorkspaceStore.getState().unreadCount).toBe(0);
    expect(useWorkspaceStore.getState().error).toBe('');
  });

  it('forwards selected remote host placement in the create-run payload', async () => {
    const created = runFor({ id: 'run-remote', objective: '远程运行', unreadCount: 0 });
    mocks.createRun.mockResolvedValue({ run: created });
    mocks.useRun.mockResolvedValue({ ok: true });
    mocks.listRuns.mockResolvedValue({ runs: [created] });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-remote'));
    mocks.getMailbox.mockResolvedValue({ unreadCount: 0 });

    await useWorkspaceStore.getState().createRun({
      objective: '远程运行',
      workspaceId: 'workspace-1',
      hostId: 'host-office',
      environment: 'office',
      transport: 'lan'
    });

    expect(mocks.createRun).toHaveBeenCalledWith(
      expect.objectContaining({
        objective: '远程运行',
        workspaceId: 'workspace-1',
        hostId: 'host-office',
        environment: 'office',
        transport: 'lan'
      })
    );
  });
});

describe('workspaceStore refresh loading and concurrency', () => {
  it('keeps visible loading flags clear during a silent background refresh', async () => {
    const runsPending = deferred<{ runs: RunSummary[] }>();
    const transcriptPending = deferred<Transcript>();
    mocks.listRuns.mockReturnValueOnce(runsPending.promise);
    mocks.getTranscript.mockReturnValueOnce(transcriptPending.promise);
    mocks.getMailbox.mockResolvedValue({ unreadCount: 0 });

    const pending = useWorkspaceStore.getState().refreshAll({ silent: true });

    expect(useWorkspaceStore.getState().loadingRuns).toBe(false);
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(false);

    runsPending.resolve({ runs: [runFor({ objective: '后台运行列表' })] });
    transcriptPending.resolve({
      run: { id: 'run-a', objective: '后台会话', unreadCount: 0 }
    });
    await pending;

    expect(useWorkspaceStore.getState().loadingRuns).toBe(false);
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(false);
    expect(useWorkspaceStore.getState().runs[0].objective).toBe('后台运行列表');
    expect(useWorkspaceStore.getState().transcript?.run.objective).toBe('后台会话');
  });

  it('sets visible loading immediately and clears it after success or failure', async () => {
    const runsPending = deferred<{ runs: RunSummary[] }>();
    const transcriptPending = deferred<Transcript>();
    mocks.listRuns.mockReturnValueOnce(runsPending.promise);
    mocks.getTranscript.mockReturnValueOnce(transcriptPending.promise);
    mocks.getMailbox.mockResolvedValue({ unreadCount: 0 });

    const pending = useWorkspaceStore.getState().refreshAll();

    expect(useWorkspaceStore.getState().loadingRuns).toBe(true);
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(true);

    runsPending.resolve({ runs: [runFor({ objective: '手动刷新列表' })] });
    transcriptPending.resolve({
      run: { id: 'run-a', objective: '手动刷新会话', unreadCount: 0 }
    });
    await pending;

    expect(useWorkspaceStore.getState().loadingRuns).toBe(false);
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(false);
    expect(useWorkspaceStore.getState().runs[0].objective).toBe('手动刷新列表');
    expect(useWorkspaceStore.getState().transcript?.run.objective).toBe('手动刷新会话');

    useWorkspaceStore.setState({ transcript: null, error: '' });
    mocks.getTranscript.mockRejectedValueOnce(new Error('transcript down'));
    await useWorkspaceStore.getState().refreshTranscript(true);
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(false);
    expect(useWorkspaceStore.getState().error).toBe('transcript down');
  });

  it('lets a newer manual refresh win when a silent refresh resolves later', async () => {
    const backgroundRuns = deferred<{ runs: RunSummary[] }>();
    const backgroundTranscript = deferred<Transcript>();
    const manualRuns = deferred<{ runs: RunSummary[] }>();
    const manualTranscript = deferred<Transcript>();
    mocks.listRuns
      .mockReturnValueOnce(backgroundRuns.promise)
      .mockReturnValueOnce(manualRuns.promise);
    mocks.getTranscript
      .mockReturnValueOnce(backgroundTranscript.promise)
      .mockReturnValueOnce(manualTranscript.promise);
    mocks.getMailbox.mockResolvedValue({ unreadCount: 0 });

    const background = useWorkspaceStore.getState().refreshAll({ silent: true });
    expect(useWorkspaceStore.getState().loadingRuns).toBe(false);
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(false);

    const manual = useWorkspaceStore.getState().refreshAll();
    expect(useWorkspaceStore.getState().loadingRuns).toBe(true);
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(true);

    manualRuns.resolve({ runs: [runFor({ objective: '最新列表' })] });
    manualTranscript.resolve({
      run: { id: 'run-a', objective: '最新会话', unreadCount: 0 }
    });
    await manual;
    expect(useWorkspaceStore.getState().loadingRuns).toBe(false);
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(false);
    expect(useWorkspaceStore.getState().runs[0].objective).toBe('最新列表');
    expect(useWorkspaceStore.getState().transcript?.run.objective).toBe('最新会话');

    backgroundRuns.resolve({ runs: [runFor({ objective: '过期列表' })] });
    backgroundTranscript.resolve({
      run: { id: 'run-a', objective: '过期会话', unreadCount: 0 }
    });
    await background;

    expect(useWorkspaceStore.getState().runs[0].objective).toBe('最新列表');
    expect(useWorkspaceStore.getState().transcript?.run.objective).toBe('最新会话');
    expect(useWorkspaceStore.getState().loadingRuns).toBe(false);
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(false);
  });

  it('switches runs during an in-flight transcript refresh and ignores the old run response', async () => {
    const oldTranscript = deferred<Transcript>();
    const newTranscript = deferred<Transcript>();
    mocks.getTranscript
      .mockReturnValueOnce(oldTranscript.promise)
      .mockReturnValueOnce(newTranscript.promise);
    useWorkspaceStore.setState({ runs: [runFor({ id: 'run-b', unreadCount: 0 })] });

    const oldRefresh = useWorkspaceStore.getState().refreshTranscript(true);
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(true);

    const switching = useWorkspaceStore.getState().selectRun('run-b', true);
    expect(mocks.useRun).not.toHaveBeenCalled();
    expect(mocks.getTranscript).toHaveBeenCalledWith('run-b');
    expect(useWorkspaceStore.getState().selectedRunId).toBe('run-b');
    expect(useWorkspaceStore.getState().transcript).toBeNull();
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(true);

    oldTranscript.resolve(transcriptFor('run-a'));
    await oldRefresh;
    expect(useWorkspaceStore.getState().selectedRunId).toBe('run-b');
    expect(useWorkspaceStore.getState().transcript).toBeNull();
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(true);

    newTranscript.resolve(transcriptFor('run-b'));
    await switching;
    expect(useWorkspaceStore.getState().selectedRunId).toBe('run-b');
    expect(useWorkspaceStore.getState().transcript?.run.id).toBe('run-b');
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(false);
  });

  it('fetches the initial transcript without waiting for slow metadata probes', async () => {
    useWorkspaceStore.setState({
      runs: [],
      selectedRunId: '',
      transcript: null,
      metaLoaded: false,
      loadingRuns: false,
      loadingTranscript: false
    });
    const workspaces = deferred<{ workspaces: never[] }>();
    const agents = deferred<{ agents: never[] }>();
    const providers = deferred<{ providers: never[] }>();
    mocks.listRuns.mockResolvedValue({ runs: [runFor()] });
    mocks.listWorkspaces.mockReturnValue(workspaces.promise);
    mocks.listLocalAgents.mockReturnValue(agents.promise);
    mocks.listProviders.mockReturnValue(providers.promise);
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-a'));
    mocks.getMailbox.mockResolvedValue({ unreadCount: 0 });

    const pending = useWorkspaceStore.getState().init();

    await vi.waitFor(() => {
      expect(mocks.listWorkspaces).toHaveBeenCalled();
      expect(useWorkspaceStore.getState().transcript?.run.id).toBe('run-a');
      expect(useWorkspaceStore.getState().loadingTranscript).toBe(false);
    });
    // Transcript is already visible while metadata probes are still pending.
    expect(mocks.getTranscript).toHaveBeenCalledTimes(1);
    expect(useWorkspaceStore.getState().metaLoaded).toBe(false);

    workspaces.resolve({ workspaces: [] });
    agents.resolve({ agents: [] });
    providers.resolve({ providers: [] });
    await pending;

    expect(useWorkspaceStore.getState().metaLoaded).toBe(true);
    expect(useWorkspaceStore.getState().transcript?.run.id).toBe('run-a');
  });

  it('loads paired hosts during metadata init and refreshes them explicitly', async () => {
    useWorkspaceStore.setState({
      runs: [],
      selectedRunId: '',
      transcript: null,
      metaLoaded: false,
      hosts: []
    });
    mocks.listRuns.mockResolvedValue({ runs: [] });
    mocks.listWorkspaces.mockResolvedValue({ workspaces: [] });
    mocks.listLocalAgents.mockResolvedValue({ agents: [] });
    mocks.listProviders.mockResolvedValue({ providers: [] });
    mocks.getHosts.mockResolvedValueOnce({
      hosts: [
        {
          id: 'host-office',
          name: 'Office Mac',
          environment: 'office',
          transport: 'lan',
          status: 'online',
          scope: 'supervised',
          authorized: true,
          enabled: true
        }
      ]
    });

    await useWorkspaceStore.getState().init();
    expect(useWorkspaceStore.getState().hosts[0].id).toBe('host-office');

    mocks.getHosts.mockResolvedValueOnce({
      hosts: [{ id: 'host-office', status: 'offline', scope: 'supervised' }]
    });
    await useWorkspaceStore.getState().refreshHosts();
    expect(useWorkspaceStore.getState().hosts[0].status).toBe('offline');
  });

  it('falls back to the first active run when ?run= points at a removed run', async () => {
    useWorkspaceStore.setState({
      runs: [],
      selectedRunId: 'run-removed',
      transcript: null,
      metaLoaded: true,
      loadingRuns: false,
      loadingTranscript: false,
      error: '旧错误'
    });
    window.history.replaceState(null, '', '/?run=run-removed');
    mocks.listRuns.mockResolvedValue({ runs: [runFor({ id: 'run-live', unreadCount: 0 })] });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-live'));
    mocks.getMailbox.mockResolvedValue({ unreadCount: 0 });

    await useWorkspaceStore.getState().init();

    const state = useWorkspaceStore.getState();
    expect(state.selectedRunId).toBe('run-live');
    expect(state.transcript?.run.id).toBe('run-live');
    expect(state.error).toBe('');
    expect(new URL(window.location.href).searchParams.get('run')).toBe('run-live');
    expect(mocks.getTranscript).toHaveBeenCalledWith('run-live');
  });

  it('falls back when the selected run disappears during polling', async () => {
    useWorkspaceStore.setState({
      runs: [runFor({ id: 'run-a' }), runFor({ id: 'run-b', unreadCount: 0 })],
      selectedRunId: 'run-a',
      transcript: transcriptFor('run-a'),
      currentBridgeRunId: 'run-a',
      unreadCount: 3
    });
    window.localStorage.setItem('agent-office.current-bridge-run', 'run-a');
    window.history.replaceState(null, '', '/?run=run-a');
    mocks.listRuns.mockResolvedValue({ runs: [runFor({ id: 'run-b', unreadCount: 0 })] });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-b'));

    await useWorkspaceStore.getState().refreshRuns(true);

    expect(useWorkspaceStore.getState().selectedRunId).toBe('run-b');
    expect(useWorkspaceStore.getState().currentBridgeRunId).toBe('');
    expect(window.localStorage.getItem('agent-office.current-bridge-run')).toBeNull();
    expect(new URL(window.location.href).searchParams.get('run')).toBe('run-b');
    await vi.waitFor(() => {
      expect(useWorkspaceStore.getState().transcript?.run.id).toBe('run-b');
    });
    expect(mocks.getTranscript).toHaveBeenCalledWith('run-b');
    expect(useWorkspaceStore.getState().unreadCount).toBe(0);
  });

  it('refreshes the run list and falls back when the transcript returns 404', async () => {
    useWorkspaceStore.setState({
      runs: [runFor({ id: 'run-a' }), runFor({ id: 'run-b', unreadCount: 0 })],
      selectedRunId: 'run-a',
      transcript: null,
      loadingTranscript: false
    });
    window.history.replaceState(null, '', '/?run=run-a');
    mocks.getTranscript
      .mockRejectedValueOnce(apiFailure({ error: 'run not found', code: 'not_found' }, 404))
      .mockResolvedValue(transcriptFor('run-b'));
    mocks.listRuns.mockResolvedValue({ runs: [runFor({ id: 'run-b', unreadCount: 0 })] });
    mocks.getMailbox.mockResolvedValue({ unreadCount: 0 });

    await useWorkspaceStore.getState().refreshTranscript(true);

    await vi.waitFor(() => {
      expect(useWorkspaceStore.getState().selectedRunId).toBe('run-b');
      expect(useWorkspaceStore.getState().transcript?.run.id).toBe('run-b');
    });
    expect(mocks.listRuns).toHaveBeenCalled();
    expect(useWorkspaceStore.getState().error).toBe('');
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(false);
  });
});

describe('workspaceStore goals', () => {
  const activeGoal = {
    criteria: '完成目标',
    verifyCommand: 'pnpm test',
    maxIterations: 5,
    iterations: 0,
    status: 'active',
    lastCheck: null,
    history: [],
    createdAt: '2026-12-16T09:00:00Z',
    updatedAt: '2026-12-16T09:00:00Z'
  };

  it('setRunGoal 成功后立即同步 runs 与 transcript，且不等待 transcript 刷新', async () => {
    const updated = { ...activeGoal, criteria: '新的完成标准', updatedAt: '2026-12-16T09:01:00Z' };
    useWorkspaceStore.setState({
      runs: [runFor()],
      transcript: { run: { ...runFor(), goal: null } }
    });
    mocks.setRunGoal.mockResolvedValue({ goal: updated });

    const result = await useWorkspaceStore.getState().setRunGoal('run-a', {
      criteria: '新的完成标准',
      verifyCommand: 'pnpm test',
      maxIterations: 5
    });

    expect(mocks.setRunGoal).toHaveBeenCalledWith('run-a', {
      criteria: '新的完成标准',
      verifyCommand: 'pnpm test',
      maxIterations: 5
    });
    expect(result).toEqual(updated);
    expect(useWorkspaceStore.getState().transcript?.run.goal).toEqual(updated);
    expect(useWorkspaceStore.getState().runs[0].goal).toEqual(updated);
    expect(mocks.getTranscript).not.toHaveBeenCalled();
  });

  it('setRunGoal 失败时拒绝并保留旧状态', async () => {
    const previous = { ...activeGoal, criteria: '旧目标' };
    useWorkspaceStore.setState({
      runs: [runFor({ goal: previous })],
      transcript: { run: { ...runFor(), goal: previous } }
    });
    const failure = apiFailure(
      { error: 'criteria must not be empty', code: 'bad_goal_criteria' },
      400
    );
    mocks.setRunGoal.mockRejectedValue(failure);

    await expect(
      useWorkspaceStore.getState().setRunGoal('run-a', { criteria: '', maxIterations: 5 })
    ).rejects.toBe(failure);
    expect(useWorkspaceStore.getState().transcript?.run.goal).toEqual(previous);
    expect(useWorkspaceStore.getState().runs[0].goal).toEqual(previous);
  });

  it('toggleRunGoalPause 按当前状态推导暂停与继续，并同步返回状态', async () => {
    useWorkspaceStore.setState({
      runs: [runFor({ goal: activeGoal })],
      transcript: { run: { ...runFor(), goal: activeGoal } }
    });
    const paused = { ...activeGoal, status: 'paused' };
    mocks.pauseRunGoal.mockResolvedValueOnce({ goal: paused });

    await useWorkspaceStore.getState().toggleRunGoalPause('run-a');
    expect(mocks.pauseRunGoal).toHaveBeenCalledWith('run-a', true);
    expect(useWorkspaceStore.getState().transcript?.run.goal?.status).toBe('paused');

    mocks.pauseRunGoal.mockResolvedValueOnce({ goal: activeGoal });
    await useWorkspaceStore.getState().toggleRunGoalPause('run-a');
    expect(mocks.pauseRunGoal).toHaveBeenLastCalledWith('run-a', false);
    expect(useWorkspaceStore.getState().transcript?.run.goal?.status).toBe('active');
  });

  it('toggleRunGoalPause 失败时不修改状态并拒绝', async () => {
    useWorkspaceStore.setState({
      runs: [runFor({ goal: activeGoal })],
      transcript: { run: { ...runFor(), goal: activeGoal } }
    });
    mocks.pauseRunGoal.mockRejectedValue(
      apiFailure({ error: 'goal is already terminal', code: 'goal_terminal' }, 409)
    );

    await expect(useWorkspaceStore.getState().toggleRunGoalPause('run-a', true)).rejects.toThrow(
      'goal is already terminal'
    );
    expect(useWorkspaceStore.getState().transcript?.run.goal?.status).toBe('active');
  });

  it('clearRunGoal 成功后更新为 cleared 状态', async () => {
    const cleared = { ...activeGoal, status: 'cleared' };
    useWorkspaceStore.setState({
      runs: [runFor({ goal: activeGoal })],
      transcript: { run: { ...runFor(), goal: activeGoal } }
    });
    mocks.clearRunGoal.mockResolvedValue({ goal: cleared });

    await expect(useWorkspaceStore.getState().clearRunGoal('run-a')).resolves.toEqual(cleared);
    expect(useWorkspaceStore.getState().transcript?.run.goal?.status).toBe('cleared');
    expect(useWorkspaceStore.getState().runs[0].goal?.status).toBe('cleared');
  });
});

describe('workspaceStore checkpoints', () => {
  const checkpoint = {
    id: 'cp-1',
    runId: 'run-a',
    label: '基线',
    kind: 'manual',
    createdAt: '2026-12-16T09:00:00Z',
    head: '1111111111111111111111111111111111111111',
    commit: '2222222222222222222222222222222222222222',
    branch: 'feature/checkpoints',
    fileCount: 2
  };

  it('createRunCheckpoint trim 标签、返回结果，空标签省略参数；失败时拒绝', async () => {
    mocks.createCheckpoint.mockResolvedValueOnce({ checkpoint });
    await expect(
      useWorkspaceStore.getState().createRunCheckpoint('run-a', '  基线  ')
    ).resolves.toEqual(checkpoint);
    expect(mocks.createCheckpoint).toHaveBeenCalledWith('run-a', '基线');

    mocks.createCheckpoint.mockResolvedValueOnce({ checkpoint });
    await useWorkspaceStore.getState().createRunCheckpoint('run-a', '   ');
    expect(mocks.createCheckpoint).toHaveBeenLastCalledWith('run-a');

    const failure = new Error('run_busy (409)：busy');
    mocks.createCheckpoint.mockRejectedValueOnce(failure);
    await expect(useWorkspaceStore.getState().createRunCheckpoint('run-a')).rejects.toBe(failure);
  });

  it('restoreRunCheckpoint 非阻塞返回，并在后台刷新 transcript', async () => {
    const safetyCheckpoint = {
      ...checkpoint,
      id: 'cp-safety',
      label: '恢复前自动保存',
      kind: 'safety'
    };
    const response = {
      restored: { ...checkpoint, restoredAt: '2026-12-16T10:00:00Z' },
      safetyCheckpoint,
      head: checkpoint.head
    };
    mocks.restoreCheckpoint.mockResolvedValue(response);
    const transcriptPending = deferred<Transcript>();
    mocks.getTranscript.mockReturnValue(transcriptPending.promise);
    useWorkspaceStore.setState({ transcript: null, loadingTranscript: false });

    await expect(
      useWorkspaceStore.getState().restoreRunCheckpoint('run-a', 'cp-1')
    ).resolves.toEqual(response);
    expect(mocks.restoreCheckpoint).toHaveBeenCalledWith('run-a', 'cp-1');
    expect(mocks.getTranscript).toHaveBeenCalledWith('run-a');
    expect(useWorkspaceStore.getState().transcript).toBeNull();
    expect(useWorkspaceStore.getState().loadingTranscript).toBe(false);

    transcriptPending.resolve(transcriptFor('run-a'));
    await vi.waitFor(() => expect(useWorkspaceStore.getState().transcript?.run.id).toBe('run-a'));
  });

  it('restoreRunCheckpoint 失败时不刷新 transcript 并拒绝', async () => {
    const failure = apiFailure({ error: 'worktree is shared', code: 'worktree_shared' }, 409);
    mocks.restoreCheckpoint.mockRejectedValue(failure);

    await expect(useWorkspaceStore.getState().restoreRunCheckpoint('run-a', 'cp-1')).rejects.toBe(
      failure
    );
    expect(mocks.getTranscript).not.toHaveBeenCalled();
  });

  it('deleteRunCheckpoint 透传结果与错误', async () => {
    mocks.deleteCheckpoint.mockResolvedValue({ deleted: true });
    await expect(
      useWorkspaceStore.getState().deleteRunCheckpoint('run-a', 'cp-1')
    ).resolves.toEqual({ deleted: true });
    expect(mocks.deleteCheckpoint).toHaveBeenCalledWith('run-a', 'cp-1');

    const failure = new Error('not_found (404)：missing');
    mocks.deleteCheckpoint.mockRejectedValueOnce(failure);
    await expect(useWorkspaceStore.getState().deleteRunCheckpoint('run-a', 'missing')).rejects.toBe(
      failure
    );
  });
});

describe('workspaceStore dispatch actions', () => {
  it('retryDispatch sends an empty body and silently refreshes the transcript', async () => {
    const refreshed: Transcript = {
      ...transcriptFor('run-a'),
      dispatches: [
        { id: 'dispatch-failed', status: 'failed' },
        { id: 'dispatch-retry', status: 'running', retryOf: 'dispatch-failed' }
      ]
    };
    const response = {
      dispatch: { id: 'dispatch-retry', status: 'running', retryOf: 'dispatch-failed' }
    };
    mocks.retryDispatch.mockResolvedValue(response);
    mocks.getTranscript.mockResolvedValue(refreshed);
    useWorkspaceStore.setState({ composerError: 'keep composer untouched' });

    await useWorkspaceStore.getState().retryDispatch(' dispatch-failed ');

    expect(mocks.retryDispatch).toHaveBeenCalledWith('dispatch-failed', {});
    expect(mocks.getTranscript).toHaveBeenCalledWith('run-a');
    const state = useWorkspaceStore.getState();
    expect(state.selectedRunId).toBe('run-a');
    expect(state.transcript).toBe(refreshed);
    expect(state.loadingTranscript).toBe(false);
    expect(state.composerError).toBe('keep composer untouched');
  });

  it('retryDispatch rejects failures without changing selection, transcript or errors', async () => {
    const previousTranscript = useWorkspaceStore.getState().transcript;
    const failure = apiFailure(
      { error: 'task is not ready for retry', code: 'task_not_ready' },
      409
    );
    mocks.retryDispatch.mockRejectedValue(failure);
    useWorkspaceStore.setState({ error: 'previous error', composerError: 'previous composer' });

    await expect(useWorkspaceStore.getState().retryDispatch('dispatch-failed')).rejects.toBe(
      failure
    );

    expect(mocks.getTranscript).not.toHaveBeenCalled();
    const state = useWorkspaceStore.getState();
    expect(state.selectedRunId).toBe('run-a');
    expect(state.transcript).toBe(previousTranscript);
    expect(state.error).toBe('previous error');
    expect(state.composerError).toBe('previous composer');
  });

  it('retryDispatch reuses the same in-flight promise and refreshes once', async () => {
    const pending = deferred<Record<string, unknown>>();
    mocks.retryDispatch.mockReturnValue(pending.promise);
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-a'));

    const first = useWorkspaceStore.getState().retryDispatch('dispatch-failed');
    const second = useWorkspaceStore.getState().retryDispatch(' dispatch-failed ');
    expect(second).toBe(first);
    expect(mocks.retryDispatch).toHaveBeenCalledTimes(1);

    pending.resolve({ dispatch: { id: 'dispatch-retry' } });
    await Promise.all([first, second]);

    expect(mocks.getTranscript).toHaveBeenCalledTimes(1);
  });

  it('stopDispatch verifies proof, refreshes, and keeps the stopped transcript proof', async () => {
    const stopProof = {
      confirmed: true,
      reason: 'signaled',
      signaled: true,
      signalSequence: ['SIGTERM']
    };
    const response = {
      dispatch: { id: 'dispatch-waiting', status: 'stopped', stopProof },
      stopProof
    };
    const refreshed: Transcript = {
      ...transcriptFor('run-a'),
      dispatches: [
        { id: 'dispatch-waiting', status: 'stopped', stopProof, stopReason: 'stop_requested' }
      ]
    };
    mocks.stopDispatch.mockResolvedValue(response);
    mocks.getTranscript.mockResolvedValue(refreshed);
    useWorkspaceStore.setState({ composerError: 'keep composer untouched' });

    await useWorkspaceStore.getState().stopDispatch(' dispatch-waiting ');

    expect(mocks.stopDispatch).toHaveBeenCalledWith('dispatch-waiting');
    expect(mocks.getTranscript).toHaveBeenCalledWith('run-a');
    const state = useWorkspaceStore.getState();
    expect(state.transcript).toBe(refreshed);
    expect(state.transcript?.dispatches?.[0].stopProof).toEqual(stopProof);
    expect(state.loadingTranscript).toBe(false);
    expect(state.composerError).toBe('keep composer untouched');
  });

  it.each([
    [
      {
        dispatch: { id: 'dispatch-waiting', status: 'stopped' },
        stopProof: { confirmed: false, reason: 'stop_unknown', detail: 'process still alive' }
      },
      /stop_unknown.*process still alive/
    ],
    [
      {
        dispatch: { id: 'dispatch-waiting', status: 'completed' },
        stopProof: { confirmed: true, reason: 'already_settled' }
      },
      /Worker 状态为 completed/
    ],
    [{ dispatch: { id: 'dispatch-waiting', status: 'stopped' } }, /未提供已确认的停止证明/]
  ])('stopDispatch rejects unconfirmed responses without refreshing', async (response, message) => {
    const previousTranscript = useWorkspaceStore.getState().transcript;
    mocks.stopDispatch.mockResolvedValue(response);

    await expect(useWorkspaceStore.getState().stopDispatch('dispatch-waiting')).rejects.toThrow(
      message
    );

    expect(mocks.getTranscript).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().transcript).toBe(previousTranscript);
  });

  it('stopDispatch rethrows API failures and leaves state unchanged', async () => {
    const previousTranscript = useWorkspaceStore.getState().transcript;
    const failure = apiFailure(
      { error: 'could not verify worker process-exit', code: 'stop_unverified' },
      502
    );
    mocks.stopDispatch.mockRejectedValue(failure);
    useWorkspaceStore.setState({ error: 'previous error', composerError: 'previous composer' });

    await expect(useWorkspaceStore.getState().stopDispatch('dispatch-waiting')).rejects.toBe(
      failure
    );

    expect(mocks.getTranscript).not.toHaveBeenCalled();
    const state = useWorkspaceStore.getState();
    expect(state.transcript).toBe(previousTranscript);
    expect(state.error).toBe('previous error');
    expect(state.composerError).toBe('previous composer');
  });

  it('stopDispatch reuses the same in-flight promise and guards cross-action calls', async () => {
    const pending = deferred<Record<string, unknown>>();
    mocks.stopDispatch.mockReturnValue(pending.promise);
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-a'));

    const first = useWorkspaceStore.getState().stopDispatch('dispatch-waiting');
    const second = useWorkspaceStore.getState().stopDispatch('dispatch-waiting');
    const conflicting = useWorkspaceStore.getState().retryDispatch('dispatch-waiting');
    expect(second).toBe(first);
    await expect(conflicting).rejects.toThrow('正在执行其他操作');
    expect(mocks.stopDispatch).toHaveBeenCalledTimes(1);
    expect(mocks.retryDispatch).not.toHaveBeenCalled();

    pending.resolve({
      dispatch: { id: 'dispatch-waiting', status: 'stopped' },
      stopProof: { confirmed: true }
    });
    await Promise.all([first, second]);

    expect(mocks.getTranscript).toHaveBeenCalledTimes(1);
  });

  it('acceptTask stores the result, refreshes transcript and exposes feedback', async () => {
    mocks.acceptTask.mockResolvedValue({
      task: { id: 'task-review', status: 'done' },
      mergedToBase: true,
      mergeCommit: 'abc123',
      baseMerge: { ok: true, branch: 'dev', mergeCommit: 'abc123' }
    });
    mocks.getTranscript.mockResolvedValue(transcriptFor('run-a'));
    mocks.listRuns.mockResolvedValue({ runs: [] });

    const result = await useWorkspaceStore.getState().acceptTask('task-review', 'disp-1');

    expect(mocks.acceptTask).toHaveBeenCalledWith('task-review', 'disp-1');
    expect(result.taskId).toBe('task-review');
    expect(result.dispatchId).toBe('disp-1');
    const state = useWorkspaceStore.getState();
    expect(state.acceptingTaskId).toBe('');
    expect(state.acceptTaskError).toBe('');
    expect(state.lastAcceptTaskId).toBe('task-review');
    expect(state.acceptTaskResults['task-review'].mergedToBase).toBe(true);
    expect(mocks.getTranscript).toHaveBeenCalled();
    expect(mocks.listRuns).toHaveBeenCalled();

    state.clearAcceptFeedback();
    expect(useWorkspaceStore.getState().lastAcceptTaskId).toBe('');
    expect(useWorkspaceStore.getState().acceptTaskResults['task-review']).toBeDefined();
  });

  it('acceptTask exposes readable errors and clears busy state', async () => {
    mocks.acceptTask.mockRejectedValue(
      apiFailure({ error: 'run cannot be merged cleanly', code: 'merge_conflict' }, 409)
    );

    await expect(useWorkspaceStore.getState().acceptTask('task-review', 'disp-1')).rejects.toThrow(
      /run cannot be merged cleanly/
    );

    const state = useWorkspaceStore.getState();
    expect(state.acceptingTaskId).toBe('');
    expect(state.acceptTaskError).toMatch(/run cannot be merged cleanly/);
    expect(state.lastAcceptTaskId).toBe('');
  });
});
