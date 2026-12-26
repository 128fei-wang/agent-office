import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Modal } from '../modal/Modal';
import {
  checkDisplayName,
  checkStatusLabel,
  countHealthSection,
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
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const [refreshing, setRefreshing] = useState(false);
  const [localRefreshError, setLocalRefreshError] = useState('');

  openRef.current = open;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) setLocalRefreshError('');
  }, [open]);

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
        </div>
      </div>
    </Modal>
  );
}
