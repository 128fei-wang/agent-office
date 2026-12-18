import type { AgentRuntimeInfo, ConfigureProviderInput, ProviderInfo } from '../../api/types';

export interface SetupAgentView {
  id: string;
  name: string;
  found: boolean;
  available: boolean;
  version: string;
  path: string;
  reason: string;
  raw: AgentRuntimeInfo;
}

export interface SetupProviderView {
  id: string;
  name: string;
  configured: boolean;
  detected: boolean;
  keyOptional: boolean;
  keySource: string;
  authType: string;
  model: string;
  models: string[];
  baseUrl: string;
  note: string;
  optional: boolean;
  raw: ProviderInfo;
}

export interface SetupProviderDraft {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  clearKey?: boolean;
}

interface ProviderFlags {
  configured: boolean;
  detected: boolean;
  keyOptional: boolean;
  keySource: string;
}

const AGENT_SPECS: ReadonlyArray<{ id: string; name: string; missing: string }> = [
  {
    id: 'claude',
    name: 'Claude Code',
    missing: '未检测到 Claude Code CLI，请先安装并登录。'
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    missing: '未检测到 Codex CLI，请先安装并登录。'
  }
];

const PROVIDER_NAMES: Record<string, string> = {
  anthropic: 'Claude',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  nvidia: 'NVIDIA NIM'
};

const PROVIDER_PRIORITY: Record<string, number> = {
  anthropic: 0,
  openai: 1,
  deepseek: 2,
  nvidia: 3
};

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const MAX_TEST_TEXT_LENGTH = 120;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readText(value: unknown, maxLength = 500): string {
  if (typeof value === 'string') return value.trim().slice(0, maxLength);
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value).slice(0, maxLength);
  }
  return '';
}

function readBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
    return undefined;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
    if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  }
  return undefined;
}

function compactInline(value: unknown, maxLength: number): string {
  const text = readText(value, 4000).replace(/\s+/g, ' ').trim();
  if (text.length <= maxLength) return text;
  if (maxLength <= 1) return text.slice(0, Math.max(0, maxLength));
  return `${text.slice(0, maxLength - 1)}…`;
}

function containsChinese(value: string): boolean {
  return /[\u3400-\u9fff]/u.test(value);
}

function safeRawPath(value: unknown, maxLength: number): string {
  const raw = readText(value, 2000);
  if (!raw) return '';
  const path = raw
    .replace(/\/(?:Users|home)\/[^/\\]+/g, '~')
    .replace(/[A-Za-z]:\\Users\\[^\\]+/gi, '~');
  return truncateStart(path, maxLength);
}

function truncateStart(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  if (maxLength <= 1) return value.slice(-Math.max(0, maxLength));
  return `…${value.slice(-(maxLength - 1))}`;
}

function translateAgentReason(
  name: string,
  reason: string,
  found: boolean,
  available: boolean
): string {
  const clean = compactInline(reason, 220);
  if (available) return clean && containsChinese(clean) ? clean : '已就绪，可创建主会话。';
  if (clean && containsChinese(clean)) return clean;

  const lower = clean.toLowerCase();
  if (/not installed|not found|missing|no such file/.test(lower)) {
    return `${name} 尚未安装，请先安装官方 CLI 并登录。`;
  }
  if (/login|log in|sign in|auth|unauthorized|expired/.test(lower)) {
    return `${name} 尚未登录，请先完成登录后刷新检测。`;
  }
  if (/version|unsupported|too old/.test(lower)) {
    return `${name} 版本不受支持，请升级后刷新检测。`;
  }
  if (/permission|denied|eacces/.test(lower)) {
    return `无法执行 ${name}，请检查 CLI 文件权限。`;
  }
  if (!found) return `${name} 尚未安装，请先安装官方 CLI 并登录。`;
  return `${name} 暂时无法运行，请检查安装与登录状态。`;
}

function agentAvailability(row: Record<string, unknown>): {
  found: boolean;
  available: boolean;
} {
  const availableValue = readBoolean(row.available);
  const path = readText(row.path);
  const version = readText(row.version);
  const foundValue = readBoolean(row.found);
  const found = foundValue ?? (availableValue === true || Boolean(path || version));
  const available = found && (availableValue ?? true);
  return { found, available };
}

function normalizeAgentRow(target: (typeof AGENT_SPECS)[number], source: unknown): SetupAgentView {
  const row = isRecord(source) ? source : {};
  const { found, available } = agentAvailability(row);
  const version = compactInline(row.version, 80) || '未检测到';
  const path = safeRawPath(row.path, 64) || '未检测到';
  const reason = translateAgentReason(target.name, readText(row.reason), found, available);
  const raw: AgentRuntimeInfo = {
    id: target.id,
    name: target.name,
    found,
    available,
    version: version === '未检测到' ? '' : version,
    path: path === '未检测到' ? '' : path,
    reason
  };
  return {
    id: target.id,
    name: target.name,
    found,
    available,
    version,
    path,
    reason,
    raw
  };
}

function matchesAgent(target: (typeof AGENT_SPECS)[number], row: Record<string, unknown>): boolean {
  const id = readText(row.id).toLowerCase();
  const name = readText(row.name).toLowerCase();
  if (target.id === 'claude') {
    return id === 'claude' || id === 'claude-code' || id === 'anthropic' || name.includes('claude');
  }
  return id === 'codex' || id === 'codex-cli' || id === 'openai' || name.includes('codex');
}

export function listSetupAgents(rawAgents: unknown): SetupAgentView[] {
  const rows = Array.isArray(rawAgents)
    ? rawAgents.filter((item): item is Record<string, unknown> => isRecord(item))
    : [];
  return AGENT_SPECS.map((target) => {
    const source = rows.find((row) => matchesAgent(target, row));
    if (source) return normalizeAgentRow(target, source);
    return normalizeAgentRow(target, {
      id: target.id,
      name: target.name,
      found: false,
      available: false,
      reason: target.missing
    });
  });
}

export function formatAgentStatus(agent: SetupAgentView | AgentRuntimeInfo): string {
  if (agent.available) return '可用';
  if (agent.found === false) return '未安装';
  return '不可用';
}

export function sanitizeAgentPath(rawPath: unknown, maxLength = 64): string {
  if (maxLength <= 0) return '';
  return safeRawPath(rawPath, maxLength);
}

function normalizeProviderFlags(source: unknown): ProviderFlags {
  const row = isRecord(source) ? source : {};
  const keySource = readText(row.keySource).toLowerCase();
  const keyOptional = readBoolean(row.keyOptional) ?? false;
  const configuredValue = readBoolean(row.configured);
  const detected =
    readBoolean(row.detected) === true || keySource === 'environment' || keySource === 'env';
  const configured =
    configuredValue ??
    (keyOptional || keySource === 'file' || keySource === 'environment' || keySource === 'env');
  return { configured, detected, keyOptional, keySource };
}

function safeBaseUrl(value: unknown): string {
  const raw = readText(value, 500);
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.username || url.password) {
      url.username = '';
      url.password = '';
      return url.toString().replace(/\/$/, '');
    }
    return raw;
  } catch {
    return raw.replace(/\/\/[^/@\s]+@/, '//');
  }
}

function readModels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const models: string[] = [];
  for (const item of value) {
    const model = compactInline(item, 200);
    if (!model || seen.has(model)) continue;
    seen.add(model);
    models.push(model);
  }
  return models;
}

function normalizeProvider(source: unknown): SetupProviderView | null {
  if (!isRecord(source)) return null;
  const id = readText(source.id, 128);
  if (!id) return null;

  const flags = normalizeProviderFlags(source);
  const models = readModels(source.models);
  const model = compactInline(source.model, 200) || models[0] || '';
  const baseUrl = safeBaseUrl(source.baseUrl);
  const name = compactInline(source.name, 120) || PROVIDER_NAMES[id.toLowerCase()] || id;
  const note = compactInline(source.note, 180);
  const authType = readText(source.authType, 40);
  const optional = id.toLowerCase() !== 'anthropic' && id.toLowerCase() !== 'openai';
  const keyEnv = readText(source.keyEnv, 100);
  const baseSource = readText(source.baseSource, 40);
  const modelSource = readText(source.modelSource, 40);
  const vendor = compactInline(source.vendor, 100);
  const protocol = readText(source.protocol, 40);
  const local = readBoolean(source.local);
  const isDefault = readBoolean(source.default);

  // Whitelist public configuration fields so an accidental response key never enters UI state.
  const raw: ProviderInfo = {
    id,
    name,
    configured: flags.configured,
    detected: flags.detected,
    keyOptional: flags.keyOptional,
    keySource: flags.keySource,
    authType,
    baseUrl,
    model,
    note,
    models: [...models]
  };
  if (keyEnv) raw.keyEnv = keyEnv;
  if (baseSource) raw.baseSource = baseSource;
  if (modelSource) raw.modelSource = modelSource;
  if (vendor) raw.vendor = vendor;
  if (protocol) raw.protocol = protocol;
  if (typeof local === 'boolean') raw.local = local;
  if (typeof isDefault === 'boolean') raw.default = isDefault;

  return {
    id,
    name,
    configured: flags.configured,
    detected: flags.detected,
    keyOptional: flags.keyOptional,
    keySource: flags.keySource,
    authType,
    model,
    models,
    baseUrl,
    note,
    optional,
    raw
  };
}

export function listCodeProviders(rawProviders: unknown): SetupProviderView[] {
  const payload = isRecord(rawProviders) ? rawProviders : null;
  const rows = Array.isArray(rawProviders)
    ? rawProviders
    : payload && Array.isArray(payload.providers)
      ? payload.providers
      : [];
  const seen = new Set<string>();
  const normalized: Array<{ provider: SetupProviderView; index: number }> = [];
  rows.forEach((row, index) => {
    const provider = normalizeProvider(row);
    if (!provider) return;
    const key = provider.id.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    normalized.push({ provider, index });
  });
  normalized.sort((left, right) => {
    const leftPriority = PROVIDER_PRIORITY[left.provider.id.toLowerCase()] ?? 10;
    const rightPriority = PROVIDER_PRIORITY[right.provider.id.toLowerCase()] ?? 10;
    return leftPriority - rightPriority || left.index - right.index;
  });
  return normalized.map((item) => item.provider);
}

export function pickProvider(
  providers: ReadonlyArray<SetupProviderView>
): SetupProviderView | null {
  return (
    providers.find((provider) => provider.id.toLowerCase() === 'anthropic') ||
    providers.find((provider) => provider.id.toLowerCase() === 'openai') ||
    providers[0] ||
    null
  );
}

export function formatProviderStatus(provider: unknown): string {
  const flags = normalizeProviderFlags(provider);
  if (flags.keyOptional) return '仅需 Base URL';
  if (flags.detected) return '已检测环境变量';
  if (flags.configured || flags.keySource === 'file') return '已配置 API Key';
  return '未配置';
}

export function providerStatusTone(provider: unknown): 'success' | 'active' | 'muted' {
  const flags = normalizeProviderFlags(provider);
  if (flags.keyOptional || flags.detected) return 'active';
  if (flags.configured || flags.keySource === 'file') return 'success';
  return 'muted';
}

export function maskKey(provider: unknown): string {
  const flags = normalizeProviderFlags(provider);
  if (flags.keyOptional) return '***（无需 API Key）';
  if (flags.detected) return '***（环境变量，不回显）';
  if (flags.configured || flags.keySource === 'file') return '***（已保存，不回显）';
  return '***（未配置）';
}

export function validateBaseUrl(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return 'Base URL 必须是文本地址';
  const raw = value.trim();
  if (!raw) return '';
  if (/[\r\n\s]/.test(raw)) return 'Base URL 不能包含空格或换行';

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return 'Base URL 必须是有效的 http(s) 地址';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'Base URL 仅支持 http:// 或 https://';
  }
  if (!parsed.hostname) return 'Base URL 缺少主机名';
  if (parsed.username || parsed.password) return 'Base URL 不能包含用户名或密码';

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (parsed.protocol === 'http:' && !LOOPBACK_HOSTS.has(host)) {
    return '非本机 Base URL 必须使用 HTTPS';
  }
  return '';
}

export function buildConfigurePayload(draft: SetupProviderDraft): ConfigureProviderInput {
  const payload: ConfigureProviderInput = {};
  const apiKey = typeof draft.apiKey === 'string' ? draft.apiKey.trim() : '';
  const baseUrl = typeof draft.baseUrl === 'string' ? draft.baseUrl.trim() : '';
  const model = typeof draft.model === 'string' ? draft.model.trim() : '';

  if (draft.clearKey) payload.clearKey = true;
  else if (apiKey) payload.apiKey = apiKey;
  if (baseUrl) payload.baseUrl = baseUrl;
  if (model) payload.model = model;
  return payload;
}

export function formatTestResult(response: unknown, providerId = ''): string {
  const row = isRecord(response) ? response : {};
  const model = compactInline(row.model, 80) || compactInline(row.provider, 80) || providerId;
  const text = compactInline(row.text, MAX_TEST_TEXT_LENGTH);
  return `连接成功：${model || 'Provider'} · 返回：${text || '（无文本）'}`;
}

export function formatSetupError(error: unknown, fallback: string): string {
  const row = isRecord(error) ? error : {};
  const name = readText(row.name, 80);
  const code = readText(row.code, 80).toLowerCase();
  const message =
    typeof error === 'string' ? error : readText(row.message, 2000) || readText(row.error, 2000);
  const normalizedMessage = message.toLowerCase();
  const numericStatus =
    typeof row.status === 'number' && Number.isFinite(row.status)
      ? row.status
      : Number(/(?:http\s*)?(\d{3})/i.exec(message)?.[1] || 0);
  const status = Number.isFinite(numericStatus) ? numericStatus : 0;

  if (
    status === 401 ||
    ['unauthorized', 'session_expired', 'invalid_session'].includes(code) ||
    /\b401\b|unauthori[sz]ed|session expired/.test(normalizedMessage)
  ) {
    return '认证失败（401），请刷新工作台后重试';
  }
  if (status === 403 || code === 'forbidden' || /\b403\b|forbidden/.test(normalizedMessage)) {
    return '没有权限执行此操作（403）';
  }
  if (
    code === 'timeout' ||
    name.toLowerCase() === 'aborterror' ||
    /timeout|timed out|aborterror|请求超时/.test(normalizedMessage)
  ) {
    return '请求超时，请检查网络连接后重试';
  }
  if (
    code === 'network_error' ||
    /failed to fetch|networkerror|network request|econn|connection (?:failed|refused)|load failed/.test(
      normalizedMessage
    )
  ) {
    return '网络连接失败，请检查本地服务后重试';
  }
  if (
    ['provider_not_configured', 'missing_api_key'].includes(code) ||
    /missing api key|not configured/.test(normalizedMessage)
  ) {
    return '尚未配置可用 API Key，请填写密钥或使用已检测的环境变量';
  }
  if (code === 'unknown_provider' || /unknown provider/.test(normalizedMessage)) {
    return '未找到该 Provider，请刷新列表后重试';
  }
  if (/confirmbaseurlchange|changing the base url/.test(normalizedMessage)) {
    return '修改 Base URL 会改变密钥发送目标，请确认目标地址或先清空密钥';
  }
  if (/base url.*credentials|baseurl.*credentials/.test(normalizedMessage)) {
    return 'Base URL 不能包含用户名或密码';
  }
  if (/base url.*https|baseurl.*https/.test(normalizedMessage)) {
    return '非本机 Base URL 必须使用 HTTPS';
  }
  if (/base url|baseurl/.test(normalizedMessage)) {
    return 'Base URL 必须是有效的 http(s) 地址';
  }
  if (status === 429 || /rate.?limit|quota/.test(normalizedMessage)) {
    return 'Provider 请求过于频繁或额度不足，请稍后重试';
  }
  if (
    ['provider_call_failed', 'provider_config_failed'].includes(code) ||
    /provider returned|tls error|provider.*http 5\d\d|http 5\d\d.*provider/.test(normalizedMessage)
  ) {
    return 'Provider 连接失败，请检查 API Key、模型和 Base URL 后重试';
  }
  return fallback;
}
