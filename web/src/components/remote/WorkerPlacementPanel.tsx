import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api } from '../../api/client';
import type { HostView, RemoteErrorView, ServerConfigView } from './remoteTypes';
import {
  HOST_STATUS_LABELS,
  HOST_TRANSPORT_LABELS,
  SCOPE_LABELS,
  asRecord,
  containsCredentialLikeText,
  describeRemoteError,
  formatRemoteTime,
  inlineRemoteError,
  normalizeHosts,
  normalizeServer
} from './remoteUtils';

interface WorkerPlacementPanelProps {
  active: boolean;
  panelId: string;
  tabId: string;
}

interface PlacementForm {
  enabled: boolean;
  name: string;
  environment: string;
  transport: 'lan' | 'tailscale' | 'ssh';
  endpoint: string;
  sshCommand: string;
}

interface PlacementValidation {
  payload?: Record<string, unknown>;
  error?: RemoteErrorView;
}

const EMPTY_FORM: PlacementForm = {
  enabled: false,
  name: '',
  environment: '',
  transport: 'lan',
  endpoint: '',
  sshCommand: ''
};

function formFromServer(server: ServerConfigView): PlacementForm {
  const transport = server.transports[0];
  const kind =
    transport?.kind === 'ssh' || transport?.kind === 'tailscale' ? transport.kind : 'lan';
  return {
    enabled: server.enabled,
    name: server.name,
    environment: server.environment,
    transport: kind,
    endpoint: transport?.endpoint || '',
    sshCommand: ''
  };
}

function isPrivateOrLoopbackHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.ts.net')
  ) {
    return true;
  }
  if (host.includes(':')) {
    return host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe8');
  }
  const parts = host.split('.').map((part) => Number(part));
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false;
  }
  if (parts[0] === 127 || parts[0] === 10) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  return false;
}

function validateEndpoint(endpoint: string): RemoteErrorView | null {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    return inlineRemoteError('bad_endpoint', 'Endpoint 不是合法 URL', 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return inlineRemoteError('bad_endpoint', 'Endpoint 仅支持 http:// 或 https://', 400);
  }
  if (parsed.username || parsed.password) {
    return inlineRemoteError('bad_endpoint', 'Endpoint 不能携带用户名或密码', 400);
  }
  if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
    return inlineRemoteError(
      'bad_endpoint',
      'Endpoint 必须是不含路径、查询和片段的 origin URL',
      400
    );
  }
  if (parsed.protocol === 'http:' && !isPrivateOrLoopbackHost(parsed.hostname)) {
    return inlineRemoteError(
      'insecure_endpoint',
      '明文 HTTP 仅允许 loopback、私有 LAN 或 Tailscale 地址',
      400
    );
  }
  return null;
}

function buildPlacementPayload(form: PlacementForm): PlacementValidation {
  const name = form.name.trim();
  const environment = form.environment.trim();
  const endpoint = form.endpoint.trim();
  const sshCommand = form.sshCommand.trim();

  if (name.length > 120 || environment.length > 120) {
    return {
      error: inlineRemoteError('bad_transport_config', '主机名与环境标签不能超过 120 个字符', 400)
    };
  }
  if (environment.toLowerCase() === 'local') {
    return {
      error: inlineRemoteError('environment_reserved', 'environment local 为保留值', 400)
    };
  }

  const payload: Record<string, unknown> = {
    enabled: form.enabled,
    name,
    environment
  };

  if (form.transport === 'ssh') {
    if (!sshCommand) {
      return {
        error: inlineRemoteError('remote_transport_config', 'SSH 传输需要填写命令', 400)
      };
    }
    if (containsCredentialLikeText(sshCommand)) {
      return {
        error: inlineRemoteError(
          'bad_transport_config',
          'SSH 命令不能包含 token、Bearer 或密码等凭据',
          400
        )
      };
    }
    payload.transport = 'ssh';
    payload.command = sshCommand;
    return { payload };
  }

  if (form.enabled && !endpoint) {
    return {
      error: inlineRemoteError(
        'remote_transport_config',
        '启用远程配对服务时需要填写 Endpoint',
        400
      )
    };
  }
  if (endpoint) {
    const endpointError = validateEndpoint(endpoint);
    if (endpointError) return { error: endpointError };
  }
  if (endpoint || form.enabled) {
    payload.transport = form.transport;
    payload.endpoint = endpoint;
  }
  return { payload };
}

function targetAvailability(host: HostView): { available: boolean; reason: string } {
  if (host.isLocal) {
    return { available: true, reason: '本机目标无需远程认证。' };
  }
  if (!host.enabled) {
    return { available: false, reason: '主机已停用，无法作为 Worker 目标。' };
  }
  if (!host.authorized) {
    return { available: false, reason: '主机认证未授权，请重新配对。' };
  }
  if (host.scope !== 'supervised' && host.scope !== 'full') {
    return {
      available: false,
      reason: '远程 Worker 至少需要 supervised scope；当前主机仅为 read。'
    };
  }
  if (host.status !== 'online') {
    return {
      available: false,
      reason: `主机当前${HOST_STATUS_LABELS[host.status] || host.status || '不可用'}；派发前需连通探测通过。`
    };
  }
  return {
    available: true,
    reason: '主机在线且具备 supervised 及以上 scope；实际派发仍需在运行中选择任务。'
  };
}

export function WorkerPlacementPanel({ active, panelId, tabId }: WorkerPlacementPanelProps) {
  const baseId = useId();
  const [hosts, setHosts] = useState<HostView[]>([]);
  const [server, setServer] = useState<ServerConfigView | null>(null);
  const [form, setForm] = useState<PlacementForm>(EMPTY_FORM);
  const [selectedTargetId, setSelectedTargetId] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<RemoteErrorView | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<RemoteErrorView | null>(null);
  const [saveNotice, setSaveNotice] = useState('');

  const mountedRef = useRef(true);
  const loadRequestRef = useRef(0);
  const loadingRef = useRef(false);
  const savingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadRequestRef.current += 1;
      loadingRef.current = false;
      savingRef.current = false;
    };
  }, []);

  const loadPlacement = useCallback(async () => {
    if (loadingRef.current) return;
    const requestId = loadRequestRef.current + 1;
    loadRequestRef.current = requestId;
    loadingRef.current = true;
    setLoading(true);
    setLoadError(null);

    const configPromise =
      typeof api.getRemoteConfig === 'function'
        ? api.getRemoteConfig()
        : Promise.reject(new Error('getRemoteConfig unavailable'));
    const hostsPromise =
      typeof api.getHosts === 'function'
        ? api.getHosts()
        : Promise.reject(new Error('getHosts unavailable'));
    const [configResult, hostsResult] = await Promise.allSettled([configPromise, hostsPromise]);
    if (!mountedRef.current || loadRequestRef.current !== requestId) return;

    let nextServer: ServerConfigView | null = null;
    let nextHosts: HostView[] = [];
    if (configResult.status === 'fulfilled') {
      const payload = asRecord(configResult.value as unknown) || {};
      if (payload.server !== undefined) nextServer = normalizeServer(payload.server);
    }
    if (hostsResult.status === 'fulfilled') {
      const payload = asRecord(hostsResult.value as unknown) || {};
      nextHosts = normalizeHosts(payload.hosts);
      if (!nextServer && payload.remoteServer !== undefined) {
        nextServer = normalizeServer(payload.remoteServer);
      }
    }

    if (nextServer) {
      setServer(nextServer);
      setForm(formFromServer(nextServer));
    }
    setHosts(nextHosts);
    setSelectedTargetId((previous) => {
      if (nextHosts.some((host) => host.id === previous)) return previous;
      return nextHosts.find((host) => host.isLocal)?.id || nextHosts[0]?.id || '';
    });

    if (configResult.status === 'rejected' && hostsResult.status === 'rejected') {
      setLoadError({
        ...describeRemoteError(configResult.reason),
        message: `无法读取 Worker 放置配置：${describeRemoteError(configResult.reason).message}`
      });
    } else if (configResult.status === 'rejected') {
      const configError = describeRemoteError(configResult.reason);
      setLoadError({
        ...configError,
        message: `已读取主机目标，但配对服务配置读取失败：${configError.message}`
      });
    } else if (hostsResult.status === 'rejected') {
      const hostsError = describeRemoteError(hostsResult.reason);
      setLoadError({
        ...hostsError,
        message: `已读取配对服务配置，但主机能力读取失败：${hostsError.message}`
      });
    } else {
      setLoadError(null);
    }

    loadingRef.current = false;
    setLoading(false);
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!active || loaded) return;
    void loadPlacement();
  }, [active, loaded, loadPlacement]);

  async function savePlacementConfig() {
    if (savingRef.current) return;
    const validation = buildPlacementPayload(form);
    if (!validation.payload) {
      setSaveNotice('');
      setSaveError(
        validation.error || inlineRemoteError('bad_transport_config', '配置校验失败', 400)
      );
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    setSaveNotice('');
    try {
      const raw = (await api.saveRemoteConfig(validation.payload)) as unknown;
      if (!mountedRef.current) return;
      const payload = asRecord(raw) || {};
      if (payload.server !== undefined) {
        setServer(normalizeServer(payload.server));
      }
      setSaveNotice('远程配对服务配置已保存；实际 Worker 派发仍需在运行中选择任务。');
    } catch (err) {
      if (!mountedRef.current) return;
      setSaveNotice('');
      setSaveError(describeRemoteError(err));
    } finally {
      if (mountedRef.current) {
        savingRef.current = false;
        setSaving(false);
      }
    }
  }

  const selectedTarget = hosts.find((host) => host.id === selectedTargetId) || null;
  const availability = selectedTarget ? targetAvailability(selectedTarget) : null;
  const configEnabled = server?.enabled || form.enabled;

  return (
    <section
      id={panelId}
      role="tabpanel"
      aria-labelledby={tabId}
      hidden={!active}
      className="ao-remote-panel"
      data-testid="remote-panel-placement"
    >
      <div className="ao-remote-section-head">
        <div className="ao-remote-section-title">
          <h3>Worker 放置</h3>
          <span className="ao-remote-summary" aria-live="polite">
            {loading
              ? '正在读取…'
              : `${hosts.length} 个目标 · 配对服务${configEnabled ? '已开启' : '已关闭'}`}
          </span>
        </div>
        <button
          type="button"
          className="ao-remote-button ao-remote-button-secondary ao-remote-button-small"
          disabled={loading}
          aria-busy={loading || undefined}
          onClick={() => void loadPlacement()}
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      {loading && !loaded ? (
        <div className="ao-remote-state" role="status" aria-busy="true">
          正在读取主机能力与配对服务配置…
        </div>
      ) : null}

      {loading && loaded ? (
        <p className="ao-remote-status" role="status" aria-busy="true">
          正在刷新 Worker 放置信息…
        </p>
      ) : null}

      {loadError ? (
        <div className="ao-remote-alert" role="alert">
          <p>{loadError.message}</p>
          <button
            type="button"
            className="ao-remote-button ao-remote-button-secondary ao-remote-button-small"
            disabled={loading}
            onClick={() => void loadPlacement()}
          >
            重试
          </button>
        </div>
      ) : null}

      <section className="ao-remote-subsection" aria-label="Worker 目标能力">
        <div className="ao-remote-section-head">
          <div className="ao-remote-section-title">
            <h3>目标主机与能力</h3>
            <span className="ao-remote-summary">只读参考</span>
          </div>
        </div>
        {loaded && hosts.length === 0 && !loading ? (
          <div className="ao-remote-state">
            <span className="ao-empty-star" aria-hidden="true">
              ✦
            </span>
            <span>暂无可用的 Worker 目标主机信息。</span>
          </div>
        ) : null}
        {hosts.length > 0 ? (
          <>
            <label className="ao-remote-field" htmlFor={`${baseId}-target`}>
              <span>查看 Worker 目标</span>
              <select
                id={`${baseId}-target`}
                aria-label="查看 Worker 目标"
                value={selectedTargetId}
                onChange={(event) => setSelectedTargetId(event.target.value)}
              >
                {hosts.map((host) => (
                  <option key={host.id} value={host.id}>
                    {host.isLocal
                      ? '本机 · local'
                      : `${host.environment || host.id} · ${host.name} (${host.transport}, ${host.scope})`}
                  </option>
                ))}
              </select>
            </label>
            {selectedTarget && availability ? (
              <article className="ao-remote-row" aria-label="所选目标能力">
                <div className="ao-remote-row-head">
                  <strong className="ao-remote-row-name">{selectedTarget.name}</strong>
                  <span className="ao-remote-chip">{selectedTarget.isLocal ? '本机' : '远程'}</span>
                  <span
                    className={`ao-remote-chip ${
                      availability.available ? 'ao-remote-chip-positive' : 'ao-remote-chip-warning'
                    }`}
                  >
                    {availability.available ? '可查看 / 可准备' : '当前不可用'}
                  </span>
                  <code className="ao-remote-id">{selectedTarget.id}</code>
                </div>
                <dl className="ao-remote-meta-grid">
                  <div>
                    <dt>状态</dt>
                    <dd>
                      {HOST_STATUS_LABELS[selectedTarget.status] || selectedTarget.status || '未知'}
                    </dd>
                  </div>
                  <div>
                    <dt>Scope</dt>
                    <dd>
                      {SCOPE_LABELS[selectedTarget.scope] || selectedTarget.scope || '未知'}
                      {selectedTarget.scope ? `（${selectedTarget.scope}）` : ''}
                    </dd>
                  </div>
                  <div>
                    <dt>Transport</dt>
                    <dd>
                      {HOST_TRANSPORT_LABELS[selectedTarget.transport] ||
                        selectedTarget.transport ||
                        '未知'}
                    </dd>
                  </div>
                  <div>
                    <dt>环境</dt>
                    <dd>{selectedTarget.environment || '—'}</dd>
                  </div>
                  <div className="ao-remote-meta-wide">
                    <dt>地址</dt>
                    <dd className="ao-remote-break">{selectedTarget.endpoint || '—'}</dd>
                  </div>
                  {selectedTarget.updatedAt ? (
                    <div className="ao-remote-meta-wide">
                      <dt>更新时间</dt>
                      <dd>{formatRemoteTime(selectedTarget.updatedAt)}</dd>
                    </div>
                  ) : null}
                </dl>
                <p className="ao-remote-hint">{availability.reason}</p>
                <div className="ao-remote-actions">
                  <button
                    type="button"
                    className="ao-remote-button ao-remote-button-primary ao-remote-button-small"
                    disabled
                    title="请在具体运行中选择任务后派发；本页面不保存 Worker 放置结果。"
                  >
                    派发 Worker
                  </button>
                </div>
              </article>
            ) : null}
            <p className="ao-remote-hint">
              本页只展示目标能力并提供远程配对服务配置；不会伪造 Worker 派发或“已保存”的放置策略。
            </p>
          </>
        ) : null}
      </section>

      <section className="ao-remote-subsection" aria-label="远程配对服务配置">
        <div className="ao-remote-section-head">
          <div className="ao-remote-section-title">
            <h3>远程配对服务配置</h3>
            <span className="ao-remote-summary">
              {server ? (server.enabled ? '已开启' : '已关闭') : '尚未读取'}
            </span>
          </div>
        </div>

        <p className="ao-remote-hint">
          Worker 跨主机放置需要配对服务与至少 supervised scope；此表单只提交 `/remote/config`
          实际支持的字段。
        </p>

        <form
          className="ao-remote-config-form"
          onSubmit={(event) => {
            event.preventDefault();
            void savePlacementConfig();
          }}
          noValidate
        >
          <label className="ao-remote-check">
            <input
              type="checkbox"
              checked={form.enabled}
              disabled={saving}
              onChange={(event) => {
                setForm((previous) => ({ ...previous, enabled: event.target.checked }));
                setSaveError(null);
              }}
            />
            <span>启用远程配对服务</span>
          </label>

          <div className="ao-remote-form-grid">
            <label className="ao-remote-field">
              <span>主机名</span>
              <input
                type="text"
                aria-label="远程服务主机名"
                value={form.name}
                maxLength={120}
                autoComplete="off"
                disabled={saving}
                placeholder="Build Mac"
                onChange={(event) => {
                  const name = event.target.value;
                  setForm((previous) => ({ ...previous, name }));
                  setSaveError(null);
                }}
              />
            </label>
            <label className="ao-remote-field">
              <span>环境标签</span>
              <input
                type="text"
                aria-label="远程服务环境标签"
                value={form.environment}
                maxLength={120}
                autoComplete="off"
                disabled={saving}
                placeholder="build"
                onChange={(event) => {
                  const environment = event.target.value;
                  setForm((previous) => ({ ...previous, environment }));
                  setSaveError(null);
                }}
              />
            </label>
            <label className="ao-remote-field">
              <span>Transport</span>
              <select
                aria-label="配对服务 Transport"
                value={form.transport}
                disabled={saving}
                onChange={(event) => {
                  const next = event.target.value;
                  if (next !== 'lan' && next !== 'tailscale' && next !== 'ssh') return;
                  setForm((previous) => ({ ...previous, transport: next }));
                  setSaveError(null);
                }}
              >
                <option value="lan">LAN</option>
                <option value="tailscale">Tailscale</option>
                <option value="ssh">SSH</option>
              </select>
            </label>
            {form.transport === 'ssh' ? (
              <label className="ao-remote-field">
                <span>SSH 命令</span>
                <input
                  type="text"
                  aria-label="SSH 传输命令"
                  value={form.sshCommand}
                  maxLength={1000}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={saving}
                  placeholder="ssh build-host"
                  onChange={(event) => {
                    const sshCommand = event.target.value;
                    setForm((previous) => ({ ...previous, sshCommand }));
                    setSaveError(null);
                  }}
                />
              </label>
            ) : (
              <label className="ao-remote-field">
                <span>Endpoint</span>
                <input
                  type="url"
                  aria-label="配对服务 Endpoint"
                  value={form.endpoint}
                  maxLength={1000}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={saving}
                  placeholder="https://build.example.ts.net"
                  onChange={(event) => {
                    const endpoint = event.target.value;
                    setForm((previous) => ({ ...previous, endpoint }));
                    setSaveError(null);
                  }}
                />
              </label>
            )}
          </div>

          <p className="ao-remote-hint">
            SSH 命令由 bridge 单独校验且不会回传；如需更新 SSH 传输，请重新输入命令。
          </p>

          {saveError ? (
            <div className="ao-remote-alert" role="alert">
              <p>{saveError.message}</p>
              <button
                type="button"
                className="ao-remote-button ao-remote-button-secondary ao-remote-button-small"
                disabled={saving}
                onClick={() => void savePlacementConfig()}
              >
                重试
              </button>
            </div>
          ) : null}

          {saveNotice ? (
            <p className="ao-remote-notice" role="status" aria-live="polite">
              {saveNotice}
            </p>
          ) : null}

          <div className="ao-remote-actions">
            <button
              id={`${baseId}-save`}
              type="submit"
              className="ao-remote-button ao-remote-button-primary"
              disabled={saving}
              aria-busy={saving || undefined}
            >
              {saving ? '保存中…' : saveError ? '重试保存' : '保存配置'}
            </button>
          </div>
        </form>
      </section>
    </section>
  );
}
