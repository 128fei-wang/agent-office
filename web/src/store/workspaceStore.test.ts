import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary, Transcript } from '../api/types';

const mocks = vi.hoisted(() => ({
  useRun: vi.fn(),
  getTranscript: vi.fn(),
  listRuns: vi.fn(),
  listWorkspaces: vi.fn(),
  listLocalAgents: vi.fn(),
  listProviders: vi.fn(),
  sendMessage: vi.fn(),
  resolveGate: vi.fn(),
  createRun: vi.fn(),
  pauseRun: vi.fn(),
  startRun: vi.fn(),
  getMailbox: vi.fn()
}));

vi.mock('../api/client', () => ({
  api: {
    useRun: mocks.useRun,
    getTranscript: mocks.getTranscript,
    listRuns: mocks.listRuns,
    listWorkspaces: mocks.listWorkspaces,
    listLocalAgents: mocks.listLocalAgents,
    listProviders: mocks.listProviders,
    sendMessage: mocks.sendMessage,
    resolveGate: mocks.resolveGate,
    createRun: mocks.createRun,
    pauseRun: mocks.pauseRun,
    startRun: mocks.startRun,
    getMailbox: mocks.getMailbox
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

beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset());
  window.history.replaceState(null, '', '/');
  useWorkspaceStore.setState({
    runs: [],
    selectedRunId: 'run-a',
    transcript: transcriptFor('run-a'),
    loadingTranscript: false,
    loadingRuns: false,
    error: '',
    unreadCount: 0,
    currentBridgeRunId: '',
    switchingPause: false,
    pausingRunId: '',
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
});
