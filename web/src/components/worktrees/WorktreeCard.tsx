import {
  formatWorktreeTime,
  prSummary,
  statusLabel,
  statusReasonLabel,
  type WorktreeCardData
} from './worktreeUtils';

export interface WorktreeCardProps {
  card: WorktreeCardData;
  onOpen?: (card: WorktreeCardData) => void;
  onOpenDiff?: (card: WorktreeCardData) => void;
  onOpenDelivery?: (codeRunId: string) => void;
}

const STATUS_GLYPHS: Record<WorktreeCardData['status'], string> = {
  working: '◐',
  blocked: '!',
  review: '◉',
  done: '✓',
  failed: '✕',
  idle: '○'
};

function httpUrl(value?: string): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
}

export function WorktreeCard({
  card,
  onOpen,
  onOpenDiff,
  onOpenDelivery
}: WorktreeCardProps): JSX.Element {
  const reason = statusReasonLabel(card.statusReason);
  const summary = prSummary(card);
  const prHref = httpUrl(card.prUrl);
  const time = formatWorktreeTime(card.updatedAt || card.createdAt);
  const comments =
    typeof card.commentsCount === 'number' && card.commentsCount > 0
      ? Math.floor(card.commentsCount)
      : 0;
  const agentParts = [card.agentName, card.model].filter(
    (part): part is string => typeof part === 'string' && part.trim().length > 0
  );
  const glyph = STATUS_GLYPHS[card.status] || '•';
  const canOpenDelivery = Boolean(onOpenDelivery && card.codeRunId);

  return (
    <article
      className="ao-worktree-card"
      data-testid={`worktree-card-${card.id}`}
      data-status={card.status}
    >
      <button
        type="button"
        className="ao-worktree-card-main"
        data-testid={`worktree-card-open-${card.id}`}
        onClick={() => onOpen?.(card)}
      >
        <span className="ao-worktree-card-status-row">
          <span className="ao-worktree-card-glyph" aria-hidden="true">
            {glyph}
          </span>
          <span className="ao-worktree-card-status" data-testid="worktree-card-status">
            {statusLabel(card.status)}
          </span>
          {reason ? (
            <span className="ao-worktree-card-reason" data-testid="worktree-card-reason">
              {reason}
            </span>
          ) : null}
        </span>
        <span className="ao-worktree-card-title" data-testid="worktree-card-title">
          {card.title}
        </span>
        {agentParts.length > 0 ? (
          <span className="ao-worktree-card-meta">
            <span className="ao-worktree-card-agent" data-testid="worktree-card-agent">
              {agentParts.join(' · ')}
            </span>
          </span>
        ) : null}
        {card.branch ? (
          <span className="ao-worktree-card-meta">
            <code className="ao-worktree-card-branch" data-testid="worktree-card-branch">
              {card.branch}
            </code>
          </span>
        ) : null}
        {summary ? (
          prHref ? (
            <a
              className="ao-worktree-card-pr"
              data-testid="worktree-card-pr"
              href={prHref}
              target="_blank"
              rel="noreferrer noopener"
              onClick={(event) => event.stopPropagation()}
            >
              {summary}
            </a>
          ) : (
            <span className="ao-worktree-card-pr" data-testid="worktree-card-pr">
              {summary}
            </span>
          )
        ) : null}
        {comments > 0 ? (
          <span className="ao-worktree-card-comments" data-testid="worktree-card-comments">
            {comments} 条批注
          </span>
        ) : null}
        {time ? (
          <span className="ao-worktree-card-time" data-testid="worktree-card-time">
            {time}
          </span>
        ) : null}
      </button>
      {onOpenDiff || canOpenDelivery ? (
        <div className="ao-worktree-card-actions">
          {onOpenDiff ? (
            <button
              type="button"
              className="ao-worktree-button ao-worktree-card-diff"
              data-testid={`worktree-card-diff-${card.id}`}
              onClick={(event) => {
                event.stopPropagation();
                onOpenDiff(card);
              }}
            >
              查看改动
            </button>
          ) : null}
          {canOpenDelivery ? (
            <button
              type="button"
              className="ao-worktree-button ao-worktree-card-diff"
              data-testid={`worktree-card-delivery-${card.id}`}
              onClick={(event) => {
                event.stopPropagation();
                onOpenDelivery?.(card.codeRunId);
              }}
            >
              交付卡
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}
