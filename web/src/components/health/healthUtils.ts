import { formatTime } from '../../utils/format';
import type {
  RetentionHistoryEntry,
  RetentionPolicySettings,
  RetentionRunReport
} from '../../api/types';

export type HealthCheckStatus = 'ok' | 'warn' | 'error' | 'skip';

export type OverallHealthStatus = 'ok' | 'warn' | 'error' | 'unknown';

export interface HealthCheck {
  id: string;
  status: string;
  summary?: string;
  details?: unknown;
}

export interface HealthSection {
  status?: string;
  checks?: HealthCheck[];
  counts?: Record<string, unknown>;
  summary?: string;
}

export interface HealthReport {
  generatedAt?: string;
  version?: string;
  overall?: string;
  data?: HealthSection;
  sources?: HealthSection;
}

export interface HealthPanelProps {
  open: boolean;
  loading?: boolean;
  error?: string;
  report: HealthReport | null;
  onRefresh?: () => void | Promise<void>;
  onClose: () => void;
}

export interface HealthCheckCounts {
  total: number;
  ok: number;
  warn: number;
  error: number;
  skip: number;
  unknown: number;
}

const CHECK_NAME_MAP: Record<string, string> = {
  'data.orchestration.ids': '编排 ID 完整性',
  'data.orchestration.references': '编排引用完整性',
  'data.orchestration.statuses': '编排状态有效性',
  'data.orchestration.timestamps': '编排时间戳顺序',
  'data.orchestration.coordinator': '协调者状态',
  'data.code-workspaces': '代码工作区结构',
  'data.secrets.leak-scan': '密钥泄露扫描',
  'sources.providers.file': 'Provider 配置文件',
  'sources.providers.permissions': 'Provider 文件权限',
  'sources.providers.structure': 'Provider 配置结构',
  'sources.local-agents': '本地 Agent 配置',
  'sources.workspaces': '工作区数据源',
  'sources.bridge': 'Bridge 服务'
};

const CHECK_NAME_PATTERNS: ReadonlyArray<{ needle: string; label: string }> = [
  { needle: 'orchestration.ids', label: '编排 ID 完整性' },
  { needle: 'orchestration.references', label: '编排引用完整性' },
  { needle: 'orchestration.statuses', label: '编排状态有效性' },
  { needle: 'orchestration.timestamps', label: '编排时间戳顺序' },
  { needle: 'orchestration.coordinator', label: '协调者状态' },
  { needle: 'code-workspaces', label: '代码工作区结构' },
  { needle: 'secrets.leak-scan', label: '密钥泄露扫描' },
  { needle: 'providers.file', label: 'Provider 配置文件' },
  { needle: 'providers.permissions', label: 'Provider 文件权限' },
  { needle: 'providers.structure', label: 'Provider 配置结构' },
  { needle: 'local-agents', label: '本地 Agent 配置' },
  { needle: 'workspaces', label: '工作区数据源' },
  { needle: 'bridge', label: 'Bridge 服务' }
];

const KNOWN_COUNT_KEYS = new Set([
  'total',
  'count',
  'ok',
  'pass',
  'passed',
  'warn',
  'warning',
  'error',
  'errors',
  'fail',
  'failed',
  'skip',
  'skipped',
  'unknown',
  'other',
  'others'
]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function hasOwn(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function textValue(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function normalizeCheck(value: unknown): HealthCheck | null {
  const row = asRecord(value);
  if (!row) return null;
  const id = textValue(row.id);
  if (!id) return null;

  const status = textValue(row.status) || 'unknown';
  const check: HealthCheck = { id, status };
  if (typeof row.summary === 'string' && row.summary.trim()) {
    check.summary = row.summary;
  }
  if (hasOwn(row, 'details') && row.details !== undefined && row.details !== null) {
    check.details = row.details;
  }
  return check;
}

function normalizeCounts(value: unknown): Record<string, unknown> | null {
  const row = asRecord(value);
  if (!row) return null;
  const counts: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(row)) counts[key] = entry;
  return counts;
}

function normalizeSection(value: unknown): HealthSection | null {
  const row = asRecord(value);
  if (!row) return null;

  const section: HealthSection = {};
  const status = textValue(row.status);
  if (status) section.status = status;
  if (typeof row.summary === 'string' && row.summary.trim()) {
    section.summary = row.summary;
  }
  if (Array.isArray(row.checks)) {
    section.checks = row.checks
      .map(normalizeCheck)
      .filter((check): check is HealthCheck => check !== null);
  }
  const counts = normalizeCounts(row.counts);
  if (counts) section.counts = counts;
  return section;
}

export function normalizeHealthReport(payload: unknown): HealthReport | null {
  const root = asRecord(payload);
  if (!root) return null;

  let source: Record<string, unknown>;
  if (hasOwn(root, 'report')) {
    const wrapped = asRecord(root.report);
    if (!wrapped) return null;
    source = wrapped;
  } else {
    source = root;
  }

  const report: HealthReport = {};
  const generatedAt = textValue(source.generatedAt);
  if (generatedAt) report.generatedAt = generatedAt;
  const version = textValue(source.version);
  if (version) report.version = version;
  const overall = textValue(source.overall);
  if (overall) report.overall = overall;

  if (hasOwn(source, 'data')) {
    const data = normalizeSection(source.data);
    if (data) report.data = data;
  }
  if (hasOwn(source, 'sources')) {
    const sources = normalizeSection(source.sources);
    if (sources) report.sources = sources;
  }

  if (
    !report.generatedAt &&
    !report.version &&
    !report.overall &&
    !report.data &&
    !report.sources
  ) {
    return null;
  }
  return report;
}

export function normalizeCheckStatus(status: unknown): HealthCheckStatus | 'unknown' {
  const normalized = textValue(status).toLowerCase();
  if (
    normalized === 'ok' ||
    normalized === 'warn' ||
    normalized === 'error' ||
    normalized === 'skip'
  ) {
    return normalized;
  }
  return 'unknown';
}

function normalizeOverallStatusValue(value: unknown): OverallHealthStatus {
  const normalized = textValue(value).toLowerCase();
  if (normalized === 'ok' || normalized === 'warn' || normalized === 'error') return normalized;
  return 'unknown';
}

function combineOverallStatuses(statuses: OverallHealthStatus[]): OverallHealthStatus {
  if (statuses.length === 0) return 'unknown';
  if (statuses.includes('error')) return 'error';
  if (statuses.includes('warn')) return 'warn';
  if (statuses.includes('unknown')) return 'unknown';
  if (statuses.includes('ok')) return 'ok';
  return 'unknown';
}

function overallFromChecks(checks: readonly HealthCheck[] | undefined): OverallHealthStatus {
  if (!checks || checks.length === 0) return 'unknown';
  const statuses = checks.map((check) => normalizeCheckStatus(check.status));
  if (statuses.includes('error')) return 'error';
  if (statuses.includes('warn')) return 'warn';
  if (statuses.includes('unknown')) return 'unknown';
  if (statuses.includes('ok')) return 'ok';
  return 'unknown';
}

function sectionHasData(section: HealthSection | undefined): section is HealthSection {
  if (!section) return false;
  return Boolean(
    section.status?.trim() ||
    section.summary?.trim() ||
    (section.checks && section.checks.length > 0) ||
    (section.counts && Object.keys(section.counts).length > 0)
  );
}

function readNumericCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.trunc(value));
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, Math.trunc(parsed));
  }
  return null;
}

function firstCount(record: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    const value = readNumericCount(record[key]);
    if (value !== null) return value;
  }
  return null;
}

function countsFromRecord(record: Record<string, unknown> | undefined): HealthCheckCounts | null {
  if (!record) return null;
  const ok = firstCount(record, ['ok', 'pass', 'passed']);
  const warn = firstCount(record, ['warn', 'warning']);
  const error = firstCount(record, ['error', 'errors', 'fail', 'failed']);
  const skip = firstCount(record, ['skip', 'skipped']);
  const explicitUnknown = firstCount(record, ['unknown', 'other', 'others']);
  const explicitTotal = firstCount(record, ['total', 'count']);

  if (
    ok === null &&
    warn === null &&
    error === null &&
    skip === null &&
    explicitUnknown === null &&
    explicitTotal === null
  ) {
    return null;
  }

  const knownSum = (ok ?? 0) + (warn ?? 0) + (error ?? 0) + (skip ?? 0);
  const total = explicitTotal ?? knownSum + (explicitUnknown ?? 0);
  const unknown = explicitUnknown ?? Math.max(0, total - knownSum);

  return {
    total: Math.max(total, knownSum + unknown),
    ok: ok ?? 0,
    warn: warn ?? 0,
    error: error ?? 0,
    skip: skip ?? 0,
    unknown
  };
}

export function summarizeHealthChecks(
  checks: readonly HealthCheck[] | null | undefined
): HealthCheckCounts {
  const counts: HealthCheckCounts = {
    total: 0,
    ok: 0,
    warn: 0,
    error: 0,
    skip: 0,
    unknown: 0
  };
  if (!checks) return counts;

  for (const check of checks) {
    counts.total += 1;
    const status = normalizeCheckStatus(check.status);
    counts[status] += 1;
  }
  return counts;
}

export function countHealthSection(
  section: HealthSection | null | undefined
): HealthCheckCounts | null {
  if (!section) return null;
  if (Array.isArray(section.checks) && section.checks.length > 0) {
    return summarizeHealthChecks(section.checks);
  }
  return countsFromRecord(section.counts);
}

export function formatHealthCounts(counts: HealthCheckCounts): string {
  const parts = [
    `${counts.ok} 通过`,
    `${counts.warn} 提醒`,
    `${counts.error} 错误`,
    `${counts.skip} 跳过`
  ];
  if (counts.unknown > 0) parts.push(`${counts.unknown} 未知`);
  return `共 ${counts.total} 项：${parts.join(' / ')}`;
}

export function formatExtraHealthCounts(counts: Record<string, unknown> | undefined): string {
  if (!counts) return '';
  const parts: string[] = [];
  for (const [key, value] of Object.entries(counts)) {
    if (KNOWN_COUNT_KEYS.has(key.toLowerCase())) continue;
    if (typeof value === 'number' && Number.isFinite(value)) {
      parts.push(`${key}: ${value}`);
    } else if (typeof value === 'string' && value.trim()) {
      parts.push(`${key}: ${value.trim()}`);
    } else if (typeof value === 'boolean') {
      parts.push(`${key}: ${value ? '是' : '否'}`);
    }
    if (parts.length >= 6) break;
  }
  return parts.join(' · ');
}

export function sectionOverallStatus(
  section: HealthSection | null | undefined
): OverallHealthStatus {
  if (!section) return 'unknown';
  if (typeof section.status === 'string' && section.status.trim()) {
    return normalizeOverallStatusValue(section.status);
  }
  if (Array.isArray(section.checks) && section.checks.length > 0) {
    return overallFromChecks(section.checks);
  }
  const counts = countsFromRecord(section.counts);
  if (!counts) return 'unknown';
  if (counts.error > 0) return 'error';
  if (counts.warn > 0) return 'warn';
  if (counts.ok > 0) return 'ok';
  return 'unknown';
}

export function overallStatus(report: HealthReport | null | undefined): OverallHealthStatus {
  if (!report) return 'unknown';
  if (typeof report.overall === 'string' && report.overall.trim()) {
    return normalizeOverallStatusValue(report.overall);
  }

  const statuses: OverallHealthStatus[] = [];
  if (sectionHasData(report.data)) statuses.push(sectionOverallStatus(report.data));
  if (sectionHasData(report.sources)) statuses.push(sectionOverallStatus(report.sources));
  return combineOverallStatuses(statuses);
}

export function overallLabel(status: unknown): string {
  switch (normalizeOverallStatusValue(status)) {
    case 'ok':
      return '全部正常';
    case 'warn':
      return '有提醒';
    case 'error':
      return '发现问题';
    default:
      return '未知';
  }
}

export function checkStatusLabel(status: unknown): string {
  const raw = textValue(status);
  if (!raw) return '未知';
  switch (raw.toLowerCase()) {
    case 'ok':
      return '通过';
    case 'warn':
      return '提醒';
    case 'error':
      return '错误';
    case 'skip':
      return '跳过';
    default:
      return raw;
  }
}

export function sectionTitle(sectionKey: string): string {
  const key = sectionKey.trim().toLowerCase();
  if (key === 'data') return '数据验证';
  if (key === 'sources') return '数据源验证';
  return sectionKey.trim() || '未知分区';
}

export function formatGeneratedAt(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return '';
  return formatTime(value.trim());
}

export function checkDisplayName(id: string): string {
  const raw = id.trim();
  if (!raw) return '未命名检查项';
  const key = raw.toLowerCase();
  const exact = CHECK_NAME_MAP[key];
  if (exact) return exact;
  const matched = CHECK_NAME_PATTERNS.find((pattern) => key.includes(pattern.needle));
  return matched ? matched.label : raw;
}

export function hasHealthDetails(details: unknown): boolean {
  if (details === null || details === undefined) return false;
  if (typeof details === 'string') return details.trim().length > 0;
  if (Array.isArray(details)) return details.length > 0;
  if (typeof details === 'object') return Object.keys(details).length > 0;
  return true;
}

function toSerializable(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function') return '[函数]';
  if (typeof value === 'symbol') return value.toString();
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  }
  if (seen.has(value)) return '[循环引用]';
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      const visible = value.slice(0, 200).map((entry) => toSerializable(entry, seen));
      if (value.length > 200) visible.push(`[其余 ${value.length - 200} 项]`);
      return visible;
    }

    const out: Record<string, unknown> = {};
    const keys = Object.keys(value);
    for (const key of keys.slice(0, 200)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor) continue;
      out[key] = 'value' in descriptor ? toSerializable(descriptor.value, seen) : '[不可读属性]';
    }
    if (keys.length > 200) out['…'] = '[其余字段已省略]';
    return out;
  } catch {
    return '[无法读取详情]';
  } finally {
    seen.delete(value);
  }
}

export function formatHealthDetails(details: unknown): string | null {
  if (!hasHealthDetails(details)) return null;
  try {
    const serializable = toSerializable(details, new WeakSet<object>());
    return JSON.stringify(serializable, null, 2) ?? null;
  } catch {
    return '详情无法序列化';
  }
}

const BYTE_UNITS = ['KB', 'MB', 'GB', 'TB'] as const;

function nonNegativeNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, parsed);
  }
  return 0;
}

export function formatBytes(value: unknown): string {
  const bytes = nonNegativeNumber(value);
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  let scaled = bytes;
  let unitIndex = -1;
  do {
    scaled /= 1024;
    unitIndex += 1;
  } while (scaled >= 1024 && unitIndex < BYTE_UNITS.length - 1);
  const rounded = Math.round(scaled * 10) / 10;
  const text = Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1);
  return `${text} ${BYTE_UNITS[unitIndex]}`;
}

export interface RetentionPolicyFieldDefinition {
  key: string;
  label: string;
  testId: string;
}

export const RETENTION_POLICY_NUMERIC_FIELDS: ReadonlyArray<RetentionPolicyFieldDefinition> = [
  { key: 'keepRuns', label: '编排运行保留数', testId: 'retention-policy-keepRuns' },
  { key: 'logKeepFiles', label: '日志保留文件数', testId: 'retention-policy-logKeepFiles' },
  { key: 'logArchiveDays', label: '日志归档天数', testId: 'retention-policy-logArchiveDays' },
  { key: 'archiveKeepCount', label: '归档保留个数', testId: 'retention-policy-archiveKeepCount' },
  { key: 'archiveMaxAgeDays', label: '归档最大天数', testId: 'retention-policy-archiveMaxAgeDays' },
  { key: 'backupMaxAgeDays', label: '备份最大天数', testId: 'retention-policy-backupMaxAgeDays' },
  {
    key: 'bridgeStateMaxAgeDays',
    label: '桥临时状态最大天数',
    testId: 'retention-policy-bridgeStateMaxAgeDays'
  },
  {
    key: 'evidenceKeepDays',
    label: '运行证据保留天数',
    testId: 'retention-policy-evidenceKeepDays'
  },
  {
    key: 'approvalLogArchiveDays',
    label: '待验收/审批日志归档天数（0=关闭）',
    testId: 'retention-policy-approvalLogArchiveDays'
  },
  {
    key: 'approvalWorktreeArchiveDays',
    label: '待验收/审批工作树归档天数（0=关闭）',
    testId: 'retention-policy-approvalWorktreeArchiveDays'
  }
];

export const RETENTION_POLICY_VACUUM_KEY = 'vacuumDatabases';
export const RETENTION_POLICY_VACUUM_TEST_ID = 'retention-policy-vacuumDatabases';

export const RETENTION_POLICY_FALLBACK_BOUNDS: Record<string, [number, number]> = {
  keepRuns: [0, 10000],
  logKeepFiles: [0, 10000],
  logArchiveDays: [0, 3650],
  archiveKeepCount: [1, 500],
  archiveMaxAgeDays: [1, 3650],
  backupMaxAgeDays: [1, 3650],
  bridgeStateMaxAgeDays: [1, 365],
  evidenceKeepDays: [1, 3650],
  approvalLogArchiveDays: [0, 365],
  approvalWorktreeArchiveDays: [0, 365]
};

export const RETENTION_POLICY_FALLBACK_DEFAULTS: Record<string, number> = {
  approvalLogArchiveDays: 7,
  approvalWorktreeArchiveDays: 14
};

export interface RetentionPolicyFormInput {
  values: Record<string, string>;
  vacuumDatabases: boolean;
}

function sanitizePolicyMap(value: unknown): Record<string, number | boolean> {
  const row = asRecord(value);
  const out: Record<string, number | boolean> = {};
  if (!row) return out;
  for (const [key, entry] of Object.entries(row)) {
    if (typeof entry === 'boolean') {
      out[key] = entry;
    } else if (typeof entry === 'number' && Number.isFinite(entry)) {
      out[key] = entry;
    }
  }
  return out;
}

export function resolveRetentionPolicyBounds(raw: unknown): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = { ...RETENTION_POLICY_FALLBACK_BOUNDS };
  const row = asRecord(raw);
  if (!row) return out;
  for (const [key, entry] of Object.entries(row)) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const min = entry[0];
    const max = entry[1];
    if (
      typeof min === 'number' &&
      Number.isFinite(min) &&
      typeof max === 'number' &&
      Number.isFinite(max) &&
      min <= max
    ) {
      out[key] = [min, max];
    }
  }
  return out;
}

export function normalizeRetentionPolicySettings(payload: unknown): RetentionPolicySettings | null {
  const root = asRecord(payload);
  if (!root) return null;
  if (root.ok === false) return null;
  const source = asRecord(root.settings) ?? root;
  if (!hasOwn(source, 'overrides') && !hasOwn(source, 'effective') && !hasOwn(source, 'defaults')) {
    return null;
  }
  const overrides = sanitizePolicyMap(source.overrides);
  const defaults = sanitizePolicyMap(source.defaults);
  const effective = sanitizePolicyMap(source.effective);
  const settings: RetentionPolicySettings = {
    overrides,
    effective: Object.keys(effective).length > 0 ? effective : { ...defaults },
    defaults,
    bounds: resolveRetentionPolicyBounds(source.bounds)
  };
  if (typeof source.settingsPath === 'string' && source.settingsPath.trim()) {
    settings.settingsPath = source.settingsPath;
  }
  return settings;
}

export function retentionPolicyFormFromSettings(
  settings: RetentionPolicySettings | null | undefined
): RetentionPolicyFormInput {
  const effective = asRecord(settings?.effective) ?? {};
  const defaults = asRecord(settings?.defaults) ?? {};
  const values: Record<string, string> = {};
  for (const field of RETENTION_POLICY_NUMERIC_FIELDS) {
    const rawValue = effective[field.key] ?? defaults[field.key];
    if (typeof rawValue === 'number' && Number.isFinite(rawValue)) {
      values[field.key] = String(rawValue);
    } else if (typeof rawValue === 'string' && rawValue.trim()) {
      values[field.key] = rawValue.trim();
    } else if (RETENTION_POLICY_FALLBACK_DEFAULTS[field.key] !== undefined) {
      values[field.key] = String(RETENTION_POLICY_FALLBACK_DEFAULTS[field.key]);
    } else {
      values[field.key] = '';
    }
  }
  const effectiveVacuum = effective[RETENTION_POLICY_VACUUM_KEY];
  const defaultVacuum = defaults[RETENTION_POLICY_VACUUM_KEY];
  const vacuumDatabases =
    typeof effectiveVacuum === 'boolean'
      ? effectiveVacuum
      : typeof defaultVacuum === 'boolean'
        ? defaultVacuum
        : true;
  return { values, vacuumDatabases };
}

function parsePolicyLimit(
  raw: unknown,
  bounds: [number, number]
): { ok: true; value: number | null } | { ok: false } {
  const text = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' ? String(raw) : '';
  if (!text) return { ok: true, value: null };
  if (!/^-?\d+$/.test(text)) return { ok: false };
  const parsed = Number(text);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return { ok: false };
  if (parsed < bounds[0] || parsed > bounds[1]) return { ok: false };
  return { ok: true, value: parsed };
}

export interface RetentionPolicyOverridesResult {
  ok: boolean;
  overrides?: Record<string, number | boolean>;
  error?: string;
}

export function buildRetentionOverrides(
  settings: RetentionPolicySettings | null | undefined,
  form: RetentionPolicyFormInput
): RetentionPolicyOverridesResult {
  const defaults = sanitizePolicyMap(settings?.defaults);
  const bounds = resolveRetentionPolicyBounds(settings?.bounds);
  const overrides: Record<string, number | boolean> = {
    ...sanitizePolicyMap(settings?.overrides)
  };

  for (const field of RETENTION_POLICY_NUMERIC_FIELDS) {
    if (!hasOwn(form.values, field.key)) continue;
    const range = bounds[field.key] ?? RETENTION_POLICY_FALLBACK_BOUNDS[field.key];
    const parsed = parsePolicyLimit(form.values[field.key], range);
    if (!parsed.ok) {
      return {
        ok: false,
        error: `${field.label} 不合法（需为 ${range[0]}–${range[1]} 的整数）`
      };
    }
    if (parsed.value === null) {
      delete overrides[field.key];
      continue;
    }
    const rawDefault = defaults[field.key];
    const defaultValue =
      typeof rawDefault === 'number' && Number.isFinite(rawDefault)
        ? rawDefault
        : RETENTION_POLICY_FALLBACK_DEFAULTS[field.key];
    if (
      typeof defaultValue === 'number' &&
      Number.isFinite(defaultValue) &&
      defaultValue === parsed.value
    ) {
      delete overrides[field.key];
    } else {
      overrides[field.key] = parsed.value;
    }
  }

  const defaultVacuum =
    typeof defaults[RETENTION_POLICY_VACUUM_KEY] === 'boolean'
      ? (defaults[RETENTION_POLICY_VACUUM_KEY] as boolean)
      : true;
  if (form.vacuumDatabases === defaultVacuum) {
    delete overrides[RETENTION_POLICY_VACUUM_KEY];
  } else {
    overrides[RETENTION_POLICY_VACUUM_KEY] = form.vacuumDatabases;
  }

  return { ok: true, overrides };
}

function nestedGovernance(report: RetentionRunReport): Record<string, unknown> | null {
  return asRecord(report.governance);
}

function nestedCount(
  governance: Record<string, unknown> | null,
  key: string,
  field: 'wouldDelete' | 'deleted'
): number | null {
  if (!governance) return null;
  const bucket = asRecord(governance[key]);
  if (!bucket) return null;
  const value = bucket[field];
  if (field === 'deleted' && Array.isArray(value)) return value.length;
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  return null;
}

function pickNumber(...values: unknown[]): number {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  }
  return 0;
}

function pickCount(
  direct: unknown,
  governance: Record<string, unknown> | null,
  key: string,
  field: 'wouldDelete' | 'deleted'
): number {
  if (typeof direct === 'number' && Number.isFinite(direct)) return Math.max(0, direct);
  return nestedCount(governance, key, field) ?? 0;
}

function normalizeErrorList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => (typeof entry === 'string' ? entry.trim() : String(entry ?? '').trim()))
    .filter(Boolean);
}

function reportErrors(report: RetentionRunReport, governance: Record<string, unknown> | null) {
  const direct = normalizeErrorList(report.errors);
  if (direct.length > 0) return direct;
  return normalizeErrorList(governance?.errors);
}

export function summarizeGovernanceReport(report: RetentionRunReport | null | undefined): string {
  if (!report || typeof report !== 'object') return '';
  const governance = nestedGovernance(report);
  const dryRun = report.dryRun === true;
  const errors = reportErrors(report, governance);
  let text: string;

  if (dryRun) {
    const bytes = pickNumber(report.governanceWouldFreeBytes, governance?.wouldFreeBytes);
    const archives = pickCount(report.archivesWouldPrune, governance, 'archives', 'wouldDelete');
    const backups = pickCount(report.backupsWouldPrune, governance, 'backups', 'wouldDelete');
    const bridgeStates = pickCount(
      report.bridgeStatesWouldPrune,
      governance,
      'bridgeStates',
      'wouldDelete'
    );
    const evidenceWouldPrune = pickCount(
      report.evidenceWouldPrune,
      governance,
      'evidence',
      'wouldDelete'
    );
    const wouldArchive = pickNumber(report.logsWouldArchive);
    const rotated = pickNumber(report.logsRotated);
    const approvalLogsWouldArchive = pickNumber(report.approvalLogsWouldArchive);
    const approvalWorktreesWouldArchive = pickNumber(report.approvalWorktreesWouldArchive);
    text = `预览：可释放 ${formatBytes(bytes)}（归档 ${archives}、备份 ${backups}、桥状态 ${bridgeStates}）；日志将归档 ${wouldArchive} 个 / 轮转 ${rotated} 个`;
    if (evidenceWouldPrune > 0) {
      text += `；证据将清理 ${evidenceWouldPrune} 行`;
    }
    if (approvalLogsWouldArchive > 0) {
      text += `；审批日志将归档 ${approvalLogsWouldArchive} 个`;
    }
    if (approvalWorktreesWouldArchive > 0) {
      text += `；审批工作树将归档 ${approvalWorktreesWouldArchive} 个`;
    }
  } else {
    const bytes = pickNumber(report.governanceFreedBytes, governance?.freedBytes);
    const archives = pickCount(report.archivesPruned, governance, 'archives', 'deleted');
    const backups = pickCount(report.backupsPruned, governance, 'backups', 'deleted');
    const bridgeStates = pickCount(
      report.bridgeStatesPruned,
      governance,
      'bridgeStates',
      'deleted'
    );
    const databasesBucket = governance ? asRecord(governance.databases) : null;
    const vacuumed = pickNumber(report.databasesVacuumed, databasesBucket?.vacuumed);
    const before = pickNumber(report.databaseBytesBefore, databasesBucket?.bytesBefore);
    const after = pickNumber(report.databaseBytesAfter, databasesBucket?.bytesAfter);
    const evidencePruned = pickCount(report.evidencePruned, governance, 'evidence', 'deleted');
    const archived = pickNumber(report.logsArchived);
    const rotated = pickNumber(report.logsRotated);
    const approvalLogsArchived = pickNumber(report.approvalLogsArchived);
    const approvalWorktreesArchived = pickNumber(report.approvalWorktreesArchived);
    text = `已释放 ${formatBytes(bytes)}（归档 ${archives}、备份 ${backups}、桥状态 ${bridgeStates}、数据库 VACUUM ${vacuumed}：${formatBytes(before)} → ${formatBytes(after)}）；日志归档 ${archived} 个、轮转 ${rotated} 个`;
    if (evidencePruned > 0) {
      text += `、证据清理 ${evidencePruned} 行`;
    }
    if (approvalLogsArchived > 0) {
      text += `、审批日志归档 ${approvalLogsArchived} 个`;
    }
    if (approvalWorktreesArchived > 0) {
      text += `、审批工作树归档 ${approvalWorktreesArchived} 个`;
    }
  }

  if (errors.length > 0) {
    text += `；错误：${errors.join('；')}`;
  }
  return text;
}

export function formatHistoryTime(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return raw;
  const date = new Date(ts);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isCleanupHistoryEntry(entry: RetentionHistoryEntry): boolean {
  return typeof entry.kind === 'string' && entry.kind.trim().toLowerCase() === 'cleanup';
}

export function summarizeGovernanceHistory(
  history: readonly RetentionHistoryEntry[] | null | undefined
): string {
  if (!Array.isArray(history) || history.length === 0) return '暂无治理历史';
  const entries = history.filter(
    (entry): entry is RetentionHistoryEntry => entry !== null && typeof entry === 'object'
  );
  if (entries.length === 0) return '暂无治理历史';

  const first = entries[0];
  const last = entries[entries.length - 1];
  const lastBytes = nonNegativeNumber(last.totalBytes);
  let text: string;

  if (entries.length === 1) {
    text = `共 1 条记录：${formatBytes(lastBytes)}`;
  } else {
    const firstBytes = nonNegativeNumber(first.totalBytes);
    const delta = lastBytes - firstBytes;
    if (delta === 0) {
      text = `共 ${entries.length} 条记录：最近 ${formatBytes(lastBytes)}，较最早 持平`;
    } else {
      const deltaText = delta > 0 ? `+${formatBytes(delta)}` : `-${formatBytes(Math.abs(delta))}`;
      const pctRaw =
        firstBytes > 0 ? Math.round((delta / firstBytes) * 100) : delta > 0 ? 100 : -100;
      const pctText = pctRaw > 0 ? `+${pctRaw}%` : pctRaw < 0 ? `${pctRaw}%` : '0%';
      text = `共 ${entries.length} 条记录：最近 ${formatBytes(lastBytes)}，较最早 ${deltaText}（${pctText}）`;
    }
  }

  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (isCleanupHistoryEntry(entry)) {
      text += `；最近清理释放 ${formatBytes(entry.freedBytes)}`;
      break;
    }
  }
  return text;
}
