import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentSessionSummary } from '../../api/types';
import { SessionThread } from './SessionThread';

afterEach(cleanup);

const session: AgentSessionSummary = {
  id: 'ags-stream',
  workspaceId: 'ws-1',
  workspaceName: 'Agent Office',
  workspacePath: '/tmp/agent-office',
  title: '流式会话',
  agentKind: 'claude',
  agentName: 'Claude Code',
  model: '',
  effort: '',
  permissionMode: 'auto-edits',
  status: 'running',
  agentSessionId: '',
  lastSeq: 5,
  queuedCount: 0,
  lastError: '',
  providerId: '',
  ownerAlive: true,
  archivedAt: '',
  createdAt: '2026-12-22T00:00:00Z',
  updatedAt: '2026-12-22T00:00:01Z'
};

function makeEvent(seq: number, type: string, fields: Record<string, unknown> = {}): AgentEvent {
  return { seq, ts: '2026-12-22T00:00:00Z', type, ...fields } as AgentEvent;
}

function renderThread(events: AgentEvent[]) {
  return render(
    <SessionThread
      session={session}
      events={events}
      loading={false}
      error=""
      localPermissionDecisions={{}}
      onRetry={vi.fn()}
      onRespondPermission={vi.fn(async () => undefined)}
    />
  );
}

describe('SessionThread streaming deltas', () => {
  it('renders buffered assistant_delta events as a live preview', () => {
    renderThread([
      makeEvent(1, 'user_message', { text: '继续' }),
      makeEvent(2, 'assistant_delta', { text: '正在' }),
      makeEvent(3, 'assistant_delta', { text: '生成回复' })
    ]);

    const preview = screen.getByTestId('main-event-streaming');
    expect(preview).toHaveTextContent('正在生成回复');
    expect(preview).toHaveTextContent('生成中');
    expect(screen.queryByTestId('main-event-assistant-2')).not.toBeInTheDocument();
  });

  it('drops the preview once the final assistant_text arrives', () => {
    renderThread([
      makeEvent(1, 'user_message', { text: '继续' }),
      makeEvent(2, 'assistant_delta', { text: '正在' }),
      makeEvent(3, 'assistant_delta', { text: '生成回复' }),
      makeEvent(4, 'assistant_text', { text: '正在生成回复' })
    ]);

    expect(screen.queryByTestId('main-event-streaming')).not.toBeInTheDocument();
    expect(screen.getByTestId('main-event-assistant-4')).toHaveTextContent('正在生成回复');
  });

  it('only shows deltas after the latest tool or message boundary', () => {
    renderThread([
      makeEvent(1, 'assistant_delta', { text: '旧片段' }),
      makeEvent(2, 'assistant_text', { text: '上一段回复' }),
      makeEvent(3, 'tool_use', { toolUseId: 't1', name: 'Bash', input: { command: 'ls' } }),
      makeEvent(4, 'tool_result', { toolUseId: 't1', content: 'ok', isError: false }),
      makeEvent(5, 'assistant_delta', { text: '新一段' })
    ]);

    const preview = screen.getByTestId('main-event-streaming');
    expect(preview).toHaveTextContent('新一段');
    expect(preview).not.toHaveTextContent('旧片段');
  });
});
