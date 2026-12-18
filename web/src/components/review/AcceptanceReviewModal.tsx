import type { Transcript } from '../../api/types';
import { Modal } from '../modal/Modal';
import { AcceptanceReview, type AcceptanceReviewProps } from './AcceptanceReview';
import './review.css';

export interface AcceptanceReviewModalProps extends AcceptanceReviewProps {
  open: boolean;
  onClose: () => void;
  transcript: Transcript | null;
}

export function AcceptanceReviewModal({
  open,
  onClose,
  transcript,
  busyTaskId,
  lastResult,
  error,
  onAccept,
  onOpenDiff
}: AcceptanceReviewModalProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      label="审阅与验收"
      testId="acceptance-modal"
      dialogClassName="ao-modal--md ao-acceptance-dialog"
      overlayClassName="ao-acceptance-overlay"
    >
      <div className="ao-acceptance-modal">
        <div className="ao-acceptance-modal__bar">
          <p>核对 Worker 的改动与测试结果，在这里直接验收并合入项目。</p>
          <button
            type="button"
            className="ao-btn ao-btn--ghost"
            onClick={onClose}
            data-testid="acceptance-close"
          >
            关闭
          </button>
        </div>
        <div className="ao-acceptance-modal__body">
          <AcceptanceReview
            transcript={transcript}
            busyTaskId={busyTaskId}
            lastResult={lastResult}
            error={error}
            onAccept={onAccept}
            onOpenDiff={onOpenDiff}
          />
        </div>
      </div>
    </Modal>
  );
}
