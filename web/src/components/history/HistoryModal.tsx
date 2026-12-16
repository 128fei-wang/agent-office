import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode
} from 'react';
import { api } from '../../api/client';
import { errorMessage, formatTime } from '../../utils/format';
import './history.css';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'select:not([disabled])',
  'input:not([disabled])',
  'textarea:not([disabled])',
  '[href]',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

const KIND_LABELS: Record<string, string> = {
  coordinator: '协调者',
  worker: 'Worker',
  task: '任务',
  queue: '队列',
  message: '消息',
  user: '用户',
  system: '系统',
  prompt: '任务提示',
  instruction: '指令',
  diff: 'Diff',
  verification: '验证',
  handoff: 'Handoff',
  record: '记录'
};

export interface HistoryModalProps {
  open: boolean;
  runId: string;
  handoffs?: Array<Record<string, unknown>>;
  initialHandoffId?: string;
  previewLimit?: number;
  previewMaxChars?: number;
  searchLimit?: number;
  searchMaxChars?: number;
  detailMaxChars?: number;
  returnFocusTo?: HTMLElement | null;
  onClose: () => void;
}

interface HistoryRequestParams {
  handoffId?: string;
  query?: string;
  recordId?: string;
  offset?: number;
  cursor?: number;
  limit?: number;
  maxChars?: number;
}

interface HistoryRecordView {
  key: string;
  recordId: string;
  kind: string;
  label: string;
  at: string;
  offset: number;
  chars: number;
  text: string;
  truncated: boolean;
  nextOffset: number | null;
}

interface HistoryMatchView {
  key: string;
  recordId: string;
  kind: string;
  label: string;
  offset: number;
  start: number;
  end: number;
  chars: number;
  preview: string;
}

interface HistoryDetailView {
  recordId: string;
  kind: string;
  label: string;
  offset: number;
  chars: number;
  nextOffset: number | null;
  text: string;
  query: string;
}

interface HistoryState {
  mode: 'preview' | 'search';
  queryInput: string;
  activeQuery: string;
  selectedHandoffId: string;
  records: HistoryRecordView[];
  matches: HistoryMatchView[];
  total: number | null;
  cursor: number;
  nextCursor: number | null;
  loading: boolean;
  loadingMore: boolean;
  error: string;
  status: string;
  handoff: Record<string, unknown> | null;
  omittedItems: Array<Record<string, unknown>>;
  responseLimit: number | null;
  responseMaxChars: number | null;
  detail: HistoryDetailView | null;
  detailLoading: string;
}

const INITIAL_HISTORY_STATE: HistoryState = {
  mode: 'preview',
  queryInput: '',
  activeQuery: '',
  selectedHandoffId: '',
  records: [],
  matches: [],
  total: null,
  cursor: 0,
  nextCursor: null,
  loading: false,
  loadingMore: false,
  error: '',
  status: '',
  handoff: null,
  omittedItems: [],
  responseLimit: null,
  responseMaxChars: null,
  detail: null,
  detailLoading: ''
};

function createInitialState(): HistoryState {
  return { ...INITIAL_HISTORY_STATE, records: [], matches: [], omittedItems: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value: unknown): string {
  return String(value ?? '').trim();
}

function numeric(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function positiveInteger(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function cleanParams(params: HistoryRequestParams): HistoryRequestParams {
  const output: HistoryRequestParams = {};
  if (params.handoffId) output.handoffId = params.handoffId;
  if (params.query) output.query = params.query;
  if (params.recordId) output.recordId = params.recordId;
  if (params.offset !== undefined) output.offset = params.offset;
  if (params.cursor !== undefined) output.cursor = params.cursor;
  if (params.limit !== undefined) output.limit = params.limit;
  if (params.maxChars !== undefined) output.maxChars = params.maxChars;
  return output;
}

function normalizeRecord(row: Record<string, unknown>, index: number): HistoryRecordView {
  const recordId = normalizeText(row.recordId || row.id);
  const offset = Math.max(0, Math.floor(numeric(row.offset, 0)));
  const chars = Math.max(0, Math.floor(numeric(row.chars, 0)));
  const text = String(row.text ?? row.preview ?? '');
  const rawNextOffset = row.nextOffset;
  const nextOffset =
    rawNextOffset === undefined || rawNextOffset === null
      ? null
      : Math.floor(numeric(rawNextOffset, offset));
  return {
    key: `${recordId || `record-${index}`}@${offset}`,
    recordId,
    kind: normalizeText(row.kind) || 'record',
    label: normalizeText(row.label) || recordId || '历史记录',
    at: normalizeText(row.at || row.createdAt || row.updatedAt || row.timestamp),
    offset,
    chars,
    text,
    truncated: row.truncated === true,
    nextOffset: nextOffset !== null && nextOffset > offset ? nextOffset : null
  };
}

function normalizeRecords(value: unknown): HistoryRecordView[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map(normalizeRecord);
}

function normalizeMatch(row: Record<string, unknown>, index: number): HistoryMatchView {
  const recordId = normalizeText(row.recordId || row.id);
  const offset = Math.max(0, Math.floor(numeric(row.offset, 0)));
  return {
    key: `${recordId || `record-${index}`}@${offset}`,
    recordId,
    kind: normalizeText(row.kind) || 'record',
    label: normalizeText(row.label) || recordId || '历史记录',
    offset,
    start: Math.max(0, Math.floor(numeric(row.start, 0))),
    end: Math.max(0, Math.floor(numeric(row.end, 0))),
    chars: Math.max(0, Math.floor(numeric(row.chars, 0))),
    preview: String(row.preview ?? row.text ?? '')
  };
}

function normalizeMatches(value: unknown): HistoryMatchView[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map(normalizeMatch);
}

function dedupeByKey<T extends { key: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  const output: T[] = [];
  for (const row of rows) {
    if (seen.has(row.key)) continue;
    seen.add(row.key);
    output.push(row);
  }
  return output;
}

function nextCursorFrom(value: unknown, requestedCursor: number): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  const next = Math.floor(parsed);
  return next > requestedCursor ? next : null;
}

function kindLabel(kind: string): string {
  return KIND_LABELS[kind.toLowerCase()] || kind || '记录';
}

function handoffReasonLabel(value: string): string {
  if (value === 'retry') return '重试迁移';
  if (value === 'steer') return '打断重派';
  if (value === 'followup') return '续作';
  if (value === 'continue') return '继续';
  if (value.startsWith('coordinator_')) return '协调者续轮';
  return value || '上下文迁移';
}

function routeText(value: unknown): string {
  if (!isRecord(value)) return '';
  return [
    normalizeText(value.providerId || value.provider),
    normalizeText(value.model),
    normalizeText(value.effort)
  ]
    .filter(Boolean)
    .join(' / ');
}

function highlightText(text: string, query: string): ReactNode[] {
  const needle = query.trim();
  if (!needle) return [text];
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  if (!lowerNeedle) return [text];

  const nodes: ReactNode[] = [];
  let cursor = 0;
  let matchIndex = lowerText.indexOf(lowerNeedle, cursor);
  let count = 0;
  while (matchIndex >= 0 && count < 200) {
    if (matchIndex > cursor) nodes.push(text.slice(cursor, matchIndex));
    nodes.push(
      <mark key={`match-${matchIndex}-${count}`}>
        {text.slice(matchIndex, matchIndex + needle.length)}
      </mark>
    );
    cursor = matchIndex + needle.length;
    count += 1;
    matchIndex = lowerText.indexOf(lowerNeedle, cursor);
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes.length ? nodes : [text];
}

function errorText(err: unknown): string {
  return errorMessage(err);
}

export function HistoryModal({
  open,
  runId,
  handoffs = [],
  initialHandoffId = '',
  previewLimit = 8,
  previewMaxChars = 1600,
  searchLimit = 20,
  searchMaxChars = 3000,
  detailMaxChars = 2600,
  returnFocusTo,
  onClose
}: HistoryModalProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const [state, setState] = useState<HistoryState>(createInitialState);

  const dialogRef = useRef<HTMLElement>(null);
  const queryRef = useRef<HTMLInputElement>(null);
  const epochRef = useRef(0);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const returnFocusToRef = useRef<HTMLElement | null>(null);
  openRef.current = open;
  returnFocusToRef.current = returnFocusTo || null;

  const handoffOptions = useMemo(() => {
    const options: Array<{ id: string; reason: string }> = [];
    const seen = new Set<string>();
    for (const row of handoffs) {
      if (!isRecord(row)) continue;
      const id = normalizeText(row.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      options.push({ id, reason: normalizeText(row.reason) });
    }
    const initial = normalizeText(initialHandoffId);
    if (initial && !seen.has(initial)) {
      options.unshift({ id: initial, reason: '' });
    }
    return options;
  }, [handoffs, initialHandoffId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      epochRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      epochRef.current += 1;
      setState(createInitialState());
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    returnFocusRef.current =
      returnFocusToRef.current ||
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    queryRef.current?.focus();
    return () => {
      const target = returnFocusRef.current;
      if (target?.isConnected) target.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function handleDocumentKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    }
    document.addEventListener('keydown', handleDocumentKeyDown);
    window.addEventListener('keydown', handleDocumentKeyDown);
    return () => {
      document.removeEventListener('keydown', handleDocumentKeyDown);
      window.removeEventListener('keydown', handleDocumentKeyDown);
    };
  }, [open, onClose]);

  const fetchPreviewPage = useCallback(
    async (handoffId: string, cursor: number, append: boolean) => {
      if (!runId) return;
      const epoch = ++epochRef.current;
      const requestedLimit = positiveInteger(previewLimit, 8);
      const requestedMaxChars = positiveInteger(previewMaxChars, 1600);
      if (append) {
        setState((previous) => ({
          ...previous,
          loadingMore: true,
          error: '',
          status: '正在加载更多有界预览…'
        }));
      } else {
        setState({
          ...createInitialState(),
          selectedHandoffId: handoffId,
          loading: true,
          status: '正在读取有界预览…'
        });
      }

      try {
        const data = await api.getRunHistory(
          runId,
          cleanParams({
            handoffId,
            cursor,
            limit: requestedLimit,
            maxChars: requestedMaxChars
          })
        );
        if (!mountedRef.current || !openRef.current || epoch !== epochRef.current) return;
        const incoming = normalizeRecords(data.records);
        setState((previous) => {
          const records = append
            ? dedupeByKey([...previous.records, ...incoming])
            : dedupeByKey(incoming);
          const total =
            data.total === undefined ? records.length : numeric(data.total, records.length);
          const returnedCursor = Math.max(0, Math.floor(numeric(data.cursor, cursor)));
          const returnedLimit = positiveInteger(data.limit, requestedLimit);
          const returnedMaxChars = positiveInteger(data.maxChars, requestedMaxChars);
          return {
            ...previous,
            mode: 'preview',
            queryInput: previous.queryInput,
            activeQuery: '',
            selectedHandoffId: handoffId,
            records,
            matches: [],
            total,
            cursor: returnedCursor,
            nextCursor: nextCursorFrom(data.nextCursor, cursor),
            loading: false,
            loadingMore: false,
            error: '',
            status: records.length
              ? `有界预览：已显示 ${records.length} / ${total} 条 · 每页 ${returnedLimit} 条 · 单条最多 ${returnedMaxChars} 字符`
              : '读取完成，没有可预览的原始历史记录。',
            handoff:
              data.handoff !== undefined
                ? isRecord(data.handoff)
                  ? data.handoff
                  : null
                : append
                  ? previous.handoff
                  : null,
            omittedItems: Array.isArray(data.omittedItems)
              ? data.omittedItems.filter(isRecord)
              : append
                ? previous.omittedItems
                : [],
            responseLimit: returnedLimit,
            responseMaxChars: returnedMaxChars,
            detail: append ? previous.detail : null,
            detailLoading: ''
          };
        });
      } catch (err) {
        if (!mountedRef.current || !openRef.current || epoch !== epochRef.current) return;
        setState((previous) => ({
          ...previous,
          loading: false,
          loadingMore: false,
          error: errorText(err),
          status: append ? '加载更多失败，可重试。' : '预览读取失败，可重试。',
          responseLimit: positiveInteger(previewLimit, 8),
          responseMaxChars: positiveInteger(previewMaxChars, 1600)
        }));
      }
    },
    [runId, previewLimit, previewMaxChars]
  );

  useEffect(() => {
    if (!open || !runId) return;
    void fetchPreviewPage(normalizeText(initialHandoffId), 0, false);
    return () => {
      epochRef.current += 1;
    };
  }, [open, runId, initialHandoffId, fetchPreviewPage]);

  const runSearch = useCallback(
    async (query: string, handoffId: string, cursor: number, append: boolean) => {
      if (!runId) return;
      const trimmed = query.trim();
      if (!trimmed) {
        setState((previous) => ({
          ...previous,
          loading: false,
          loadingMore: false,
          error: '请输入关键词后再检索。',
          status: ''
        }));
        return;
      }
      const epoch = ++epochRef.current;
      const requestedLimit = positiveInteger(searchLimit, 20);
      const requestedMaxChars = positiveInteger(searchMaxChars, 3000);
      setState((previous) =>
        append
          ? {
              ...previous,
              loadingMore: true,
              error: '',
              status: '正在加载更多检索结果…'
            }
          : {
              ...previous,
              mode: 'search',
              activeQuery: trimmed,
              records: [],
              matches: [],
              total: null,
              cursor: 0,
              nextCursor: null,
              loading: true,
              loadingMore: false,
              error: '',
              status: '正在检索完整原始历史…',
              detail: null,
              detailLoading: '',
              responseLimit: requestedLimit,
              responseMaxChars: requestedMaxChars
            }
      );

      try {
        const data = await api.getRunHistory(
          runId,
          cleanParams({
            handoffId,
            query: trimmed,
            cursor,
            limit: requestedLimit,
            maxChars: requestedMaxChars
          })
        );
        if (!mountedRef.current || !openRef.current || epoch !== epochRef.current) return;
        const incoming = normalizeMatches(data.matches);
        setState((previous) => {
          const matches = append
            ? dedupeByKey([...previous.matches, ...incoming])
            : dedupeByKey(incoming);
          const total =
            data.total === undefined ? matches.length : numeric(data.total, matches.length);
          const returnedCursor = Math.max(0, Math.floor(numeric(data.cursor, cursor)));
          const returnedLimit = positiveInteger(data.limit, requestedLimit);
          const returnedMaxChars = positiveInteger(data.maxChars, requestedMaxChars);
          return {
            ...previous,
            mode: 'search',
            activeQuery: trimmed,
            selectedHandoffId: handoffId,
            records: [],
            matches,
            total,
            cursor: returnedCursor,
            nextCursor: nextCursorFrom(data.nextCursor, cursor),
            loading: false,
            loadingMore: false,
            error: '',
            status: matches.length
              ? `全文检索“${trimmed}”：共 ${total} 处匹配，当前显示 ${matches.length} 处 · 每页 ${returnedLimit} 条 · 单条最多 ${returnedMaxChars} 字符`
              : `检索完成，未找到匹配“${trimmed}”的结果。`,
            handoff:
              data.handoff !== undefined
                ? isRecord(data.handoff)
                  ? data.handoff
                  : null
                : append
                  ? previous.handoff
                  : previous.handoff,
            omittedItems: Array.isArray(data.omittedItems)
              ? data.omittedItems.filter(isRecord)
              : append
                ? previous.omittedItems
                : previous.omittedItems,
            responseLimit: returnedLimit,
            responseMaxChars: returnedMaxChars,
            detail: append ? previous.detail : previous.detail,
            detailLoading: ''
          };
        });
      } catch (err) {
        if (!mountedRef.current || !openRef.current || epoch !== epochRef.current) return;
        setState((previous) => ({
          ...previous,
          loading: false,
          loadingMore: false,
          error: errorText(err),
          status: append ? '加载更多失败，可重试。' : '检索失败，可重试。',
          responseLimit: positiveInteger(searchLimit, 20),
          responseMaxChars: positiveInteger(searchMaxChars, 3000)
        }));
      }
    },
    [runId, searchLimit, searchMaxChars]
  );

  async function readback(
    row: { recordId: string; offset: number; label?: string },
    append: boolean
  ) {
    if (
      !runId ||
      !row.recordId ||
      state.loading ||
      state.loadingMore ||
      Boolean(state.detailLoading)
    ) {
      return;
    }
    const epoch = ++epochRef.current;
    const key = `${row.recordId}@${row.offset}`;
    const requestedMaxChars = positiveInteger(detailMaxChars, 2600);
    setState((previous) => ({
      ...previous,
      detailLoading: key,
      error: '',
      status: `正在回读原始记录 ${row.recordId}（字符偏移 ${row.offset}）…`
    }));
    try {
      const data = await api.getRunHistory(
        runId,
        cleanParams({
          handoffId: state.selectedHandoffId,
          recordId: row.recordId,
          offset: row.offset,
          maxChars: requestedMaxChars
        })
      );
      if (!mountedRef.current || !openRef.current || epoch !== epochRef.current) return;
      const incoming = normalizeRecords(data.records);
      const record = incoming[0];
      if (!record) {
        setState((previous) => ({
          ...previous,
          detailLoading: '',
          error: `未找到对应的原始历史记录：${row.recordId}`,
          status: '回读失败。'
        }));
        return;
      }
      setState((previous) => {
        const detail: HistoryDetailView =
          append && previous.detail && previous.detail.recordId === record.recordId
            ? {
                ...previous.detail,
                kind: record.kind || previous.detail.kind,
                label: record.label || previous.detail.label,
                offset: record.offset,
                chars: record.chars || previous.detail.chars,
                nextOffset: record.nextOffset,
                text: previous.detail.text + record.text
              }
            : {
                recordId: record.recordId,
                kind: record.kind,
                label: record.label,
                offset: record.offset,
                chars: record.chars,
                nextOffset: record.nextOffset,
                text: record.text,
                query: previous.activeQuery
              };
        return {
          ...previous,
          detail,
          detailLoading: '',
          error: '',
          status: append
            ? `已继续读取 ${detail.recordId} 至字符偏移 ${detail.offset}${
                detail.nextOffset !== null ? `，下一片段 ${detail.nextOffset}` : '，已到记录末尾'
              }`
            : `已回读原始记录 ${detail.recordId} · 字符偏移 ${detail.offset}${
                detail.chars ? ` / 共 ${detail.chars} 字` : ''
              }`,
          handoff:
            data.handoff !== undefined
              ? isRecord(data.handoff)
                ? data.handoff
                : previous.handoff
              : previous.handoff,
          omittedItems: Array.isArray(data.omittedItems)
            ? data.omittedItems.filter(isRecord)
            : previous.omittedItems
        };
      });
    } catch (err) {
      if (!mountedRef.current || !openRef.current || epoch !== epochRef.current) return;
      setState((previous) => ({
        ...previous,
        detailLoading: '',
        error: errorText(err),
        status: '回读失败，可重试。'
      }));
    }
  }

  function handleSearchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.loading || state.loadingMore || state.detailLoading) return;
    const query = state.queryInput.trim();
    if (!query) {
      setState((previous) => ({
        ...previous,
        error: '请输入关键词后再检索。',
        status: ''
      }));
      queryRef.current?.focus();
      return;
    }
    void runSearch(query, state.selectedHandoffId, 0, false);
  }

  function handleLoadMore() {
    const cursor = state.nextCursor;
    if (
      cursor === null ||
      cursor <= state.cursor ||
      state.loading ||
      state.loadingMore ||
      state.detailLoading
    ) {
      return;
    }
    if (state.mode === 'search' && state.activeQuery) {
      void runSearch(state.activeQuery, state.selectedHandoffId, cursor, true);
    } else {
      void fetchPreviewPage(state.selectedHandoffId, cursor, true);
    }
  }

  function retryPrimaryRequest() {
    if (state.mode === 'search' && state.activeQuery) {
      void runSearch(state.activeQuery, state.selectedHandoffId, 0, false);
    } else {
      void fetchPreviewPage(state.selectedHandoffId, 0, false);
    }
  }

  function handleOverlayClick(event: MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget) onClose();
  }

  function handleDialogKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Tab') return;
    const root = dialogRef.current;
    if (!root) return;
    const focusable = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    if (!focusable.length) {
      event.preventDefault();
      root.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !root.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !root.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }

  if (!open || !runId) return null;

  const activeRows = state.mode === 'search' ? state.matches : state.records;
  const effectiveLimit =
    state.responseLimit ?? (state.mode === 'search' ? searchLimit : previewLimit);
  const effectiveMaxChars =
    state.responseMaxChars ?? (state.mode === 'search' ? searchMaxChars : previewMaxChars);
  const omission = isRecord(state.handoff?.omitted) ? state.handoff?.omitted : null;
  const handoffTruncated = Boolean(
    state.handoff?.truncated === true || (isRecord(omission) && omission.truncated === true)
  );
  const omittedCount = isRecord(omission) ? numeric(omission.count, 0) : 0;
  const omittedChars = isRecord(omission) ? numeric(omission.omittedChars, 0) : 0;
  const hasBoundedPreview = state.records.some((record) => record.truncated) || handoffTruncated;
  const anyBusy = state.loading || state.loadingMore || Boolean(state.detailLoading);
  const hasResults = activeRows.length > 0;
  const canShowInitialRetry = Boolean(state.error) && !hasResults && !state.loading;
  const handoffSummary = normalizeText(state.handoff?.summary || state.handoff?.handoffText);
  const handoffSourceRoute = routeText(state.handoff?.source);
  const handoffTargetRoute = routeText(state.handoff?.target);
  const budgetTokens = numeric(state.handoff?.budgetTokens, 0);
  const estimatedTokens = numeric(state.handoff?.estimatedTokens, 0);

  return (
    <div
      className="ao-history-overlay"
      data-testid="history-modal-overlay"
      onClick={handleOverlayClick}
    >
      <section
        ref={dialogRef}
        className="ao-history-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        aria-busy={anyBusy ? true : undefined}
        data-testid="history-modal"
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
      >
        <header className="ao-history-header">
          <div>
            <span className="ao-history-kicker">Portable Handoff · History</span>
            <h2 id={titleId}>历史回读与检索</h2>
            <p id={descriptionId}>读取服务端保存的原始记录与有界预览；检索命中可直接回读原片段。</p>
          </div>
          <button
            type="button"
            className="ao-history-close"
            aria-label="关闭历史回读弹窗"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="ao-history-body">
          <div className="ao-history-toolbar">
            {handoffOptions.length ? (
              <label className="ao-history-handoff-filter">
                <span>Handoff 过滤</span>
                <select
                  aria-label="Handoff 过滤"
                  value={state.selectedHandoffId}
                  disabled={state.loading || state.loadingMore || Boolean(state.detailLoading)}
                  onChange={(event) => {
                    const nextHandoffId = event.target.value;
                    void fetchPreviewPage(nextHandoffId, 0, false);
                  }}
                >
                  <option value="">不限定 Handoff</option>
                  {handoffOptions.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.id}
                      {option.reason ? ` · ${handoffReasonLabel(option.reason)}` : ''}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <form className="ao-history-search" role="search" onSubmit={handleSearchSubmit}>
              <label className="ao-history-query">
                <span>全文检索</span>
                <input
                  ref={queryRef}
                  type="search"
                  value={state.queryInput}
                  disabled={
                    (state.mode === 'search' && state.loading) ||
                    state.loadingMore ||
                    Boolean(state.detailLoading)
                  }
                  autoComplete="off"
                  aria-label="检索完整原始历史"
                  placeholder="关键词、文件名或约束，例如：handoffTokenBudget"
                  onChange={(event) =>
                    setState((previous) => ({
                      ...previous,
                      queryInput: event.target.value
                    }))
                  }
                />
              </label>
              <button
                type="submit"
                className="ao-history-search-button"
                disabled={state.loading || state.loadingMore || Boolean(state.detailLoading)}
                aria-busy={state.loading && state.mode === 'search' ? true : undefined}
              >
                {state.loading && state.mode === 'search'
                  ? '检索中…'
                  : state.error && state.activeQuery
                    ? '重试检索'
                    : '检索全文'}
              </button>
            </form>
          </div>

          <div className="ao-history-meta" aria-label="历史回读概况">
            <span className="ao-history-chip">
              {state.mode === 'search' ? '全文检索' : '有界预览'}
            </span>
            {state.total !== null ? (
              <span className="ao-history-chip">
                共 {state.total} {state.mode === 'search' ? '处匹配' : '条记录'}
              </span>
            ) : null}
            <span className="ao-history-chip">
              每页 {Math.max(1, Number(effectiveLimit) || 1)} 条 · 单条最多{' '}
              {Math.max(1, Number(effectiveMaxChars) || 1)} 字符
            </span>
            {hasBoundedPreview ? (
              <span className="ao-history-chip is-warning">有界预览 · 已截断，可回读</span>
            ) : null}
            {handoffTruncated ? (
              <span className="ao-history-chip is-warning">
                Handoff 已截断
                {omittedCount ? ` · 省略 ${omittedCount} 项` : ''}
                {omittedChars ? ` · ${omittedChars} 字` : ''}
              </span>
            ) : null}
            {state.handoff && !handoffTruncated && budgetTokens ? (
              <span className="ao-history-chip">
                预算 {estimatedTokens} / {budgetTokens} tokens
              </span>
            ) : null}
          </div>

          {state.handoff ? (
            <section
              className="ao-history-handoff"
              aria-label="Handoff 摘要"
              data-testid="history-handoff"
            >
              <div className="ao-history-handoff-head">
                <strong>Portable Handoff 摘要</strong>
                <code>{normalizeText(state.handoff.id) || '未命名 Handoff'}</code>
                {normalizeText(state.handoff.reason) ? (
                  <span className="ao-history-chip">
                    {handoffReasonLabel(normalizeText(state.handoff.reason))}
                  </span>
                ) : null}
                <span
                  className={`ao-history-chip ${handoffTruncated ? 'is-warning' : 'is-success'}`}
                >
                  {handoffTruncated ? '已截断' : '未截断'}
                </span>
              </div>
              {handoffSourceRoute || handoffTargetRoute ? (
                <p className="ao-history-route">
                  {handoffSourceRoute || '来源未记录'} → {handoffTargetRoute || '目标未记录'}
                </p>
              ) : null}
              {budgetTokens ? (
                <p className="ao-history-route">
                  预算 {estimatedTokens} / {budgetTokens} tokens
                  {state.handoff.budgetSatisfied === false ? ' · 超出预算' : ' · 预算内'}
                </p>
              ) : null}
              {handoffSummary ? (
                handoffSummary.length > 500 ? (
                  <>
                    <p className="ao-history-handoff-summary">{handoffSummary.slice(0, 500)}…</p>
                    <details className="ao-history-handoff-copy">
                      <summary>展开完整 Handoff 摘要</summary>
                      <pre>{handoffSummary}</pre>
                    </details>
                  </>
                ) : (
                  <p className="ao-history-handoff-summary">{handoffSummary}</p>
                )
              ) : (
                <p className="ao-history-handoff-summary">Handoff 未返回摘要文本。</p>
              )}
            </section>
          ) : null}

          {state.omittedItems.length ? (
            <section
              className="ao-history-omitted"
              aria-label="省略历史项"
              data-testid="history-omitted"
            >
              <div className="ao-history-omitted-head">
                <strong>省略历史项</strong>
                <span>{state.omittedItems.length} 项</span>
              </div>
              <ul>
                {state.omittedItems.slice(0, 8).map((item, index) => {
                  const section = normalizeText(
                    item.section || item.reason || item.label || 'history'
                  );
                  const omitted = Math.max(0, numeric(item.omittedChars, 0));
                  const offset = Math.max(0, numeric(item.offset, 0));
                  return (
                    <li key={`${section}-${offset}-${index}`}>
                      <strong>{section}</strong>
                      <span>
                        {omitted ? `省略 ${omitted} 字` : '已省略'}
                        {offset ? ` · 偏移 ${offset}` : ''}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {state.omittedItems.length > 8 ? (
                <p className="ao-history-more-note">
                  另有 {state.omittedItems.length - 8} 项省略，可通过检索或回读查看原始记录。
                </p>
              ) : null}
            </section>
          ) : null}

          {state.error ? (
            <div className="ao-history-error" role="alert" data-testid="history-error">
              <span>{state.error}</span>
              {canShowInitialRetry ? (
                <button type="button" onClick={retryPrimaryRequest}>
                  {state.mode === 'search' ? '重新检索' : '重试读取'}
                </button>
              ) : null}
            </div>
          ) : null}

          <p className="ao-history-status" role="status" aria-live="polite">
            {state.status || '正在准备历史回读…'}
          </p>

          {state.detail ? (
            <section
              className="ao-history-detail"
              aria-label="原始记录回读片段"
              data-testid="history-detail"
            >
              <header className="ao-history-detail-head">
                <div>
                  <span className="ao-history-kind">{kindLabel(state.detail.kind)}</span>
                  <strong>{state.detail.label}</strong>
                  <code>{state.detail.recordId}</code>
                </div>
                <span className="ao-history-offset">
                  字符偏移 {state.detail.offset}
                  {state.detail.chars ? ` / 共 ${state.detail.chars} 字` : ''}
                  {state.detail.nextOffset !== null
                    ? ` · 下一片段 ${state.detail.nextOffset}`
                    : ' · 已到末尾'}
                </span>
              </header>
              <pre className="ao-history-detail-text">
                {highlightText(state.detail.text, state.detail.query)}
              </pre>
              {state.detailLoading ? (
                <p className="ao-history-detail-loading">正在读取下一片段…</p>
              ) : null}
              {state.detail.nextOffset !== null ? (
                <button
                  type="button"
                  className="ao-history-readback-button"
                  disabled={anyBusy}
                  aria-busy={
                    state.detailLoading === `${state.detail.recordId}@${state.detail.nextOffset}`
                      ? true
                      : undefined
                  }
                  onClick={() =>
                    void readback(
                      {
                        recordId: state.detail?.recordId || '',
                        offset: state.detail?.nextOffset ?? 0,
                        label: state.detail?.label
                      },
                      true
                    )
                  }
                >
                  {state.detailLoading === `${state.detail.recordId}@${state.detail.nextOffset}`
                    ? '读取中…'
                    : '读取下一段'}
                </button>
              ) : null}
            </section>
          ) : null}

          <div className="ao-history-results" aria-live="polite">
            {state.loading || (state.loadingMore && !hasResults) ? (
              <div className="ao-history-empty">正在读取历史记录…</div>
            ) : null}

            {!state.loading && !state.loadingMore && !hasResults && !state.error ? (
              <div className="ao-history-empty">
                {state.mode === 'search'
                  ? `没有匹配“${state.activeQuery}”的原始历史记录。`
                  : '没有可预览的原始历史记录。'}
              </div>
            ) : null}

            {state.mode === 'search'
              ? state.matches.map((row) => {
                  const rowKey = `${row.recordId}@${row.offset}`;
                  const loadingThis = state.detailLoading === rowKey;
                  const isLong = row.preview.length > 500;
                  return (
                    <article
                      key={row.key}
                      className="ao-history-row"
                      data-testid="history-match"
                      data-record-id={row.recordId}
                    >
                      <header className="ao-history-row-head">
                        <span className="ao-history-kind">{kindLabel(row.kind)}</span>
                        <strong>{row.label}</strong>
                        <span className="ao-history-offset">
                          {row.recordId} · 命中偏移 {row.offset}
                          {row.chars ? ` / 共 ${row.chars} 字` : ''}
                        </span>
                        <button
                          type="button"
                          className="ao-history-readback-button"
                          disabled={anyBusy}
                          aria-busy={loadingThis ? true : undefined}
                          aria-label={`回读 ${row.label} 字符偏移 ${row.offset}`}
                          onClick={() =>
                            void readback(
                              {
                                recordId: row.recordId,
                                offset: row.offset,
                                label: row.label
                              },
                              false
                            )
                          }
                        >
                          {loadingThis ? '回读中…' : '回读片段'}
                        </button>
                      </header>
                      {isLong ? (
                        <details className="ao-history-long-preview" open>
                          <summary>匹配片段（{row.preview.length} 字符）</summary>
                          <pre>{highlightText(row.preview, state.activeQuery)}</pre>
                        </details>
                      ) : (
                        <pre className="ao-history-text">
                          {highlightText(row.preview || '（空片段）', state.activeQuery)}
                        </pre>
                      )}
                    </article>
                  );
                })
              : state.records.map((row) => {
                  const rowKey = `${row.recordId}@${row.offset}`;
                  const loadingThis = state.detailLoading === rowKey;
                  const isLong = row.text.length > 420;
                  return (
                    <article
                      key={row.key}
                      className="ao-history-row"
                      data-testid="history-record"
                      data-record-id={row.recordId}
                    >
                      <header className="ao-history-row-head">
                        <span className="ao-history-kind">{kindLabel(row.kind)}</span>
                        <strong>{row.label}</strong>
                        {row.at ? (
                          <time dateTime={row.at}>{formatTime(row.at)}</time>
                        ) : (
                          <span className="ao-history-offset">时间未返回</span>
                        )}
                        <span className="ao-history-offset">
                          {row.recordId} · 字符偏移 {row.offset}
                          {row.chars ? ` / 共 ${row.chars} 字` : ''}
                        </span>
                        {row.truncated ? (
                          <span className="ao-history-chip is-warning">有界预览</span>
                        ) : null}
                        <button
                          type="button"
                          className="ao-history-readback-button"
                          disabled={anyBusy}
                          aria-busy={loadingThis ? true : undefined}
                          aria-label={`回读 ${row.label} 字符偏移 ${row.offset}`}
                          onClick={() =>
                            void readback(
                              {
                                recordId: row.recordId,
                                offset: row.offset,
                                label: row.label
                              },
                              false
                            )
                          }
                        >
                          {loadingThis ? '回读中…' : '回读片段'}
                        </button>
                      </header>
                      {row.text ? (
                        isLong ? (
                          <>
                            <p className="ao-history-text">{row.text.slice(0, 420)}…</p>
                            <details className="ao-history-long-preview">
                              <summary>展开完整预览</summary>
                              <pre>{row.text}</pre>
                            </details>
                          </>
                        ) : (
                          <pre className="ao-history-text">{row.text}</pre>
                        )
                      ) : (
                        <p className="ao-history-empty">（空记录）</p>
                      )}
                    </article>
                  );
                })}
          </div>
        </div>

        <footer className="ao-history-actions">
          {state.nextCursor !== null ? (
            <button
              type="button"
              className="ao-history-button"
              disabled={anyBusy || state.nextCursor <= state.cursor}
              aria-busy={state.loadingMore ? true : undefined}
              onClick={handleLoadMore}
            >
              {state.loadingMore ? '加载中…' : state.error ? '重试加载更多' : '加载更多'}
            </button>
          ) : null}
          <button type="button" className="ao-history-button" onClick={onClose}>
            关闭
          </button>
        </footer>
      </section>
    </div>
  );
}
