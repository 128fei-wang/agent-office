import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  statusView,
  type TimelineFilter
} from './timelineUtils';
import './timeline.css';

export interface TimelinePanelProps {
  open: boolean;
  onClose: () => void;
  runId?: string;
}

type TimelineSource = '__run__' | '__demo__' | string;

interface DrawnEdge {
  id: string;
  segments: string[];
  label: { x: number; y: number; text: string; width: number } | null;
  kindClass: string;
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

function bezierPath(from: Point, to: Point): string {
  const dx = Math.max(34, Math.abs(to.x - from.x) * 0.6);
  return `M ${from.x} ${from.y} C ${from.x + dx} ${from.y}, ${to.x - dx} ${to.y}, ${to.x} ${to.y}`;
}

function relativePoint(element: Element | null, base: DOMRect): Point | null {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  if (!rect.width && !rect.height) return null;
  return {
    x: rect.left - base.left + rect.width / 2,
    y: rect.top - base.top + rect.height / 2
  };
}

export function TimelinePanel({ open, onClose, runId = '' }: TimelinePanelProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});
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
  const [activeNodeId, setActiveNodeId] = useState('');
  const [drawnEdges, setDrawnEdges] = useState<DrawnEdge[]>([]);

  const visibleNodes = useMemo(
    () => filterTimelineNodes(timeline.nodes, filter),
    [timeline.nodes, filter]
  );
  const visibleIds = useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes]);
  const summary = timeline.summary || {};
  const messageCount = summary.messageCount ?? timeline.nodes.length;
  const waitingCount = summary.waitingCount ?? 0;
  const repliedCount = summary.repliedCount ?? 0;
  const failedCount = summary.failedCount ?? 0;
  const totalDuration = formatTotalDuration(summary.totalSec);

  const loadSource = useCallback(
    async (next: TimelineSource, options: { silent?: boolean } = {}) => {
      const seq = ++requestSeq.current;
      if (next === '__demo__') {
        setSource('__demo__');
        setTimeline(DEMO_TIMELINE);
        setFilter('all');
        setActiveNodeId('');
        setError('');
        setLoading(false);
        return;
      }
      if (next === '__run__' && !runId) {
        setError('当前没有选中的运行');
        return;
      }
      if (!options.silent) {
        setLoading(true);
        setError('');
        setNotice('');
        setFilter('all');
        setActiveNodeId('');
      }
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
    setActiveNodeId('');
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
      setTimeline(imported);
      setSource(imported.session?.id || '__demo__');
      setFilter('all');
      setActiveNodeId('');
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

  const jumpToTimeline = useCallback((id: string) => {
    setActiveNodeId(id);
    const row = rowRefs.current[id];
    if (row && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, []);

  const jumpToChat = useCallback((id: string) => {
    setActiveNodeId(id);
    const item = chatRefs.current[id];
    if (item && typeof item.scrollIntoView === 'function') {
      item.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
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
      const next: DrawnEdge[] = [];
      for (const edge of timeline.edges as TimelineEdge[]) {
        if (!visibleIds.has(edge.from)) continue;
        if (edge.to && !visibleIds.has(edge.to)) continue;
        const row = rowRefs.current[edge.from];
        if (!row) continue;
        const sourceAvatar =
          row.querySelector('.ao-tl-avatar--src') ||
          row.querySelector('.ao-tl-avatar--tgt') ||
          row.querySelector('.ao-tl-avatar');
        const from = relativePoint(sourceAvatar, base);
        if (!from) continue;
        const kind = String(edge.kind || 'replied');
        const kindClass = edgeKindClass(edge);
        if (kind === 'replied') {
          const targetAvatar = row.querySelector('.ao-tl-avatar--tgt');
          const middle = relativePoint(targetAvatar, base) || { x: 137, y: from.y };
          const targetRow = edge.to ? rowRefs.current[edge.to] : null;
          const card = targetRow ? targetRow.querySelector('.ao-tl-card') : null;
          if (!card) continue;
          const cardRect = card.getBoundingClientRect();
          if (!cardRect.width && !cardRect.height) continue;
          const end = {
            x: cardRect.left - base.left + 6,
            y: cardRect.top - base.top + cardRect.height / 2
          };
          next.push({
            id: edge.id,
            segments: [bezierPath(from, middle), bezierPath(middle, end)],
            label: edge.label
              ? {
                  x: (middle.x + end.x) / 2,
                  y: (middle.y + end.y) / 2,
                  text: edge.label,
                  width: Math.max(60, edge.label.length * 12 + 16)
                }
              : null,
            kindClass
          });
        } else if (kind === 'failed') {
          const xmark = row.querySelector('[data-role="xmark"]');
          const end = relativePoint(xmark, base) || { x: from.x, y: from.y };
          next.push({
            id: edge.id,
            segments: [bezierPath(from, end)],
            label: null,
            kindClass
          });
        } else if (kind === 'inbound') {
          const targetAvatar = row.querySelector('.ao-tl-avatar--tgt');
          const start = relativePoint(targetAvatar, base) || from;
          next.push({
            id: edge.id,
            segments: [bezierPath(start, { x: 100, y: start.y })],
            label: null,
            kindClass
          });
        } else if (kind === 'delivered') {
          const targetAvatar = row.querySelector('.ao-tl-avatar--tgt');
          const end = relativePoint(targetAvatar, base);
          if (!end) continue;
          next.push({
            id: edge.id,
            segments: [bezierPath(from, end)],
            label: null,
            kindClass
          });
        } else if (kind === 'child') {
          const targetRow = edge.to ? rowRefs.current[edge.to] : null;
          const card = targetRow ? targetRow.querySelector('.ao-tl-card') : null;
          if (!card) continue;
          const cardRect = card.getBoundingClientRect();
          if (!cardRect.width && !cardRect.height) continue;
          const end = {
            x: cardRect.left - base.left,
            y: cardRect.top - base.top + cardRect.height / 2
          };
          next.push({
            id: edge.id,
            segments: [bezierPath(from, end)],
            label: null,
            kindClass
          });
        }
      }
      setDrawnEdges((previous) =>
        JSON.stringify(previous) === JSON.stringify(next) ? previous : next
      );
    };
    draw();
    raf = window.requestAnimationFrame(draw);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && contentRef.current) {
      observer = new ResizeObserver(draw);
      observer.observe(contentRef.current);
    }
    window.addEventListener('resize', draw);
    return () => {
      window.cancelAnimationFrame(raf);
      if (observer) observer.disconnect();
      window.removeEventListener('resize', draw);
    };
  }, [open, timeline, visibleIds]);

  const runLabel = source === '__run__' ? timeline.session?.title || runId : runId;
  const busy = loading || importing;

  function renderRow(node: TimelineNode) {
    const meta = agentMeta(node.agent, node.agentLabel);
    const status = statusView(node);
    const isInbound = node.type === 'inbound';
    const isReply = node.type === 'reply';
    const isChild = node.type === 'child';
    const isChildNode = node.type === 'child_node';
    const targetMeta = node.target ? agentMeta(node.target) : null;
    const showStatus = !isReply && !isInbound && status.text;
    const rowClass = [
      'ao-tl-row',
      isChild ? 'ao-tl-row--child' : '',
      isChildNode ? 'ao-tl-row--child2' : '',
      activeNodeId === node.id ? 'is-active' : ''
    ]
      .filter(Boolean)
      .join(' ');
    return (
      <div
        key={node.id}
        ref={(element) => {
          rowRefs.current[node.id] = element;
        }}
        className={rowClass}
        data-node={node.id}
        data-status={node.status || 'none'}
        data-testid={`timeline-node-${node.id}`}
        role="button"
        tabIndex={0}
        onClick={() => jumpToChat(node.id)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            jumpToChat(node.id);
          }
        }}
      >
        {isInbound ? (
          <div
            className="ao-tl-avatar ao-tl-avatar--tgt"
            style={{ borderColor: meta.color, color: meta.color }}
            aria-hidden="true"
          >
            {meta.icon}
          </div>
        ) : !isReply ? (
          <div
            className={`ao-tl-avatar ao-tl-avatar--src${
              node.status === 'active' ? ' is-ring-active' : ''
            }`}
            style={{ borderColor: meta.color, color: meta.color }}
            aria-hidden="true"
          >
            {meta.icon}
          </div>
        ) : null}
        {node.target && node.status === 'failed' ? (
          <>
            <div className="ao-tl-xmark" data-role="xmark" aria-hidden="true">
              ✕
            </div>
            {targetMeta ? (
              <div
                className="ao-tl-avatar ao-tl-avatar--tgt is-muted"
                style={{ borderColor: targetMeta.color, color: targetMeta.color }}
                aria-hidden="true"
              >
                {targetMeta.icon}
              </div>
            ) : null}
          </>
        ) : node.target && !isInbound && targetMeta ? (
          <div
            className="ao-tl-avatar ao-tl-avatar--tgt"
            style={{ borderColor: targetMeta.color, color: targetMeta.color }}
            aria-hidden="true"
          >
            {targetMeta.icon}
          </div>
        ) : null}
        {node.bubble ? (
          <div className={`ao-tl-bubble ao-tl-bubble--${node.bubble.cls || 'g'}`}>
            {node.bubble.text}
          </div>
        ) : null}
        <div className="ao-tl-card">
          <div className="ao-tl-card-meta">
            <span className="ao-tl-card-label" style={{ color: meta.color }}>
              {node.title || meta.name}
            </span>
            <span className="ao-tl-card-time">{node.time || ''}</span>
          </div>
          {node.body ? <div className="ao-tl-card-body">{node.body}</div> : null}
          {showStatus ? (
            <div className={`ao-tl-status ao-tl-status--${status.tone}`}>{status.text}</div>
          ) : null}
          {Array.isArray(node.actions) && node.actions.length ? (
            <div className="ao-tl-actions">
              {node.actions.map((action, index) => (
                <div className="ao-tl-action" key={`${node.id}-action-${index}`}>
                  <span>{action.icon || '·'}</span>
                  <span>{action.text || ''}</span>
                  {action.diff ? <span className="ao-tl-action-diff">{action.diff}</span> : null}
                </div>
              ))}
            </div>
          ) : null}
          {node.link ? <div className="ao-tl-card-link">{node.link}</div> : null}
        </div>
      </div>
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
      testId="timeline-panel"
      overlayTestId="timeline-overlay"
    >
      <div className="ao-tl-shell">
        <header className="ao-tl-header">
          <div className="ao-tl-heading">
            <h2 id={titleId}>协作时间线</h2>
            <p id={descriptionId}>多 Agent 对话、派发、门禁与送达回执的时间线视图</p>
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
            ×
          </button>
        </header>

        <div className="ao-tl-toolbar">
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
                {item.label}
              </button>
            ))}
          </div>
          <label className="ao-tl-source">
            <span className="ao-tl-source-label">会话</span>
            <select
              data-testid="timeline-source-select"
              aria-label="选择时间线会话"
              value={source}
              disabled={busy}
              onChange={(event) => {
                void loadSource(event.target.value);
              }}
            >
              {runId ? <option value="__run__">当前运行：{runLabel || runId}</option> : null}
              <option value="__demo__">示例对话</option>
              {sessions.map((session) => (
                <option key={session.id} value={session.id}>
                  {session.title || session.id}
                </option>
              ))}
            </select>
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
              {loading ? '刷新中…' : '刷新'}
            </button>
            <button
              type="button"
              className="ao-tl-button is-primary"
              data-testid="timeline-import"
              disabled={importing}
              aria-busy={importing || undefined}
              onClick={() => fileInputRef.current?.click()}
            >
              {importing ? '导入中…' : '导入 JSONL'}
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
              示例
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
          <div className="ao-tl-legend" aria-hidden="true">
            <span>
              <i className="ao-tl-dot ao-tl-dot--ok" /> 已回复/送达
            </span>
            <span>
              <i className="ao-tl-dot ao-tl-dot--fail" /> 未送达
            </span>
            <span>
              <i className="ao-tl-dot ao-tl-dot--in" /> 对方发来
            </span>
            <span>
              <i className="ao-tl-dot ao-tl-dot--muted" /> 子会话
            </span>
          </div>
        </div>

        <div className="ao-tl-summary" data-testid="timeline-summary" aria-live="polite">
          <span className="ao-tl-summary-title">
            <span className="ao-tl-summary-name">{timeline.session?.title || '未选择会话'}</span>
            {timeline.session?.project ? <small>{timeline.session.project}</small> : null}
          </span>
          <span className="ao-tl-summary-chips">
            <span>消息 {messageCount}</span>
            <span>已回复 {repliedCount}</span>
            <span>未送达 {failedCount}</span>
            <span>待处理 {waitingCount}</span>
            {totalDuration ? <span>总用时 {totalDuration}</span> : null}
          </span>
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

        <div className="ao-tl-main">
          <aside className="ao-tl-chat" aria-label="原始对话" data-testid="timeline-chat-panel">
            <h3>原始对话（点击双向定位）</h3>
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
                    className={`ao-tl-msg${activeNodeId === node.id ? ' is-active' : ''}`}
                    data-msg={node.id}
                    data-testid={`timeline-chat-${node.id}`}
                    onClick={() => jumpToTimeline(node.id)}
                  >
                    <span className="ao-tl-msg-who">
                      {meta.name} · {node.time || ''}
                    </span>
                    <span className="ao-tl-msg-body">{node.body || node.title || ''}</span>
                  </button>
                );
              })
            ) : (
              <p className="ao-tl-empty">没有匹配的对话</p>
            )}
          </aside>

          <div className="ao-tl-wrap" data-testid="timeline-canvas-wrap">
            {loading && !timeline.nodes.length ? (
              <div className="ao-tl-loading" data-testid="timeline-loading">
                正在加载时间线…
              </div>
            ) : null}
            <div className="ao-tl-content" ref={contentRef} data-testid="timeline-canvas">
              <div className="ao-tl-spine" aria-hidden="true" />
              <svg className="ao-tl-edges" aria-hidden="true">
                {drawnEdges.map((edge) => (
                  <g key={edge.id} className={`ao-tl-edge ${edge.kindClass}`}>
                    {edge.segments.map((segment, index) => (
                      <path key={`${edge.id}-${index}`} d={segment} className="ao-tl-edge-path" />
                    ))}
                    {edge.label ? (
                      <g
                        className="ao-tl-edge-pill"
                        transform={`translate(${edge.label.x}, ${edge.label.y})`}
                      >
                        <rect
                          x={-edge.label.width / 2}
                          y={-11}
                          width={edge.label.width}
                          height={22}
                          rx={11}
                        />
                        <text textAnchor="middle" y={4}>
                          {edge.label.text}
                        </text>
                      </g>
                    ) : null}
                  </g>
                ))}
              </svg>
              {visibleNodes.length ? (
                visibleNodes.map((node) => renderRow(node))
              ) : (
                <div
                  className="ao-tl-empty ao-tl-empty--canvas"
                  data-testid={timeline.nodes.length ? 'timeline-empty-filter' : 'timeline-empty'}
                >
                  {timeline.nodes.length ? '当前筛选下没有节点' : '还没有时间线数据'}
                </div>
              )}
            </div>
            <div className="ao-tl-hint">
              支持导入 Claude Code / Codex 会话 JSONL；连线：绿=已回复/送达 · 红虚线=未送达 ·
              蓝=对方发来 · 灰虚线=子会话
            </div>
          </div>
        </div>
      </div>
    </Modal>
  );
}
