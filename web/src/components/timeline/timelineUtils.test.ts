import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TimelineData, TimelineNode } from '../../api/types';
import {
  agentMeta,
  buildReceiptPayload,
  buildTimelineExport,
  canRecordReceipt,
  defaultTimelineFilterState,
  DEMO_TIMELINE,
  edgeKindClass,
  filterTimelineNodes,
  formatMinuteKey,
  formatTotalDuration,
  loadTimelineFilterState,
  nodeDurationMinutes,
  nodeSearchText,
  nodeTypeGlyph,
  nodeTypeLabel,
  normalizeTimelineFilterState,
  receiptResultNode,
  redactTimelineText,
  ribbonDots,
  saveTimelineFilterState,
  statusView,
  timelineAgentCounts,
  timelineExportFilename,
  TIMELINE_FILTER_AGENT_MAX,
  TIMELINE_FILTER_QUERY_MAX,
  TIMELINE_FILTER_STORAGE_KEY,
  timelineToJson,
  timelineToMarkdown,
  timelineTrack,
  timelineTreeLayout,
  timelineVersionOf,
  validateSessionTitle,
  timelineTimeInfo,
  type TimelineFilter,
  type TimelineFilterState
} from './timelineUtils';

const nodes: TimelineNode[] = [
  {
    id: '1',
    type: 'outbound',
    status: 'replied',
    durationText: '6 分钟',
    agent: 'claude',
    body: '登录页算限流吗？'
  },
  { id: '2', type: 'outbound', status: 'delivered', agent: 'claude', target: 'codex' },
  {
    id: '3',
    type: 'outbound',
    status: 'failed',
    failReason: '没有送达',
    agent: 'claude',
    agentLabel: 'Claude Code'
  },
  { id: '4', type: 'child_node', status: 'active', agent: 'codex' },
  { id: '5', type: 'inbound', status: 'in', agent: 'deepseek' },
  { id: '6', type: 'user', status: 'none', agent: 'you' }
];

describe('timelineUtils', () => {
  it('maps agent metadata with light/dark safe token colors', () => {
    expect(agentMeta('codex')).toMatchObject({
      name: 'Codex',
      color: 'var(--ao-success)',
      soft: 'var(--ao-success-soft)'
    });
    expect(agentMeta('claude').color).toBe('var(--ao-warning)');
    expect(agentMeta('coordinator').name).toBe('协调者');
    expect(agentMeta('custom-agent', '自定义 Agent')).toMatchObject({
      name: '自定义 Agent',
      color: 'var(--ao-muted)',
      soft: 'var(--ao-surface-muted)'
    });
    expect(agentMeta(undefined).key).toBe('worker');
  });

  it('filters nodes by status, search text and agent focus', () => {
    expect(filterTimelineNodes(nodes, 'all')).toHaveLength(6);
    expect(filterTimelineNodes(nodes, 'replied').map((n) => n.id)).toEqual(['1', '2']);
    expect(filterTimelineNodes(nodes, 'failed').map((n) => n.id)).toEqual(['3']);
    expect(filterTimelineNodes(nodes, 'active').map((n) => n.id)).toEqual(['4']);
    expect(filterTimelineNodes(nodes, 'in').map((n) => n.id)).toEqual(['5']);
    expect(filterTimelineNodes(nodes, 'all', { query: '限流' }).map((n) => n.id)).toEqual(['1']);
    expect(filterTimelineNodes(nodes, 'all', { query: '没有送达' }).map((n) => n.id)).toEqual([
      '3'
    ]);
    expect(filterTimelineNodes(nodes, 'all', { agentFocus: 'codex' }).map((n) => n.id)).toEqual([
      '2',
      '4'
    ]);
    expect(filterTimelineNodes(nodes, 'all', { agentFocus: 'claude', query: '速率' })).toEqual([]);
    expect(nodeSearchText(nodes[0])).toContain('登录页');
  });

  it('renders full and short status text per state', () => {
    expect(statusView(nodes[0])).toEqual({
      text: '已回复，用时 6 分钟',
      short: '已回复',
      tone: 'ok'
    });
    expect(statusView(nodes[1])).toEqual({ text: '已送达', short: '已送达', tone: 'ok' });
    expect(statusView(nodes[2])).toEqual({ text: '✕ 没有送达', short: '未送达', tone: 'fail' });
    expect(statusView(nodes[3])).toEqual({ text: '● 进行中…', short: '进行中', tone: 'wait' });
    expect(statusView(nodes[4])).toEqual({
      text: '对方主动发问 · 待回复',
      short: '待回复',
      tone: 'in'
    });
    expect(statusView(nodes[5])).toEqual({ text: '', short: '', tone: '' });
    expect(statusView({ id: 'w', type: 'outbound', status: 'waiting' }).text).toBe('等待送达…');
    expect(statusView({ id: 'r', type: 'outbound', status: 'replied' }).text).toBe('已回复');
  });

  it('classifies edges, durations, labels and glyphs', () => {
    expect(edgeKindClass({ id: 'e', from: 'a', kind: 'failed' })).toBe('is-failed');
    expect(edgeKindClass({ id: 'e', from: 'a', kind: 'inbound' })).toBe('is-inbound');
    expect(edgeKindClass({ id: 'e', from: 'a', kind: 'delivered' })).toBe('is-delivered');
    expect(edgeKindClass({ id: 'e', from: 'a', kind: 'child' })).toBe('is-child');
    expect(edgeKindClass({ id: 'e', from: 'a', kind: 'replied' })).toBe('is-replied');
    expect(formatTotalDuration(0)).toBe('');
    expect(formatTotalDuration(45)).toBe('45 秒');
    expect(formatTotalDuration(600)).toBe('10 分钟');
    expect(formatTotalDuration(3900)).toBe('1 小时 5 分钟');
    expect(formatTotalDuration(7200)).toBe('2 小时');
    expect(nodeTypeLabel({ id: 'a', type: 'outbound' })).toBe('派发 / 外发');
    expect(nodeTypeLabel({ id: 'b', type: 'reply' })).toBe('回复');
    expect(nodeTypeLabel({ id: 'e', type: 'tool' })).toBe('工具调用');
    expect(nodeTypeLabel({ id: 'f', type: 'step' })).toBe('过程输出');
    expect(nodeTypeGlyph({ id: 'c', type: 'user' })).toBe('✦');
    expect(nodeTypeGlyph({ id: 'd', type: 'outbound', status: 'failed' })).toBe('✕');
    expect(nodeTypeGlyph({ id: 'g', type: 'tool' })).toBe('⚙');
  });

  it('builds time buckets, ribbon dots and agent counts', () => {
    const timed: TimelineNode[] = [
      { id: 'x', type: 'user', agent: 'you', ts: 3_600_000, time: '01:00' },
      { id: 'y', type: 'result', agent: 'claude', ts: 3_660_000, time: '01:01' },
      { id: 'z', type: 'outbound', agent: 'claude', time: '01:01', target: 'codex' },
      { id: 'w', type: 'reply', agent: 'codex', time: '01:02' }
    ];
    const info = timelineTimeInfo(timed);
    expect(info.get('x')).toEqual({ key: 60, label: '01:00' });
    expect(info.get('y')?.key).toBe(61);
    expect(info.get('z')?.key).toBe(61);
    const dots = ribbonDots(timed, info);
    expect(dots.map((dot) => dot.node.id)).toEqual(['x', 'y', 'z', 'w']);
    expect(dots[0].percent).toBe(3);
    expect(dots[dots.length - 1].percent).toBe(97);
    const single = ribbonDots([timed[0]], info);
    expect(single[0].percent).toBe(50);
    const counts = timelineAgentCounts(timed);
    expect(counts[0]).toMatchObject({ key: 'claude', count: 2 });
    expect(counts.find((row) => row.key === 'codex')?.count).toBe(1);
    expect(counts.find((row) => row.key === 'you')?.meta.icon).toBe('你');
  });

  it('ships a demo timeline with failed, child and replied states', () => {
    expect(DEMO_TIMELINE.nodes.length).toBe(13);
    expect(DEMO_TIMELINE.edges.map((edge) => edge.kind)).toContain('failed');
    expect(DEMO_TIMELINE.nodes.some((node) => node.type === 'child_node')).toBe(true);
    expect(DEMO_TIMELINE.nodes.find((node) => node.id === 'n5')?.parentId).toBe('n4');
  });

  it('derives stable timeline versions from fingerprint, timestamp or JSON', () => {
    expect(timelineVersionOf({ fingerprint: 'fp-1', updatedAt: 10 })).toBe('fingerprint:fp-1');
    expect(timelineVersionOf({ updatedAt: 1200 })).toBe('updatedAt:1200');
    expect(
      timelineVersionOf({
        timeline: {
          session: null,
          nodes: [],
          edges: [],
          updatedAt: '2026-12-18T10:00:00Z'
        }
      })
    ).toBe('updatedAt:2026-12-18T10:00:00Z');

    const left: TimelineData = {
      session: { id: 's1', title: '登录' },
      nodes: [{ id: 'n1', type: 'user', status: 'none' }],
      edges: []
    };
    const right: TimelineData = {
      session: { title: '登录', id: 's1' },
      nodes: [{ status: 'none', id: 'n1', type: 'user' }],
      edges: []
    };
    expect(timelineVersionOf(left)).toBe(timelineVersionOf(right));
    expect(timelineVersionOf({ ...left, fingerprint: 'a' })).not.toBe(
      timelineVersionOf({ ...right, fingerprint: 'b' })
    );
  });

  it('exports redacted JSON and readable Markdown summaries', () => {
    const fakeSk = ['sk', '1234567890abcdef'].join('-');
    const data: TimelineData = {
      session: {
        id: 'sess-1',
        title: '登录/回跳:实验?',
        project: 'my-app',
        adapter: 'codex',
        source: 'import'
      },
      nodes: [
        {
          id: 'm1',
          time: '14:05',
          type: 'outbound',
          agent: 'you',
          target: 'codex',
          title: '发给 Codex',
          body: `Authorization: Bearer abcdefgh12345678\n第二行 ${fakeSk}`,
          status: 'replied',
          duration: '1 分钟',
          actions: [{ icon: '✎', text: '编辑 redirect.ts', diff: '+2 -1' }]
        },
        {
          id: 'r1',
          time: '14:06',
          type: 'reply',
          agent: 'codex',
          title: 'Codex 回复',
          body: '已完成',
          status: 'replied'
        }
      ],
      edges: [
        {
          id: 'e1',
          from: 'm1',
          to: 'r1',
          kind: 'replied',
          label: '1 分钟'
        }
      ],
      summary: {
        messageCount: 2,
        waitingCount: 0,
        repliedCount: 1,
        failedCount: 0,
        totalSec: 60
      }
    };

    const json = timelineToJson(data);
    const parsed = JSON.parse(json) as TimelineData;
    expect(parsed.session?.id).toBe('sess-1');
    expect(parsed.nodes).toHaveLength(2);
    expect(parsed.edges).toHaveLength(1);
    expect(json).not.toContain('abcdefgh12345678');
    expect(json).not.toContain(fakeSk);
    expect(json).toContain('[redacted]');

    const markdown = timelineToMarkdown(data);
    expect(markdown).toContain('# 协作时间线：登录/回跳:实验?');
    expect(markdown).toContain('## 统计');
    expect(markdown).toContain('事件数：2');
    expect(markdown).toContain('已回复：1');
    expect(markdown).toContain('总用时：1 分钟');
    expect(markdown).toContain('## 节点');
    expect(markdown).toContain('### 1. 14:05 · 发给 Codex');
    expect(markdown).toContain('- 内容：');
    expect(markdown).toContain('> 第二行 [redacted]');
    expect(markdown).toContain('## 边关系');
    expect(markdown).toContain('`m1` → `r1` · replied · 1 分钟');
    expect(markdown).not.toContain('abcdefgh12345678');
    expect(buildTimelineExport(data, 'markdown')).toBe(markdown);
    expect(buildTimelineExport(data, 'json')).toBe(json);
    expect(timelineExportFilename(data, 'markdown')).toBe('登录-回跳-实验.md');
    expect(timelineExportFilename(data, 'json')).toBe('登录-回跳-实验.json');
    expect(redactTimelineText('Bearer abcdefgh1234 sk-abcdefgh1234')).toBe(
      'Bearer [redacted] [redacted]'
    );
  });

  it('validates session titles and builds receipt payloads', () => {
    expect(validateSessionTitle('  会话标题  ')).toEqual({
      title: '会话标题',
      error: ''
    });
    expect(validateSessionTitle('   ').error).toContain('不能为空');
    expect(validateSessionTitle('长'.repeat(81)).error).toContain('80');
    expect(validateSessionTitle('长'.repeat(80)).error).toBe('');

    const waiting: TimelineNode = {
      id: 'm1',
      type: 'outbound',
      agent: 'you',
      target: 'codex',
      body: '需要确认',
      status: 'waiting'
    };
    expect(canRecordReceipt(waiting)).toBe(true);
    expect(canRecordReceipt({ ...waiting, status: 'delivered' })).toBe(true);
    expect(canRecordReceipt({ ...waiting, status: 'replied' })).toBe(false);
    expect(canRecordReceipt({ ...waiting, type: 'reply' })).toBe(false);
    expect(buildReceiptPayload('delivered', waiting)).toEqual({ messageId: 'm1' });
    expect(buildReceiptPayload('reply', waiting, { body: ' 已确认 ' })).toEqual({
      messageId: 'm1',
      body: '已确认'
    });
    expect(buildReceiptPayload('failed', waiting, { reason: ' 超时 ' })).toEqual({
      messageId: 'm1',
      reason: '超时'
    });
    expect(receiptResultNode({ node: { ...waiting, status: 'delivered' } })?.status).toBe(
      'delivered'
    );
    expect(
      receiptResultNode({ result: { outbound: { ...waiting, status: 'replied' } } })?.status
    ).toBe('replied');
    expect(receiptResultNode(undefined)).toBeNull();
  });

  it('parses durations, formats minute ticks and maps nodes onto a shared track', () => {
    expect(nodeDurationMinutes({ id: 'a', type: 'outbound', durationSec: 600 })).toBe(10);
    expect(nodeDurationMinutes({ id: 'b', type: 'outbound', duration: '6 分钟' })).toBe(6);
    expect(nodeDurationMinutes({ id: 'c', type: 'outbound', durationText: '1 小时 5 分钟' })).toBe(
      65
    );
    expect(nodeDurationMinutes({ id: 'd', type: 'outbound', durationText: '45 秒' })).toBe(0.75);
    expect(nodeDurationMinutes({ id: 'e', type: 'user' })).toBeNull();
    expect(nodeDurationMinutes({ id: 'f', type: 'user', durationText: '很久' })).toBeNull();
    expect(formatMinuteKey(845)).toBe('14:05');
    expect(formatMinuteKey(1440 + 30)).toBe('00:30');

    const trackNodes: TimelineNode[] = [
      { id: 'start', type: 'user', agent: 'you', ts: 3_600_000, time: '01:00' },
      {
        id: 'ask',
        type: 'outbound',
        agent: 'claude',
        ts: 3_660_000,
        time: '01:01',
        status: 'replied',
        durationSec: 300,
        durationText: '5 分钟'
      },
      { id: 'reply', type: 'reply', agent: 'codex', ts: 3_960_000, time: '01:06' }
    ];
    const info = timelineTimeInfo(trackNodes);
    const track = timelineTrack(trackNodes, info);
    expect(track.hasClock).toBe(true);
    const start = track.entries.get('start');
    const ask = track.entries.get('ask');
    const reply = track.entries.get('reply');
    expect(start).toMatchObject({ startPct: 4, hasRange: false, widthPct: 0 });
    expect(ask?.hasRange).toBe(true);
    expect(ask?.widthPct).toBeGreaterThan(0);
    expect(ask?.startPct).toBeCloseTo(4 + (1 / 6) * 92, 2);
    expect(reply?.startPct).toBeCloseTo(96, 2);
    expect(track.ticks.map((tick) => tick.label)).toEqual(['01:00', '01:03', '01:06']);

    const dots = ribbonDots(trackNodes, info, track.entries);
    expect(dots.find((dot) => dot.node.id === 'reply')?.percent).toBeCloseTo(96, 2);

    const noClock = timelineTrack(
      [
        { id: 'x', type: 'user', agent: 'you' },
        { id: 'y', type: 'result', agent: 'claude' }
      ],
      timelineTimeInfo([
        { id: 'x', type: 'user', agent: 'you' },
        { id: 'y', type: 'result', agent: 'claude' }
      ])
    );
    expect(noClock.hasClock).toBe(false);
    expect(noClock.entries.get('x')?.startPct).toBe(4);
    expect(noClock.entries.get('y')?.startPct).toBe(96);
  });

  it('lays out nodes as a causal tree with trunk continuations for replies and child runs', () => {
    const treeNodes: TimelineNode[] = [
      { id: 'root', type: 'user', agent: 'you' },
      { id: 'a', type: 'outbound', agent: 'you', parentId: 'root' },
      { id: 'a1', type: 'reply', agent: 'codex', parentId: 'a' },
      { id: 'b', type: 'outbound', agent: 'you', parentId: 'root' },
      { id: 'b1', type: 'child_node', agent: 'claude', parentId: 'b' },
      { id: 'c', type: 'result', agent: 'claude' },
      { id: 'c1', type: 'result', agent: 'claude' }
    ];
    const layout = timelineTreeLayout(treeNodes, [
      { id: 'e1', from: 'c', to: 'c1', kind: 'replied' }
    ]);
    expect(layout.ordered.map((node) => node.id)).toEqual([
      'root',
      'a',
      'a1',
      'b',
      'b1',
      'c',
      'c1'
    ]);
    expect(layout.rows.get('root')).toEqual({ depth: 0, isLast: false, trunk: [] });
    expect(layout.rows.get('a')).toEqual({ depth: 1, isLast: false, trunk: [] });
    expect(layout.rows.get('a1')).toEqual({ depth: 2, isLast: true, trunk: [true] });
    expect(layout.rows.get('b')).toEqual({ depth: 1, isLast: true, trunk: [] });
    expect(layout.rows.get('b1')).toEqual({ depth: 2, isLast: true, trunk: [false] });
    expect(layout.rows.get('c')).toEqual({ depth: 0, isLast: true, trunk: [] });
    expect(layout.rows.get('c1')).toEqual({ depth: 1, isLast: true, trunk: [] });

    const filtered = timelineTreeLayout(
      treeNodes.filter((node) => node.id !== 'root' && node.id !== 'a'),
      []
    );
    expect(filtered.ordered.map((node) => node.id)).toEqual(['a1', 'b', 'b1', 'c', 'c1']);
    expect(filtered.rows.get('a1')).toMatchObject({ depth: 0 });
    expect(timelineTreeLayout([])).toEqual({ ordered: [], rows: new Map() });
  });
});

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

describe('timeline filter state storage', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  afterEach(() => {
    if (typeof window !== 'undefined' && window.localStorage) window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('exposes the storage key and defaults', () => {
    expect(TIMELINE_FILTER_STORAGE_KEY).toBe('agent-office.timeline.filters.v1');
    expect(TIMELINE_FILTER_QUERY_MAX).toBe(200);
    expect(TIMELINE_FILTER_AGENT_MAX).toBe(120);
    expect(defaultTimelineFilterState()).toEqual({ filter: 'all', query: '', agentFocus: '' });
    const first = defaultTimelineFilterState();
    first.query = 'mutated';
    expect(defaultTimelineFilterState()).toEqual({ filter: 'all', query: '', agentFocus: '' });
  });

  it('normalizes valid and invalid filter states', () => {
    expect(
      normalizeTimelineFilterState({ filter: 'failed', query: ' abc ', agentFocus: ' claude ' })
    ).toEqual({ filter: 'failed', query: 'abc', agentFocus: 'claude' });
    for (const filter of ['all', 'replied', 'failed', 'active', 'in']) {
      expect(normalizeTimelineFilterState({ filter }).filter).toBe(filter);
    }
    expect(normalizeTimelineFilterState({ filter: 'bogus', query: 123, agentFocus: null })).toEqual(
      { filter: 'all', query: '', agentFocus: '' }
    );
    expect(normalizeTimelineFilterState({ query: ['x'], agentFocus: { a: 1 } })).toEqual({
      filter: 'all',
      query: '',
      agentFocus: ''
    });
    expect(
      normalizeTimelineFilterState({
        filter: 'active',
        query: ` ${'q'.repeat(TIMELINE_FILTER_QUERY_MAX + 50)} `,
        agentFocus: ` ${'a'.repeat(TIMELINE_FILTER_AGENT_MAX + 50)} `
      })
    ).toEqual({
      filter: 'active',
      query: 'q'.repeat(TIMELINE_FILTER_QUERY_MAX),
      agentFocus: 'a'.repeat(TIMELINE_FILTER_AGENT_MAX)
    });
    for (const raw of [null, undefined, 'text', ['failed'], 42, true]) {
      expect(normalizeTimelineFilterState(raw)).toEqual(defaultTimelineFilterState());
    }
  });

  it('loads defaults when missing or invalid and round-trips valid state', () => {
    expect(loadTimelineFilterState()).toEqual(defaultTimelineFilterState());

    window.localStorage.setItem(TIMELINE_FILTER_STORAGE_KEY, '{not json');
    expect(loadTimelineFilterState()).toEqual(defaultTimelineFilterState());

    for (const raw of ['"abc"', '["failed"]', 'null', '42', 'true']) {
      window.localStorage.setItem(TIMELINE_FILTER_STORAGE_KEY, raw);
      expect(loadTimelineFilterState()).toEqual(defaultTimelineFilterState());
    }

    const state: TimelineFilterState = { filter: 'failed', query: 'abc', agentFocus: 'claude' };
    saveTimelineFilterState(state);
    expect(window.localStorage.getItem(TIMELINE_FILTER_STORAGE_KEY)).toBe(JSON.stringify(state));
    expect(loadTimelineFilterState()).toEqual(state);
  });

  it('reads through an explicit storage and swallows getItem errors', () => {
    const getItem = vi.fn(() => JSON.stringify({ filter: 'in', query: 'ci', agentFocus: 'codex' }));
    expect(loadTimelineFilterState({ getItem } as unknown as Storage)).toEqual({
      filter: 'in',
      query: 'ci',
      agentFocus: 'codex'
    });
    expect(getItem).toHaveBeenCalledWith(TIMELINE_FILTER_STORAGE_KEY);

    expect(loadTimelineFilterState({ getItem: () => null } as unknown as Storage)).toEqual(
      defaultTimelineFilterState()
    );
    expect(
      loadTimelineFilterState({
        getItem: () => {
          throw new Error('storage blocked');
        }
      } as unknown as Storage)
    ).toEqual(defaultTimelineFilterState());
    expect(loadTimelineFilterState(null as unknown as Storage)).toEqual(
      defaultTimelineFilterState()
    );
  });

  it('writes normalized JSON and swallows setItem errors', () => {
    const setItem = vi.fn();
    const storage = { setItem } as unknown as Storage;
    saveTimelineFilterState(
      { filter: 'failed', query: '  review  ', agentFocus: '  claude  ' },
      storage
    );
    expect(setItem).toHaveBeenCalledWith(
      TIMELINE_FILTER_STORAGE_KEY,
      JSON.stringify({ filter: 'failed', query: 'review', agentFocus: 'claude' })
    );

    setItem.mockClear();
    saveTimelineFilterState(
      {
        filter: 'bogus' as TimelineFilter,
        query: 'q'.repeat(TIMELINE_FILTER_QUERY_MAX + 20),
        agentFocus: 'a'.repeat(TIMELINE_FILTER_AGENT_MAX + 20)
      },
      storage
    );
    expect(setItem).toHaveBeenCalledWith(
      TIMELINE_FILTER_STORAGE_KEY,
      JSON.stringify({
        filter: 'all',
        query: 'q'.repeat(TIMELINE_FILTER_QUERY_MAX),
        agentFocus: 'a'.repeat(TIMELINE_FILTER_AGENT_MAX)
      })
    );

    expect(() =>
      saveTimelineFilterState({ filter: 'failed', query: 'review', agentFocus: 'claude' }, {
        setItem: () => {
          throw new Error('quota exceeded');
        }
      } as unknown as Storage)
    ).not.toThrow();
    expect(() =>
      saveTimelineFilterState(
        { filter: 'failed', query: 'review', agentFocus: 'claude' },
        null as unknown as Storage
      )
    ).not.toThrow();
  });
});
