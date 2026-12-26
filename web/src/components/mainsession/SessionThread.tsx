import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentEvent, AgentSessionSummary } from '../../api/types';
import { MarkdownMessage } from '../stream/MarkdownMessage';
import {
  MAX_STORED_EVENTS,
  MAX_VISIBLE_EVENTS,
  buildThreadItems,
  extractPermissionEntries,
  formatActionError,
  formatCost,
  formatDuration,
  formatJsonValue,
  formatPermissionDecision,
  formatToolInputSummary,
  mergeEvents,
  normalizeText,
  sanitizeEventMessage,
  toolResultContent,
  truncateToolResult,
  type PermissionEntry,
  type ToolThreadItem
} from './sessionUtils';

const NEAR_BOTTOM_THRESHOLD_PX = 48;

const STREAM_BOUNDARY_TYPES = new Set([
  'user_message',
  'assistant_text',
  'tool_use',
  'tool_result',
  'permission_request',
  'turn_complete',
  'error'
]);

export type PermissionDecision = 'allow' | 'allow_always' | 'deny';

export interface SessionThreadProps {
  session: AgentSessionSummary;
  events: AgentEvent[];
  loading: boolean;
  error: string;
  localPermissionDecisions: Record<string, string>;
  onRetry: () => void;
  onRespondPermission: (
    requestId: string,
    decision: PermissionDecision,
    scope?: string
  ) => Promise<void>;
}

interface PermissionCardProps {
  entry: PermissionEntry;
  localDecision?: string;
  onRespond: (requestId: string, decision: PermissionDecision, scope?: string) => Promise<void>;
}

interface ToolResultBlockProps {
  event: AgentEvent;
}

function scalarText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function ToolResultBlock({ event }: ToolResultBlockProps) {
  const fullContent = toolResultContent(event.content);
  const displayContent = fullContent || '（无输出）';
  const preview = truncateToolResult(displayContent);
  const [expanded, setExpanded] = useState(false);
  const isError = event.isError === true;

  return (
    <div
      className={`ao-main-session-result${isError ? ' is-error' : ''}`}
      data-testid={`main-event-tool-result-${event.seq}`}
    >
      <div className="ao-main-session-result__head">
        <span>{isError ? '工具执行出错' : '工具结果'}</span>
        {preview.truncated ? (
          <button
            type="button"
            className="ao-main-session-inline-button"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? '收起结果' : '展开完整结果'}
          </button>
        ) : null}
      </div>
      <pre className="ao-main-session-result__content" tabIndex={0}>
        {expanded || !preview.truncated ? displayContent : preview.text}
      </pre>
    </div>
  );
}

function PermissionCard({ entry, localDecision, onRespond }: PermissionCardProps) {
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const [busyDecision, setBusyDecision] = useState<PermissionDecision | null>(null);
  const [lastDecision, setLastDecision] = useState<PermissionDecision | null>(null);
  const [localError, setLocalError] = useState('');
  const rawScopes = Array.isArray(entry.request.allowedScopes)
    ? (entry.request.allowedScopes as unknown[]).map((item) => scalarText(item)).filter(Boolean)
    : null;
  const persistentScopes = rawScopes
    ? rawScopes.filter((scope) => scope === 'session' || scope === 'project' || scope === 'user')
    : null;
  const initialScope = rawScopes
    ? rawScopes.includes('session')
      ? 'session'
      : rawScopes.find((scope) => scope !== 'once') || 'once'
    : '';
  const [scope, setScope] = useState(initialScope);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const requestId = entry.requestId;
  const resolvedDecision = entry.resolved?.decision || localDecision || '';
  const toolName = normalizeText(entry.request.toolName ?? entry.request.name) || '工具操作';

  if (resolvedDecision) {
    const resolvedScope = scalarText(entry.resolved?.event?.scope);
    const scopeNote =
      resolvedScope === 'session'
        ? '（本会话）'
        : resolvedScope === 'project'
          ? '（本项目）'
          : resolvedScope === 'user'
            ? '（全局）'
            : '';
    return (
      <div
        className="ao-main-session-permission-resolved"
        data-testid={`permission-card-${requestId}`}
        data-resolved="true"
        data-decision={resolvedDecision}
      >
        <span className="ao-main-session-decision-badge">
          {formatPermissionDecision(resolvedDecision)}
          {scopeNote}
        </span>
        <span>{toolName} 的审批已处理</span>
      </div>
    );
  }

  const description =
    sanitizeEventMessage(entry.request.description) || 'Agent 请求执行以下操作，请确认是否允许。';
  const inputSummary = formatToolInputSummary(toolName, entry.request.input);
  const inputJson = formatJsonValue(entry.request.input ?? {});
  const risk = scalarText(entry.request.risk);
  const riskLabel =
    risk === 'high' ? '高风险' : risk === 'medium' ? '中风险' : risk === 'low' ? '低风险' : '';
  const resourceLabel = scalarText(entry.request.resourceLabel);
  const canPersist = !rawScopes || (persistentScopes !== null && persistentScopes.length > 0);

  async function submit(decision: PermissionDecision): Promise<void> {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusyDecision(decision);
    setLastDecision(decision);
    setLocalError('');
    const chosenScope =
      decision === 'allow_always' && rawScopes && scope && scope !== 'once' ? scope : undefined;
    try {
      await onRespond(requestId, decision, chosenScope);
    } catch (err: unknown) {
      if (mountedRef.current) {
        setLocalError(formatActionError(err, '审批提交失败，请重试'));
      }
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setBusyDecision(null);
    }
  }

  const anyBusy = busyDecision !== null;

  return (
    <section
      className="ao-main-session-permission"
      role="group"
      aria-label={`需要你确认：${toolName}`}
      aria-busy={anyBusy || undefined}
      data-testid={`permission-card-${requestId}`}
    >
      <div className="ao-main-session-permission__head">
        <div>
          <span className="ao-main-session-eyebrow">需要你确认</span>
          <h3>{toolName}</h3>
        </div>
        <span className="ao-main-session-permission__status">等待审批</span>
      </div>
      {riskLabel || resourceLabel ? (
        <div className="ao-main-session-permission__meta">
          {riskLabel ? (
            <span
              className="ao-main-session-permission__risk"
              data-risk={risk}
              data-testid={`permission-risk-${requestId}`}
            >
              {riskLabel}
            </span>
          ) : null}
          {resourceLabel ? <code title={resourceLabel}>{resourceLabel}</code> : null}
        </div>
      ) : null}
      <p className="ao-main-session-permission__description">{description}</p>
      {inputSummary ? (
        <code className="ao-main-session-permission__summary">{inputSummary}</code>
      ) : null}
      <details className="ao-main-session-details">
        <summary>查看输入 JSON</summary>
        <pre tabIndex={0}>{inputJson}</pre>
      </details>
      {localError ? (
        <div
          className="ao-main-session-inline-error"
          role="alert"
          data-testid={`permission-error-${requestId}`}
        >
          <span>{localError}</span>
          {lastDecision ? (
            <button
              type="button"
              className="ao-main-session-inline-button"
              disabled={anyBusy}
              data-testid={`permission-retry-${requestId}`}
              onClick={() => void submit(lastDecision)}
            >
              重试
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="ao-main-session-permission__actions">
        <button
          type="button"
          className="ao-main-session-button is-primary"
          disabled={anyBusy}
          aria-busy={busyDecision === 'allow' || undefined}
          data-testid={`permission-allow-${requestId}`}
          onClick={() => void submit('allow')}
        >
          {busyDecision === 'allow' ? '提交中…' : '允许'}
        </button>
        {persistentScopes && persistentScopes.length > 0 ? (
          <select
            className="ao-main-session-permission__scope"
            aria-label="始终允许范围"
            disabled={anyBusy}
            data-testid={`permission-scope-${requestId}`}
            value={scope}
            onChange={(event) => setScope(event.target.value)}
          >
            {persistentScopes.map((item) => (
              <option key={item} value={item}>
                {item === 'session' ? '本会话' : item === 'project' ? '本项目' : '全局'}
              </option>
            ))}
          </select>
        ) : null}
        <button
          type="button"
          className="ao-main-session-button"
          disabled={anyBusy || !canPersist}
          aria-busy={busyDecision === 'allow_always' || undefined}
          title={canPersist ? undefined : '高风险操作只能允许一次'}
          data-testid={`permission-allow-always-${requestId}`}
          onClick={() => void submit('allow_always')}
        >
          {busyDecision === 'allow_always' ? '提交中…' : canPersist ? '始终允许' : '仅允许一次'}
        </button>
        <button
          type="button"
          className="ao-main-session-button is-danger"
          disabled={anyBusy}
          aria-busy={busyDecision === 'deny' || undefined}
          data-testid={`permission-deny-${requestId}`}
          onClick={() => void submit('deny')}
        >
          {busyDecision === 'deny' ? '提交中…' : '拒绝'}
        </button>
      </div>
    </section>
  );
}

function ToolCard({ item }: { item: ToolThreadItem }) {
  const toolName = normalizeText(item.event.name) || '未知工具';
  const summary = formatToolInputSummary(toolName, item.event.input);
  const inputJson = formatJsonValue(item.event.input ?? {});

  return (
    <article className="ao-main-session-tool" data-testid={`main-event-tool-${item.event.seq}`}>
      <header className="ao-main-session-tool__head">
        <span className="ao-main-session-tool__kind">工具</span>
        <strong>{toolName}</strong>
        {summary ? <code title={summary}>{summary}</code> : null}
      </header>
      <details className="ao-main-session-details">
        <summary>查看输入 JSON</summary>
        <pre tabIndex={0}>{inputJson}</pre>
      </details>
      {item.result ? <ToolResultBlock event={item.result} /> : null}
    </article>
  );
}

function UserMessageEvent({ event }: { event: AgentEvent }) {
  const text = typeof event.text === 'string' ? event.text : formatJsonValue(event.text);
  const queued = event.queued === true;
  return (
    <article
      className="ao-main-session-message ao-main-session-message--user"
      data-testid={`main-event-user-${event.seq}`}
    >
      <div className="ao-main-session-message__bubble">
        {queued ? <span className="ao-main-session-message__queued">已排队</span> : null}
        <p>{text || '（空消息）'}</p>
      </div>
    </article>
  );
}

function AssistantMessageEvent({ event }: { event: AgentEvent }) {
  const text = typeof event.text === 'string' ? event.text : formatJsonValue(event.text);
  return (
    <article
      className="ao-main-session-message ao-main-session-message--assistant"
      data-testid={`main-event-assistant-${event.seq}`}
    >
      <span className="ao-main-session-message__author">主 Agent</span>
      <div className="ao-main-session-message__bubble">
        <MarkdownMessage text={text || '（空响应）'} className="ao-main-session-markdown" />
      </div>
    </article>
  );
}

function TurnCompleteEvent({ event }: { event: AgentEvent }) {
  const duration = formatDuration(event.durationMs);
  const cost = formatCost(event.costUsd);
  const isError = event.isError === true;
  return (
    <div
      className={`ao-main-session-complete${isError ? ' is-error' : ''}`}
      data-testid={`main-event-complete-${event.seq}`}
    >
      <span className="ao-main-session-complete__line" aria-hidden="true" />
      <span>本轮完成</span>
      {duration ? <span>{duration}</span> : null}
      {cost ? <span>{cost}</span> : null}
      {isError ? <strong>出错</strong> : null}
      <span className="ao-main-session-complete__line" aria-hidden="true" />
    </div>
  );
}

function ErrorEvent({ event }: { event: AgentEvent }) {
  const message = sanitizeEventMessage(event.message) || 'Agent 返回了未知错误。';
  const code = scalarText(event.code);
  return (
    <article
      className="ao-main-session-error-card"
      role="alert"
      data-testid={`main-event-error-${event.seq}`}
    >
      <strong>会话出错</strong>
      <p>{message}</p>
      {code ? <code>错误码：{code}</code> : null}
      <span>可重试，或在进程退出时从顶部恢复会话；若持续失败，请停止后重新创建。</span>
    </article>
  );
}

function ExitedEvent({ event, session }: { event: AgentEvent; session: AgentSessionSummary }) {
  const code = scalarText(event.code);
  const signal = scalarText(event.signal);
  const canResume = session.status === 'exited' || session.status === 'failed';
  const detail = [code ? `退出码 ${code}` : '', signal ? `信号 ${signal}` : '']
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="ao-main-session-exited" data-testid={`main-event-exited-${event.seq}`}>
      <strong>Agent 进程已退出</strong>
      {detail ? <span>{detail}</span> : null}
      {canResume ? <span>可在顶部点击「恢复会话」继续。</span> : null}
    </div>
  );
}

export function SessionThread({
  session,
  events,
  loading,
  error,
  localPermissionDecisions,
  onRetry,
  onRespondPermission
}: SessionThreadProps) {
  const scrollRef = useRef<HTMLElement>(null);
  const nearBottomRef = useRef(true);
  const orderedEvents = useMemo(() => mergeEvents([], events, MAX_STORED_EVENTS), [events]);
  const permissionEntries = useMemo(() => extractPermissionEntries(orderedEvents), [orderedEvents]);
  const permissionById = useMemo(
    () => new Map(permissionEntries.map((entry) => [entry.requestId, entry])),
    [permissionEntries]
  );
  const nonDeltaEvents = useMemo(
    () => orderedEvents.filter((event) => event.type !== 'assistant_delta'),
    [orderedEvents]
  );
  const streamingText = useMemo(() => {
    let boundary = -1;
    for (const event of orderedEvents) {
      if (STREAM_BOUNDARY_TYPES.has(event.type)) boundary = Math.max(boundary, event.seq);
    }
    let text = '';
    for (const event of orderedEvents) {
      if (event.type === 'assistant_delta' && event.seq > boundary) {
        text += typeof event.text === 'string' ? event.text : '';
      }
    }
    return text;
  }, [orderedEvents]);
  const recentEvents = useMemo(() => nonDeltaEvents.slice(-MAX_VISIBLE_EVENTS), [nonDeltaEvents]);
  const hiddenCount = Math.max(0, nonDeltaEvents.length - MAX_VISIBLE_EVENTS);
  const renderedEvents = useMemo(() => {
    const pinnedPendingRequests = permissionEntries
      .filter((entry) => !entry.resolved && !localPermissionDecisions[entry.requestId])
      .map((entry) => entry.request)
      .filter((event) => !recentEvents.some((recent) => recent.seq === event.seq));
    return pinnedPendingRequests.length
      ? mergeEvents(recentEvents, pinnedPendingRequests, MAX_STORED_EVENTS)
      : recentEvents;
  }, [localPermissionDecisions, permissionEntries, recentEvents]);
  const threadItems = useMemo(() => buildThreadItems(renderedEvents), [renderedEvents]);
  const lastSeq = orderedEvents.length ? orderedEvents[orderedEvents.length - 1].seq : 0;

  useEffect(() => {
    nearBottomRef.current = true;
  }, [session.id]);

  useEffect(() => {
    if (!nearBottomRef.current) return;
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [session.id, lastSeq, orderedEvents.length]);

  function handleScroll(): void {
    const node = scrollRef.current;
    if (!node) return;
    const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
    nearBottomRef.current = distance < NEAR_BOTTOM_THRESHOLD_PX;
  }

  const showEmptyState = !loading && !error && renderedEvents.length === 0;
  const starting = session.status === 'starting';

  return (
    <section
      ref={scrollRef}
      className="ao-main-session-thread"
      data-testid="main-session-thread"
      role="log"
      aria-live="polite"
      aria-relevant="additions text"
      aria-label={`${session.title || session.agentName || '主会话'}事件线程`}
      aria-busy={loading || undefined}
      tabIndex={0}
      onScroll={handleScroll}
    >
      {error ? (
        <div
          className="ao-main-session-thread-error"
          role="alert"
          data-testid="main-session-thread-error"
        >
          <span>{error}</span>
          <button
            type="button"
            className="ao-main-session-inline-button"
            data-testid="main-session-thread-retry"
            onClick={onRetry}
          >
            重试
          </button>
        </div>
      ) : null}

      {hiddenCount > 0 ? (
        <div className="ao-main-session-fold-note" role="status">
          仅显示最近 {MAX_VISIBLE_EVENTS} 条事件，较早的 {hiddenCount} 条已折叠
        </div>
      ) : null}

      {loading && orderedEvents.length === 0 ? (
        <div className="ao-main-session-thread-loading" role="status">
          正在加载会话事件…
        </div>
      ) : null}

      {showEmptyState ? (
        <div className="ao-main-session-thread-empty">
          <strong>{starting ? '正在启动 Agent 会话…' : '开始主会话'}</strong>
          <p>向主 Agent 描述你的目标，它会直接修改代码、运行测试，也可以帮你派 Worker。</p>
          <p className="ao-main-session-tagline" aria-hidden="true">
            星辰记录过去，而我推倒重演。
          </p>
        </div>
      ) : null}

      {threadItems.map((item) => {
        if (item.kind === 'tool') {
          return <ToolCard key={item.key} item={item} />;
        }

        const event = item.event;
        switch (event.type) {
          case 'user_message':
            return <UserMessageEvent key={item.key} event={event} />;
          case 'assistant_text':
            return <AssistantMessageEvent key={item.key} event={event} />;
          case 'permission_request': {
            const requestId = normalizeText(event.requestId);
            const entry =
              permissionById.get(requestId) ||
              ({
                requestId,
                request: event,
                seq: event.seq
              } satisfies PermissionEntry);
            return (
              <PermissionCard
                key={item.key}
                entry={entry}
                localDecision={localPermissionDecisions[requestId]}
                onRespond={onRespondPermission}
              />
            );
          }
          case 'tool_result':
            return (
              <article key={item.key} className="ao-main-session-tool is-standalone">
                <ToolResultBlock event={event} />
              </article>
            );
          case 'turn_complete':
            return <TurnCompleteEvent key={item.key} event={event} />;
          case 'error':
            return <ErrorEvent key={item.key} event={event} />;
          case 'exited':
            return <ExitedEvent key={item.key} event={event} session={session} />;
          default:
            return null;
        }
      })}

      {streamingText ? (
        <article
          className="ao-main-session-message ao-main-session-message--assistant is-streaming"
          data-testid="main-event-streaming"
          aria-live="polite"
        >
          <span className="ao-main-session-message__author">主 Agent · 生成中…</span>
          <div className="ao-main-session-message__bubble">
            <MarkdownMessage text={streamingText} className="ao-main-session-markdown" />
            <span className="ao-main-session-streaming-cursor" aria-hidden="true" />
          </div>
        </article>
      ) : null}

      <div className="ao-main-session-thread-end" aria-hidden="true" />
    </section>
  );
}
