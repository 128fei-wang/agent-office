import type { HeaderProps } from '../contracts';
import {
  coordinatorStatusLabel,
  normalizePermissionMode,
  PERMISSION_HINTS,
  permissionLabel,
  statusLabel
} from '../../utils/format';
import { displayRunTitle, runStatusText, runStatusTone } from './statusMeta';
import './shell.css';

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

export function WorkspaceHeader(props: HeaderProps) {
  const {
    run,
    loading,
    onToggleSidebar,
    onNewRun,
    onRefresh,
    onOpenMailbox,
    onOpenRemote,
    onOpenInspector
  } = props;
  const title = displayRunTitle(run);
  const tone = runStatusTone(run);
  const runStatus = runStatusText(run);
  const coordinatorStatus = run?.coordinatorStatus
    ? coordinatorStatusLabel(run.coordinatorStatus)
    : '';
  const permissionMode = normalizePermissionMode(run?.permissionMode);
  const permission = run ? permissionLabel(run.permissionMode) : '';
  const permissionTitle = `权限模式：${permission}。${PERMISSION_HINTS[permissionMode]}`;
  const routeSummary = run ? buildRouteSummary(run) : '';
  const statusTitle = run
    ? `运行状态：${statusLabel(run.status)}${
        coordinatorStatus ? `；协调者状态：${coordinatorStatus}` : ''
      }`
    : '未选择运行';
  const detailTitle = run
    ? [title, statusTitle, permissionTitle, routeSummary ? `路由：${routeSummary}` : '']
        .filter(Boolean)
        .join(' · ')
    : 'Agent Office 工作区';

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
                {permission}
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
        {onOpenMailbox ? (
          <button
            className="ao-header-button ao-header-utility"
            type="button"
            onClick={onOpenMailbox}
            aria-label="邮箱、线程与多 Run"
            title="邮箱、线程与多 Run"
          >
            <MailIcon />
            <span className="ao-header-button-label">邮箱</span>
          </button>
        ) : null}
        {onOpenRemote ? (
          <button
            className="ao-header-button ao-header-utility"
            type="button"
            onClick={onOpenRemote}
            aria-label="主机、配对与放置"
            title="主机、配对与放置"
          >
            <HostIcon />
            <span className="ao-header-button-label">主机</span>
          </button>
        ) : null}
        <button
          className="ao-header-button ao-header-refresh"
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
