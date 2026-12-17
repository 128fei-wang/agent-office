import { describe, expect, it } from 'vitest';
import type { TimelineNode } from '../../api/types';
import {
  agentMeta,
  DEMO_TIMELINE,
  edgeKindClass,
  filterTimelineNodes,
  formatTotalDuration,
  statusView
} from './timelineUtils';

const nodes: TimelineNode[] = [
  { id: '1', type: 'outbound', status: 'replied', durationText: '6 分钟' },
  { id: '2', type: 'outbound', status: 'delivered' },
  { id: '3', type: 'outbound', status: 'failed', failReason: '没有送达' },
  { id: '4', type: 'child_node', status: 'active' },
  { id: '5', type: 'inbound', status: 'in' },
  { id: '6', type: 'user', status: 'none' }
];

describe('timelineUtils', () => {
  it('maps agent metadata with fallbacks', () => {
    expect(agentMeta('codex').name).toBe('Codex');
    expect(agentMeta('claude').color).toBe('var(--ao-warning)');
    expect(agentMeta('coordinator').name).toBe('协调者');
    expect(agentMeta('custom-agent', '自定义 Agent')).toMatchObject({
      name: '自定义 Agent',
      color: 'var(--ao-muted)'
    });
    expect(agentMeta(undefined).key).toBe('worker');
  });

  it('filters nodes by status', () => {
    expect(filterTimelineNodes(nodes, 'all')).toHaveLength(6);
    expect(filterTimelineNodes(nodes, 'replied').map((n) => n.id)).toEqual(['1', '2']);
    expect(filterTimelineNodes(nodes, 'failed').map((n) => n.id)).toEqual(['3']);
    expect(filterTimelineNodes(nodes, 'active').map((n) => n.id)).toEqual(['4']);
    expect(filterTimelineNodes(nodes, 'in').map((n) => n.id)).toEqual(['5']);
  });

  it('renders status text per state', () => {
    expect(statusView(nodes[0])).toEqual({ text: '已回复，用时 6 分钟', tone: 'ok' });
    expect(statusView(nodes[1])).toEqual({ text: '已送达', tone: 'ok' });
    expect(statusView(nodes[2])).toEqual({ text: '✕ 没有送达', tone: 'fail' });
    expect(statusView(nodes[3])).toEqual({ text: '● 进行中…', tone: 'wait' });
    expect(statusView(nodes[4])).toEqual({ text: '对方主动发问 · 待回复', tone: 'in' });
    expect(statusView(nodes[5])).toEqual({ text: '', tone: '' });
    expect(statusView({ id: 'w', type: 'outbound', status: 'waiting' }).text).toBe('等待送达…');
    expect(statusView({ id: 'r', type: 'outbound', status: 'replied' }).text).toBe('已回复');
  });

  it('classifies edges, durations and ships a demo timeline', () => {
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
    expect(DEMO_TIMELINE.nodes.length).toBe(13);
    expect(DEMO_TIMELINE.edges.map((edge) => edge.kind)).toContain('failed');
    expect(DEMO_TIMELINE.nodes.some((node) => node.type === 'child_node')).toBe(true);
  });
});
