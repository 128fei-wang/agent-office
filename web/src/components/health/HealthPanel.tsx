import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import type {
  RetentionRunReport,
  RetentionStorageCategory,
  RetentionStorageSnapshot
} from '../../api/types';
import { Modal } from '../modal/Modal';
import {
  checkDisplayName,
  checkStatusLabel,
  countHealthSection,
  formatBytes,
  formatExtraHealthCounts,
  formatGeneratedAt,
  formatHealthCounts,
  formatHealthDetails,
  normalizeCheckStatus,
  normalizeHealthReport,
  overallLabel,
  overallStatus,
  sectionOverallStatus,
  sectionTitle,
  summarizeGovernanceReport,
  type HealthCheck,
  type HealthPanelProps,
  type HealthSection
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

function extractRetentionReport(payload: unknown): RetentionRunReport {
  const root = asRecord(payload);
  if (!root) throw new Error('invalid retention response');
  if (root.ok === false) throw new Error('retention failed');
  const report = asRecord(root.report) ?? root;
  return report as RetentionRunReport;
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

interface DataGovernanceSectionProps {
  headingId: string;
  snapshot: RetentionStorageSnapshot | null;
  loading: boolean;
  action: '' | 'preview' | 'run';
  error: string;
  reportText: string;
  previewed: boolean;
  onRefresh: () => void;
  onPreview: () => void;
  onRun: () => void;
}

function DataGovernanceSection({
  headingId,
  snapshot,
  loading,
  action,
  error,
  reportText,
  previewed,
  onRefresh,
  onPreview,
  onRun
}: DataGovernanceSectionProps) {
  const actionBusy = action !== '';
  const refreshBusy = loading || actionBusy;
  const categories = useMemo(() => {
    if (!snapshot) return [];
    return [...snapshot.categories].sort((left, right) => right.bytes - left.bytes);
  }, [snapshot]);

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
  const [refreshing, setRefreshing] = useState(false);
  const [localRefreshError, setLocalRefreshError] = useState('');
  const [storageSnapshot, setStorageSnapshot] = useState<RetentionStorageSnapshot | null>(null);
  const [governanceLoading, setGovernanceLoading] = useState(false);
  const [governanceError, setGovernanceError] = useState('');
  const [governanceReportText, setGovernanceReportText] = useState('');
  const [governanceAction, setGovernanceAction] = useState<'' | 'preview' | 'run'>('');
  const [governancePreviewed, setGovernancePreviewed] = useState(false);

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

  useEffect(() => {
    if (!open) return;
    void loadGovernance();
  }, [open, loadGovernance]);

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

  const normalizedReport = useMemo(() => (report ? normalizeHealthReport(report) : null), [report]);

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
            loading={governanceLoading}
            action={governanceAction}
            error={governanceError}
            reportText={governanceReportText}
            previewed={governancePreviewed}
            onRefresh={() => {
              void loadGovernance();
            }}
            onPreview={() => {
              void handleGovernanceAction('preview');
            }}
            onRun={() => {
              void handleGovernanceAction('run');
            }}
          />
        </div>
      </div>
    </Modal>
  );
}
