import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import type { HostView, RemoteErrorView, ServerConfigView } from './remoteTypes';
import {
  HOST_STATUS_LABELS,
  HOST_TRANSPORT_LABELS,
  REMOTE_ERROR_COPY,
  SCOPE_LABELS,
  asRecord,
  describeRemoteError,
  formatRemoteTime,
  normalizeHosts,
  normalizeServer
} from './remoteUtils';

interface HostsPanelProps {
  active: boolean;
  panelId: string;
  tabId: string;
}

export function HostsPanel({ active, panelId, tabId }: HostsPanelProps) {
  const [hosts, setHosts] = useState<HostView[]>([]);
  const [server, setServer] = useState<ServerConfigView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<RemoteErrorView | null>(null);

  const mountedRef = useRef(true);
  const requestRef = useRef(0);
  const loadingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
      loadingRef.current = false;
    };
  }, []);

  const loadHosts = useCallback(async () => {
    if (loadingRef.current) return;
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    loadingRef.current = true;
    setLoading(true);
    setError(null);

    try {
      const raw = (await api.getHosts()) as unknown;
      if (!mountedRef.current || requestRef.current !== requestId) return;
      const payload = asRecord(raw) || {};
      setHosts(normalizeHosts(payload.hosts));
      if (payload.remoteServer !== undefined) {
        setServer(normalizeServer(payload.remoteServer));
      }
      setLoaded(true);
      setError(null);
    } catch (primary) {
      if (!mountedRef.current || requestRef.current !== requestId) return;
      let fallbackServer: ServerConfigView | null = null;
      if (typeof api.getRemoteConfig === 'function') {
        try {
          const rawFallback = (await api.getRemoteConfig()) as unknown;
          if (!mountedRef.current || requestRef.current !== requestId) return;
          const fallback = asRecord(rawFallback) || {};
          if (fallback.server !== undefined) {
            fallbackServer = normalizeServer(fallback.server);
          }
        } catch {
          fallbackServer = null;
        }
      }
      if (!mountedRef.current || requestRef.current !== requestId) return;
      if (fallbackServer) {
        setServer(fallbackServer);
        setError({
          ...describeRemoteError(primary),
          message: `${describeRemoteError(primary).message} 已回退显示配对服务信息，请重试主机列表。`
        });
      } else {
        setError(describeRemoteError(primary));
      }
      setLoaded(true);
    } finally {
      if (mountedRef.current && requestRef.current === requestId) {
        loadingRef.current = false;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!active || loaded) return;
    void loadHosts();
  }, [active, loaded, loadHosts]);

  const hasContent = hosts.length > 0 || Boolean(server);
  const remoteHosts = hosts.filter((host) => !host.isLocal);
  const onlineRemote = remoteHosts.filter(
    (host) => host.enabled && host.authorized && host.status === 'online'
  ).length;

  return (
    <section
      id={panelId}
      role="tabpanel"
      aria-labelledby={tabId}
      hidden={!active}
      className="ao-remote-panel"
      data-testid="remote-panel-hosts"
    >
      <div className="ao-remote-section-head">
        <div className="ao-remote-section-title">
          <h3>本机与已配对主机</h3>
          <span className="ao-remote-summary" aria-live="polite">
            {loading && !loaded
              ? '正在读取…'
              : `${hosts.length} 台 · 远程在线 ${onlineRemote}/${remoteHosts.length}`}
          </span>
        </div>
        <button
          type="button"
          className="ao-remote-button ao-remote-button-secondary ao-remote-button-small"
          disabled={loading}
          aria-busy={loading || undefined}
          onClick={() => void loadHosts()}
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      {loading && hasContent ? (
        <p className="ao-remote-status" role="status" aria-busy="true">
          正在刷新主机列表…
        </p>
      ) : null}

      {loading && !hasContent ? (
        <div className="ao-remote-state" role="status" aria-busy="true">
          正在读取主机列表…
        </div>
      ) : null}

      {error ? (
        <div className="ao-remote-alert" role="alert">
          <p>{error.message}</p>
          <button
            type="button"
            className="ao-remote-button ao-remote-button-secondary ao-remote-button-small"
            disabled={loading}
            onClick={() => void loadHosts()}
          >
            重试
          </button>
        </div>
      ) : null}

      {!loading && loaded && !error && hosts.length === 0 ? (
        <div className="ao-remote-state">
          <span className="ao-empty-star" aria-hidden="true">
            ✦
          </span>
          <span>还没有可用的主机记录。</span>
        </div>
      ) : null}

      {hosts.length > 0 ? (
        <div className="ao-remote-row-list" aria-label="主机列表">
          {hosts.map((host) => {
            const statusLabel = HOST_STATUS_LABELS[host.status] || host.status || '未知';
            const transportLabel =
              HOST_TRANSPORT_LABELS[host.transport] || host.transport || '未知';
            const scopeLabel = SCOPE_LABELS[host.scope] || host.scope || '未知';
            const statusTone =
              host.status === 'online'
                ? 'positive'
                : host.status === 'unauthorized'
                  ? 'danger'
                  : 'muted';
            const lastError = host.lastError
              ? REMOTE_ERROR_COPY[host.lastError] || host.lastError
              : '';
            return (
              <article
                key={host.id}
                className="ao-remote-row"
                aria-label={`${host.name} 主机`}
                data-host-id={host.id}
              >
                <div className="ao-remote-row-head">
                  <strong className="ao-remote-row-name">{host.name}</strong>
                  <span className="ao-remote-chip">{host.isLocal ? '本机' : '已配对'}</span>
                  <span className={`ao-remote-chip ao-remote-chip-${statusTone}`}>
                    {statusLabel}
                  </span>
                  {!host.enabled ? (
                    <span className="ao-remote-chip ao-remote-chip-warning">已停用</span>
                  ) : null}
                  {!host.authorized ? (
                    <span className="ao-remote-chip ao-remote-chip-danger">未授权</span>
                  ) : null}
                  <code className="ao-remote-id">{host.id}</code>
                </div>
                <dl className="ao-remote-meta-grid">
                  <div>
                    <dt>环境</dt>
                    <dd>{host.environment || '—'}</dd>
                  </div>
                  <div>
                    <dt>角色 / 类型</dt>
                    <dd>
                      {host.isLocal ? '本机' : '已配对'} · {host.kind || '—'}
                    </dd>
                  </div>
                  <div>
                    <dt>传输 / 平台</dt>
                    <dd>{transportLabel}</dd>
                  </div>
                  <div>
                    <dt>Scope</dt>
                    <dd>{scopeLabel}</dd>
                  </div>
                  <div className="ao-remote-meta-wide">
                    <dt>地址</dt>
                    <dd className="ao-remote-break">{host.endpoint || '—'}</dd>
                  </div>
                  {host.lastSeenAt || host.lastCheckedAt || host.updatedAt ? (
                    <div className="ao-remote-meta-wide">
                      <dt>最近状态</dt>
                      <dd>
                        {[
                          host.lastSeenAt ? `最后在线 ${formatRemoteTime(host.lastSeenAt)}` : '',
                          host.lastCheckedAt
                            ? `最后检查 ${formatRemoteTime(host.lastCheckedAt)}`
                            : '',
                          host.updatedAt ? `更新 ${formatRemoteTime(host.updatedAt)}` : ''
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </dd>
                    </div>
                  ) : null}
                </dl>
                {lastError ? <p className="ao-remote-inline-error">最近错误：{lastError}</p> : null}
              </article>
            );
          })}
        </div>
      ) : null}

      {server ? (
        <section className="ao-remote-subsection" aria-label="配对服务概况">
          <div className="ao-remote-section-head">
            <div className="ao-remote-section-title">
              <h3>配对服务</h3>
              <span className="ao-remote-summary">{server.enabled ? '已开启' : '已关闭'}</span>
            </div>
          </div>
          <dl className="ao-remote-meta-grid">
            <div>
              <dt>主机名</dt>
              <dd>{server.name || '—'}</dd>
            </div>
            <div>
              <dt>环境</dt>
              <dd>{server.environment || '未设置'}</dd>
            </div>
            <div>
              <dt>Host ID</dt>
              <dd className="ao-remote-break">{server.hostId || '—'}</dd>
            </div>
            <div className="ao-remote-meta-wide">
              <dt>Transport</dt>
              <dd>
                {server.transports.length
                  ? server.transports
                      .map((transport) => {
                        const label =
                          HOST_TRANSPORT_LABELS[transport.kind] || transport.kind || '未知';
                        const details = [
                          label,
                          transport.enabled ? '启用' : '停用',
                          transport.endpoint || (transport.configured ? '已配置' : '未配置')
                        ];
                        return details.join(' · ');
                      })
                      .join('；')
                  : '尚未配置 Transport'}
              </dd>
            </div>
            {server.updatedAt ? (
              <div className="ao-remote-meta-wide">
                <dt>更新时间</dt>
                <dd>{formatRemoteTime(server.updatedAt)}</dd>
              </div>
            ) : null}
          </dl>
        </section>
      ) : null}
    </section>
  );
}
