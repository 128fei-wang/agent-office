import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import type {
  RetentionHistoryEntry,
  RetentionPolicySettings,
  RetentionRunReport,
  RetentionStorageCategory,
  RetentionStorageSnapshot
} from '../../api/types';
import { Modal } from '../modal/Modal';
import {
  buildRetentionOverrides,
  checkDisplayName,
  checkStatusLabel,
  countHealthSection,
  formatBytes,
  formatExtraHealthCounts,
  formatGeneratedAt,
  formatHealthCounts,
  formatHealthDetails,
  formatHistoryTime,
  normalizeCheckStatus,
  normalizeHealthReport,
  normalizeRetentionPolicySettings,
  overallLabel,
  overallStatus,
  RETENTION_POLICY_FALLBACK_BOUNDS,
  RETENTION_POLICY_NUMERIC_FIELDS,
  RETENTION_POLICY_VACUUM_TEST_ID,
  retentionPolicyFormFromSettings,
  sectionOverallStatus,
  sectionTitle,
  summarizeGovernanceHistory,
  summarizeGovernanceReport,
  type HealthCheck,
  type HealthPanelProps,
  type HealthSection,
  type RetentionPolicyFormInput
} from './healthUtils';
import './health.css';

export type {
  HealthCheck,
  HealthCheckStatus,
  HealthPanelProps,
  HealthReport,
  HealthSection,
  OverallHealthStatus
} from './healthUtils';

const REFRESH_REJECTED_MESSAGE = '请检查服务状态后重试。';
const GOVERNANCE_LOAD_ERROR = '数据治理加载失败';
const GOVERNANCE_ACTION_ERROR = '数据治理操作失败，请重试';
const GOVERNANCE_DESCRIPTION =
  '管理本机存储占用；执行前先预览，确认后才会删除归档 / 备份 / 临时状态并 VACUUM 数据库';
const WORKTREE_DESCRIPTION =
  '工作树占用较大时，可在此预览并释放已终结运行的工作树（与工作树看板同一套安全清理）';
const WORKTREE_PREVIEW_ERROR = '工作树预览失败，请重试';
const WORKTREE_RUN_ERROR = '工作树释放失败，请重试';
const POLICY_DESCRIPTION = '保存后下次清理生效；与默认值相同的项不会写入覆盖';
const POLICY_LOAD_ERROR = '留存策略加载失败，请重试';
const POLICY_SAVE_ERROR = '保存失败，请重试';
const POLICY_SAVED_MESSAGE = '策略已保存，下次清理生效';

const EMPTY_POLICY_FORM: RetentionPolicyFormInput = {
  values: {},
  vacuumDatabases: true
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readNumber(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, value);
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, parsed);
  }
  return 0;
}

function normalizeStorageCategory(value: unknown): RetentionStorageCategory | null {
  const row = asRecord(value);
  if (!row) return null;
  const key = typeof row.key === 'string' ? row.key.trim() : '';
  if (!key) return null;
  const label = typeof row.label === 'string' && row.label.trim() ? row.label.trim() : key;
  const hint = typeof row.hint === 'string' ? row.hint : '';
  return {
    key,
    label,
    bytes: readNumber(row.bytes),
    files: readNumber(row.files),
    count: readNumber(row.count),
    actionable: row.actionable === true,
    hint
  };
}

function extractStorageSnapshot(payload: unknown): RetentionStorageSnapshot {
  const root = asRecord(payload);
  if (!root) throw new Error('invalid storage response');
  const source = asRecord(root.storage) ?? root;
  const categories = Array.isArray(source.categories)
    ? source.categories
        .map(normalizeStorageCategory)
        .filter((item): item is RetentionStorageCategory => item !== null)
    : [];
  const totalBytes =
    source.totalBytes !== undefined
      ? readNumber(source.totalBytes)
      : categories.reduce((sum, item) => sum + item.bytes, 0);
  const totalFiles =
    source.totalFiles !== undefined
      ? readNumber(source.totalFiles)
      : categories.reduce((sum, item) => sum + item.files, 0);
  return {
    generatedAt: typeof source.generatedAt === 'string' ? source.generatedAt : undefined,
    totalBytes,
    totalFiles,
    categories
  };
}

function normalizeHistoryEntry(value: unknown): RetentionHistoryEntry | null {
  const row = asRecord(value);
  if (!row) return null;
  const ts = typeof row.ts === 'string' ? row.ts.trim() : '';
  if (!ts) return null;
  const kind = typeof row.kind === 'string' && row.kind.trim() ? row.kind.trim() : 'snapshot';
  const entry: RetentionHistoryEntry = {
    ts,
    kind,
    totalBytes: readNumber(row.totalBytes),
    totalFiles: readNumber(row.totalFiles)
  };
  if (row.freedBytes !== undefined) entry.freedBytes = readNumber(row.freedBytes);
  const categories = asRecord(row.categories);
  if (categories) {
    const normalized: Record<string, number> = {};
    for (const [key, value] of Object.entries(categories)) {
      normalized[key] = readNumber(value);
    }
    entry.categories = normalized;
  }
  return entry;
}

function extractStorageHistory(payload: unknown): RetentionHistoryEntry[] {
  const root = asRecord(payload);
  if (!root) return [];
  const storage = asRecord(root.storage);
  const storageHistory =
    storage && Array.isArray(storage.history) ? (storage.history as unknown[]) : [];
  const raw = Array.isArray(root.history) ? root.history : storageHistory;
  return raw
    .map(normalizeHistoryEntry)
    .filter((entry): entry is RetentionHistoryEntry => entry !== null);
}

function isCleanupEntry(entry: RetentionHistoryEntry): boolean {
  return typeof entry.kind === 'string' && entry.kind.trim().toLowerCase() === 'cleanup';
}

function historyBarTitle(entry: RetentionHistoryEntry): string {
  const parts = [formatHistoryTime(entry.ts), formatBytes(entry.totalBytes)];
  if (isCleanupEntry(entry)) parts.push(`清理释放 ${formatBytes(entry.freedBytes)}`);
  return parts.join(' · ');
}

function historyBarHeight(entry: RetentionHistoryEntry, maxBytes: number): string {
  const bytes = Math.max(0, entry.totalBytes);
  const ratio = maxBytes > 0 ? Math.min(1, bytes / maxBytes) : 0;
  const pct = 12 + 88 * ratio;
  return `${Math.round(pct * 10) / 10}%`;
}

function extractRetentionReport(payload: unknown): RetentionRunReport {
  const root = asRecord(payload);
  if (!root) throw new Error('invalid retention response');
  if (root.ok === false) throw new Error('retention failed');
  const report = asRecord(root.report) ?? root;
  return report as RetentionRunReport;
}

function readOptionalNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.trunc(value));
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, Math.trunc(parsed));
  }
  return null;
}

function extractCleanupResponse(payload: unknown): Record<string, unknown> {
  const root = asRecord(payload);
  if (!root) throw new Error('invalid cleanup response');
  if (root.ok === false) throw new Error('cleanup failed');
  return root;
}

function summarizeWorktreePreview(payload: unknown): string {
  const root = asRecord(payload) ?? {};
  const plan = asRecord(root.plan);
  const release =
    readOptionalNumber(plan?.releaseWorktrees) ??
    readOptionalNumber(root.eligible) ??
    readOptionalNumber(root.released) ??
    0;
  const bytes = readOptionalNumber(plan?.reclaimableBytes) ?? 0;
  const branches = readOptionalNumber(plan?.deleteBranches) ?? 0;
  const keptActive = readOptionalNumber(root.keptActive) ?? 0;
  return `可释放 ${release} 个工作树（${formatBytes(bytes)}）、删除 ${branches} 个分支；保留活跃运行 ${keptActive} 个`;
}

function summarizeWorktreeRun(payload: unknown): string {
  const root = asRecord(payload) ?? {};
  const released = readOptionalNumber(root.released) ?? 0;
  const branches = readOptionalNumber(root.branchesDeleted) ?? 0;
  return `已释放 ${released} 个工作树、删除 ${branches} 个分支`;
}

function statusTone(status: string): string {
  return normalizeCheckStatus(status);
}

function sectionStatusRaw(section: HealthSection | undefined): string {
  const explicit = section?.status?.trim();
  return explicit || sectionOverallStatus(section);
}

function sectionStatusText(raw: string): string {
  const normalized = normalizeCheckStatus(raw);
  if (normalized === 'skip' || normalized === 'unknown') {
    return normalized === 'skip' ? '跳过' : '未知';
  }
  return checkStatusLabel(raw);
}

function checkStatusText(status: string): string {
  const raw = status.trim();
  return raw ? checkStatusLabel(raw) : '未知';
}

interface HealthCheckRowProps {
  check: HealthCheck;
}

function HealthCheckRow({ check }: HealthCheckRowProps) {
  const tone = statusTone(check.status);
  const displayName = checkDisplayName(check.id);
  const hasFriendlyName = displayName !== check.id;
  const detailsText = formatHealthDetails(check.details);

  return (
    <article
      className={`ao-health-check is-${tone}`}
      data-testid="health-check-item"
      data-check-id={check.id}
      data-status={check.status}
    >
      <header className="ao-health-check-head">
        <span className={`ao-health-check-status is-${tone}`}>
          <span className="ao-health-status-dot" aria-hidden="true" />
          {checkStatusText(check.status)}
        </span>
        <strong className="ao-health-check-name">{displayName}</strong>
      </header>

      {hasFriendlyName ? (
        <code className="ao-health-check-id" title={check.id}>
          {check.id}
        </code>
      ) : null}

      {check.summary ? <p className="ao-health-check-summary">{check.summary}</p> : null}

      {detailsText ? (
        <details className="ao-health-details" data-testid="health-check-details">
          <summary>查看脱敏详情</summary>
          <pre className="ao-health-details-json">{detailsText}</pre>
        </details>
      ) : null}
    </article>
  );
}

interface HealthSectionViewProps {
  baseId: string;
  sectionKey: 'data' | 'sources';
  section: HealthSection | undefined;
}

function HealthSectionView({ baseId, sectionKey, section }: HealthSectionViewProps) {
  const headingId = `${baseId}-${sectionKey}-heading`;
  const rawStatus = sectionStatusRaw(section);
  const tone = sectionOverallStatus(section);
  const counts = countHealthSection(section);
  const countText = counts ? formatHealthCounts(counts) : '';
  const extraCountText = formatExtraHealthCounts(section?.counts);
  const checks = section?.checks ?? [];

  return (
    <section
      className="ao-health-section"
      data-testid="health-section"
      data-section={sectionKey}
      aria-labelledby={headingId}
    >
      <header className="ao-health-section-head">
        <h3 id={headingId}>{sectionTitle(sectionKey)}</h3>
        <span
          className={`ao-health-badge is-${tone}`}
          data-testid="health-section-status"
          data-status={rawStatus}
        >
          <span className="ao-health-status-dot" aria-hidden="true" />
          {sectionStatusText(rawStatus)}
        </span>
      </header>

      {section?.summary ? (
        <p className="ao-health-section-summary" data-testid="health-section-summary">
          {section.summary}
        </p>
      ) : null}

      {counts ? (
        <div className="ao-health-metrics" aria-hidden="true">
          <div className="ao-health-metric">
            <strong>{counts.total}</strong>
            <span>检查项</span>
          </div>
          <div className="ao-health-metric is-ok">
            <strong>{counts.ok}</strong>
            <span>通过</span>
          </div>
          <div className="ao-health-metric is-warn">
            <strong>{counts.warn}</strong>
            <span>提醒</span>
          </div>
          <div className="ao-health-metric is-error">
            <strong>{counts.error}</strong>
            <span>错误</span>
          </div>
          <div className="ao-health-metric is-muted">
            <strong>{counts.skip}</strong>
            <span>跳过</span>
          </div>
          {counts.unknown > 0 ? (
            <div className="ao-health-metric is-warn">
              <strong>{counts.unknown}</strong>
              <span>未知</span>
            </div>
          ) : null}
        </div>
      ) : null}

      {countText ? (
        <p className="ao-health-counts ao-visually-hidden" data-testid="health-section-counts">
          {countText}
        </p>
      ) : null}
      {extraCountText ? (
        <p className="ao-health-counts ao-health-extra-counts">{extraCountText}</p>
      ) : null}

      <div className="ao-health-check-list" data-testid="health-check-list">
        {checks.length > 0 ? (
          checks.map((check, index) => (
            <HealthCheckRow key={`${check.id}-${index}`} check={check} />
          ))
        ) : (
          <p className="ao-health-section-empty" data-testid="health-section-empty">
            <span className="ao-empty-star" aria-hidden="true">
              ✦
            </span>
            <span>无检查项</span>
          </p>
        )}
      </div>
    </section>
  );
}

interface WorktreeGovernanceBlockProps {
  busy: boolean;
  error: string;
  previewed: boolean;
  reportText: string;
  onPreview: () => void;
  onRun: () => void;
}

function WorktreeGovernanceBlock({
  busy,
  error,
  previewed,
  reportText,
  onPreview,
  onRun
}: WorktreeGovernanceBlockProps) {
  return (
    <section
      className="ao-health-governance-block"
      data-testid="data-governance-worktrees"
      aria-label="工作树释放"
    >
      <header className="ao-health-governance-block-head">
        <h4>工作树释放</h4>
        <p className="ao-health-governance-desc">{WORKTREE_DESCRIPTION}</p>
      </header>

      <div className="ao-health-governance-actions">
        <button
          type="button"
          className="ao-health-refresh ao-health-governance-button"
          data-testid="data-governance-worktree-preview"
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={onPreview}
        >
          预览可释放
        </button>
        <button
          type="button"
          className="ao-health-refresh ao-health-governance-button is-danger"
          data-testid="data-governance-worktree-run"
          disabled={busy || !previewed}
          aria-busy={busy || undefined}
          onClick={onRun}
        >
          确认释放
        </button>
      </div>

      {error ? (
        <p className="ao-health-error" role="alert" data-testid="data-governance-worktree-error">
          {error}
        </p>
      ) : null}

      {reportText ? (
        <p
          className="ao-health-governance-report"
          role="status"
          data-testid="data-governance-worktree-report"
        >
          {reportText}
        </p>
      ) : null}
    </section>
  );
}

interface PolicyGovernanceBlockProps {
  open: boolean;
  loading: boolean;
  busy: boolean;
  settings: RetentionPolicySettings | null;
  form: RetentionPolicyFormInput;
  bounds: Record<string, [number, number]>;
  loadError: string;
  error: string;
  saved: string;
  onToggle: () => void;
  onFieldChange: (key: string, value: string) => void;
  onVacuumChange: (checked: boolean) => void;
  onSave: () => void;
  onReset: () => void;
}

function PolicyGovernanceBlock({
  open,
  loading,
  busy,
  settings,
  form,
  bounds,
  loadError,
  error,
  saved,
  onToggle,
  onFieldChange,
  onVacuumChange,
  onSave,
  onReset
}: PolicyGovernanceBlockProps) {
  return (
    <section
      className="ao-health-governance-block"
      data-testid="data-governance-policy"
      aria-label="留存策略设置"
    >
      <header className="ao-health-governance-block-head">
        <div className="ao-health-governance-policy-head">
          <h4>留存策略设置</h4>
          <button
            type="button"
            className="ao-health-refresh ao-health-governance-button"
            data-testid="data-governance-policy-open"
            aria-expanded={open}
            onClick={onToggle}
          >
            策略设置
          </button>
        </div>
        <p className="ao-health-governance-desc">{POLICY_DESCRIPTION}</p>
      </header>

      {loading ? (
        <div
          className="ao-health-governance-state"
          role="status"
          data-testid="data-governance-policy-loading"
        >
          正在读取留存策略…
        </div>
      ) : null}

      {loadError ? (
        <p className="ao-health-error" role="alert" data-testid="data-governance-policy-error">
          {loadError}
        </p>
      ) : null}

      {error ? (
        <p className="ao-health-error" role="alert" data-testid="retention-policy-error">
          {error}
        </p>
      ) : null}

      {open && settings ? (
        <form
          className="ao-health-policy-form"
          onSubmit={(event) => {
            event.preventDefault();
            onSave();
          }}
        >
          <div className="ao-health-policy-grid">
            {RETENTION_POLICY_NUMERIC_FIELDS.map((field) => {
              const range = bounds[field.key] ?? RETENTION_POLICY_FALLBACK_BOUNDS[field.key];
              return (
                <label key={field.key} className="ao-health-policy-field">
                  <span>{field.label}</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    spellCheck={false}
                    data-testid={field.testId}
                    value={form.values[field.key] ?? ''}
                    disabled={busy}
                    onChange={(event) => onFieldChange(field.key, event.target.value)}
                  />
                  {range ? (
                    <small>
                      范围 {range[0]}–{range[1]}
                    </small>
                  ) : null}
                </label>
              );
            })}
          </div>

          <label className="ao-health-policy-check">
            <input
              type="checkbox"
              data-testid={RETENTION_POLICY_VACUUM_TEST_ID}
              checked={form.vacuumDatabases}
              disabled={busy}
              onChange={(event) => onVacuumChange(event.target.checked)}
            />
            <span>清理后 VACUUM 数据库</span>
          </label>

          <div className="ao-health-governance-actions">
            <button
              type="submit"
              className="ao-health-refresh ao-health-governance-button"
              data-testid="retention-policy-save"
              disabled={busy}
              aria-busy={busy || undefined}
            >
              保存策略
            </button>
            <button
              type="button"
              className="ao-health-refresh ao-health-governance-button"
              data-testid="retention-policy-reset"
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={onReset}
            >
              恢复默认
            </button>
          </div>

          {saved ? (
            <p
              className="ao-health-governance-report ao-health-governance-success"
              role="status"
              data-testid="retention-policy-saved"
            >
              {saved}
            </p>
          ) : null}
        </form>
      ) : null}
    </section>
  );
}

interface DataGovernanceSectionProps {
  headingId: string;
  snapshot: RetentionStorageSnapshot | null;
  history: RetentionHistoryEntry[];
  loading: boolean;
  action: '' | 'preview' | 'run';
  error: string;
  reportText: string;
  previewed: boolean;
  onRefresh: () => void;
  onPreview: () => void;
  onRun: () => void;
  worktreesVisible: boolean;
  worktreeBusy: boolean;
  worktreeError: string;
  worktreePreviewed: boolean;
  worktreeReportText: string;
  onWorktreePreview: () => void;
  onWorktreeRun: () => void;
  policyOpen: boolean;
  policyLoading: boolean;
  policyBusy: boolean;
  policySettings: RetentionPolicySettings | null;
  policyForm: RetentionPolicyFormInput;
  policyBounds: Record<string, [number, number]>;
  policyLoadError: string;
  policyError: string;
  policySaved: string;
  onPolicyToggle: () => void;
  onPolicyFieldChange: (key: string, value: string) => void;
  onPolicyVacuumChange: (checked: boolean) => void;
  onPolicySave: () => void;
  onPolicyReset: () => void;
}

function DataGovernanceSection({
  headingId,
  snapshot,
  history,
  loading,
  action,
  error,
  reportText,
  previewed,
  onRefresh,
  onPreview,
  onRun,
  worktreesVisible,
  worktreeBusy,
  worktreeError,
  worktreePreviewed,
  worktreeReportText,
  onWorktreePreview,
  onWorktreeRun,
  policyOpen,
  policyLoading,
  policyBusy,
  policySettings,
  policyForm,
  policyBounds,
  policyLoadError,
  policyError,
  policySaved,
  onPolicyToggle,
  onPolicyFieldChange,
  onPolicyVacuumChange,
  onPolicySave,
  onPolicyReset
}: DataGovernanceSectionProps) {
  const actionBusy = action !== '';
  const refreshBusy = loading || actionBusy;
  const categories = useMemo(() => {
    if (!snapshot) return [];
    return [...snapshot.categories].sort((left, right) => right.bytes - left.bytes);
  }, [snapshot]);
  const visibleHistory = useMemo(() => history.slice(-12), [history]);
  const historyMaxBytes = useMemo(
    () => visibleHistory.reduce((max, entry) => Math.max(max, entry.totalBytes), 0),
    [visibleHistory]
  );

  return (
    <section
      className="ao-health-governance"
      data-testid="data-governance"
      aria-labelledby={headingId}
    >
      <header className="ao-health-governance-head">
        <h3 id={headingId}>数据治理</h3>
        <p className="ao-health-governance-desc">{GOVERNANCE_DESCRIPTION}</p>
      </header>

      {loading ? (
        <div
          className="ao-health-state ao-health-governance-state"
          role="status"
          data-testid="data-governance-loading"
        >
          正在读取存储占用…
        </div>
      ) : null}

      {error ? (
        <p className="ao-health-error" role="alert" data-testid="data-governance-error">
          {error}
        </p>
      ) : null}

      {snapshot ? (
        <div className="ao-health-governance-summary">
          <div className="ao-health-governance-total" data-testid="data-governance-total">
            {formatBytes(snapshot.totalBytes)} · {snapshot.totalFiles} 个文件
          </div>
          <ul className="ao-health-governance-list">
            {categories.map((category) => (
              <li
                key={category.key}
                className="ao-health-governance-item"
                data-testid={`data-governance-category-${category.key}`}
              >
                <div className="ao-health-governance-item-head">
                  <strong className="ao-health-governance-item-label">{category.label}</strong>
                  {category.actionable ? (
                    <span className="ao-health-governance-tag">可治理</span>
                  ) : null}
                  <span className="ao-health-governance-item-bytes">
                    {formatBytes(category.bytes)}
                  </span>
                  <span className="ao-health-governance-item-count">{category.count} 项</span>
                </div>
                {category.hint ? (
                  <p className="ao-health-governance-hint">{category.hint}</p>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <section
        className="ao-health-governance-block"
        data-testid="data-governance-history-section"
        aria-label="治理历史"
      >
        <header className="ao-health-governance-block-head">
          <h4>治理历史</h4>
        </header>
        {history.length === 0 ? (
          <p className="ao-health-history-empty" data-testid="data-governance-history-empty">
            暂无治理历史
          </p>
        ) : (
          <>
            <p className="ao-health-history-summary" data-testid="data-governance-history-summary">
              {summarizeGovernanceHistory(history)}
            </p>
            <div className="ao-health-history-bars">
              {visibleHistory.map((entry, index) => (
                <span
                  key={`${entry.ts}-${index}`}
                  className={`ao-health-history-bar${isCleanupEntry(entry) ? ' is-cleanup' : ''}`}
                  data-testid="data-governance-history-bar"
                  data-kind={entry.kind}
                  title={historyBarTitle(entry)}
                  style={{ height: historyBarHeight(entry, historyMaxBytes) }}
                />
              ))}
            </div>
          </>
        )}
      </section>

      <div className="ao-health-governance-actions">
        <button
          type="button"
          className="ao-health-refresh ao-health-governance-button"
          data-testid="data-governance-refresh"
          disabled={refreshBusy}
          aria-busy={refreshBusy || undefined}
          onClick={onRefresh}
        >
          刷新快照
        </button>
        <button
          type="button"
          className="ao-health-refresh ao-health-governance-button"
          data-testid="data-governance-preview"
          disabled={actionBusy}
          aria-busy={actionBusy || undefined}
          onClick={onPreview}
        >
          预览可释放空间
        </button>
        <button
          type="button"
          className="ao-health-refresh ao-health-governance-button is-danger"
          data-testid="data-governance-run"
          disabled={actionBusy || !previewed}
          aria-busy={actionBusy || undefined}
          onClick={onRun}
        >
          确认执行
        </button>
      </div>

      {reportText ? (
        <p
          className="ao-health-governance-report"
          role="status"
          data-testid="data-governance-report"
        >
          {reportText}
        </p>
      ) : null}

      {worktreesVisible ? (
        <WorktreeGovernanceBlock
          busy={worktreeBusy}
          error={worktreeError}
          previewed={worktreePreviewed}
          reportText={worktreeReportText}
          onPreview={onWorktreePreview}
          onRun={onWorktreeRun}
        />
      ) : null}

      <PolicyGovernanceBlock
        open={policyOpen}
        loading={policyLoading}
        busy={policyBusy}
        settings={policySettings}
        form={policyForm}
        bounds={policyBounds}
        loadError={policyLoadError}
        error={policyError}
        saved={policySaved}
        onToggle={onPolicyToggle}
        onFieldChange={onPolicyFieldChange}
        onVacuumChange={onPolicyVacuumChange}
        onSave={onPolicySave}
        onReset={onPolicyReset}
      />
    </section>
  );
}

export function HealthPanel({
  open,
  loading = false,
  error,
  report,
  onRefresh,
  onClose
}: HealthPanelProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const governanceHeadingId = `${baseId}-governance-heading`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const governanceSeqRef = useRef(0);
  const policySeqRef = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const [localRefreshError, setLocalRefreshError] = useState('');
  const [storageSnapshot, setStorageSnapshot] = useState<RetentionStorageSnapshot | null>(null);
  const [governanceHistory, setGovernanceHistory] = useState<RetentionHistoryEntry[]>([]);
  const [governanceLoading, setGovernanceLoading] = useState(false);
  const [governanceError, setGovernanceError] = useState('');
  const [governanceReportText, setGovernanceReportText] = useState('');
  const [governanceAction, setGovernanceAction] = useState<'' | 'preview' | 'run'>('');
  const [governancePreviewed, setGovernancePreviewed] = useState(false);
  const [worktreeAction, setWorktreeAction] = useState<'' | 'preview' | 'run'>('');
  const [worktreeError, setWorktreeError] = useState('');
  const [worktreePreviewed, setWorktreePreviewed] = useState(false);
  const [worktreeReportText, setWorktreeReportText] = useState('');
  const [policySettings, setPolicySettings] = useState<RetentionPolicySettings | null>(null);
  const [policyForm, setPolicyForm] = useState<RetentionPolicyFormInput>(EMPTY_POLICY_FORM);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [policyLoading, setPolicyLoading] = useState(false);
  const [policyAction, setPolicyAction] = useState<'' | 'save' | 'reset'>('');
  const [policyLoadError, setPolicyLoadError] = useState('');
  const [policyError, setPolicyError] = useState('');
  const [policySaved, setPolicySaved] = useState('');

  openRef.current = open;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) {
      setLocalRefreshError('');
      governanceSeqRef.current += 1;
      policySeqRef.current += 1;
    }
  }, [open]);

  const loadGovernance = useCallback(async (): Promise<void> => {
    const seq = ++governanceSeqRef.current;
    setGovernanceLoading(true);
    setGovernanceError('');
    try {
      const storageRequest =
        typeof api.getRetentionStorage === 'function'
          ? Promise.resolve(api.getRetentionStorage())
          : Promise.resolve(null);
      const statusRequest =
        typeof api.getRetentionStatus === 'function'
          ? Promise.resolve(api.getRetentionStatus())
          : Promise.resolve(null);
      const [storageResponse] = await Promise.all([storageRequest, statusRequest]);
      if (!mountedRef.current || seq !== governanceSeqRef.current) return;
      if (storageResponse !== null && storageResponse !== undefined) {
        setStorageSnapshot(extractStorageSnapshot(storageResponse));
        setGovernanceHistory(extractStorageHistory(storageResponse));
      }
    } catch {
      if (!mountedRef.current || seq !== governanceSeqRef.current) return;
      setGovernanceError(GOVERNANCE_LOAD_ERROR);
    } finally {
      if (mountedRef.current && seq === governanceSeqRef.current) {
        setGovernanceLoading(false);
      }
    }
  }, []);

  const loadPolicySettings = useCallback(async (): Promise<void> => {
    if (typeof api.getRetentionSettings !== 'function') return;
    const seq = ++policySeqRef.current;
    setPolicyLoading(true);
    setPolicyLoadError('');
    try {
      const response = await api.getRetentionSettings();
      if (!mountedRef.current || seq !== policySeqRef.current) return;
      const normalized = normalizeRetentionPolicySettings(response);
      if (!normalized) throw new Error('invalid retention settings');
      setPolicySettings(normalized);
      setPolicyForm(retentionPolicyFormFromSettings(normalized));
    } catch {
      if (!mountedRef.current || seq !== policySeqRef.current) return;
      setPolicyLoadError(POLICY_LOAD_ERROR);
    } finally {
      if (mountedRef.current && seq === policySeqRef.current) {
        setPolicyLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadGovernance();
    void loadPolicySettings();
  }, [open, loadGovernance, loadPolicySettings]);

  async function handleGovernanceAction(kind: 'preview' | 'run'): Promise<void> {
    if (governanceAction) return;
    if (kind === 'run' && !governancePreviewed) return;
    if (typeof api.runRetention !== 'function') {
      setGovernanceError(GOVERNANCE_ACTION_ERROR);
      return;
    }
    setGovernanceAction(kind);
    setGovernanceError('');
    try {
      const body = kind === 'preview' ? { dryRun: true } : { dryRun: false, confirm: true };
      const response = await api.runRetention(body);
      if (!mountedRef.current || !openRef.current) return;
      const report = extractRetentionReport(response);
      setGovernanceReportText(summarizeGovernanceReport(report));
      if (kind === 'preview') {
        setGovernancePreviewed(true);
      } else {
        setGovernancePreviewed(false);
        await loadGovernance();
      }
    } catch {
      if (mountedRef.current && openRef.current) {
        setGovernanceError(GOVERNANCE_ACTION_ERROR);
      }
    } finally {
      if (mountedRef.current) setGovernanceAction('');
    }
  }

  async function handleWorktreePreview(): Promise<void> {
    if (worktreeAction) return;
    if (typeof api.cleanupWorkbenchWorktrees !== 'function') {
      setWorktreeError(WORKTREE_PREVIEW_ERROR);
      return;
    }
    setWorktreeAction('preview');
    setWorktreeError('');
    try {
      const response = await api.cleanupWorkbenchWorktrees({ dryRun: true });
      if (!mountedRef.current || !openRef.current) return;
      const root = extractCleanupResponse(response);
      setWorktreePreviewed(true);
      setWorktreeReportText(summarizeWorktreePreview(root));
    } catch {
      if (mountedRef.current && openRef.current) {
        setWorktreePreviewed(false);
        setWorktreeReportText('');
        setWorktreeError(WORKTREE_PREVIEW_ERROR);
      }
    } finally {
      if (mountedRef.current) setWorktreeAction('');
    }
  }

  async function handleWorktreeRun(): Promise<void> {
    if (worktreeAction || !worktreePreviewed) return;
    if (typeof api.cleanupWorkbenchWorktrees !== 'function') {
      setWorktreeError(WORKTREE_RUN_ERROR);
      return;
    }
    setWorktreeAction('run');
    setWorktreeError('');
    try {
      const response = await api.cleanupWorkbenchWorktrees({ dryRun: false });
      if (!mountedRef.current || !openRef.current) return;
      const root = extractCleanupResponse(response);
      setWorktreeReportText(summarizeWorktreeRun(root));
      setWorktreePreviewed(false);
      await loadGovernance();
    } catch {
      if (mountedRef.current && openRef.current) {
        setWorktreeError(WORKTREE_RUN_ERROR);
      }
    } finally {
      if (mountedRef.current) setWorktreeAction('');
    }
  }

  function handlePolicyFieldChange(key: string, value: string): void {
    setPolicyForm((prev) => ({ ...prev, values: { ...prev.values, [key]: value } }));
    setPolicyError('');
    setPolicySaved('');
  }

  function handlePolicyVacuumChange(checked: boolean): void {
    setPolicyForm((prev) => ({ ...prev, vacuumDatabases: checked }));
    setPolicyError('');
    setPolicySaved('');
  }

  async function handlePolicySave(): Promise<void> {
    if (policyAction) return;
    if (typeof api.setRetentionSettings !== 'function') {
      setPolicySaved('');
      setPolicyError(POLICY_SAVE_ERROR);
      return;
    }
    const built = buildRetentionOverrides(policySettings, policyForm);
    if (!built.ok || !built.overrides) {
      setPolicySaved('');
      setPolicyError(built.error || '策略设置不合法');
      return;
    }
    setPolicyAction('save');
    setPolicyError('');
    setPolicySaved('');
    try {
      const response = await api.setRetentionSettings(built.overrides);
      if (!mountedRef.current || !openRef.current) return;
      const root = asRecord(response);
      if (root && root.ok === false) throw new Error('save failed');
      const normalized = normalizeRetentionPolicySettings(response);
      if (normalized) {
        setPolicySettings(normalized);
        setPolicyForm(retentionPolicyFormFromSettings(normalized));
      }
      setPolicySaved(POLICY_SAVED_MESSAGE);
    } catch {
      if (mountedRef.current && openRef.current) {
        setPolicySaved('');
        setPolicyError(POLICY_SAVE_ERROR);
      }
    } finally {
      if (mountedRef.current) setPolicyAction('');
    }
  }

  async function handlePolicyReset(): Promise<void> {
    if (policyAction) return;
    if (typeof api.setRetentionSettings !== 'function') {
      setPolicySaved('');
      setPolicyError(POLICY_SAVE_ERROR);
      return;
    }
    setPolicyAction('reset');
    setPolicyError('');
    setPolicySaved('');
    try {
      const response = await api.setRetentionSettings({});
      if (!mountedRef.current || !openRef.current) return;
      const root = asRecord(response);
      if (root && root.ok === false) throw new Error('reset failed');
      const normalized = normalizeRetentionPolicySettings(response);
      if (normalized) {
        setPolicySettings(normalized);
        setPolicyForm(retentionPolicyFormFromSettings(normalized));
      } else if (policySettings) {
        const resetSettings: RetentionPolicySettings = {
          ...policySettings,
          overrides: {},
          effective: { ...policySettings.defaults }
        };
        setPolicySettings(resetSettings);
        setPolicyForm(retentionPolicyFormFromSettings(resetSettings));
      }
      setPolicySaved(POLICY_SAVED_MESSAGE);
    } catch {
      if (mountedRef.current && openRef.current) {
        setPolicySaved('');
        setPolicyError(POLICY_SAVE_ERROR);
      }
    } finally {
      if (mountedRef.current) setPolicyAction('');
    }
  }

  const normalizedReport = useMemo(() => (report ? normalizeHealthReport(report) : null), [report]);
  const worktreesVisible = useMemo(() => {
    if (!storageSnapshot) return false;
    const category = storageSnapshot.categories.find((entry) => entry.key === 'worktrees');
    if (!category) return false;
    return category.count > 0 || category.bytes > 0;
  }, [storageSnapshot]);
  const policyBounds = policySettings?.bounds ?? RETENTION_POLICY_FALLBACK_BOUNDS;

  const externalError = typeof error === 'string' ? error.trim() : '';
  const visibleError = externalError || localRefreshError;
  const busy = refreshing || loading;
  const overallTone: string = normalizedReport
    ? overallStatus(normalizedReport)
    : visibleError && !busy
      ? 'error'
      : 'unknown';
  const overallRaw = normalizedReport?.overall?.trim() || overallTone;
  const overallText = normalizedReport
    ? overallLabel(overallTone)
    : busy
      ? '检查中'
      : visibleError
        ? '检查失败'
        : '尚未检查';
  const generatedAt = normalizedReport?.generatedAt
    ? formatGeneratedAt(normalizedReport.generatedAt)
    : '';

  if (!open) return null;

  async function handleRefresh(): Promise<void> {
    if (inFlightRef.current || busy || !onRefresh) return;
    inFlightRef.current = true;
    setRefreshing(true);
    setLocalRefreshError('');
    void loadGovernance();
    void loadPolicySettings();
    try {
      await onRefresh();
    } catch {
      if (mountedRef.current && openRef.current) {
        setLocalRefreshError(REFRESH_REJECTED_MESSAGE);
      }
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) setRefreshing(false);
    }
  }

  const errorText = visibleError
    ? normalizedReport
      ? `刷新失败，下方显示的是上次检查结果，可能不是最新：${visibleError}`
      : `健康检查失败：${visibleError}`
    : '';

  return (
    <Modal
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={closeButtonRef}
      dialogClassName="ao-health-dialog ao-modal--lg"
      overlayClassName="ao-health-overlay"
      ariaBusy={busy || undefined}
      testId="health-panel"
      overlayTestId="health-overlay"
    >
      <div className="ao-health-shell">
        <header className="ao-health-header">
          <div className="ao-health-heading">
            <h2 id={titleId}>系统健康</h2>
            <p id={descriptionId}>只读检查本机数据与数据源，不修改任何文件</p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="ao-health-close"
            aria-label="关闭系统健康面板"
            title="关闭系统健康面板"
            data-testid="health-close"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="ao-health-body">
          <div className="ao-health-overview" data-testid="health-overview">
            <div className="ao-health-overview-main">
              <span
                className={`ao-health-badge ao-health-overall-badge is-${overallTone}`}
                data-testid="health-overall"
                data-status={overallRaw}
              >
                <span className="ao-health-status-dot" aria-hidden="true" />
                {overallText}
              </span>
              <div className="ao-health-meta">
                {generatedAt ? (
                  <time dateTime={normalizedReport?.generatedAt}>生成时间：{generatedAt}</time>
                ) : null}
                {normalizedReport?.version ? <span>版本：{normalizedReport.version}</span> : null}
              </div>
            </div>

            <button
              type="button"
              className="ao-health-refresh"
              data-testid="health-refresh"
              disabled={busy || !onRefresh}
              aria-busy={busy || undefined}
              onClick={() => {
                void handleRefresh();
              }}
            >
              {busy ? '刷新中…' : '刷新'}
            </button>
          </div>

          {errorText ? (
            <p className="ao-health-error" role="alert" data-testid="health-error">
              {errorText}
            </p>
          ) : null}

          {busy && !normalizedReport ? (
            <div className="ao-health-state" role="status" data-testid="health-loading">
              正在检查数据与数据源…
            </div>
          ) : null}

          {!busy && !normalizedReport && !errorText ? (
            <div className="ao-health-state" data-testid="health-empty">
              <span className="ao-empty-star" aria-hidden="true">
                ✦
              </span>
              <span>暂无健康检查结果，点击刷新开始检查</span>
            </div>
          ) : null}

          {normalizedReport ? (
            <div className="ao-health-sections">
              <HealthSectionView
                baseId={baseId}
                sectionKey="data"
                section={normalizedReport.data}
              />
              <HealthSectionView
                baseId={baseId}
                sectionKey="sources"
                section={normalizedReport.sources}
              />
            </div>
          ) : null}

          <DataGovernanceSection
            headingId={governanceHeadingId}
            snapshot={storageSnapshot}
            history={governanceHistory}
            loading={governanceLoading}
            action={governanceAction}
            error={governanceError}
            reportText={governanceReportText}
            previewed={governancePreviewed}
            onRefresh={() => {
              void loadGovernance();
              void loadPolicySettings();
            }}
            onPreview={() => {
              void handleGovernanceAction('preview');
            }}
            onRun={() => {
              void handleGovernanceAction('run');
            }}
            worktreesVisible={worktreesVisible}
            worktreeBusy={worktreeAction !== ''}
            worktreeError={worktreeError}
            worktreePreviewed={worktreePreviewed}
            worktreeReportText={worktreeReportText}
            onWorktreePreview={() => {
              void handleWorktreePreview();
            }}
            onWorktreeRun={() => {
              void handleWorktreeRun();
            }}
            policyOpen={policyOpen}
            policyLoading={policyLoading}
            policyBusy={policyAction !== ''}
            policySettings={policySettings}
            policyForm={policyForm}
            policyBounds={policyBounds}
            policyLoadError={policyLoadError}
            policyError={policyError}
            policySaved={policySaved}
            onPolicyToggle={() => {
              setPolicyOpen((prev) => !prev);
            }}
            onPolicyFieldChange={handlePolicyFieldChange}
            onPolicyVacuumChange={handlePolicyVacuumChange}
            onPolicySave={() => {
              void handlePolicySave();
            }}
            onPolicyReset={() => {
              void handlePolicyReset();
            }}
          />
        </div>
      </div>
    </Modal>
  );
}
