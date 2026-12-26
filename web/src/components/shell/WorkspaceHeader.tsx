import {
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import type { HeaderProps } from '../contracts';
import type { LocalNotificationPermission } from '../../utils/notifications';
import {
  coordinatorStatusLabel,
  normalizePermissionMode,
  PERMISSION_HINTS,
  permissionLabel
} from '../../utils/format';
import { displayRunTitle, isRunSchedulingPaused, runStatusText, runStatusTone } from './statusMeta';
import './shell.css';

const PERMISSION_SHORT_LABELS: Record<string, string> = {
  supervised: '审批',
  'auto-edits': '编辑',
  auto: '自动',
  full: '全权'
};

function buildRouteSummary(run: NonNullable<HeaderProps['run']>): string {
  const routeParts = [run.providerId, run.model, run.effort]
    .map((part) => String(part ?? '').trim())
    .filter(Boolean);
  const agent = String(run.coordinatorAgent ?? '').trim();

  if (agent && routeParts.length) return `${agent} · ${routeParts.join(' / ')}`;
  if (agent) return agent;
  if (routeParts.length) return `协调者 · ${routeParts.join(' / ')}`;
  return '协调者 · 默认路由';
}

function PanelIcon() {
  return (
    <svg
      className="ao-header-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="2.5" width="12" height="11" rx="2" />
      <path d="M6 2.5v11" />
    </svg>
  );
}

function MailIcon() {
  return (
    <svg
      className="ao-header-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="3.5" width="12" height="9" rx="2" />
      <path d="m2.8 4.5 5.2 4 5.2-4" />
    </svg>
  );
}

function HostIcon() {
  return (
    <svg
      className="ao-header-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2.5" y="2.5" width="11" height="4" rx="1.2" />
      <rect x="2.5" y="9.5" width="11" height="4" rx="1.2" />
      <path d="M5 4.5h.01M5 11.5h.01" />
    </svg>
  );
}

function ExternalAgentIcon() {
  return (
    <svg
      className="ao-header-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="6.2" cy="5.2" r="2.4" />
      <path d="M2.4 13.2c0-2 1.7-3.6 3.8-3.6s3.8 1.6 3.8 3.6" />
      <path d="M12.2 4.2v4M10.2 6.2h4" />
    </svg>
  );
}

function WorkbenchIcon() {
  return (
    <svg
      className="ao-header-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 2.5h4.5V7" />
      <path d="m13.2 2.8-6 6" />
      <path d="M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg className="ao-header-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <rect x="4" y="3" width="2.8" height="10" rx="0.8" />
      <rect x="9.2" y="3" width="2.8" height="10" rx="0.8" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg className="ao-header-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M5 3.2c0-.7.8-1.1 1.4-.7l6.7 4.1c.6.4.6 1.2 0 1.6l-6.7 4.1c-.6.4-1.4 0-1.4-.7V3.2Z" />
    </svg>
  );
}

function MoreIcon() {
  return (
    <svg className="ao-header-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.25" cy="8" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="12.75" cy="8" r="1.25" />
    </svg>
  );
}

function AttentionIcon() {
  return (
    <svg
      className="ao-header-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 2.2a4.3 4.3 0 0 0-4.3 4.3v2.2L2.5 11h11l-1.2-2.3V6.5A4.3 4.3 0 0 0 8 2.2Z" />
      <path d="M6.4 13.1a1.7 1.7 0 0 0 3.2 0" />
    </svg>
  );
}

function CommandIcon() {
  return (
    <svg
      className="ao-header-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="7" cy="7" r="4.2" />
      <path d="m10.2 10.2 3.2 3.2" />
    </svg>
  );
}

function RemoveIcon() {
  return (
    <svg
      className="ao-header-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3.2 4.5h9.6" />
      <path d="M6.2 4.5V3.3c0-.4.3-.8.8-.8h2c.5 0 .8.4.8.8v1.2" />
      <path d="m4.5 4.5.5 8.1c0 .5.4.9.9.9h4.2c.5 0 .9-.4.9-.9l.5-8.1" />
      <path d="M6.7 7.2v3.8M9.3 7.2v3.8" />
    </svg>
  );
}

function HealthIcon() {
  return (
    <svg
      className="ao-header-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M1.8 8h2.7l1.4-3.6 2.6 7.2L10.2 8h4" />
    </svg>
  );
}

function TimelineIcon() {
  return (
    <svg
      className="ao-header-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 2.5v11" />
      <circle cx="5" cy="4" r="1.5" />
      <circle cx="11" cy="8" r="1.5" />
      <circle cx="5" cy="12" r="1.5" />
      <path d="M6.5 4h2A2.5 2.5 0 0 1 11 6.5M9.5 8H6.5v4" />
    </svg>
  );
}

function EcosystemIcon() {
  return (
    <svg
      className="ao-header-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="2" width="4.4" height="4.4" rx="1" />
      <rect x="9.6" y="2" width="4.4" height="4.4" rx="1" />
      <rect x="2" y="9.6" width="4.4" height="4.4" rx="1" />
      <path d="M11.8 9.6v4.4M9.6 11.8h4.4" />
    </svg>
  );
}

function IssuesIcon() {
  return (
    <svg
      className="ao-header-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="5.6" />
      <circle cx="8" cy="5.5" r="0.6" fill="currentColor" stroke="none" />
      <path d="M8 7.3v3.4" />
      <circle cx="8" cy="11.4" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

function RepoIcon() {
  return (
    <svg
      className="ao-header-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="2.5" width="5" height="5" rx="1" />
      <rect x="9" y="2.5" width="5" height="5" rx="1" />
      <rect x="2" y="8.5" width="5" height="5" rx="1" />
      <rect x="9" y="8.5" width="5" height="5" rx="1" />
    </svg>
  );
}

function WorkflowsIcon() {
  return (
    <svg
      className="ao-header-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 3.5h3v3H3zM10 9.5h3v3h-3z" />
      <path d="M6 5h1.8A2.2 2.2 0 0 1 10 7.2v2.3" />
      <path d="m8.2 8.2 1.8 1.3 1.8-1.3" />
    </svg>
  );
}

interface WorkspaceHeaderProps extends HeaderProps {
  onOpenWorkbench?: () => void;
  onOpenIssues?: () => void;
  onOpenExternalAgents?: () => void;
  notificationsEnabled?: boolean;
  notificationPermission?: LocalNotificationPermission;
  notificationBusy?: boolean;
  notificationError?: string;
  onToggleNotifications?: () => void;
}

export function WorkspaceHeader(props: WorkspaceHeaderProps) {
  const {
    run,
    loading,
    pauseBusy = false,
    unreadCount = 0,
    needsYouCount = 0,
    onToggleSidebar,
    onNewRun,
    onRefresh,
    onOpenMailbox,
    onOpenRemote,
    onOpenInspector,
    onOpenNeedsYou,
    onOpenCommandPalette,
    onOpenHealth,
    onOpenMultiRepo,
    onOpenWorkflows,
    onOpenTimeline,
    onOpenEcosystem,
    onOpenWorkbench,
    onOpenIssues,
    onOpenExternalAgents,
    onRemoveRun,
    onTogglePause,
    notificationsEnabled = false,
    notificationPermission = 'unsupported',
    notificationBusy = false,
    notificationError = '',
    onToggleNotifications
  } = props;
  const [moreOpen, setMoreOpen] = useState(false);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const moreOverflowRef = useRef<HTMLDivElement>(null);
  const pendingMenuFocusRef = useRef<'first' | 'last' | null>(null);
  const moreMenuId = useId();
  const title = displayRunTitle(run);
  const tone = runStatusTone(run);
  const runStatus = runStatusText(run);
  const paused = isRunSchedulingPaused(run);
  const normalizedUnread = Math.max(0, Math.floor(Number(unreadCount) || 0));
  const unreadLabel = normalizedUnread > 0 ? `${normalizedUnread} 条未读` : '';
  const normalizedNeedsYou = Math.max(0, Math.floor(Number(needsYouCount) || 0));
  const needsYouLabel =
    normalizedNeedsYou > 0 ? `需要你处理（${normalizedNeedsYou} 项）` : '需要你处理';
  const needsYouBadge = normalizedNeedsYou > 99 ? '99+' : String(normalizedNeedsYou);
  const notificationLabel = notificationBusy
    ? '正在请求通知权限…'
    : notificationPermission === 'unsupported'
      ? '浏览器不支持本地通知'
      : notificationPermission === 'denied'
        ? '本地通知权限已拒绝'
        : notificationsEnabled
          ? '关闭本地通知'
          : '开启本地通知';
  const pauseLabel = pauseBusy ? '处理中…' : paused ? '继续调度' : '暂停调度';
  const coordinatorStatus = run?.coordinatorStatus
    ? coordinatorStatusLabel(run.coordinatorStatus)
    : '';
  const permissionMode = normalizePermissionMode(run?.permissionMode);
  const permission = run ? permissionLabel(run.permissionMode) : '';
  const permissionShort = run ? PERMISSION_SHORT_LABELS[permissionMode] || permission : '';
  const permissionTitle = `权限模式：${permission}。${PERMISSION_HINTS[permissionMode]}`;
  const routeSummary = run ? buildRouteSummary(run) : '';
  const statusTitle = run
    ? `运行状态：${runStatus}${coordinatorStatus ? `；协调者状态：${coordinatorStatus}` : ''}`
    : '未选择运行';
  const detailTitle = run
    ? [title, statusTitle, permissionTitle, routeSummary ? `路由：${routeSummary}` : '']
        .filter(Boolean)
        .join(' · ')
    : 'Agent Office 工作区';

  useEffect(() => {
    if (!moreOpen) return;
    function handleDocumentKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setMoreOpen(false);
      moreButtonRef.current?.focus();
    }
    document.addEventListener('keydown', handleDocumentKeyDown);
    return () => document.removeEventListener('keydown', handleDocumentKeyDown);
  }, [moreOpen]);

  useEffect(() => {
    if (!moreOpen || !pendingMenuFocusRef.current) return;
    const items = Array.from(
      moreMenuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []
    );
    const index = pendingMenuFocusRef.current === 'last' ? items.length - 1 : 0;
    pendingMenuFocusRef.current = null;
    if (index >= 0) items[index]?.focus();
  }, [moreOpen]);

  function focusMenuEdge(edge: 'first' | 'last') {
    const items = Array.from(
      moreMenuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []
    );
    const item = edge === 'last' ? items[items.length - 1] : items[0];
    item?.focus();
  }

  function openMoreMenu(edge: 'first' | 'last' = 'first') {
    if (moreOpen) {
      focusMenuEdge(edge);
      pendingMenuFocusRef.current = null;
      return;
    }
    pendingMenuFocusRef.current = edge;
    setMoreOpen(true);
  }

  function closeMoreMenu(restoreFocus = true) {
    setMoreOpen(false);
    if (restoreFocus) moreButtonRef.current?.focus();
  }

  function runMoreAction(action: () => void) {
    closeMoreMenu(true);
    action();
  }

  function handleMoreButtonKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openMoreMenu(event.key === 'ArrowUp' ? 'last' : 'first');
      return;
    }
    if (event.key === 'Escape' && moreOpen) {
      event.preventDefault();
      closeMoreMenu(true);
    }
  }

  function handleMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')
    );
    if (!items.length) return;
    event.preventDefault();
    const activeIndex = items.findIndex((item) => item === document.activeElement);
    let nextIndex = 0;
    if (event.key === 'End') nextIndex = items.length - 1;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'ArrowUp') {
      nextIndex = activeIndex <= 0 ? items.length - 1 : activeIndex - 1;
    } else {
      nextIndex = activeIndex < 0 || activeIndex === items.length - 1 ? 0 : activeIndex + 1;
    }
    items[nextIndex]?.focus();
  }

  function handleOverflowBlur(event: ReactFocusEvent<HTMLDivElement>) {
    if (!moreOpen) return;
    const next = event.relatedTarget;
    if (!(next instanceof Node) || !moreOverflowRef.current?.contains(next)) {
      setMoreOpen(false);
    }
  }

  return (
    <header className="ao-header" data-testid="workspace-header">
      <button
        className="ao-header-nav"
        type="button"
        onClick={onToggleSidebar}
        aria-label="切换导航"
        title="切换导航"
      >
        <span aria-hidden="true">☰</span>
      </button>

      <div className="ao-header-title" title={detailTitle}>
        <h1 className="ao-header-heading" title={title}>
          {title}
        </h1>
        <div className="ao-header-meta">
          <span className="ao-header-status" title={statusTitle}>
            <span className={`ao-status-dot is-${tone}`} aria-hidden="true" />
            <span className="ao-header-status-text">{run ? runStatus : '未选择运行'}</span>
            {coordinatorStatus ? (
              <span className="ao-header-coordinator-status">· {coordinatorStatus}</span>
            ) : null}
          </span>

          {run ? (
            <>
              <span
                className={`ao-perm-pill${permissionMode === 'full' ? ' is-full' : ''}`}
                title={permissionTitle}
                aria-label={`权限模式：${permission}`}
              >
                <span
                  className={`ao-perm-pill-full${permissionMode === 'full' ? ' is-full' : ''}`}
                  title={permissionTitle}
                >
                  {permission}
                </span>
                <span className="ao-perm-pill-short" aria-hidden="true">
                  {permissionShort}
                </span>
              </span>
              <span className="ao-header-route" title={routeSummary}>
                {routeSummary}
              </span>
            </>
          ) : (
            <span className="ao-header-no-run">工作区</span>
          )}
        </div>
      </div>

      <div className="ao-header-actions">
        <a
          className="ao-header-button ao-header-workbench ao-header-overflow-direct"
          href="/workbench.html"
          title="打开 Workbench"
          aria-label="打开 Workbench"
        >
          <WorkbenchIcon />
          <span className="ao-header-button-label">Workbench</span>
        </a>
        {onOpenInspector ? (
          <button
            className="ao-header-button ao-header-inspector-toggle"
            type="button"
            onClick={onOpenInspector}
            aria-label="打开审查面板"
            title="打开文件与 Changes 审查面板"
          >
            <PanelIcon />
            <span className="ao-header-button-label">审查</span>
          </button>
        ) : null}
        {onOpenNeedsYou ? (
          <button
            className={`ao-header-button ao-header-utility ao-header-needsyou${
              normalizedNeedsYou > 0 ? ' has-items' : ''
            }`}
            type="button"
            onClick={onOpenNeedsYou}
            aria-label={needsYouLabel}
            title={`${needsYouLabel}：Gate 审批、等待输入与失败 Worker（g 然后 n）`}
            data-testid="open-needsyou"
          >
            <AttentionIcon />
            <span className="ao-header-button-label">待处理</span>
            {normalizedNeedsYou > 0 ? (
              <span
                className="ao-header-unread ao-header-needsyou-badge"
                data-testid="needsyou-badge"
                aria-hidden="true"
              >
                {needsYouBadge}
              </span>
            ) : null}
          </button>
        ) : null}
        {onOpenMailbox ? (
          <button
            className="ao-header-button ao-header-utility ao-header-mailbox"
            type="button"
            onClick={onOpenMailbox}
            aria-label="邮箱、线程与多 Run"
            title={unreadLabel ? `邮箱、线程与多 Run · ${unreadLabel}` : '邮箱、线程与多 Run'}
          >
            <MailIcon />
            <span className="ao-header-button-label">邮箱</span>
            {normalizedUnread > 0 ? (
              <span
                className="ao-header-unread"
                data-testid="mailbox-unread-badge"
                aria-hidden="true"
              >
                {normalizedUnread > 99 ? '99+' : normalizedUnread}
              </span>
            ) : null}
          </button>
        ) : null}
        {onOpenRemote ? (
          <button
            className="ao-header-button ao-header-utility ao-header-remote ao-header-overflow-direct"
            type="button"
            onClick={onOpenRemote}
            aria-label="主机、配对与放置"
            title="主机、配对与放置"
          >
            <HostIcon />
            <span className="ao-header-button-label">主机</span>
          </button>
        ) : null}
        {onOpenExternalAgents ? (
          <button
            className="ao-header-button ao-header-utility ao-header-external ao-header-overflow-direct"
            type="button"
            onClick={onOpenExternalAgents}
            aria-label="添加外部 Agent"
            title="添加外部 Agent（g 然后 x）"
            data-testid="open-external-agents"
          >
            <ExternalAgentIcon />
            <span className="ao-header-button-label">添加外部 Agent</span>
          </button>
        ) : null}
        {run && onTogglePause ? (
          <button
            className={`ao-header-button ao-header-pause${paused ? ' is-paused' : ''}`}
            type="button"
            onClick={onTogglePause}
            disabled={pauseBusy}
            aria-busy={pauseBusy || undefined}
            aria-label={pauseLabel}
            title={pauseBusy ? '正在切换调度状态' : paused ? '继续协调者调度' : '暂停协调者调度'}
          >
            {pauseBusy ? (
              <span className="ao-spinner" aria-hidden="true" />
            ) : paused ? (
              <PlayIcon />
            ) : (
              <PauseIcon />
            )}
            <span className="ao-header-button-label">{pauseLabel}</span>
          </button>
        ) : null}
        <button
          className="ao-header-button ao-header-refresh ao-header-overflow-direct"
          type="button"
          onClick={onRefresh}
          disabled={loading}
          aria-busy={loading}
          aria-label={loading ? '刷新中…' : '刷新'}
          title={loading ? '正在刷新运行与会话' : '刷新运行与会话'}
        >
          {loading ? (
            <span className="ao-spinner" aria-hidden="true" />
          ) : (
            <span className="ao-header-glyph" aria-hidden="true">
              ↻
            </span>
          )}
          <span className="ao-header-button-label">{loading ? '刷新中…' : '刷新'}</span>
        </button>
        {onOpenCommandPalette ? (
          <button
            className="ao-header-button ao-header-command ao-header-overflow-direct"
            type="button"
            onClick={onOpenCommandPalette}
            aria-label="快速打开命令面板"
            aria-keyshortcuts="Meta+K Control+K"
            title="快速打开命令面板（⌘K / Ctrl+K）"
            data-testid="open-command-palette"
          >
            <CommandIcon />
            <span className="ao-header-button-label">快速打开</span>
            <span className="ao-header-kbd" aria-hidden="true">
              ⌘K
            </span>
          </button>
        ) : null}
        <div ref={moreOverflowRef} className="ao-header-overflow" onBlur={handleOverflowBlur}>
          <button
            ref={moreButtonRef}
            className="ao-header-button ao-header-more"
            type="button"
            onClick={() => {
              if (moreOpen) closeMoreMenu(true);
              else openMoreMenu('first');
            }}
            onKeyDown={handleMoreButtonKeyDown}
            aria-label="更多操作"
            title="更多操作"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            aria-controls={moreOpen ? moreMenuId : undefined}
          >
            <MoreIcon />
          </button>
          {moreOpen ? (
            <>
              <button
                className="ao-header-menu-backdrop"
                type="button"
                aria-label="关闭更多操作菜单"
                title="关闭更多操作菜单"
                tabIndex={-1}
                onClick={() => closeMoreMenu(true)}
              />
              <div
                ref={moreMenuRef}
                id={moreMenuId}
                className="ao-header-menu"
                role="menu"
                aria-label="更多操作"
                onKeyDown={handleMenuKeyDown}
              >
                {onOpenNeedsYou ? (
                  <button
                    className="ao-header-menu-item"
                    type="button"
                    role="menuitem"
                    aria-label={needsYouLabel}
                    title={needsYouLabel}
                    onClick={() => runMoreAction(onOpenNeedsYou)}
                  >
                    <AttentionIcon />
                    <span>待处理</span>
                    {normalizedNeedsYou > 0 ? (
                      <span className="ao-header-menu-badge" aria-hidden="true">
                        {needsYouBadge}
                      </span>
                    ) : null}
                  </button>
                ) : null}
                {onOpenCommandPalette ? (
                  <button
                    className="ao-header-menu-item"
                    type="button"
                    role="menuitem"
                    aria-label="快速打开命令面板"
                    title="快速打开命令面板（⌘K / Ctrl+K）"
                    onClick={() => runMoreAction(onOpenCommandPalette)}
                  >
                    <CommandIcon />
                    <span>快速打开</span>
                  </button>
                ) : null}
                {onToggleNotifications ? (
                  <>
                    <button
                      className="ao-header-menu-item"
                      type="button"
                      role="menuitem"
                      aria-label={notificationLabel}
                      title={notificationLabel}
                      data-testid="toggle-local-notifications"
                      disabled={notificationPermission === 'unsupported'}
                      aria-disabled={notificationBusy || undefined}
                      aria-busy={notificationBusy || undefined}
                      onClick={() => {
                        if (notificationBusy || notificationPermission === 'unsupported') return;
                        onToggleNotifications();
                      }}
                    >
                      {notificationBusy ? (
                        <span className="ao-spinner" aria-hidden="true" />
                      ) : (
                        <AttentionIcon />
                      )}
                      <span>{notificationLabel}</span>
                    </button>
                    {notificationError ? (
                      <p
                        className="ao-header-menu-note"
                        role="alert"
                        data-testid="notification-error"
                      >
                        {notificationError}
                      </p>
                    ) : null}
                  </>
                ) : null}
                <a
                  className="ao-header-menu-item"
                  href="/workbench.html"
                  role="menuitem"
                  aria-label="打开 Workbench"
                  title="打开 Workbench"
                  onClick={() => setMoreOpen(false)}
                >
                  <WorkbenchIcon />
                  <span>Workbench</span>
                </a>
                {onOpenWorkbench ? (
                  <button
                    className="ao-header-menu-item"
                    type="button"
                    role="menuitem"
                    aria-label="打开工作台编辑器与终端"
                    title="打开工作台编辑器与终端"
                    data-testid="open-workbench-modal"
                    onClick={() => runMoreAction(onOpenWorkbench)}
                  >
                    <PanelIcon />
                    <span>编辑器与终端…</span>
                  </button>
                ) : null}
                {onOpenRemote ? (
                  <button
                    className="ao-header-menu-item"
                    type="button"
                    role="menuitem"
                    aria-label="主机、配对与放置"
                    title="主机、配对与放置"
                    onClick={() => runMoreAction(onOpenRemote)}
                  >
                    <HostIcon />
                    <span>主机、配对与放置</span>
                  </button>
                ) : null}
                {onOpenExternalAgents ? (
                  <button
                    className="ao-header-menu-item"
                    type="button"
                    role="menuitem"
                    aria-label="添加外部 Agent"
                    title="添加外部 Agent（g 然后 x）"
                    data-testid="open-external-agents"
                    onClick={() => runMoreAction(onOpenExternalAgents)}
                  >
                    <ExternalAgentIcon />
                    <span>添加外部 Agent</span>
                  </button>
                ) : null}
                <button
                  className="ao-header-menu-item"
                  type="button"
                  role="menuitem"
                  disabled={loading}
                  aria-busy={loading || undefined}
                  aria-label={loading ? '刷新中…' : '刷新'}
                  title={loading ? '正在刷新运行与会话' : '刷新运行与会话'}
                  onClick={() => runMoreAction(onRefresh)}
                >
                  {loading ? (
                    <span className="ao-spinner" aria-hidden="true" />
                  ) : (
                    <span className="ao-header-glyph" aria-hidden="true">
                      ↻
                    </span>
                  )}
                  <span>{loading ? '刷新中…' : '刷新'}</span>
                </button>
                {onOpenMultiRepo ||
                onOpenHealth ||
                onOpenWorkflows ||
                onOpenIssues ||
                onOpenTimeline ||
                onOpenEcosystem ? (
                  <>
                    <div className="ao-header-menu-separator" role="separator" />
                    {onOpenEcosystem ? (
                      <button
                        className="ao-header-menu-item"
                        type="button"
                        role="menuitem"
                        aria-label="生态中心…"
                        title="生态中心…"
                        data-testid="open-ecosystem"
                        onClick={() => runMoreAction(onOpenEcosystem)}
                      >
                        <EcosystemIcon />
                        <span>生态中心…</span>
                      </button>
                    ) : null}
                    {onOpenTimeline ? (
                      <button
                        className="ao-header-menu-item"
                        type="button"
                        role="menuitem"
                        aria-label="协作时间线…"
                        title="协作时间线…"
                        data-testid="open-timeline"
                        onClick={() => runMoreAction(onOpenTimeline)}
                      >
                        <TimelineIcon />
                        <span>协作时间线…</span>
                      </button>
                    ) : null}
                    {onOpenWorkflows ? (
                      <button
                        className="ao-header-menu-item"
                        type="button"
                        role="menuitem"
                        aria-label="工作流…"
                        title="工作流…"
                        data-testid="open-workflows"
                        onClick={() => runMoreAction(onOpenWorkflows)}
                      >
                        <WorkflowsIcon />
                        <span>工作流…</span>
                      </button>
                    ) : null}
                    {onOpenIssues ? (
                      <button
                        className="ao-header-menu-item"
                        type="button"
                        role="menuitem"
                        aria-label="GitHub Issues…"
                        title="GitHub Issues…"
                        data-testid="open-issues"
                        onClick={() => runMoreAction(onOpenIssues)}
                      >
                        <IssuesIcon />
                        <span>GitHub Issues…</span>
                      </button>
                    ) : null}
                    {onOpenMultiRepo ? (
                      <button
                        className="ao-header-menu-item"
                        type="button"
                        role="menuitem"
                        aria-label="多仓 Task Folder…"
                        title="多仓 Task Folder…"
                        data-testid="open-multi-repo"
                        onClick={() => runMoreAction(onOpenMultiRepo)}
                      >
                        <RepoIcon />
                        <span>多仓 Task Folder…</span>
                      </button>
                    ) : null}
                    {onOpenHealth ? (
                      <button
                        className="ao-header-menu-item"
                        type="button"
                        role="menuitem"
                        aria-label="系统健康…"
                        title="系统健康…"
                        data-testid="open-health"
                        onClick={() => runMoreAction(onOpenHealth)}
                      >
                        <HealthIcon />
                        <span>系统健康…</span>
                      </button>
                    ) : null}
                  </>
                ) : null}
                {run && onRemoveRun ? (
                  <>
                    <div className="ao-header-menu-separator" role="separator" />
                    <button
                      className="ao-header-menu-item is-danger"
                      type="button"
                      role="menuitem"
                      aria-label="移除当前运行…"
                      title="移除当前运行…"
                      data-testid="open-remove-run"
                      onClick={() => runMoreAction(onRemoveRun)}
                    >
                      <RemoveIcon />
                      <span>移除当前运行…</span>
                    </button>
                  </>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
        <button
          className="ao-header-button ao-header-new"
          type="button"
          onClick={onNewRun}
          aria-label="新建运行"
          title="新建运行"
        >
          <span className="ao-header-glyph" aria-hidden="true">
            ＋
          </span>
          <span className="ao-header-button-label">新建运行</span>
        </button>
      </div>
    </header>
  );
}
