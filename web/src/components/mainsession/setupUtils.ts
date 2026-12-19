import type { AgentRuntimeInfo, ConfigureProviderInput, ProviderInfo } from '../../api/types';

export type SetupAgentState =
  'ready' | 'not_installed' | 'needs_login' | 'version_unusable' | 'permission_denied' | 'unknown';

interface SetupAgentLoginInfo {
  supported: boolean;
  commandLabel: string;
  command: string;
}

interface SetupAgentInstallInfo {
  kind: 'homebrew' | 'official-handoff';
  command: string;
  sourceUrl: string;
}

export interface SetupAgentView {
  id: string;
  name: string;
  state: SetupAgentState;
  found: boolean;
  available: boolean;
  version: string;
  path: string;
  reason: string;
  installCommand: string;
  loginCommand: string;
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

export type SetupProviderTestInput = {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  confirmBaseUrlChange?: boolean;
};

export interface BaseUrlHostChange {
  oldHost: string;
  newHost: string;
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
const HOST_CHARACTERS = new Set('abcdefghijklmnopqrstuvwxyz0123456789.:-[]');
const MAX_TEST_TEXT_LENGTH = 120;
const AGENT_STATE_LABELS: Record<SetupAgentState, string> = {
  ready: '已就绪',
  not_installed: '未安装',
  needs_login: '需要登录',
  version_unusable: '版本不可用',
  permission_denied: '权限不足',
  unknown: '未知'
};
const AGENT_STATES: ReadonlySet<string> = new Set(Object.keys(AGENT_STATE_LABELS));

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

function readAgentState(value: unknown): SetupAgentState | null {
  const state = readText(value, 40).toLowerCase();
  return AGENT_STATES.has(state) ? (state as SetupAgentState) : null;
}

function translateAgentReason(name: string, reason: string, state: SetupAgentState): string {
  const clean = compactInline(reason, 220);
  if (clean && containsChinese(clean)) return clean;

  switch (state) {
    case 'ready':
      return `${name} 已就绪，可创建主会话。`;
    case 'not_installed':
      return `${name} 尚未安装，请复制安装命令到终端执行，完成后刷新检测。`;
    case 'needs_login':
      return `${name} 尚未登录，请复制登录命令并在终端完成登录后刷新检测。`;
    case 'version_unusable':
      return `${name} 版本不可用，请升级到受支持的版本后刷新检测。`;
    case 'permission_denied':
      return `无法执行 ${name}，权限不足，请检查 CLI 文件权限。`;
    default:
      return `${name} 暂时无法确认就绪状态，请检查安装与登录状态后刷新检测。`;
  }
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

function inferAgentState(row: Record<string, unknown>): SetupAgentState {
  const explicit = readAgentState(row.state);
  if (explicit) return explicit;

  const availableValue = readBoolean(row.available);
  const foundValue = readBoolean(row.found);
  const reason = readText(row.reason).toLowerCase();
  if (availableValue === true) return 'ready';
  if (foundValue === false) return 'not_installed';
  if (/login|log in|sign in|auth|unauthorized|expired|登录|认证|未授权/.test(reason)) {
    return 'needs_login';
  }
  if (/version|unsupported|too old|版本|升级/.test(reason)) return 'version_unusable';
  if (/permission|denied|eacces|权限/.test(reason)) return 'permission_denied';
  if (/not installed|not found|missing|no such file|未安装|未找到|找不到/.test(reason)) {
    return 'not_installed';
  }
  return 'unknown';
}

function readAgentLoginInfo(value: unknown): SetupAgentLoginInfo | undefined {
  if (!isRecord(value)) return undefined;
  const command = readText(value.command, 1000);
  const supported = readBoolean(value.supported) ?? Boolean(command);
  const commandLabel = compactInline(value.commandLabel, 80) || '登录命令';
  return { supported, commandLabel, command };
}

function readAgentInstallInfo(value: unknown): SetupAgentInstallInfo | null {
  if (!isRecord(value)) return null;
  const command = readText(value.command, 1000);
  const sourceUrl = readText(value.sourceUrl, 500);
  if (!command && !sourceUrl) return null;
  const kind = readText(value.kind, 40) === 'homebrew' ? 'homebrew' : 'official-handoff';
  return { kind, command, sourceUrl };
}

function normalizeAgentRow(target: (typeof AGENT_SPECS)[number], source: unknown): SetupAgentView {
  const row = isRecord(source) ? source : {};
  const inferred = agentAvailability(row);
  const state = inferAgentState(row);
  const available = state === 'ready';
  const found = state === 'not_installed' ? false : state === 'unknown' ? inferred.found : true;
  const version = compactInline(row.version, 80) || '未检测到';
  const path = safeRawPath(row.path, 64) || '未检测到';
  const reason = translateAgentReason(target.name, readText(row.reason), state);
  const login = readAgentLoginInfo(row.login);
  const install = readAgentInstallInfo(row.install);
  const raw: AgentRuntimeInfo = {
    id: target.id,
    name: target.name,
    found,
    available,
    version: version === '未检测到' ? '' : version,
    path: path === '未检测到' ? '' : path,
    reason,
    state,
    ...(login ? { login } : {}),
    install
  };
  return {
    id: target.id,
    name: target.name,
    state,
    found,
    available,
    version,
    path,
    reason,
    installCommand: install?.command || '',
    loginCommand: login?.command || '',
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

export function agentStatusTone(
  agent: Pick<SetupAgentView, 'state'> | Record<string, unknown>
): 'success' | 'accent' | 'danger' | 'muted' {
  const record = isRecord(agent) ? agent : {};
  const state = readAgentState(record.state) || inferAgentState(record);
  if (state === 'ready') return 'success';
  if (state === 'needs_login') return 'accent';
  if (state === 'unknown') return 'muted';
  return 'danger';
}

export function formatAgentStatus(
  agent:
    | Pick<SetupAgentView, 'state'>
    | {
        state?: unknown;
        available?: unknown;
        found?: unknown;
        reason?: unknown;
      }
): string {
  const record = isRecord(agent) ? agent : {};
  const state = readAgentState(record.state) || inferAgentState(record);
  return AGENT_STATE_LABELS[state];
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

function baseUrlHost(value: unknown): string {
  const raw = readText(value, 500);
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.host.toLowerCase();
  } catch {
    return '';
  }
}

function providerHasApiKey(provider: unknown): boolean {
  const row = isRecord(provider) ? provider : {};
  if (readText(row.apiKey, 4096)) return true;
  const flags = normalizeProviderFlags(provider);
  if (flags.keyOptional) return false;
  if (['file', 'environment', 'env'].includes(flags.keySource)) return true;

  const explicit =
    readBoolean(row.hasApiKey) ?? readBoolean(row.apiKeyPresent) ?? readBoolean(row.hasKey);
  if (explicit !== undefined) return explicit;
  return flags.configured || flags.detected;
}

function providerBaseUrl(provider: unknown): string {
  if (!isRecord(provider)) return '';
  return readText(provider.baseUrl, 500);
}

export function getBaseUrlHostChange(
  provider: unknown,
  draftBaseUrl: unknown
): BaseUrlHostChange | null {
  if (!isRecord(provider) || !providerHasApiKey(provider)) return null;
  const existingBaseUrl = providerBaseUrl(provider);
  const oldHost = baseUrlHost(existingBaseUrl);
  if (!oldHost) return null;
  const draft = readText(draftBaseUrl, 500);
  const newHost = baseUrlHost(draft || existingBaseUrl);
  if (!newHost || oldHost === newHost) return null;
  return { oldHost, newHost };
}

export function needsBaseUrlConfirmation(provider: unknown, draftBaseUrl: unknown): boolean {
  return getBaseUrlHostChange(provider, draftBaseUrl) !== null;
}

function normalizeHostValue(value: unknown): string {
  const raw = readText(value, 500);
  if (!raw) return '';
  if (raw.includes('://')) return baseUrlHost(raw);
  const host = raw.split(/[/?#\s]/, 1)[0].toLowerCase();
  return host && [...host].every((character) => HOST_CHARACTERS.has(character)) ? host : '';
}

function findBaseUrlChangeFields(row: Record<string, unknown>): BaseUrlHostChange | null {
  const pairs: Array<[unknown, unknown]> = [
    [row.oldHost, row.newHost],
    [row.old_host, row.new_host],
    [row.fromHost, row.toHost],
    [row.from, row.to]
  ];
  for (const [oldValue, newValue] of pairs) {
    const oldHost = normalizeHostValue(oldValue);
    const newHost = normalizeHostValue(newValue);
    if (oldHost && newHost) return { oldHost, newHost };
  }
  return null;
}

export function isBaseUrlChangeConfirmationError(error: unknown): boolean {
  const row = isRecord(error) ? error : {};
  const details = isRecord(row.details) ? row.details : {};
  const code = (readText(row.code, 80) || readText(details.code, 80)).toLowerCase();
  const message = [
    readText(row.message, 2000),
    readText(row.error, 2000),
    readText(details.message, 2000),
    readText(details.error, 2000)
  ]
    .join(' ')
    .toLowerCase();
  return (
    code === 'base_url_change_confirmation_required' ||
    /confirmbaseurlchange|base_url_change_confirmation_required|changing the base url while an api key is stored/.test(
      message
    )
  );
}

export function extractBaseUrlChange(
  error: unknown,
  provider: unknown,
  draftBaseUrl: unknown
): BaseUrlHostChange | null {
  const row = isRecord(error) ? error : {};
  const details = isRecord(row.details) ? row.details : {};
  const fields = findBaseUrlChangeFields(row) || findBaseUrlChangeFields(details);
  if (fields) return fields;

  const message = [
    readText(row.message, 2000),
    readText(row.error, 2000),
    readText(details.message, 2000),
    readText(details.error, 2000)
  ]
    .filter(Boolean)
    .join(' ');
  const urlPair = /(https?:\/\/[^\s,;]+)\s*(?:->|→|=>)\s*(https?:\/\/[^\s,;]+)/i.exec(message);
  if (urlPair) {
    const oldHost = normalizeHostValue(urlPair[1]);
    const newHost = normalizeHostValue(urlPair[2]);
    if (oldHost && newHost) return { oldHost, newHost };
  }
  const pair =
    /(?:^|[\s(])(\[[0-9a-f:]+\](?::\d+)?|[a-z0-9.-]+(?::\d+)?)\s*(?:->|→|=>)\s*(\[[0-9a-f:]+\](?::\d+)?|[a-z0-9.-]+(?::\d+)?)(?=$|[\s);,])/i.exec(
      message
    );
  if (pair) {
    const oldHost = normalizeHostValue(pair[1]);
    const newHost = normalizeHostValue(pair[2]);
    if (oldHost && newHost) return { oldHost, newHost };
  }

  const hostChange = getBaseUrlHostChange(provider, draftBaseUrl);
  if (hostChange) return hostChange;

  const existingHost = baseUrlHost(providerBaseUrl(provider));
  const draftHost = baseUrlHost(readText(draftBaseUrl, 500) || providerBaseUrl(provider));
  if (existingHost && draftHost) return { oldHost: existingHost, newHost: draftHost };
  return null;
}

export function hasProviderDraft(
  draft: SetupProviderDraft,
  provider?: SetupProviderView | ProviderInfo | null
): boolean {
  if (draft.clearKey) return true;
  const apiKey = typeof draft.apiKey === 'string' ? draft.apiKey.trim() : '';
  if (apiKey) return true;
  const baseUrl = typeof draft.baseUrl === 'string' ? draft.baseUrl.trim() : '';
  const model = typeof draft.model === 'string' ? draft.model.trim() : '';
  if (!provider) return Boolean(baseUrl || model);
  const current: Record<string, unknown> = isRecord(provider) ? provider : {};
  const savedBaseUrl = readText(current.baseUrl, 500);
  const savedModel = readText(current.model, 200);
  return Boolean((baseUrl && baseUrl !== savedBaseUrl) || (model && model !== savedModel));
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

export function buildProviderTestPayload(
  draft: SetupProviderDraft,
  confirmBaseUrlChange = false
): SetupProviderTestInput {
  const payload: SetupProviderTestInput = {};
  const apiKey = typeof draft.apiKey === 'string' ? draft.apiKey.trim() : '';
  const baseUrl = typeof draft.baseUrl === 'string' ? draft.baseUrl.trim() : '';
  const model = typeof draft.model === 'string' ? draft.model.trim() : '';

  if (apiKey) payload.apiKey = apiKey;
  if (baseUrl) payload.baseUrl = baseUrl;
  if (model) payload.model = model;
  if (confirmBaseUrlChange) payload.confirmBaseUrlChange = true;
  return payload;
}

export function formatTestResult(response: unknown, providerId = '', unsaved = false): string {
  const row = isRecord(response) ? response : {};
  const model = compactInline(row.model, 80) || compactInline(row.provider, 80) || providerId;
  const text = compactInline(row.text, MAX_TEST_TEXT_LENGTH);
  const rawDuration =
    typeof row.durationMs === 'number'
      ? row.durationMs
      : typeof row.durationMs === 'string' && row.durationMs.trim()
        ? Number(row.durationMs)
        : NaN;
  const durationMs =
    Number.isFinite(rawDuration) && rawDuration >= 0 ? Math.round(rawDuration) : null;
  const asDraft = unsaved || readBoolean(row.draft) === true;
  const prefix = asDraft ? '草稿连接成功（未保存）' : '连接成功';
  const duration = durationMs === null ? '' : ` · 耗时 ${durationMs} ms`;
  return `${prefix}：${model || 'Provider'}${duration} · 返回：${text || '（无文本）'}`;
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
  if (
    code === 'base_url_change_confirmation_required' ||
    /confirmbaseurlchange|base_url_change_confirmation_required|changing the base url/.test(
      normalizedMessage
    )
  ) {
    return 'Base URL 主机已变化，请勾选确认后将现有密钥发送到新主机';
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
