import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildDeliverySummary,
  buildReworkFeedback,
  deliveryScopeLabel,
  deliveryStatusLabel,
  formatTail,
  latestVerdict,
  reworkBudgetText,
  shortSha,
  verdictLabel,
  verdictTone,
  type DeliveryData
} from './deliveryUtils';
import './deliveryCard.css';

export interface DeliveryCardProps {
  delivery: DeliveryData | null;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onClose?: () => void;
  onOpenWorker?: (codeRunId: string) => void;
  onOpenPr?: (url: string) => void;
  copyText?: (text: string) => Promise<void> | void;
  onReview?: (providerId?: string) => void | Promise<void>;
  onRequestRework?: (feedback?: string) => void | Promise<void>;
  reviewing?: boolean;
  reworking?: boolean;
  reviewError?: string;
  reworkError?: string;
}

function invokeAction(action: () => void | Promise<void>): void {
  try {
    const result: unknown = action();
    if (result && typeof (result as { then?: unknown }).then === 'function') {
      void (result as Promise<unknown>).catch(() => undefined);
    }
  } catch {
    // 错误由上层通过 reviewError / reworkError 展示。
  }
}

const MAX_FILES = 50;
const COPIED_VISIBLE_MS = 2000;

function httpUrl(value: string): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
}

async function defaultCopyText(text: string): Promise<void> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // 剪贴板 API 失败时降级到文本域 + execCommand。
    }
  }
  try {
    if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return;
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.className = 'ao-delivery-card__clipboard-proxy';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    textarea.remove();
  } catch {
    // 剪贴板不可用时静默成功，不向界面抛错。
  }
}

export function DeliveryCard({
  delivery,
  loading = false,
  error = '',
  onRetry,
  onClose,
  onOpenWorker,
  onOpenPr,
  copyText,
  onReview,
  onRequestRework,
  reviewing = false,
  reworking = false,
  reviewError = '',
  reworkError = ''
}: DeliveryCardProps): JSX.Element {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const markCopied = useCallback(() => {
    setCopied(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopied(false);
    }, COPIED_VISIBLE_MS);
  }, []);

  const copySummary = useCallback(() => {
    if (!delivery) return;
    const summary = buildDeliverySummary(delivery);
    void (async () => {
      try {
        if (copyText) {
          await copyText(summary);
        } else {
          await defaultCopyText(summary);
        }
      } catch {
        // 复制失败静默处理。
      }
      markCopied();
    })();
  }, [copyText, delivery, markCopied]);

  const openPr = useCallback(
    (url: string) => {
      const safe = httpUrl(url);
      if (!safe) return;
      if (onOpenPr) {
        onOpenPr(safe);
        return;
      }
      if (typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(safe, '_blank', 'noopener,noreferrer');
      }
    },
    [onOpenPr]
  );

  const state = loading ? 'loading' : error ? 'error' : delivery ? 'ready' : 'empty';

  return (
    <section
      className="ao-delivery-card"
      data-testid="delivery-card"
      data-state={state}
      aria-label="交付卡"
      aria-busy={loading || undefined}
    >
      {state === 'loading' ? (
        <div className="ao-delivery-card__state" data-testid="delivery-loading" role="status">
          <span className="ao-delivery-card__spinner" aria-hidden="true" />
          <p>加载交付卡…</p>
        </div>
      ) : null}

      {state === 'error' ? (
        <div className="ao-delivery-card__state is-error" data-testid="delivery-error" role="alert">
          <p className="ao-delivery-card__error-text">{error}</p>
          {onRetry ? (
            <button
              type="button"
              className="ao-delivery-card__button"
              data-testid="delivery-retry"
              onClick={onRetry}
            >
              重试
            </button>
          ) : null}
        </div>
      ) : null}

      {state === 'empty' ? (
        <div className="ao-delivery-card__state" data-testid="delivery-empty">
          <p>暂无交付信息</p>
        </div>
      ) : null}

      {state === 'ready' && delivery ? (
        <DeliveryBody
          delivery={delivery}
          copied={copied}
          onCopySummary={copySummary}
          onClose={onClose}
          onOpenWorker={onOpenWorker}
          onOpenPr={openPr}
          onReview={onReview}
          onRequestRework={onRequestRework}
          reviewing={reviewing}
          reworking={reworking}
          reviewError={reviewError}
          reworkError={reworkError}
        />
      ) : null}
    </section>
  );
}

interface DeliveryBodyProps {
  delivery: DeliveryData;
  copied: boolean;
  onCopySummary: () => void;
  onClose?: () => void;
  onOpenWorker?: (codeRunId: string) => void;
  onOpenPr: (url: string) => void;
  onReview?: (providerId?: string) => void | Promise<void>;
  onRequestRework?: (feedback?: string) => void | Promise<void>;
  reviewing: boolean;
  reworking: boolean;
  reviewError: string;
  reworkError: string;
}

function DeliveryBody({
  delivery,
  copied,
  onCopySummary,
  onClose,
  onOpenWorker,
  onOpenPr,
  onReview,
  onRequestRework,
  reviewing,
  reworking,
  reviewError,
  reworkError
}: DeliveryBodyProps): JSX.Element {
  const { target, diff, checks, comments, annotations, evidence, actions } = delivery;
  const verdicts = Array.isArray(delivery.verdicts) ? delivery.verdicts : [];
  const rework = delivery.rework ?? { attempts: 0, max: 0, history: [] };
  const latest = latestVerdict(verdicts);
  const orderedVerdicts = [...verdicts].reverse();
  const historyRows = Array.isArray(rework.history) ? rework.history.slice(-3).reverse() : [];
  const reworkReachedLimit = rework.attempts >= rework.max;
  const reworkDisabled = Boolean(reworking) || reworkReachedLimit;
  const showReviewSection = Boolean(onReview || onRequestRework);

  const handleReview = useCallback(() => {
    if (!onReview || reviewing) return;
    invokeAction(() => onReview());
  }, [onReview, reviewing]);

  const handleRequestRework = useCallback(() => {
    if (!onRequestRework || reworking || reworkReachedLimit) return;
    const feedback = latest ? buildReworkFeedback(latest) : undefined;
    invokeAction(() => onRequestRework(feedback));
  }, [latest, onRequestRework, reworkReachedLimit, reworking]);

  const title = target.title || target.codeRunId || '未命名任务';
  const agentParts = [target.agentKind, target.model].filter((part) => part.trim().length > 0);
  const agentText = agentParts.length > 0 ? agentParts.join(' · ') : '—';
  const statusLabel = deliveryStatusLabel(target.status) || '未知';
  const statusKey = target.status || 'unknown';
  const pushParts = [checks.pushedRemote, checks.pushedAt].filter((part) => part.length > 0);
  const visibleFiles = diff.files.slice(0, MAX_FILES);
  const prUrl = httpUrl(checks.prUrl);
  const scopeLabel = deliveryScopeLabel(diff.scope) || '未记录';
  const prWatch = checks.prWatch;

  return (
    <>
      <header className="ao-delivery-card__header">
        <div className="ao-delivery-card__header-copy">
          <span className="ao-delivery-card__eyebrow">交付卡</span>
          <h2 className="ao-delivery-card__title" data-testid="delivery-title">
            {title}
          </h2>
          <span
            className="ao-delivery-card__status"
            data-status={statusKey}
            data-testid="delivery-status"
          >
            {statusLabel}
          </span>
        </div>
        {onClose ? (
          <button
            type="button"
            className="ao-delivery-card__close"
            data-testid="delivery-close"
            aria-label="关闭交付卡"
            title="关闭交付卡"
            onClick={onClose}
          >
            关闭
          </button>
        ) : null}
      </header>

      <div className="ao-delivery-card__summary" data-testid="delivery-summary">
        <div className="ao-delivery-card__meta-row">
          <span className="ao-delivery-card__meta-label">Run</span>
          <code className="ao-delivery-card__meta-value" data-testid="delivery-meta-run">
            {target.codeRunId || '—'}
          </code>
        </div>
        <div className="ao-delivery-card__meta-row">
          <span className="ao-delivery-card__meta-label">分支</span>
          <code className="ao-delivery-card__meta-value" data-testid="delivery-meta-branch">
            {target.branch || '—'}
          </code>
        </div>
        <div className="ao-delivery-card__meta-row">
          <span className="ao-delivery-card__meta-label">Agent</span>
          <span className="ao-delivery-card__meta-value" data-testid="delivery-meta-agent">
            {agentText}
          </span>
        </div>
      </div>

      <div className="ao-delivery-card__body">
        <section
          className="ao-delivery-card__section"
          data-testid="delivery-diff"
          aria-label="改动"
        >
          <h3 className="ao-delivery-card__section-title">改动</h3>
          <div className="ao-delivery-card__row">
            <span
              className="ao-delivery-card__value ao-delivery-card__diff-stats"
              data-testid="delivery-diff-stats"
            >
              {`${diff.filesChanged} 个文件 +${diff.additions} -${diff.deletions}`}
            </span>
            <span className="ao-delivery-card__scope" data-testid="delivery-diff-scope">
              {scopeLabel}
            </span>
          </div>
          {visibleFiles.length > 0 ? (
            <ul className="ao-delivery-card__files" data-testid="delivery-diff-files">
              {visibleFiles.map((file, index) => (
                <li key={`${index}-${file}`}>
                  <code>{file}</code>
                </li>
              ))}
            </ul>
          ) : null}
          {diff.truncated ? (
            <p className="ao-delivery-card__notice" data-testid="delivery-diff-truncated">
              改动过大，仅显示摘要
            </p>
          ) : null}
        </section>

        <section
          className="ao-delivery-card__section"
          data-testid="delivery-checks"
          aria-label="检查"
        >
          <h3 className="ao-delivery-card__section-title">检查</h3>
          <div className="ao-delivery-card__row">
            <span className="ao-delivery-card__label">Commit</span>
            <span className="ao-delivery-card__value" data-testid="delivery-commit">
              {checks.commit ? <code>{shortSha(checks.commit)}</code> : '未提交'}
            </span>
          </div>
          <div className="ao-delivery-card__row">
            <span className="ao-delivery-card__label">推送到</span>
            <span className="ao-delivery-card__value" data-testid="delivery-push">
              {pushParts.length > 0 ? pushParts.join(' · ') : '未推送'}
            </span>
          </div>
          <div className="ao-delivery-card__row">
            <span className="ao-delivery-card__label">PR</span>
            <span className="ao-delivery-card__value ao-delivery-card__pr">
              {prUrl ? (
                <>
                  <button
                    type="button"
                    className="ao-delivery-card__button is-link"
                    data-testid="delivery-pr-open"
                    onClick={() => onOpenPr(prUrl)}
                  >
                    打开 PR
                  </button>
                  <code className="ao-delivery-card__url">{checks.prUrl}</code>
                </>
              ) : (
                <span data-testid="delivery-pr-empty">{checks.prUrl || '未创建 PR'}</span>
              )}
            </span>
          </div>
          {prWatch ? (
            <div className="ao-delivery-card__watch" data-testid="delivery-pr-watch">
              <div className="ao-delivery-card__row">
                <span className="ao-delivery-card__label">PR 看护</span>
                <span className="ao-delivery-card__value" data-testid="delivery-pr-watch-state">
                  {prWatch.enabled ? '已启用' : '已停用'}
                </span>
              </div>
              <div className="ao-delivery-card__row">
                <span className="ao-delivery-card__label">最近动作</span>
                <span className="ao-delivery-card__value" data-testid="delivery-pr-watch-at">
                  {prWatch.lastActionAt || '—'}
                </span>
              </div>
              {prWatch.lastError ? (
                <div
                  className="ao-delivery-card__watch-error"
                  data-testid="delivery-pr-watch-error"
                >
                  {`错误：${prWatch.lastError}`}
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="ao-delivery-card__row">
            <span className="ao-delivery-card__label">测试</span>
            <span className="ao-delivery-card__value" data-testid="delivery-test-command">
              {checks.tests.command ? <code>{checks.tests.command}</code> : '未记录测试命令'}
            </span>
          </div>
          {checks.tests.outputTail ? (
            <pre className="ao-delivery-card__output" data-testid="delivery-test-output">
              {formatTail(checks.tests.outputTail)}
            </pre>
          ) : null}
        </section>

        <section
          className="ao-delivery-card__section"
          data-testid="delivery-feedback"
          aria-label="评论与批注"
        >
          <h3 className="ao-delivery-card__section-title">评论与批注</h3>
          <p className="ao-delivery-card__line" data-testid="delivery-comments">
            {`评论 ${comments.total} · 待处理 ${comments.open} · 已送达 ${comments.sent}`}
          </p>
          <p className="ao-delivery-card__line" data-testid="delivery-annotations">
            {`批注 ${annotations.count} 条`}
          </p>
        </section>

        <section
          className="ao-delivery-card__section"
          data-testid="delivery-evidence"
          aria-label="证据"
        >
          <h3 className="ao-delivery-card__section-title">证据</h3>
          {evidence.length > 0 ? (
            <ul className="ao-delivery-card__evidence-list">
              {evidence.map((item, index) => (
                <li
                  key={`${item.id || item.label}-${index}`}
                  className="ao-delivery-card__evidence-item"
                  data-testid="delivery-evidence-item"
                >
                  {`${item.label}：${item.value}`}
                </li>
              ))}
            </ul>
          ) : (
            <p className="ao-delivery-card__line is-muted">暂无证据</p>
          )}
        </section>

        {showReviewSection ? (
          <section
            className="ao-delivery-card__section"
            data-testid="delivery-ai-review-section"
            aria-label="AI 审阅"
          >
            <h3 className="ao-delivery-card__section-title">AI 审阅</h3>
            <div className="ao-delivery-card__actions">
              {onReview ? (
                <button
                  type="button"
                  className="ao-delivery-card__button is-primary"
                  data-testid="delivery-ai-review"
                  disabled={reviewing}
                  aria-busy={reviewing || undefined}
                  onClick={handleReview}
                >
                  {reviewing ? 'AI 审阅中…' : 'AI 审阅'}
                </button>
              ) : null}
              {onRequestRework ? (
                <button
                  type="button"
                  className="ao-delivery-card__button is-danger"
                  data-testid="delivery-request-rework"
                  disabled={reworkDisabled}
                  aria-busy={reworking || undefined}
                  onClick={handleRequestRework}
                >
                  发回返工
                </button>
              ) : null}
            </div>

            {reviewError ? (
              <p
                className="ao-delivery-card__watch-error"
                data-testid="delivery-review-error"
                role="alert"
              >
                {reviewError}
              </p>
            ) : null}

            {orderedVerdicts.length > 0 ? (
              <div className="ao-delivery-card__verdicts">
                {orderedVerdicts.map((verdict, index) => {
                  const tone = verdictTone(verdict);
                  const findings = Array.isArray(verdict.findings) ? verdict.findings : [];
                  const providerModel = [verdict.provider, verdict.model]
                    .filter((part) => typeof part === 'string' && part.trim().length > 0)
                    .join('/');
                  return (
                    <article
                      key={`${verdict.id || 'verdict'}-${index}`}
                      className="ao-delivery-card__watch"
                      data-testid="delivery-verdict"
                      data-tone={tone}
                    >
                      <div className="ao-delivery-card__row">
                        <span
                          className="ao-delivery-card__scope"
                          data-testid="delivery-verdict-badge"
                          data-tone={tone}
                        >
                          {verdictLabel(verdict)}
                        </span>
                        <span
                          className="ao-delivery-card__line"
                          data-testid="delivery-verdict-summary"
                        >
                          {verdict.summary}
                        </span>
                      </div>
                      {findings.length > 0 ? (
                        <ul
                          className="ao-delivery-card__files"
                          data-testid="delivery-verdict-findings"
                        >
                          {findings.map((finding, findingIndex) => (
                            <li
                              key={`${finding.file || 'finding'}-${findingIndex}`}
                              data-testid="delivery-verdict-finding"
                            >
                              {`[${finding.severity}] ${finding.file}:${finding.line} ${finding.body}`}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p
                          className="ao-delivery-card__line is-muted"
                          data-testid="delivery-verdict-empty-findings"
                        >
                          无具体问题
                        </p>
                      )}
                      <div
                        className="ao-delivery-card__meta-row"
                        data-testid="delivery-verdict-meta"
                      >
                        <span className="ao-delivery-card__meta-value">{providerModel || '—'}</span>
                        <span
                          className="ao-delivery-card__meta-value"
                          data-testid="delivery-verdict-tokens"
                        >
                          {`tokens ${verdict.tokensIn} / ${verdict.tokensOut}`}
                        </span>
                        {verdict.createdAt ? (
                          <time
                            className="ao-delivery-card__meta-value"
                            dateTime={verdict.createdAt}
                          >
                            {verdict.createdAt}
                          </time>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : null}

            <div className="ao-delivery-card__watch" data-testid="delivery-rework-progress">
              <div className="ao-delivery-card__row">
                <span className="ao-delivery-card__label">返工进度</span>
                <span
                  className="ao-delivery-card__value"
                  data-testid="delivery-rework-count"
                >{`返工 ${rework.attempts}/${rework.max}`}</span>
              </div>
              <div className="ao-delivery-card__row">
                <span className="ao-delivery-card__label">Token 预算</span>
                <span className="ao-delivery-card__value" data-testid="delivery-rework-budget">
                  {reworkBudgetText(rework)}
                </span>
              </div>
              {historyRows.length > 0 ? (
                <ul className="ao-delivery-card__files" data-testid="delivery-rework-history">
                  {historyRows.map((entry, index) => {
                    const row =
                      entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
                    const at = typeof row.at === 'string' ? row.at : '';
                    const newCodeRunId =
                      typeof row.newCodeRunId === 'string' ? row.newCodeRunId : '';
                    const errorText = typeof row.error === 'string' ? row.error : '';
                    const detail = newCodeRunId || errorText;
                    return (
                      <li key={`history-${index}`} data-testid="delivery-rework-history-item">
                        {[at, detail].filter((part) => part.length > 0).join(' · ') || '—'}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {rework.escalated ? (
                <p
                  className="ao-delivery-card__notice"
                  data-testid="delivery-rework-escalated"
                  role="status"
                >
                  返工已达上限，已升级到 Needs You
                </p>
              ) : null}
            </div>

            {reworkError ? (
              <p
                className="ao-delivery-card__watch-error"
                data-testid="delivery-rework-error"
                role="alert"
              >
                {reworkError}
              </p>
            ) : null}
          </section>
        ) : null}

        {actions.length > 0 ? (
          <section
            className="ao-delivery-card__section"
            data-testid="delivery-actions-section"
            aria-label="操作"
          >
            <h3 className="ao-delivery-card__section-title">操作</h3>
            <div className="ao-delivery-card__actions" data-testid="delivery-actions">
              {actions.map((action, index) => {
                const key = `${action.id || action.label}-${index}`;
                if (action.id === 'copy_summary') {
                  return (
                    <button
                      key={key}
                      type="button"
                      className="ao-delivery-card__button is-primary"
                      data-testid="delivery-action-copy_summary"
                      onClick={onCopySummary}
                    >
                      {action.label || '复制摘要'}
                    </button>
                  );
                }
                if (action.id === 'open_pr') {
                  const url = httpUrl(action.url || checks.prUrl);
                  return (
                    <button
                      key={key}
                      type="button"
                      className="ao-delivery-card__button"
                      data-testid="delivery-action-open_pr"
                      disabled={!url}
                      onClick={() => {
                        if (url) onOpenPr(url);
                      }}
                    >
                      {action.label || '打开 PR'}
                    </button>
                  );
                }
                if (action.id === 'open_worker') {
                  return (
                    <button
                      key={key}
                      type="button"
                      className="ao-delivery-card__button"
                      data-testid="delivery-action-open_worker"
                      onClick={() => onOpenWorker?.(target.codeRunId)}
                    >
                      {action.label || '查看 Worker 详情'}
                    </button>
                  );
                }
                if (action.id === 'ai_review') {
                  if (!onReview) return null;
                  return (
                    <button
                      key={key}
                      type="button"
                      className="ao-delivery-card__button"
                      data-testid="delivery-action-ai_review"
                      disabled={reviewing}
                      aria-busy={reviewing || undefined}
                      onClick={handleReview}
                    >
                      {action.label || 'AI 审阅'}
                    </button>
                  );
                }
                if (action.id === 'request_rework') {
                  if (!onRequestRework) return null;
                  return (
                    <button
                      key={key}
                      type="button"
                      className="ao-delivery-card__button"
                      data-testid="delivery-action-request_rework"
                      disabled={reworkDisabled}
                      aria-busy={reworking || undefined}
                      onClick={handleRequestRework}
                    >
                      {action.label || '发回返工'}
                    </button>
                  );
                }
                const url = httpUrl(action.url || '');
                return (
                  <button
                    key={key}
                    type="button"
                    className="ao-delivery-card__button"
                    data-testid={`delivery-action-${action.id || index}`}
                    disabled={!url}
                    onClick={() => {
                      if (url) onOpenPr(url);
                    }}
                  >
                    {action.label || action.id || '操作'}
                  </button>
                );
              })}
              {copied ? (
                <span
                  className="ao-delivery-card__copied"
                  data-testid="delivery-copied"
                  role="status"
                >
                  已复制
                </span>
              ) : null}
            </div>
          </section>
        ) : null}
      </div>
    </>
  );
}
