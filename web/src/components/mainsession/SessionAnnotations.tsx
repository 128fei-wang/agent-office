import { useId, useState } from 'react';
import {
  MAX_ANNOTATION_BODY,
  annotationStatusLabel,
  annotationStatusTone,
  buildSendLabel,
  countAnnotations,
  formatAnnotationAnchor,
  sortAnnotations,
  validateAnnotationBody,
  type AnnotationDraftInput,
  type SessionAnnotation
} from './annotationUtils';
import './annotations.css';

export interface SessionAnnotationsProps {
  annotations: SessionAnnotation[];
  loading?: boolean;
  error?: string;
  busy?: boolean;
  draftAnchor?: { file: string; line: number; lineEnd?: number; lineContent?: string } | null;
  onAdd: (input: AnnotationDraftInput) => void | Promise<void>;
  onResolve: (id: string) => void | Promise<void>;
  onDelete: (id: string) => void | Promise<void>;
  onSend: () => void | Promise<void>;
  onRetry?: () => void;
}

function isPromiseLike(value: unknown): value is PromiseLike<void> {
  return (
    Boolean(value) &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function invokeCallback(callback: () => void | Promise<void>): void {
  try {
    const result = callback();
    if (isPromiseLike(result)) {
      void Promise.resolve(result).catch(() => undefined);
    }
  } catch {
    // Parent components surface callback failures through the error prop.
  }
}

export function SessionAnnotations({
  annotations,
  loading = false,
  error = '',
  busy = false,
  draftAnchor = null,
  onAdd,
  onResolve,
  onDelete,
  onSend,
  onRetry
}: SessionAnnotationsProps): JSX.Element {
  const inputId = useId();
  const [body, setBody] = useState('');
  const [touched, setTouched] = useState(false);

  const sorted = sortAnnotations(annotations);
  const counts = countAnnotations(annotations);
  const validation = validateAnnotationBody(body);
  const showValidation = validation !== '' && (touched || body.length > 0);
  const hasAnchor = Boolean(draftAnchor && draftAnchor.file);
  const addDisabled = busy || !hasAnchor || validation !== '';
  const sendDisabled = busy || counts.open === 0;
  const trimmedError = typeof error === 'string' ? error.trim() : '';

  function handleBodyChange(value: string): void {
    setBody(value);
    setTouched(true);
  }

  function handleAdd(): void {
    if (!draftAnchor || addDisabled) return;
    const invalid = validateAnnotationBody(body);
    if (invalid) {
      setTouched(true);
      return;
    }

    const input: AnnotationDraftInput = {
      file: draftAnchor.file,
      line: draftAnchor.line,
      body: body.trim()
    };
    if (draftAnchor.lineEnd !== undefined) input.lineEnd = draftAnchor.lineEnd;
    if (draftAnchor.lineContent !== undefined) input.lineContent = draftAnchor.lineContent;

    let result: void | Promise<void>;
    try {
      result = onAdd(input);
    } catch {
      return;
    }

    const clearDraft = (): void => {
      setBody('');
      setTouched(false);
    };

    if (isPromiseLike(result)) {
      void Promise.resolve(result).then(clearDraft, () => undefined);
    } else {
      clearDraft();
    }
  }

  return (
    <section className="ao-annotations" data-testid="session-annotations" aria-label="行内批注">
      <header className="ao-annotations-header">
        <div className="ao-annotations-header__copy">
          <h3 className="ao-annotations-title">行内批注</h3>
          <div className="ao-annotations-counts" data-testid="annotations-counts">
            <span
              className="ao-annotations-count is-open"
              data-testid="annotations-count-open"
            >{`待发送 ${counts.open}`}</span>
            <span
              className="ao-annotations-count is-sent"
              data-testid="annotations-count-sent"
            >{`已发送 ${counts.sent}`}</span>
            <span
              className="ao-annotations-count is-resolved"
              data-testid="annotations-count-resolved"
            >{`已解决 ${counts.resolved}`}</span>
          </div>
        </div>
        <button
          type="button"
          className="ao-annotations-button is-primary"
          data-testid="annotations-send"
          disabled={sendDisabled}
          onClick={() => invokeCallback(onSend)}
        >
          {buildSendLabel(counts.open)}
        </button>
      </header>

      <div className="ao-annotations-draft" data-testid="annotations-draft">
        <div className="ao-annotations-draft__anchor">
          <span className="ao-annotations-label">批注位置</span>
          {hasAnchor && draftAnchor ? (
            <code className="ao-annotations-anchor" data-testid="annotations-anchor">
              {formatAnnotationAnchor(draftAnchor)}
            </code>
          ) : (
            <p className="ao-annotations-hint" data-testid="annotations-anchor-hint">
              在 diff 行上点击选择要批注的位置
            </p>
          )}
        </div>
        <textarea
          id={inputId}
          className="ao-annotations-input"
          data-testid="annotations-input"
          aria-label="批注内容"
          aria-invalid={showValidation || undefined}
          value={body}
          rows={3}
          maxLength={MAX_ANNOTATION_BODY}
          placeholder="写下这条批注…"
          disabled={busy}
          onChange={(event) => handleBodyChange(event.target.value)}
        />
        <div className="ao-annotations-draft__foot">
          <span className="ao-annotations-char-count" data-testid="annotations-char-count">
            {`${body.length}/${MAX_ANNOTATION_BODY}`}
          </span>
          <button
            type="button"
            className="ao-annotations-button is-primary"
            data-testid="annotations-add"
            disabled={addDisabled}
            onClick={handleAdd}
          >
            添加批注
          </button>
        </div>
        {showValidation ? (
          <p
            className="ao-annotations-validation"
            role="alert"
            data-testid="annotations-input-error"
          >
            {validation}
          </p>
        ) : null}
      </div>

      <div className="ao-annotations-content">
        {loading ? (
          <div className="ao-annotations-state" data-testid="annotations-loading">
            加载中…
          </div>
        ) : (
          <>
            {trimmedError ? (
              <div className="ao-annotations-error" role="alert" data-testid="annotations-error">
                <span className="ao-annotations-error__text">{trimmedError}</span>
                {onRetry ? (
                  <button
                    type="button"
                    className="ao-annotations-button"
                    data-testid="annotations-retry"
                    disabled={busy}
                    onClick={() => invokeCallback(onRetry)}
                  >
                    重试
                  </button>
                ) : null}
              </div>
            ) : null}
            {sorted.length === 0 ? (
              trimmedError ? null : (
                <div className="ao-annotations-state" data-testid="annotations-empty">
                  还没有批注
                </div>
              )
            ) : (
              <ul className="ao-annotations-list" data-testid="annotations-list">
                {sorted.map((annotation) => {
                  const tone = annotationStatusTone(annotation.status);
                  return (
                    <li
                      key={annotation.id}
                      className={`ao-annotations-item is-${tone}`}
                      data-testid={`annotations-item-${annotation.id}`}
                    >
                      <div className="ao-annotations-item__head">
                        <code
                          className="ao-annotations-anchor"
                          data-testid={`annotations-item-anchor-${annotation.id}`}
                        >
                          {formatAnnotationAnchor(annotation)}
                        </code>
                        <span
                          className={`ao-annotations-badge is-${tone}`}
                          data-testid={`annotations-item-status-${annotation.id}`}
                        >
                          {annotationStatusLabel(annotation.status)}
                        </span>
                        <time
                          className="ao-annotations-time"
                          dateTime={annotation.createdAt}
                          data-testid={`annotations-item-created-${annotation.id}`}
                        >
                          {annotation.createdAt}
                        </time>
                      </div>
                      <p
                        className="ao-annotations-body"
                        data-testid={`annotations-item-body-${annotation.id}`}
                      >
                        {annotation.body}
                      </p>
                      <div className="ao-annotations-item__actions">
                        {annotation.status === 'open' ? (
                          <button
                            type="button"
                            className="ao-annotations-button"
                            data-testid={`annotations-resolve-${annotation.id}`}
                            disabled={busy}
                            onClick={() => invokeCallback(() => onResolve(annotation.id))}
                          >
                            标记已解决
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="ao-annotations-button is-danger"
                          data-testid={`annotations-delete-${annotation.id}`}
                          disabled={busy}
                          onClick={() => invokeCallback(() => onDelete(annotation.id))}
                        >
                          删除
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </section>
  );
}
