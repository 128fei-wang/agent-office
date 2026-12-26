import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { CheckpointLimits, RunCheckpoint } from '../../api/types';
import { useWorkspaceStore } from '../../store/workspaceStore';
import { errorMessage, formatTime } from '../../utils/format';
import { Modal } from '../modal/Modal';
import './checkpoints.css';

export interface CheckpointsPanelProps {
  runId: string;
}

type CheckpointModal =
  | { kind: 'restore'; checkpoint: RunCheckpoint }
  | { kind: 'delete'; checkpoint: RunCheckpoint }
  | null;

const CHECKPOINT_ERROR_LABELS: Record<string, string> = {
  bad_id: '运行或检查点标识无效。',
  bad_label: '检查点标签不能超过 120 个字符。',
  not_found: '运行或检查点不存在，可能已被删除。',
  run_busy: '当前运行仍有活动 Worker 或协调者，请等待其结束后再试。',
  worktree_unavailable: '当前运行没有可用的本地 Git worktree，无法创建或恢复检查点。',
  worktree_shared: '工作树正被其他活动运行使用，暂时不能恢复。',
  worktree_conflict: '恢复会覆盖或删除被忽略的文件，本次恢复已取消。',
  checkpoint_missing: '检查点的 Git 快照已丢失或不完整，无法恢复。',
  checkpoint_create_failed: '创建检查点失败，请检查工作区状态后重试。',
  checkpoint_restore_failed: '恢复检查点失败，工作区可能未完全恢复，请检查当前改动。',
  checkpoint_delete_failed: '删除检查点失败，请稍后重试。',
  checkpoint_git_failed: 'Git 操作失败，请检查工作区后重试。',
  no_checkpoints: '当前 bridge 未启用检查点功能。',
  timeout: '请求超时，请稍后重试。'
};

function checkpointErrorText(err: unknown): string {
  const object = err && typeof err === 'object' ? (err as Record<string, unknown>) : null;
  const code = object && typeof object.code === 'string' ? object.code : '';
  const friendly = CHECKPOINT_ERROR_LABELS[code];
  const raw = errorMessage(err);
  if (friendly && raw && !raw.includes(friendly)) return `${friendly}（${raw}）`;
  return friendly || raw || '检查点操作失败';
}

function kindLabel(kind: string): string {
  if (kind === 'safety') return '自动保存';
  if (kind === 'manual') return '手动';
  return kind || '检查点';
}

function shortCommit(commit: string): string {
  const normalized = String(commit || '').trim();
  return normalized ? normalized.slice(0, 7) : '—';
}

export function CheckpointsPanel({ runId }: CheckpointsPanelProps) {
  const createRunCheckpoint = useWorkspaceStore((state) => state.createRunCheckpoint);
  const restoreRunCheckpoint = useWorkspaceStore((state) => state.restoreRunCheckpoint);
  const deleteRunCheckpoint = useWorkspaceStore((state) => state.deleteRunCheckpoint);

  const [checkpoints, setCheckpoints] = useState<RunCheckpoint[]>([]);
  const [limits, setLimits] = useState<CheckpointLimits>({ max: 30, labelMax: 120 });
  const [label, setLabel] = useState('');
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [restoringId, setRestoringId] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const [modal, setModal] = useState<CheckpointModal>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const requestSeqRef = useRef(0);
  const mutationRef = useRef<'' | 'create' | 'restore' | 'delete'>('');
  const cancelModalRef = useRef<HTMLButtonElement>(null);

  const busy = creating || Boolean(restoringId) || Boolean(deletingId);
  const labelMax = limits.labelMax || 120;
  const maxCheckpoints = limits.max || 30;

  const loadCheckpoints = useCallback(
    async (silent = false) => {
      const seq = ++requestSeqRef.current;
      if (!silent) setLoading(true);
      try {
        const data = await api.listCheckpoints(runId);
        if (seq !== requestSeqRef.current) return;
        setCheckpoints(Array.isArray(data.checkpoints) ? data.checkpoints : []);
        setLimits({
          max: Number(data.limits?.max) || 30,
          labelMax: Number(data.limits?.labelMax) || 120
        });
        setError('');
      } catch (err) {
        if (seq === requestSeqRef.current) setError(checkpointErrorText(err));
      } finally {
        if (seq === requestSeqRef.current && !silent) setLoading(false);
      }
    },
    [runId]
  );

  useEffect(() => {
    setCheckpoints([]);
    setLimits({ max: 30, labelMax: 120 });
    setLabel('');
    setLoading(true);
    setCreating(false);
    setRestoringId('');
    setDeletingId('');
    mutationRef.current = '';
    setModal(null);
    setError('');
    setNotice('');
    void loadCheckpoints();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [loadCheckpoints, runId]);

  function closeModal(): void {
    if (mutationRef.current) return;
    setModal(null);
    setError('');
  }

  function openRestore(checkpoint: RunCheckpoint): void {
    if (mutationRef.current) return;
    setError('');
    setNotice('');
    setModal({ kind: 'restore', checkpoint });
  }

  function openDelete(checkpoint: RunCheckpoint): void {
    if (mutationRef.current) return;
    setError('');
    setNotice('');
    setModal({ kind: 'delete', checkpoint });
  }

  async function submitCreate(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (mutationRef.current) return;
    const normalized = label.trim();
    if (normalized.length > labelMax) {
      setError(`检查点标签不能超过 ${labelMax} 个字符。`);
      return;
    }
    if (normalized.includes('\0')) {
      setError('检查点标签不能包含空字符。');
      return;
    }

    mutationRef.current = 'create';
    setCreating(true);
    setError('');
    setNotice('');
    try {
      const created = await createRunCheckpoint(runId, normalized);
      setLabel('');
      setCheckpoints((current) => [created, ...current.filter((row) => row.id !== created.id)]);
      setNotice(`已创建检查点「${created.label}」。`);
      void loadCheckpoints(true);
    } catch (err) {
      setError(checkpointErrorText(err));
    } finally {
      mutationRef.current = '';
      setCreating(false);
    }
  }

  async function confirmRestore(): Promise<void> {
    if (!modal || modal.kind !== 'restore' || mutationRef.current) return;
    const checkpoint = modal.checkpoint;
    mutationRef.current = 'restore';
    setRestoringId(checkpoint.id);
    setError('');
    try {
      const result = await restoreRunCheckpoint(runId, checkpoint.id);
      setCheckpoints((current) => {
        const withoutUpdated = current.filter(
          (row) =>
            row.id !== result.restored.id &&
            (!result.safetyCheckpoint || row.id !== result.safetyCheckpoint.id)
        );
        return [
          ...(result.safetyCheckpoint ? [result.safetyCheckpoint] : []),
          result.restored,
          ...withoutUpdated
        ];
      });
      const safetyText = result.safetyCheckpoint
        ? `已生成安全检查点「${result.safetyCheckpoint.label}」`
        : '未生成安全检查点（当前内容一致）';
      setNotice(`已恢复到「${checkpoint.label}」，${safetyText}。`);
      setModal(null);
      void loadCheckpoints(true);
    } catch (err) {
      setError(checkpointErrorText(err));
    } finally {
      mutationRef.current = '';
      setRestoringId('');
    }
  }

  async function confirmDelete(): Promise<void> {
    if (!modal || modal.kind !== 'delete' || mutationRef.current) return;
    const checkpoint = modal.checkpoint;
    mutationRef.current = 'delete';
    setDeletingId(checkpoint.id);
    setError('');
    try {
      const result = await deleteRunCheckpoint(runId, checkpoint.id);
      if (!result.deleted) throw new Error('服务端未确认删除');
      setCheckpoints((current) => current.filter((row) => row.id !== checkpoint.id));
      setNotice(`已删除检查点「${checkpoint.label}」。`);
      setModal(null);
      void loadCheckpoints(true);
    } catch (err) {
      setError(checkpointErrorText(err));
    } finally {
      mutationRef.current = '';
      setDeletingId('');
    }
  }

  const errorAlert = error ? (
    <p className="ao-checkpoints-alert" role="alert" data-testid="checkpoint-error">
      {error}
    </p>
  ) : null;

  return (
    <section
      className="ao-checkpoints-panel"
      data-testid="checkpoints-panel"
      aria-busy={loading || busy || undefined}
    >
      <header className="ao-checkpoints-toolbar">
        <div className="ao-checkpoints-toolbar__title">
          <strong>检查点</strong>
          <span>
            {checkpoints.length} / {maxCheckpoints}
          </span>
        </div>
        <button
          type="button"
          className="ao-btn ao-btn--small ao-btn--ghost"
          onClick={() => void loadCheckpoints()}
          disabled={loading || busy}
          aria-busy={loading || undefined}
          aria-label="刷新检查点"
          data-testid="checkpoints-refresh"
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      </header>

      <div className="ao-checkpoints-body">
        {!modal ? errorAlert : null}
        {!modal && notice ? (
          <p className="ao-checkpoints-notice" role="status" data-testid="checkpoint-notice">
            {notice}
          </p>
        ) : null}

        <form className="ao-checkpoint-create" onSubmit={(event) => void submitCreate(event)}>
          <label className="ao-checkpoint-create__label" htmlFor="checkpoint-label">
            检查点标签（可选）
          </label>
          <div className="ao-checkpoint-create__row">
            <input
              id="checkpoint-label"
              className="ao-checkpoint-input"
              type="text"
              maxLength={labelMax}
              value={label}
              onChange={(event) => {
                setLabel(event.target.value);
                if (error) setError('');
              }}
              placeholder="例如：合入前基线"
              disabled={creating}
              data-testid="checkpoint-label-input"
            />
            <button
              type="submit"
              className="ao-btn ao-btn--primary"
              disabled={busy}
              aria-busy={creating || undefined}
              data-testid="checkpoint-create"
            >
              {creating ? '创建中…' : '创建'}
            </button>
          </div>
          <span className="ao-checkpoint-create__help">
            留空时使用默认标签“手动检查点”，最多 {labelMax} 个字符。
          </span>
        </form>

        {loading && !checkpoints.length ? (
          <div className="ao-checkpoints-state" role="status" aria-busy="true">
            <span className="ao-spinner" aria-hidden="true" />
            <span>正在加载检查点…</span>
          </div>
        ) : (
          <div className="ao-checkpoint-list" data-testid="checkpoint-list">
            {checkpoints.length ? (
              checkpoints.map((checkpoint) => {
                const isRestoring = restoringId === checkpoint.id;
                const isDeleting = deletingId === checkpoint.id;
                const fileCount =
                  typeof checkpoint.fileCount === 'number' ? checkpoint.fileCount : null;
                return (
                  <article
                    key={checkpoint.id}
                    className="ao-checkpoint-item"
                    data-testid="checkpoint-item"
                    data-checkpoint-id={checkpoint.id}
                    aria-busy={isRestoring || isDeleting || undefined}
                  >
                    <header className="ao-checkpoint-item__head">
                      <strong title={checkpoint.label}>{checkpoint.label}</strong>
                      <span className="ao-checkpoint-kind" data-kind={checkpoint.kind}>
                        {kindLabel(checkpoint.kind)}
                      </span>
                    </header>

                    <dl className="ao-checkpoint-meta">
                      <div>
                        <dt>创建时间</dt>
                        <dd>
                          <time dateTime={checkpoint.createdAt}>
                            {formatTime(checkpoint.createdAt)}
                          </time>
                        </dd>
                      </div>
                      {fileCount !== null ? (
                        <div>
                          <dt>变更文件</dt>
                          <dd>{fileCount} 个</dd>
                        </div>
                      ) : null}
                      <div>
                        <dt>分支</dt>
                        <dd title={checkpoint.branch || 'detached HEAD'}>
                          {checkpoint.branch || 'detached HEAD'}
                        </dd>
                      </div>
                      <div>
                        <dt>提交</dt>
                        <dd>
                          <code title={checkpoint.commit}>{shortCommit(checkpoint.commit)}</code>
                        </dd>
                      </div>
                    </dl>

                    {checkpoint.restoredAt ? (
                      <p className="ao-checkpoint-restored">
                        最近恢复于 {formatTime(checkpoint.restoredAt)}
                      </p>
                    ) : null}

                    <div className="ao-checkpoint-actions">
                      <button
                        type="button"
                        className="ao-btn ao-btn--secondary ao-btn--small"
                        onClick={() => openRestore(checkpoint)}
                        disabled={busy}
                        aria-busy={isRestoring || undefined}
                        aria-label={`恢复到检查点「${checkpoint.label}」`}
                        data-testid="checkpoint-restore"
                      >
                        {isRestoring ? '恢复中…' : '恢复'}
                      </button>
                      <button
                        type="button"
                        className="ao-btn ao-btn--ghost ao-btn--small ao-checkpoint-delete"
                        onClick={() => openDelete(checkpoint)}
                        disabled={busy}
                        aria-busy={isDeleting || undefined}
                        aria-label={`删除检查点「${checkpoint.label}」`}
                        data-testid="checkpoint-delete"
                      >
                        {isDeleting ? '删除中…' : '删除'}
                      </button>
                    </div>
                  </article>
                );
              })
            ) : (
              <div className="ao-checkpoint-empty" role="status" data-testid="checkpoints-empty">
                <span className="ao-checkpoint-empty__star" aria-hidden="true">
                  ✦
                </span>
                <strong>尚无检查点</strong>
                <p>创建一个检查点，保存当前工作树快照。</p>
              </div>
            )}
          </div>
        )}
      </div>

      <Modal
        open={Boolean(modal)}
        onClose={closeModal}
        labelledBy="checkpoint-modal-title"
        describedBy="checkpoint-modal-description"
        initialFocusRef={cancelModalRef}
        busy={Boolean(restoringId) || Boolean(deletingId)}
        dialogClassName="ao-modal--sm"
        testId="checkpoint-confirm-modal"
      >
        {modal ? (
          <div className="ao-checkpoint-modal">
            <strong id="checkpoint-modal-title">
              {modal.kind === 'restore' ? '恢复检查点' : '删除检查点'}
            </strong>
            <p className="ao-checkpoint-modal__target">{modal.checkpoint.label}</p>
            <p id="checkpoint-modal-description">
              {modal.kind === 'restore'
                ? '恢复后当前改动会先自动保存为安全检查点。当前分支与 HEAD 保持不变。'
                : '删除后将移除该检查点快照，无法再恢复到此版本。'}
            </p>
            {modal ? errorAlert : null}
            <div className="ao-checkpoint-modal__actions">
              <button
                ref={cancelModalRef}
                type="button"
                className="ao-btn ao-btn--secondary"
                onClick={closeModal}
                disabled={busy}
              >
                取消
              </button>
              {modal.kind === 'restore' ? (
                <button
                  type="button"
                  className="ao-btn ao-btn--primary"
                  onClick={() => void confirmRestore()}
                  disabled={busy}
                  aria-busy={Boolean(restoringId) || undefined}
                  data-testid="checkpoint-restore-confirm"
                >
                  {restoringId ? '恢复中…' : '确认恢复'}
                </button>
              ) : (
                <button
                  type="button"
                  className="ao-btn ao-btn--primary"
                  onClick={() => void confirmDelete()}
                  disabled={busy}
                  aria-busy={Boolean(deletingId) || undefined}
                  data-testid="checkpoint-delete-confirm"
                >
                  {deletingId ? '删除中…' : '确认删除'}
                </button>
              )}
            </div>
          </div>
        ) : null}
      </Modal>
    </section>
  );
}
