import { useMemo } from 'react';
import type { Transcript } from '../../api/types';
import { collectAttention, countAttention } from '../needsyou/attention';
import './nextAction.css';

export interface NextActionCenterProps {
  transcript: Transcript | null;
  onOpenNeedsYou: () => void;
  onOpenAcceptance: () => void;
}

interface NextAction {
  tone: 'attention' | 'review';
  eyebrow: string;
  text: string;
  detail: string;
  cta: string;
  onAction: () => void;
}

function reviewTasks(transcript: Transcript | null) {
  const tasks = Array.isArray(transcript?.tasks) ? transcript.tasks : [];
  return tasks.filter((task) => task.status === 'review' && !task.removed);
}

export function NextActionCenter({
  transcript,
  onOpenNeedsYou,
  onOpenAcceptance
}: NextActionCenterProps) {
  const action = useMemo<NextAction | null>(() => {
    if (!transcript?.run) return null;
    const attention = collectAttention(transcript);
    const attentionCount = countAttention(attention);
    if (attentionCount > 0) {
      return {
        tone: 'attention',
        eyebrow: '下一步',
        text: `有 ${attentionCount} 项需要你处理`,
        detail: '确认门、等待中的 Worker 或失败重试都在「待处理」里',
        cta: '去处理',
        onAction: onOpenNeedsYou
      };
    }
    const review = reviewTasks(transcript);
    if (review.length > 0) {
      const first = review[0]?.title || '待验收任务';
      return {
        tone: 'review',
        eyebrow: '下一步',
        text: `有 ${review.length} 个任务待验收`,
        detail: review.length === 1 ? first : `${first} 等 ${review.length} 项`,
        cta: '查看待验收',
        onAction: onOpenAcceptance
      };
    }
    return null;
  }, [transcript, onOpenNeedsYou, onOpenAcceptance]);

  if (!action) return null;

  return (
    <section
      className={`ao-next-action ao-next-action--${action.tone}`}
      aria-label="下一步行动"
      data-testid="next-action-center"
      data-tone={action.tone}
    >
      <span className="ao-next-action-pulse" aria-hidden="true" />
      <div className="ao-next-action-copy">
        <span className="ao-next-action-eyebrow">{action.eyebrow}</span>
        <strong data-testid="next-action-text">{action.text}</strong>
        <span className="ao-next-action-detail" data-testid="next-action-detail">
          {action.detail}
        </span>
      </div>
      <button
        type="button"
        className="ao-next-action-cta"
        data-testid="next-action-cta"
        onClick={action.onAction}
      >
        {action.cta}
        <span aria-hidden="true">→</span>
      </button>
    </section>
  );
}
