import type { TimelineData, TimelineEdge, TimelineNode } from '../../api/types';

export type TimelineFilter = 'all' | 'replied' | 'failed' | 'active' | 'in';

export interface AgentMeta {
  key: string;
  name: string;
  color: string;
  soft: string;
  icon: string;
}

const AGENTS: Record<string, AgentMeta> = {
  you: {
    key: 'you',
    name: '你',
    color: 'var(--ao-accent)',
    soft: 'var(--ao-accent-soft)',
    icon: '你'
  },
  claude: {
    key: 'claude',
    name: 'Claude Code',
    color: 'var(--ao-warning)',
    soft: 'var(--ao-warning-soft)',
    icon: 'C'
  },
  codex: {
    key: 'codex',
    name: 'Codex',
    color: 'var(--ao-success)',
    soft: 'var(--ao-success-soft)',
    icon: 'Co'
  },
  antigravity: {
    key: 'antigravity',
    name: 'Antigravity',
    color: 'var(--ao-purple)',
    soft: 'var(--ao-purple-soft)',
    icon: 'A'
  },
  deepseek: {
    key: 'deepseek',
    name: 'DeepSeek',
    color: 'var(--ao-accent)',
    soft: 'var(--ao-accent-soft)',
    icon: 'D'
  },
  gemini: {
    key: 'gemini',
    name: 'Gemini',
    color: 'var(--ao-warning)',
    soft: 'var(--ao-warning-soft)',
    icon: 'G'
  },
  coordinator: {
    key: 'coordinator',
    name: '协调者',
    color: 'var(--ao-purple)',
    soft: 'var(--ao-purple-soft)',
    icon: '协'
  },
  worker: {
    key: 'worker',
    name: 'Worker',
    color: 'var(--ao-muted)',
    soft: 'var(--ao-surface-muted)',
    icon: 'W'
  }
};

export function agentMeta(agent?: string, label?: string): AgentMeta {
  const key = String(agent || '').trim() || 'worker';
  const known = AGENTS[key];
  if (known) {
    return label ? { ...known, name: label } : known;
  }
  const display = label || key;
  return {
    key,
    name: display,
    color: 'var(--ao-muted)',
    soft: 'var(--ao-surface-muted)',
    icon: display.slice(0, 2).toUpperCase() || '?'
  };
}

export interface StatusView {
  text: string;
  short: string;
  tone: 'wait' | 'ok' | 'fail' | 'in' | '';
}

export function statusView(node: TimelineNode): StatusView {
  const status = String(node.status || 'none');
  switch (status) {
    case 'active':
      return { text: '● 进行中…', short: '进行中', tone: 'wait' };
    case 'waiting':
      return { text: '等待送达…', short: '等待', tone: 'wait' };
    case 'delivered':
      return { text: '已送达', short: '已送达', tone: 'ok' };
    case 'replied': {
      const duration = node.duration || node.durationText || '';
      return {
        text: duration ? `已回复，用时 ${duration}` : '已回复',
        short: '已回复',
        tone: 'ok'
      };
    }
    case 'failed':
      return { text: `✕ ${node.failReason || '失败'}`, short: '未送达', tone: 'fail' };
    case 'in':
      return { text: '对方主动发问 · 待回复', short: '待回复', tone: 'in' };
    default:
      return { text: '', short: '', tone: '' };
  }
}

export function nodeSearchText(node: TimelineNode): string {
  const actions = Array.isArray(node.actions)
    ? node.actions.map((action) => `${action.icon || ''} ${action.text || ''} ${action.diff || ''}`)
    : [];
  return [
    node.title,
    node.body,
    node.agent,
    node.agentLabel,
    node.target,
    node.status,
    node.failReason,
    node.time,
    node.bubble?.text,
    ...actions
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

export interface TimelineQuery {
  query?: string;
  agentFocus?: string;
}

export function filterTimelineNodes(
  nodes: TimelineNode[],
  filter: TimelineFilter,
  options: TimelineQuery = {}
): TimelineNode[] {
  const query = String(options.query || '')
    .trim()
    .toLowerCase();
  const focus = String(options.agentFocus || '').trim();
  return nodes.filter((node) => {
    if (filter === 'replied') {
      if (node.status !== 'replied' && node.status !== 'delivered') return false;
    } else if (filter !== 'all' && node.status !== filter) {
      return false;
    }
    if (focus && node.agent !== focus && node.target !== focus) return false;
    if (query && !nodeSearchText(node).includes(query)) return false;
    return true;
  });
}

export function edgeKindClass(edge: TimelineEdge): string {
  const kind = String(edge.kind || 'replied');
  if (kind === 'failed') return 'is-failed';
  if (kind === 'inbound') return 'is-inbound';
  if (kind === 'delivered') return 'is-delivered';
  if (kind === 'child') return 'is-child';
  return 'is-replied';
}

export function formatTotalDuration(seconds?: number): string {
  const value = Number(seconds || 0);
  if (!Number.isFinite(value) || value <= 0) return '';
  if (value < 60) return `${Math.round(value)} 秒`;
  if (value < 3600) return `${Math.round(value / 60)} 分钟`;
  const hours = Math.floor(value / 3600);
  const minutes = Math.round((value % 3600) / 60);
  return minutes ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
}

export interface NodeTimeInfo {
  key: number;
  label: string;
}

/** Resolve each node to a minute bucket + clock label for ordering and ribbon. */
export function timelineTimeInfo(nodes: TimelineNode[]): Map<string, NodeTimeInfo> {
  const out = new Map<string, NodeTimeInfo>();
  nodes.forEach((node, index) => {
    let key: number | null = null;
    let label = String(node.time || '').trim();
    if (typeof node.ts === 'number' && Number.isFinite(node.ts)) {
      key = Math.floor(node.ts / 60000);
      if (!label) {
        try {
          label = new Date(node.ts).toISOString().slice(11, 16);
        } catch {
          label = '';
        }
      }
    }
    if (key === null) {
      const match = /^(\d{1,2}):(\d{2})/.exec(label);
      if (match) {
        key = Number(match[1]) * 60 + Number(match[2]);
      }
    }
    if (key === null) {
      key = 100000 + index;
      label = label || `#${index + 1}`;
    }
    if (!label) {
      label = `#${index + 1}`;
    }
    out.set(node.id, { key, label });
  });
  return out;
}

export interface RibbonDot {
  node: TimelineNode;
  percent: number;
}

/** Evenly distribute nodes along the overview ribbon in chronological order. */
export function ribbonDots(
  nodes: TimelineNode[],
  timeInfo: Map<string, NodeTimeInfo>
): RibbonDot[] {
  if (!nodes.length) return [];
  const ordered = nodes
    .map((node, index) => ({
      node,
      index,
      key: timeInfo.get(node.id)?.key ?? index
    }))
    .sort((a, b) => (a.key === b.key ? a.index - b.index : a.key - b.key));
  return ordered.map((row, position) => ({
    node: row.node,
    percent: ordered.length === 1 ? 50 : 3 + (position / (ordered.length - 1)) * 94
  }));
}

export interface AgentCount {
  key: string;
  meta: AgentMeta;
  count: number;
}

export function timelineAgentCounts(nodes: TimelineNode[]): AgentCount[] {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    const key = String(node.agent || 'worker');
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([key, count]) => {
      const sample = nodes.find((node) => String(node.agent || 'worker') === key);
      return { key, meta: agentMeta(key, sample?.agentLabel), count };
    })
    .sort((a, b) => b.count - a.count || a.meta.name.localeCompare(b.meta.name));
}

export function nodeTypeLabel(node: TimelineNode): string {
  switch (String(node.type || '')) {
    case 'user':
      return '需求';
    case 'outbound':
      return '派发 / 外发';
    case 'reply':
      return '回复';
    case 'inbound':
      return '来消息';
    case 'result':
      return '输出';
    case 'child':
      return '子会话';
    case 'child_node':
      return '子会话节点';
    default:
      return '事件';
  }
}

export function nodeTypeGlyph(node: TimelineNode): string {
  if (node.status === 'failed') return '✕';
  switch (String(node.type || '')) {
    case 'user':
      return '✦';
    case 'outbound':
      return '➤';
    case 'reply':
      return '↩';
    case 'inbound':
      return '✉';
    case 'child':
    case 'child_node':
      return '⌁';
    default:
      return '◆';
  }
}

const DEMO_NODES: TimelineNode[] = [
  {
    id: 'n1',
    time: '14:05',
    type: 'user',
    agent: 'you',
    title: '你',
    body: '登录后回到原来的页面。'
  },
  {
    id: 'n2',
    time: '14:12',
    type: 'result',
    agent: 'claude',
    title: 'Claude Code',
    body: '已在 redirect.ts 保存 returnTo，跳回前做同源校验，避免开放重定向。',
    status: 'delivered',
    actions: [{ icon: '✎', text: '编辑 src/auth/redirect.ts', diff: '+24 -3' }]
  },
  {
    id: 'n3',
    time: '14:13',
    type: 'result',
    agent: 'claude',
    status: 'active',
    title: 'Claude Code',
    body: '已补 6 个登录回退调用，正在对齐过期 token…'
  },
  {
    id: 'n4',
    time: '14:14',
    type: 'outbound',
    agent: 'claude',
    target: 'codex',
    title: '发给 Codex',
    body: '登录页算限流吗？',
    status: 'replied',
    duration: '6 分钟',
    bubble: { text: '我查一下', cls: 'g' }
  },
  {
    id: 'n5',
    time: '14:20',
    type: 'reply',
    agent: 'codex',
    parentId: 'n4',
    title: 'Codex 回复',
    body: '只限 /api/* 接口，登录页不算限流。',
    status: 'replied',
    link: '↳ 查看原消息'
  },
  {
    id: 'n6',
    time: '14:24',
    type: 'outbound',
    agent: 'claude',
    target: 'antigravity',
    title: '发给 Antigravity',
    body: '通知设置页带上回跳',
    status: 'failed',
    failReason: '没有送达：Antigravity 没有打开这个会话'
  },
  {
    id: 'n7',
    time: '14:31',
    type: 'inbound',
    agent: 'deepseek',
    title: 'DeepSeek 发来',
    body: '定价页要带回跳吗？',
    status: 'in',
    bubble: { text: '定价页要带回跳吗？', cls: 'b' }
  },
  {
    id: 'n8',
    time: '14:32',
    type: 'outbound',
    agent: 'claude',
    target: 'deepseek',
    title: '回复 DeepSeek',
    body: '带上就行，统一走 redirect.ts。',
    status: 'delivered'
  },
  {
    id: 'n9',
    time: '14:32',
    type: 'child',
    agent: 'you',
    title: '子会话 · 补登录测试',
    body: '补登录回退与同源校验单测'
  },
  {
    id: 'n9a',
    time: '14:33',
    type: 'child_node',
    agent: 'codex',
    parentId: 'n9',
    title: 'Codex',
    body: '已答复：/api/* 黑白名单，登录页免限流。',
    status: 'delivered'
  },
  {
    id: 'n9b',
    time: '14:33',
    type: 'child_node',
    agent: 'claude',
    parentId: 'n9',
    status: 'active',
    title: 'Claude Code',
    body: '子会话：补登录回退单测，正在跑…'
  },
  {
    id: 'n9c',
    time: '14:33',
    type: 'child_node',
    agent: 'antigravity',
    parentId: 'n9',
    status: 'active',
    title: 'Antigravity',
    body: '定价与回跳联调，正在设置回跳。'
  },
  {
    id: 'n10',
    time: '14:34',
    type: 'result',
    agent: 'claude',
    status: 'active',
    title: 'Claude Code',
    body: '正在对齐设置页回跳并跑回归测试…'
  }
];

const DEMO_EDGES: TimelineEdge[] = [
  { id: 'demo-e1', from: 'n4', to: 'n5', kind: 'replied', target: 'codex', label: '6 分钟' },
  { id: 'demo-e2', from: 'n6', kind: 'failed', target: 'antigravity' },
  { id: 'demo-e3', from: 'n7', kind: 'inbound', target: 'deepseek' },
  { id: 'demo-e4', from: 'n8', kind: 'delivered', target: 'deepseek' }
];

export const DEMO_TIMELINE: TimelineData = {
  session: {
    id: '__demo__',
    title: '示例：登录后回到原来的页面',
    project: 'my-app',
    adapter: 'demo',
    source: 'demo',
    messageCount: DEMO_NODES.length
  },
  nodes: DEMO_NODES,
  edges: DEMO_EDGES,
  summary: {
    messageCount: DEMO_NODES.length,
    waitingCount: DEMO_NODES.filter((node) =>
      ['active', 'waiting', 'in'].includes(String(node.status))
    ).length,
    repliedCount: 1,
    failedCount: 1,
    totalSec: 360
  }
};

export const EMPTY_TIMELINE: TimelineData = {
  session: null,
  nodes: [],
  edges: [],
  summary: { messageCount: 0, waitingCount: 0, repliedCount: 0, failedCount: 0, totalSec: 0 }
};
