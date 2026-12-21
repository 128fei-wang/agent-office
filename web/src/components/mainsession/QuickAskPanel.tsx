import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Modal } from '../modal/Modal';
import type { QuickAskResultView } from './quickAskUtils';
import {
  MAX_QUESTION_LENGTH,
  formatDurationMs,
  formatTokens,
  quickAskErrorMessage,
  validateQuestion
} from './quickAskUtils';
import './quickAsk.css';

export interface QuickAskPanelProps {
  open: boolean;
  sessionId: string;
  sessionTitle?: string;
  ask: (sessionId: string, question: string) => Promise<QuickAskResultView>;
  onClose: () => void;
}

function normalizeResult(result: QuickAskResultView): QuickAskResultView {
  if (!result || typeof result !== 'object') return { answer: '' };
  return {
    ...result,
    answer: typeof result.answer === 'string' ? result.answer : String(result.answer ?? '')
  };
}

function buildAnswerMeta(answer: QuickAskResultView): string[] {
  const items: string[] = [];
  const duration = formatDurationMs(answer.durationMs);
  if (duration) items.push(`耗时：${duration}`);
  if (answer.provider) items.push(`Provider：${answer.provider}`);
  if (answer.model) items.push(`模型：${answer.model}`);

  const tokenParts: string[] = [];
  if (typeof answer.tokensIn === 'number' && Number.isFinite(answer.tokensIn)) {
    tokenParts.push(`输入 ${Math.round(answer.tokensIn)}`);
  }
  if (typeof answer.tokensOut === 'number' && Number.isFinite(answer.tokensOut)) {
    tokenParts.push(`输出 ${Math.round(answer.tokensOut)}`);
  }
  if (tokenParts.length) items.push(`tokens：${tokenParts.join(' / ')}`);

  if (answer.pack) {
    const packParts: string[] = [];
    if (
      typeof answer.pack.estimatedTokens === 'number' &&
      Number.isFinite(answer.pack.estimatedTokens)
    ) {
      packParts.push(`约 ${formatTokens(answer.pack.estimatedTokens)} tokens`);
    }
    if (typeof answer.pack.eventCount === 'number' && Number.isFinite(answer.pack.eventCount)) {
      packParts.push(`${Math.round(answer.pack.eventCount)} 条事件`);
    }
    if (packParts.length) items.push(`摘要包：${packParts.join(' · ')}`);
  }

  return items;
}

export function QuickAskPanel({
  open,
  sessionId,
  sessionTitle,
  ask,
  onClose
}: QuickAskPanelProps): JSX.Element | null {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const noticeId = `${baseId}-notice`;
  const inputId = `${baseId}-input`;
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const askRef = useRef(ask);
  const sessionIdRef = useRef(sessionId);
  const openRef = useRef(open);
  const onCloseRef = useRef(onClose);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  askRef.current = ask;
  sessionIdRef.current = sessionId;
  openRef.current = open;
  onCloseRef.current = onClose;

  const [question, setQuestion] = useState('');
  const [sending, setSending] = useState(false);
  const [answer, setAnswer] = useState<QuickAskResultView | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    requestSeqRef.current += 1;
    if (!open) return;
    setQuestion('');
    setSending(false);
    setAnswer(null);
    setError('');
  }, [open, sessionId]);

  const handleClose = useCallback(() => {
    requestSeqRef.current += 1;
    onCloseRef.current();
  }, []);

  const submitQuestion = useCallback(async (raw: string): Promise<void> => {
    const validation = validateQuestion(raw);
    if (validation) {
      setAnswer(null);
      setError(validation);
      return;
    }
    if (!openRef.current) return;

    const trimmed = raw.trim();
    const targetSessionId = sessionIdRef.current;
    const seq = ++requestSeqRef.current;
    setSending(true);
    setError('');
    setAnswer(null);

    try {
      const result = await askRef.current(targetSessionId, trimmed);
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setAnswer(normalizeResult(result));
      setQuestion('');
    } catch (err) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return;
      setError(quickAskErrorMessage(err, '快问快答失败，请重试'));
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setSending(false);
      }
    }
  }, []);

  const handleSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (sending) return;
      void submitQuestion(question);
    },
    [question, sending, submitQuestion]
  );

  if (!open) return null;

  const trimmedQuestion = question.trim();
  const submitDisabled = sending || trimmedQuestion.length === 0;
  const metaItems = answer ? buildAnswerMeta(answer) : [];

  return (
    <Modal
      open
      onClose={handleClose}
      labelledBy={titleId}
      describedBy={noticeId}
      initialFocusRef={textareaRef}
      dialogClassName="ao-quick-ask-dialog"
      testId="quick-ask-panel"
    >
      <div className="ao-quick-ask-panel">
        <header className="ao-quick-ask-header">
          <div className="ao-quick-ask-header__copy">
            <span className="ao-quick-ask-eyebrow">
              {sessionTitle ? `旁路问答 · ${sessionTitle}` : '旁路问答'}
            </span>
            <h2 id={titleId}>快问快答</h2>
            <p className="ao-quick-ask-notice" id={noticeId} data-testid="quick-ask-notice">
              只读取状态摘要，不读取完整历史，不写入主对话
            </p>
          </div>
          <button
            type="button"
            className="ao-quick-ask-button is-quiet"
            data-testid="quick-ask-close"
            aria-label="关闭快问快答"
            title="关闭快问快答"
            onClick={handleClose}
          >
            关闭
          </button>
        </header>

        <div className="ao-quick-ask-body">
          <form className="ao-quick-ask-form" onSubmit={handleSubmit}>
            <label className="ao-quick-ask-label" htmlFor={inputId}>
              问题
            </label>
            <textarea
              ref={textareaRef}
              id={inputId}
              className="ao-quick-ask-input"
              data-testid="quick-ask-input"
              value={question}
              rows={3}
              maxLength={MAX_QUESTION_LENGTH}
              placeholder="例如：现在进展如何？卡在哪里？"
              disabled={sending}
              onChange={(event) => setQuestion(event.target.value)}
            />
            <div className="ao-quick-ask-form__foot">
              <span className="ao-quick-ask-counter">
                {question.length}/{MAX_QUESTION_LENGTH}
              </span>
              <button
                type="submit"
                className="ao-quick-ask-button is-primary"
                data-testid="quick-ask-submit"
                disabled={submitDisabled}
                aria-busy={sending || undefined}
              >
                {sending ? '正在思考…' : '提问'}
              </button>
            </div>
          </form>

          {error ? (
            <div className="ao-quick-ask-error" role="alert" data-testid="quick-ask-error">
              <strong>未获取到回答</strong>
              <p>{error}</p>
              <button
                type="button"
                className="ao-quick-ask-button"
                data-testid="quick-ask-retry"
                disabled={sending}
                onClick={() => void submitQuestion(question)}
              >
                重试
              </button>
            </div>
          ) : null}

          {answer ? (
            <section
              className="ao-quick-ask-answer"
              data-testid="quick-ask-answer"
              aria-live="polite"
            >
              <div className="ao-quick-ask-answer__head">
                <span className="ao-quick-ask-answer__badge">回答</span>
              </div>
              <div className="ao-quick-ask-answer__text">
                {answer.answer || '（未返回回答内容）'}
              </div>
              {metaItems.length ? (
                <div className="ao-quick-ask-meta" data-testid="quick-ask-meta">
                  {metaItems.map((item, index) => (
                    <span key={`${index}-${item}`} className="ao-quick-ask-meta__item">
                      {item}
                    </span>
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
