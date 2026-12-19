import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentEvent, AgentSessionSummary } from '../../api/types';
import { MAX_MAIN_SESSION_EVENTS, useMainSessionActivityStore } from './mainSessionActivityStore';

function makeSession(overrides: Partial<AgentSessionSummary> = {}): AgentSessionSummary {
  return {
    id: 'session-1',
    workspaceId: 'workspace-1',
    title: '主会话',
    agentKind: 'codex',
    agentName: 'Codex',
    permissionMode: 'auto-edits',
    status: 'running',
    lastSeq: 1,
    createdAt: '2026-12-18T08:00:00Z',
    updatedAt: '2026-12-18T08:01:00Z',
    ...overrides
  };
}

function makeEvent(seq: number): AgentEvent {
  return {
    seq,
    ts: `2026-12-18T08:00:00.${String(seq % 1000).padStart(3, '0')}Z`,
    type: 'tool_use',
    toolName: 'Bash'
  };
}

function resetStore() {
  useMainSessionActivityStore.setState({
    sessions: [],
    eventsBySession: {},
    selectedSessionId: ''
  });
}

beforeEach(() => {
  resetStore();
});

describe('useMainSessionActivityStore', () => {
  it('stores sessions and selection with safe defaults', () => {
    const sessions = [makeSession()];
    useMainSessionActivityStore.getState().setSessions(sessions);
    useMainSessionActivityStore.getState().setSelectedSessionId(' session-1 ');

    const state = useMainSessionActivityStore.getState();
    expect(state.sessions).toEqual(sessions);
    expect(state.sessions).not.toBe(sessions);
    expect(state.selectedSessionId).toBe('session-1');

    state.setSessions(null as unknown as AgentSessionSummary[]);
    expect(useMainSessionActivityStore.getState().sessions).toEqual([]);
  });

  it('caps each session at the latest 2000 events without touching other sessions', () => {
    const firstEvents = Array.from({ length: MAX_MAIN_SESSION_EVENTS + 5 }, (_, index) =>
      makeEvent(index + 1)
    );
    const otherEvents = [makeEvent(1), makeEvent(2)];

    const store = useMainSessionActivityStore.getState();
    store.setSessionEvents(' session-1 ', firstEvents);
    store.setSessionEvents('session-2', otherEvents);

    const state = useMainSessionActivityStore.getState();
    const stored = state.eventsBySession['session-1'];
    expect(stored).toHaveLength(MAX_MAIN_SESSION_EVENTS);
    expect(stored[0].seq).toBe(6);
    expect(stored[stored.length - 1].seq).toBe(2005);
    expect(stored).not.toBe(firstEvents);
    expect(state.eventsBySession['session-2']).toEqual(otherEvents);

    store.setSessionEvents('session-1', [makeEvent(3000)]);
    const afterUpdate = useMainSessionActivityStore.getState();
    expect(afterUpdate.eventsBySession['session-1'].map((event) => event.seq)).toEqual([3000]);
    expect(afterUpdate.eventsBySession['session-2']).toEqual(otherEvents);

    store.setSessionEvents('   ', [makeEvent(4000)]);
    expect(useMainSessionActivityStore.getState().eventsBySession).toEqual(
      afterUpdate.eventsBySession
    );

    store.setSessionEvents('session-2', []);
    expect(useMainSessionActivityStore.getState().eventsBySession['session-2']).toEqual([]);
  });
});
