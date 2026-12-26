import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent as ReactFocusEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent
} from 'react';
import type { AgentSessionSummary } from '../../api/types';
import {
  formatRelativeOrLocalTime,
  formatSessionAgentMeta,
  formatSessionStatus,
  formatSessionTitle,
  formatWorkspaceName,
  normalizeSessionStatus,
  normalizeText
} from './sessionUtils';
import {
  filterSessions,
  groupSessionsByWorkspace,
  isSessionArchived,
  type SessionWorkspaceGroup
} from './sessionListUtils';
import './sessionList.css';

const MAX_SESSION_TITLE_LENGTH = 120;

type ArchiveActionKind = 'archive' | 'unarchive';

export interface MainSessionListProps {
  sessions: AgentSessionSummary[];
  selectedId: string;
  loading?: boolean;
  error?: string | null;
  renameBusyId?: string | null;
  renameErrorById?: Record<string, string>;
  archiveBusyIds?: string[];
  archiveErrorById?: Record<string, string>;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onArchive: (id: string) => void;
  onUnarchive: (id: string) => void;
  onRetryLoad?: () => void;
}

interface PendingArchiveAction {
  kind: ArchiveActionKind;
  sawBusy: boolean;
}

function statusTone(status: string): string {
  const normalized = normalizeSessionStatus(status);
  if (normalized === 'running' || normalized === 'starting') return 'active';
  if (normalized === 'waiting_permission') return 'warning';
  if (normalized === 'failed') return 'danger';
  if (normalized === 'exited' || normalized === 'stopped') return 'muted';
  return 'neutral';
}

function attentionLabel(session: AgentSessionSummary, archived: boolean): string {
  if (archived) return '';
  const normalized = normalizeSessionStatus(session.status);
  if (normalized === 'waiting_permission') return '待审批';
  if (normalized === 'failed') return '失败';
  return '';
}

function attentionTone(session: AgentSessionSummary): string {
  return normalizeSessionStatus(session.status) === 'failed' ? 'danger' : 'warning';
}

function MoreIcon(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.25" cy="8" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="12.75" cy="8" r="1.25" />
    </svg>
  );
}

function ClearIcon(): JSX.Element {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M3 3l6 6M9 3L3 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

export function MainSessionList({
  sessions,
  selectedId,
  loading = false,
  error = null,
  renameBusyId = null,
  renameErrorById = {},
  archiveBusyIds = [],
  archiveErrorById = {},
  onSelect,
  onRename,
  onArchive,
  onUnarchive,
  onRetryLoad
}: MainSessionListProps): JSX.Element {
  const baseId = useId();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const menuTriggerRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const menuRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const pendingRenameRef = useRef<{ id: string; title: string } | null>(null);
  const sawRenameBusyRef = useRef(false);
  const pendingArchiveRef = useRef<Map<string, PendingArchiveAction>>(new Map());
  const retryBusyRef = useRef(false);
  const sawRetryLoadingRef = useRef(false);
  const retryBaselineErrorRef = useRef('');

  const [query, setQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [openMenuId, setOpenMenuId] = useState('');
  const [editingId, setEditingId] = useState('');
  const [draftTitle, setDraftTitle] = useState('');
  const [validationError, setValidationError] = useState('');
  const [renameErrorSuppressed, setRenameErrorSuppressed] = useState(false);
  const [localRenameBusyId, setLocalRenameBusyId] = useState('');
  const [localArchiveBusyIds, setLocalArchiveBusyIds] = useState<Set<string>>(() => new Set());
  const [localRetryBusy, setLocalRetryBusy] = useState(false);

  const visibleSessions = useMemo(
    () => filterSessions(sessions, { query, showArchived }),
    [query, sessions, showArchived]
  );
  const groups = useMemo(() => groupSessionsByWorkspace(visibleSessions), [visibleSessions]);
  const externalArchiveBusyIds = useMemo(() => new Set(archiveBusyIds), [archiveBusyIds]);
  const normalizedError = normalizeText(error);

  useEffect(() => {
    if (!editingId) return;
    const input = renameInputRef.current;
    if (!input || input.disabled) return;
    input.focus();
    input.select();
  }, [editingId]);

  useEffect(() => {
    if (!openMenuId) return;
    const menu = menuRefs.current.get(openMenuId);
    const firstItem = menu?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    firstItem?.focus();
  }, [openMenuId]);

  useEffect(() => {
    if (!openMenuId) return;
    function handleOutsideMouseDown(event: MouseEvent): void {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (menuRefs.current.get(openMenuId)?.contains(target)) return;
      if (menuTriggerRefs.current.get(openMenuId)?.contains(target)) return;
      setOpenMenuId('');
    }
    function handleMenuEscape(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      const currentId = openMenuId;
      setOpenMenuId('');
      menuTriggerRefs.current.get(currentId)?.focus();
    }
    document.addEventListener('mousedown', handleOutsideMouseDown);
    document.addEventListener('keydown', handleMenuEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideMouseDown);
      document.removeEventListener('keydown', handleMenuEscape);
    };
  }, [openMenuId]);

  useEffect(() => {
    const visibleIds = new Set(visibleSessions.map((session) => session.id));
    if (openMenuId && !visibleIds.has(openMenuId)) {
      setOpenMenuId('');
    }
    if (
      editingId &&
      !visibleIds.has(editingId) &&
      renameBusyId !== editingId &&
      localRenameBusyId !== editingId
    ) {
      pendingRenameRef.current = null;
      sawRenameBusyRef.current = false;
      setEditingId('');
      setDraftTitle('');
      setValidationError('');
    }
  }, [editingId, localRenameBusyId, openMenuId, renameBusyId, visibleSessions]);

  useEffect(() => {
    const pending = pendingRenameRef.current;
    if (!pending) return;
    if (renameBusyId === pending.id) {
      sawRenameBusyRef.current = true;
      return;
    }

    const errorMessage = normalizeText(renameErrorById[pending.id]);
    const session = sessions.find((candidate) => candidate.id === pending.id);
    if (errorMessage) {
      pendingRenameRef.current = null;
      sawRenameBusyRef.current = false;
      setLocalRenameBusyId((current) => (current === pending.id ? '' : current));
      setRenameErrorSuppressed(false);
      return;
    }

    if (session && normalizeText(session.title) === pending.title) {
      pendingRenameRef.current = null;
      sawRenameBusyRef.current = false;
      setLocalRenameBusyId((current) => (current === pending.id ? '' : current));
      if (editingId === pending.id) {
        setEditingId('');
        setDraftTitle('');
        setValidationError('');
        setRenameErrorSuppressed(false);
        menuTriggerRefs.current.get(pending.id)?.focus();
      }
      return;
    }

    if (sawRenameBusyRef.current) {
      sawRenameBusyRef.current = false;
      setLocalRenameBusyId((current) => (current === pending.id ? '' : current));
    }
  }, [editingId, renameBusyId, renameErrorById, sessions]);

  useEffect(() => {
    if (pendingArchiveRef.current.size === 0) return;
    const idsToClear: string[] = [];
    const idsToCloseMenu: string[] = [];
    const busySet = new Set(archiveBusyIds);

    for (const [id, pending] of Array.from(pendingArchiveRef.current.entries())) {
      if (busySet.has(id)) {
        pending.sawBusy = true;
        continue;
      }

      const errorMessage = normalizeText(archiveErrorById[id]);
      if (errorMessage) {
        pendingArchiveRef.current.delete(id);
        idsToClear.push(id);
        idsToCloseMenu.push(id);
        continue;
      }

      const session = sessions.find((candidate) => candidate.id === id);
      const achieved = session
        ? pending.kind === 'archive'
          ? isSessionArchived(session)
          : !isSessionArchived(session)
        : true;
      if (achieved) {
        pendingArchiveRef.current.delete(id);
        idsToClear.push(id);
        idsToCloseMenu.push(id);
        continue;
      }

      if (pending.sawBusy) {
        pending.sawBusy = false;
        idsToClear.push(id);
      }
    }

    if (idsToClear.length > 0) {
      setLocalArchiveBusyIds((current) => {
        const next = new Set(current);
        let changed = false;
        for (const id of idsToClear) {
          if (next.delete(id)) changed = true;
        }
        return changed ? next : current;
      });
    }
    if (idsToCloseMenu.length > 0) {
      setOpenMenuId((current) => (current && idsToCloseMenu.includes(current) ? '' : current));
    }
  }, [archiveBusyIds, archiveErrorById, sessions]);

  useEffect(() => {
    if (!localRetryBusy) return;
    if (loading) {
      sawRetryLoadingRef.current = true;
      return;
    }
    if (sawRetryLoadingRef.current || normalizedError !== retryBaselineErrorRef.current) {
      sawRetryLoadingRef.current = false;
      retryBusyRef.current = false;
      setLocalRetryBusy(false);
    }
  }, [loading, localRetryBusy, normalizedError]);

  function archiveBusyFor(id: string): boolean {
    return localArchiveBusyIds.has(id) || externalArchiveBusyIds.has(id);
  }

  function renameBusyFor(id: string): boolean {
    return localRenameBusyId === id || renameBusyId === id;
  }

  function clearSearch(): void {
    setQuery('');
    setOpenMenuId('');
    searchInputRef.current?.focus();
  }

  function handleQueryChange(event: ChangeEvent<HTMLInputElement>): void {
    setQuery(event.target.value);
    setOpenMenuId('');
  }

  function toggleArchivedView(): void {
    setShowArchived((current) => !current);
    setOpenMenuId('');
  }

  function cancelRename(restoreFocus = false): void {
    const currentId = editingId;
    if (!currentId || renameBusyFor(currentId)) return;
    pendingRenameRef.current = null;
    sawRenameBusyRef.current = false;
    setEditingId('');
    setDraftTitle('');
    setValidationError('');
    setRenameErrorSuppressed(false);
    if (restoreFocus) menuTriggerRefs.current.get(currentId)?.focus();
  }

  function beginRename(session: AgentSessionSummary): void {
    if (renameBusyId) return;
    const currentTitle = normalizeText(session.title) || formatSessionTitle(session);
    setOpenMenuId('');
    setEditingId(session.id);
    setDraftTitle(currentTitle);
    setValidationError('');
    setRenameErrorSuppressed(false);
    pendingRenameRef.current = null;
    sawRenameBusyRef.current = false;
  }

  function submitRename(): void {
    if (!editingId) return;
    if (renameBusyFor(editingId) || pendingRenameRef.current?.id === editingId) return;

    const title = normalizeText(draftTitle);
    if (!title) {
      setValidationError('标题不能为空');
      return;
    }
    if (Array.from(title).length > MAX_SESSION_TITLE_LENGTH) {
      setValidationError(`标题不能超过 ${MAX_SESSION_TITLE_LENGTH} 个字符`);
      return;
    }

    const session = sessions.find((candidate) => candidate.id === editingId);
    if (session && normalizeText(session.title) === title) {
      cancelRename(false);
      return;
    }

    const targetId = editingId;
    pendingRenameRef.current = { id: targetId, title };
    sawRenameBusyRef.current = renameBusyId === targetId;
    setValidationError('');
    setRenameErrorSuppressed(false);
    setLocalRenameBusyId(targetId);
    try {
      onRename(targetId, title);
    } catch {
      pendingRenameRef.current = null;
      sawRenameBusyRef.current = false;
      setLocalRenameBusyId('');
      setValidationError('改名失败，请重试');
    }
  }

  function handleRenameSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    submitRename();
  }

  function handleRenameKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelRename(true);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.nativeEvent.isComposing) submitRename();
    }
  }

  function handleRenameBlur(event: ReactFocusEvent<HTMLFormElement>): void {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) return;
    if (editingId && renameBusyFor(editingId)) return;
    cancelRename(false);
  }

  function handleRenameDraftChange(event: ChangeEvent<HTMLInputElement>): void {
    setDraftTitle(event.target.value);
    setValidationError('');
    setRenameErrorSuppressed(true);
  }

  function keepRenameInputFocus(event: ReactMouseEvent<HTMLButtonElement>): void {
    event.preventDefault();
  }

  function archiveActionKindFor(session: AgentSessionSummary): ArchiveActionKind {
    return (
      pendingArchiveRef.current.get(session.id)?.kind ||
      (isSessionArchived(session) ? 'unarchive' : 'archive')
    );
  }

  function requestArchiveAction(session: AgentSessionSummary, kind: ArchiveActionKind): void {
    const id = session.id;
    if (archiveBusyFor(id) || pendingArchiveRef.current.has(id) || renameBusyFor(id)) return;

    pendingArchiveRef.current.set(id, { kind, sawBusy: externalArchiveBusyIds.has(id) });
    setLocalArchiveBusyIds((current) => {
      const next = new Set(current);
      next.add(id);
      return next;
    });
    try {
      if (kind === 'archive') onArchive(id);
      else onUnarchive(id);
    } catch {
      pendingArchiveRef.current.delete(id);
      setLocalArchiveBusyIds((current) => {
        const next = new Set(current);
        next.delete(id);
        return next;
      });
    }
  }

  function openRenameFromMenu(session: AgentSessionSummary): void {
    if (archiveBusyFor(session.id) || renameBusyFor(session.id)) return;
    beginRename(session);
  }

  function toggleMenu(sessionId: string): void {
    if (archiveBusyFor(sessionId) || renameBusyFor(sessionId)) return;
    if (openMenuId === sessionId) {
      setOpenMenuId('');
      return;
    }
    if (editingId && !renameBusyFor(editingId)) cancelRename(false);
    setOpenMenuId(sessionId);
  }

  function closeMenuAndRestoreFocus(sessionId: string): void {
    setOpenMenuId('');
    menuTriggerRefs.current.get(sessionId)?.focus();
  }

  function focusMenuEdge(sessionId: string, edge: 'first' | 'last'): void {
    const menu = menuRefs.current.get(sessionId);
    const items = menu
      ? Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'))
      : [];
    if (!items.length) return;
    (edge === 'first' ? items[0] : items[items.length - 1])?.focus();
  }

  function focusRelativeMenuItem(
    sessionId: string,
    current: HTMLButtonElement,
    step: 1 | -1
  ): void {
    const menu = menuRefs.current.get(sessionId);
    const items = menu
      ? Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'))
      : [];
    if (!items.length) return;
    const currentIndex = items.indexOf(current);
    if (currentIndex < 0) return;
    const nextIndex = (currentIndex + step + items.length) % items.length;
    items[nextIndex]?.focus();
  }

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>, sessionId: string): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMenuAndRestoreFocus(sessionId);
      return;
    }
    if (event.key === 'Tab') {
      setOpenMenuId('');
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      focusMenuEdge(sessionId, 'first');
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      focusMenuEdge(sessionId, 'last');
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (event.target instanceof HTMLButtonElement) {
      focusRelativeMenuItem(sessionId, event.target, event.key === 'ArrowDown' ? 1 : -1);
    } else {
      focusMenuEdge(sessionId, event.key === 'ArrowDown' ? 'first' : 'last');
    }
  }

  function handleMenuTriggerKeyDown(
    event: ReactKeyboardEvent<HTMLButtonElement>,
    sessionId: string
  ): void {
    if (event.key === 'Escape' && openMenuId === sessionId) {
      event.preventDefault();
      event.stopPropagation();
      setOpenMenuId('');
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (openMenuId === sessionId) focusMenuEdge(sessionId, 'first');
      else setOpenMenuId(sessionId);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (openMenuId === sessionId) focusMenuEdge(sessionId, 'last');
      else setOpenMenuId(sessionId);
    }
  }

  function handleSelect(sessionId: string): void {
    if (editingId && editingId !== sessionId && !renameBusyFor(editingId)) {
      cancelRename(false);
    }
    setOpenMenuId('');
    onSelect(sessionId);
  }

  function handleRetryLoad(): void {
    if (!onRetryLoad || loading || retryBusyRef.current) return;
    retryBusyRef.current = true;
    sawRetryLoadingRef.current = false;
    retryBaselineErrorRef.current = normalizedError;
    setLocalRetryBusy(true);
    try {
      onRetryLoad();
    } catch {
      retryBusyRef.current = false;
      setLocalRetryBusy(false);
    }
  }

  function renderEmptyState(): JSX.Element {
    const trimmedQuery = normalizeText(query);
    let title = '还没有会话';
    let description = '在右侧创建工作区会话后，会显示在这里。';
    let showClear = false;

    if (trimmedQuery) {
      title = '无匹配结果';
      description = showArchived
        ? '已归档会话中没有匹配项，试试其他关键词。'
        : '没有匹配的会话，试试其他关键词或清空搜索。';
      showClear = true;
    } else if (showArchived) {
      title = '没有已归档会话';
      description = '归档后的会话会保留在这里，可随时取消归档。';
    } else if (sessions.length > 0) {
      title = '暂无未归档会话';
      description = '可以在「已归档」中找回之前的会话。';
    }

    return (
      <div
        className="ao-session-list-state"
        role="status"
        aria-live="polite"
        data-testid="main-session-list-empty"
        data-empty-reason={trimmedQuery ? 'search' : 'empty'}
      >
        <strong>{title}</strong>
        <p>{description}</p>
        {showClear ? (
          <button
            type="button"
            className="ao-session-list-inline-button"
            data-testid="main-session-empty-clear"
            onClick={clearSearch}
          >
            清空搜索
          </button>
        ) : null}
      </div>
    );
  }

  function renderSessionItem(session: AgentSessionSummary, itemKey: string): JSX.Element {
    const archived = isSessionArchived(session);
    const selected = session.id === selectedId;
    const title = formatSessionTitle(session);
    const workspaceName = formatWorkspaceName(session);
    const timeLabel = formatRelativeOrLocalTime(session.updatedAt);
    const attention = attentionLabel(session, archived);
    const isEditing = editingId === session.id;
    const isRenameBusy = renameBusyFor(session.id);
    const isArchiveBusy = archiveBusyFor(session.id);
    const actionKind = archiveActionKindFor(session);
    const archiveError = isArchiveBusy ? '' : normalizeText(archiveErrorById[session.id]);
    const serverRenameError = renameErrorSuppressed
      ? ''
      : normalizeText(renameErrorById[session.id]);
    const visibleRenameError = isRenameBusy ? '' : validationError || serverRenameError;
    const menuId = `${baseId}-menu-${itemKey}`;
    const renameInputId = `${baseId}-rename-${itemKey}`;
    const menuOpen = openMenuId === session.id;
    const actionLabel = isArchiveBusy
      ? actionKind === 'archive'
        ? '归档中…'
        : '取消归档中…'
      : archiveError
        ? actionKind === 'archive'
          ? '重试归档'
          : '重试取消归档'
        : actionKind === 'archive'
          ? '归档'
          : '取消归档';

    return (
      <li
        key={session.id}
        className={`ao-session-list-item${selected ? ' is-selected' : ''}`}
        data-testid={`main-session-list-item-${session.id}`}
        data-archived={archived ? 'true' : undefined}
        data-selected={selected ? 'true' : undefined}
      >
        <button
          type="button"
          className="ao-session-list-item__main"
          data-testid={`main-session-item-${session.id}`}
          aria-current={selected ? 'true' : undefined}
          onClick={() => handleSelect(session.id)}
        >
          <span className="ao-session-list-item__top">
            <strong className="ao-session-list-item__title" title={title}>
              {title}
            </strong>
            {archived ? (
              <span
                className="ao-session-list-archived-badge"
                data-testid={`main-session-archived-badge-${session.id}`}
              >
                已归档
              </span>
            ) : attention ? (
              <span
                className="ao-session-list-attention"
                data-tone={attentionTone(session)}
                data-testid={`main-session-attention-${session.id}`}
              >
                {attention}
              </span>
            ) : null}
          </span>
          <span className="ao-session-list-item__meta">
            <span className="ao-session-list-item__meta-text" title={workspaceName}>
              {workspaceName}
            </span>
            {timeLabel ? (
              <span className="ao-session-list-item__time" title={session.updatedAt}>
                {timeLabel}
              </span>
            ) : null}
          </span>
          <span className="ao-session-list-item__agent-row">
            <span className="ao-session-list-item__agent" title={formatSessionAgentMeta(session)}>
              {formatSessionAgentMeta(session)}
            </span>
            {archived ? null : (
              <span
                className="ao-session-list-status"
                data-tone={statusTone(session.status)}
                data-testid={`main-session-status-${session.id}`}
              >
                {formatSessionStatus(session.status)}
              </span>
            )}
          </span>
        </button>

        <button
          ref={(node) => {
            if (node) menuTriggerRefs.current.set(session.id, node);
            else menuTriggerRefs.current.delete(session.id);
          }}
          type="button"
          className="ao-session-list-item__menu-trigger"
          aria-label={`更多操作：${title}`}
          title="更多操作"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-controls={menuOpen ? menuId : undefined}
          aria-busy={isArchiveBusy || undefined}
          disabled={isArchiveBusy || isRenameBusy}
          data-testid={`main-session-item-menu-${session.id}`}
          onClick={() => toggleMenu(session.id)}
          onKeyDown={(event) => handleMenuTriggerKeyDown(event, session.id)}
        >
          <MoreIcon />
        </button>

        {menuOpen ? (
          <div
            ref={(node) => {
              if (node) menuRefs.current.set(session.id, node);
              else menuRefs.current.delete(session.id);
            }}
            id={menuId}
            className="ao-session-list-menu"
            role="menu"
            aria-label={`${title} 的更多操作`}
            onKeyDown={(event) => handleMenuKeyDown(event, session.id)}
          >
            <button
              type="button"
              className="ao-session-list-menu__item"
              role="menuitem"
              disabled={isArchiveBusy || isRenameBusy}
              data-testid={`main-session-rename-${session.id}`}
              onClick={() => openRenameFromMenu(session)}
            >
              重命名
            </button>
            <button
              type="button"
              className="ao-session-list-menu__item"
              role="menuitem"
              disabled={isArchiveBusy || isRenameBusy}
              aria-busy={isArchiveBusy || undefined}
              data-testid={
                actionKind === 'archive'
                  ? `main-session-archive-${session.id}`
                  : `main-session-unarchive-${session.id}`
              }
              onClick={() => requestArchiveAction(session, actionKind)}
            >
              {isArchiveBusy ? (
                <span className="ao-session-list-spinner" aria-hidden="true" />
              ) : null}
              <span>{actionLabel}</span>
            </button>
          </div>
        ) : null}

        {isEditing ? (
          <form
            className="ao-session-list-rename"
            aria-busy={isRenameBusy || undefined}
            data-testid={`main-session-rename-form-${session.id}`}
            onSubmit={handleRenameSubmit}
            onBlur={handleRenameBlur}
          >
            <label className="ao-session-list-rename__label" htmlFor={renameInputId}>
              重命名会话
            </label>
            <div className="ao-session-list-rename__row">
              <input
                ref={renameInputRef}
                id={renameInputId}
                className="ao-session-list-rename__input"
                type="text"
                value={draftTitle}
                maxLength={MAX_SESSION_TITLE_LENGTH}
                disabled={isRenameBusy}
                aria-busy={isRenameBusy || undefined}
                aria-invalid={visibleRenameError ? 'true' : undefined}
                aria-describedby={visibleRenameError ? `${renameInputId}-error` : undefined}
                data-testid={`main-session-rename-input-${session.id}`}
                onChange={handleRenameDraftChange}
                onKeyDown={handleRenameKeyDown}
              />
              <div className="ao-session-list-rename__actions">
                <button
                  type="button"
                  className="ao-session-list-rename__button"
                  disabled={isRenameBusy}
                  data-testid={`main-session-rename-cancel-${session.id}`}
                  onMouseDown={keepRenameInputFocus}
                  onClick={() => cancelRename(true)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="ao-session-list-rename__button is-primary"
                  disabled={isRenameBusy}
                  aria-busy={isRenameBusy || undefined}
                  data-testid={`main-session-rename-save-${session.id}`}
                  onMouseDown={keepRenameInputFocus}
                >
                  {isRenameBusy ? '保存中…' : serverRenameError ? '重试' : '保存'}
                </button>
              </div>
            </div>
            {visibleRenameError ? (
              <div
                id={`${renameInputId}-error`}
                className="ao-session-list-item__error"
                role="alert"
                data-testid={`main-session-rename-error-${session.id}`}
              >
                {visibleRenameError}
              </div>
            ) : null}
          </form>
        ) : null}

        {isArchiveBusy ? (
          <div
            className="ao-session-list-item__action-status"
            role="status"
            aria-live="polite"
            data-testid={`main-session-archive-status-${session.id}`}
          >
            <span className="ao-session-list-spinner" aria-hidden="true" />
            <span>{actionKind === 'archive' ? '正在归档…' : '正在取消归档…'}</span>
          </div>
        ) : archiveError ? (
          <div
            className="ao-session-list-item__error has-retry"
            role="alert"
            data-testid={`main-session-archive-error-${session.id}`}
          >
            <span>{archiveError}</span>
            <button
              type="button"
              className="ao-session-list-inline-button is-danger"
              data-testid={`main-session-${actionKind}-retry-${session.id}`}
              onClick={() => requestArchiveAction(session, actionKind)}
            >
              重试
            </button>
          </div>
        ) : null}
      </li>
    );
  }

  function renderGroups(groupList: SessionWorkspaceGroup[]): JSX.Element[] {
    return groupList.map((group, groupIndex) => {
      const headingId = `${baseId}-group-${groupIndex}`;
      return (
        <section
          key={`${group.workspaceId || group.workspaceName}-${groupIndex}`}
          className="ao-session-list-group"
          aria-labelledby={headingId}
          data-testid={`main-session-group-${groupIndex}`}
        >
          <h3 id={headingId} className="ao-session-list-group__heading">
            <span className="ao-session-list-group__name" title={group.workspaceName}>
              {group.workspaceName}
            </span>
            <span className="ao-session-list-group__count">{group.sessions.length}</span>
          </h3>
          <ul className="ao-session-list-group__items">
            {group.sessions.map((session, sessionIndex) =>
              renderSessionItem(session, `${groupIndex}-${sessionIndex}`)
            )}
          </ul>
        </section>
      );
    });
  }

  return (
    <div className="ao-session-list" data-testid="main-session-list">
      <div className="ao-session-list__controls">
        <div className="ao-session-list__search">
          <input
            ref={searchInputRef}
            type="search"
            value={query}
            placeholder="搜索标题、工作区或 Agent"
            aria-label="搜索会话"
            data-testid="main-session-search"
            onChange={handleQueryChange}
          />
          {query ? (
            <button
              type="button"
              className="ao-session-list__search-clear"
              aria-label="清空搜索"
              title="清空搜索"
              data-testid="main-session-search-clear"
              onClick={clearSearch}
            >
              <ClearIcon />
            </button>
          ) : null}
        </div>

        <div className="ao-session-list__filters">
          <div className="ao-session-list__tabs" role="group" aria-label="归档筛选">
            <button
              type="button"
              className="ao-session-list__tab"
              aria-pressed={!showArchived}
              data-testid="main-session-all-toggle"
              onClick={() => {
                setShowArchived(false);
                setOpenMenuId('');
              }}
            >
              全部
            </button>
            <button
              type="button"
              className="ao-session-list__tab"
              aria-pressed={showArchived}
              data-testid="main-session-archived-toggle"
              onClick={toggleArchivedView}
            >
              已归档
            </button>
          </div>
          <span
            className="ao-session-list__count"
            aria-live="polite"
            data-testid="main-session-result-count"
          >
            {loading ? '加载中…' : `${visibleSessions.length} 个结果`}
          </span>
        </div>
      </div>

      <div className="ao-session-list__body" aria-busy={loading || undefined}>
        {loading ? (
          <div
            className="ao-session-list-state"
            role="status"
            aria-live="polite"
            data-testid="main-session-list-loading"
          >
            <span className="ao-session-list-spinner" aria-hidden="true" />
            <strong>正在加载会话…</strong>
          </div>
        ) : normalizedError ? (
          <div
            className="ao-session-list-state is-error"
            role="alert"
            data-testid="main-session-list-error"
          >
            <strong>加载会话失败</strong>
            <p>{normalizedError}</p>
            {onRetryLoad ? (
              <button
                type="button"
                className="ao-session-list-inline-button is-primary"
                disabled={localRetryBusy}
                aria-busy={localRetryBusy || undefined}
                data-testid="main-session-list-retry"
                onClick={handleRetryLoad}
              >
                {localRetryBusy ? '重试中…' : '重试'}
              </button>
            ) : null}
          </div>
        ) : visibleSessions.length === 0 ? (
          renderEmptyState()
        ) : (
          renderGroups(groups)
        )}
      </div>
    </div>
  );
}

export default MainSessionList;
