import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineData, TimelineSessionSummary } from '../../api/types';
import { NETWORK_UNREACHABLE_MESSAGE } from '../../utils/format';
import {
  DEMO_TIMELINE,
  TIMELINE_FILTER_STORAGE_KEY,
  type TimelineExportFormat,
  type TimelineReceiptResponse
} from './timelineUtils';
import { TimelinePanel, type TimelinePanelProps } from './TimelinePanel';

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

const waitingReceiptNode = {
  id: 'm1',
  ts: 3000,
  time: '14:20',
  type: 'outbound',
  agent: 'you',
  target: 'codex',
  title: '发给 Codex',
  body: '需要确认',
  status: 'waiting'
};

const receiptTimeline: TimelineData = {
  session: storedSession,
  nodes: [storedTimeline.nodes[0], waitingReceiptNode],
  edges: [],
  summary: { messageCount: 2, waitingCount: 1, repliedCount: 0, failedCount: 0, totalSec: 0 }
};

const deliveredReceiptTimeline: TimelineData = {
  session: storedSession,
  nodes: [storedTimeline.nodes[0], { ...waitingReceiptNode, status: 'delivered' }],
  edges: [{ id: 'edge-del-m1', from: 'm1', kind: 'delivered', target: 'codex' }],
  summary: { messageCount: 2, waitingCount: 0, repliedCount: 0, failedCount: 0, totalSec: 0 }
};

const repliedReceiptTimeline: TimelineData = {
  session: storedSession,
  nodes: [
    storedTimeline.nodes[0],
    {
      ...waitingReceiptNode,
      status: 'replied',
      durationSec: 60,
      durationText: '1 分钟',
      duration: '1 分钟'
    },
    {
      id: 'reply-m1',
      ts: 63000,
      time: '14:21',
      type: 'reply',
      agent: 'codex',
      target: 'you',
      parentId: 'm1',
      title: 'Codex 回复',
      body: '已确认',
      status: 'replied'
    }
  ],
  edges: [
    {
      id: 'edge-reply-m1',
      from: 'm1',
      to: 'reply-m1',
      kind: 'replied',
      label: '1 分钟',
      target: 'codex'
    }
  ],
  summary: { messageCount: 3, waitingCount: 0, repliedCount: 1, failedCount: 0, totalSec: 60 }
};

function renderPanel(
  onClose = vi.fn(),
  runId = 'run-1',
  overrides: Partial<TimelinePanelProps> = {}
) {
  return {
    ...render(<TimelinePanel open onClose={onClose} runId={runId} {...overrides} />),
    onClose
  };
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
}

async function flushPromises(turns = 8): Promise<void> {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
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

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? (map.get(key) ?? null) : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    }
  };
}

const ORIGINAL_CREATE_OBJECT_URL = URL.createObjectURL;
const ORIGINAL_REVOKE_OBJECT_URL = URL.revokeObjectURL;

function restoreUrlMethod(name: 'createObjectURL' | 'revokeObjectURL', original: unknown): void {
  if (typeof original === 'function') {
    Object.defineProperty(URL, name, {
      configurable: true,
      writable: true,
      value: original
    });
  } else {
    delete (URL as unknown as Record<string, unknown>)[name];
  }
}

function stubDownloadApis() {
  const blobs: Array<{ parts: BlobPart[]; options?: BlobPropertyBag }> = [];
  class FakeBlob {
    parts: BlobPart[];
    options?: BlobPropertyBag;

    constructor(parts: BlobPart[], options?: BlobPropertyBag) {
      this.parts = parts;
      this.options = options;
    }
  }
  vi.stubGlobal('Blob', FakeBlob);
  const createObjectURL = vi.fn((blob: Blob) => {
    blobs.push(blob as unknown as { parts: BlobPart[]; options?: BlobPropertyBag });
    return 'blob:timeline-export';
  });
  const revokeObjectURL = vi.fn();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: createObjectURL
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: revokeObjectURL
  });
  const downloads: Array<{ download: string; href: string }> = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement
  ) {
    downloads.push({ download: this.download, href: this.href });
  });
  return { blobs, createObjectURL, revokeObjectURL, downloads };
}

beforeEach(() => {
  setDocumentVisibility('visible');
  vi.stubGlobal('localStorage', createMemoryStorage());
  apiMocks.listTimelineSessions.mockResolvedValue({ sessions: [storedSession] });
  apiMocks.getRunTimeline.mockResolvedValue({ ok: true, timeline: runTimeline });
  apiMocks.getTimelineSession.mockResolvedValue({ ok: true, timeline: storedTimeline });
  apiMocks.importTimeline.mockResolvedValue({ ok: true, timeline: storedTimeline });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (typeof window !== 'undefined' && window.localStorage) window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  restoreUrlMethod('createObjectURL', ORIGINAL_CREATE_OBJECT_URL);
  restoreUrlMethod('revokeObjectURL', ORIGINAL_REVOKE_OBJECT_URL);
  setDocumentVisibility('visible');
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('TimelinePanel', () => {
  it('loads the current run timeline, shows stats and filters nodes', async () => {
    renderPanel();
    await waitFor(() => expect(apiMocks.getRunTimeline).toHaveBeenCalledWith('run-1'));
    await waitFor(() => expect(screen.getByTestId('timeline-node-run-objective')).toBeTruthy());
    expect(apiMocks.listTimelineSessions).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy();
    expect(screen.getByTestId('timeline-node-dispatch-reply:d1')).toBeTruthy();
    expect(screen.getByTestId('timeline-node-dispatch:d2')).toBeTruthy();
    const summary = screen.getByTestId('timeline-summary').textContent || '';
    expect(summary).toMatch(/事件\s*4/);
    expect(summary).toMatch(/已回复\s*1/);
    expect(summary).toMatch(/未送达\s*1/);
    expect(summary).toMatch(/总用时\s*10 分钟/);
    expect(screen.getByTestId('timeline-source-__run__').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('timeline-node-dispatch:d1').textContent).toContain('已回复');
    expect(screen.getByTestId('timeline-node-dispatch:d1').textContent).toContain('10 分钟');
    expect(screen.getByTestId('timeline-node-dispatch:d2').textContent).toContain('测试失败');

    fireEvent.click(screen.getByTestId('timeline-filter-failed'));
    expect(screen.queryByTestId('timeline-node-dispatch:d1')).toBeNull();
    expect(screen.queryByTestId('timeline-node-run-objective')).toBeNull();
    expect(screen.getByTestId('timeline-node-dispatch:d2')).toBeTruthy();

    fireEvent.click(screen.getByTestId('timeline-filter-active'));
    expect(screen.queryByTestId('timeline-node-dispatch:d2')).toBeNull();
    expect(screen.getByTestId('timeline-empty-filter')).toBeTruthy();

    fireEvent.click(screen.getByTestId('timeline-filter-all'));
    expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy();
  });

  it('filters by search text and focuses a participant', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy());

    fireEvent.change(screen.getByTestId('timeline-search'), { target: { value: '限流' } });
    expect(screen.queryByTestId('timeline-node-dispatch:d1')).toBeNull();
    expect(screen.getByTestId('timeline-node-dispatch:d2')).toBeTruthy();

    fireEvent.change(screen.getByTestId('timeline-search'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('timeline-agent-codex'));
    expect(screen.getByTestId('timeline-agent-codex').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('timeline-node-dispatch-reply:d1')).toBeTruthy();
    expect(screen.queryByTestId('timeline-node-dispatch:d2')).toBeNull();
    expect(screen.queryByTestId('timeline-node-run-objective')).toBeNull();
    expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('timeline-agent-codex'));
    expect(screen.getByTestId('timeline-node-run-objective')).toBeTruthy();

    fireEvent.change(screen.getByTestId('timeline-search'), { target: { value: 'no-such-event' } });
    expect(screen.getByTestId('timeline-empty-filter')).toBeTruthy();
    fireEvent.click(screen.getByText('清除筛选'));
    expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy();
  });

  it('opens the event inspector, highlights links and closes with Escape first', async () => {
    const { onClose } = renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy());
    const row = screen.getByTestId('timeline-node-dispatch:d1');
    const card = row.querySelector('.ao-tl-card') as HTMLElement;
    expect(card).toBeTruthy();

    fireEvent.click(card);
    await waitFor(() => expect(screen.getByTestId('timeline-inspector')).toBeTruthy());
    const inspector = screen.getByTestId('timeline-inspector');
    expect(inspector.textContent).toContain('事件详情');
    expect(inspector.textContent).toContain('实现登录回跳');
    expect(inspector.textContent).toContain('分支 ao/d1');
    expect(inspector.textContent).toContain('dispatch:d1');
    expect(row.className).toContain('is-selected');
    expect(card.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: /replied/ }));
    await waitFor(() =>
      expect(screen.getByTestId('timeline-node-dispatch-reply:d1').className).toContain(
        'is-selected'
      )
    );

    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    });
    await waitFor(() => expect(screen.queryByTestId('timeline-inspector')).toBeNull());
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(card);
    await waitFor(() => expect(screen.getByTestId('timeline-inspector')).toBeTruthy());
    fireEvent.click(screen.getByTestId('timeline-inspector-close'));
    await waitFor(() => expect(screen.queryByTestId('timeline-inspector')).toBeNull());
  });

  it('jumps from the overview ribbon and raw chat drawer', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('timeline-ribbon-dispatch:d2'));
    await waitFor(() =>
      expect(screen.getByTestId('timeline-inspector').textContent).toContain('检查限流')
    );
    expect(screen.getByTestId('timeline-node-dispatch:d2').className).toContain('is-selected');

    fireEvent.click(screen.getByTestId('timeline-chat-toggle'));
    await waitFor(() =>
      expect(screen.getByTestId('timeline-inspector').textContent).toContain('对话记录')
    );
    fireEvent.click(screen.getByTestId('timeline-chat-dispatch:d1'));
    expect(screen.getByTestId('timeline-chat-dispatch:d1').className).toContain('is-active');
    expect(screen.getByTestId('timeline-node-dispatch:d1').className).toContain('is-selected');

    fireEvent.click(screen.getByTestId('timeline-chat-toggle'));
    await waitFor(() => expect(screen.queryByTestId('timeline-inspector')).toBeNull());
  });

  it('switches between the run, a stored session and the demo', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy());

    await act(async () => {
      fireEvent.click(screen.getByTestId('timeline-source-sess-claude-001'));
    });
    await waitFor(() =>
      expect(apiMocks.getTimelineSession).toHaveBeenCalledWith('sess-claude-001')
    );
    await waitFor(() => expect(screen.getByTestId('timeline-node-u1')).toBeTruthy());
    expect(screen.queryByTestId('timeline-node-dispatch:d1')).toBeNull();
    expect(screen.getByTestId('timeline-source-sess-claude-001').getAttribute('aria-pressed')).toBe(
      'true'
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('timeline-demo'));
    });
    await waitFor(() => expect(screen.getByTestId('timeline-node-n1')).toBeTruthy());
    expect(screen.getByTestId('timeline-source-__demo__').getAttribute('aria-pressed')).toBe(
      'true'
    );
    expect(screen.getByTestId('timeline-summary').textContent).toMatch(/未送达\s*1/);
    expect(screen.getByTestId('timeline-node-n6').textContent).toContain('没有送达');
    expect(DEMO_TIMELINE.nodes.length).toBeGreaterThan(0);
  });

  it('falls back to the demo and explains when the run timeline fails', async () => {
    apiMocks.getRunTimeline.mockRejectedValue(new Error('run_removed (404)：运行已归档'));
    apiMocks.listTimelineSessions.mockResolvedValue({ sessions: [] });
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-n1')).toBeTruthy());
    expect(screen.getByTestId('timeline-source-__demo__').getAttribute('aria-pressed')).toBe(
      'true'
    );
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
    expect(screen.getByTestId('timeline-source-sess-claude-001').getAttribute('aria-pressed')).toBe(
      'true'
    );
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

  it('shows Chinese network error text when import fails with Failed to fetch', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy());
    apiMocks.importTimeline.mockRejectedValue(new TypeError('Failed to fetch'));
    const file = new File(['{}'], 'timeline.json', { type: 'application/json' });
    await act(async () => {
      fireEvent.change(screen.getByTestId('timeline-file-input'), {
        target: { files: [file] }
      });
    });
    await waitFor(() =>
      expect(screen.getByTestId('timeline-error').textContent).toContain(
        NETWORK_UNREACHABLE_MESSAGE
      )
    );
    expect(screen.getByTestId('timeline-error').textContent).not.toContain('Failed to fetch');
  });

  it('refreshes and closes', async () => {
    const { onClose } = renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy());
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
    expect(screen.getByTestId('timeline-source-sess-claude-001').getAttribute('aria-pressed')).toBe(
      'true'
    );
  });

  it('polls the current run, updates only on version changes and preserves view state', async () => {
    vi.useFakeTimers();
    const sameVersionTimeline: TimelineData = {
      ...runTimeline,
      nodes: runTimeline.nodes.map((node) =>
        node.id === 'dispatch:d2' ? { ...node, body: '不应覆盖现有内容' } : node
      )
    };
    const changedTimeline: TimelineData = {
      ...runTimeline,
      nodes: [
        ...runTimeline.nodes.map((node) =>
          node.id === 'dispatch:d2' ? { ...node, body: '限流检查完成' } : node
        ),
        {
          id: 'dispatch:d3',
          ts: 14000,
          time: '14:18',
          type: 'outbound',
          agent: 'you',
          target: 'claude',
          title: '发给 Claude',
          body: '限流复测',
          status: 'failed',
          failReason: '再次失败'
        }
      ],
      edges: [
        ...runTimeline.edges,
        { id: 'edge-fail-d3', from: 'dispatch:d3', kind: 'failed', target: 'claude' }
      ],
      summary: {
        messageCount: 5,
        waitingCount: 0,
        repliedCount: 1,
        failedCount: 2,
        totalSec: 600
      }
    };
    apiMocks.getRunTimeline
      .mockResolvedValueOnce({
        ok: true,
        timeline: runTimeline,
        fingerprint: 'fp-1',
        updatedAt: 1000
      })
      .mockResolvedValueOnce({
        ok: true,
        timeline: sameVersionTimeline,
        fingerprint: 'fp-1',
        updatedAt: 1000
      })
      .mockResolvedValueOnce({
        ok: true,
        timeline: changedTimeline,
        fingerprint: 'fp-2',
        updatedAt: 14000
      });

    renderPanel();
    await act(async () => {
      await flushPromises(12);
    });
    expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy();
    expect(screen.getByTestId('timeline-auto-refresh')).toHaveAttribute('aria-checked', 'true');
    expect(apiMocks.getRunTimeline).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('timeline-filter-failed'));
    fireEvent.change(screen.getByTestId('timeline-search'), { target: { value: '限流' } });
    fireEvent.click(screen.getByTestId('timeline-agent-you'));
    const card = screen
      .getByTestId('timeline-node-dispatch:d2')
      .querySelector<HTMLElement>('.ao-tl-card');
    expect(card).toBeTruthy();
    fireEvent.click(card as HTMLElement);
    await act(async () => {
      await flushPromises();
    });
    expect(screen.getByTestId('timeline-inspector').textContent).toContain('检查限流');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await flushPromises();
    });
    expect(apiMocks.getRunTimeline).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('timeline-refresh-status').textContent).toContain('已是最新');
    expect(screen.getByTestId('timeline-inspector').textContent).toContain('检查限流');
    expect(screen.getByTestId('timeline-inspector').textContent).not.toContain('不应覆盖');
    expect((screen.getByTestId('timeline-search') as HTMLInputElement).value).toBe('限流');
    expect(screen.getByTestId('timeline-filter-failed')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('timeline-agent-you')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('timeline-node-dispatch:d2').className).toContain('is-selected');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await flushPromises();
    });
    expect(apiMocks.getRunTimeline).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('timeline-refresh-status').textContent).toContain('已更新');
    expect(screen.getByTestId('timeline-node-dispatch:d3')).toBeTruthy();
    expect(screen.getByTestId('timeline-inspector').textContent).toContain('限流检查完成');
    expect((screen.getByTestId('timeline-search') as HTMLInputElement).value).toBe('限流');
    expect(screen.getByTestId('timeline-filter-failed')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('timeline-agent-you')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('timeline-node-dispatch:d2').className).toContain('is-selected');
  });

  it('pauses auto refresh when toggled off or hidden and stops polling on unmount', async () => {
    vi.useFakeTimers();
    apiMocks.getRunTimeline.mockResolvedValue({
      ok: true,
      timeline: runTimeline,
      fingerprint: 'fp-1',
      updatedAt: 1000
    });
    const { unmount } = renderPanel();
    await act(async () => {
      await flushPromises(12);
    });
    expect(apiMocks.getRunTimeline).toHaveBeenCalledTimes(1);

    const toggle = screen.getByTestId('timeline-auto-refresh');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('timeline-refresh-status').textContent).toContain('自动刷新已关闭');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
      await flushPromises();
    });
    expect(apiMocks.getRunTimeline).toHaveBeenCalledTimes(1);

    fireEvent.click(toggle);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await flushPromises();
    });
    expect(apiMocks.getRunTimeline).toHaveBeenCalledTimes(2);

    setDocumentVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.getByTestId('timeline-refresh-status').textContent).toContain('已暂停');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
      await flushPromises();
    });
    expect(apiMocks.getRunTimeline).toHaveBeenCalledTimes(2);

    setDocumentVisibility('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await act(async () => {
      await flushPromises(12);
    });
    expect(apiMocks.getRunTimeline).toHaveBeenCalledTimes(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await flushPromises();
    });
    expect(apiMocks.getRunTimeline).toHaveBeenCalledTimes(4);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
      await flushPromises();
    });
    expect(apiMocks.getRunTimeline).toHaveBeenCalledTimes(4);
  });

  it('keeps existing data when auto refresh fails and recovers on retry', async () => {
    vi.useFakeTimers();
    apiMocks.getRunTimeline
      .mockResolvedValueOnce({
        ok: true,
        timeline: runTimeline,
        fingerprint: 'fp-1',
        updatedAt: 1000
      })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({
        ok: true,
        timeline: runTimeline,
        fingerprint: 'fp-1',
        updatedAt: 1000
      });
    renderPanel();
    await act(async () => {
      await flushPromises(12);
    });
    expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await flushPromises();
    });
    expect(screen.getByTestId('timeline-refresh-status').textContent).toContain(
      '自动刷新失败，将重试'
    );
    expect(screen.getByTestId('timeline-refresh-status').textContent).toContain('offline');
    expect(screen.queryByTestId('timeline-error')).toBeNull();
    expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
      await flushPromises();
    });
    expect(screen.getByTestId('timeline-refresh-status').textContent).toContain('已是最新');
    expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy();
  });

  it('renames a stored session inline with validation, failure and retry states', async () => {
    const pending = deferred<TimelineSessionSummary>();
    const onRenameSession = vi
      .fn()
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce({ ...storedSession, title: '登录回跳' });
    renderPanel(vi.fn(), '', { onRenameSession });
    await waitFor(() => expect(screen.getByTestId('timeline-node-u1')).toBeTruthy());

    fireEvent.click(screen.getByTestId('timeline-rename-sess-claude-001'));
    const input = screen.getByTestId('timeline-rename-input-sess-claude-001') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('timeline-rename-save-sess-claude-001'));
    expect(screen.getByTestId('timeline-session-error-sess-claude-001').textContent).toContain(
      '不能为空'
    );
    expect(onRenameSession).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '  登录回跳  ' } });
    fireEvent.click(screen.getByTestId('timeline-rename-save-sess-claude-001'));
    const saving = screen.getByTestId('timeline-rename-save-sess-claude-001');
    expect(saving).toBeDisabled();
    expect(saving).toHaveAttribute('aria-busy', 'true');
    expect(saving.textContent).toContain('保存中');
    await act(async () => {
      pending.reject(new Error('disk busy'));
      await flushPromises();
    });
    await waitFor(() =>
      expect(screen.getByTestId('timeline-session-error-sess-claude-001').textContent).toContain(
        '重命名失败'
      )
    );
    expect(
      (screen.getByTestId('timeline-rename-input-sess-claude-001') as HTMLInputElement).value
    ).toBe('  登录回跳  ');

    fireEvent.click(screen.getByTestId('timeline-rename-save-sess-claude-001'));
    await waitFor(() =>
      expect(screen.getByTestId('timeline-source-sess-claude-001').textContent).toContain(
        '登录回跳'
      )
    );
    expect(onRenameSession).toHaveBeenLastCalledWith('sess-claude-001', '登录回跳');
    expect(document.querySelector('.ao-tl-hero-session')?.textContent).toBe('登录回跳');
    expect(screen.getByTestId('timeline-notice').textContent).toContain('已重命名会话');
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId('timeline-source-sess-claude-001'))
    );
  });

  it('confirms session deletion with processing and retry states', async () => {
    const pending = deferred<void>();
    const onDeleteSession = vi
      .fn()
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce(undefined);
    renderPanel(vi.fn(), '', { onDeleteSession });
    await waitFor(() => expect(screen.getByTestId('timeline-node-u1')).toBeTruthy());

    fireEvent.click(screen.getByTestId('timeline-delete-sess-claude-001'));
    const confirm = screen.getByTestId(
      'timeline-delete-confirm-sess-claude-001'
    ) as HTMLButtonElement;
    expect(document.activeElement).toBe(confirm);
    fireEvent.click(confirm);
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(confirm.textContent).toContain('删除中');
    await act(async () => {
      pending.reject(new Error('storage busy'));
      await flushPromises();
    });
    await waitFor(() =>
      expect(screen.getByTestId('timeline-session-error-sess-claude-001').textContent).toContain(
        '删除失败'
      )
    );
    expect(screen.getByTestId('timeline-delete-confirm-sess-claude-001')).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('timeline-delete-confirm-sess-claude-001'));
    await waitFor(() => expect(screen.getByTestId('timeline-node-n1')).toBeTruthy());
    expect(onDeleteSession).toHaveBeenCalledTimes(2);
    expect(onDeleteSession).toHaveBeenLastCalledWith('sess-claude-001');
    expect(screen.queryByTestId('timeline-source-sess-claude-001')).toBeNull();
    expect(screen.getByTestId('timeline-notice').textContent).toContain('已删除会话');
  });

  it('exports the current run locally as a downloaded Blob', async () => {
    const { blobs, createObjectURL, downloads } = stubDownloadApis();
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy());

    fireEvent.click(screen.getByTestId('timeline-export'));
    await waitFor(() =>
      expect(screen.getByTestId('timeline-notice').textContent).toContain('已导出 Markdown')
    );
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(downloads[0].download).toBe('修复登录回跳.md');
    expect(downloads[0].href).toBe('blob:timeline-export');
    expect(blobs[0].parts.join('')).toContain('# 协作时间线：修复登录回跳');
    expect(blobs[0].options?.type).toContain('text/markdown');
  });

  it('exports a stored session with processing, failure and retry states', async () => {
    const { blobs, downloads } = stubDownloadApis();
    const first = deferred<{ format: TimelineExportFormat; content: string }>();
    const second = deferred<{ format: TimelineExportFormat; content: string }>();
    const onExportSession = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    renderPanel(vi.fn(), '', { onExportSession });
    await waitFor(() => expect(screen.getByTestId('timeline-node-u1')).toBeTruthy());

    fireEvent.change(screen.getByTestId('timeline-export-format'), {
      target: { value: 'json' }
    });
    fireEvent.click(screen.getByTestId('timeline-export'));
    const exporting = screen.getByTestId('timeline-export');
    expect(exporting).toBeDisabled();
    expect(exporting).toHaveAttribute('aria-busy', 'true');
    expect(exporting.textContent).toContain('导出中');
    expect(screen.getByTestId('timeline-export-format')).toBeDisabled();
    await act(async () => {
      first.reject(new Error('export failed'));
      await flushPromises();
    });
    await waitFor(() =>
      expect(screen.getByTestId('timeline-error').textContent).toContain('导出失败')
    );
    expect(screen.getByTestId('timeline-node-u1')).toBeTruthy();
    expect(screen.getByTestId('timeline-export')).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('timeline-export'));
    expect(screen.getByTestId('timeline-export').textContent).toContain('导出中');
    await act(async () => {
      second.resolve({ format: 'json', content: '{"session":{"id":"sess-claude-001"}}\n' });
      await flushPromises();
    });
    await waitFor(() =>
      expect(screen.getByTestId('timeline-notice').textContent).toContain('已导出 JSON')
    );
    expect(onExportSession).toHaveBeenCalledTimes(2);
    expect(onExportSession).toHaveBeenLastCalledWith('sess-claude-001', 'json');
    expect(downloads[0].download).toBe('login.jsonl.json');
    expect(blobs[0].parts.join('')).toContain('"sess-claude-001"');
    expect(blobs[0].options?.type).toContain('application/json');
  });

  it('records a delivered receipt with immediate processing and refreshes the timeline', async () => {
    const pending = deferred<TimelineReceiptResponse>();
    const onRecordReceipt = vi.fn(() => pending.promise);
    apiMocks.getTimelineSession
      .mockResolvedValueOnce({ ok: true, timeline: receiptTimeline })
      .mockResolvedValueOnce({ ok: true, timeline: deliveredReceiptTimeline });
    renderPanel(vi.fn(), '', { onRecordReceipt });
    await waitFor(() => expect(screen.getByTestId('timeline-node-m1')).toBeTruthy());

    const card = screen.getByTestId('timeline-node-m1').querySelector<HTMLElement>('.ao-tl-card');
    fireEvent.click(card as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('timeline-receipt')).toBeTruthy());
    expect(screen.getByTestId('timeline-receipt-delivered')).toBeTruthy();
    fireEvent.click(screen.getByTestId('timeline-receipt-delivered'));
    const delivering = screen.getByTestId('timeline-receipt-delivered');
    expect(delivering).toBeDisabled();
    expect(delivering).toHaveAttribute('aria-busy', 'true');
    expect(delivering.textContent).toContain('提交中');
    await act(async () => {
      pending.resolve({ ok: true, node: { ...waitingReceiptNode, status: 'delivered' } });
      await flushPromises(12);
    });
    await waitFor(() =>
      expect(screen.getByTestId('timeline-notice').textContent).toContain('已录入送达回执')
    );
    expect(onRecordReceipt).toHaveBeenCalledWith('sess-claude-001', 'delivered', {
      messageId: 'm1'
    });
    expect(apiMocks.getTimelineSession).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('timeline-receipt-delivered')).toBeNull();
    expect(screen.getByTestId('timeline-receipt-reply')).toBeTruthy();
    expect(screen.getByTestId('timeline-receipt-failed')).toBeTruthy();
  });

  it('validates and retries reply receipts without losing the draft', async () => {
    const first = deferred<TimelineReceiptResponse>();
    const second = deferred<TimelineReceiptResponse>();
    const onRecordReceipt = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    apiMocks.getTimelineSession
      .mockResolvedValueOnce({ ok: true, timeline: receiptTimeline })
      .mockResolvedValueOnce({ ok: true, timeline: repliedReceiptTimeline });
    renderPanel(vi.fn(), '', { onRecordReceipt });
    await waitFor(() => expect(screen.getByTestId('timeline-node-m1')).toBeTruthy());

    const card = screen.getByTestId('timeline-node-m1').querySelector<HTMLElement>('.ao-tl-card');
    fireEvent.click(card as HTMLElement);
    await waitFor(() => expect(screen.getByTestId('timeline-receipt')).toBeTruthy());

    fireEvent.click(screen.getByTestId('timeline-receipt-failed'));
    expect(screen.getByLabelText('失败原因')).toBeTruthy();
    fireEvent.click(screen.getByTestId('timeline-receipt-reply'));
    expect(screen.getByLabelText('回复内容')).toBeTruthy();
    fireEvent.click(screen.getByTestId('timeline-receipt-submit'));
    expect(screen.getByTestId('timeline-receipt-error').textContent).toContain('请输入回复内容');
    expect(onRecordReceipt).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('timeline-receipt-text'), {
      target: { value: '已确认' }
    });
    fireEvent.click(screen.getByTestId('timeline-receipt-submit'));
    expect(screen.getByTestId('timeline-receipt-submit').textContent).toContain('提交中');
    expect(screen.getByTestId('timeline-receipt-submit')).toBeDisabled();
    await act(async () => {
      first.reject(new Error('gateway 422'));
      await flushPromises();
    });
    await waitFor(() =>
      expect(screen.getByTestId('timeline-receipt-error').textContent).toContain('回执录入失败')
    );
    expect((screen.getByTestId('timeline-receipt-text') as HTMLTextAreaElement).value).toBe(
      '已确认'
    );
    expect(onRecordReceipt).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('timeline-receipt-submit'));
    await act(async () => {
      second.resolve({
        ok: true,
        result: {
          outbound: { ...waitingReceiptNode, status: 'replied' },
          replyNode: repliedReceiptTimeline.nodes[2]
        }
      });
      await flushPromises(12);
    });
    await waitFor(() =>
      expect(screen.getByTestId('timeline-notice').textContent).toContain('已录入回复回执')
    );
    expect(onRecordReceipt).toHaveBeenLastCalledWith('sess-claude-001', 'reply', {
      messageId: 'm1',
      body: '已确认'
    });
    expect(screen.queryByTestId('timeline-receipt')).toBeNull();
  });

  it('restores saved filter, search query and agent focus from localStorage on open', async () => {
    window.localStorage.setItem(
      TIMELINE_FILTER_STORAGE_KEY,
      JSON.stringify({ filter: 'failed', query: 'abc', agentFocus: 'claude' })
    );
    renderPanel(vi.fn(), '');
    await waitFor(() => expect(screen.getByTestId('timeline-agent-claude')).toBeTruthy());

    expect(screen.getByTestId('timeline-filter-failed')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('timeline-filter-all')).toHaveAttribute('aria-pressed', 'false');
    expect((screen.getByTestId('timeline-search') as HTMLInputElement).value).toBe('abc');
    expect(screen.getByTestId('timeline-agent-claude')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('timeline-agent-you')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('timeline-empty-filter')).toBeTruthy();
    expect(window.localStorage.getItem(TIMELINE_FILTER_STORAGE_KEY)).toBe(
      JSON.stringify({ filter: 'failed', query: 'abc', agentFocus: 'claude' })
    );
  });

  it('persists filter, search and agent focus changes to localStorage', async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy());

    fireEvent.click(screen.getByTestId('timeline-filter-failed'));
    fireEvent.change(screen.getByTestId('timeline-search'), { target: { value: '检查' } });
    expect(JSON.parse(window.localStorage.getItem(TIMELINE_FILTER_STORAGE_KEY) || '')).toEqual({
      filter: 'failed',
      query: '检查',
      agentFocus: ''
    });

    fireEvent.click(screen.getByTestId('timeline-agent-you'));
    expect(JSON.parse(window.localStorage.getItem(TIMELINE_FILTER_STORAGE_KEY) || '')).toEqual({
      filter: 'failed',
      query: '检查',
      agentFocus: 'you'
    });

    fireEvent.click(screen.getByTestId('timeline-filter-all'));
    fireEvent.change(screen.getByTestId('timeline-search'), { target: { value: '' } });
    fireEvent.click(screen.getByTestId('timeline-agent-you'));
    expect(JSON.parse(window.localStorage.getItem(TIMELINE_FILTER_STORAGE_KEY) || '')).toEqual({
      filter: 'all',
      query: '',
      agentFocus: ''
    });
  });

  it('restores the last filters when the panel reopens', async () => {
    const view = renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy());

    fireEvent.click(screen.getByTestId('timeline-filter-failed'));
    fireEvent.change(screen.getByTestId('timeline-search'), { target: { value: '限流' } });
    fireEvent.click(screen.getByTestId('timeline-agent-you'));
    expect((screen.getByTestId('timeline-search') as HTMLInputElement).value).toBe('限流');

    view.rerender(<TimelinePanel open={false} onClose={view.onClose} runId="run-1" />);
    view.rerender(<TimelinePanel open onClose={view.onClose} runId="run-1" />);
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d2')).toBeTruthy());

    expect(screen.getByTestId('timeline-filter-failed')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('timeline-filter-all')).toHaveAttribute('aria-pressed', 'false');
    expect((screen.getByTestId('timeline-search') as HTMLInputElement).value).toBe('限流');
    expect(screen.getByTestId('timeline-agent-you')).toHaveAttribute('aria-pressed', 'true');
  });

  it('falls back to default filters when localStorage holds invalid JSON', async () => {
    window.localStorage.setItem(TIMELINE_FILTER_STORAGE_KEY, '{not json');
    renderPanel();
    await waitFor(() => expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy());

    expect(screen.getByTestId('timeline-filter-all')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('timeline-filter-failed')).toHaveAttribute('aria-pressed', 'false');
    expect((screen.getByTestId('timeline-search') as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('timeline-agent-you')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('timeline-agent-codex')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('timeline-error')).toBeNull();
    expect(screen.getByTestId('timeline-node-dispatch:d1')).toBeTruthy();
  });
});
