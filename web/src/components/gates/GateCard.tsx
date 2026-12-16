import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { errorMessage, formatTime } from '../../utils/format';
import type { GateCardProps } from '../contracts';
import './gates.css';

const PUSH_GATE_NOTICE = '批准不会自动执行 git push，真正 push 仍需单独确认';

type GateKind = 'question' | 'approval' | 'push';

const GATE_KIND_LABELS: Record<GateKind, string> = {
  question: '提问',
  approval: '审批',
  push: '推送确认'
};

function normalizeGateKind(kind?: string): GateKind {
  if (kind === 'approval' || kind === 'push') return kind;
  return 'question';
}

function isApprovalResolution(resolution: string): boolean {
  return /^(批准|同意|确认|允许|继续|approve\b|allow\b|yes\b|confirm\b|continue\b|ok\b)/i.test(
    resolution.trim()
  );
}

export function GateCard({
  gate,
  busy: externalBusy = false,
  error: externalError = '',
  onResolve
}: GateCardProps) {
  const kind = normalizeGateKind(gate.kind);
  const kindLabel = GATE_KIND_LABELS[kind];
  const resolved = gate.status === 'resolved';
  const options = Array.from(
    new Set(
      (Array.isArray(gate.options) ? gate.options : [])
        .map((option) => String(option ?? '').trim())
        .filter(Boolean)
    )
  );
  const parentDispatchId = String(gate.parentDispatchId || '').trim();
  const depth = Math.max(0, Number(gate.depth) || 0);
  const agentName = String(gate.agentName || '').trim() || '未知 Worker';
  const question = String(gate.question || '').trim() || '（无说明）';

  const [localBusy, setLocalBusy] = useState(false);
  const [localError, setLocalError] = useState('');
  const [draft, setDraft] = useState('');
  const [pendingResolution, setPendingResolution] = useState('');
  const [submittedResolution, setSubmittedResolution] = useState('');
  const inFlightRef = useRef(false);
  const cardRef = useRef<HTMLElement>(null);
  const draftInputRef = useRef<HTMLInputElement>(null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const pendingTriggerRef = useRef<HTMLElement | null>(null);
  const restorePendingFocusRef = useRef(false);
  const wasPendingPushRef = useRef(false);
  const wasBusyRef = useRef(false);

  const busy = Boolean(externalBusy || localBusy);
  const submitted = !resolved && Boolean(submittedResolution);
  const completed = resolved || submitted;
  const interactive = !completed;
  const visibleError = localError || externalError;
  const pendingPush = kind === 'push' && Boolean(pendingResolution);
  const formLocked = busy || pendingPush || !interactive;

  useEffect(() => {
    const wasPendingPush = wasPendingPushRef.current;
    const wasBusy = wasBusyRef.current;
    wasPendingPushRef.current = pendingPush;
    wasBusyRef.current = busy;

    if (pendingPush && !wasPendingPush) {
      confirmButtonRef.current?.focus();
      return;
    }

    if (!pendingPush && wasPendingPush) {
      if (restorePendingFocusRef.current) {
        const trigger = pendingTriggerRef.current;
        if (trigger?.isConnected) trigger.focus();
        // 提交成功后原触发按钮已卸载，由卡片接管焦点而不是落到 body。
        else cardRef.current?.focus();
      }
      restorePendingFocusRef.current = false;
      pendingTriggerRef.current = null;
      return;
    }

    if (pendingPush && wasBusy && !busy) {
      confirmButtonRef.current?.focus();
    }
  }, [pendingPush, busy]);

  async function resolveGate(resolution: string): Promise<void> {
    const answer = resolution.trim();
    if (!answer || inFlightRef.current || !interactive) return;
    inFlightRef.current = true;
    setLocalBusy(true);
    setLocalError('');
    try {
      await Promise.resolve().then(() => onResolve(gate.id, answer));
      setSubmittedResolution(answer);
      if (kind === 'push') restorePendingFocusRef.current = true;
      setPendingResolution('');
      setDraft('');
    } catch (err) {
      setLocalError(errorMessage(err));
    } finally {
      inFlightRef.current = false;
      setLocalBusy(false);
    }
  }

  function chooseResolution(resolution: string, trigger?: HTMLElement | null): void {
    const answer = resolution.trim();
    if (!answer || busy || !interactive || pendingPush) return;
    setLocalError('');
    if (kind === 'push') {
      const activeElement =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      pendingTriggerRef.current =
        trigger ||
        (activeElement && cardRef.current?.contains(activeElement) ? activeElement : null) ||
        draftInputRef.current;
      restorePendingFocusRef.current = false;
      setPendingResolution(answer);
      return;
    }
    void resolveGate(answer);
  }

  function submitCustom(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const activeElement =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    chooseResolution(
      draft,
      activeElement && cardRef.current?.contains(activeElement)
        ? activeElement
        : draftInputRef.current
    );
  }

  function cancelPendingPush(): void {
    restorePendingFocusRef.current = true;
    setPendingResolution('');
    setLocalError('');
  }

  function handleCardKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape' && pendingPush && !busy) {
      event.preventDefault();
      event.stopPropagation();
      cancelPendingPush();
    }
  }

  const resolutionText = resolved ? String(gate.resolution || '').trim() : submittedResolution;
  const resolvedBy = resolved ? String(gate.resolvedBy || '').trim() || '未知用户' : '当前用户';
  const resolvedAt = resolved ? formatTime(gate.resolvedAt) : '';
  const statusLabelText = completed ? '已解决' : '待处理';

  return (
    <section
      ref={cardRef}
      className={`ao-gate-card is-kind-${kind} ${completed ? 'is-resolved' : 'is-open'}`}
      data-testid="gate-card"
      data-gate-id={gate.id}
      data-gate-kind={kind}
      data-gate-status={completed ? 'resolved' : 'open'}
      role="group"
      aria-label={`${kindLabel} Gate`}
      aria-busy={busy ? true : undefined}
      tabIndex={-1}
      onKeyDown={handleCardKeyDown}
    >
      <header className="ao-gate-head">
        <span className={`ao-gate-kind is-${kind}`}>{kindLabel}</span>
        <span className="ao-gate-agent">{agentName}</span>
        <span className={`ao-gate-state ${completed ? 'is-resolved' : 'is-open'}`}>
          {statusLabelText}
        </span>
      </header>

      {parentDispatchId || depth > 0 ? (
        <div className="ao-gate-lineage">
          <span className="ao-chip is-accent">子 Worker</span>
          <span>
            父级 <code>{parentDispatchId || '—'}</code>
          </span>
          <span>depth {depth}</span>
        </div>
      ) : null}

      <div className="ao-gate-question">
        <strong>
          {kind === 'push' ? '确认事项' : kind === 'approval' ? '审批事项' : '需要你回答'}
        </strong>
        <p>{question}</p>
      </div>

      {kind === 'push' ? (
        <p className="ao-gate-warning" role="note">
          {PUSH_GATE_NOTICE}
        </p>
      ) : null}

      {interactive ? (
        <>
          {busy ? (
            <p className="ao-gate-busy" role="status">
              正在提交决定…
            </p>
          ) : null}

          {options.length ? (
            <div className="ao-gate-options" role="group" aria-label="可选回答">
              {options.map((option) => (
                <button
                  key={option}
                  type="button"
                  className="ao-gate-option"
                  disabled={busy || pendingPush}
                  onClick={(event) => chooseResolution(option, event.currentTarget)}
                >
                  {option}
                </button>
              ))}
            </div>
          ) : null}

          <form className="ao-gate-custom" onSubmit={submitCustom}>
            <input
              ref={draftInputRef}
              type="text"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                if (localError) setLocalError('');
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  chooseResolution(draft, event.currentTarget);
                }
              }}
              disabled={formLocked}
              placeholder="输入自定义回答…"
              aria-label="自定义回答"
              autoComplete="off"
            />
            <button type="submit" className="ao-gate-submit" disabled={formLocked || !draft.trim()}>
              回复
            </button>
          </form>

          {pendingPush ? (
            <div className="ao-gate-confirm" role="group" aria-label="确认推送 Gate 决定">
              <p>
                再次确认：<strong>{pendingResolution}</strong>
              </p>
              <p className="ao-gate-confirm-note">
                此操作只记录 Gate 决定，不会自动执行 git push。
              </p>
              <div className="ao-gate-confirm-actions">
                <button
                  type="button"
                  className="ao-gate-cancel"
                  disabled={busy}
                  onClick={cancelPendingPush}
                >
                  取消
                </button>
                <button
                  ref={confirmButtonRef}
                  type="button"
                  className="ao-gate-confirm-button"
                  disabled={busy}
                  aria-busy={busy ? true : undefined}
                  onClick={() => void resolveGate(pendingResolution)}
                >
                  {busy
                    ? '提交中…'
                    : isApprovalResolution(pendingResolution)
                      ? '确认批准 push gate'
                      : '确认提交 push gate'}
                </button>
              </div>
            </div>
          ) : null}

          {visibleError ? (
            <p className="ao-gate-error" role="alert">
              {visibleError}
            </p>
          ) : null}
        </>
      ) : (
        <div className="ao-gate-result" data-gate-resolution={resolutionText}>
          <div className="ao-gate-result-main">
            <span>{submitted ? '已提交结果' : '已解决结果'}</span>
            <strong>{resolutionText || '（空）'}</strong>
          </div>
          <p className="ao-gate-result-meta">
            <span>由 {resolvedBy}</span>
            {resolvedAt ? <time dateTime={gate.resolvedAt}>{resolvedAt}</time> : null}
            {submitted ? <span>等待状态刷新</span> : null}
          </p>
          {kind === 'push' ? (
            <p className="ao-gate-note">
              已记录 push 确认结果；真正 git push 仍需在 Changes 中单独确认。
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
