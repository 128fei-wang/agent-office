import type {
  TimelineData,
  TimelineEdge,
  TimelineNode,
  TimelineSessionSummary,
  TimelineSummary
} from '../../api/types';

export type TimelineFilter = 'all' | 'replied' | 'failed' | 'active' | 'in';
export type TimelineExportFormat = 'markdown' | 'json';
export type TimelineReceiptEvent = 'outbound' | 'delivered' | 'reply' | 'failed' | 'inbound';

export interface TimelineVersionedData extends TimelineData {
  updatedAt?: number | string;
  fingerprint?: string;
}

export interface TimelineVersionedResponse {
  ok?: boolean;
  timeline?: TimelineVersionedData;
  updatedAt?: number | string;
  fingerprint?: string;
}

export interface TimelineExportPayload {
  session: TimelineSessionSummary | null;
  summary: TimelineSummary;
  nodes: TimelineNode[];
  edges: TimelineEdge[];
}

export interface SessionTitleValidation {
  title: string;
  error: string;
}

export interface TimelineReceiptPayload {
  messageId?: string;
  body?: string;
  reason?: string;
  from?: string;
  target?: string;
  title?: string;
  ts?: number;
  [key: string]: unknown;
}

export interface TimelineReceiptResult {
  node?: TimelineNode;
  outbound?: TimelineNode;
  replyNode?: TimelineNode;
  durationSec?: number;
  [key: string]: unknown;
}

export interface TimelineReceiptResponse {
  ok?: boolean;
  node?: TimelineNode;
  result?: TimelineReceiptResult;
  [key: string]: unknown;
}

export interface TimelineReceiptDraft {
  body?: string;
  reason?: string;
  from?: string;
}

export const MAX_SESSION_TITLE_LENGTH = 80;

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

export const TIMELINE_FILTER_STORAGE_KEY = 'agent-office.timeline.filters.v1';
export const TIMELINE_FILTER_QUERY_MAX = 200;
export const TIMELINE_FILTER_AGENT_MAX = 120;

const TIMELINE_FILTERS: readonly TimelineFilter[] = ['all', 'replied', 'failed', 'active', 'in'];

export interface TimelineFilterState {
  filter: TimelineFilter;
  query: string;
  agentFocus: string;
}

export function defaultTimelineFilterState(): TimelineFilterState {
  return { filter: 'all', query: '', agentFocus: '' };
}

export function normalizeTimelineFilterState(raw: unknown): TimelineFilterState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaultTimelineFilterState();
  }
  const record = raw as { filter?: unknown; query?: unknown; agentFocus?: unknown };
  const filter = TIMELINE_FILTERS.includes(record.filter as TimelineFilter)
    ? (record.filter as TimelineFilter)
    : 'all';
  const query =
    typeof record.query === 'string' ? record.query.trim().slice(0, TIMELINE_FILTER_QUERY_MAX) : '';
  const agentFocus =
    typeof record.agentFocus === 'string'
      ? record.agentFocus.trim().slice(0, TIMELINE_FILTER_AGENT_MAX)
      : '';
  return { filter, query, agentFocus };
}

function defaultTimelineFilterStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadTimelineFilterState(storage?: Storage): TimelineFilterState {
  const target = storage === undefined ? defaultTimelineFilterStorage() : storage;
  if (!target) return defaultTimelineFilterState();
  try {
    const raw = target.getItem(TIMELINE_FILTER_STORAGE_KEY);
    if (typeof raw !== 'string' || !raw) return defaultTimelineFilterState();
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return defaultTimelineFilterState();
    }
    return normalizeTimelineFilterState(parsed);
  } catch {
    return defaultTimelineFilterState();
  }
}

export function saveTimelineFilterState(state: TimelineFilterState, storage?: Storage): void {
  const target = storage === undefined ? defaultTimelineFilterStorage() : storage;
  if (!target) return;
  try {
    target.setItem(
      TIMELINE_FILTER_STORAGE_KEY,
      JSON.stringify(normalizeTimelineFilterState(state))
    );
  } catch {
    // localStorage may be unavailable or quota-limited; preference is best-effort.
  }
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

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    Object.keys(source)
      .sort()
      .forEach((key) => {
        out[key] = stableValue(source[key]);
      });
    return out;
  }
  return value;
}

export function stableTimelineJson(value: unknown): string {
  return JSON.stringify(stableValue(value)) || '';
}

export function timelineVersionOf(
  response: TimelineVersionedResponse | TimelineVersionedData | null | undefined
): string {
  if (!response) return '';
  const wrapper = response as TimelineVersionedResponse;
  const timeline = wrapper.timeline ?? (response as TimelineVersionedData);
  const fingerprint = wrapper.fingerprint ?? timeline.fingerprint;
  if (typeof fingerprint === 'string' && fingerprint) {
    return `fingerprint:${fingerprint}`;
  }
  const updatedAt = wrapper.updatedAt ?? timeline.updatedAt;
  if (typeof updatedAt === 'number' && Number.isFinite(updatedAt)) {
    return `updatedAt:${updatedAt}`;
  }
  if (typeof updatedAt === 'string' && updatedAt.trim()) {
    return `updatedAt:${updatedAt.trim()}`;
  }
  return `json:${stableTimelineJson(timeline)}`;
}

const EXPORT_SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/(\bbearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]'],
  [/\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|xox[baprs])[-_][A-Za-z0-9_-]{8,}/g, '[redacted]']
];

export function redactTimelineText(value: string): string {
  let out = String(value || '');
  for (const [pattern, replacement] of EXPORT_SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

function redactExportValue(value: unknown): unknown {
  if (typeof value === 'string') return redactTimelineText(value);
  if (Array.isArray(value)) return value.map(redactExportValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    Object.entries(value as Record<string, unknown>).forEach(([key, item]) => {
      out[redactTimelineText(key)] = redactExportValue(item);
    });
    return out;
  }
  return value;
}

export function timelineSummary(data: TimelineData): TimelineSummary {
  if (data.summary) return data.summary;
  const nodes = Array.isArray(data.nodes) ? data.nodes : [];
  const totalSec = nodes.reduce((total, node) => {
    if (node.status !== 'replied') return total;
    const value = Number(node.durationSec || 0);
    return Number.isFinite(value) ? total + value : total;
  }, 0);
  return {
    messageCount: nodes.length,
    waitingCount: nodes.filter((node) => ['active', 'waiting', 'in'].includes(String(node.status)))
      .length,
    repliedCount: nodes.filter((node) => node.type === 'outbound' && node.status === 'replied')
      .length,
    failedCount: nodes.filter((node) => node.status === 'failed').length,
    totalSec: Math.round(totalSec)
  };
}

export function timelineExportPayload(data: TimelineData): TimelineExportPayload {
  const payload: TimelineExportPayload = {
    session: data.session,
    summary: timelineSummary(data),
    nodes: Array.isArray(data.nodes) ? data.nodes : [],
    edges: Array.isArray(data.edges) ? data.edges : []
  };
  return redactExportValue(payload) as TimelineExportPayload;
}

function markdownInline(value: unknown): string {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ');
}

function markdownCode(value: unknown): string {
  const text = markdownInline(value).replace(/`/g, "'");
  return `\`${text || '—'}\``;
}

function markdownBodyLines(value: unknown): string[] {
  const lines = String(value ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.map((line) => (line.trim() ? `> ${line.trimEnd()}` : '>'));
}

export function timelineToMarkdown(data: TimelineData): string {
  const exported = timelineExportPayload(data);
  const session: Partial<TimelineSessionSummary> = exported.session || {};
  const summary = exported.summary;
  const nodes = exported.nodes;
  const edges = exported.edges;
  const title = markdownInline(session.title || session.id || '未命名会话');
  const lines: string[] = [`# 协作时间线：${title}`, ''];
  lines.push(`- 会话 ID：${markdownCode(session.id || '—')}`);
  if (session.project) lines.push(`- 项目：${markdownInline(session.project)}`);
  if (session.adapter) lines.push(`- 适配器：${markdownInline(session.adapter)}`);
  if (session.source) lines.push(`- 来源：${markdownInline(session.source)}`);
  lines.push(
    '',
    '## 统计',
    '',
    `- 事件数：${summary.messageCount ?? nodes.length}`,
    `- 等待中：${summary.waitingCount ?? 0}`,
    `- 已回复：${summary.repliedCount ?? 0}`,
    `- 未送达：${summary.failedCount ?? 0}`,
    `- 总用时：${formatTotalDuration(summary.totalSec) || '0 秒'}`,
    '',
    '## 节点',
    ''
  );
  if (!nodes.length) {
    lines.push('- 暂无节点', '');
  }
  nodes.forEach((node, index) => {
    lines.push(
      `### ${index + 1}. ${node.time || '—'} · ${markdownInline(node.title || node.type || '事件')}`
    );
    lines.push(
      `- 类型：${markdownInline(node.type || 'event')} · 状态：${markdownInline(node.status || 'none')}`
    );
    const agentName = markdownInline(node.agentLabel || node.agent || '—');
    const targetName = markdownInline(node.target || '');
    if (targetName) {
      lines.push(`- 关系：${agentName} → ${targetName}`);
    } else {
      lines.push(`- Agent：${agentName}`);
    }
    const duration = node.duration || node.durationText;
    if (duration) lines.push(`- 用时：${markdownInline(duration)}`);
    if (node.body) {
      lines.push('- 内容：', '');
      lines.push(...markdownBodyLines(node.body));
      lines.push('');
    }
    if (node.failReason) lines.push(`- 未送达原因：${markdownInline(node.failReason)}`);
    const actions = (node.actions || [])
      .map((action) => {
        const label = markdownInline(
          [action.icon || '', action.text || ''].filter(Boolean).join(' ')
        );
        return action.diff ? `${label}（${markdownInline(action.diff)}）`.trim() : label;
      })
      .filter(Boolean);
    if (actions.length) {
      lines.push('- 动作：');
      actions.slice(0, 40).forEach((action) => lines.push(`  - ${action}`));
    }
    lines.push('');
  });
  lines.push('## 边关系', '');
  if (!edges.length) {
    lines.push('- 暂无连线');
  } else {
    edges.forEach((edge) => {
      let detail = `- ${markdownCode(edge.from || '—')} → ${markdownCode(
        edge.to || '（未送达）'
      )} · ${markdownInline(edge.kind || 'related')}`;
      if (edge.label) detail += ` · ${markdownInline(edge.label)}`;
      lines.push(detail);
    });
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

export function timelineToJson(data: TimelineData): string {
  return `${JSON.stringify(timelineExportPayload(data), null, 2)}\n`;
}

export function buildTimelineExport(data: TimelineData, format: TimelineExportFormat): string {
  return format === 'json' ? timelineToJson(data) : timelineToMarkdown(data);
}

export function timelineExportFilename(data: TimelineData, format: TimelineExportFormat): string {
  const raw = String(data.session?.title || data.session?.id || 'timeline');
  const invalidChars = new Set(['\\', '/', ':', '*', '?', '"', '<', '>', '|']);
  const safe = Array.from(raw)
    .map((character) => {
      const code = character.codePointAt(0) || 0;
      return code < 32 || code === 127 || invalidChars.has(character) ? '-' : character;
    })
    .join('')
    .replace(/\s+/g, ' ')
    .replace(/-+/g, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '');
  const base = Array.from(safe || 'timeline')
    .slice(0, 60)
    .join('');
  return `${base}.${format === 'json' ? 'json' : 'md'}`;
}

export function validateSessionTitle(value: string): SessionTitleValidation {
  const title = String(value ?? '').trim();
  if (!title) {
    return { title: '', error: '会话标题不能为空（1–80 字）' };
  }
  if (Array.from(title).length > MAX_SESSION_TITLE_LENGTH) {
    return { title: '', error: '会话标题不能超过 80 字' };
  }
  return { title, error: '' };
}

export function canRecordReceipt(node: TimelineNode | null | undefined): boolean {
  return Boolean(
    node && node.type === 'outbound' && (node.status === 'waiting' || node.status === 'delivered')
  );
}

export function buildReceiptPayload(
  event: TimelineReceiptEvent,
  node: TimelineNode,
  draft: TimelineReceiptDraft = {}
): TimelineReceiptPayload {
  const payload: TimelineReceiptPayload = { messageId: node.id };
  if (event === 'delivered') {
    return payload;
  }
  if (event === 'reply') {
    payload.body = String(draft.body ?? '').trim();
    return payload;
  }
  if (event === 'failed') {
    payload.reason = String(draft.reason ?? '').trim() || '没有送达';
    return payload;
  }
  if (event === 'inbound') {
    payload.from = String(draft.from ?? node.agent ?? 'worker').trim() || 'worker';
    payload.body = String(draft.body ?? '').trim();
    return payload;
  }
  payload.target = String(node.target ?? '').trim();
  payload.body = String(node.body ?? '').trim();
  payload.from = String(node.agent ?? 'you').trim() || 'you';
  if (node.title) payload.title = node.title;
  return payload;
}

export function receiptResultNode(
  response: TimelineReceiptResponse | void | null | undefined
): TimelineNode | null {
  if (!response) return null;
  return (
    response.node ||
    response.result?.outbound ||
    response.result?.node ||
    response.result?.replyNode ||
    null
  );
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

/** Chronological overview dots; falls back to even spacing when no track scale is given. */
export function ribbonDots(
  nodes: TimelineNode[],
  timeInfo: Map<string, NodeTimeInfo>,
  trackEntries?: Map<string, TimelineTrackEntry>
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
    percent:
      trackEntries?.get(row.node.id)?.startPct ??
      (ordered.length === 1 ? 50 : 3 + (position / (ordered.length - 1)) * 94)
  }));
}

export interface TimelineTrackEntry {
  startPct: number;
  endPct: number;
  widthPct: number;
  hasRange: boolean;
  durationMinutes: number;
}

export interface TimelineAxisTick {
  pct: number;
  label: string;
}

export interface TimelineTrack {
  hasClock: boolean;
  ticks: TimelineAxisTick[];
  entries: Map<string, TimelineTrackEntry>;
}

const TRACK_PAD = 4;
const TRACK_SPAN = 92;
const ORDINAL_BASE = 100000;

/** Parse a human or numeric duration into minutes; returns null when unknown. */
export function nodeDurationMinutes(node: TimelineNode): number | null {
  const seconds = Number(node.durationSec);
  if (Number.isFinite(seconds) && seconds > 0) return seconds / 60;
  const text = String(node.durationText || node.duration || '').trim();
  if (!text) return null;
  let minutes = 0;
  let matched = false;
  const pattern = /(\d+(?:\.\d+)?)\s*(小时|时|h|分钟|分|min|m|秒|s)/gi;
  let match = pattern.exec(text);
  while (match) {
    matched = true;
    const value = Number(match[1]);
    const unit = match[2].toLowerCase();
    if (unit === '小时' || unit === '时' || unit === 'h') minutes += value * 60;
    else if (unit === '分钟' || unit === '分' || unit === 'min' || unit === 'm') minutes += value;
    else minutes += value / 60;
    match = pattern.exec(text);
  }
  return matched && minutes > 0 ? minutes : null;
}

export function formatMinuteKey(key: number): string {
  const rounded = Math.round(key);
  const minutes = ((rounded % 1440) + 1440) % 1440;
  const hours = Math.floor(minutes / 60);
  return `${String(hours).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function clampPct(value: number): number {
  return Math.min(100 - TRACK_PAD, Math.max(TRACK_PAD, value));
}

/** Map every node onto a shared 0–100% time axis; ranged nodes span their duration. */
export function timelineTrack(
  nodes: TimelineNode[],
  timeInfo: Map<string, NodeTimeInfo>
): TimelineTrack {
  const entries = new Map<string, TimelineTrackEntry>();
  if (!nodes.length) return { hasClock: false, ticks: [], entries };
  const rows = nodes.map((node, index) => {
    const info = timeInfo.get(node.id);
    const startKey = typeof info?.key === 'number' ? info.key : ORDINAL_BASE + index;
    return {
      node,
      index,
      startKey,
      duration: nodeDurationMinutes(node) || 0,
      label: info?.label || ''
    };
  });
  const hasClock = rows.some((row) => row.startKey < ORDINAL_BASE);
  if (!hasClock) {
    const count = rows.length;
    rows.forEach((row, index) => {
      const startPct = count === 1 ? 50 : TRACK_PAD + (index / (count - 1)) * TRACK_SPAN;
      const hasRange = row.duration > 0;
      const widthPct = hasRange ? 8 : 0;
      const endPct = clampPct(startPct + widthPct);
      entries.set(row.node.id, {
        startPct,
        endPct,
        widthPct: hasRange ? Math.max(0, endPct - startPct) : 0,
        hasRange,
        durationMinutes: row.duration
      });
    });
    return {
      hasClock: false,
      ticks: [
        { pct: TRACK_PAD, label: rows[0].label },
        { pct: TRACK_PAD + TRACK_SPAN / 2, label: '' },
        { pct: TRACK_PAD + TRACK_SPAN, label: rows[rows.length - 1].label }
      ],
      entries
    };
  }
  const clockRows = rows.filter((row) => row.startKey < ORDINAL_BASE);
  const minKey = Math.min(...clockRows.map((row) => row.startKey));
  const maxKey = Math.max(...clockRows.map((row) => row.startKey + row.duration));
  const span = maxKey - minKey;
  const toPct = (key: number) =>
    span <= 0 ? 50 : TRACK_PAD + ((key - minKey) / span) * TRACK_SPAN;
  for (const row of rows) {
    if (row.startKey >= ORDINAL_BASE) {
      entries.set(row.node.id, {
        startPct: 50,
        endPct: 50,
        widthPct: 0,
        hasRange: false,
        durationMinutes: 0
      });
      continue;
    }
    const startPct = clampPct(toPct(row.startKey));
    const hasRange = row.duration > 0 && span > 0;
    const endPct = hasRange ? clampPct(toPct(row.startKey + row.duration)) : startPct;
    entries.set(row.node.id, {
      startPct,
      endPct,
      widthPct: hasRange ? Math.max(1.2, endPct - startPct) : 0,
      hasRange,
      durationMinutes: row.duration
    });
  }
  const ticks: TimelineAxisTick[] =
    span <= 0
      ? [{ pct: 50, label: formatMinuteKey(minKey) }]
      : [
          { pct: TRACK_PAD, label: formatMinuteKey(minKey) },
          { pct: TRACK_PAD + TRACK_SPAN / 2, label: formatMinuteKey(minKey + span / 2) },
          { pct: TRACK_PAD + TRACK_SPAN, label: formatMinuteKey(maxKey) }
        ];
  return { hasClock: true, ticks, entries };
}

export interface TreeRowInfo {
  depth: number;
  isLast: boolean;
  /** One entry per column before the row's own branch: whether to draw the tall trunk. */
  trunk: boolean[];
}

export interface TimelineTreeLayout {
  ordered: TimelineNode[];
  rows: Map<string, TreeRowInfo>;
}

/** Order nodes into a pre-order causal tree (parentId and reply/child edges). */
export function timelineTreeLayout(
  nodes: TimelineNode[],
  edges: TimelineEdge[] = []
): TimelineTreeLayout {
  const rows = new Map<string, TreeRowInfo>();
  if (!nodes.length) return { ordered: [], rows };
  const indexById = new Map<string, number>();
  nodes.forEach((node, index) => {
    if (!indexById.has(node.id)) indexById.set(node.id, index);
  });
  const parentOf = new Map<string, string>();
  const link = (childId: string, parentId: string) => {
    if (!parentId || parentId === childId || parentOf.has(childId)) return;
    const parentIndex = indexById.get(parentId);
    const childIndex = indexById.get(childId);
    if (parentIndex === undefined || childIndex === undefined || parentIndex >= childIndex) return;
    parentOf.set(childId, parentId);
  };
  for (const node of nodes) {
    const parentId = typeof node.parentId === 'string' ? node.parentId : '';
    if (parentId) link(node.id, parentId);
  }
  for (const edge of edges) {
    const kind = String(edge.kind || 'replied');
    if (kind !== 'replied' && kind !== 'child') continue;
    if (edge.from && edge.to) link(edge.to, edge.from);
  }
  const children = new Map<string, TimelineNode[]>();
  const roots: TimelineNode[] = [];
  for (const node of nodes) {
    const parentId = parentOf.get(node.id);
    if (parentId) {
      const list = children.get(parentId);
      if (list) list.push(node);
      else children.set(parentId, [node]);
    } else {
      roots.push(node);
    }
  }
  const ordered: TimelineNode[] = [];
  const visited = new Set<string>();
  const visit = (
    node: TimelineNode,
    depth: number,
    ancestors: Array<{ isLast: boolean }>,
    isLast: boolean
  ) => {
    if (visited.has(node.id)) return;
    visited.add(node.id);
    rows.set(node.id, {
      depth,
      isLast,
      trunk: ancestors.slice(1, depth).map((item) => !item.isLast)
    });
    ordered.push(node);
    const kids = (children.get(node.id) || []).filter((kid) => !visited.has(kid.id));
    kids.forEach((kid, index) =>
      visit(kid, depth + 1, [...ancestors, { isLast }], index === kids.length - 1)
    );
  };
  roots.forEach((root, index) => visit(root, 0, [], index === roots.length - 1));
  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    visited.add(node.id);
    rows.set(node.id, { depth: 0, isLast: false, trunk: [] });
    ordered.push(node);
  }
  return { ordered, rows };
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
    case 'tool':
      return '工具调用';
    case 'step':
      return '过程输出';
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
    case 'tool':
      return '⚙';
    case 'step':
      return '›';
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
