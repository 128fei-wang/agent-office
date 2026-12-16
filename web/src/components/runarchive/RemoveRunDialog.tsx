import { useEffect, useId, useRef, useState } from 'react';
import type { RunSummary } from '../../api/types';
import { errorMessage } from '../../utils/format';
import { displayRunTitle } from '../shell/statusMeta';
import { Modal } from '../modal/Modal';
import './runarchive.css';

const ACTIVE_WARNING = '运行仍在执行，请先停止或等待空闲后再移除。';

export interface RemoveRunDialogProps {
  open: boolean;
  run: RunSummary | null;
  active?: boolean;
  activeReason?: string;
  busy?: boolean;
  error?: string;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}

export function RemoveRunDialog({
  open,
  run,
  active = false,
  activeReason = '',
  busy = false,
  error = '',
  onConfirm,
  onClose
}: RemoveRunDialogProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const warningId = `${baseId}-warning`;
  const cancelRef = useRef<HTMLButtonElement>(null);
  const requestTokenRef = useRef(0);
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState('');
  const effectiveBusy = busy || submitting;
  const visibleError = error.trim() || localError;
  const warning = activeReason.trim() || ACTIVE_WARNING;

  useEffect(() => {
    requestTokenRef.current += 1;
    submittingRef.current = false;
    setSubmitting(false);
    setLocalError('');
    return () => {
      requestTokenRef.current += 1;
    };
  }, [open, run?.id]);

  if (!open || !run) return null;

  function close(): void {
    if (effectiveBusy || submittingRef.current) return;
    onClose();
  }

  async function confirmRemove(): Promise<void> {
    if (!run || active || effectiveBusy || submittingRef.current) return;
    const token = requestTokenRef.current;
    submittingRef.current = true;
    setSubmitting(true);
    setLocalError('');

    try {
      await onConfirm();
    } catch (err) {
      if (token === requestTokenRef.current) setLocalError(errorMessage(err));
    } finally {
      if (token === requestTokenRef.current) {
        submittingRef.current = false;
        setSubmitting(false);
      }
    }
  }

  const describedBy = active ? `${descriptionId} ${warningId}` : descriptionId;

  return (
    <Modal
      open
      onClose={close}
      labelledBy={titleId}
      describedBy={describedBy}
      initialFocusRef={cancelRef}
      busy={effectiveBusy}
      overlayClassName="ao-modal-backdrop"
      dialogClassName="ao-run-archive-dialog ao-modal--sm"
      overlayTestId="remove-run-backdrop"
      testId="remove-run-dialog"
    >
      <header className="ao-run-archive-head">
        <h2 id={titleId}>移除运行</h2>
        <button
          className="ao-run-archive-close"
          type="button"
          aria-label="关闭移除运行对话框"
          title="关闭移除运行对话框"
          onClick={close}
          disabled={effectiveBusy}
        >
          <span aria-hidden="true">×</span>
        </button>
      </header>

      <p id={descriptionId} className="ao-run-archive-description">
        将把该运行及其任务与派发从活动列表归档隐藏。历史数据会保留，不会删除 worktree、分支或文件。
      </p>

      <dl className="ao-run-archive-target">
        <div>
          <dt>运行</dt>
          <dd>
            <strong title={displayRunTitle(run)}>{displayRunTitle(run)}</strong>
          </dd>
        </div>
        <div>
          <dt>ID</dt>
          <dd>
            <code>{run.id}</code>
          </dd>
        </div>
      </dl>

      {active ? (
        <p
          className="ao-run-archive-warning"
          id={warningId}
          data-testid="remove-run-active-warning"
        >
          {warning}
        </p>
      ) : null}

      {visibleError ? (
        <p className="ao-run-archive-error" role="alert" data-testid="remove-run-error">
          {visibleError}
        </p>
      ) : null}

      <footer className="ao-run-archive-actions">
        <button
          ref={cancelRef}
          className="ao-run-archive-button is-secondary"
          type="button"
          onClick={close}
          disabled={effectiveBusy}
          data-testid="remove-run-cancel"
        >
          取消
        </button>
        <button
          className="ao-run-archive-button is-danger"
          type="button"
          onClick={() => void confirmRemove()}
          disabled={effectiveBusy || active}
          aria-busy={effectiveBusy || undefined}
          data-testid="remove-run-confirm"
        >
          {effectiveBusy ? <span className="ao-run-archive-spinner" aria-hidden="true" /> : null}
          <span>{effectiveBusy ? '移除中…' : '确认移除'}</span>
        </button>
      </footer>
    </Modal>
  );
}
