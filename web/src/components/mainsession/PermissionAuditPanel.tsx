import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Modal } from '../modal/Modal';
import type { PermissionAuditEntry, PermissionAuditFilter } from './permissionPanelsUtils';
import {
  filterAuditEntries,
  formatPermissionTime,
  normalizeAuditEntries,
  permissionDecisionLabel,
  permissionEventLabel,
  permissionRiskLabel,
  permissionScopeLabel
} from './permissionPanelsUtils';
import './permissionPanels.css';

type AuditCursor = string | number;

interface PermissionAuditApi {
  getAgentSessionAudit(
    sessionId: string,
    params: { limit: number; cursor?: AuditCursor }
  ): Promise<unknown>;
}

interface AuditPage {
  ok: boolean;
  entries: PermissionAuditEntry[];
  nextCursor: AuditCursor | null;
  chainValid: boolean | null;
  brokenAt: string;
}

const permissionAuditApi = api as unknown as PermissionAuditApi;

const FILTERS: ReadonlyArray<{ value: PermissionAuditFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'allow', label: '允许' },
  { value: 'deny', label: '拒绝' },
  { value: 'auto_allow', label: '自动放行' },
  { value: 'rules', label: '规则' }
];

export interface PermissionAuditPanelProps {
  sessionId: string;
  open: boolean;
  onClose: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeCursor(value: unknown): AuditCursor | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || null;
  }
  return null;
}

function cursorKey(cursor: AuditCursor | null): string {
  if (cursor === null) return '';
  return `${typeof cursor}:${String(cursor)}`;
}

function safeNextCursor(
  next: AuditCursor | null,
  requested: AuditCursor | null
): AuditCursor | null {
  if (next === null) return null;
  if (cursorKey(next) === cursorKey(requested)) return null;
  return next;
}

function readAuditPage(value: unknown): AuditPage {
  const record: Record<string, unknown> = isRecord(value) ? value : {};
  const chainValid = typeof record.chainValid === 'boolean' ? record.chainValid : null;
  const rawBrokenAt = record.brokenAt;
  const brokenAt =
    rawBrokenAt === undefined || rawBrokenAt === null || rawBrokenAt === ''
      ? ''
      : String(rawBrokenAt);

  return {
    ok: record.ok !== false,
    entries: normalizeAuditEntries(value),
    nextCursor: normalizeCursor(record.nextCursor),
    chainValid,
    brokenAt
  };
}

export function PermissionAuditPanel({
  sessionId,
  open,
  onClose
}: PermissionAuditPanelProps): JSX.Element | null {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const sessionIdRef = useRef(sessionId);
  const requestSequenceRef = useRef(0);
  const loadMoreLockRef = useRef(false);
  const nextCursorRef = useRef<AuditCursor | null>(null);

  const [entries, setEntries] = useState<PermissionAuditEntry[]>([]);
  const [filter, setFilter] = useState<PermissionAuditFilter>('all');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [nextCursor, setNextCursor] = useState<AuditCursor | null>(null);
  const [chainValid, setChainValid] = useState<boolean | null>(null);
  const [brokenAt, setBrokenAt] = useState('');

  openRef.current = open;
  sessionIdRef.current = sessionId;
  nextCursorRef.current = nextCursor;

  const isLiveRequest = useCallback((token: number, targetSessionId: string): boolean => {
    return (
      mountedRef.current &&
      openRef.current &&
      sessionIdRef.current === targetSessionId &&
      requestSequenceRef.current === token
    );
  }, []);

  const loadFirst = useCallback(
    async (targetSessionId: string): Promise<void> => {
      const token = ++requestSequenceRef.current;
      loadMoreLockRef.current = false;
      nextCursorRef.current = null;

      setEntries([]);
      setFilter('all');
      setLoading(true);
      setLoadingMore(false);
      setHasLoaded(false);
      setLoadError('');
      setNextCursor(null);
      setChainValid(null);
      setBrokenAt('');

      try {
        if (!targetSessionId) throw new Error('missing session id');
        const response = await permissionAuditApi.getAgentSessionAudit(targetSessionId, {
          limit: 50
        });
        if (!isLiveRequest(token, targetSessionId)) return;

        const page = readAuditPage(response);
        if (!page.ok) throw new Error('audit request failed');

        setEntries(page.entries);
        setHasLoaded(true);
        nextCursorRef.current = page.nextCursor;
        setNextCursor(page.nextCursor);
        setChainValid(page.chainValid);
        setBrokenAt(page.brokenAt);
      } catch {
        if (!isLiveRequest(token, targetSessionId)) return;
        setEntries([]);
        setHasLoaded(false);
        setLoadError('审计加载失败，请重试');
      } finally {
        if (isLiveRequest(token, targetSessionId)) setLoading(false);
      }
    },
    [isLiveRequest]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSequenceRef.current += 1;
      loadMoreLockRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadFirst(sessionId);
    return () => {
      requestSequenceRef.current += 1;
      loadMoreLockRef.current = false;
    };
  }, [loadFirst, open, sessionId]);

  const loadMore = useCallback(
    async (cursorOverride?: AuditCursor): Promise<void> => {
      if (!openRef.current || loadMoreLockRef.current) return;

      const cursor = cursorOverride ?? nextCursorRef.current;
      if (cursor === null) return;

      const targetSessionId = sessionIdRef.current;
      if (!targetSessionId) return;

      const token = ++requestSequenceRef.current;
      loadMoreLockRef.current = true;
      setLoadingMore(true);
      setLoadError('');

      try {
        const response = await permissionAuditApi.getAgentSessionAudit(targetSessionId, {
          limit: 50,
          cursor
        });
        if (!isLiveRequest(token, targetSessionId)) return;

        const page = readAuditPage(response);
        if (!page.ok) throw new Error('audit page request failed');

        setEntries((current) => normalizeAuditEntries([...current, ...page.entries]));
        const guardedNextCursor = safeNextCursor(page.nextCursor, cursor);
        nextCursorRef.current = guardedNextCursor;
        setNextCursor(guardedNextCursor);
        setChainValid((current) => {
          if (page.chainValid === false) return false;
          if (current === false) return false;
          return page.chainValid === null ? current : page.chainValid;
        });
        if (page.chainValid === false) setBrokenAt(page.brokenAt);
      } catch {
        if (!isLiveRequest(token, targetSessionId)) return;
        setLoadError('审计加载失败，请重试');
      } finally {
        if (isLiveRequest(token, targetSessionId)) {
          loadMoreLockRef.current = false;
          setLoadingMore(false);
        }
      }
    },
    [isLiveRequest]
  );

  const visibleEntries = useMemo(() => filterAuditEntries(entries, filter), [entries, filter]);
  const latestAuditId = entries[0]?.auditId || '';
  const hasHashFields = entries.some((entry) => Boolean(entry.prevHash || entry.hash));

  function handleClose(): void {
    requestSequenceRef.current += 1;
    loadMoreLockRef.current = false;
    setLoading(false);
    setLoadingMore(false);
    onClose();
  }

  function handleRetry(): void {
    if (loading || loadingMore) return;
    if (hasLoaded && nextCursorRef.current !== null) {
      void loadMore(nextCursorRef.current);
      return;
    }
    void loadFirst(sessionIdRef.current);
  }

  if (!open) return null;

  return (
    <Modal
      open
      onClose={handleClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={closeButtonRef}
      ariaBusy={loading || loadingMore}
      dialogClassName="ao-modal--xl ao-permission-audit-dialog"
      testId="permission-audit-panel"
    >
      <div className="ao-permission-panel">
        <header className="ao-permission-header">
          <div className="ao-permission-header__copy">
            <span className="ao-permission-eyebrow">权限可观测</span>
            <h2 id={titleId}>权限审计</h2>
            <p id={descriptionId}>按时间倒序查看审批请求、决定、规则变更与运行时调整。</p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="ao-permission-button is-quiet"
            aria-label="关闭权限审计面板"
            title="关闭权限审计面板"
            data-testid="permission-audit-close"
            onClick={handleClose}
          >
            关闭
          </button>
        </header>

        <div className="ao-permission-body">
          {hasLoaded ? (
            <div
              className={`ao-permission-audit-status${chainValid === false ? ' is-invalid' : ''}`}
              role={chainValid === false ? 'alert' : 'status'}
              data-testid="permission-audit-chain-status"
            >
              <span>已加载 {entries.length} 条</span>
              <span>
                最新 auditId：<code>{latestAuditId || '暂无'}</code>
              </span>
              {chainValid === false ? (
                <strong>
                  审计链异常，仍可查看原文
                  {brokenAt ? `（断点 ${brokenAt}）` : ''}
                </strong>
              ) : chainValid === true ? (
                <span>链状态：服务端校验通过</span>
              ) : hasHashFields ? (
                <span>链状态：未提供校验结果</span>
              ) : null}
            </div>
          ) : null}

          <div className="ao-permission-audit-filterbar">
            <div className="ao-permission-audit-filters" role="group" aria-label="筛选权限审计">
              {FILTERS.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  className={`ao-permission-filter${filter === item.value ? ' is-active' : ''}`}
                  aria-pressed={filter === item.value}
                  disabled={loading}
                  data-testid={`permission-audit-filter-${item.value}`}
                  onClick={() => setFilter(item.value)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <div
              className="ao-permission-loading"
              role="status"
              aria-busy="true"
              data-testid="permission-audit-loading"
            >
              <span className="ao-permission-spinner" aria-hidden="true" />
              <span>正在加载权限审计…</span>
            </div>
          ) : null}

          {!loading && loadError && !hasLoaded ? (
            <div className="ao-permission-state" role="alert" data-testid="permission-audit-error">
              <div>
                <strong>权限审计加载失败</strong>
                <p>{loadError}</p>
                <button
                  type="button"
                  className="ao-permission-button is-primary"
                  data-testid="permission-audit-retry"
                  onClick={handleRetry}
                >
                  重试
                </button>
              </div>
            </div>
          ) : null}

          {hasLoaded && loadError ? (
            <div
              className="ao-permission-error-banner"
              role="alert"
              data-testid="permission-audit-error"
            >
              <span>{loadError}</span>
              <button
                type="button"
                className="ao-permission-button"
                data-testid="permission-audit-retry"
                onClick={handleRetry}
              >
                重试
              </button>
            </div>
          ) : null}

          {!loading && hasLoaded ? (
            visibleEntries.length === 0 ? (
              <div
                className="ao-permission-state"
                role="status"
                data-testid="permission-audit-empty"
              >
                <div>
                  <strong>{entries.length === 0 ? '暂无权限审计' : '当前筛选暂无审计记录'}</strong>
                  <p>
                    {entries.length === 0
                      ? '审批请求、决定和规则变更会按时间记录在这里。'
                      : '切换筛选条件查看其他记录。'}
                  </p>
                </div>
              </div>
            ) : (
              <ol className="ao-permission-audit-list" data-testid="permission-audit-list">
                {visibleEntries.map((entry) => (
                  <li
                    key={entry.auditId}
                    className="ao-permission-audit-entry"
                    data-testid={`permission-audit-entry-${entry.auditId}`}
                    data-event={entry.event || 'unknown'}
                    data-decision={entry.decision || 'none'}
                    data-risk={entry.risk || 'unknown'}
                  >
                    <div className="ao-permission-audit-entry__head">
                      <span className="ao-permission-audit-event">
                        {permissionEventLabel(entry.event)}
                      </span>
                      {entry.decision ? (
                        <span className="ao-permission-badge">
                          {permissionDecisionLabel(entry.decision)}
                        </span>
                      ) : null}
                      {entry.risk ? (
                        <span className="ao-permission-badge" data-risk={entry.risk}>
                          {permissionRiskLabel(entry.risk)}
                        </span>
                      ) : null}
                      <time className="ao-permission-audit-time" dateTime={entry.ts || undefined}>
                        {formatPermissionTime(entry.ts)}
                      </time>
                    </div>

                    <dl className="ao-permission-audit-entry__meta">
                      <div>
                        <dt>工具</dt>
                        <dd>
                          <code className="ao-permission-mono">{entry.toolKey || '未提供'}</code>
                        </dd>
                      </div>
                      <div>
                        <dt>决定</dt>
                        <dd>{permissionDecisionLabel(entry.decision)}</dd>
                      </div>
                      <div>
                        <dt>风险</dt>
                        <dd>{permissionRiskLabel(entry.risk)}</dd>
                      </div>
                      <div>
                        <dt>作用域</dt>
                        <dd>{permissionScopeLabel(entry.scope)}</dd>
                      </div>
                      <div>
                        <dt>请求 ID</dt>
                        <dd>
                          <code className="ao-permission-mono">{entry.requestId || '未提供'}</code>
                        </dd>
                      </div>
                      {entry.ruleId ? (
                        <div>
                          <dt>规则 ID</dt>
                          <dd>
                            <code className="ao-permission-mono">{entry.ruleId}</code>
                          </dd>
                        </div>
                      ) : null}
                      {entry.model ? (
                        <div>
                          <dt>模型</dt>
                          <dd>{entry.model}</dd>
                        </div>
                      ) : null}
                      {entry.permissionMode ? (
                        <div>
                          <dt>权限模式</dt>
                          <dd>{entry.permissionMode}</dd>
                        </div>
                      ) : null}
                      {entry.effort ? (
                        <div>
                          <dt>Effort</dt>
                          <dd>{entry.effort}</dd>
                        </div>
                      ) : null}
                      {entry.applyAt ? (
                        <div>
                          <dt>生效时机</dt>
                          <dd>{entry.applyAt}</dd>
                        </div>
                      ) : null}
                    </dl>

                    <div className="ao-permission-resource">
                      <span className="ao-permission-resource__label">资源摘要</span>
                      <p className="ao-permission-resource__text">
                        {entry.resourcePreview || entry.resourceHash || '未提供资源摘要'}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            )
          ) : null}

          {hasLoaded && nextCursor !== null ? (
            <div className="ao-permission-load-more">
              <button
                type="button"
                className="ao-permission-button"
                disabled={loadingMore || Boolean(loadError)}
                aria-busy={loadingMore || undefined}
                data-testid="permission-audit-load-more"
                onClick={() => void loadMore()}
              >
                {loadingMore ? <span className="ao-permission-spinner" aria-hidden="true" /> : null}
                <span>{loadingMore ? '加载中…' : '加载更多'}</span>
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
