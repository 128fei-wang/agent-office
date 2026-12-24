import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api } from '../../api/client';
import type { WorkbenchWorktreeCard } from '../../api/types';
import { Modal } from '../modal/Modal';
import { codeRunErrorMessage } from '../review/codeRunErrors';
import { DiffViewer } from '../review/DiffViewer';
import './worktrees.css';

export interface WorktreeDiffDrawerProps {
  card: WorkbenchWorktreeCard | null;
  onClose: () => void;
}

export function WorktreeDiffDrawer({ card, onClose }: WorktreeDiffDrawerProps): JSX.Element | null {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const codeRunId = card?.codeRunId || '';
  const [diffText, setDiffText] = useState('');
  const [diffStat, setDiffStat] = useState('');
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);
  const seqRef = useRef(0);

  useEffect(() => {
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    if (!codeRunId) {
      setDiffText('');
      setDiffStat('');
      setTruncated(false);
      setLoading(false);
      setError('');
      return;
    }
    setLoading(true);
    setError('');
    setDiffText('');
    setDiffStat('');
    setTruncated(false);
    api
      .getRunDiff(codeRunId)
      .then((response) => {
        if (seqRef.current !== seq) return;
        setDiffText(typeof response?.diff === 'string' ? response.diff : '');
        setDiffStat(typeof response?.diffStat === 'string' ? response.diffStat.trim() : '');
        setTruncated(Boolean(response?.truncated));
      })
      .catch((err: unknown) => {
        if (seqRef.current !== seq) return;
        const detail = codeRunErrorMessage(err).trim();
        setError(detail ? `加载改动失败：${detail}` : '加载改动失败，请重试');
      })
      .finally(() => {
        if (seqRef.current === seq) setLoading(false);
      });
    return () => {
      if (seqRef.current === seq) seqRef.current += 1;
    };
  }, [codeRunId, reloadNonce]);

  const handleRetry = useCallback(() => {
    setReloadNonce((value) => value + 1);
  }, []);

  if (!card) return null;

  const title = card.title || card.codeRunId || '工作树改动';
  const branch = card.branch || '';

  return (
    <Modal
      open
      onClose={onClose}
      labelledBy={titleId}
      dialogClassName="ao-modal--lg ao-worktree-diff-dialog"
      ariaBusy={loading || undefined}
      testId="worktree-diff-drawer"
      overlayTestId="worktree-diff-overlay"
    >
      <div className="ao-worktree-diff">
        <header className="ao-worktree-diff__header">
          <div className="ao-worktree-diff__copy">
            <span className="ao-worktree-eyebrow">WORKTREE DIFF · 只读视图</span>
            <h2 id={titleId} className="ao-worktree-diff__title" data-testid="worktree-diff-title">
              {title}
            </h2>
            <div className="ao-worktree-diff__meta">
              <span className="ao-worktree-diff__badge" data-testid="worktree-diff-readonly">
                只读视图
              </span>
              {branch ? (
                <code className="ao-worktree-diff__branch" data-testid="worktree-diff-branch">
                  {branch}
                </code>
              ) : null}
              {diffStat ? (
                <span className="ao-worktree-diff__stat" data-testid="worktree-diff-stat">
                  {diffStat}
                </span>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            className="ao-worktree-button is-quiet"
            data-testid="worktree-diff-close"
            aria-label="关闭改动抽屉"
            title="关闭改动抽屉"
            onClick={onClose}
          >
            关闭
          </button>
        </header>
        <div className="ao-worktree-diff__body">
          <DiffViewer
            diffText={diffText}
            loading={loading}
            error={error}
            truncated={truncated}
            onRetry={handleRetry}
          />
        </div>
      </div>
    </Modal>
  );
}
