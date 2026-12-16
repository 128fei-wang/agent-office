import { useEffect, useMemo, useRef, useState } from 'react';
import type { RunSummary } from '../../api/types';
import type { SidebarProps } from '../contracts';
import {
  coordinatorStatusLabel,
  normalizePermissionMode,
  permissionLabel,
  statusLabel
} from '../../utils/format';
import { displayRunTitle, runStatusTone } from '../shell/statusMeta';
import './sidebar.css';

function searchableRun(run: RunSummary): string {
  return [
    run.objective ?? '',
    run.id ?? '',
    run.coordinatorAgent ?? '',
    run.status ?? '',
    statusLabel(run.status),
    run.coordinatorStatus ?? '',
    coordinatorStatusLabel(run.coordinatorStatus)
  ]
    .join(' ')
    .toLowerCase();
}

export function WorkspaceSidebar(props: SidebarProps) {
  const { runs, selectedRunId, loading, onSelectRun, onNewRun, mobileOpen, onCloseMobile } = props;
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const filteredRuns = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return runs;
    return runs.filter((run) => searchableRun(run).includes(needle));
  }, [query, runs]);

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
            <ul className="ao-run-list" aria-label="运行列表">
              {filteredRuns.map((run) => {
                const selected = run.id === selectedRunId;
                const tone = runStatusTone(run);
                const title = displayRunTitle(run);
                const runStatus = run.status
                  ? statusLabel(run.status)
                  : coordinatorStatusLabel(run.coordinatorStatus);
                const permissionMode = normalizePermissionMode(run.permissionMode);
                const permission = permissionLabel(run.permissionMode);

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
                    </button>
                  </li>
                );
              })}
            </ul>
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
      </aside>
    </>
  );
}
