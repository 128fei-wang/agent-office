import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import { api } from '../../api/client';
import type { TimelineData, TimelineNode, TimelineSessionSummary } from '../../api/types';
import { NETWORK_UNREACHABLE_MESSAGE, isNetworkErrorMessage } from '../../utils/format';
import { Modal } from '../modal/Modal';
import {
  deleteTimelineSession,
  exportTimelineSession,
  recordTimelineReceipt,
  renameTimelineSession
} from './timelineApi';
import {
  agentMeta,
  buildReceiptPayload,
  buildTimelineExport,
  canRecordReceipt,
  DEMO_TIMELINE,
  edgeKindClass,
  EMPTY_TIMELINE,
  filterTimelineNodes,
  formatTotalDuration,
  loadTimelineFilterState,
  nodeTypeLabel,
  receiptResultNode,
  ribbonDots,
  saveTimelineFilterState,
  statusView,
  timelineAgentCounts,
  timelineExportFilename,
  timelineTimeInfo,
  timelineTrack,
  timelineTreeLayout,
  timelineVersionOf,
  validateSessionTitle,
  type AgentMeta,
  type TimelineExportFormat,
  type TimelineReceiptEvent,
  type TimelineReceiptPayload,
  type TimelineReceiptResponse,
  type TimelineVersionedResponse,
  type TimelineFilter
} from './timelineUtils';
import './timeline.css';

export interface TimelinePanelProps {
  open: boolean;
  onClose: () => void;
  runId?: string;
  onRenameSession?: (sessionId: string, title: string) => Promise<TimelineSessionSummary | void>;
  onDeleteSession?: (sessionId: string) => Promise<void | { ok?: boolean; deleted?: string }>;
  onExportSession?: (
    sessionId: string,
    format: TimelineExportFormat
  ) => Promise<{ format?: TimelineExportFormat; content: string }>;
  onRecordReceipt?: (
    sessionId: string,
    event: TimelineReceiptEvent,
    payload: TimelineReceiptPayload
  ) => Promise<TimelineReceiptResponse | void>;
}

type TimelineSource = '__run__' | '__demo__' | string;
type InspectorMode = 'detail' | 'chat';
type ReceiptComposer = '' | 'reply' | 'failed';

interface SourceItem {
  id: TimelineSource;
  label: string;
  subtitle: string;
  icon: 'bolt' | 'spark' | 'file';
  adapter?: string;
  count?: number;
}

interface RefreshIndicator {
  tone: 'idle' | 'ok' | 'busy' | 'error';
  text: string;
}

interface SessionActionError {
  id: string;
  message: string;
}

const FILTERS: Array<{ id: TimelineFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'replied', label: '已回复' },
  { id: 'failed', label: '未送达' },
  { id: 'active', label: '进行中' },
  { id: 'in', label: '待回复' }
];

const MAX_IMPORT_CHARS = 1_000_000;
const AUTO_REFRESH_MS = 2000;

function errorMessage(error: unknown): string {
  const raw = error instanceof Error && error.message ? error.message : String(error || '操作失败');
  return isNetworkErrorMessage(raw) ? NETWORK_UNREACHABLE_MESSAGE : raw;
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

function refreshClock(): string {
  const now = new Date();
  return [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((value) => String(value).padStart(2, '0'))
    .join(':');
}

function isDocumentHidden(): boolean {
  return document.visibilityState === 'hidden' || document.hidden;
}

function downloadTextFile(filename: string, content: string, format: TimelineExportFormat): void {
  if (typeof URL.createObjectURL !== 'function') {
    throw new Error('当前浏览器不支持文件下载');
  }
  const mimeType =
    format === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8';
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => {
    if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url);
  }, 0);
}

function agentVars(meta: AgentMeta, extra: Record<string, string | number> = {}): CSSProperties {
  return {
    '--tl-agent': meta.color,
    '--tl-agent-soft': meta.soft,
    ...extra
  } as CSSProperties;
}

function statusGlyph(tone: string): string {
  if (tone === 'ok') return '✓';
  if (tone === 'fail') return '✕';
  if (tone === 'in') return '●';
  return '◌';
}

function statusDetailText(status: { text: string; short: string }): string {
  return status.text.replace(/^[✕●◌✓]\s*/, '') || status.short;
}

function nodeTone(node: TimelineNode): string {
  if (node.status === 'failed') return 'danger';
  switch (String(node.type || '')) {
    case 'user':
      return 'accent';
    case 'outbound':
      return 'warn';
    case 'reply':
      return 'success';
    case 'inbound':
      return 'accent';
    case 'result':
      return 'purple';
    default:
      return 'muted';
  }
}

function nodeDurationText(node: TimelineNode): string {
  if (node.duration) return String(node.duration);
  if (node.durationText) return String(node.durationText);
  if (typeof node.durationSec === 'number' && node.durationSec > 0) {
    return formatTotalDuration(node.durationSec);
  }
  return '';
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
  if (name === 'download') {
    return (
      <svg {...common}>
        <path d="M8 5.5v7.2" />
        <path d="m5 10.6 3 3 3-3" />
        <path d="M2.8 13.4h10.4" />
      </svg>
    );
  }
  if (name === 'edit') {
    return (
      <svg {...common}>
        <path d="m3.2 10.8-.6 2.6 2.6-.6 7-7-2-2z" />
        <path d="m9.2 4.8 2 2" />
      </svg>
    );
  }
  if (name === 'trash') {
    return (
      <svg {...common}>
        <path d="M3.3 4.7h9.4" />
        <path d="M6 4.7V3.2h4v1.5" />
        <path d="m4.5 4.7.6 8.1h5.8l.6-8.1" />
        <path d="M6.7 7v3.5M9.3 7v3.5" />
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

function TraceMark() {
  return (
    <span className="ao-tl-mark" aria-hidden="true">
      <svg viewBox="0 0 20 20" className="ao-tl-mark-svg">
        <path d="M6 4.5v11" className="ao-tl-mark-line" />
        <path d="M6 5.5h6.5M6 10h4.5M6 15h7" className="ao-tl-mark-line" />
        <circle cx="6" cy="4.2" r="2.1" className="ao-tl-mark-dot ao-tl-mark-dot--a" />
        <circle cx="6" cy="10.6" r="1.9" className="ao-tl-mark-dot ao-tl-mark-dot--b" />
        <circle cx="6" cy="16" r="1.9" className="ao-tl-mark-dot ao-tl-mark-dot--c" />
      </svg>
    </span>
  );
}

export function TimelinePanel({
  open,
  onClose,
  runId = '',
  onRenameSession,
  onDeleteSession,
  onExportSession,
  onRecordReceipt
}: TimelinePanelProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const chatRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const sourceButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const renameInputRef = useRef<HTMLInputElement>(null);
  const deleteConfirmRef = useRef<HTMLButtonElement>(null);
  const timelineVersionRef = useRef('');
  const requestSeq = useRef(0);
  const loadingRef = useRef(false);

  const [sessions, setSessions] = useState<TimelineSessionSummary[]>([]);
  const [source, setSource] = useState<TimelineSource>('__demo__');
  const [timeline, setTimeline] = useState<TimelineData>(EMPTY_TIMELINE);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [initialTimelineFilters] = useState(() => loadTimelineFilterState());
  const [filter, setFilter] = useState<TimelineFilter>(initialTimelineFilters.filter);
  const [query, setQuery] = useState(initialTimelineFilters.query);
  const [agentFocus, setAgentFocus] = useState(initialTimelineFilters.agentFocus);
  const [activeNodeId, setActiveNodeId] = useState('');
  const [inspectorMode, setInspectorMode] = useState<InspectorMode | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [refreshIndicator, setRefreshIndicator] = useState<RefreshIndicator>({
    tone: 'idle',
    text: '每 2 秒自动刷新'
  });
  const [exportFormat, setExportFormat] = useState<TimelineExportFormat>('markdown');
  const [exporting, setExporting] = useState(false);
  const [renamingId, setRenamingId] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const [sessionActionBusy, setSessionActionBusy] = useState('');
  const [sessionActionError, setSessionActionError] = useState<SessionActionError>({
    id: '',
    message: ''
  });
  const [focusSourceId, setFocusSourceId] = useState('');
  const [receiptComposer, setReceiptComposer] = useState<ReceiptComposer>('');
  const [receiptText, setReceiptText] = useState('');
  const [receiptBusy, setReceiptBusy] = useState<'' | TimelineReceiptEvent>('');
  const [receiptError, setReceiptError] = useState('');
  loadingRef.current = loading;

  const timeInfo = useMemo(() => timelineTimeInfo(timeline.nodes), [timeline.nodes]);
  const visibleNodes = useMemo(
    () => filterTimelineNodes(timeline.nodes, filter, { query, agentFocus }),
    [timeline.nodes, filter, query, agentFocus]
  );
  const track = useMemo(() => timelineTrack(timeline.nodes, timeInfo), [timeline.nodes, timeInfo]);
  const tree = useMemo(
    () => timelineTreeLayout(visibleNodes, timeline.edges),
    [visibleNodes, timeline.edges]
  );
  const agents = useMemo(() => timelineAgentCounts(timeline.nodes), [timeline.nodes]);
  const ribbon = useMemo(
    () => ribbonDots(visibleNodes, timeInfo, track.entries),
    [visibleNodes, timeInfo, track]
  );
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
  const relatedIds = useMemo(() => {
    const ids = new Set<string>();
    if (!activeNodeId) return ids;
    for (const edge of timeline.edges) {
      if (edge.from === activeNodeId && edge.to) ids.add(edge.to);
      if (edge.to === activeNodeId && edge.from) ids.add(edge.from);
    }
    return ids;
  }, [timeline.edges, activeNodeId]);
  const inspectorOpen =
    inspectorMode !== null && (inspectorMode === 'chat' || Boolean(selectedNode));
  const busy =
    loading || importing || exporting || Boolean(sessionActionBusy) || Boolean(receiptBusy);
  const storedSource = source !== '__run__' && source !== '__demo__';
  const receiptEligible = storedSource && canRecordReceipt(selectedNode);
  const panelBusy = busy;
  const refreshText = !runId
    ? ''
    : source !== '__run__'
      ? '仅当前运行启用自动刷新'
      : !autoRefresh
        ? '自动刷新已关闭'
        : refreshIndicator.text;
  const refreshTone: RefreshIndicator['tone'] =
    source !== '__run__' || !autoRefresh ? 'idle' : refreshIndicator.tone;

  const sources = useMemo(() => {
    const rows: SourceItem[] = [];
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
      setRenamingId('');
      setRenameDraft('');
      setDeletingId('');
      setSessionActionBusy('');
      setSessionActionError({ id: '', message: '' });
      setReceiptComposer('');
      setReceiptText('');
      setReceiptError('');
      if (next === '__demo__') {
        setSource('__demo__');
        setTimeline(DEMO_TIMELINE);
        timelineVersionRef.current = timelineVersionOf(DEMO_TIMELINE);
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
        timelineVersionRef.current = timelineVersionOf(
          response as unknown as TimelineVersionedResponse
        );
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
    setAutoRefresh(true);
    setRefreshIndicator({ tone: 'idle', text: '每 2 秒自动刷新' });
    setLoading(true);
    setError('');
    setNotice('');
    setRenamingId('');
    setRenameDraft('');
    setDeletingId('');
    setSessionActionBusy('');
    setSessionActionError({ id: '', message: '' });
    setReceiptComposer('');
    setReceiptText('');
    setReceiptError('');
    const savedFilters = loadTimelineFilterState();
    setFilter(savedFilters.filter);
    setQuery(savedFilters.query);
    setAgentFocus(savedFilters.agentFocus);
    setActiveNodeId('');
    setInspectorMode(null);
    void (async () => {
      let runError = '';
      let runVersion = '';
      const [sessionsResult, runResult] = await Promise.all([
        api.listTimelineSessions().catch(() => null),
        runId
          ? api
              .getRunTimeline(runId)
              .then((response) => {
                runVersion = timelineVersionOf(response as unknown as TimelineVersionedResponse);
                return response.timeline || null;
              })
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
        timelineVersionRef.current = runVersion || timelineVersionOf(runResult);
        setTimeline(runResult);
        setSource('__run__');
        setLoading(false);
        return;
      }
      if (nextSessions.length) {
        try {
          const response = await api.getTimelineSession(nextSessions[0].id);
          if (cancelled || seq !== requestSeq.current) return;
          timelineVersionRef.current = timelineVersionOf(
            response as unknown as TimelineVersionedResponse
          );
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
      timelineVersionRef.current = timelineVersionOf(DEMO_TIMELINE);
      setTimeline(DEMO_TIMELINE);
      setSource('__demo__');
      if (runError) setNotice(`当前运行时间线不可用：${runError}，已显示示例`);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, runId]);

  useEffect(() => {
    if (!open) return;
    saveTimelineFilterState({ filter, query, agentFocus });
  }, [open, filter, query, agentFocus]);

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
      timelineVersionRef.current = timelineVersionOf(DEMO_TIMELINE);
      return;
    }
    setLoading(true);
    try {
      const response =
        source === '__run__'
          ? await api.getRunTimeline(runId)
          : await api.getTimelineSession(source);
      if (seq !== requestSeq.current) return;
      const nextTimeline = response.timeline || EMPTY_TIMELINE;
      const nextVersion = timelineVersionOf(response as unknown as TimelineVersionedResponse);
      const changed = nextVersion !== timelineVersionRef.current;
      timelineVersionRef.current = nextVersion;
      if (source !== '__run__' || changed) setTimeline(nextTimeline);
      if (source === '__run__') {
        setRefreshIndicator({
          tone: changed ? 'ok' : 'idle',
          text: `${changed ? '已更新' : '已是最新'} · ${refreshClock()}`
        });
      }
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setError(errorMessage(err));
      if (source === '__run__') {
        setRefreshIndicator({
          tone: 'error',
          text: `刷新失败：${errorMessage(err)}`
        });
      }
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [runId, source]);

  useEffect(() => {
    if (!open || !runId || source !== '__run__' || !autoRefresh) return;
    let disposed = false;
    let timer: number | null = null;
    let inFlight = false;

    const stopTimer = () => {
      if (timer !== null) {
        window.clearInterval(timer);
        timer = null;
      }
    };

    const poll = async () => {
      if (disposed || inFlight || loadingRef.current || isDocumentHidden()) return;
      const seq = requestSeq.current;
      inFlight = true;
      setRefreshIndicator({ tone: 'busy', text: '正在刷新…' });
      try {
        const response = await api.getRunTimeline(runId);
        if (disposed || seq !== requestSeq.current) return;
        if (isDocumentHidden()) {
          setRefreshIndicator({ tone: 'idle', text: '页面不可见，已暂停自动刷新' });
          return;
        }
        const nextTimeline = response.timeline || EMPTY_TIMELINE;
        const nextVersion = timelineVersionOf(response as unknown as TimelineVersionedResponse);
        const changed = nextVersion !== timelineVersionRef.current;
        if (changed) {
          timelineVersionRef.current = nextVersion;
          setTimeline(nextTimeline);
        }
        setRefreshIndicator({
          tone: changed ? 'ok' : 'idle',
          text: `${changed ? '已更新' : '已是最新'} · ${refreshClock()}`
        });
      } catch (err) {
        if (disposed || seq !== requestSeq.current) return;
        setRefreshIndicator({
          tone: 'error',
          text: `自动刷新失败，将重试：${errorMessage(err)}`
        });
      } finally {
        inFlight = false;
      }
    };

    const startTimer = () => {
      stopTimer();
      if (disposed || isDocumentHidden()) return;
      timer = window.setInterval(() => {
        void poll();
      }, AUTO_REFRESH_MS);
    };

    const handleVisibility = () => {
      if (disposed) return;
      if (isDocumentHidden()) {
        stopTimer();
        setRefreshIndicator({ tone: 'idle', text: '页面不可见，已暂停自动刷新' });
        return;
      }
      if (!inFlight) void poll();
      startTimer();
    };

    if (isDocumentHidden()) {
      setRefreshIndicator({ tone: 'idle', text: '页面不可见，已暂停自动刷新' });
    } else {
      setRefreshIndicator({ tone: 'idle', text: '每 2 秒自动刷新' });
      startTimer();
    }
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      disposed = true;
      stopTimer();
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [open, runId, source, autoRefresh]);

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
      timelineVersionRef.current = timelineVersionOf(imported);
      setTimeline(imported);
      setSource(imported.session?.id || '__demo__');
      setRenamingId('');
      setDeletingId('');
      setSessionActionError({ id: '', message: '' });
      setReceiptComposer('');
      setReceiptText('');
      setReceiptError('');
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

  const handleExport = useCallback(async () => {
    if (exporting || !timeline.nodes.length) return;
    setExporting(true);
    setError('');
    setNotice('');
    try {
      let content = '';
      let actualFormat = exportFormat;
      if (storedSource) {
        const handler = onExportSession ?? exportTimelineSession;
        const result = await handler(source, exportFormat);
        content = String(result?.content || '');
        if (result?.format) actualFormat = result.format;
        if (!content) throw new Error('导出内容为空');
      } else {
        content = buildTimelineExport(timeline, exportFormat);
      }
      const filename = timelineExportFilename(timeline, actualFormat);
      downloadTextFile(filename, content, actualFormat);
      setNotice(`已导出 ${actualFormat === 'json' ? 'JSON' : 'Markdown'}：${filename}`);
    } catch (err) {
      setError(`导出失败：${errorMessage(err)}`);
    } finally {
      setExporting(false);
    }
  }, [exportFormat, exporting, onExportSession, source, storedSource, timeline]);

  const startRename = useCallback((item: SourceItem) => {
    setRenamingId(item.id);
    setRenameDraft(item.label);
    setDeletingId('');
    setSessionActionError({ id: '', message: '' });
  }, []);

  const cancelRename = useCallback(
    (sessionId: string) => {
      if (sessionActionBusy) return;
      setRenamingId('');
      setRenameDraft('');
      setSessionActionError({ id: '', message: '' });
      setFocusSourceId(sessionId);
    },
    [sessionActionBusy]
  );

  const submitRename = useCallback(
    async (sessionId: string) => {
      if (sessionActionBusy) return;
      const validation = validateSessionTitle(renameDraft);
      if (validation.error) {
        setSessionActionError({ id: sessionId, message: validation.error });
        return;
      }
      setSessionActionError({ id: '', message: '' });
      setSessionActionBusy(`rename:${sessionId}`);
      try {
        const handler = onRenameSession ?? renameTimelineSession;
        const result = await handler(sessionId, validation.title);
        const updated = result && typeof result === 'object' ? result : null;
        const nextTitle = updated?.title || validation.title;
        setSessions((previous) =>
          previous.map((row) =>
            row.id === sessionId
              ? { ...row, ...(updated || {}), id: sessionId, title: nextTitle }
              : row
          )
        );
        setTimeline((previous) =>
          previous.session?.id === sessionId
            ? {
                ...previous,
                session: {
                  ...previous.session,
                  ...(updated || {}),
                  id: sessionId,
                  title: nextTitle
                }
              }
            : previous
        );
        setRenamingId('');
        setRenameDraft('');
        setFocusSourceId(sessionId);
        setNotice(`已重命名会话：${nextTitle}`);
      } catch (err) {
        setSessionActionError({
          id: sessionId,
          message: `重命名失败：${errorMessage(err)}`
        });
      } finally {
        setSessionActionBusy('');
      }
    },
    [onRenameSession, renameDraft, sessionActionBusy]
  );

  const cancelDelete = useCallback(
    (sessionId: string) => {
      if (sessionActionBusy) return;
      setDeletingId('');
      setSessionActionError({ id: '', message: '' });
      setFocusSourceId(sessionId);
    },
    [sessionActionBusy]
  );

  const confirmDelete = useCallback(
    async (sessionId: string, label: string) => {
      if (sessionActionBusy) return;
      setSessionActionBusy(`delete:${sessionId}`);
      setSessionActionError({ id: '', message: '' });
      try {
        const handler = onDeleteSession ?? deleteTimelineSession;
        await handler(sessionId);
        const remaining = sessions.filter((row) => row.id !== sessionId);
        setSessions(remaining);
        setDeletingId('');
        if (source === sessionId) {
          const nextSource: TimelineSource = remaining.length ? remaining[0].id : '__demo__';
          await loadSource(nextSource);
          setFocusSourceId(remaining[0]?.id || '');
        } else {
          setFocusSourceId(remaining[0]?.id || sessionId);
        }
        setNotice(`已删除会话：${label}`);
      } catch (err) {
        setSessionActionError({
          id: sessionId,
          message: `删除失败：${errorMessage(err)}`
        });
      } finally {
        setSessionActionBusy('');
      }
    },
    [loadSource, onDeleteSession, sessionActionBusy, sessions, source]
  );

  const submitReceipt = useCallback(
    async (event: 'delivered' | 'reply' | 'failed') => {
      if (!selectedNode || !receiptEligible || receiptBusy) return;
      if (event === 'reply' && !receiptText.trim()) {
        setReceiptError('请输入回复内容');
        return;
      }
      if (event === 'failed' && !receiptText.trim()) {
        setReceiptError('请输入失败原因');
        return;
      }
      setReceiptBusy(event);
      setReceiptError('');
      try {
        const payload = buildReceiptPayload(event, selectedNode, {
          body: receiptText,
          reason: receiptText
        });
        const handler = onRecordReceipt ?? recordTimelineReceipt;
        const result = await handler(source, event, payload);
        const optimisticNode = receiptResultNode(result);
        if (optimisticNode) {
          setTimeline((previous) => ({
            ...previous,
            nodes: previous.nodes.map((node) =>
              node.id === optimisticNode.id ? { ...node, ...optimisticNode } : node
            )
          }));
        }
        let refreshed = false;
        try {
          const response = await api.getTimelineSession(source);
          timelineVersionRef.current = timelineVersionOf(
            response as unknown as TimelineVersionedResponse
          );
          setTimeline(response.timeline || EMPTY_TIMELINE);
          refreshed = true;
        } catch {
          /* Keep the optimistic node if the follow-up read is unavailable. */
        }
        setReceiptComposer('');
        setReceiptText('');
        if (!refreshed) {
          setNotice(
            optimisticNode
              ? '回执已记录，但时间线刷新失败，请手动刷新'
              : '回执已提交，但时间线刷新失败，请手动刷新'
          );
        } else {
          setNotice(
            event === 'delivered'
              ? '已录入送达回执'
              : event === 'reply'
                ? '已录入回复回执'
                : '已录入失败回执'
          );
        }
      } catch (err) {
        setReceiptError(`回执录入失败：${errorMessage(err)}`);
      } finally {
        setReceiptBusy('');
      }
    },
    [onRecordReceipt, receiptBusy, receiptEligible, receiptText, selectedNode, source]
  );

  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
      return;
    }
    if (deletingId) deleteConfirmRef.current?.focus();
  }, [renamingId, deletingId]);

  useEffect(() => {
    if (!focusSourceId || renamingId || deletingId) return;
    sourceButtonRefs.current[focusSourceId]?.focus();
    setFocusSourceId('');
  }, [focusSourceId, renamingId, deletingId]);

  useEffect(() => {
    setReceiptComposer('');
    setReceiptText('');
    setReceiptError('');
  }, [activeNodeId]);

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

  function renderRow(node: TimelineNode, index: number) {
    const meta = agentMeta(node.agent, node.agentLabel);
    const targetMeta = node.target ? agentMeta(node.target) : null;
    const status = statusView(node);
    const treeRow = tree.rows.get(node.id) || { depth: 0, isLast: true, trunk: [] };
    const entry = track.entries.get(node.id);
    const selected = activeNodeId === node.id;
    const related = Boolean(activeNodeId && relatedIds.has(node.id) && !selected);
    const duration = nodeDurationText(node);
    const typeLabel = nodeTypeLabel(node);
    const tone = nodeTone(node);
    const actions = Array.isArray(node.actions) ? node.actions : [];
    const rowClass = [
      'ao-tl-row',
      selected ? 'is-selected' : '',
      related ? 'is-related' : '',
      node.status === 'failed' ? 'is-failed' : '',
      node.status === 'active' ? 'is-active' : ''
    ]
      .filter(Boolean)
      .join(' ');
    const cardClass = [
      'ao-tl-card',
      selected ? 'is-selected' : '',
      node.status === 'failed' ? 'is-failed' : '',
      node.status === 'active' ? 'is-active' : '',
      treeRow.depth > 0 ? 'is-nested' : ''
    ]
      .filter(Boolean)
      .join(' ');
    const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        handleSelectCard(node.id);
      }
    };
    const barClass = [
      'ao-tl-track-bar',
      node.status === 'failed' ? 'is-failed' : '',
      node.status === 'active' ? 'is-active' : ''
    ]
      .filter(Boolean)
      .join(' ');
    const dotClass = [
      'ao-tl-track-dot',
      node.status === 'failed' ? 'is-failed' : '',
      node.status === 'active' ? 'is-active' : '',
      node.status === 'waiting' ? 'is-waiting' : ''
    ]
      .filter(Boolean)
      .join(' ');
    return (
      <div
        key={node.id}
        ref={(element) => {
          cardRefs.current[node.id] = element;
        }}
        className={rowClass}
        data-node={node.id}
        data-status={node.status || 'none'}
        data-depth={treeRow.depth}
        data-testid={`timeline-node-${node.id}`}
        style={agentVars(meta, { '--tl-i': Math.min(index, 12) })}
      >
        <div
          className={cardClass}
          role="button"
          tabIndex={0}
          aria-pressed={selected}
          aria-label={`${node.title || meta.name} ${status.text || ''}`}
          onClick={() => handleSelectCard(node.id)}
          onKeyDown={onKeyDown}
        >
          <div className="ao-tl-cell-main">
            <span className="ao-tl-gutter" aria-hidden="true">
              {treeRow.trunk.map((line, lineIndex) => (
                <span
                  key={`trunk-${lineIndex}`}
                  className={`ao-tl-conn ${line ? 'ao-tl-conn--v' : 'ao-tl-conn--empty'}`}
                />
              ))}
              {treeRow.depth > 0 ? (
                <span
                  className={`ao-tl-conn ao-tl-conn--branch${treeRow.isLast ? ' is-last' : ''}`}
                />
              ) : null}
            </span>
            <span className="ao-tl-avatar" aria-hidden="true">
              {meta.icon}
            </span>
            <div className="ao-tl-copy">
              <div className="ao-tl-title-line">
                <span className="ao-tl-node-title">{node.title || meta.name}</span>
                <span className={`ao-tl-kind ao-tl-kind--${tone}`}>{typeLabel}</span>
                {status.short ? (
                  <span className={`ao-tl-badge is-${status.tone || 'wait'}`}>
                    <span className="ao-tl-badge-glyph" aria-hidden="true">
                      {statusGlyph(status.tone)}
                    </span>
                    {status.short}
                  </span>
                ) : node.type === 'user' ? (
                  <span className="ao-tl-badge is-neutral">起点</span>
                ) : null}
              </div>
              <div className="ao-tl-meta-line">
                <span className="ao-tl-who">{meta.name}</span>
                {targetMeta ? (
                  <>
                    <span className="ao-tl-arrow" aria-hidden="true">
                      →
                    </span>
                    <span className="ao-tl-who">{targetMeta.name}</span>
                  </>
                ) : null}
                <span className="ao-tl-sep" aria-hidden="true">
                  ·
                </span>
                <span className="ao-tl-time">{node.time || '—'}</span>
                {node.link ? <span className="ao-tl-link-note">{node.link}</span> : null}
              </div>
              {node.body ? <p className="ao-tl-preview">{node.body}</p> : null}
              {node.status === 'failed' && node.failReason ? (
                <p className="ao-tl-fail-line" title={node.failReason}>
                  {node.failReason}
                </p>
              ) : null}
              {node.bubble || actions.length ? (
                <div className="ao-tl-row-foot">
                  {node.bubble ? <span className="ao-tl-quote">“{node.bubble.text}”</span> : null}
                  {actions.slice(0, 2).map((action, actionIndex) => (
                    <span className="ao-tl-action-chip" key={`${node.id}-action-${actionIndex}`}>
                      <span className="ao-tl-action-icon">{action.icon || '·'}</span>
                      <span className="ao-tl-action-text">{action.text || ''}</span>
                      {action.diff ? (
                        <span className="ao-tl-action-diff">{action.diff}</span>
                      ) : null}
                    </span>
                  ))}
                  {actions.length > 2 ? (
                    <span className="ao-tl-action-more">+{actions.length - 2}</span>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
          <div className="ao-tl-cell-track" aria-hidden="true">
            <div className="ao-tl-track">
              <span className="ao-tl-track-rail" />
              {entry?.hasRange ? (
                <span
                  className={barClass}
                  style={{ left: `${entry.startPct}%`, width: `${entry.widthPct}%` }}
                />
              ) : (
                <span className={dotClass} style={{ left: `${entry?.startPct ?? 50}%` }} />
              )}
            </div>
          </div>
          <div className="ao-tl-cell-dur">
            {duration ? <span className="ao-tl-duration">{duration}</span> : null}
          </div>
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
            <div className="ao-tl-inspector-heading">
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
                    <span className="ao-tl-chat-avatar" aria-hidden="true">
                      {meta.icon}
                    </span>
                    <span className="ao-tl-chat-copy">
                      <span className="ao-tl-chat-who">
                        <strong>{meta.name}</strong>
                        <span>{node.time || ''}</span>
                      </span>
                      <span className="ao-tl-chat-body">{node.body || node.title || ''}</span>
                    </span>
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
    const duration = nodeDurationText(selectedNode);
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
          <div className="ao-tl-inspector-heading">
            <span className="ao-tl-inspector-eyebrow">EVENT</span>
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
        <div className="ao-tl-inspector-scroll">
          <div className="ao-tl-inspector-hero">
            <span className="ao-tl-avatar ao-tl-avatar--lg">{meta.icon}</span>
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
              <span className={`ao-tl-badge ao-tl-badge--wrap is-${status.tone || 'wait'}`}>
                <span className="ao-tl-badge-glyph" aria-hidden="true">
                  {statusGlyph(status.tone)}
                </span>
                {statusDetailText(status)}
              </span>
            ) : null}
            {duration && !statusDetailText(status).includes(duration) ? (
              <span className="ao-tl-badge is-neutral">{duration}</span>
            ) : null}
          </div>
          {receiptEligible ? (
            <section
              className="ao-tl-inspector-section ao-tl-receipt"
              data-testid="timeline-receipt"
            >
              <h4>回执录入</h4>
              <div className="ao-tl-receipt-actions">
                {selectedNode.status === 'waiting' ? (
                  <button
                    type="button"
                    className="ao-tl-receipt-btn is-ok"
                    data-testid="timeline-receipt-delivered"
                    disabled={Boolean(receiptBusy)}
                    aria-busy={receiptBusy === 'delivered' || undefined}
                    onClick={() => {
                      void submitReceipt('delivered');
                    }}
                  >
                    {receiptBusy === 'delivered' ? '提交中…' : '录入已送达'}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="ao-tl-receipt-btn"
                  data-testid="timeline-receipt-reply"
                  aria-expanded={receiptComposer === 'reply'}
                  disabled={Boolean(receiptBusy)}
                  onClick={() => {
                    setReceiptComposer(receiptComposer === 'reply' ? '' : 'reply');
                    setReceiptText('');
                    setReceiptError('');
                  }}
                >
                  回复
                </button>
                <button
                  type="button"
                  className="ao-tl-receipt-btn is-danger"
                  data-testid="timeline-receipt-failed"
                  aria-expanded={receiptComposer === 'failed'}
                  disabled={Boolean(receiptBusy)}
                  onClick={() => {
                    setReceiptComposer(receiptComposer === 'failed' ? '' : 'failed');
                    setReceiptText('');
                    setReceiptError('');
                  }}
                >
                  失败
                </button>
              </div>
              {receiptComposer ? (
                <form
                  className="ao-tl-receipt-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void submitReceipt(receiptComposer);
                  }}
                >
                  <label htmlFor={`${baseId}-receipt-text`}>
                    {receiptComposer === 'reply' ? '回复内容' : '失败原因'}
                  </label>
                  <textarea
                    id={`${baseId}-receipt-text`}
                    data-testid="timeline-receipt-text"
                    rows={3}
                    maxLength={4000}
                    value={receiptText}
                    disabled={Boolean(receiptBusy)}
                    placeholder={
                      receiptComposer === 'reply' ? '输入已收到的回复…' : '说明为何没有送达…'
                    }
                    onChange={(event) => {
                      setReceiptText(event.target.value);
                      if (receiptError) setReceiptError('');
                    }}
                  />
                  <div className="ao-tl-receipt-form-actions">
                    <button
                      type="submit"
                      className="ao-tl-button is-primary"
                      data-testid="timeline-receipt-submit"
                      disabled={Boolean(receiptBusy)}
                      aria-busy={receiptBusy === receiptComposer || undefined}
                    >
                      {receiptBusy === receiptComposer ? '提交中…' : '确认提交'}
                    </button>
                    <button
                      type="button"
                      className="ao-tl-button"
                      data-testid="timeline-receipt-cancel"
                      disabled={Boolean(receiptBusy)}
                      onClick={() => {
                        setReceiptComposer('');
                        setReceiptText('');
                        setReceiptError('');
                      }}
                    >
                      取消
                    </button>
                  </div>
                </form>
              ) : null}
              {receiptError ? (
                <p
                  className="ao-tl-receipt-error"
                  role="alert"
                  data-testid="timeline-receipt-error"
                >
                  {receiptError}
                </p>
              ) : null}
              <p className="ao-tl-receipt-hint">回执将写入当前会话的协作时间线</p>
            </section>
          ) : null}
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
        </div>
      </aside>
    );
  }

  const tickCount = track.ticks.length;
  return (
    <Modal
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={closeButtonRef}
      dialogClassName="ao-timeline-dialog ao-modal--lg"
      overlayClassName="ao-timeline-overlay"
      ariaBusy={panelBusy || undefined}
      closeOnEscape={!inspectorOpen}
      testId="timeline-panel"
      overlayTestId="timeline-overlay"
    >
      <div className="ao-tl-shell">
        <header className="ao-tl-topbar">
          <div className="ao-tl-brand">
            <TraceMark />
            <div className="ao-tl-brand-copy">
              <h2 id={titleId} className="ao-tl-title">
                协作时间线
              </h2>
              <div id={descriptionId} className="ao-tl-subtitle">
                <span className="ao-tl-hero-session">
                  {timeline.session?.title || '未选择会话'}
                </span>
                {timeline.session?.project ? (
                  <span className="ao-tl-chip-meta">{timeline.session.project}</span>
                ) : null}
                {timeline.session?.adapter ? (
                  <span className="ao-tl-chip-meta">{timeline.session.adapter}</span>
                ) : null}
              </div>
            </div>
          </div>
          <div className="ao-tl-stats" data-testid="timeline-summary" aria-live="polite">
            <div className="ao-tl-stat">
              <span>事件</span>
              <strong>{messageCount}</strong>
            </div>
            <div className="ao-tl-stat is-ok">
              <span>已回复</span>
              <strong>{repliedCount}</strong>
            </div>
            <div className={`ao-tl-stat${failedCount ? ' is-fail' : ''}`}>
              <span>未送达</span>
              <strong>{failedCount}</strong>
            </div>
            <div className="ao-tl-stat is-time">
              <span>总用时</span>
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
              <Icon name="search" size={14} />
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
          {runId ? (
            <div className="ao-tl-auto-refresh">
              <button
                type="button"
                role="switch"
                className={`ao-tl-switch${autoRefresh ? ' is-on' : ''}`}
                aria-checked={autoRefresh}
                aria-label="自动刷新当前运行时间线"
                data-testid="timeline-auto-refresh"
                disabled={source !== '__run__'}
                onClick={() => setAutoRefresh((value) => !value)}
              >
                <span className="ao-tl-switch-track" aria-hidden="true">
                  <span className="ao-tl-switch-thumb" />
                </span>
                <span>自动刷新</span>
              </button>
              <span
                className={`ao-tl-refresh-status is-${refreshTone}`}
                role="status"
                aria-live="polite"
                data-testid="timeline-refresh-status"
              >
                {refreshText}
              </span>
            </div>
          ) : null}
          <div className="ao-tl-toolbar-actions">
            <div className="ao-tl-export-group">
              <select
                className="ao-tl-export-format"
                aria-label="导出格式"
                data-testid="timeline-export-format"
                value={exportFormat}
                disabled={exporting || !timeline.nodes.length}
                onChange={(event) =>
                  setExportFormat(event.target.value === 'json' ? 'json' : 'markdown')
                }
              >
                <option value="markdown">MD</option>
                <option value="json">JSON</option>
              </select>
              <button
                type="button"
                className="ao-tl-button"
                data-testid="timeline-export"
                disabled={!timeline.nodes.length || busy}
                aria-busy={exporting || undefined}
                onClick={() => {
                  void handleExport();
                }}
              >
                <Icon name="download" size={14} />
                <span>{exporting ? '导出中…' : '导出'}</span>
              </button>
            </div>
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
              <Icon name="refresh" size={14} />
              <span>{loading ? '刷新中…' : '刷新'}</span>
            </button>
            <button
              type="button"
              className="ao-tl-button is-primary"
              data-testid="timeline-import"
              disabled={busy}
              aria-busy={importing || undefined}
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name="upload" size={14} />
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
              <Icon name="sparkles" size={14} />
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
              <Icon name="chat" size={14} />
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
                  {sources.map((item) => {
                    const stored = item.id !== '__run__' && item.id !== '__demo__';
                    const isRenaming = renamingId === item.id;
                    const isDeleting = deletingId === item.id;
                    const renameBusy = sessionActionBusy === `rename:${item.id}`;
                    const deleteBusy = sessionActionBusy === `delete:${item.id}`;
                    const itemError =
                      sessionActionError.id === item.id ? sessionActionError.message : '';
                    const actionsDisabled =
                      busy ||
                      Boolean(sessionActionBusy) ||
                      Boolean(renamingId) ||
                      Boolean(deletingId);
                    return (
                      <div
                        key={item.id}
                        className={`ao-tl-source-row${source === item.id ? ' is-active' : ''}`}
                      >
                        {isRenaming ? (
                          <form
                            className="ao-tl-session-edit"
                            data-testid={`timeline-rename-form-${item.id}`}
                            onSubmit={(event) => {
                              event.preventDefault();
                              void submitRename(item.id);
                            }}
                          >
                            <input
                              ref={renameInputRef}
                              type="text"
                              value={renameDraft}
                              maxLength={80}
                              aria-label="会话标题"
                              placeholder="会话标题（1–80 字）"
                              data-testid={`timeline-rename-input-${item.id}`}
                              disabled={renameBusy}
                              onChange={(event) => {
                                setRenameDraft(event.target.value);
                                if (itemError) {
                                  setSessionActionError({ id: '', message: '' });
                                }
                              }}
                            />
                            <div className="ao-tl-session-edit-actions">
                              <button
                                type="submit"
                                className="ao-tl-mini-btn is-primary"
                                data-testid={`timeline-rename-save-${item.id}`}
                                disabled={renameBusy}
                                aria-busy={renameBusy || undefined}
                              >
                                {renameBusy ? '保存中…' : '保存'}
                              </button>
                              <button
                                type="button"
                                className="ao-tl-mini-btn"
                                data-testid={`timeline-rename-cancel-${item.id}`}
                                disabled={renameBusy}
                                onClick={() => cancelRename(item.id)}
                              >
                                取消
                              </button>
                            </div>
                          </form>
                        ) : isDeleting ? (
                          <div
                            className="ao-tl-session-confirm"
                            role="group"
                            aria-label={`确认删除 ${item.label}`}
                          >
                            <span>删除「{item.label}」？</span>
                            <div className="ao-tl-session-edit-actions">
                              <button
                                ref={deleteConfirmRef}
                                type="button"
                                className="ao-tl-mini-btn is-danger"
                                data-testid={`timeline-delete-confirm-${item.id}`}
                                disabled={deleteBusy}
                                aria-busy={deleteBusy || undefined}
                                onClick={() => {
                                  void confirmDelete(item.id, item.label);
                                }}
                              >
                                {deleteBusy ? '删除中…' : '确认删除'}
                              </button>
                              <button
                                type="button"
                                className="ao-tl-mini-btn"
                                data-testid={`timeline-delete-cancel-${item.id}`}
                                disabled={deleteBusy}
                                onClick={() => cancelDelete(item.id)}
                              >
                                取消
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <button
                              ref={(element) => {
                                sourceButtonRefs.current[item.id] = element;
                              }}
                              type="button"
                              className={`ao-tl-source${source === item.id ? ' is-active' : ''}`}
                              aria-pressed={source === item.id}
                              data-testid={`timeline-source-${item.id}`}
                              disabled={(busy || Boolean(sessionActionBusy)) && source !== item.id}
                              onClick={() => {
                                if (source !== item.id) void loadSource(item.id);
                              }}
                            >
                              <span className="ao-tl-source-icon" aria-hidden="true">
                                <Icon name={item.icon} size={14} />
                              </span>
                              <span className="ao-tl-source-copy">
                                <strong>{item.label}</strong>
                                <small>{item.subtitle}</small>
                              </span>
                            </button>
                            {stored ? (
                              <div className="ao-tl-source-actions">
                                <button
                                  type="button"
                                  className="ao-tl-source-action"
                                  aria-label={`重命名会话 ${item.label}`}
                                  title="重命名会话"
                                  data-testid={`timeline-rename-${item.id}`}
                                  disabled={actionsDisabled}
                                  onClick={() => startRename(item)}
                                >
                                  <Icon name="edit" size={13} />
                                </button>
                                <button
                                  type="button"
                                  className="ao-tl-source-action"
                                  aria-label={`删除会话 ${item.label}`}
                                  title="删除会话"
                                  data-testid={`timeline-delete-${item.id}`}
                                  disabled={actionsDisabled}
                                  onClick={() => {
                                    setDeletingId(item.id);
                                    setRenamingId('');
                                    setSessionActionError({ id: '', message: '' });
                                  }}
                                >
                                  <Icon name="trash" size={13} />
                                </button>
                              </div>
                            ) : null}
                          </>
                        )}
                        {itemError && (isRenaming || isDeleting) ? (
                          <p
                            className="ao-tl-session-error"
                            role="alert"
                            data-testid={`timeline-session-error-${item.id}`}
                          >
                            {itemError}
                          </p>
                        ) : null}
                      </div>
                    );
                  })}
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
                </section>
              ) : null}
            </div>
          </aside>

          <main className="ao-tl-stage">
            <div className="ao-tl-board">
              <div className="ao-tl-board-head">
                <div className="ao-tl-head-main">
                  <span className="ao-tl-head-title">事件</span>
                  <span className="ao-tl-head-count">
                    {visibleNodes.length}/{timeline.nodes.length}
                  </span>
                </div>
                <div className="ao-tl-axis" aria-label="时间概览">
                  <div className="ao-tl-axis-ticks" aria-hidden="true">
                    {track.ticks.map((tick, index) => (
                      <span
                        key={`tick-${index}`}
                        className={`ao-tl-axis-tick${
                          tickCount === 1
                            ? ' is-mid'
                            : index === 0
                              ? ' is-start'
                              : index === tickCount - 1
                                ? ' is-end'
                                : ' is-mid'
                        }`}
                        style={{ left: `${tick.pct}%` }}
                      >
                        {tick.label}
                      </span>
                    ))}
                  </div>
                  <div className="ao-tl-ribbon" aria-label="时间概览">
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
                </div>
                <div className="ao-tl-head-dur">耗时</div>
              </div>
              <div className="ao-tl-scroll" data-testid="timeline-canvas-wrap">
                {loading && !timeline.nodes.length ? (
                  <div className="ao-tl-loading" data-testid="timeline-loading">
                    <span className="ao-tl-spinner" aria-hidden="true" />
                    正在载入时间线…
                  </div>
                ) : null}
                <div className="ao-tl-canvas" ref={contentRef} data-testid="timeline-canvas">
                  {tree.ordered.length ? (
                    tree.ordered.map((node, index) => renderRow(node, index))
                  ) : (
                    <div className="ao-tl-empty-state">
                      <span className="ao-tl-empty-star" aria-hidden="true">
                        ✦
                      </span>
                      <span className="ao-tl-empty-glyph" aria-hidden="true">
                        <TraceMark />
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
                      <p className="ao-tl-empty-poem" aria-hidden="true">
                        星辰记录过去，而我推倒重演。
                      </p>
                    </div>
                  )}
                </div>
              </div>
              <footer className="ao-tl-board-foot">
                <span className="ao-tl-legend-item">
                  <i className="ao-tl-legend-bar" aria-hidden="true" />
                  耗时区间
                </span>
                <span className="ao-tl-legend-item">
                  <i className="ao-tl-legend-dot" aria-hidden="true" />
                  即时事件
                </span>
                <span className="ao-tl-legend-item">
                  <i className="ao-tl-legend-dot is-failed" aria-hidden="true" />
                  未送达
                </span>
                <span className="ao-tl-legend-item">
                  <i className="ao-tl-legend-dot is-active" aria-hidden="true" />
                  进行中
                </span>
                <span className="ao-tl-legend-item ao-tl-legend-note">
                  缩进表示回复 / 子会话因果层级
                </span>
              </footer>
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
