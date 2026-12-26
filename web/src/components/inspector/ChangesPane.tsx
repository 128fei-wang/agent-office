import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import type {
  CodeRunDetail,
  CommitEntry,
  DiffResponse,
  ReviewComment,
  Worker
} from '../../api/types';
import { createRequestId, errorMessage } from '../../utils/format';
import { CodeRunActions } from '../review/CodeRunActions';
import { DiffViewer, type DiffSelection } from '../review/DiffViewer';
import { PushConfirm } from '../review/PushConfirm';
import { ReviewComments } from '../review/ReviewComments';
import { deliveryStatusLabel } from '../review/reviewStatus';
import './inspector.css';

export interface ChangesPaneProps {
  codeRunId: string;
  orchestrationRunId: string;
  worker: Worker;
}

type DiffScope = 'turn' | 'uncommitted' | 'branch' | 'commits';

const SCOPE_OPTIONS: Array<{ value: DiffScope; label: string }> = [
  { value: 'turn', label: '本轮' },
  { value: 'uncommitted', label: '未提交' },
  { value: 'branch', label: '分支' },
  { value: 'commits', label: 'Commits' }
];

function shortSha(value: string): string {
  return value ? value.slice(0, 7) : '—';
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function commentFromError(err: unknown): ReviewComment | null {
  const payload = asRecord(asRecord(err).payload);
  const comment = asRecord(payload.comment);
  return typeof comment.id === 'string' && comment.id ? (comment as ReviewComment) : null;
}

function upsertComment(rows: ReviewComment[], incoming: ReviewComment): ReviewComment[] {
  const index = rows.findIndex((row) => row.id === incoming.id);
  if (index < 0) return [...rows, incoming];
  return rows.map((row, rowIndex) => (rowIndex === index ? { ...row, ...incoming } : row));
}

function fallbackComment(
  codeRunId: string,
  payload: Record<string, unknown>,
  delivery: Record<string, unknown>
): ReviewComment {
  const deliveryStatus =
    String(delivery.status || delivery.deliveryStatus || '')
      .trim()
      .toLowerCase() || 'delivered';
  return {
    id: String(payload.requestId || `review-${Date.now()}`),
    file: String(payload.file || ''),
    line: Number(payload.line || 0),
    lineEnd: Number(payload.lineEnd || payload.line || 0),
    side: 'new',
    body: String(payload.body || ''),
    lineContent: String(payload.lineContent || ''),
    scope: String(payload.scope || 'turn'),
    commit: typeof payload.commit === 'string' ? payload.commit : '',
    orchestrationRunId: String(payload.orchestrationRunId || ''),
    dispatchId: String(payload.dispatchId || ''),
    target: String(payload.target || ''),
    targetType: 'worker',
    mode: 'immediate',
    requestId: String(payload.requestId || ''),
    deliveryStatus,
    deliveryAction: String(delivery.action || ''),
    createdAt: new Date().toISOString()
  };
}

export function ChangesPane({ codeRunId, orchestrationRunId, worker }: ChangesPaneProps) {
  const [scope, setScope] = useState<DiffScope>('turn');
  const [selectedCommit, setSelectedCommit] = useState('');
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [diffResponse, setDiffResponse] = useState<DiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(true);
  const [diffError, setDiffError] = useState('');
  const [diffReloadKey, setDiffReloadKey] = useState(0);

  const [commits, setCommits] = useState<CommitEntry[]>([]);
  const [commitsLoading, setCommitsLoading] = useState(false);
  const [commitsError, setCommitsError] = useState('');

  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(true);
  const [commentsError, setCommentsError] = useState('');

  const [selection, setSelection] = useState<DiffSelection | null>(null);
  const [draft, setDraft] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitNotice, setSubmitNotice] = useState('');
  const [pushOpen, setPushOpen] = useState(false);
  const [runRefreshKey, setRunRefreshKey] = useState(0);

  const aliveRef = useRef(true);
  const diffTokenRef = useRef(0);
  const commitsTokenRef = useRef(0);
  const commentsTokenRef = useRef(0);
  const submitTokenRef = useRef(0);
  const commitsRequestedRef = useRef(false);
  const commitsLoadingRef = useRef(false);
  const submittingRef = useRef(false);
  const pendingRequestRef = useRef<{ signature: string; requestId: string } | null>(null);
  const changesRootRef = useRef<HTMLDivElement>(null);
  const restoreSelectionRowRef = useRef<number | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      diffTokenRef.current += 1;
      commitsTokenRef.current += 1;
      commentsTokenRef.current += 1;
      submitTokenRef.current += 1;
      submittingRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (selection || restoreSelectionRowRef.current === null) return;
    const rowId = restoreSelectionRowRef.current;
    restoreSelectionRowRef.current = null;
    changesRootRef.current
      ?.querySelector<HTMLElement>(`[data-row-id="${rowId}"]`)
      ?.focus({ preventScroll: true });
  }, [selection]);

  const loadComments = useCallback(async (): Promise<void> => {
    const token = commentsTokenRef.current + 1;
    commentsTokenRef.current = token;
    setCommentsLoading(true);
    setCommentsError('');
    try {
      const data = await api.listComments(codeRunId);
      if (!aliveRef.current || commentsTokenRef.current !== token) return;
      const incoming = Array.isArray(data.comments) ? data.comments : [];
      setComments((previous) => {
        const merged = new Map(previous.map((comment) => [comment.id, comment]));
        for (const comment of incoming) {
          merged.set(comment.id, {
            ...(merged.get(comment.id) || {}),
            ...comment
          });
        }
        return Array.from(merged.values());
      });
    } catch (err) {
      if (!aliveRef.current || commentsTokenRef.current !== token) return;
      setCommentsError(errorMessage(err));
    } finally {
      if (aliveRef.current && commentsTokenRef.current === token) {
        setCommentsLoading(false);
      }
    }
  }, [codeRunId]);

  useEffect(() => {
    void loadComments();
  }, [loadComments]);

  const loadCommits = useCallback(async (): Promise<void> => {
    if (commitsLoadingRef.current) return;
    commitsLoadingRef.current = true;
    const token = commitsTokenRef.current + 1;
    commitsTokenRef.current = token;
    setCommitsLoading(true);
    setCommitsError('');
    try {
      const data = await api.listRunCommits(codeRunId);
      if (!aliveRef.current || commitsTokenRef.current !== token) return;
      setCommits(Array.isArray(data.commits) ? data.commits : []);
    } catch (err) {
      if (!aliveRef.current || commitsTokenRef.current !== token) return;
      setCommitsError(errorMessage(err));
    } finally {
      commitsLoadingRef.current = false;
      if (aliveRef.current && commitsTokenRef.current === token) {
        setCommitsLoading(false);
      }
    }
  }, [codeRunId]);

  useEffect(() => {
    if (scope === 'commits' && !commitsRequestedRef.current) {
      commitsRequestedRef.current = true;
      void loadCommits();
    }
  }, [loadCommits, scope]);

  const handleRunChanged = useCallback(
    (_run?: CodeRunDetail): void => {
      setDiffReloadKey((value) => value + 1);
      if (commitsRequestedRef.current) void loadCommits();
    },
    [loadCommits]
  );

  const handlePushed = useCallback((): void => {
    setRunRefreshKey((value) => value + 1);
  }, []);

  const activeScope = scope === 'commits' ? 'commit' : scope;
  const shouldFetchDiff = activeScope !== 'commit' || selectedCommit.length > 0;

  useEffect(() => {
    const token = diffTokenRef.current + 1;
    diffTokenRef.current = token;

    if (!shouldFetchDiff) {
      setDiffLoading(false);
      setDiffError('');
      return () => {
        if (diffTokenRef.current === token) diffTokenRef.current += 1;
      };
    }

    setDiffLoading(true);
    setDiffError('');
    const params: {
      scope: string;
      commit?: string;
      ignoreWhitespace: boolean;
    } = {
      scope: activeScope,
      ignoreWhitespace
    };
    if (scope === 'commits' && selectedCommit) params.commit = selectedCommit;

    void api
      .getRunDiff(codeRunId, params)
      .then((data) => {
        if (!aliveRef.current || diffTokenRef.current !== token) return;
        setDiffResponse(data);
        setDiffLoading(false);
        setSelection(null);
        setDraft('');
        setSubmitError('');
        setSubmitNotice('');
        pendingRequestRef.current = null;
      })
      .catch((err) => {
        if (!aliveRef.current || diffTokenRef.current !== token) return;
        setDiffError(errorMessage(err));
        setDiffLoading(false);
      });

    return () => {
      if (diffTokenRef.current === token) diffTokenRef.current += 1;
    };
  }, [
    activeScope,
    codeRunId,
    diffReloadKey,
    ignoreWhitespace,
    scope,
    selectedCommit,
    shouldFetchDiff
  ]);

  function clearCommentDraft(): void {
    setSelection(null);
    setDraft('');
    setSubmitError('');
    setSubmitNotice('');
    pendingRequestRef.current = null;
  }

  function changeScope(nextScope: DiffScope): void {
    if (nextScope === scope) return;
    if (nextScope === 'commits' && !commitsRequestedRef.current) {
      commitsRequestedRef.current = true;
      void loadCommits();
    }
    setScope(nextScope);
    setSelectedCommit('');
    setDiffError('');
    setDiffLoading(nextScope !== 'commits');
    clearCommentDraft();
  }

  function chooseCommit(commit: string): void {
    if (!commit) return;
    setSelectedCommit(commit);
    setDiffError('');
    setDiffLoading(true);
    clearCommentDraft();
  }

  function backToCommits(): void {
    setSelectedCommit('');
    setDiffLoading(false);
    clearCommentDraft();
  }

  function toggleWhitespace(checked: boolean): void {
    setIgnoreWhitespace(checked);
    if (scope !== 'commits' || selectedCommit) {
      setDiffLoading(true);
      setDiffError('');
    }
    clearCommentDraft();
  }

  function retryDiff(): void {
    setDiffLoading(true);
    setDiffError('');
    setDiffReloadKey((value) => value + 1);
  }

  const handleSelectionChange = useCallback((next: DiffSelection | null): void => {
    setSelection(next);
    setSubmitError('');
    setSubmitNotice('');
    pendingRequestRef.current = null;
  }, []);

  function cancelSelection(): void {
    if (submittingRef.current) return;
    if (selection) restoreSelectionRowRef.current = selection.anchorRowId;
    clearCommentDraft();
  }

  async function submitComment(): Promise<void> {
    if (submittingRef.current) return;
    if (diffLoading || diffError) {
      setSubmitError('diff 正在更新，请稍候再发送');
      return;
    }
    if (!selection) {
      setSubmitError('请先在 diff 中选择要评论的代码行');
      return;
    }
    const body = draft.trim();
    if (!body) {
      setSubmitError('评论内容不能为空');
      return;
    }
    if (!orchestrationRunId) {
      setSubmitError('当前没有可用的协调会话');
      return;
    }

    const commentScope = scope === 'commits' ? 'commit' : scope;
    const commit = scope === 'commits' && selectedCommit ? selectedCommit : undefined;
    const signature = [
      codeRunId,
      selection.file,
      selection.line,
      selection.lineEnd,
      selection.side,
      body,
      commentScope,
      commit || '',
      worker.id,
      orchestrationRunId
    ].join('|');

    const requestId =
      pendingRequestRef.current?.signature === signature
        ? pendingRequestRef.current.requestId
        : createRequestId('review');
    pendingRequestRef.current = { signature, requestId };

    const payload: Record<string, unknown> = {
      file: selection.file,
      line: selection.line,
      lineEnd: selection.lineEnd,
      side: 'new',
      body,
      lineContent: selection.lineContent,
      scope: commentScope,
      send: true,
      orchestrationRunId,
      dispatchId: worker.id,
      target: worker.id,
      targetType: 'worker',
      mode: 'immediate',
      requestId
    };
    if (commit) payload.commit = commit;

    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError('');
    setSubmitNotice('');
    const token = submitTokenRef.current + 1;
    submitTokenRef.current = token;

    try {
      const data = await api.addComment(codeRunId, payload);
      if (!aliveRef.current || submitTokenRef.current !== token) return;
      const delivery = asRecord(data.delivery);
      const statusFromDelivery =
        typeof delivery.status === 'string' ? delivery.status.trim().toLowerCase() : '';
      const returnedStatus =
        typeof data.comment?.deliveryStatus === 'string'
          ? data.comment.deliveryStatus.trim().toLowerCase()
          : '';
      const incoming: ReviewComment =
        data.comment && typeof data.comment === 'object'
          ? {
              ...data.comment,
              deliveryStatus:
                (returnedStatus && returnedStatus !== 'draft'
                  ? returnedStatus
                  : statusFromDelivery) ||
                returnedStatus ||
                'delivered',
              deliveryAction:
                data.comment.deliveryAction ||
                (typeof delivery.action === 'string' ? delivery.action : '')
            }
          : fallbackComment(codeRunId, payload, delivery);
      setComments((previous) => upsertComment(previous, incoming));
      setSubmitNotice(`评论已提交 · ${deliveryStatusLabel(incoming.deliveryStatus)}`);
      restoreSelectionRowRef.current = selection.anchorRowId;
      setSelection(null);
      setDraft('');
      pendingRequestRef.current = null;
      void loadComments();
    } catch (err) {
      if (!aliveRef.current || submitTokenRef.current !== token) return;
      setSubmitError(errorMessage(err));
      const failedComment = commentFromError(err);
      if (failedComment) {
        setComments((previous) => upsertComment(previous, failedComment));
      }
    } finally {
      if (aliveRef.current && submitTokenRef.current === token) {
        submittingRef.current = false;
        setSubmitting(false);
      } else {
        submittingRef.current = false;
      }
    }
  }

  const closePush = useCallback((): void => setPushOpen(false), []);

  const diffStat = typeof diffResponse?.diffStat === 'string' ? diffResponse.diffStat.trim() : '';
  const diffBranch = typeof diffResponse?.branch === 'string' ? diffResponse.branch.trim() : '';
  const selectedCommitEntry = commits.find((commit) => commit.sha === selectedCommit) || null;
  const commitListVisible = scope === 'commits' && !selectedCommit;

  return (
    <div ref={changesRootRef} className="ao-changes" data-testid="changes-pane">
      <div className="ao-changes__toolbar">
        <div className="ao-scope-tabs" role="group" aria-label="Diff 范围">
          {SCOPE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={scope === option.value}
              className={`ao-scope-tab${scope === option.value ? ' is-active' : ''}`}
              onClick={() => changeScope(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>

        <div className="ao-changes__tools">
          <label className="ao-checkbox">
            <input
              type="checkbox"
              checked={ignoreWhitespace}
              onChange={(event) => toggleWhitespace(event.target.checked)}
            />
            <span>隐藏空白</span>
          </label>
          {codeRunId ? (
            <button
              type="button"
              className="ao-btn ao-btn--small"
              onClick={() => setPushOpen(true)}
              data-testid="open-push"
            >
              Push…
            </button>
          ) : null}
        </div>
      </div>

      <div className="ao-changes__meta">
        {diffStat ? (
          <span className="ao-changes__stat" data-testid="diff-stat">
            {diffStat}
          </span>
        ) : (
          <span className="ao-changes__stat">差异统计</span>
        )}
        {diffBranch ? (
          <code className="ao-changes__branch" title={diffBranch}>
            {diffBranch}
          </code>
        ) : null}
      </div>

      {codeRunId ? (
        <CodeRunActions
          codeRunId={codeRunId}
          runId={orchestrationRunId}
          refreshKey={runRefreshKey}
          onChanged={handleRunChanged}
          onOpenPush={() => setPushOpen(true)}
        />
      ) : null}

      {commitListVisible ? (
        <div className="ao-commits" data-testid="commit-list">
          {commitsLoading ? (
            <div className="ao-inline-status" role="status">
              <span className="ao-spinner" aria-hidden="true" />
              正在加载 commits…
            </div>
          ) : null}

          {commitsError ? (
            <div className="ao-inline-alert" role="alert">
              <span>{commitsError}</span>
              <button
                type="button"
                className="ao-btn ao-btn--small"
                onClick={() => void loadCommits()}
              >
                重试
              </button>
            </div>
          ) : null}

          {!commitsLoading && !commitsError && commits.length === 0 ? (
            <div className="ao-empty" data-testid="commits-empty">
              <span className="ao-empty-star" aria-hidden="true">
                ✦
              </span>
              <strong>该分支暂无 commits</strong>
              <span>提交后会在这里按时间列出。</span>
            </div>
          ) : null}

          {commits.map((commit) => {
            const sha = String(commit.sha || '');
            const meta = [
              commit.author ? String(commit.author) : '',
              commit.date ? String(commit.date) : '',
              typeof commit.additions === 'number' ? `+${commit.additions}` : '',
              typeof commit.deletions === 'number' ? `-${commit.deletions}` : ''
            ].filter(Boolean);
            return (
              <button
                key={sha}
                type="button"
                className="ao-commit-item"
                onClick={() => chooseCommit(sha)}
                data-testid={`commit-${sha}`}
              >
                <span className="ao-commit-item__subject">{commit.subject || '(无提交说明)'}</span>
                <span className="ao-commit-item__meta">
                  <code>{String(commit.shortSha || shortSha(sha))}</code>
                  {meta.length ? <span>{meta.join(' · ')}</span> : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <>
          {scope === 'commits' && selectedCommit ? (
            <div className="ao-commit-selected">
              <button type="button" className="ao-btn ao-btn--small" onClick={backToCommits}>
                ← commits
              </button>
              <code>{String(selectedCommitEntry?.shortSha || shortSha(selectedCommit))}</code>
              <span title={selectedCommitEntry?.subject || selectedCommit}>
                {selectedCommitEntry?.subject || selectedCommit}
              </span>
            </div>
          ) : null}

          <DiffViewer
            diffText={typeof diffResponse?.diff === 'string' ? diffResponse.diff : ''}
            loading={diffLoading}
            error={diffError}
            truncated={!!diffResponse?.truncated}
            selection={selection}
            onSelectionChange={diffLoading || diffError ? undefined : handleSelectionChange}
            onRetry={retryDiff}
          />
        </>
      )}

      <ReviewComments
        comments={comments}
        loading={commentsLoading}
        error={commentsError}
        onRetry={() => void loadComments()}
        selection={selection}
        draft={draft}
        onDraftChange={setDraft}
        submitting={submitting}
        submitError={submitError}
        submitNotice={submitNotice}
        onSubmit={() => void submitComment()}
        onCancelSelection={cancelSelection}
      />

      <PushConfirm
        open={pushOpen}
        codeRunId={codeRunId}
        branch={worker.branch || ''}
        onClose={closePush}
        onPushed={handlePushed}
      />
    </div>
  );
}
