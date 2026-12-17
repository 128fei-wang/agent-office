import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import { api } from '../../api/client';
import type {
  TimelineData,
  TimelineEdge,
  TimelineNode,
  TimelineSessionSummary
} from '../../api/types';
import { Modal } from '../modal/Modal';
import {
  agentMeta,
  DEMO_TIMELINE,
  edgeKindClass,
  EMPTY_TIMELINE,
  filterTimelineNodes,
  formatTotalDuration,
  nodeTypeGlyph,
  nodeTypeLabel,
  ribbonDots,
  statusView,
  timelineAgentCounts,
  timelineTimeInfo,
  type AgentMeta,
  type TimelineFilter
} from './timelineUtils';
import './timeline.css';

export interface TimelinePanelProps {
  open: boolean;
  onClose: () => void;
  runId?: string;
}

type TimelineSource = '__run__' | '__demo__' | string;
type InspectorMode = 'detail' | 'chat';

interface DrawnEdge {
  id: string;
  from: string;
  to?: string | null;
  kindClass: string;
  segments: string[];
  flowPath: string;
  label: { x: number; y: number; text: string; width: number } | null;
}

interface Point {
  x: number;
  y: number;
}

const FILTERS: Array<{ id: TimelineFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'replied', label: '已回复' },
  { id: 'failed', label: '未送达' },
  { id: 'active', label: '进行中' },
  { id: 'in', label: '待回复' }
];

const MAX_IMPORT_CHARS = 1_000_000;

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error || '操作失败');
}

function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsText(file);
  });
}

function agentVars(meta: AgentMeta, extra: Record<string, string | number> = {}): CSSProperties {
  return {
    '--tl-agent': meta.color,
    '--tl-agent-soft': meta.soft,
    ...extra
  } as CSSProperties;
}

function cubicPoint(from: Point, c1: Point, c2: Point, to: Point, t: number): Point {
  const mt = 1 - t;
  return {
    x: mt * mt * mt * from.x + 3 * mt * mt * t * c1.x + 3 * mt * t * t * c2.x + t * t * t * to.x,
    y: mt * mt * mt * from.y + 3 * mt * mt * t * c1.y + 3 * mt * t * t * c2.y + t * t * t * to.y
  };
}

function edgeCurve(
  from: Point,
  to: Point,
  fromSide: 'left' | 'right',
  toSide: 'left' | 'right',
  spineX: number
): { path: string; mid: Point } {
  const sameSide = fromSide === toSide;
  const dy = to.y - from.y;
  const bend = sameSide ? Math.sign(dy || 1) * Math.min(46, Math.abs(dy) * 0.24) : 0;
  const c1 = { x: fromSide === 'left' ? spineX - 18 : spineX + 18, y: from.y + bend };
  const c2 = { x: toSide === 'left' ? spineX - 18 : spineX + 18, y: to.y - bend };
  const path = `M ${from.x} ${from.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${to.x} ${to.y}`;
  return { path, mid: cubicPoint(from, c1, c2, to, 0.68) };
}

function stubCurve(from: Point, to: Point, fromSide: 'left' | 'right'): string {
  const direction = fromSide === 'left' ? 1 : -1;
  const c1 = { x: from.x + direction * 20, y: from.y };
  const c2 = { x: to.x - direction * 20, y: to.y };
  return `M ${from.x} ${from.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${to.x} ${to.y}`;
}

function sideOf(rect: DOMRect, base: DOMRect): 'left' | 'right' {
  return rect.left - base.left + rect.width / 2 < base.width / 2 ? 'left' : 'right';
}

function innerPoint(rect: DOMRect, base: DOMRect, side: 'left' | 'right'): Point {
  return {
    x: side === 'left' ? rect.right - base.left : rect.left - base.left,
    y: rect.top - base.top + Math.min(rect.height * 0.34, 44)
  };
}

function Icon({ name, size = 16 }: { name: string; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true
  };
  if (name === 'search') {
    return (
      <svg {...common}>
        <circle cx="7" cy="7" r="4.4" />
        <path d="m10.3 10.3 3 3" />
      </svg>
    );
  }
  if (name === 'refresh') {
    return (
      <svg {...common}>
        <path d="M13 8a5 5 0 1 1-1.4-3.5" />
        <path d="M13 2.6v2.8h-2.8" />
      </svg>
    );
  }
  if (name === 'upload') {
    return (
      <svg {...common}>
        <path d="M8 10.5V2.8" />
        <path d="m5 5.6 3-3 3 3" />
        <path d="M2.8 10.2v2.4a.6.6 0 0 0 .6.6h9.2a.6.6 0 0 0 .6-.6v-2.4" />
      </svg>
    );
  }
  if (name === 'sparkles') {
    return (
      <svg {...common}>
        <path d="M8 1.8 9.3 6l4.2 1.3L9.3 8.6 8 12.8 6.7 8.6 2.5 7.3 6.7 6z" />
        <path d="M12.6 10.6v2.6M11.3 11.9h2.6" />
      </svg>
    );
  }
  if (name === 'chat') {
    return (
      <svg {...common}>
        <path d="M2.6 3.4h10.8v7.2H7.2L4.4 13v-2.4H2.6z" />
      </svg>
    );
  }
  if (name === 'close') {
    return (
      <svg {...common}>
        <path d="m4 4 8 8M12 4l-8 8" />
      </svg>
    );
  }
  if (name === 'bolt') {
    return (
      <svg {...common}>
        <path d="M9.2 1.6 3.4 9h3.8l-.5 5.4L12.6 7H8.7z" />
      </svg>
    );
  }
  if (name === 'file') {
    return (
      <svg {...common}>
        <path d="M4 2.2h5l3 3v8.6H4z" />
        <path d="M9 2.2v3h3" />
      </svg>
    );
  }
  if (name === 'spark') {
    return (
      <svg {...common}>
        <path d="M8 2 9.4 6.6 14 8 9.4 9.4 8 14 6.6 9.4 2 8l4.6-1.4z" />
      </svg>
    );
  }
  return null;
}

function OrbitMark() {
  return (
    <span className="ao-tl-orbit" aria-hidden="true">
      <svg viewBox="0 0 48 48" className="ao-tl-orbit-svg">
        <circle cx="24" cy="24" r="19" className="ao-tl-orbit-ring" />
        <circle cx="24" cy="24" r="12" className="ao-tl-orbit-ring ao-tl-orbit-ring--inner" />
        <g className="ao-tl-orbit-agent ao-tl-orbit-agent--a">
          <circle cx="24" cy="5" r="4" />
        </g>
        <g className="ao-tl-orbit-agent ao-tl-orbit-agent--b">
          <circle cx="24" cy="5" r="3.2" />
        </g>
        <g className="ao-tl-orbit-agent ao-tl-orbit-agent--c">
          <circle cx="24" cy="5" r="2.6" />
        </g>
        <circle cx="24" cy="24" r="5" className="ao-tl-orbit-core" />
      </svg>
    </span>
  );
}

export function TimelinePanel({ open, onClose, runId = '' }: TimelinePanelProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const chatRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const requestSeq = useRef(0);

  const [sessions, setSessions] = useState<TimelineSessionSummary[]>([]);
  const [source, setSource] = useState<TimelineSource>('__demo__');
  const [timeline, setTimeline] = useState<TimelineData>(EMPTY_TIMELINE);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState<TimelineFilter>('all');
  const [query, setQuery] = useState('');
  const [agentFocus, setAgentFocus] = useState('');
  const [activeNodeId, setActiveNodeId] = useState('');
  const [inspectorMode, setInspectorMode] = useState<InspectorMode | null>(null);
  const [drawnEdges, setDrawnEdges] = useState<DrawnEdge[]>([]);

  const timeInfo = useMemo(() => timelineTimeInfo(timeline.nodes), [timeline.nodes]);
  const visibleNodes = useMemo(
    () => filterTimelineNodes(timeline.nodes, filter, { query, agentFocus }),
    [timeline.nodes, filter, query, agentFocus]
  );
  const visibleIds = useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes]);
  const sideById = useMemo(() => {
    const map = new Map<string, 'left' | 'right'>();
    visibleNodes.forEach((node, index) => {
      map.set(node.id, index % 2 === 0 ? 'left' : 'right');
    });
    return map;
  }, [visibleNodes]);
  const agents = useMemo(() => timelineAgentCounts(timeline.nodes), [timeline.nodes]);
  const ribbon = useMemo(() => ribbonDots(visibleNodes, timeInfo), [visibleNodes, timeInfo]);
  const filterCounts = useMemo(() => {
    const counts: Record<TimelineFilter, number> = {
      all: 0,
      replied: 0,
      failed: 0,
      active: 0,
      in: 0
    };
    for (const item of FILTERS) {
      counts[item.id] = filterTimelineNodes(timeline.nodes, item.id, { query, agentFocus }).length;
    }
    return counts;
  }, [timeline.nodes, query, agentFocus]);

  const summary = timeline.summary || {};
  const messageCount = summary.messageCount ?? timeline.nodes.length;
  const repliedCount = summary.repliedCount ?? 0;
  const failedCount = summary.failedCount ?? 0;
  const totalDuration = formatTotalDuration(summary.totalSec);
  const selectedNode = useMemo(
    () => timeline.nodes.find((node) => node.id === activeNodeId) || null,
    [timeline.nodes, activeNodeId]
  );
  const inspectorOpen =
    inspectorMode !== null && (inspectorMode === 'chat' || Boolean(selectedNode));
  const busy = loading || importing;
  const firstTime = ribbon.length ? timeInfo.get(ribbon[0].node.id)?.label || '' : '';
  const lastTime = ribbon.length
    ? timeInfo.get(ribbon[ribbon.length - 1].node.id)?.label || ''
    : '';

  const sources = useMemo(() => {
    const rows: Array<{
      id: TimelineSource;
      label: string;
      subtitle: string;
      icon: 'bolt' | 'spark' | 'file';
      adapter?: string;
      count?: number;
    }> = [];
    if (runId) {
      rows.push({
        id: '__run__',
        label: '当前运行',
        subtitle: source === '__run__' && timeline.session?.title ? timeline.session.title : runId,
        icon: 'bolt',
        adapter: 'run'
      });
    }
    rows.push({
      id: '__demo__',
      label: '示例回放',
      subtitle: '登录回跳 · 多 Agent 协作演示',
      icon: 'spark',
      adapter: 'demo'
    });
    for (const session of sessions) {
      rows.push({
        id: session.id,
        label: session.title || session.id,
        subtitle: `${session.adapter || 'import'} · ${
          session.messageCount ?? session.summary?.messageCount ?? 0
        } 事件`,
        icon: 'file',
        adapter: session.adapter || 'import',
        count: session.messageCount ?? session.summary?.messageCount ?? 0
      });
    }
    if (source !== '__run__' && source !== '__demo__' && !rows.some((row) => row.id === source)) {
      rows.push({
        id: source,
        label: timeline.session?.title || source,
        subtitle: `${timeline.session?.adapter || 'import'} · ${timeline.nodes.length} 事件`,
        icon: 'file',
        adapter: timeline.session?.adapter || 'import'
      });
    }
    return rows;
  }, [runId, source, sessions, timeline.nodes.length, timeline.session]);

  const loadSource = useCallback(
    async (next: TimelineSource) => {
      const seq = ++requestSeq.current;
      if (next === '__demo__') {
        setSource('__demo__');
        setTimeline(DEMO_TIMELINE);
        setFilter('all');
        setQuery('');
        setAgentFocus('');
        setActiveNodeId('');
        setInspectorMode(null);
        setError('');
        setLoading(false);
        return;
      }
      if (next === '__run__' && !runId) {
        setError('当前没有选中的运行');
        return;
      }
      setLoading(true);
      setError('');
      setNotice('');
      setFilter('all');
      setQuery('');
      setAgentFocus('');
      setActiveNodeId('');
      setInspectorMode(null);
      try {
        const response =
          next === '__run__' ? await api.getRunTimeline(runId) : await api.getTimelineSession(next);
        if (seq !== requestSeq.current) return;
        setTimeline(response.timeline || EMPTY_TIMELINE);
        setSource(next);
      } catch (err) {
        if (seq !== requestSeq.current) return;
        setError(errorMessage(err));
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [runId]
  );

  useEffect(() => {
    if (!open) return;
    const seq = ++requestSeq.current;
    let cancelled = false;
    setLoading(true);
    setError('');
    setNotice('');
    setFilter('all');
    setQuery('');
    setAgentFocus('');
    setActiveNodeId('');
    setInspectorMode(null);
    void (async () => {
      let runError = '';
      const [sessionsResult, runResult] = await Promise.all([
        api.listTimelineSessions().catch(() => null),
        runId
          ? api
              .getRunTimeline(runId)
              .then((response) => response.timeline || null)
              .catch((err) => {
                runError = errorMessage(err);
                return null;
              })
          : Promise.resolve(null)
      ]);
      if (cancelled || seq !== requestSeq.current) return;
      const nextSessions = Array.isArray(sessionsResult?.sessions) ? sessionsResult.sessions : [];
      setSessions(nextSessions);
      if (runResult && runResult.session) {
        setTimeline(runResult);
        setSource('__run__');
        setLoading(false);
        return;
      }
      if (nextSessions.length) {
        try {
          const response = await api.getTimelineSession(nextSessions[0].id);
          if (cancelled || seq !== requestSeq.current) return;
          setTimeline(response.timeline || EMPTY_TIMELINE);
          setSource(nextSessions[0].id);
          if (runError) setNotice(`当前运行时间线不可用：${runError}`);
          setLoading(false);
          return;
        } catch (err) {
          if (cancelled || seq !== requestSeq.current) return;
          setError(errorMessage(err));
        }
      }
      if (cancelled || seq !== requestSeq.current) return;
      setTimeline(DEMO_TIMELINE);
      setSource('__demo__');
      if (runError) setNotice(`当前运行时间线不可用：${runError}，已显示示例`);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, runId]);

  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current;
    setError('');
    try {
      const sessionsResult = await api.listTimelineSessions();
      if (seq !== requestSeq.current) return;
      setSessions(Array.isArray(sessionsResult?.sessions) ? sessionsResult.sessions : []);
    } catch {
      /* Keep the current session list; refreshing the timeline below still runs. */
    }
    if (seq !== requestSeq.current) return;
    if (source === '__demo__') {
      setTimeline(DEMO_TIMELINE);
      return;
    }
    setLoading(true);
    try {
      const response =
        source === '__run__'
          ? await api.getRunTimeline(runId)
          : await api.getTimelineSession(source);
      if (seq !== requestSeq.current) return;
      setTimeline(response.timeline || EMPTY_TIMELINE);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(errorMessage(err));
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [runId, source]);

  const handleFile = useCallback(async (file: File | null | undefined) => {
    if (!file) return;
    setError('');
    setNotice('');
    setImporting(true);
    try {
      const content = await readFileText(file);
      if (content.length > MAX_IMPORT_CHARS) {
        throw new Error('文件超过 1MB 限制');
      }
      const response = await api.importTimeline({ content, agent: 'auto', fileName: file.name });
      const imported = response.timeline || EMPTY_TIMELINE;
      requestSeq.current += 1;
      setTimeline(imported);
      setSource(imported.session?.id || '__demo__');
      setFilter('all');
      setQuery('');
      setAgentFocus('');
      setActiveNodeId('');
      setInspectorMode(null);
      setNotice(`已导入 ${imported.nodes.length} 条节点`);
      try {
        const listed = await api.listTimelineSessions();
        setSessions(Array.isArray(listed?.sessions) ? listed.sessions : []);
      } catch {
        /* The imported timeline is already visible even if the list refresh fails. */
      }
    } catch (err) {
      setError(`导入失败：${errorMessage(err)}`);
    } finally {
      setImporting(false);
    }
  }, []);

  const jumpToCard = useCallback((nodeId: string, openDetail: boolean) => {
    setActiveNodeId(nodeId);
    if (openDetail) setInspectorMode('detail');
    const card = cardRefs.current[nodeId];
    if (card && typeof card.scrollIntoView === 'function') {
      card.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }
  }, []);

  const handleSelectCard = useCallback(
    (nodeId: string) => {
      if (activeNodeId === nodeId && inspectorMode === 'detail') {
        setInspectorMode(null);
        return;
      }
      setActiveNodeId(nodeId);
      setInspectorMode('detail');
    },
    [activeNodeId, inspectorMode]
  );

  const clearFilters = useCallback(() => {
    setFilter('all');
    setQuery('');
    setAgentFocus('');
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setDrawnEdges([]);
      return;
    }
    let raf = 0;
    const draw = () => {
      const content = contentRef.current;
      if (!content) {
        setDrawnEdges([]);
        return;
      }
      const base = content.getBoundingClientRect();
      if (!base.width) {
        setDrawnEdges([]);
        return;
      }
      const spineX = base.width / 2;
      const next: DrawnEdge[] = [];
      for (const edge of timeline.edges as TimelineEdge[]) {
        if (!visibleIds.has(edge.from)) continue;
        if (edge.to && !visibleIds.has(edge.to)) continue;
        const card = cardRefs.current[edge.from];
        if (!card) continue;
        const sourceRect = card.getBoundingClientRect();
        if (!sourceRect.width && !sourceRect.height) continue;
        const sourceSide = sideOf(sourceRect, base);
        const from = innerPoint(sourceRect, base, sourceSide);
        const kind = String(edge.kind || 'replied');
        const kindClass = edgeKindClass(edge);
        if ((kind === 'replied' || kind === 'child') && edge.to) {
          const targetCard = cardRefs.current[edge.to];
          if (!targetCard) continue;
          const targetRect = targetCard.getBoundingClientRect();
          if (!targetRect.width && !targetRect.height) continue;
          const targetSide = sideOf(targetRect, base);
          const to = innerPoint(targetRect, base, targetSide);
          const curve = edgeCurve(from, to, sourceSide, targetSide, spineX);
          const label = edge.label
            ? {
                x: curve.mid.x,
                y: curve.mid.y - 15,
                text: edge.label,
                width: Math.max(58, edge.label.length * 11 + 20)
              }
            : null;
          next.push({
            id: edge.id,
            from: edge.from,
            to: edge.to,
            kindClass,
            segments: [curve.path],
            flowPath: kind === 'replied' ? curve.path : '',
            label
          });
        } else {
          const to = { x: spineX, y: from.y };
          const path = stubCurve(from, to, sourceSide);
          next.push({
            id: edge.id,
            from: edge.from,
            to: null,
            kindClass,
            segments: [path],
            flowPath: '',
            label: null
          });
        }
      }
      setDrawnEdges((previous) =>
        JSON.stringify(previous) === JSON.stringify(next) ? previous : next
      );
    };
    draw();
    raf = window.requestAnimationFrame(draw);
    const timer = window.setTimeout(draw, 420);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && contentRef.current) {
      observer = new ResizeObserver(draw);
      observer.observe(contentRef.current);
    }
    window.addEventListener('resize', draw);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      if (observer) observer.disconnect();
      window.removeEventListener('resize', draw);
    };
  }, [open, timeline, visibleIds]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && inspectorMode) {
        event.stopPropagation();
        setInspectorMode(null);
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [open, inspectorMode]);

  function renderCard(node: TimelineNode, index: number) {
    const meta = agentMeta(node.agent, node.agentLabel);
    const targetMeta = node.target ? agentMeta(node.target) : null;
    const status = statusView(node);
    const side = sideById.get(node.id) || 'left';
    const selected = activeNodeId === node.id;
    const duration = node.duration || node.durationText || '';
    const typeLabel = nodeTypeLabel(node);
    const roleLine = [meta.name, typeLabel, targetMeta ? `→ ${targetMeta.name}` : '']
      .filter(Boolean)
      .join(' · ');
    const cardClass = [
      'ao-tl-card',
      selected ? 'is-selected' : '',
      node.status === 'failed' ? 'is-failed' : '',
      node.status === 'active' ? 'is-active' : '',
      node.type === 'reply' ? 'is-reply' : '',
      node.type === 'child' || node.type === 'child_node' ? 'is-child' : '',
      node.type === 'user' ? 'is-user' : ''
    ]
      .filter(Boolean)
      .join(' ');
    const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        handleSelectCard(node.id);
      }
    };
    return (
      <div
        key={node.id}
        className={`ao-tl-row ao-tl-row--${side}${selected ? ' is-selected' : ''}`}
        data-side={side}
        data-node={node.id}
        data-status={node.status || 'none'}
        data-testid={`timeline-node-${node.id}`}
        style={agentVars(meta, { '--tl-i': Math.min(index, 8) })}
      >
        <div className="ao-tl-spine-node" aria-hidden="true">
          <span className="ao-tl-spine-glyph">{nodeTypeGlyph(node)}</span>
        </div>
        <div
          ref={(element) => {
            cardRefs.current[node.id] = element;
          }}
          className={cardClass}
          role="button"
          tabIndex={0}
          aria-pressed={selected}
          aria-label={`${node.title || meta.name} ${status.text || ''}`}
          onClick={() => handleSelectCard(node.id)}
          onKeyDown={onKeyDown}
        >
          <div className="ao-tl-card-accent" aria-hidden="true" />
          <div className="ao-tl-card-head">
            <span className="ao-tl-avatar" style={{ color: meta.color, borderColor: meta.color }}>
              {meta.icon}
            </span>
            <div className="ao-tl-card-who">
              <span className="ao-tl-card-title">{node.title || meta.name}</span>
              <span className="ao-tl-card-role">{roleLine}</span>
            </div>
            <div className="ao-tl-card-side">
              <span className="ao-tl-time">{node.time || ''}</span>
              {status.short ? (
                <span className={`ao-tl-badge ao-tl-badge--${status.tone || 'wait'}`}>
                  {status.tone === 'fail'
                    ? '✕ '
                    : status.tone === 'ok'
                      ? '✓ '
                      : status.tone === 'in'
                        ? '● '
                        : '◌ '}
                  {status.short}
                  {node.status === 'replied' && duration ? ` · ${duration}` : ''}
                </span>
              ) : node.type === 'user' ? (
                <span className="ao-tl-badge ao-tl-badge--neutral">起点</span>
              ) : null}
            </div>
          </div>
          {node.body ? <div className="ao-tl-card-body">{node.body}</div> : null}
          {node.status === 'failed' && node.failReason ? (
            <div className="ao-tl-fail-reason">{node.failReason}</div>
          ) : null}
          {node.bubble ? (
            <div className={`ao-tl-bubble ao-tl-bubble--${node.bubble.cls || 'g'}`}>
              {node.bubble.text}
            </div>
          ) : null}
          {Array.isArray(node.actions) && node.actions.length ? (
            <div className="ao-tl-actions">
              {node.actions.slice(0, 4).map((action, actionIndex) => (
                <span className="ao-tl-action" key={`${node.id}-action-${actionIndex}`}>
                  <span className="ao-tl-action-icon">{action.icon || '·'}</span>
                  <span className="ao-tl-action-text">{action.text || ''}</span>
                  {action.diff ? <span className="ao-tl-action-diff">{action.diff}</span> : null}
                </span>
              ))}
              {node.actions.length > 4 ? (
                <span className="ao-tl-action-more">+{node.actions.length - 4}</span>
              ) : null}
            </div>
          ) : null}
          {node.link ? <div className="ao-tl-card-link">{node.link}</div> : null}
        </div>
      </div>
    );
  }

  function renderInspector() {
    if (!inspectorOpen) return null;
    if (inspectorMode === 'chat') {
      return (
        <aside className="ao-tl-inspector" data-testid="timeline-inspector" aria-label="原始对话">
          <header className="ao-tl-inspector-head">
            <div>
              <span className="ao-tl-inspector-eyebrow">RAW LOG</span>
              <h3>对话记录</h3>
            </div>
            <button
              type="button"
              className="ao-tl-icon-btn"
              aria-label="关闭对话记录"
              title="关闭对话记录"
              data-testid="timeline-inspector-close"
              onClick={() => setInspectorMode(null)}
            >
              <Icon name="close" />
            </button>
          </header>
          <p className="ao-tl-inspector-hint">点击消息可定位到时间线中的对应事件</p>
          <div className="ao-tl-chat-list">
            {visibleNodes.length ? (
              visibleNodes.map((node) => {
                const meta = agentMeta(node.agent, node.agentLabel);
                return (
                  <button
                    key={node.id}
                    ref={(element) => {
                      chatRefs.current[node.id] = element;
                    }}
                    type="button"
                    className={`ao-tl-chat-item${activeNodeId === node.id ? ' is-active' : ''}`}
                    style={agentVars(meta)}
                    data-testid={`timeline-chat-${node.id}`}
                    onClick={() => jumpToCard(node.id, false)}
                  >
                    <span className="ao-tl-chat-dot" aria-hidden="true" />
                    <span className="ao-tl-chat-who">
                      {meta.name} · {node.time || ''}
                    </span>
                    <span className="ao-tl-chat-body">{node.body || node.title || ''}</span>
                  </button>
                );
              })
            ) : (
              <p className="ao-tl-empty">没有匹配的对话</p>
            )}
          </div>
        </aside>
      );
    }
    if (!selectedNode) return null;
    const meta = agentMeta(selectedNode.agent, selectedNode.agentLabel);
    const targetMeta = selectedNode.target ? agentMeta(selectedNode.target) : null;
    const status = statusView(selectedNode);
    const connected = timeline.edges.filter(
      (edge) => edge.from === selectedNode.id || edge.to === selectedNode.id
    );
    return (
      <aside
        className="ao-tl-inspector"
        style={agentVars(meta)}
        data-testid="timeline-inspector"
        aria-label="事件详情"
      >
        <header className="ao-tl-inspector-head">
          <div>
            <span className="ao-tl-inspector-eyebrow">EVENT INSPECTOR</span>
            <h3>事件详情</h3>
          </div>
          <button
            type="button"
            className="ao-tl-icon-btn"
            aria-label="关闭事件详情"
            title="关闭事件详情"
            data-testid="timeline-inspector-close"
            onClick={() => setInspectorMode(null)}
          >
            <Icon name="close" />
          </button>
        </header>
        <div className="ao-tl-inspector-hero">
          <span
            className="ao-tl-avatar ao-tl-avatar--lg"
            style={{ color: meta.color, borderColor: meta.color }}
          >
            {meta.icon}
          </span>
          <div className="ao-tl-inspector-title">
            <strong>{selectedNode.title || meta.name}</strong>
            <span>
              {meta.name} · {nodeTypeLabel(selectedNode)}
              {targetMeta ? ` → ${targetMeta.name}` : ''}
            </span>
          </div>
        </div>
        <div className="ao-tl-inspector-badges">
          <span className="ao-tl-time">{selectedNode.time || ''}</span>
          {status.short ? (
            <span className={`ao-tl-badge ao-tl-badge--${status.tone || 'wait'}`}>
              {status.text || status.short}
            </span>
          ) : null}
          {selectedNode.duration || selectedNode.durationText ? (
            <span className="ao-tl-badge ao-tl-badge--neutral">
              ⏱ {selectedNode.duration || selectedNode.durationText}
            </span>
          ) : null}
        </div>
        {selectedNode.body ? (
          <section className="ao-tl-inspector-section">
            <h4>内容</h4>
            <p className="ao-tl-inspector-body">{selectedNode.body}</p>
          </section>
        ) : null}
        {selectedNode.failReason ? (
          <section className="ao-tl-inspector-section">
            <h4>未送达原因</h4>
            <p className="ao-tl-inspector-fail">{selectedNode.failReason}</p>
          </section>
        ) : null}
        {selectedNode.bubble ? (
          <section className="ao-tl-inspector-section">
            <h4>气泡消息</h4>
            <p className="ao-tl-inspector-body">{selectedNode.bubble.text}</p>
          </section>
        ) : null}
        {Array.isArray(selectedNode.actions) && selectedNode.actions.length ? (
          <section className="ao-tl-inspector-section">
            <h4>动作（{selectedNode.actions.length}）</h4>
            <div className="ao-tl-inspector-actions">
              {selectedNode.actions.map((action, index) => (
                <div className="ao-tl-inspector-action" key={`detail-action-${index}`}>
                  <span className="ao-tl-action-icon">{action.icon || '·'}</span>
                  <span className="ao-tl-action-text">{action.text || ''}</span>
                  {action.diff ? <span className="ao-tl-action-diff">{action.diff}</span> : null}
                </div>
              ))}
            </div>
          </section>
        ) : null}
        {connected.length ? (
          <section className="ao-tl-inspector-section">
            <h4>关联连线（{connected.length}）</h4>
            <div className="ao-tl-inspector-links">
              {connected.map((edge) => (
                <button
                  type="button"
                  key={edge.id}
                  className="ao-tl-link-chip"
                  onClick={() => {
                    const otherId = edge.from === selectedNode.id ? edge.to : edge.from;
                    if (otherId) jumpToCard(otherId, true);
                  }}
                >
                  <span className={`ao-tl-link-dot ${edgeKindClass(edge)}`} aria-hidden="true" />
                  <span>{edge.kind || 'replied'}</span>
                  {edge.label ? <em>{edge.label}</em> : null}
                </button>
              ))}
            </div>
          </section>
        ) : null}
        <section className="ao-tl-inspector-section">
          <h4>元数据</h4>
          <dl className="ao-tl-meta-list">
            <div>
              <dt>类型</dt>
              <dd>{selectedNode.type}</dd>
            </div>
            <div>
              <dt>Agent</dt>
              <dd>{selectedNode.agent || '—'}</dd>
            </div>
            {selectedNode.target ? (
              <div>
                <dt>目标</dt>
                <dd>{selectedNode.target}</dd>
              </div>
            ) : null}
            {selectedNode.parentId ? (
              <div>
                <dt>父节点</dt>
                <dd>{selectedNode.parentId}</dd>
              </div>
            ) : null}
            <div>
              <dt>节点 ID</dt>
              <dd>{selectedNode.id}</dd>
            </div>
          </dl>
        </section>
      </aside>
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={closeButtonRef}
      dialogClassName="ao-timeline-dialog ao-modal--lg"
      overlayClassName="ao-timeline-overlay"
      ariaBusy={busy || undefined}
      closeOnEscape={!inspectorOpen}
      testId="timeline-panel"
      overlayTestId="timeline-overlay"
    >
      <div className="ao-tl-shell">
        <div className="ao-tl-aurora" aria-hidden="true">
          <span className="ao-tl-aurora-blob ao-tl-aurora-blob--a" />
          <span className="ao-tl-aurora-blob ao-tl-aurora-blob--b" />
          <span className="ao-tl-aurora-blob ao-tl-aurora-blob--c" />
        </div>

        <header className="ao-tl-hero">
          <div className="ao-tl-hero-main">
            <OrbitMark />
            <div className="ao-tl-hero-copy">
              <span className="ao-tl-eyebrow">MISSION REPLAY · 协作回放</span>
              <h2 id={titleId}>协作时间线</h2>
              <p id={descriptionId} className="ao-tl-hero-sub">
                <span className="ao-tl-hero-session">
                  {timeline.session?.title || '未选择会话'}
                </span>
                {timeline.session?.project ? (
                  <span className="ao-tl-chip-meta">{timeline.session.project}</span>
                ) : null}
                {timeline.session?.adapter ? (
                  <span className="ao-tl-chip-meta">{timeline.session.adapter}</span>
                ) : null}
              </p>
            </div>
          </div>
          <div className="ao-tl-stats" data-testid="timeline-summary" aria-live="polite">
            <div className="ao-tl-stat">
              <span className="ao-tl-stat-label">事件</span>
              <strong>{messageCount}</strong>
            </div>
            <div className="ao-tl-stat ao-tl-stat--ok">
              <span className="ao-tl-stat-label">已回复</span>
              <strong>{repliedCount}</strong>
            </div>
            <div className={`ao-tl-stat${failedCount ? ' ao-tl-stat--fail' : ''}`}>
              <span className="ao-tl-stat-label">未送达</span>
              <strong>{failedCount}</strong>
            </div>
            <div className="ao-tl-stat ao-tl-stat--time">
              <span className="ao-tl-stat-label">总用时</span>
              <strong>{totalDuration || '—'}</strong>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="ao-tl-close"
            aria-label="关闭协作时间线"
            title="关闭协作时间线"
            data-testid="timeline-close"
            onClick={onClose}
          >
            <Icon name="close" size={18} />
          </button>
        </header>

        <div className="ao-tl-controlbar">
          <div className="ao-tl-filters" role="group" aria-label="时间线筛选">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`ao-tl-chip${filter === item.id ? ' is-active' : ''}`}
                aria-pressed={filter === item.id}
                data-testid={`timeline-filter-${item.id}`}
                onClick={() => setFilter(item.id)}
              >
                <span>{item.label}</span>
                <em>{filterCounts[item.id]}</em>
              </button>
            ))}
          </div>
          <label className="ao-tl-search">
            <span className="ao-tl-search-icon" aria-hidden="true">
              <Icon name="search" />
            </span>
            <input
              type="search"
              value={query}
              placeholder="搜索事件 / Agent / 内容…"
              aria-label="搜索时间线事件"
              data-testid="timeline-search"
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className="ao-tl-toolbar-actions">
            <button
              type="button"
              className="ao-tl-button"
              data-testid="timeline-refresh"
              disabled={busy}
              aria-busy={loading || undefined}
              onClick={() => {
                void refresh();
              }}
            >
              <Icon name="refresh" />
              <span>{loading ? '刷新中…' : '刷新'}</span>
            </button>
            <button
              type="button"
              className="ao-tl-button is-primary"
              data-testid="timeline-import"
              disabled={importing}
              aria-busy={importing || undefined}
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name="upload" />
              <span>{importing ? '导入中…' : '导入 JSONL'}</span>
            </button>
            <button
              type="button"
              className="ao-tl-button"
              data-testid="timeline-demo"
              disabled={busy}
              onClick={() => {
                void loadSource('__demo__');
              }}
            >
              <Icon name="sparkles" />
              <span>示例</span>
            </button>
            <button
              type="button"
              className={`ao-tl-button${inspectorMode === 'chat' ? ' is-active' : ''}`}
              data-testid="timeline-chat-toggle"
              aria-pressed={inspectorMode === 'chat'}
              disabled={!timeline.nodes.length}
              onClick={() => setInspectorMode(inspectorMode === 'chat' ? null : 'chat')}
            >
              <Icon name="chat" />
              <span>对话记录</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".jsonl,.json,.txt"
              className="ao-tl-file-input"
              aria-label="选择 Claude Code 或 Codex 会话 JSONL 文件"
              data-testid="timeline-file-input"
              tabIndex={-1}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                void handleFile(file);
              }}
            />
          </div>
        </div>

        {error ? (
          <div className="ao-tl-alert" role="alert" data-testid="timeline-error">
            <span>{error}</span>
          </div>
        ) : null}
        {notice ? (
          <p className="ao-tl-notice" role="status" data-testid="timeline-notice">
            {notice}
          </p>
        ) : null}

        <div className={`ao-tl-deck${inspectorOpen ? ' has-inspector' : ''}`}>
          <aside className="ao-tl-rail" aria-label="回放源与参与者">
            <div className="ao-tl-rail-scroll">
              <section className="ao-tl-rail-section">
                <h3>回放源</h3>
                <div className="ao-tl-source-list">
                  {sources.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`ao-tl-source${source === item.id ? ' is-active' : ''}`}
                      aria-pressed={source === item.id}
                      data-testid={`timeline-source-${item.id}`}
                      disabled={busy && source !== item.id}
                      onClick={() => {
                        if (source !== item.id) void loadSource(item.id);
                      }}
                    >
                      <span className="ao-tl-source-icon" aria-hidden="true">
                        <Icon name={item.icon} />
                      </span>
                      <span className="ao-tl-source-copy">
                        <strong>{item.label}</strong>
                        <small>{item.subtitle}</small>
                      </span>
                      {source === item.id ? (
                        <span className="ao-tl-source-live" aria-hidden="true" />
                      ) : null}
                    </button>
                  ))}
                </div>
              </section>

              {agents.length ? (
                <section className="ao-tl-rail-section">
                  <h3>参与者</h3>
                  <div className="ao-tl-agent-list">
                    {agents.map((row) => (
                      <button
                        key={row.key}
                        type="button"
                        className={`ao-tl-agent${agentFocus === row.key ? ' is-active' : ''}`}
                        style={agentVars(row.meta)}
                        aria-pressed={agentFocus === row.key}
                        data-testid={`timeline-agent-${row.key}`}
                        onClick={() => setAgentFocus(agentFocus === row.key ? '' : row.key)}
                      >
                        <span className="ao-tl-agent-orb">{row.meta.icon}</span>
                        <span className="ao-tl-agent-name">{row.meta.name}</span>
                        <em>{row.count}</em>
                      </button>
                    ))}
                  </div>
                  <p className="ao-tl-rail-hint">
                    {agentFocus ? '再次点击可取消聚焦' : '点击参与者聚焦相关事件'}
                  </p>
                </section>
              ) : null}

              <section className="ao-tl-rail-section ao-tl-rail-tip">
                <span className="ao-tl-tip-glyph" aria-hidden="true">
                  ✦
                </span>
                <p>点击时间线上的事件卡片查看完整内容、动作与关联连线；对话记录可双向定位。</p>
              </section>
            </div>
          </aside>

          <main className="ao-tl-stage">
            {timeline.nodes.length ? (
              <div className="ao-tl-ribbon" aria-label="时间概览">
                <span className="ao-tl-ribbon-label">
                  <Icon name="bolt" size={12} />
                  {firstTime || '—'}
                </span>
                <div className="ao-tl-ribbon-track">
                  <span className="ao-tl-ribbon-line" aria-hidden="true" />
                  {ribbon.map((dot) => {
                    const meta = agentMeta(dot.node.agent, dot.node.agentLabel);
                    const selected = dot.node.id === activeNodeId;
                    const tone = statusView(dot.node).tone;
                    return (
                      <button
                        key={dot.node.id}
                        type="button"
                        className={`ao-tl-ribbon-dot${selected ? ' is-selected' : ''}${
                          tone ? ` is-${tone}` : ''
                        }`}
                        style={agentVars(meta, { left: `${dot.percent}%` })}
                        title={`${dot.node.time || ''} ${dot.node.title || meta.name}`}
                        aria-label={`跳转到 ${dot.node.time || ''} ${dot.node.title || meta.name}`}
                        data-testid={`timeline-ribbon-${dot.node.id}`}
                        onClick={() => jumpToCard(dot.node.id, true)}
                      />
                    );
                  })}
                </div>
                <span className="ao-tl-ribbon-label">{lastTime || '—'}</span>
                <span className="ao-tl-ribbon-caption">时间概览</span>
              </div>
            ) : null}

            <div className="ao-tl-scroll" data-testid="timeline-canvas-wrap">
              {loading && !timeline.nodes.length ? (
                <div className="ao-tl-loading" data-testid="timeline-loading">
                  <span className="ao-tl-loading-orbit" aria-hidden="true" />
                  正在载入时间线…
                </div>
              ) : null}
              <div className="ao-tl-canvas" ref={contentRef} data-testid="timeline-canvas">
                <div className="ao-tl-spine" aria-hidden="true">
                  <span className="ao-tl-spine-beam" />
                </div>
                <svg className="ao-tl-edges" aria-hidden="true">
                  {drawnEdges.map((edge) => {
                    const hot =
                      activeNodeId && (edge.from === activeNodeId || edge.to === activeNodeId);
                    const dim = activeNodeId && !hot;
                    const classes = [
                      'ao-tl-edge',
                      edge.kindClass,
                      hot ? 'is-hot' : '',
                      dim ? 'is-dim' : ''
                    ]
                      .filter(Boolean)
                      .join(' ');
                    const width = edge.label ? Math.max(58, edge.label.text.length * 11 + 20) : 0;
                    return (
                      <g key={edge.id} className={classes}>
                        {edge.segments.map((segment, index) => (
                          <path
                            key={`${edge.id}-glow-${index}`}
                            d={segment}
                            className="ao-tl-edge-glow"
                          />
                        ))}
                        {edge.segments.map((segment, index) => (
                          <path
                            key={`${edge.id}-path-${index}`}
                            d={segment}
                            className="ao-tl-edge-path"
                          />
                        ))}
                        {edge.flowPath ? (
                          <path d={edge.flowPath} className="ao-tl-edge-flow" />
                        ) : null}
                        {edge.label ? (
                          <g
                            className="ao-tl-edge-pill"
                            transform={`translate(${edge.label.x}, ${edge.label.y})`}
                          >
                            <rect x={-width / 2} y={-11} width={width} height={22} rx={11} />
                            <text textAnchor="middle" y={4}>
                              {edge.label.text}
                            </text>
                          </g>
                        ) : null}
                      </g>
                    );
                  })}
                </svg>
                {visibleNodes.length ? (
                  visibleNodes.map((node, index) => renderCard(node, index))
                ) : (
                  <div className="ao-tl-empty-state">
                    <span className="ao-tl-empty-glyph" aria-hidden="true">
                      ✦
                    </span>
                    <p
                      className="ao-tl-empty-title"
                      data-testid={
                        timeline.nodes.length ? 'timeline-empty-filter' : 'timeline-empty'
                      }
                    >
                      {timeline.nodes.length ? '当前筛选下没有事件' : '还没有时间线数据'}
                    </p>
                    {timeline.nodes.length ? (
                      <button type="button" className="ao-tl-button" onClick={clearFilters}>
                        清除筛选
                      </button>
                    ) : (
                      <p className="ao-tl-empty-sub">
                        导入 Claude Code / Codex JSONL，或点击「示例」体验。
                      </p>
                    )}
                  </div>
                )}
              </div>
              <div className="ao-tl-hint">
                连线：绿色流动=已回复/送达 · 红虚线=未送达 · 蓝=对方发来 · 灰点线=子会话
              </div>
            </div>

            {inspectorOpen ? (
              <div
                className="ao-tl-scrim"
                aria-hidden="true"
                onClick={() => setInspectorMode(null)}
              />
            ) : null}
          </main>
          {renderInspector()}
        </div>
      </div>
    </Modal>
  );
}
