import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { Workspace } from '../../api/types';
import { statusLabel } from '../../utils/format';
import type { RemoteErrorView, SetupView } from './remoteTypes';
import {
  HOST_TRANSPORT_LABELS,
  SETUP_RUN_STATUS_LABELS,
  asRecord,
  describeRemoteError,
  formatRemoteTime,
  inlineRemoteError,
  normalizeSetups
} from './remoteUtils';

interface ProjectSetupsPanelProps {
  active: boolean;
  panelId: string;
  tabId: string;
  workspaces: Workspace[];
}

function workspaceLabel(workspace: Workspace): string {
  const name = String(workspace.name || '').trim();
  const path = String(workspace.path || '').trim();
  if (name && path && name !== path) return `${name} · ${path}`;
  return name || path || workspace.id;
}

export function ProjectSetupsPanel({
  active,
  panelId,
  tabId,
  workspaces
}: ProjectSetupsPanelProps) {
  const inputId = useId();
  const hasWorkspaces = workspaces.length > 0;
  const [projectId, setProjectId] = useState(() => workspaces[0]?.id || '');
  const [setups, setSetups] = useState<SetupView[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadedFor, setLoadedFor] = useState('');
  const [error, setError] = useState<RemoteErrorView | null>(null);

  const mountedRef = useRef(true);
  const requestRef = useRef(0);
  const lastAutoProjectRef = useRef('');

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!hasWorkspaces) return;
    if (workspaces.some((workspace) => workspace.id === projectId)) return;
    setProjectId(workspaces[0]?.id || '');
  }, [hasWorkspaces, projectId, workspaces]);

  const loadSetups = useCallback(async (rawProjectId: string) => {
    const pid = rawProjectId.trim();
    if (!pid) {
      setError(inlineRemoteError('project_required', '请输入项目 ID', 400));
      setSetups([]);
      setLoaded(false);
      setLoadedFor('');
      return;
    }
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setLoading(true);
    setLoaded(false);
    setError(null);
    setSetups([]);
    try {
      const raw = (await api.listProjectSetups(pid)) as unknown;
      if (!mountedRef.current || requestRef.current !== requestId) return;
      const payload = asRecord(raw) || {};
      setSetups(normalizeSetups(payload.setups));
      setLoadedFor(pid);
      setLoaded(true);
      setError(null);
    } catch (err) {
      if (!mountedRef.current || requestRef.current !== requestId) return;
      setError(describeRemoteError(err));
      setLoadedFor('');
      setLoaded(false);
    } finally {
      if (mountedRef.current && requestRef.current === requestId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!active || !hasWorkspaces || !projectId) return;
    if (lastAutoProjectRef.current === projectId) return;
    lastAutoProjectRef.current = projectId;
    void loadSetups(projectId);
  }, [active, hasWorkspaces, projectId, loadSetups]);

  function selectProject(nextId: string) {
    setProjectId(nextId);
    lastAutoProjectRef.current = nextId;
    void loadSetups(nextId);
  }

  function submitManualProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const pid = projectId.trim();
    lastAutoProjectRef.current = pid;
    void loadSetups(pid);
  }

  function refreshCurrent() {
    if (!projectId.trim()) return;
    lastAutoProjectRef.current = projectId.trim();
    void loadSetups(projectId);
  }

  const currentProjectName = loadedFor || projectId.trim();
  const selectedWorkspace = workspaces.find((workspace) => workspace.id === projectId);
  const summaryProject = selectedWorkspace
    ? selectedWorkspace.name || selectedWorkspace.id
    : currentProjectName;
  const canRetry = Boolean(projectId.trim()) && !loading;

  return (
    <section
      id={panelId}
      role="tabpanel"
      aria-labelledby={tabId}
      hidden={!active}
      className="ao-remote-panel"
      data-testid="remote-panel-setups"
    >
      <div className="ao-remote-section-head">
        <div className="ao-remote-section-title">
          <h3>项目 Setup</h3>
          <span className="ao-remote-summary" aria-live="polite">
            {loading
              ? '正在读取…'
              : loadedFor
                ? `${summaryProject} · ${setups.length} 个 Setup`
                : summaryProject || '未选择项目'}
          </span>
        </div>
        <button
          type="button"
          className="ao-remote-button ao-remote-button-secondary ao-remote-button-small"
          disabled={loading || !projectId.trim()}
          aria-busy={loading || undefined}
          onClick={refreshCurrent}
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      <form className="ao-remote-project-form" onSubmit={submitManualProject}>
        <label className="ao-remote-field" htmlFor={`${inputId}-project`}>
          <span>{hasWorkspaces ? '项目' : '项目 ID'}</span>
          {hasWorkspaces ? (
            <select
              id={`${inputId}-project`}
              aria-label="Setup 项目"
              value={projectId}
              disabled={loading && !projectId}
              onChange={(event) => selectProject(event.target.value)}
            >
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspaceLabel(workspace)}
                </option>
              ))}
            </select>
          ) : (
            <input
              id={`${inputId}-project`}
              type="text"
              aria-label="项目 ID"
              value={projectId}
              maxLength={160}
              autoComplete="off"
              spellCheck={false}
              placeholder="输入项目 ID，例如 ws-123"
              onChange={(event) => {
                setProjectId(event.target.value);
                if (error?.code === 'project_required') setError(null);
              }}
            />
          )}
        </label>
        <button
          type="submit"
          className="ao-remote-button ao-remote-button-primary ao-remote-button-small"
          disabled={loading || !projectId.trim()}
          aria-busy={loading || undefined}
        >
          {loading ? '读取中…' : '读取 Setup'}
        </button>
      </form>

      <p className="ao-remote-hint">
        仅读取当前 bridge 返回的项目 Setup；工作区列表为空时可直接输入项目 ID。
      </p>

      {loading ? (
        <div className="ao-remote-state" role="status" aria-busy="true">
          正在读取项目 Setup…
        </div>
      ) : null}

      {error ? (
        <div className="ao-remote-alert" role="alert">
          <p>{error.message}</p>
          <button
            type="button"
            className="ao-remote-button ao-remote-button-secondary ao-remote-button-small"
            disabled={!canRetry}
            onClick={refreshCurrent}
          >
            重试
          </button>
        </div>
      ) : null}

      {!loading && !error && !projectId.trim() ? (
        <div className="ao-remote-state">
          <span className="ao-empty-star" aria-hidden="true">
            ✦
          </span>
          <span>先选择项目或输入项目 ID 后读取 Setup。</span>
        </div>
      ) : null}

      {!loading && loaded && !error && setups.length === 0 ? (
        <div className="ao-remote-state">
          <span className="ao-empty-star" aria-hidden="true">
            ✦
          </span>
          <span>这个项目还没有配置 Setup。</span>
        </div>
      ) : null}

      {setups.length > 0 ? (
        <div className="ao-remote-row-list" aria-label="项目 Setup 列表">
          {setups.map((setup) => {
            const transportLabel = HOST_TRANSPORT_LABELS[setup.transport] || setup.transport || '—';
            const lastRun = setup.lastRun;
            const runStatus = lastRun.status.trim().toLowerCase();
            const runLabel = runStatus
              ? SETUP_RUN_STATUS_LABELS[runStatus] || statusLabel(runStatus)
              : '';
            const output =
              lastRun.output.length > 600 ? `${lastRun.output.slice(0, 600)}…` : lastRun.output;
            const executionBits = [
              lastRun.dispatchId ? `dispatch ${lastRun.dispatchId}` : '',
              lastRun.exitCode ? `exit ${lastRun.exitCode}` : '',
              lastRun.executed === true
                ? '已真实执行'
                : lastRun.reused === true
                  ? '已复用'
                  : lastRun.executed === false
                    ? '未执行'
                    : '',
              lastRun.endedAt ? formatRemoteTime(lastRun.endedAt) : ''
            ].filter(Boolean);
            return (
              <article
                key={`${setup.projectId}:${setup.hostId}`}
                className="ao-remote-row"
                aria-label={`${setup.hostName} 的 Setup`}
              >
                <div className="ao-remote-row-head">
                  <strong className="ao-remote-row-name">{setup.hostName || setup.hostId}</strong>
                  <span className="ao-remote-chip">{setup.environment || setup.hostId}</span>
                  <span className="ao-remote-chip">mode {setup.mode}</span>
                  <span
                    className={`ao-remote-chip ${
                      setup.enabled ? 'ao-remote-chip-positive' : 'ao-remote-chip-warning'
                    }`}
                  >
                    {setup.enabled ? '已启用' : '已停用'}
                  </span>
                  <code className="ao-remote-id">
                    {setup.hostId} · {transportLabel}
                  </code>
                </div>

                <pre className="ao-remote-command" aria-label="Setup 命令">
                  {setup.command || '（空 command）'}
                </pre>
                <dl className="ao-remote-meta-grid">
                  <div className="ao-remote-meta-wide">
                    <dt>路径</dt>
                    <dd className="ao-remote-break">{setup.path || '（使用项目路径）'}</dd>
                  </div>
                  <div>
                    <dt>更新时间</dt>
                    <dd>{formatRemoteTime(setup.updatedAt || setup.createdAt)}</dd>
                  </div>
                  <div>
                    <dt>最近执行</dt>
                    <dd data-status={runStatus || undefined} title={runStatus || undefined}>
                      {runStatus ? runLabel : '尚未执行'}
                    </dd>
                  </div>
                  {executionBits.length ? (
                    <div className="ao-remote-meta-wide">
                      <dt>执行信息</dt>
                      <dd>{executionBits.join(' · ')}</dd>
                    </div>
                  ) : null}
                </dl>
                {output ? (
                  <pre className="ao-remote-output" aria-label="最近执行输出摘要">
                    {output}
                  </pre>
                ) : null}
                {lastRun.error ? (
                  <p className="ao-remote-inline-error">最近执行错误：{lastRun.error}</p>
                ) : null}
              </article>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
