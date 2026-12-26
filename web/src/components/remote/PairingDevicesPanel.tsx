import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api } from '../../api/client';
import {
  REMOTE_SCOPES,
  type DeviceAction,
  type DeviceView,
  type PairingSecretView,
  type RemoteErrorView,
  type RemoteScope
} from './remoteTypes';
import {
  DEVICE_STATUS_LABELS,
  SCOPE_LABELS,
  asRecord,
  asString,
  asStringArray,
  describeRemoteError,
  formatRemoteTime,
  inlineRemoteError,
  normalizeDevices
} from './remoteUtils';

interface PairingDevicesPanelProps {
  active: boolean;
  panelId: string;
  tabId: string;
}

const TTL_OPTIONS = [
  { value: 60, label: '1 分钟' },
  { value: 300, label: '5 分钟' },
  { value: 600, label: '10 分钟' },
  { value: 1800, label: '30 分钟' },
  { value: 3600, label: '60 分钟' }
] as const;

const SCOPE_RANK: Record<string, number> = { read: 0, supervised: 1, full: 2 };

function isRemoteScope(value: string): value is RemoteScope {
  return (REMOTE_SCOPES as readonly string[]).includes(value);
}

function formatCountdown(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function deviceScopeOptions(device: DeviceView): RemoteScope[] {
  const requested = isRemoteScope(device.requestedScope) ? device.requestedScope : 'read';
  const requestedRank = SCOPE_RANK[requested];
  const allowed = device.allowedScopes.length ? device.allowedScopes : [requested];
  return REMOTE_SCOPES.filter(
    (scope) => allowed.includes(scope) && SCOPE_RANK[scope] <= requestedRank
  );
}

function actionLabel(action: DeviceAction, busy: boolean): string {
  if (action === 'approve') return busy ? '批准中…' : '批准设备';
  if (action === 'reject') return busy ? '拒绝中…' : '拒绝';
  return busy ? '撤销中…' : '撤销设备';
}

export function PairingDevicesPanel({ active, panelId, tabId }: PairingDevicesPanelProps) {
  const baseId = useId();
  const [selectedScopes, setSelectedScopes] = useState<RemoteScope[]>(['read', 'supervised']);
  const [ttl, setTtl] = useState<number>(300);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [pairingError, setPairingError] = useState<RemoteErrorView | null>(null);
  const [pairingNotice, setPairingNotice] = useState('');
  const [pairing, setPairing] = useState<PairingSecretView | null>(null);
  const [pairingRemainingMs, setPairingRemainingMs] = useState(0);

  const [devices, setDevices] = useState<DeviceView[]>([]);
  const [devicesLoaded, setDevicesLoaded] = useState(false);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [devicesError, setDevicesError] = useState<RemoteErrorView | null>(null);
  const [devicesNotice, setDevicesNotice] = useState('');
  const [deviceBusy, setDeviceBusy] = useState<Record<string, DeviceAction>>({});
  const [deviceScopeSelections, setDeviceScopeSelections] = useState<Record<string, RemoteScope>>(
    {}
  );

  const mountedRef = useRef(true);
  const pairingRequestRef = useRef(0);
  const pairingBusyRef = useRef(false);
  const devicesRequestRef = useRef(0);
  const devicesLoadingRef = useRef(false);
  const deviceBusyRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    mountedRef.current = true;
    const busyIds = deviceBusyRef.current;
    return () => {
      mountedRef.current = false;
      pairingRequestRef.current += 1;
      devicesRequestRef.current += 1;
      pairingBusyRef.current = false;
      devicesLoadingRef.current = false;
      busyIds.clear();
    };
  }, []);

  const loadDevices = useCallback(async (preserveNotice = false, force = false) => {
    if (devicesLoadingRef.current && !force) return;
    const requestId = devicesRequestRef.current + 1;
    devicesRequestRef.current = requestId;
    devicesLoadingRef.current = true;
    setDevicesLoading(true);
    setDevicesError(null);
    if (!preserveNotice) setDevicesNotice('');
    try {
      const raw = (await api.getRemoteDevices()) as unknown;
      if (!mountedRef.current || devicesRequestRef.current !== requestId) return;
      const payload = asRecord(raw) || {};
      setDevices(normalizeDevices(payload.devices));
      setDevicesLoaded(true);
      setDevicesError(null);
    } catch (err) {
      if (!mountedRef.current || devicesRequestRef.current !== requestId) return;
      setDevicesError(describeRemoteError(err));
    } finally {
      if (mountedRef.current && devicesRequestRef.current === requestId) {
        devicesLoadingRef.current = false;
        setDevicesLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!active || devicesLoaded) return;
    void loadDevices();
  }, [active, devicesLoaded, loadDevices]);

  useEffect(() => {
    if (!pairing) return;
    let expired = false;
    const tick = () => {
      if (expired) return;
      const remaining = pairing.expiresAtMs - Date.now();
      if (remaining <= 0) {
        expired = true;
        setPairing(null);
        setPairingRemainingMs(0);
        setPairingNotice('配对码已过期并已清除。');
        setPairingError(null);
        return;
      }
      setPairingRemainingMs(remaining);
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => {
      expired = true;
      window.clearInterval(timer);
    };
  }, [pairing]);

  function clearPairing(message: string) {
    pairingRequestRef.current += 1;
    setPairing(null);
    setPairingRemainingMs(0);
    setPairingError(null);
    setPairingNotice(message);
  }

  function toggleScope(scope: RemoteScope, checked: boolean) {
    setSelectedScopes((previous) => {
      const next = checked
        ? Array.from(new Set([...previous, scope]))
        : previous.filter((item) => item !== scope);
      return REMOTE_SCOPES.filter((item) => next.includes(item));
    });
    setPairingError(null);
  }

  async function generatePairingCode() {
    if (pairingBusyRef.current) return;
    const scopes = REMOTE_SCOPES.filter((scope) => selectedScopes.includes(scope));
    if (!scopes.length) {
      setPairingError(inlineRemoteError('bad_scope', '至少选择一个允许的 scope', 400));
      setPairingNotice('');
      return;
    }
    if (!Number.isFinite(ttl) || ttl < 1 || ttl > 3600) {
      setPairingError(inlineRemoteError('bad_pairing_ttl', 'TTL 必须在 1–3600 秒之间', 400));
      setPairingNotice('');
      return;
    }

    const requestId = pairingRequestRef.current + 1;
    pairingRequestRef.current = requestId;
    pairingBusyRef.current = true;
    setPairingBusy(true);
    setPairing(null);
    setPairingRemainingMs(0);
    setPairingError(null);
    setPairingNotice('');

    try {
      const raw = (await api.createPairingCode({
        scopes,
        ttl,
        ttlSeconds: ttl
      })) as unknown;
      if (!mountedRef.current || pairingRequestRef.current !== requestId) return;
      const payload = asRecord(raw) || {};
      const code = asString(payload.code);
      const qrPayload = asString(payload.qrPayload) || asString(payload.pairingUri);
      if (!code || !qrPayload) {
        throw {
          code: 'remote_bad_response',
          status: 502,
          message: 'pairing response missing code or qrPayload'
        };
      }
      const parsedExpiry = Date.parse(asString(payload.expiresAt));
      const expiresAtMs = Number.isFinite(parsedExpiry) ? parsedExpiry : Date.now() + ttl * 1000;
      if (expiresAtMs <= Date.now()) {
        setPairing(null);
        setPairingNotice('配对码已过期并已清除。');
        return;
      }
      const host = asRecord(payload.host) || {};
      const responseScopes = asStringArray(payload.scopes);
      setPairing({
        code,
        qrPayload,
        expiresAtMs,
        scopes: responseScopes.length ? responseScopes : scopes,
        hostName: asString(host.name),
        environment: asString(host.environment),
        transport: asString(host.transport) || asString(payload.transport)
      });
      setPairingRemainingMs(expiresAtMs - Date.now());
      setPairingNotice('配对码已生成；仅本次显示，首次使用即失效，到期自动清除。');
    } catch (err) {
      if (!mountedRef.current || pairingRequestRef.current !== requestId) return;
      setPairingError(describeRemoteError(err));
      setPairingNotice('');
    } finally {
      if (mountedRef.current && pairingRequestRef.current === requestId) {
        pairingBusyRef.current = false;
        setPairingBusy(false);
      }
    }
  }

  async function copyPairingCode() {
    if (!pairing) return;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(pairing.code);
      if (!mountedRef.current) return;
      setPairingError(null);
      setPairingNotice('配对码已复制到剪贴板；请勿发送到不受信任的渠道。');
    } catch {
      if (!mountedRef.current) return;
      setPairingNotice('');
      setPairingError({
        code: '',
        status: 0,
        message: '复制失败，请手动选择配对码；不要将其发送到不受信任的渠道。',
        friendly: '',
        raw: 'clipboard unavailable'
      });
    }
  }

  async function runDeviceAction(device: DeviceView, action: DeviceAction) {
    if (deviceBusyRef.current.has(device.id)) return;
    const options = deviceScopeOptions(device);
    const selectedScope =
      deviceScopeSelections[device.id] && options.includes(deviceScopeSelections[device.id])
        ? deviceScopeSelections[device.id]
        : options[options.length - 1] || 'read';
    const body: Record<string, unknown> =
      action === 'approve'
        ? { scope: selectedScope }
        : {
            reason: action === 'reject' ? '已由用户在界面拒绝' : '已由用户在界面撤销'
          };

    deviceBusyRef.current.add(device.id);
    setDeviceBusy((previous) => ({ ...previous, [device.id]: action }));
    setDevicesError(null);
    setDevicesNotice('');

    try {
      await api.deviceAction(device.id, action, body);
      if (!mountedRef.current) return;
      const successMessage =
        action === 'approve'
          ? `已批准设备 ${device.name} · scope ${selectedScope}`
          : action === 'reject'
            ? `已拒绝设备 ${device.name}`
            : `已撤销设备 ${device.name} 的访问`;
      setDevicesNotice(successMessage);
      await loadDevices(true, true);
      if (mountedRef.current) setDevicesNotice(successMessage);
    } catch (err) {
      if (!mountedRef.current) return;
      setDevicesNotice('');
      setDevicesError(describeRemoteError(err));
    } finally {
      deviceBusyRef.current.delete(device.id);
      if (mountedRef.current) {
        setDeviceBusy((previous) => {
          if (!(device.id in previous)) return previous;
          const next = { ...previous };
          delete next[device.id];
          return next;
        });
      }
    }
  }

  const pendingCount = devices.filter((device) => device.status === 'pending').length;
  const approvedCount = devices.filter((device) => device.status === 'approved').length;
  const revokedCount = devices.filter(
    (device) => device.status === 'revoked' || device.status === 'rejected'
  ).length;

  return (
    <section
      id={panelId}
      role="tabpanel"
      aria-labelledby={tabId}
      hidden={!active}
      className="ao-remote-panel"
      data-testid="remote-panel-pairing"
    >
      <div className="ao-remote-split">
        <section className="ao-remote-section" aria-label="一次性配对码">
          <div className="ao-remote-section-head">
            <div className="ao-remote-section-title">
              <h3>一次性配对码</h3>
              <span className="ao-remote-summary">首次 claim 即失效</span>
            </div>
          </div>

          <div className="ao-remote-form-stack">
            <fieldset className="ao-remote-fieldset">
              <legend>允许的 scope</legend>
              <div className="ao-remote-inline-options">
                {REMOTE_SCOPES.map((scope) => (
                  <label key={scope} className="ao-remote-check">
                    <input
                      type="checkbox"
                      checked={selectedScopes.includes(scope)}
                      disabled={pairingBusy}
                      onChange={(event) => toggleScope(scope, event.target.checked)}
                    />
                    <span>
                      {scope} · {SCOPE_LABELS[scope]}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            <label className="ao-remote-field" htmlFor={`${baseId}-ttl`}>
              <span>有效期</span>
              <select
                id={`${baseId}-ttl`}
                aria-label="配对码有效期"
                value={ttl}
                disabled={pairingBusy}
                onChange={(event) => {
                  setTtl(Number(event.target.value));
                  setPairingError(null);
                }}
              >
                {TTL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}（{option.value} 秒）
                  </option>
                ))}
              </select>
            </label>
          </div>

          {pairingError ? (
            <div className="ao-remote-alert" role="alert">
              <p>{pairingError.message}</p>
              <button
                type="button"
                className="ao-remote-button ao-remote-button-secondary ao-remote-button-small"
                disabled={pairingBusy}
                onClick={() => void generatePairingCode()}
              >
                重试
              </button>
            </div>
          ) : null}

          {pairingNotice ? (
            <p className="ao-remote-notice" role="status" aria-live="polite">
              {pairingNotice}
            </p>
          ) : null}

          {pairingBusy ? (
            <div className="ao-remote-state" role="status" aria-busy="true">
              正在生成一次性配对码…
            </div>
          ) : pairing ? (
            <div className="ao-remote-secret" aria-label="一次性配对凭据">
              <div className="ao-remote-secret-head">
                <strong>一次性凭据 · 仅本次显示</strong>
                <span className="ao-remote-countdown">
                  剩余 {formatCountdown(pairingRemainingMs)}
                </span>
              </div>
              <div className="ao-remote-secret-block">
                <span className="ao-remote-secret-label">配对码</span>
                <code className="ao-remote-pairing-code" data-testid="pairing-code">
                  {pairing.code}
                </code>
              </div>
              <div className="ao-remote-secret-block">
                <span className="ao-remote-secret-label">配对载荷 / QR 文案</span>
                <pre className="ao-remote-pairing-payload" data-testid="pairing-payload">
                  {pairing.qrPayload}
                </pre>
              </div>
              <dl className="ao-remote-meta-grid">
                <div>
                  <dt>主机</dt>
                  <dd>{pairing.hostName || '—'}</dd>
                </div>
                <div>
                  <dt>环境 / 传输</dt>
                  <dd>
                    {[pairing.environment, pairing.transport].filter(Boolean).join(' · ') || '—'}
                  </dd>
                </div>
                <div className="ao-remote-meta-wide">
                  <dt>Scope</dt>
                  <dd>{pairing.scopes.join(', ') || '—'}</dd>
                </div>
              </dl>
              <div className="ao-remote-actions">
                <button
                  type="button"
                  className="ao-remote-button ao-remote-button-secondary ao-remote-button-small"
                  onClick={() => void copyPairingCode()}
                >
                  复制配对码
                </button>
                <button
                  type="button"
                  className="ao-remote-button ao-remote-button-danger ao-remote-button-small"
                  onClick={() =>
                    clearPairing('配对码与 QR 载荷已从界面清除并脱敏；需要时请重新生成。')
                  }
                >
                  清除并脱敏
                </button>
              </div>
            </div>
          ) : (
            <div className="ao-remote-state">
              <span className="ao-empty-star" aria-hidden="true">
                ✦
              </span>
              <span>尚未生成配对码。</span>
            </div>
          )}

          <div className="ao-remote-actions">
            <button
              type="button"
              className="ao-remote-button ao-remote-button-primary"
              disabled={pairingBusy}
              aria-busy={pairingBusy || undefined}
              onClick={() => void generatePairingCode()}
            >
              {pairingBusy ? '生成中…' : pairing ? '重新生成' : '生成配对码'}
            </button>
          </div>
        </section>

        <section className="ao-remote-section" aria-label="设备审批">
          <div className="ao-remote-section-head">
            <div className="ao-remote-section-title">
              <h3>设备审批</h3>
              <span className="ao-remote-summary" aria-live="polite">
                {pendingCount} 待审批 · {approvedCount} 已批准
                {revokedCount ? ` · ${revokedCount} 已撤销/拒绝` : ''}
              </span>
            </div>
            <button
              type="button"
              className="ao-remote-button ao-remote-button-secondary ao-remote-button-small"
              disabled={devicesLoading}
              aria-busy={devicesLoading || undefined}
              onClick={() => void loadDevices(false, true)}
            >
              {devicesLoading ? '刷新中…' : '刷新'}
            </button>
          </div>

          {devicesLoading && devicesLoaded ? (
            <p className="ao-remote-status" role="status" aria-busy="true">
              正在刷新设备列表…
            </p>
          ) : null}

          {devicesLoading && !devicesLoaded ? (
            <div className="ao-remote-state" role="status" aria-busy="true">
              正在读取设备…
            </div>
          ) : null}

          {devicesError ? (
            <div className="ao-remote-alert" role="alert">
              <p>{devicesError.message}</p>
              <button
                type="button"
                className="ao-remote-button ao-remote-button-secondary ao-remote-button-small"
                disabled={devicesLoading}
                onClick={() => void loadDevices(false, true)}
              >
                重试
              </button>
            </div>
          ) : null}

          {devicesNotice ? (
            <p className="ao-remote-notice" role="status" aria-live="polite">
              {devicesNotice}
            </p>
          ) : null}

          {devicesLoaded && !devicesLoading && !devicesError && devices.length === 0 ? (
            <div className="ao-remote-state">
              <span className="ao-empty-star" aria-hidden="true">
                ✦
              </span>
              <span>还没有设备配对记录。</span>
            </div>
          ) : null}

          {devices.length > 0 ? (
            <div className="ao-remote-row-list" aria-label="设备列表">
              {devices.map((device) => {
                const busyAction = deviceBusy[device.id];
                const busy = Boolean(busyAction);
                const statusLabel = DEVICE_STATUS_LABELS[device.status] || device.status || '未知';
                const statusTone =
                  device.status === 'approved'
                    ? 'positive'
                    : device.status === 'pending'
                      ? 'warning'
                      : 'muted';
                const options = deviceScopeOptions(device);
                const selectedScope =
                  deviceScopeSelections[device.id] &&
                  options.includes(deviceScopeSelections[device.id])
                    ? deviceScopeSelections[device.id]
                    : options[options.length - 1] || 'read';
                const lastEventAt = device.revokedAt || device.approvedAt || device.updatedAt;
                return (
                  <article
                    key={device.id}
                    className="ao-remote-row"
                    aria-label={`${device.name} 设备`}
                    aria-busy={busy || undefined}
                    data-device-id={device.id}
                  >
                    <div className="ao-remote-row-head">
                      <strong className="ao-remote-row-name">{device.name}</strong>
                      <span className={`ao-remote-chip ao-remote-chip-${statusTone}`}>
                        {statusLabel}
                      </span>
                      <code className="ao-remote-id">{device.id}</code>
                    </div>
                    <dl className="ao-remote-meta-grid">
                      {device.platform ? (
                        <div>
                          <dt>平台</dt>
                          <dd>{device.platform}</dd>
                        </div>
                      ) : null}
                      {device.environment ? (
                        <div>
                          <dt>环境</dt>
                          <dd>{device.environment}</dd>
                        </div>
                      ) : null}
                      <div>
                        <dt>请求 scope</dt>
                        <dd>{device.requestedScope || '—'}</dd>
                      </div>
                      <div>
                        <dt>允许 scope</dt>
                        <dd>{device.allowedScopes.join(', ') || '—'}</dd>
                      </div>
                      {device.grantedScope ? (
                        <div>
                          <dt>授权 scope</dt>
                          <dd>{device.grantedScope}</dd>
                        </div>
                      ) : null}
                      <div>
                        <dt>创建时间</dt>
                        <dd>{formatRemoteTime(device.createdAt)}</dd>
                      </div>
                      {lastEventAt ? (
                        <div>
                          <dt>最近变更</dt>
                          <dd>{formatRemoteTime(lastEventAt)}</dd>
                        </div>
                      ) : null}
                    </dl>

                    {device.status === 'pending' ? (
                      <div className="ao-remote-device-actions">
                        <label className="ao-remote-inline-field">
                          <span>批准 scope</span>
                          <select
                            aria-label={`批准 ${device.name} 的 scope`}
                            value={selectedScope}
                            disabled={busy}
                            onChange={(event) => {
                              const value = event.target.value;
                              if (!isRemoteScope(value)) return;
                              setDeviceScopeSelections((previous) => ({
                                ...previous,
                                [device.id]: value
                              }));
                            }}
                          >
                            {options.map((scope) => (
                              <option key={scope} value={scope}>
                                {scope} · {SCOPE_LABELS[scope]}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          className="ao-remote-button ao-remote-button-primary ao-remote-button-small"
                          disabled={busy}
                          aria-busy={busyAction === 'approve' || undefined}
                          onClick={() => void runDeviceAction(device, 'approve')}
                        >
                          {actionLabel('approve', busyAction === 'approve')}
                        </button>
                        <button
                          type="button"
                          className="ao-remote-button ao-remote-button-danger ao-remote-button-small"
                          disabled={busy}
                          aria-busy={busyAction === 'reject' || undefined}
                          onClick={() => void runDeviceAction(device, 'reject')}
                        >
                          {actionLabel('reject', busyAction === 'reject')}
                        </button>
                      </div>
                    ) : device.status === 'approved' ? (
                      <div className="ao-remote-actions">
                        <button
                          type="button"
                          className="ao-remote-button ao-remote-button-danger ao-remote-button-small"
                          disabled={busy}
                          aria-busy={busyAction === 'revoke' || undefined}
                          onClick={() => void runDeviceAction(device, 'revoke')}
                        >
                          {actionLabel('revoke', busyAction === 'revoke')}
                        </button>
                      </div>
                    ) : (
                      <p className="ao-remote-hint">
                        {device.status === 'rejected'
                          ? '该设备请求已被拒绝；如需恢复访问，请重新生成配对码。'
                          : '该设备访问已撤销；如需恢复访问，请重新生成配对码。'}
                      </p>
                    )}
                    {device.status === 'pending' && device.claimExpiresAt ? (
                      <p className="ao-remote-hint">
                        认领有效期至 {formatRemoteTime(device.claimExpiresAt)}
                      </p>
                    ) : null}
                  </article>
                );
              })}
            </div>
          ) : null}
        </section>
      </div>
    </section>
  );
}
