import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transcript } from '../api/types';

const useRun = vi.fn();
const getTranscript = vi.fn();

vi.mock('../api/client', () => ({
  api: {
    useRun: (...args: unknown[]) => useRun(...args),
    getTranscript: (...args: unknown[]) => getTranscript(...args),
    listRuns: vi.fn(),
    listWorkspaces: vi.fn(),
    listLocalAgents: vi.fn(),
    listProviders: vi.fn(),
    sendMessage: vi.fn(),
    resolveGate: vi.fn(),
    createRun: vi.fn()
  }
}));

import { useWorkspaceStore } from './workspaceStore';

function transcriptFor(runId: string): Transcript {
  return { run: { id: runId, objective: `标题 ${runId}` } };
}

describe('workspaceStore.selectRun', () => {
  beforeEach(() => {
    useRun.mockReset();
    getTranscript.mockReset();
    window.history.replaceState(null, '', '/');
    useWorkspaceStore.setState({
      runs: [],
      selectedRunId: 'run-a',
      transcript: transcriptFor('run-a'),
      loadingTranscript: false,
      error: ''
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('binds the bridge current run before switching', async () => {
    useRun.mockResolvedValue({ ok: true });
    getTranscript.mockResolvedValue(transcriptFor('run-b'));

    await useWorkspaceStore.getState().selectRun('run-b');

    expect(useRun).toHaveBeenCalledWith('run-b');
    expect(getTranscript).toHaveBeenCalledWith('run-b');
    expect(useWorkspaceStore.getState().selectedRunId).toBe('run-b');
    expect(useWorkspaceStore.getState().transcript?.run.id).toBe('run-b');
    expect(new URL(window.location.href).searchParams.get('run')).toBe('run-b');
  });

  it('keeps the current run when binding fails', async () => {
    useRun.mockRejectedValue(new Error('forbidden'));

    await useWorkspaceStore.getState().selectRun('run-b');

    expect(getTranscript).not.toHaveBeenCalled();
    expect(useWorkspaceStore.getState().selectedRunId).toBe('run-a');
    expect(useWorkspaceStore.getState().transcript?.run.id).toBe('run-a');
    expect(useWorkspaceStore.getState().error).toContain('切换运行失败');
  });

  it('does nothing when selecting the already selected run', async () => {
    await useWorkspaceStore.getState().selectRun('run-a');
    expect(useRun).not.toHaveBeenCalled();
    expect(getTranscript).not.toHaveBeenCalled();
  });
});
