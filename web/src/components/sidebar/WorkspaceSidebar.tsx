import { useEffect, useMemo, useRef, useState } from 'react';
import type { RunSummary } from '../../api/types';
import { api } from '../../api/client';
import type { SidebarProps } from '../contracts';
import {
  coordinatorStatusLabel,
  normalizePermissionMode,
  permissionLabel,
  statusLabel
} from '../../utils/format';
import { displayRunTitle, runStatusText, runStatusTone } from '../shell/statusMeta';
import './sidebar.css';

export interface WorkspaceSidebarProps extends SidebarProps {
  currentBridgeRunId?: string;
}

interface RunGroup {
  key: string;
  label: string;
  runs: RunSummary[];
}

interface CurrentRunResponse {
  run?: RunSummary;
  currentRunId?: string;
}

function workspaceGroupLabel(run: RunSummary): string {
  return String(run.workspaceName || '').trim() || String(run.workspaceId || '').trim() || '未分组';
}

function normalizeUnreadCount(value: unknown): number {
  if (typeof value === 'string' && !value.trim()) return 0;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return 0;
  return Math.floor(numeric);
}

function formatVersion(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const body = trimmed.toLowerCase().startsWith('v') ? trimmed.slice(1) : trimmed;
  return body ? `v${body}` : '';
}

function readWindowVersion(): string {
  if (typeof window === 'undefined') return '';
  const host = window as Window & { AGENT_OFFICE_VERSION?: unknown };
  return formatVersion(host.AGENT_OFFICE_VERSION);
}

function searchableRun(run: RunSummary): string {
  return [
    run.objective ?? '',
    run.id ?? '',
    run.workspaceName ?? '',
    run.workspaceId ?? '',
    workspaceGroupLabel(run),
    run.coordinatorAgent ?? '',
    run.status ?? '',
    statusLabel(run.status),
    run.coordinatorStatus ?? '',
    coordinatorStatusLabel(run.coordinatorStatus)
  ]
    .join(' ')
    .toLowerCase();
}

export function WorkspaceSidebar(props: WorkspaceSidebarProps) {
  const {
    runs,
    selectedRunId,
    loading,
    onSelectRun,
    onNewRun,
    mobileOpen,
    onCloseMobile,
    currentBridgeRunId
  } = props;
  const [query, setQuery] = useState('');
  const [bridgeRun, setBridgeRun] = useState<RunSummary | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const inputRef = useRef<HTMLInputElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const runsRef = useRef(runs);
  const bridgeRunRef = useRef<RunSummary | null>(null);
  const currentRunRequestRef = useRef(0);
  runsRef.current = runs;

  const filteredRuns = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return runs;
    return runs.filter((run) => searchableRun(run).includes(needle));
  }, [query, runs]);

  const groups = useMemo<RunGroup[]>(() => {
    const byKey = new Map<string, RunGroup>();
    const ordered: RunGroup[] = [];
    for (const run of filteredRuns) {
      const label = workspaceGroupLabel(run);
      let group = byKey.get(label);
      if (!group) {
        group = { key: label, label, runs: [] };
        byKey.set(label, group);
        ordered.push(group);
      }
      group.runs.push(run);
    }
    return ordered;
  }, [filteredRuns]);

  useEffect(() => {
    if (currentBridgeRunId !== undefined) return;
    const getCurrentRun = api?.getCurrentRun;
    if (typeof getCurrentRun !== 'function') {
      if (bridgeRunRef.current !== null) {
        bridgeRunRef.current = null;
        setBridgeRun(null);
      }
      return;
    }
    const requestId = currentRunRequestRef.current + 1;
    currentRunRequestRef.current = requestId;
    let active = true;

    void Promise.resolve()
      .then(() => getCurrentRun())
      .then((raw) => {
        if (!active || requestId !== currentRunRequestRef.current) return;
        const data =
          raw && typeof raw === 'object' ? (raw as CurrentRunResponse) : ({} as CurrentRunResponse);
        const responseRun =
          data.run && typeof data.run.id === 'string' && data.run.id.trim() ? data.run : null;
        const currentId = typeof data.currentRunId === 'string' ? data.currentRunId.trim() : '';
        const matchedRun = currentId
          ? (runsRef.current.find((run) => run.id === currentId) ?? null)
          : null;
        const next = responseRun || matchedRun || (currentId ? { id: currentId } : null);
        const previous = bridgeRunRef.current;
        if (
          previous?.id === next?.id &&
          previous?.status === next?.status &&
          previous?.objective === next?.objective &&
          previous?.coordinatorStatus === next?.coordinatorStatus &&
          previous?.workspaceName === next?.workspaceName
        ) {
          return;
        }
        bridgeRunRef.current = next;
        setBridgeRun(next);
      })
      .catch(() => {
        if (!active || requestId !== currentRunRequestRef.current) return;
        if (bridgeRunRef.current !== null) {
          bridgeRunRef.current = null;
          setBridgeRun(null);
        }
      });

    return () => {
      active = false;
    };
  }, [currentBridgeRunId, runs.length, selectedRunId]);

  useEffect(() => {
    if (!mobileOpen) return;
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => {
      closeButtonRef.current?.focus();
    }, 0);

    function focusableElements(): HTMLElement[] {
      const root = asideRef.current;
      if (!root) return [];
      return Array.from(
        root.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((node) => !node.hidden && node.getAttribute('aria-hidden') !== 'true');
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseMobile();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusableElements();
      if (!items.length) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey) {
        if (active === first || !asideRef.current?.contains(active)) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last || !asideRef.current?.contains(active)) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [mobileOpen, onCloseMobile]);

  function clearSearch() {
    setQuery('');
    inputRef.current?.focus();
  }

  function handleSelectRun(runId: string) {
    onSelectRun(runId);
    onCloseMobile();
  }

  function toggleGroup(groupKey: string) {
    setCollapsedGroups((previous) => {
      const next = new Set(previous);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  }

  const displayedBridgeRun =
    currentBridgeRunId !== undefined
      ? currentBridgeRunId.trim()
        ? runs.find((run) => run.id === currentBridgeRunId) ||
          (bridgeRun?.id === currentBridgeRunId ? bridgeRun : null) || {
            id: currentBridgeRunId
          }
        : null
      : bridgeRun;
  const currentId = String(displayedBridgeRun?.id || '').trim();
  const currentSelected = Boolean(currentId && currentId === selectedRunId);
  const currentExists = Boolean(currentId && runs.some((run) => run.id === currentId));
  const canSwitchCurrent = Boolean(currentId && !currentSelected && currentExists);
  const currentTitle = displayedBridgeRun ? displayRunTitle(displayedBridgeRun) : '当前 bridge Run';
  const currentStatus = displayedBridgeRun ? runStatusText(displayedBridgeRun) : '';
  const currentTone = runStatusTone(displayedBridgeRun || null);
  const version = readWindowVersion();
  const hasQuery = Boolean(query.trim());
  const sidebarClass = `ao-sidebar${mobileOpen ? ' is-mobile-open' : ''}`;

  return (
    <>
      {mobileOpen ? (
        <button
          className="ao-sidebar-backdrop"
          type="button"
          aria-label="关闭导航遮罩"
          title="关闭导航"
          onClick={onCloseMobile}
        />
      ) : null}

      <aside
        ref={asideRef}
        className={sidebarClass}
        data-testid="workspace-sidebar"
        aria-label="运行导航"
        aria-modal={mobileOpen ? true : undefined}
        aria-busy={loading}
      >
        <div className="ao-sidebar-header">
          <div className="ao-sidebar-brand">
            <span className="ao-sidebar-mark" aria-hidden="true">
              AO
            </span>
            <div className="ao-sidebar-brand-copy">
              <strong>Agent Office</strong>
              <span>工作区</span>
            </div>
          </div>
          {mobileOpen ? (
            <button
              ref={closeButtonRef}
              className="ao-sidebar-close"
              type="button"
              aria-label="关闭导航"
              title="关闭导航"
              onClick={onCloseMobile}
            >
              <span aria-hidden="true">×</span>
            </button>
          ) : null}
        </div>

        <button
          className="ao-sidebar-new"
          type="button"
          onClick={onNewRun}
          aria-label="新建运行"
          title="新建运行"
        >
          <span className="ao-sidebar-new-icon" aria-hidden="true">
            ＋
          </span>
          <span>新建运行</span>
        </button>

        {displayedBridgeRun && currentId ? (
          <div className="ao-sidebar-current" data-testid="sidebar-current-run">
            <button
              className="ao-sidebar-current-button"
              type="button"
              data-current-run-id={currentId}
              data-current-selected={currentSelected ? 'true' : 'false'}
              aria-current={currentSelected ? 'true' : undefined}
              disabled={!canSwitchCurrent}
              title={
                canSwitchCurrent
                  ? `切换到 ${currentTitle}（${currentId}）`
                  : currentSelected
                    ? '当前已选中此 bridge Run'
                    : '此 bridge Run 不在当前列表中'
              }
              onClick={() => {
                if (canSwitchCurrent) handleSelectRun(currentId);
              }}
            >
              <span className={`ao-run-dot is-${currentTone}`} aria-hidden="true" />
              <span className="ao-sidebar-current-copy">
                <span className="ao-sidebar-current-kicker">
                  当前 bridge Run{currentSelected ? ' · 已选中' : ''}
                </span>
                <span className="ao-sidebar-current-title">{currentTitle}</span>
                <span className="ao-sidebar-current-meta">
                  <code>{currentId}</code>
                  {currentStatus ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{currentStatus}</span>
                    </>
                  ) : null}
                </span>
              </span>
              {canSwitchCurrent ? (
                <span className="ao-sidebar-current-action" aria-hidden="true">
                  切换
                </span>
              ) : null}
            </button>
          </div>
        ) : null}

        <div className="ao-sidebar-search">
          <span className="ao-sidebar-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !mobileOpen && query) {
                event.preventDefault();
                setQuery('');
              }
            }}
            aria-label="搜索运行"
            placeholder="目标、ID、协调者或状态"
            autoComplete="off"
            spellCheck={false}
          />
          {query ? (
            <button
              className="ao-sidebar-search-clear"
              type="button"
              aria-label="清除搜索"
              title="清除搜索"
              onClick={clearSearch}
            >
              <span aria-hidden="true">×</span>
            </button>
          ) : null}
        </div>

        <div className="ao-sidebar-section-head">
          <span>运行</span>
          <span className="ao-sidebar-run-count" aria-live="polite">
            {query.trim() ? `${filteredRuns.length} / ${runs.length}` : runs.length}
          </span>
        </div>

        <div className="ao-sidebar-body">
          {loading ? (
            <div className="ao-sidebar-loading" role="status" aria-live="polite">
              <span className="ao-sidebar-spinner" aria-hidden="true" />
              <span>正在加载运行…</span>
            </div>
          ) : null}

          {loading && runs.length === 0 ? (
            <div className="ao-sidebar-skeleton" data-testid="sidebar-skeleton" aria-hidden="true">
              {[0, 1, 2].map((item) => (
                <div className="ao-sidebar-skeleton-row" key={item}>
                  <span className="ao-sidebar-skeleton-dot" />
                  <span className="ao-sidebar-skeleton-copy">
                    <span className="ao-sidebar-skeleton-line" />
                    <span className="ao-sidebar-skeleton-line is-short" />
                  </span>
                </div>
              ))}
            </div>
          ) : filteredRuns.length > 0 ? (
            <div className="ao-run-groups">
              {groups.map((group, groupIndex) => {
                const collapsed = !hasQuery && collapsedGroups.has(group.key);
                const listId = `ao-sidebar-group-list-${groupIndex}`;
                return (
                  <section
                    className="ao-sidebar-group"
                    data-testid="sidebar-group"
                    data-group-key={group.key}
                    key={group.key}
                  >
                    <button
                      className="ao-sidebar-group-toggle"
                      type="button"
                      aria-expanded={!collapsed}
                      aria-controls={listId}
                      title={collapsed ? `展开 ${group.label}` : `收起 ${group.label}`}
                      onClick={() => toggleGroup(group.key)}
                    >
                      <span
                        className={`ao-sidebar-group-chevron${collapsed ? ' is-collapsed' : ''}`}
                        aria-hidden="true"
                      >
                        ›
                      </span>
                      <span className="ao-sidebar-group-name">{group.label}</span>
                      <span className="ao-sidebar-group-count">{group.runs.length}</span>
                    </button>

                    {!collapsed ? (
                      <ul
                        className="ao-run-list"
                        id={listId}
                        aria-label={`${group.label} 运行列表`}
                      >
                        {group.runs.map((run) => {
                          const selected = run.id === selectedRunId;
                          const tone = runStatusTone(run);
                          const title = displayRunTitle(run);
                          const runStatus = run.status
                            ? statusLabel(run.status)
                            : coordinatorStatusLabel(run.coordinatorStatus);
                          const permissionMode = normalizePermissionMode(run.permissionMode);
                          const permission = permissionLabel(run.permissionMode);
                          const unread = normalizeUnreadCount(run.unreadCount);

                          return (
                            <li className="ao-run-list-item" key={run.id}>
                              <button
                                className={`ao-run-item${selected ? ' is-selected' : ''}`}
                                type="button"
                                data-run-id={run.id}
                                data-selected={selected ? 'true' : 'false'}
                                aria-current={selected ? 'true' : undefined}
                                onClick={() => handleSelectRun(run.id)}
                                title={`${title}\n${run.id} · ${runStatus} · ${permission}`}
                              >
                                <span className={`ao-run-dot is-${tone}`} aria-hidden="true" />
                                <span className="ao-run-copy">
                                  <span className="ao-run-objective">{title}</span>
                                  <span className="ao-run-subtitle">
                                    <code className="ao-run-id">{run.id}</code>
                                    <span className="ao-run-separator" aria-hidden="true">
                                      ·
                                    </span>
                                    <span className={`ao-run-status is-${tone}`}>{runStatus}</span>
                                    <span className="ao-run-separator" aria-hidden="true">
                                      ·
                                    </span>
                                    <span
                                      className={`ao-run-permission${
                                        permissionMode === 'full' ? ' is-full' : ''
                                      }`}
                                    >
                                      {permission}
                                    </span>
                                  </span>
                                </span>
                                {unread > 0 ? (
                                  <span
                                    className="ao-run-unread"
                                    data-testid="sidebar-unread-badge"
                                    aria-label={`${unread} 条未读`}
                                    title={`${unread} 条未读`}
                                  >
                                    {unread > 99 ? '99+' : unread}
                                  </span>
                                ) : null}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                  </section>
                );
              })}
            </div>
          ) : runs.length === 0 ? (
            <div className="ao-sidebar-empty">
              <p className="ao-sidebar-empty-title">还没有运行</p>
              <p className="ao-sidebar-empty-copy">
                写下一个目标，协调者与 Worker 的执行过程会出现在工作区中。
              </p>
              <button className="ao-sidebar-empty-action" type="button" onClick={onNewRun}>
                新建运行
              </button>
            </div>
          ) : (
            <div className="ao-sidebar-empty">
              <p className="ao-sidebar-empty-title">没有匹配的运行</p>
              <p className="ao-sidebar-empty-copy">换个关键词，或创建一个新的运行。</p>
              <div className="ao-sidebar-empty-actions">
                <button className="ao-sidebar-secondary" type="button" onClick={clearSearch}>
                  显示全部运行
                </button>
                <button className="ao-sidebar-empty-action" type="button" onClick={onNewRun}>
                  新建运行
                </button>
              </div>
            </div>
          )}
        </div>

        {version ? (
          <footer className="ao-sidebar-footer">
            <span data-testid="sidebar-version">{version}</span>
          </footer>
        ) : null}
      </aside>
    </>
  );
}
