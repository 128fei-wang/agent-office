import { describe, expect, it } from 'vitest';
import type { TimelineNode } from '../../api/types';
import {
  agentMeta,
  DEMO_TIMELINE,
  edgeKindClass,
  filterTimelineNodes,
  formatTotalDuration,
  nodeSearchText,
  nodeTypeGlyph,
  nodeTypeLabel,
  ribbonDots,
  statusView,
  timelineAgentCounts,
  timelineTimeInfo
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
    expect(nodeTypeGlyph({ id: 'c', type: 'user' })).toBe('✦');
    expect(nodeTypeGlyph({ id: 'd', type: 'outbound', status: 'failed' })).toBe('✕');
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
});
