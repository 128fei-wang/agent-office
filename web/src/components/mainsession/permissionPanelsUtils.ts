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
