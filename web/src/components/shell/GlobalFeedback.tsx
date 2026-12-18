import { useEffect, useRef } from 'react';
import { useWorkspaceStore, type FeedbackItem } from '../../store/workspaceStore';
import './feedback.css';

const AUTO_DISMISS_MS: Record<FeedbackItem['tone'], number> = {
  success: 4500,
  info: 4500,
  warning: 8000,
  danger: 8000
};

export function GlobalFeedback() {
  const items = useWorkspaceStore((s) => s.feedbackItems);
  const dismissFeedback = useWorkspaceStore((s) => s.dismissFeedback);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const timers = timersRef.current;
    for (const item of items) {
      if (timers.has(item.id)) continue;
      const timer = setTimeout(() => {
        timers.delete(item.id);
        dismissFeedback(item.id);
      }, AUTO_DISMISS_MS[item.tone] ?? 5000);
      timers.set(item.id, timer);
    }
    const live = new Set(items.map((item) => item.id));
    for (const [id, timer] of Array.from(timers.entries())) {
      if (live.has(id)) continue;
      clearTimeout(timer);
      timers.delete(id);
    }
  }, [items, dismissFeedback]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  if (!items.length) return null;

  return (
    <section className="ao-feedback" aria-label="操作反馈" data-testid="global-feedback">
      {items.map((item) => (
        <div
          key={item.id}
          className={`ao-feedback__item ao-feedback__item--${item.tone}`}
          role={item.tone === 'danger' ? 'alert' : 'status'}
          data-testid={`feedback-${item.id}`}
          data-tone={item.tone}
        >
          <div className="ao-feedback__text">
            <strong className="ao-feedback__title">{item.title}</strong>
            {item.detail ? <p className="ao-feedback__detail">{item.detail}</p> : null}
          </div>
          <button
            type="button"
            className="ao-feedback__close"
            aria-label={`关闭提示：${item.title}`}
            onClick={() => dismissFeedback(item.id)}
          >
            ×
          </button>
        </div>
      ))}
    </section>
  );
}
