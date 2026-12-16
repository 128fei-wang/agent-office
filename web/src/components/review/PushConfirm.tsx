import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../../api/client';
import { errorMessage } from '../../utils/format';
import './review.css';

export interface PushConfirmProps {
  open: boolean;
  codeRunId: string;
  branch?: string;
  onClose: () => void;
}

interface PushReceipt {
  remote: string;
  branch: string;
  confirmedAt: string;
  pushedAt: string;
  output: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function PushConfirm({ open, codeRunId, branch = '', onClose }: PushConfirmProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<PushReceipt | null>(null);
  const busyRef = useRef(false);
  const requestTokenRef = useRef(0);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const closeRef = useRef(onClose);
  const titleId = 'ao-push-confirm-title';
  const warningId = 'ao-push-confirm-warning';

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) {
      requestTokenRef.current += 1;
      busyRef.current = false;
      setBusy(false);
      setError('');
      setReceipt(null);
      return;
    }

    requestTokenRef.current += 1;
    busyRef.current = false;
    setBusy(false);
    setError('');
    setReceipt(null);

    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => cancelRef.current?.focus(), 0);

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || busyRef.current) return;
      event.preventDefault();
      closeRef.current();
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);
      requestTokenRef.current += 1;
      busyRef.current = false;
      previousFocus?.focus();
    };
  }, [open, codeRunId]);

  if (!open || typeof document === 'undefined') return null;

  const remote = 'origin';

  async function confirmPush(): Promise<void> {
    if (busyRef.current || receipt) return;
    if (!codeRunId) {
      setError('缺少 codeRunId，无法推送');
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setError('');
    const token = requestTokenRef.current;

    try {
      const data = await api.pushRun(codeRunId, { remote, confirm: true });
      if (token !== requestTokenRef.current) return;
      const payload = asRecord(data);
      if (payload.ok === false) {
        throw new Error(asText(payload.error) || '服务端未确认推送成功');
      }
      const run = asRecord(payload.run);
      const confirmedAt =
        asText(run.pushConfirmedAt) || asText(payload.pushConfirmedAt);
      const pushedAt = asText(run.pushedAt) || asText(payload.pushedAt);
      setReceipt({
        remote: asText(run.pushedRemote) || asText(payload.pushedRemote) || remote,
        branch:
          asText(run.pushedBranch) ||
          asText(run.branch) ||
          asText(payload.pushedBranch) ||
          branch,
        confirmedAt,
        pushedAt,
        output: asText(payload.output)
      });
    } catch (err) {
      if (token !== requestTokenRef.current) return;
      setError(errorMessage(err));
    } finally {
      if (token === requestTokenRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  function close(): void {
    if (busyRef.current) return;
    closeRef.current();
  }

  return createPortal(
    <div
      className="ao-modal-backdrop"
      data-testid="push-confirm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className="ao-push-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={warningId}
        data-testid="push-confirm"
      >
        <header className="ao-push-modal__head">
          <strong id={titleId}>确认推送</strong>
          <button
            type="button"
            className="ao-icon-btn"
            aria-label="关闭推送确认"
            onClick={close}
            disabled={busy}
          >
            ×
          </button>
        </header>

        <p id={warningId} className="ao-push-modal__warning">
          推送将发送提交到远端，需要明确确认
        </p>

        <dl className="ao-push-modal__target">
          <div>
            <dt>Remote</dt>
            <dd>
              <code>{remote}</code>
            </dd>
          </div>
          <div>
            <dt>Branch</dt>
            <dd>
              <code>{branch || '当前分支（由服务端解析）'}</code>
            </dd>
          </div>
        </dl>

        {error ? (
          <p className="ao-inline-alert" role="alert" data-testid="push-error">
            推送失败：{error}
          </p>
        ) : null}

        {receipt ? (
          <div className="ao-push-modal__success" role="status" data-testid="push-success">
            <strong>推送成功</strong>
            <span>
              {receipt.remote} / {receipt.branch || branch || '当前分支'}
            </span>
            {receipt.confirmedAt ? (
              <span>pushConfirmedAt：{receipt.confirmedAt}</span>
            ) : receipt.pushedAt ? (
              <span>已推送时间：{receipt.pushedAt}</span>
            ) : null}
            {receipt.output ? <pre>{receipt.output}</pre> : null}
          </div>
        ) : null}

        <footer className="ao-push-modal__actions">
          <button
            ref={cancelRef}
            type="button"
            className="ao-btn ao-btn--secondary"
            onClick={close}
            disabled={busy}
          >
            取消
          </button>
          <button
            type="button"
            className="ao-btn ao-btn--primary"
            onClick={() => void confirmPush()}
            disabled={busy || !!receipt}
            aria-busy={busy || undefined}
            data-testid="confirm-push"
          >
            {receipt ? '已推送' : busy ? '推送中…' : '确认推送'}
          </button>
        </footer>
      </div>
    </div>,
    document.body
  );
}
