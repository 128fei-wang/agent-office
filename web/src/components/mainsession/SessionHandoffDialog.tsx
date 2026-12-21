import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties
} from 'react';
import { Modal } from '../modal/Modal';
import {
  BUDGET_RANGE_ERROR,
  DEFAULT_HANDOFF_BUDGET,
  MAX_HANDOFF_BUDGET,
  MIN_HANDOFF_BUDGET,
  buildNewSessionTitle,
  formatIncludedOmitted,
  formatTokenUsage,
  parseBudget,
  validateBudget
} from './handoffUtils';
import type { HandoffNewSessionInput, HandoffSessionInfo, HandoffView } from './handoffUtils';

export interface SessionHandoffDialogProps {
  open: boolean;
  sessionId: string;
  session: HandoffSessionInfo;
  buildHandoff: (sessionId: string, budgetTokens: number) => Promise<HandoffView>;
  newSession: (input: HandoffNewSessionInput) => Promise<{ sessionId: string }>;
  onClose: () => void;
  onCreated?: (sessionId: string) => void;
}

const panelStyle: CSSProperties = {
  display: 'flex',
  flex: '1 1 auto',
  flexDirection: 'column',
  gap: 'var(--ao-space-4)',
  width: '100%',
  maxWidth: '100%',
  minWidth: 0,
  minHeight: 0,
  padding: 'var(--ao-space-4) var(--ao-space-5)',
  boxSizing: 'border-box',
  overflowX: 'hidden',
  overflowY: 'auto',
  background: 'var(--ao-surface-raised)',
  color: 'var(--ao-text)',
  fontFamily: 'var(--ao-font-sans)',
  fontSize: 'var(--ao-text-base)'
};

const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-start',
  justifyContent: 'space-between',
  flexWrap: 'wrap',
  gap: 'var(--ao-space-3)',
  minWidth: 0
};

const headerCopyStyle: CSSProperties = {
  flex: '1 1 auto',
  minWidth: 0
};

const eyebrowStyle: CSSProperties = {
  display: 'block',
  color: 'var(--ao-muted)',
  fontSize: 'var(--ao-text-xs)',
  fontWeight: 700,
  lineHeight: 1.3
};

const titleStyle: CSSProperties = {
  margin: 'var(--ao-space-1) 0 0',
  color: 'var(--ao-text)',
  fontSize: 'var(--ao-text-xl)',
  fontWeight: 700,
  lineHeight: 1.25,
  overflowWrap: 'anywhere'
};

const descriptionStyle: CSSProperties = {
  margin: 'var(--ao-space-1) 0 0',
  color: 'var(--ao-muted)',
  fontSize: 'var(--ao-text-sm)',
  lineHeight: 1.5,
  overflowWrap: 'anywhere'
};

const formRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'flex-end',
  flexWrap: 'wrap',
  gap: 'var(--ao-space-3)',
  minWidth: 0
};

const fieldStyle: CSSProperties = {
  display: 'flex',
  flex: '1 1 200px',
  flexDirection: 'column',
  gap: 'var(--ao-space-1)',
  minWidth: 0,
  maxWidth: '100%'
};

const labelStyle: CSSProperties = {
  color: 'var(--ao-text-2)',
  fontSize: 'var(--ao-text-sm)',
  fontWeight: 600
};

const inputStyle: CSSProperties = {
  width: '100%',
  maxWidth: '100%',
  minWidth: 0,
  minHeight: 34,
  padding: '0 var(--ao-space-2)',
  border: '1px solid var(--ao-border)',
  borderRadius: 'var(--ao-radius-sm)',
  background: 'var(--ao-surface)',
  color: 'var(--ao-text)',
  fontFamily: 'var(--ao-font-sans)',
  fontSize: 'var(--ao-text-base)',
  boxSizing: 'border-box'
};

const buttonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 'var(--ao-space-1)',
  flex: '0 0 auto',
  minWidth: 0,
  minHeight: 34,
  maxWidth: '100%',
  padding: '0 var(--ao-space-3)',
  border: '1px solid var(--ao-border)',
  borderRadius: 'var(--ao-radius-sm)',
  background: 'var(--ao-surface)',
  color: 'var(--ao-text-2)',
  fontFamily: 'var(--ao-font-sans)',
  fontSize: 'var(--ao-text-sm)',
  fontWeight: 600,
  lineHeight: 1.2
};

const primaryButtonStyle: CSSProperties = {
  borderColor: 'var(--ao-text)',
  background: 'var(--ao-text)',
  color: 'var(--ao-bg)'
};

const budgetHintStyle: CSSProperties = {
  margin: 'calc(var(--ao-space-2) * -1) 0 0',
  color: 'var(--ao-danger)',
  fontSize: 'var(--ao-text-xs)',
  lineHeight: 1.4,
  overflowWrap: 'anywhere'
};

const errorStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  flexWrap: 'wrap',
  gap: 'var(--ao-space-2)',
  minWidth: 0,
  padding: 'var(--ao-space-2) var(--ao-space-3)',
  border: '1px solid var(--ao-danger)',
  borderRadius: 'var(--ao-radius-sm)',
  background: 'var(--ao-danger-soft)',
  color: 'var(--ao-danger)',
  fontSize: 'var(--ao-text-sm)',
  overflowWrap: 'anywhere'
};

const noticeStyle: CSSProperties = {
  padding: 'var(--ao-space-2) var(--ao-space-3)',
  border: '1px solid var(--ao-border-soft)',
  borderRadius: 'var(--ao-radius-sm)',
  background: 'var(--ao-surface-muted)',
  color: 'var(--ao-text-2)',
  fontSize: 'var(--ao-text-sm)',
  overflowWrap: 'anywhere'
};

const loadingStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 'var(--ao-space-2)',
  color: 'var(--ao-muted)',
  fontSize: 'var(--ao-text-sm)'
};

const resultStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 'var(--ao-space-3)',
  minWidth: 0
};

const statsStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 'var(--ao-space-1)',
  minWidth: 0,
  padding: 'var(--ao-space-2) var(--ao-space-3)',
  border: '1px solid var(--ao-border-soft)',
  borderRadius: 'var(--ao-radius-sm)',
  background: 'var(--ao-surface-muted)',
  color: 'var(--ao-text-2)',
  fontSize: 'var(--ao-text-sm)',
  lineHeight: 1.5,
  overflowWrap: 'anywhere'
};

const textareaStyle: CSSProperties = {
  width: '100%',
  maxWidth: '100%',
  minWidth: 0,
  minHeight: 180,
  padding: 'var(--ao-space-2) var(--ao-space-3)',
  border: '1px solid var(--ao-border)',
  borderRadius: 'var(--ao-radius-sm)',
  background: 'var(--ao-code-bg)',
  color: 'var(--ao-text)',
  fontFamily: 'var(--ao-font-mono)',
  fontSize: 'var(--ao-text-sm)',
  lineHeight: 1.5,
  resize: 'vertical',
  boxSizing: 'border-box',
  overflowWrap: 'anywhere'
};

const hintStyle: CSSProperties = {
  margin: 0,
  color: 'var(--ao-muted)',
  fontSize: 'var(--ao-text-sm)',
  lineHeight: 1.5,
  overflowWrap: 'anywhere'
};

const actionsStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  flexWrap: 'wrap',
  gap: 'var(--ao-space-2)',
  minWidth: 0
};

/**
 * 自包含的「交接并新建会话」对话框。
 * 只通过注入的回调生成交接与创建新会话，不访问 api/client，也不修改原会话。
 */
export function SessionHandoffDialog({
  open,
  sessionId,
  session,
  buildHandoff,
  newSession,
  onClose,
  onCreated
}: SessionHandoffDialogProps): JSX.Element {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const budgetInputId = `${baseId}-budget`;
  const budgetErrorId = `${baseId}-budget-error`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const [budgetInput, setBudgetInput] = useState(String(DEFAULT_HANDOFF_BUDGET));
  const [handoff, setHandoff] = useState<HandoffView | null>(null);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [buildError, setBuildError] = useState('');
  const [createError, setCreateError] = useState('');
  const [notice, setNotice] = useState('');

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const sessionIdRef = useRef(sessionId);
  const sessionRef = useRef(session);
  const buildHandoffRef = useRef(buildHandoff);
  const newSessionRef = useRef(newSession);
  const onCloseRef = useRef(onClose);
  const onCreatedRef = useRef(onCreated);
  const buildSequenceRef = useRef(0);
  const createSequenceRef = useRef(0);
  const creatingRef = useRef(false);
  const lastBudgetRef = useRef(DEFAULT_HANDOFF_BUDGET);

  openRef.current = open;
  sessionIdRef.current = sessionId;
  sessionRef.current = session;
  buildHandoffRef.current = buildHandoff;
  newSessionRef.current = newSession;
  onCloseRef.current = onClose;
  onCreatedRef.current = onCreated;

  const budgetValid = validateBudget(budgetInput);
  const errorMessage = buildError || createError;

  const isBuildCurrent = useCallback((token: number, targetSessionId: string): boolean => {
    return (
      mountedRef.current &&
      openRef.current &&
      sessionIdRef.current === targetSessionId &&
      buildSequenceRef.current === token
    );
  }, []);

  const isCreateCurrent = useCallback((token: number, targetSessionId: string): boolean => {
    return (
      mountedRef.current &&
      openRef.current &&
      sessionIdRef.current === targetSessionId &&
      createSequenceRef.current === token
    );
  }, []);

  const runBuild = useCallback(
    async (targetSessionId: string, budgetTokens: number): Promise<void> => {
      const token = ++buildSequenceRef.current;
      lastBudgetRef.current = budgetTokens;
      setLoading(true);
      setBuildError('');
      setCreateError('');
      setNotice('');

      try {
        const view = await buildHandoffRef.current(targetSessionId, budgetTokens);
        if (!isBuildCurrent(token, targetSessionId)) return;
        setHandoff(view);
      } catch {
        if (!isBuildCurrent(token, targetSessionId)) return;
        setBuildError('生成交接失败，请重试');
      } finally {
        if (isBuildCurrent(token, targetSessionId)) setLoading(false);
      }
    },
    [isBuildCurrent]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      buildSequenceRef.current += 1;
      createSequenceRef.current += 1;
      creatingRef.current = false;
    };
  }, []);

  useEffect(() => {
    buildSequenceRef.current += 1;
    createSequenceRef.current += 1;
    creatingRef.current = false;

    if (!open) {
      setLoading(false);
      setCreating(false);
      return;
    }

    setBudgetInput(String(DEFAULT_HANDOFF_BUDGET));
    setHandoff(null);
    setLoading(false);
    setCreating(false);
    setBuildError('');
    setCreateError('');
    setNotice('');
    void runBuild(sessionId, DEFAULT_HANDOFF_BUDGET);

    return () => {
      buildSequenceRef.current += 1;
    };
  }, [open, sessionId, runBuild]);

  function handleClose(): void {
    if (creatingRef.current) return;
    buildSequenceRef.current += 1;
    createSequenceRef.current += 1;
    onCloseRef.current();
  }

  function handleBudgetChange(event: ChangeEvent<HTMLInputElement>): void {
    setBudgetInput(event.target.value);
  }

  function handleGenerate(): void {
    if (creatingRef.current) return;
    const budget = parseBudget(budgetInput);
    if (budget === null) return;
    void runBuild(sessionId, budget);
  }

  function handleRetry(): void {
    if (creatingRef.current) return;
    const budget = parseBudget(budgetInput) ?? lastBudgetRef.current;
    void runBuild(sessionId, budget);
  }

  async function handleCopy(): Promise<void> {
    if (!handoff || creatingRef.current) return;
    const targetSessionId = sessionId;
    const text = handoff.text;
    setNotice('');

    const clipboard =
      typeof navigator !== 'undefined' && navigator.clipboard ? navigator.clipboard : undefined;
    if (!clipboard || typeof clipboard.writeText !== 'function') {
      setNotice('复制失败，请手动选择文本');
      return;
    }

    try {
      await clipboard.writeText(text);
      if (!mountedRef.current || !openRef.current || sessionIdRef.current !== targetSessionId) {
        return;
      }
      setNotice('已复制交接文本');
    } catch {
      if (!mountedRef.current || !openRef.current || sessionIdRef.current !== targetSessionId) {
        return;
      }
      setNotice('复制失败，请手动选择文本');
    }
  }

  async function handleCreate(): Promise<void> {
    if (!handoff || creatingRef.current) return;
    const targetSessionId = sessionId;
    const token = ++createSequenceRef.current;
    const currentSession = sessionRef.current;
    const handoffText = handoff.text;
    const input: HandoffNewSessionInput = {
      ...currentSession,
      title: buildNewSessionTitle(currentSession.title),
      handoffText
    };

    creatingRef.current = true;
    setCreating(true);
    setBuildError('');
    setCreateError('');
    setNotice('');

    try {
      const result = await newSessionRef.current(input);
      if (!isCreateCurrent(token, targetSessionId)) return;
      const createdSessionId =
        result && typeof result.sessionId === 'string' ? result.sessionId.trim() : '';
      if (!createdSessionId) throw new Error('missing session id');
      setNotice(`已创建新会话 ${createdSessionId}`);
      onCreatedRef.current?.(createdSessionId);
    } catch {
      if (!isCreateCurrent(token, targetSessionId)) return;
      setCreateError('新建会话失败，请重试');
    } finally {
      if (isCreateCurrent(token, targetSessionId)) {
        creatingRef.current = false;
        setCreating(false);
      }
    }
  }

  return (
    <Modal
      open={open}
      onClose={handleClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={closeButtonRef}
      busy={creating}
      ariaBusy={loading}
      dialogClassName="ao-modal--md"
      testId="handoff-dialog"
    >
      <div style={panelStyle}>
        <header style={headerStyle}>
          <div style={headerCopyStyle}>
            <span style={eyebrowStyle}>上下文交接</span>
            <h2 id={titleId} style={titleStyle}>
              交接并新建会话
            </h2>
            <p id={descriptionId} style={descriptionStyle}>
              按预算生成可移植交接文本；原会话不会被修改，也不会收到任何消息。
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            style={buttonStyle}
            disabled={creating}
            aria-label="关闭交接对话框"
            data-testid="handoff-close"
            onClick={handleClose}
          >
            关闭
          </button>
        </header>

        <div style={formRowStyle}>
          <label htmlFor={budgetInputId} style={fieldStyle}>
            <span style={labelStyle}>预算（tokens）</span>
            <input
              id={budgetInputId}
              type="number"
              min={MIN_HANDOFF_BUDGET}
              max={MAX_HANDOFF_BUDGET}
              step={1}
              value={budgetInput}
              disabled={creating}
              aria-invalid={!budgetValid || undefined}
              aria-describedby={!budgetValid ? budgetErrorId : undefined}
              data-testid="handoff-budget"
              onChange={handleBudgetChange}
              style={inputStyle}
            />
          </label>
          <button
            type="button"
            style={{ ...buttonStyle, ...primaryButtonStyle }}
            disabled={!budgetValid || creating}
            aria-busy={loading || undefined}
            data-testid="handoff-generate"
            onClick={handleGenerate}
          >
            生成交接
          </button>
        </div>

        {!budgetValid ? (
          <p id={budgetErrorId} style={budgetHintStyle}>
            {BUDGET_RANGE_ERROR}
          </p>
        ) : null}

        {errorMessage ? (
          <div role="alert" data-testid="handoff-error" style={errorStyle}>
            <span>{errorMessage}</span>
            {buildError ? (
              <button
                type="button"
                style={buttonStyle}
                disabled={creating}
                data-testid="handoff-retry"
                onClick={handleRetry}
              >
                重试
              </button>
            ) : null}
          </div>
        ) : null}

        {notice ? (
          <div role="status" data-testid="handoff-notice" style={noticeStyle}>
            {notice}
          </div>
        ) : null}

        {loading ? (
          <div role="status" aria-busy="true" data-testid="handoff-loading" style={loadingStyle}>
            正在生成交接文本…
          </div>
        ) : null}

        {handoff ? (
          <section style={resultStyle}>
            <div style={statsStyle} data-testid="handoff-stats">
              <span>{formatTokenUsage(handoff.estimatedTokens, handoff.budgetTokens)}</span>
              <span>{formatIncludedOmitted(handoff.included, handoff.omitted)}</span>
            </div>
            <textarea
              readOnly
              rows={10}
              value={handoff.text}
              aria-label="交接文本"
              data-testid="handoff-text"
              style={textareaStyle}
            />
            <p style={hintStyle}>原请求已保留，省略内容留引用</p>
            <div style={actionsStyle}>
              <button
                type="button"
                style={buttonStyle}
                disabled={creating || !handoff.text}
                data-testid="handoff-copy"
                onClick={() => void handleCopy()}
              >
                复制
              </button>
              <button
                type="button"
                style={{ ...buttonStyle, ...primaryButtonStyle }}
                disabled={creating || !handoff.text}
                aria-busy={creating || undefined}
                data-testid="handoff-create-session"
                onClick={() => void handleCreate()}
              >
                用此交接新建会话
              </button>
            </div>
          </section>
        ) : null}
      </div>
    </Modal>
  );
}
