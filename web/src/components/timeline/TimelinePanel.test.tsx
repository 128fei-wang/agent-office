import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineData, TimelineSessionSummary } from '../../api/types';
import { DEMO_TIMELINE } from './timelineUtils';
import { TimelinePanel } from './TimelinePanel';

const apiMocks = vi.hoisted(() => ({
  listTimelineSessions: vi.fn(),
  getTimelineSession: vi.fn(),
  getRunTimeline: vi.fn(),
  importTimeline: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

const runTimeline: TimelineData = {
  session: {
    id: 'run:run-1',
    title: '修复登录回跳',
    project: 'ws-demo',
    adapter: 'agent-office-run',
    source: 'run',
    messageCount: 4
  },
  nodes: [
    {
      id: 'run-objective',
      ts: 1000,
      time: '14:05',
      type: 'user',
      agent: 'you',
      title: '你',
      body: '修复登录回跳',
      status: 'none'
    },
    {
      id: 'dispatch:d1',
      ts: 2000,
      time: '14:06',
      type: 'outbound',
      agent: 'you',
      target: 'codex',
      title: '发给 Codex CLI',
      body: '实现登录回跳',
      status: 'replied',
      durationSec: 600,
      durationText: '10 分钟',
      actions: [{ icon: '⑂', text: '分支 ao/d1' }]
    },
    {
      id: 'dispatch-reply:d1',
      ts: 12000,
      time: '14:16',
      type: 'reply',
      agent: 'codex',
      parentId: 'dispatch:d1',
      title: 'Codex CLI 回复',
      body: '已完成',
      status: 'replied'
    },
    {
      id: 'dispatch:d2',
      ts: 13000,
      time: '14:17',
      type: 'outbound',
      agent: 'you',
      target: 'claude',
      title: '发给 Claude Code',
      body: '检查限流',
      status: 'failed',
      failReason: '测试失败'
    }
  ],
  edges: [
    {
      id: 'edge-reply-d1',
      from: 'dispatch:d1',
      to: 'dispatch-reply:d1',
      kind: 'replied',
      label: '10 分钟',
      target: 'codex'
    },
    { id: 'edge-fail-d2', from: 'dispatch:d2', kind: 'failed', target: 'claude' }
  ],
  summary: {
    messageCount: 4,
    waitingCount: 0,
    repliedCount: 1,
    failedCount: 1,
    totalSec: 600
  }
};

const storedSession: TimelineSessionSummary = {
  id: 'sess-claude-001',
  title: 'login.jsonl',
  project: '/home/user/my-app',
  adapter: 'claude',
  messageCount: 2,
  summary: { messageCount: 2, repliedCount: 0, failedCount: 0, waitingCount: 0, totalSec: 0 }
};

const storedTimeline: TimelineData = {
  session: storedSession,
  nodes: [
    {
      id: 'u1',
      ts: 1000,
      time: '14:05',
      type: 'user',
      agent: 'you',
      title: '你',
      body: '登录后回到原来的页面。',
      status: 'none'
    },
    {
      id: 'a1',
      ts: 2000,
      time: '14:12',
      type: 'result',
      agent: 'claude',
      title: 'Claude Code',
      body: '已保存 returnTo。',
      status: 'delivered'
    }
  ],
  edges: [{ id: 'e-1', from: 'u1', to: 'a1', kind: 'replied' }],
  summary: { messageCount: 2, waitingCount: 0, repliedCount: 0, failedCount: 0, totalSec: 0 }
};

function renderPanel(onClose = vi.fn(), runId = 'run-1') {
  return {
    ...render(<TimelinePanel open onClose={onClose} runId={runId} />),
    onClose
  };
}

beforeEach(() => {
  apiMocks.listTimelineSessions.mockResolvedValue({ sessions: [storedSession] });
  apiMocks.getRunTimeline.mockResolvedValue({ ok: true, timeline: runTimeline });
  apiMocks.getTimelineSession.mockResolvedValue({ ok: true, timeline: storedTimeline });
  apiMocks.importTimeline.mockResolvedValue({ ok: true, timeline: storedTimeline });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('TimelinePanel', () => {
  it('loads the current run timeline and filters nodes', async () => {
    renderPanel();
    await waitFor(() => expect(apiMocks.getRunTimeline).toHaveBeenCalledWith('run-1'));
    await waitFor(() => expect(screen.getByTestId('timeline-node-run-objective')).toBeTruthy());
    expect(apiMocks.listTimelineSessions).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy();
    expect(screen.getByTestId('timeline-node-dispatch-reply:d1')).toBeTruthy();
    expect(screen.getByTestId('timeline-node-dispatch:d2')).toBeTruthy();
    expect(screen.getByTestId('timeline-summary').textContent).toContain('消息 4');
    expect(screen.getByTestId('timeline-summary').textContent).toContain('已回复 1');
    expect(screen.getByTestId('timeline-summary').textContent).toContain('未送达 1');
    expect(screen.getByTestId('timeline-summary').textContent).toContain('总用时 10 分钟');
    expect(screen.getByTestId('timeline-source-select')).toHaveValue('__run__');
    expect(screen.getByTestId('timeline-chat-panel').textContent).toContain('修复登录回跳');

    fireEvent.click(screen.getByTestId('timeline-filter-failed'));
    expect(screen.queryByTestId('timeline-node-dispatch:d1')).toBeNull();
    expect(screen.queryByTestId('timeline-node-run-objective')).toBeNull();
    expect(screen.getByTestId('timeline-node-dispatch:d2')).toBeTruthy();
    expect(screen.getByTestId('timeline-node-dispatch:d2').textContent).toContain('✕ 测试失败');

    fireEvent.click(screen.getByTestId('timeline-filter-active'));
    expect(screen.queryByTestId('timeline-node-dispatch:d2')).toBeNull();
    expect(screen.getByTestId('timeline-empty-filter')).toBeTruthy();

    fireEvent.click(screen.getByTestId('timeline-filter-all'));
    expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy();
  });

  it('switches to a stored session and back to the demo', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy());

    await act(async () => {
      fireEvent.change(screen.getByTestId('timeline-source-select'), {
        target: { value: 'sess-claude-001' }
      });
    });
    await waitFor(() =>
      expect(apiMocks.getTimelineSession).toHaveBeenCalledWith('sess-claude-001')
    );
    await waitFor(() => expect(screen.getByTestId('timeline-node-u1')).toBeTruthy());
    expect(screen.queryByTestId('timeline-node-dispatch:d1')).toBeNull();
    expect(screen.getByTestId('timeline-summary').textContent).toContain('login.jsonl');
    expect(apiMocks.getTimelineSession).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByTestId('timeline-demo'));
    });
    await waitFor(() => expect(screen.getByTestId('timeline-node-n1')).toBeTruthy());
    expect(screen.getByTestId('timeline-source-select')).toHaveValue('__demo__');
    expect(screen.getByTestId('timeline-node-n4').textContent).toContain('已回复，用时 6 分钟');
    expect(screen.getByTestId('timeline-node-n6').textContent).toContain('✕ 没有送达');
  });

  it('falls back to the demo and explains when the run timeline fails', async () => {
    apiMocks.getRunTimeline.mockRejectedValue(new Error('run_removed (404)：运行已归档'));
    apiMocks.listTimelineSessions.mockResolvedValue({ sessions: [] });
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-n1')).toBeTruthy());
    expect(screen.getByTestId('timeline-source-select')).toHaveValue('__demo__');
    expect(screen.getByTestId('timeline-notice').textContent).toContain('当前运行时间线不可用');
    expect(screen.getByTestId('timeline-notice').textContent).toContain('run_removed');
  });

  it('imports a JSONL file through the API and shows the imported timeline', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy());
    const file = new File(['{"type":"user"}'], 'login.jsonl', { type: 'application/json' });
    await act(async () => {
      fireEvent.change(screen.getByTestId('timeline-file-input'), {
        target: { files: [file] }
      });
    });
    await waitFor(() => expect(apiMocks.importTimeline).toHaveBeenCalledTimes(1));
    const payload = apiMocks.importTimeline.mock.calls[0][0];
    expect(payload.agent).toBe('auto');
    expect(payload.fileName).toBe('login.jsonl');
    expect(payload.content).toContain('"type"');
    await waitFor(() =>
      expect(screen.getByTestId('timeline-notice').textContent).toContain('已导入 2 条节点')
    );
    await waitFor(() => expect(screen.getByTestId('timeline-node-u1')).toBeTruthy());
    expect(screen.getByTestId('timeline-source-select')).toHaveValue('sess-claude-001');
    expect(apiMocks.listTimelineSessions).toHaveBeenCalledTimes(2);
  });

  it('reports import failures and keeps the previous timeline', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy());
    apiMocks.importTimeline.mockRejectedValue(new Error('no_nodes (400)：未解析到有效节点'));
    const file = new File(['not-json'], 'bad.txt', { type: 'text/plain' });
    await act(async () => {
      fireEvent.change(screen.getByTestId('timeline-file-input'), {
        target: { files: [file] }
      });
    });
    await waitFor(() =>
      expect(screen.getByTestId('timeline-error').textContent).toContain('导入失败')
    );
    expect(screen.getByTestId('timeline-error').textContent).toContain('no_nodes');
    expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy();
  });

  it('links timeline rows and raw chat messages, refreshes and closes', async () => {
    const { onClose } = renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy());

    fireEvent.click(screen.getByTestId('timeline-chat-dispatch:d1'));
    expect(screen.getByTestId('timeline-node-dispatch:d1').className).toContain('is-active');

    fireEvent.click(screen.getByTestId('timeline-node-dispatch:d2'));
    expect(screen.getByTestId('timeline-chat-dispatch:d2').className).toContain('is-active');

    await act(async () => {
      fireEvent.click(screen.getByTestId('timeline-refresh'));
    });
    await waitFor(() => expect(apiMocks.getRunTimeline).toHaveBeenCalledTimes(2));
    expect(apiMocks.listTimelineSessions).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId('timeline-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('auto-selects the first stored session when there is no run', async () => {
    apiMocks.getTimelineSession.mockResolvedValue({ ok: true, timeline: storedTimeline });
    renderPanel(vi.fn(), '');
    await waitFor(() =>
      expect(apiMocks.getTimelineSession).toHaveBeenCalledWith('sess-claude-001')
    );
    await waitFor(() => expect(screen.getByTestId('timeline-node-u1')).toBeTruthy());
    expect(apiMocks.getRunTimeline).not.toHaveBeenCalled();
    expect(screen.getByTestId('timeline-source-select')).toHaveValue('sess-claude-001');
    expect(DEMO_TIMELINE.nodes.length).toBeGreaterThan(0);
  });
});
