import type {
  AgentPermissionForecast,
  AgentPermissionSettings,
  AgentTrustReceipt
} from '../../api/types';

export type PermissionScope = 'once' | 'session' | 'project' | 'user';
export type PermissionRuleScope = Exclude<PermissionScope, 'once'>;
export type PermissionRisk = 'low' | 'medium' | 'high';
export type PermissionRuleAction = 'allow' | 'deny';
export type PermissionAuditFilter = 'all' | 'allow' | 'deny' | 'auto_allow' | 'rules';

export interface PermissionRule {
  id: string;
  scope: PermissionRuleScope;
  action: PermissionRuleAction | '';
  toolKey: string;
  resourceKey: string;
  resourceLabel: string;
  workspaceId?: string;
  sessionId?: string;
  risk: PermissionRisk | '';
  createdAt: string;
  expiresAt?: string;
  version: number;
}

export interface PermissionAuditEntry {
  seq: number;
  ts: string;
  auditId: string;
  sessionId: string;
  workspaceId: string;
  event: string;
  requestId?: string;
  requestVersion?: string;
  toolKey?: string;
  risk?: PermissionRisk;
  resourceHash?: string;
  resourcePreview?: string;
  decision?: string;
  scope?: PermissionScope;
  ruleId?: string;
  permissionMode?: string;
  model?: string;
  effort?: string;
  applyAt?: string;
  prevHash: string;
  hash: string;
}

export interface PermissionRuleGroup {
  scope: PermissionRuleScope;
  label: string;
  rules: PermissionRule[];
}

const RULE_SCOPE_ORDER: PermissionRuleScope[] = ['session', 'project', 'user'];

const EVENT_LABELS: Record<string, string> = {
  requested: '请求',
  resolved: '决定',
  rule_created: '规则创建',
  rule_revoked: '规则撤销',
  stale: '已过期',
  runtime_changed: '运行时变更',
  unknown: '未知事件'
};

const DECISION_LABELS: Record<string, string> = {
  allow: '允许',
  deny: '拒绝',
  auto_allow: '自动放行',
  stale: '已过期',
  expired: '已过期'
};

const SCOPE_LABELS: Record<string, string> = {
  once: '仅本次',
  session: '本会话',
  project: '本项目',
  user: '用户'
};

const RISK_LABELS: Record<string, string> = {
  low: '低风险',
  medium: '中风险',
  high: '高风险',
  unknown: '未知风险'
};

const ACTION_LABELS: Record<string, string> = {
  allow: '允许',
  deny: '拒绝'
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function integerOr(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

function extractList(value: unknown, keys: readonly string[]): unknown[] {
  if (Array.isArray(value)) return value;
  if (!isRecord(value)) return [];

  for (const key of keys) {
    const candidate = value[key];
    if (Array.isArray(candidate)) return candidate;
  }

  if (isRecord(value.data)) {
    for (const key of keys) {
      const candidate = value.data[key];
      if (Array.isArray(candidate)) return candidate;
    }
  }

  return [];
}

function parseScope(value: unknown): PermissionScope | null {
  const normalized = normalizeText(value).toLowerCase();
  if (
    normalized === 'once' ||
    normalized === 'session' ||
    normalized === 'project' ||
    normalized === 'user'
  ) {
    return normalized;
  }
  return null;
}

function parseRisk(value: unknown): PermissionRisk | null {
  const normalized = normalizeText(value).toLowerCase();
  if (normalized === 'low' || normalized === 'medium' || normalized === 'high') {
    return normalized;
  }
  return null;
}

function normalizeRule(value: unknown): PermissionRule | null {
  if (!isRecord(value)) return null;

  const id = normalizeText(value.id) || normalizeText(value.ruleId);
  const scope = parseScope(value.scope);
  if (!id || !scope || scope === 'once') return null;

  const actionRaw = normalizeText(value.action).toLowerCase();
  const action: PermissionRuleAction | '' =
    actionRaw === 'allow' || actionRaw === 'deny' ? actionRaw : '';
  const risk = parseRisk(value.risk);
  const rule: PermissionRule = {
    id,
    scope,
    action,
    toolKey: normalizeText(value.toolKey) || normalizeText(value.toolName) || '未知工具',
    resourceKey: normalizeText(value.resourceKey),
    resourceLabel:
      normalizeText(value.resourceLabel) ||
      normalizeText(value.resourcePreview) ||
      normalizeText(value.resourceKey) ||
      '未提供资源摘要',
    risk: risk || '',
    createdAt: normalizeText(value.createdAt) || normalizeText(value.ts),
    version: integerOr(value.version, 0)
  };

  const workspaceId = normalizeText(value.workspaceId);
  if (workspaceId) rule.workspaceId = workspaceId;
  const sessionId = normalizeText(value.sessionId);
  if (sessionId) rule.sessionId = sessionId;
  const expiresAt = normalizeText(value.expiresAt);
  if (expiresAt) rule.expiresAt = expiresAt;

  return rule;
}

export function normalizePermissionRules(value: unknown): PermissionRule[] {
  const seen = new Set<string>();
  const rules: PermissionRule[] = [];

  for (const raw of extractList(value, ['rules', 'items'])) {
    const rule = normalizeRule(raw);
    if (!rule || seen.has(rule.id)) continue;
    seen.add(rule.id);
    rules.push(rule);
  }

  return rules;
}

interface SortableAuditEntry {
  entry: PermissionAuditEntry;
  index: number;
  timestamp: number | null;
}

function normalizeAuditEntry(value: unknown, index: number): PermissionAuditEntry {
  const row = isRecord(value) ? value : {};
  const seq = integerOr(row.seq, 0);
  const rawAuditId = normalizeText(row.auditId) || normalizeText(row.id);
  const auditId =
    rawAuditId || (seq > 0 ? `seq-${seq}` : `entry-${String(index + 1).padStart(2, '0')}`);
  const risk = parseRisk(row.risk);
  const scope = parseScope(row.scope);

  const entry: PermissionAuditEntry = {
    seq,
    ts:
      normalizeText(row.ts) ||
      normalizeText(row.createdAt) ||
      normalizeText(row.timestamp) ||
      normalizeText(row.at),
    auditId,
    sessionId: normalizeText(row.sessionId),
    workspaceId: normalizeText(row.workspaceId),
    event: normalizeText(row.event).toLowerCase() || 'unknown',
    prevHash: normalizeText(row.prevHash),
    hash: normalizeText(row.hash)
  };

  if (risk) entry.risk = risk;
  if (scope) entry.scope = scope;

  const requestId = normalizeText(row.requestId);
  if (requestId) entry.requestId = requestId;
  const requestVersion = normalizeText(row.requestVersion);
  if (requestVersion) entry.requestVersion = requestVersion;
  const toolKey = normalizeText(row.toolKey);
  if (toolKey) entry.toolKey = toolKey;
  const resourceHash = normalizeText(row.resourceHash);
  if (resourceHash) entry.resourceHash = resourceHash;
  const resourcePreview = normalizeText(row.resourcePreview);
  if (resourcePreview) entry.resourcePreview = resourcePreview;
  const decision = normalizeText(row.decision).toLowerCase();
  if (decision) entry.decision = decision;
  const ruleId = normalizeText(row.ruleId);
  if (ruleId) entry.ruleId = ruleId;
  const permissionMode = normalizeText(row.permissionMode);
  if (permissionMode) entry.permissionMode = permissionMode;
  const model = normalizeText(row.model);
  if (model) entry.model = model;
  const effort = normalizeText(row.effort);
  if (effort) entry.effort = effort;
  const applyAt = normalizeText(row.applyAt);
  if (applyAt) entry.applyAt = applyAt;

  return entry;
}

export function normalizeAuditEntries(value: unknown): PermissionAuditEntry[] {
  const list = extractList(value, ['entries', 'items']);
  const seen = new Set<string>();
  const sortable: SortableAuditEntry[] = [];

  list.forEach((raw, index) => {
    if (!isRecord(raw)) return;
    const entry = normalizeAuditEntry(raw, index);
    if (seen.has(entry.auditId)) return;
    seen.add(entry.auditId);
    const parsed = entry.ts ? Date.parse(entry.ts) : Number.NaN;
    sortable.push({
      entry,
      index,
      timestamp: Number.isFinite(parsed) ? parsed : null
    });
  });

  sortable.sort((left, right) => {
    if (left.timestamp !== null && right.timestamp !== null) {
      if (left.timestamp !== right.timestamp) return right.timestamp - left.timestamp;
    } else if (left.timestamp !== null) {
      return -1;
    } else if (right.timestamp !== null) {
      return 1;
    }

    if (left.entry.seq !== right.entry.seq) return right.entry.seq - left.entry.seq;
    return left.index - right.index;
  });

  return sortable.map((item) => item.entry);
}

export function permissionEventLabel(event: unknown): string {
  const raw = normalizeText(event).toLowerCase();
  if (!raw) return '未知事件';
  return EVENT_LABELS[raw] || raw;
}

export function permissionDecisionLabel(decision: unknown): string {
  const raw = normalizeText(decision).toLowerCase();
  if (!raw) return '未提供';
  return DECISION_LABELS[raw] || raw;
}

export function permissionScopeLabel(scope: unknown): string {
  const raw = normalizeText(scope).toLowerCase();
  if (!raw) return '未提供';
  return SCOPE_LABELS[raw] || raw;
}

export function permissionRiskLabel(risk: unknown): string {
  const raw = normalizeText(risk).toLowerCase();
  if (!raw) return '未知风险';
  return RISK_LABELS[raw] || raw;
}

export function permissionActionLabel(action: unknown): string {
  const raw = normalizeText(action).toLowerCase();
  if (!raw) return '未提供';
  return ACTION_LABELS[raw] || raw;
}

export function groupRulesByScope(rules: readonly PermissionRule[]): PermissionRuleGroup[] {
  const buckets: Record<PermissionRuleScope, PermissionRule[]> = {
    session: [],
    project: [],
    user: []
  };

  for (const rule of rules) {
    if (rule.scope === 'session' || rule.scope === 'project' || rule.scope === 'user') {
      buckets[rule.scope].push(rule);
    }
  }

  return RULE_SCOPE_ORDER.map((scope) => ({
    scope,
    label: permissionScopeLabel(scope),
    rules: buckets[scope]
  })).filter((group) => group.rules.length > 0);
}

export function filterAuditEntries(
  entries: readonly PermissionAuditEntry[],
  filter: PermissionAuditFilter | string
): PermissionAuditEntry[] {
  const normalized = normalizeText(filter).toLowerCase();

  if (!normalized || normalized === 'all') return [...entries];

  if (normalized === 'allow') {
    return entries.filter((entry) => entry.decision === 'allow');
  }
  if (normalized === 'deny') {
    return entries.filter((entry) => entry.decision === 'deny');
  }
  if (normalized === 'auto_allow' || normalized === 'auto') {
    return entries.filter((entry) => entry.decision === 'auto_allow');
  }
  if (normalized === 'rules' || normalized === 'rule') {
    return entries.filter(
      (entry) => entry.event === 'rule_created' || entry.event === 'rule_revoked'
    );
  }

  return [...entries];
}

export function formatPermissionTime(value: unknown): string {
  const raw = normalizeText(value);
  if (!raw) return '时间未知';

  const timestamp = Date.parse(raw);
  if (!Number.isFinite(timestamp)) return raw;

  const date = new Date(timestamp);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export interface PermissionSettingsState {
  autoAllowAll: boolean;
  autoAllowHighRisk: boolean;
  trustUntil: string | null;
  trustRemainingSeconds: number | null;
  trustExpired: boolean;
  lastReceipt: AgentTrustReceipt | null;
}

export type PermissionTrustTtl = 0 | 30 | 60;

export const EMPTY_PERMISSION_SETTINGS: PermissionSettingsState = {
  autoAllowAll: false,
  autoAllowHighRisk: true,
  trustUntil: null,
  trustRemainingSeconds: null,
  trustExpired: false,
  lastReceipt: null
};

export interface MergePermissionSettingsOptions {
  autoAllowAll?: boolean;
  autoAllowHighRisk?: boolean;
  trustUntil?: string | null;
  trustRemainingSeconds?: number | null;
  trustExpired?: boolean;
  receipt?: unknown;
}

export function formatPermissionDuration(value: unknown): string {
  const parsed = Number(value);
  const seconds = Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0;
  if (seconds < 60) return `${seconds} 秒`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${hours} 小时 ${minutes} 分钟`;
}

export function formatTrustCountdown(value: unknown): string {
  const parsed = Number(value);
  const seconds = Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}

export function trustRemainingSecondsFor(trustUntil: unknown, now = Date.now()): number | null {
  const raw = normalizeText(trustUntil);
  if (!raw) return null;
  const until = Date.parse(raw);
  if (!Number.isFinite(until)) return null;
  return Math.max(0, Math.floor((until - now) / 1000));
}

export function permissionTrustTtlMinutes(
  trustUntil: unknown,
  remainingSeconds?: number | null,
  now = Date.now()
): PermissionTrustTtl {
  const remaining =
    typeof remainingSeconds === 'number' && Number.isFinite(remainingSeconds)
      ? Math.max(0, Math.floor(remainingSeconds))
      : trustRemainingSecondsFor(trustUntil, now);
  if (remaining === null || remaining <= 0) return 0;
  return remaining <= 1800 ? 30 : 60;
}

export function normalizeTrustReceipt(value: unknown): AgentTrustReceipt | null {
  if (!isRecord(value)) return null;
  const reasonRaw = normalizeText(value.reason).toLowerCase();
  const reason: AgentTrustReceipt['reason'] = reasonRaw === 'expired' ? 'expired' : 'user';
  return {
    startedAt: normalizeText(value.startedAt),
    endedAt: normalizeText(value.endedAt),
    durationSeconds: Math.max(0, integerOr(value.durationSeconds, 0)),
    predictedRequests: Math.max(0, integerOr(value.predictedRequests, 0)),
    predictedHighRisk: Math.max(0, integerOr(value.predictedHighRisk, 0)),
    actualAutoAllowed: Math.max(0, integerOr(value.actualAutoAllowed, 0)),
    actualHighRisk: Math.max(0, integerOr(value.actualHighRisk, 0)),
    byTool: Array.isArray(value.byTool)
      ? value.byTool.filter(isRecord).map((row) => ({
          toolKey: normalizeText(row.toolKey) || 'unknown',
          count: Math.max(0, integerOr(row.count, 0)),
          highRisk: Math.max(0, integerOr(row.highRisk, 0))
        }))
      : [],
    reason
  };
}

export function permissionTrustReceiptText(
  receipt: AgentTrustReceipt | null | undefined,
  options: { compact?: boolean } = {}
): string {
  if (!receipt) return '';
  const predicted = Math.max(0, integerOr(receipt.predictedRequests, 0));
  const predictedHigh = Math.max(0, integerOr(receipt.predictedHighRisk, 0));
  const actual = Math.max(0, integerOr(receipt.actualAutoAllowed, 0));
  const actualHigh = Math.max(0, integerOr(receipt.actualHighRisk, 0));
  if (options.compact) {
    return `上次信任回执：推演 ${predicted}（高风险 ${predictedHigh}）· 实际放行 ${actual}（高风险 ${actualHigh}）`;
  }
  const prefix = receipt.reason === 'expired' ? '信任到期自动收回 · ' : '';
  return `${prefix}上次信任回执：推演 ${predicted} 次（高风险 ${predictedHigh}）· 实际自动放行 ${actual} 次（高风险 ${actualHigh}）· 持续 ${formatPermissionDuration(receipt.durationSeconds)}`;
}

export function permissionForecastConfidenceLabel(confidence: unknown): string {
  const raw = normalizeText(confidence).toLowerCase();
  if (raw === 'low') return '低';
  if (raw === 'medium') return '中';
  if (raw === 'high') return '高';
  return '无样本';
}

export function permissionForecastSummary(
  forecast: AgentPermissionForecast | null | undefined,
  allowHighRisk: boolean
): string {
  if (!forecast) return '';
  const sampleSize = Math.max(0, integerOr(forecast.sampleSize, 0));
  if (sampleSize === 0) return '过去 7 天暂无权限请求记录，暂无可推演的样本。';
  const windowDays = Math.max(1, integerOr(forecast.windowDays, 7));
  const scope = forecast.scopeUsed === 'session' ? '本会话' : '全部会话';
  const requests = Math.max(0, integerOr(forecast.requests, 0));
  const all = forecast.predicted?.ifAutoAllowAll || {
    autoAllowed: 0,
    autoAllowedHighRisk: 0
  };
  const safe = forecast.predicted?.ifSafeOnly || { autoAllowed: 0, stillAsk: 0 };
  const decision = allowHighRisk
    ? `开启后约自动放行 ${Math.max(0, integerOr(all.autoAllowed, 0))} 次，其中高风险 ${Math.max(
        0,
        integerOr(all.autoAllowedHighRisk, 0)
      )} 次`
    : `仅低 / 中风险约自动放行 ${Math.max(0, integerOr(safe.autoAllowed, 0))} 次，仍有 ${Math.max(
        0,
        integerOr(safe.stillAsk, 0)
      )} 次高风险需你确认`;
  let summary = `按过去 ${windowDays} 天（${scope}）${requests} 次请求推演：${decision}`;
  const avg = forecast.avgDecisionSeconds;
  if (typeof avg === 'number' && Number.isFinite(avg)) {
    summary += `；过去人工平均等待 ${avg} 秒`;
  }
  return `${summary}。`;
}

export function permissionForecastToolLabel(tool: {
  toolKey?: unknown;
  count?: unknown;
  highRisk?: unknown;
}): string {
  const toolKey = normalizeText(tool.toolKey) || 'unknown';
  const count = Math.max(0, integerOr(tool.count, 0));
  const highRisk = Math.max(0, integerOr(tool.highRisk, 0));
  return `${toolKey} ×${count}（高风险 ${highRisk}）`;
}

export function normalizePermissionForecast(value: unknown): AgentPermissionForecast | null {
  if (!isRecord(value)) return null;
  const predictedRaw = isRecord(value.predicted) ? value.predicted : {};
  const allRaw = isRecord(predictedRaw.ifAutoAllowAll) ? predictedRaw.ifAutoAllowAll : {};
  const safeRaw = isRecord(predictedRaw.ifSafeOnly) ? predictedRaw.ifSafeOnly : {};
  const confidenceRaw = normalizeText(value.confidence).toLowerCase();
  const confidence: AgentPermissionForecast['confidence'] =
    confidenceRaw === 'low' || confidenceRaw === 'medium' || confidenceRaw === 'high'
      ? confidenceRaw
      : 'none';
  const avgRaw = value.avgDecisionSeconds;
  return {
    windowDays: Math.max(1, integerOr(value.windowDays, 7)),
    scopeUsed: normalizeText(value.scopeUsed).toLowerCase() === 'session' ? 'session' : 'all',
    sampleSize: Math.max(0, integerOr(value.sampleSize, 0)),
    confidence,
    requests: Math.max(0, integerOr(value.requests, 0)),
    highRisk: Math.max(0, integerOr(value.highRisk, 0)),
    allowed: Math.max(0, integerOr(value.allowed, 0)),
    denied: Math.max(0, integerOr(value.denied, 0)),
    autoAllowed: Math.max(0, integerOr(value.autoAllowed, 0)),
    autoAllowedHighRisk: Math.max(0, integerOr(value.autoAllowedHighRisk, 0)),
    avgDecisionSeconds: typeof avgRaw === 'number' && Number.isFinite(avgRaw) ? avgRaw : null,
    byTool: Array.isArray(value.byTool)
      ? value.byTool.filter(isRecord).map((row) => ({
          toolKey: normalizeText(row.toolKey) || 'unknown',
          count: Math.max(0, integerOr(row.count, 0)),
          highRisk: Math.max(0, integerOr(row.highRisk, 0)),
          allowed: Math.max(0, integerOr(row.allowed, 0)),
          denied: Math.max(0, integerOr(row.denied, 0)),
          autoAllowed: Math.max(0, integerOr(row.autoAllowed, 0))
        }))
      : [],
    predicted: {
      ifAutoAllowAll: {
        autoAllowed: Math.max(0, integerOr(allRaw.autoAllowed, 0)),
        autoAllowedHighRisk: Math.max(0, integerOr(allRaw.autoAllowedHighRisk, 0))
      },
      ifSafeOnly: {
        autoAllowed: Math.max(0, integerOr(safeRaw.autoAllowed, 0)),
        stillAsk: Math.max(0, integerOr(safeRaw.stillAsk, 0))
      }
    },
    generatedAt: normalizeText(value.generatedAt)
  };
}

export function mergePermissionSettings(
  rawSettings: unknown,
  previous: PermissionSettingsState = EMPTY_PERMISSION_SETTINGS,
  options: MergePermissionSettingsOptions = {}
): PermissionSettingsState {
  const record = isRecord(rawSettings) ? rawSettings : {};
  const pickBoolean = (key: string, fallback: boolean): boolean => {
    const value = record[key];
    return typeof value === 'boolean' ? value : fallback;
  };
  let autoAllowAll = pickBoolean(
    'autoAllowAll',
    options.autoAllowAll !== undefined ? options.autoAllowAll : previous.autoAllowAll
  );
  const autoAllowHighRisk = pickBoolean(
    'autoAllowHighRisk',
    options.autoAllowHighRisk !== undefined ? options.autoAllowHighRisk : previous.autoAllowHighRisk
  );
  const trustExpired = pickBoolean(
    'trustExpired',
    options.trustExpired !== undefined ? options.trustExpired : previous.trustExpired
  );
  let trustUntil: string | null;
  if ('trustUntil' in record) {
    trustUntil = normalizeText(record.trustUntil) || null;
  } else if (options.trustUntil !== undefined) {
    trustUntil = options.trustUntil;
  } else if (!autoAllowAll) {
    trustUntil = null;
  } else {
    trustUntil = previous.trustUntil;
  }
  let trustRemainingSeconds: number | null;
  if ('trustRemainingSeconds' in record) {
    const rawRemaining = record.trustRemainingSeconds;
    trustRemainingSeconds =
      typeof rawRemaining === 'number' && Number.isFinite(rawRemaining)
        ? Math.max(0, Math.floor(rawRemaining))
        : null;
  } else if (options.trustRemainingSeconds !== undefined) {
    trustRemainingSeconds = options.trustRemainingSeconds;
  } else if (!autoAllowAll) {
    trustRemainingSeconds = null;
  } else if (trustUntil !== previous.trustUntil) {
    trustRemainingSeconds = null;
  } else {
    trustRemainingSeconds = previous.trustRemainingSeconds;
  }
  let lastReceipt = previous.lastReceipt;
  if (record.lastReceipt !== undefined) {
    lastReceipt = normalizeTrustReceipt(record.lastReceipt);
  }
  if (options.receipt !== undefined) {
    const normalized = normalizeTrustReceipt(options.receipt);
    if (normalized) lastReceipt = normalized;
  }
  if (trustExpired) {
    autoAllowAll = false;
    trustUntil = null;
    trustRemainingSeconds = 0;
  } else if (!autoAllowAll) {
    trustUntil = null;
    trustRemainingSeconds = null;
  }
  return {
    autoAllowAll,
    autoAllowHighRisk,
    trustUntil,
    trustRemainingSeconds,
    trustExpired,
    lastReceipt
  };
}

export function toAgentPermissionSettings(state: PermissionSettingsState): AgentPermissionSettings {
  return {
    autoAllowAll: state.autoAllowAll,
    autoAllowHighRisk: state.autoAllowHighRisk,
    trustUntil: state.trustUntil,
    trustRemainingSeconds: state.trustRemainingSeconds,
    trustExpired: state.trustExpired,
    lastReceipt: state.lastReceipt
  };
}
