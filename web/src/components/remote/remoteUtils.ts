import type {
  DeviceView,
  HostView,
  RemoteErrorView,
  ServerConfigView,
  SetupLastRunView,
  SetupView,
  TransportView
} from './remoteTypes';

export const SCOPE_LABELS: Record<string, string> = {
  read: '只读',
  supervised: '受监督',
  full: '完全'
};

export const HOST_STATUS_LABELS: Record<string, string> = {
  online: '在线',
  offline: '离线',
  unauthorized: '未授权'
};

export const HOST_TRANSPORT_LABELS: Record<string, string> = {
  local: '本机',
  lan: 'LAN',
  tailscale: 'Tailscale',
  ssh: 'SSH'
};

export const DEVICE_STATUS_LABELS: Record<string, string> = {
  pending: '待审批',
  approved: '已批准',
  rejected: '已拒绝',
  revoked: '已撤销'
};

export const SETUP_RUN_STATUS_LABELS: Record<string, string> = {
  not_configured: '未配置',
  pending: '等待执行',
  running: '执行中',
  succeeded: '成功',
  failed: '失败',
  reused: '已复用',
  skipped: '跳过'
};

export const REMOTE_ERROR_COPY: Record<string, string> = {
  host_not_found: '未找到目标主机；请刷新主机列表或检查环境名称。',
  remote_host_unreachable: '无法连接远程主机；请检查网络后手动重试。',
  host_ambiguous: '主机名称匹配到多个目标，请改用具体主机 ID 或环境标签。',
  remote_scope_denied: '当前授权 scope 不足，无法执行此操作。',
  remote_session_revoked: '远程会话已撤销，请重新配对并审批设备。',
  remote_project_invalid: '远程项目路径无效，请检查该主机的项目 setup path。',
  remote_worker_start_failed: '远程 Worker 启动失败；未在本机回退执行。',
  remote_worker_failed: '远程 Worker 运行失败；保留远端失败状态。',
  pairing_code_expired: '配对码已过期，请重新生成一次性配对码。',
  pairing_code_used: '配对码已使用；一次性配对码不能复用。',
  pairing_code_invalid: '配对码无效，请核对后重试。',
  pairing_payload_invalid: '配对载荷无效，请检查配对码或 QR 载荷。',
  pairing_payload_expired: '配对载荷已过期，请重新生成一次性配对码。',
  remote_disabled: '远程配对服务已关闭，请先在 Worker 放置中启用。',
  remote_host_offline: '目标主机离线或已停用。',
  remote_unauthorized: '远程认证无效，请重新配对或更新会话。',
  remote_session_expired: '远程会话已过期，请重新配对。',
  remote_transport_config: '远程传输配置不完整，请检查 endpoint 或 SSH 命令。',
  insecure_endpoint: '明文 HTTP 仅允许私有 LAN、Tailscale 或 loopback 地址。',
  environment_conflict: '环境标签已被其他主机占用。',
  environment_reserved: '环境名 local 为保留值，请使用其他名称。',
  bad_project_path: '项目 setup 路径必须是绝对路径。',
  bad_setup_mode: 'setup mode 必须是 run、inherit 或 skip。',
  claim_expired: '设备配对请求已过期，请重新生成配对码。',
  device_pending: '设备仍在等待审批。',
  device_revoked: '设备已撤销，不能继续使用。',
  device_not_found: '未找到该设备；请刷新设备列表。',
  remote_worktree_unsupported: '远程主机暂不支持 new-child worktree。',
  remote_bad_response: '远程主机返回了不完整或无效的响应。',
  bad_scope: '至少选择一个允许的 scope。',
  bad_pairing_ttl: '配对码有效期必须是 1–3600 秒之间的数字。',
  bad_endpoint: 'Endpoint 必须是合法的 http:// 或 https:// 地址。',
  bad_transport: 'Transport 必须是 lan、tailscale 或 ssh。',
  bad_transport_config: '传输配置不完整或包含不允许的凭据。',
  remote_unavailable: '当前 bridge 未启用远程主机功能。',
  timeout: '请求超时，请检查连接后重试。'
};

const TOKEN_PATTERN = /\bao_(?:pair|poll|sess)_[A-Za-z0-9_-]{8,}\b/g;
const BEARER_PATTERN = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi;
const KEY_VALUE_SECRET_PATTERN =
  /\b((?:access[_-]?token|session[_-]?token|token|secret|password|authorization)\s*[=:]\s*)([^\s,;"'&]+)/gi;
const URL_USERINFO_PATTERN = /(https?:\/\/)([^/@\s]+)@/gi;
const SENSITIVE_KEY_PATTERN =
  /token|secret|password|authorization|cookie|api[_-]?key|private[_-]?key|credential|hash|pairingcode|pairinguri|qrpayload/i;

export function redactText(value: unknown): string {
  return String(value ?? '')
    .replace(TOKEN_PATTERN, '[已脱敏]')
    .replace(BEARER_PATTERN, '$1[已脱敏]')
    .replace(KEY_VALUE_SECRET_PATTERN, (_match, prefix: string) => `${prefix}[已脱敏]`)
    .replace(URL_USERINFO_PATTERN, '$1[已脱敏]@');
}

export function containsCredentialLikeText(value: unknown): boolean {
  return redactText(value) !== String(value ?? '');
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return fallback;
}

export function asBoolean(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

export function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => redactText(item).trim())
    .filter(Boolean);
}

export function sanitizePublicValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redactText(value);
  if (Array.isArray(value)) {
    if (seen.has(value)) return [];
    seen.add(value);
    return value.map((item) => sanitizePublicValue(item, seen));
  }
  const row = asRecord(value);
  if (!row) return value;
  if (seen.has(row)) return {};
  seen.add(row);
  const out: Record<string, unknown> = {};
  Object.entries(row).forEach(([key, item]) => {
    if (SENSITIVE_KEY_PATTERN.test(key)) return;
    out[redactText(key)] = sanitizePublicValue(item, seen);
  });
  return out;
}

export function normalizeServer(value: unknown): ServerConfigView {
  const row = asRecord(sanitizePublicValue(value)) || {};
  const rawTransports = Array.isArray(row.transports) ? row.transports : [];
  const transports: TransportView[] = rawTransports
    .map((item) => {
      const entry = asRecord(item);
      if (!entry) return null;
      return {
        kind: asString(entry.kind, 'lan'),
        endpoint: asString(entry.endpoint),
        enabled: asBoolean(entry.enabled, true),
        configured: asBoolean(entry.configured, Boolean(asString(entry.endpoint)))
      };
    })
    .filter((item): item is TransportView => Boolean(item));
  return {
    enabled: asBoolean(row.enabled, false),
    hostId: asString(row.hostId),
    name: asString(row.name),
    environment: asString(row.environment),
    transports,
    pairingEnabled: asBoolean(row.pairingEnabled, asBoolean(row.enabled, false)),
    createdAt: asString(row.createdAt),
    updatedAt: asString(row.updatedAt)
  };
}

export function normalizeHost(value: unknown): HostView | null {
  const row = asRecord(sanitizePublicValue(value));
  if (!row) return null;
  const id = asString(row.id).trim();
  if (!id) return null;
  const isLocal = asBoolean(row.isLocal, id === 'local' || asString(row.transport) === 'local');
  return {
    id,
    name: asString(row.name, id) || id,
    environment: asString(row.environment, isLocal ? 'local' : id),
    kind: asString(row.kind, isLocal ? 'local' : 'paired'),
    transport: asString(row.transport, isLocal ? 'local' : 'lan'),
    endpoint: asString(row.endpoint),
    status: asString(row.status, isLocal ? 'online' : 'offline').toLowerCase(),
    scope: asString(row.scope, isLocal ? 'full' : 'read').toLowerCase(),
    scopes: asStringArray(row.scopes),
    authorized: asBoolean(row.authorized, true),
    isLocal,
    enabled: asBoolean(row.enabled, true),
    lastSeenAt: asString(row.lastSeenAt),
    lastCheckedAt: asString(row.lastCheckedAt),
    lastError: asString(row.lastError),
    createdAt: asString(row.createdAt),
    updatedAt: asString(row.updatedAt)
  };
}

export function normalizeHosts(value: unknown): HostView[] {
  if (!Array.isArray(value)) return [];
  return value.map(normalizeHost).filter((item): item is HostView => Boolean(item));
}

export function normalizeDevice(value: unknown): DeviceView | null {
  const row = asRecord(sanitizePublicValue(value));
  if (!row) return null;
  const id = asString(row.id).trim();
  if (!id) return null;
  return {
    id,
    name: asString(row.name, id) || id,
    status: asString(row.status, 'pending').toLowerCase(),
    requestedScope: asString(row.requestedScope, asString(row.scope)).toLowerCase(),
    allowedScopes: asStringArray(row.allowedScopes),
    grantedScope: asString(row.grantedScope).toLowerCase(),
    environment: asString(row.environment),
    platform: asString(row.platform),
    lastSeenAt: asString(row.lastSeenAt),
    createdAt: asString(row.createdAt),
    updatedAt: asString(row.updatedAt),
    approvedAt: asString(row.approvedAt),
    revokedAt: asString(row.revokedAt),
    claimExpiresAt: asString(row.claimExpiresAt)
  };
}

export function normalizeDevices(value: unknown): DeviceView[] {
  if (!Array.isArray(value)) return [];
  return value.map(normalizeDevice).filter((item): item is DeviceView => Boolean(item));
}

function normalizeLastRun(value: unknown): SetupLastRunView {
  const row = asRecord(sanitizePublicValue(value)) || {};
  const executed = typeof row.executed === 'boolean' ? row.executed : null;
  const reused = typeof row.reused === 'boolean' ? row.reused : null;
  return {
    dispatchId: asString(row.dispatchId),
    runId: asString(row.runId),
    status: asString(row.status).toLowerCase(),
    executed,
    reused,
    exitCode: row.exitCode === null || row.exitCode === undefined ? '' : asString(row.exitCode),
    error: asString(row.error),
    output: asString(row.output),
    endedAt: asString(row.endedAt)
  };
}

export function normalizeSetup(value: unknown): SetupView | null {
  const row = asRecord(sanitizePublicValue(value));
  if (!row) return null;
  const hostId = asString(row.hostId, 'local') || 'local';
  return {
    projectId: asString(row.projectId),
    hostId,
    hostName: asString(row.hostName, hostId) || hostId,
    environment: asString(row.environment, hostId),
    transport: asString(row.transport),
    command: asString(row.command),
    mode: asString(row.mode, 'run') || 'run',
    path: asString(row.path),
    enabled: asBoolean(row.enabled, true),
    createdAt: asString(row.createdAt),
    updatedAt: asString(row.updatedAt),
    lastRun: normalizeLastRun(row.lastRun)
  };
}

export function normalizeSetups(value: unknown): SetupView[] {
  if (!Array.isArray(value)) return [];
  return value.map(normalizeSetup).filter((item): item is SetupView => Boolean(item));
}

export function formatRemoteTime(value: string): string {
  const raw = value.trim();
  if (!raw) return '—';
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return redactText(raw);
  try {
    return new Date(ts).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return redactText(raw);
  }
}

export function describeRemoteError(err: unknown): RemoteErrorView {
  let code = '';
  let status = 0;
  let raw = '';
  let message = '';

  const errorRow = asRecord(err);
  if (errorRow) {
    code = asString(errorRow.code).trim();
    status = asNumber(errorRow.status);
    const payload = asRecord(errorRow.payload);
    if (payload) {
      code = code || asString(payload.code).trim();
      status = status || asNumber(payload.status);
      raw = asString(payload.error) || asString(payload.message);
    }
    if (!raw) raw = asString(errorRow.error) || asString(errorRow.message);
    if (!raw) message = asString(errorRow.message);
  } else {
    raw = asString(err);
  }

  raw = redactText(raw || message || '操作失败');
  if (code) {
    const prefixPattern = new RegExp(
      `^${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(?:\\(\\d+\\))?[：:]\\s*`,
      'i'
    );
    raw = raw.replace(prefixPattern, '');
  }

  const friendly = REMOTE_ERROR_COPY[code] || '';
  let formatted = '';
  if (friendly) {
    const meta = [code, status ? `HTTP ${status}` : ''].filter(Boolean).join(' · ');
    formatted = `${friendly}（${meta}）`;
    if (raw && raw !== friendly && !raw.includes(friendly)) formatted += `：${raw}`;
  } else if (code && status) {
    formatted = `${code}（HTTP ${status}）：${raw || '请求失败'}`;
  } else if (code) {
    formatted = `${code}：${raw || '请求失败'}`;
  } else if (status) {
    formatted = `HTTP ${status}：${raw || '请求失败'}`;
  } else {
    formatted = raw || '请求失败';
  }

  return { code, status, message: formatted, friendly, raw };
}

export function inlineRemoteError(code: string, raw: string, status = 400): RemoteErrorView {
  return describeRemoteError({ code, status, message: raw });
}
