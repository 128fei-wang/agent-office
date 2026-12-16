import type { KeyboardEvent } from 'react';
import type { ReviewComment } from '../../api/types';
import type { DiffSelection } from './DiffViewer';
import {
  deliveryStatusLabel,
  deliveryStatusTone,
  normalizeDeliveryStatus,
  normalizeReplyStatus,
  replyStatusLabel,
  replyStatusTone,
  reviewScopeLabel
} from './reviewStatus';
import './review.css';

export interface ReviewCommentsProps {
  comments: ReviewComment[];
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  selection?: DiffSelection | null;
  draft: string;
  onDraftChange: (value: string) => void;
  submitting: boolean;
  submitError: string;
  submitNotice: string;
  onSubmit: () => void;
  onCancelSelection?: () => void;
}

function locationLabel(comment: ReviewComment): string {
  const start = Number(comment.line || 0);
  const end = Number(comment.lineEnd || start);
  if (!comment.file) return '未定位';
  return `${comment.file}:${start}${end && end !== start ? `-${end}` : ''}`;
}

export function ReviewComments({
  comments,
  loading = false,
  error = '',
  onRetry,
  selection = null,
  draft,
  onDraftChange,
  submitting,
  submitError,
  submitNotice,
  onSubmit,
  onCancelSelection
}: ReviewCommentsProps) {
  const canSubmit = !!selection && draft.trim().length > 0 && !submitting;

  function handleDraftKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape' && !submitting) {
      event.preventDefault();
      event.stopPropagation();
      onCancelSelection?.();
      return;
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && canSubmit) {
      event.preventDefault();
      event.stopPropagation();
      onSubmit();
    }
  }

  return (
    <section className="ao-review" data-testid="review-comments" aria-label="审阅评论">
      <div className="ao-review__list">
        <header className="ao-review__head">
          <strong>审阅评论</strong>
          <span className="ao-count-pill">{comments.length}</span>
          {loading && comments.length > 0 ? (
            <span className="ao-review__refreshing" role="status">
              正在刷新…
            </span>
          ) : null}
        </header>

        {loading && comments.length === 0 ? (
          <div className="ao-inline-status" role="status">
            <span className="ao-spinner" aria-hidden="true" />
            正在加载评论…
          </div>
        ) : null}

        {error ? (
          <div className="ao-inline-alert" role="alert">
            <span>{error}</span>
            {onRetry ? (
              <button type="button" className="ao-btn ao-btn--small" onClick={onRetry}>
                重试
              </button>
            ) : null}
          </div>
        ) : null}

        {!loading && !error && comments.length === 0 ? (
          <div className="ao-review__empty" data-testid="comments-empty" role="status">
            还没有审阅评论。在 diff 中选择代码行即可添加。
          </div>
        ) : null}

        {comments.map((comment) => {
          const delivery = normalizeDeliveryStatus(comment.deliveryStatus);
          const reply = normalizeReplyStatus(comment.replyStatus);
          return (
            <article
              key={comment.id}
              className="ao-comment-card"
              data-testid={`review-comment-${comment.id}`}
            >
              <div className="ao-comment-card__top">
                <code className="ao-comment-card__loc" title={locationLabel(comment)}>
                  {locationLabel(comment)}
                </code>
                {comment.scope ? (
                  <span className="ao-badge ao-badge--neutral">
                    {reviewScopeLabel(comment.scope)}
                  </span>
                ) : null}
                {comment.deliveryStatus ? (
                  <span
                    className="ao-badge"
                    data-tone={deliveryStatusTone(delivery)}
                    data-delivery-status={delivery}
                  >
                    {deliveryStatusLabel(delivery)}
                  </span>
                ) : null}
              </div>

              <p className="ao-comment-card__body">{comment.body || ''}</p>

              {comment.deliveryStatus || comment.replyStatus ? (
                <div className="ao-comment-card__receipts">
                  {comment.deliveryStatus ? (
                    <span>投递：{deliveryStatusLabel(delivery)}</span>
                  ) : null}
                  {comment.replyStatus ? (
                    <span data-tone={replyStatusTone(reply)} data-reply-status={reply}>
                      回复：{replyStatusLabel(reply)}
                    </span>
                  ) : null}
                </div>
              ) : null}

              {comment.replySummary ? (
                <p className="ao-comment-card__reply">回复：{comment.replySummary}</p>
              ) : null}

              {comment.error ? (
                <p className="ao-comment-card__error" role="alert">
                  错误：{comment.error}
                </p>
              ) : null}
            </article>
          );
        })}
      </div>

      {submitNotice ? (
        <p className="ao-inline-success" role="status" data-testid="comment-submit-notice">
          {submitNotice}
        </p>
      ) : null}

      {selection ? (
        <section
          className="ao-comment-composer"
          data-testid="comment-composer"
          aria-label="行内评论编辑器"
          aria-busy={submitting || undefined}
        >
          <div className="ao-comment-composer__head">
            <strong>行内评论</strong>
            <button
              type="button"
              className="ao-btn ao-btn--ghost ao-btn--small"
              onClick={onCancelSelection}
              disabled={submitting}
              aria-label="取消行内评论"
            >
              取消
            </button>
          </div>

          <div className="ao-comment-composer__target">
            <code>
              {selection.file}:{selection.line}
              {selection.lineEnd !== selection.line ? `-${selection.lineEnd}` : ''}
            </code>
            <span className="ao-badge ao-badge--neutral">新版本行</span>
          </div>

          {selection.lineContent ? (
            <pre className="ao-comment-composer__snippet">{selection.lineContent}</pre>
          ) : null}

          <textarea
            className="ao-comment-composer__input"
            aria-label="行内评论内容"
            value={draft}
            onChange={(event) => onDraftChange(event.target.value)}
            onKeyDown={handleDraftKeyDown}
            placeholder="写下修改意见…"
            rows={3}
            maxLength={2000}
            disabled={submitting}
          />

          <div className="ao-comment-composer__actions">
            <button
              type="button"
              className="ao-btn ao-btn--primary"
              onClick={onSubmit}
              disabled={!canSubmit}
              aria-busy={submitting || undefined}
              data-testid="send-comment"
            >
              {submitting ? '发送中…' : '发送评论'}
            </button>
          </div>

          {submitError ? (
            <p className="ao-inline-alert" role="alert" data-testid="comment-submit-error">
              {submitError}
            </p>
          ) : null}
        </section>
      ) : null}
    </section>
  );
}
