import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type {
  AgentCheckpoint,
  AgentCommitInfo,
  AgentSessionDiff,
  AgentSessionSummary
} from '../../api/types';
import { Modal } from '../modal/Modal';
import { DiffViewer, type DiffSelection } from '../review/DiffViewer';
import { SessionAnnotations } from './SessionAnnotations';
import type { AnnotationDraftInput, SessionAnnotation } from './annotationUtils';
import {
  MAX_COMMIT_MESSAGE_CHARS,
  MAX_PATCH_PREVIEW_CHARS,
  diffHasChanges,
  emptyDiffMessage,
  emptyPatchMessage,
  formatCheckpointTime,
  formatCommitError,
  formatGitStatus,
  formatLoadError,
  formatRollbackError,
  isNonGitDiff,
  normalizeAgentSessionDiff,
  pickLatestCheckpoint,
  sortCheckpointsDescending,
  summarizeCheckpoint,
  truncate,
  validateCommitMessage
} from './changesUtils';
import './changesPanel.css';

type BusyAction = 'commit' | 'rollback';
type LoadMode = 'initial' | 'refresh';

interface CommitSuccessState {
  shortHash: string;
  subject: string;
  fileCount: number;
}

interface RollbackSuccessState {
  tracked: number;
  removed: string[];
}

export interface MainSessionChangesPanelProps {
  sessionId: string;
  open: boolean;
  onClose: () => void;
  onChanged?: () => void;
  onSessionUpdated?: (session: AgentSessionSummary) => void;
}

function annotationErrorText(error: unknown, fallback: string): string {
  let detail = '';
  if (error instanceof Error) detail = error.message.trim();
  else if (typeof error === 'string') detail = error.trim();
  else if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') detail = message.trim();
  }
  if (!detail || detail === fallback) return fallback;
  return /[\u4e00-\u9fff]/.test(detail) ? detail : fallback;
}

function responseFailed(value: unknown): boolean {
  return Boolean(value) && typeof value === 'object' && (value as { ok?: unknown }).ok === false;
}

function commitSummary(commit?: AgentCommitInfo | null): CommitSuccessState {
  const hash = typeof commit?.hash === 'string' ? commit.hash.trim() : '';
  const shortHash =
    (typeof commit?.shortHash === 'string' ? commit.shortHash.trim() : '') ||
    (hash ? hash.slice(0, 7) : '') ||
    '未知';
  return {
    shortHash,
    subject: typeof commit?.subject === 'string' ? commit.subject.trim() : '',
    fileCount: Array.isArray(commit?.files) ? commit.files.length : 0
  };
}

export function MainSessionChangesPanel({
  sessionId,
  open,
  onClose,
  onChanged,
  onSessionUpdated
}: MainSessionChangesPanelProps): JSX.Element | null {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const messageId = `${baseId}-commit-message`;
  const commitHintId = `${baseId}-commit-hint`;
  const rollbackWarningId = `${baseId}-rollback-warning`;
  const rollbackConfirmId = `${baseId}-rollback-confirm`;
  const radioGroupName = `${baseId}-checkpoint`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const sessionIdRef = useRef(sessionId);
  const loadSequenceRef = useRef(0);
  const actionGenerationRef = useRef(0);
  const operationKindRef = useRef<BusyAction | null>(null);
  const annotationSequenceRef = useRef(0);
  const annotationBusyRef = useRef(false);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [diff, setDiff] = useState<AgentSessionDiff | null>(null);
  const [checkpoints, setCheckpoints] = useState<AgentCheckpoint[]>([]);
  const [selectedCheckpointId, setSelectedCheckpointId] = useState('');
  const [commitMessage, setCommitMessage] = useState('');
  const [commitError, setCommitError] = useState('');
  const [commitSuccess, setCommitSuccess] = useState<CommitSuccessState | null>(null);
  const [busyAction, setBusyAction] = useState<BusyAction | null>(null);
  const [rollbackConfirming, setRollbackConfirming] = useState(false);
  const [rollbackError, setRollbackError] = useState('');
  const [rollbackSuccess, setRollbackSuccess] = useState<RollbackSuccessState | null>(null);
  const [selection, setSelection] = useState<DiffSelection | null>(null);
  const [annotations, setAnnotations] = useState<SessionAnnotation[]>([]);
  const [annotationsLoading, setAnnotationsLoading] = useState(false);
  const [annotationsError, setAnnotationsError] = useState('');
  const [annotationsBusy, setAnnotationsBusy] = useState(false);

  openRef.current = open;
  sessionIdRef.current = sessionId;

  const isLiveLoadRequest = useCallback((token: number, targetSessionId: string): boolean => {
    return (
      mountedRef.current &&
      openRef.current &&
      sessionIdRef.current === targetSessionId &&
      loadSequenceRef.current === token
    );
  }, []);

  const isLiveAnnotationRequest = useCallback((token: number, targetSessionId: string): boolean => {
    return (
      mountedRef.current &&
      openRef.current &&
      sessionIdRef.current === targetSessionId &&
      annotationSequenceRef.current === token
    );
  }, []);

  const loadAnnotations = useCallback(
    async (targetSessionId: string, mode: LoadMode): Promise<SessionAnnotation[] | null> => {
      const token = ++annotationSequenceRef.current;
      if (mode === 'initial') setAnnotationsLoading(true);

      try {
        const response = await api.listSessionAnnotations(targetSessionId);
        if (!isLiveAnnotationRequest(token, targetSessionId)) return null;
        if (responseFailed(response)) {
          throw new Error('加载批注失败，请重试');
        }
        const list = Array.isArray(response?.annotations) ? response.annotations : [];
        setAnnotations(list);
        setAnnotationsError('');
        return list;
      } catch (error: unknown) {
        if (!isLiveAnnotationRequest(token, targetSessionId)) return null;
        setAnnotationsError(annotationErrorText(error, '加载批注失败，请重试'));
        return null;
      } finally {
        if (isLiveAnnotationRequest(token, targetSessionId)) {
          setAnnotationsLoading(false);
        }
      }
    },
    [isLiveAnnotationRequest]
  );

  const loadData = useCallback(
    async (targetSessionId: string, mode: LoadMode): Promise<void> => {
      const token = ++loadSequenceRef.current;
      if (mode === 'initial') setLoading(true);
      else setRefreshing(true);
      setLoadError('');

      try {
        const [diffResponse, checkpointsResponse] = await Promise.all([
          api.getAgentSessionDiff(targetSessionId),
          api.listAgentSessionCheckpoints(targetSessionId)
        ]);
        if (!isLiveLoadRequest(token, targetSessionId)) return;
        if (diffResponse?.ok === false || checkpointsResponse?.ok === false) {
          throw new Error('加载改动与检查点失败，请重试');
        }

        const nextDiff = normalizeAgentSessionDiff(diffResponse?.diff);
        const nextCheckpoints = sortCheckpointsDescending(
          Array.isArray(checkpointsResponse?.checkpoints) ? checkpointsResponse.checkpoints : []
        );

        setDiff(nextDiff);
        setSelection(null);
        setCheckpoints(nextCheckpoints);
        setHasLoaded(true);
        setSelectedCheckpointId((current) => {
          if (current && nextCheckpoints.some((checkpoint) => checkpoint.id === current)) {
            return current;
          }
          return pickLatestCheckpoint(nextCheckpoints)?.id || '';
        });
      } catch (error: unknown) {
        if (!isLiveLoadRequest(token, targetSessionId)) return;
        setLoadError(formatLoadError(error));
      } finally {
        if (isLiveLoadRequest(token, targetSessionId)) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [isLiveLoadRequest]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSequenceRef.current += 1;
      actionGenerationRef.current += 1;
      annotationSequenceRef.current += 1;
      annotationBusyRef.current = false;
      operationKindRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!open) return;

    loadSequenceRef.current += 1;
    actionGenerationRef.current += 1;
    annotationSequenceRef.current += 1;
    annotationBusyRef.current = false;
    operationKindRef.current = null;
    setLoading(true);
    setRefreshing(false);
    setHasLoaded(false);
    setLoadError('');
    setDiff(null);
    setSelection(null);
    setCheckpoints([]);
    setSelectedCheckpointId('');
    setCommitMessage('');
    setCommitError('');
    setCommitSuccess(null);
    setBusyAction(null);
    setRollbackConfirming(false);
    setRollbackError('');
    setRollbackSuccess(null);
    setAnnotations([]);
    setAnnotationsLoading(false);
    setAnnotationsError('');
    setAnnotationsBusy(false);

    if (!sessionId) {
      setLoading(false);
      setLoadError('未选择主会话，无法加载改动与检查点');
      return;
    }

    void loadData(sessionId, 'initial');
    void loadAnnotations(sessionId, 'initial');
    return () => {
      loadSequenceRef.current += 1;
      actionGenerationRef.current += 1;
      annotationSequenceRef.current += 1;
      annotationBusyRef.current = false;
      operationKindRef.current = null;
    };
  }, [loadAnnotations, loadData, open, sessionId]);

  const normalizedDiff = normalizeAgentSessionDiff(diff);
  const hasChanges = diff ? diffHasChanges(diff) : false;
  const nonGit = diff ? isNonGitDiff(diff) : false;
  const selectedCheckpoint =
    checkpoints.find((checkpoint) => checkpoint.id === selectedCheckpointId) || null;
  const isBusy = busyAction !== null;
  const actionsLocked = isBusy || loading || refreshing || rollbackConfirming;
  const refreshLocked = isBusy || loading || refreshing || rollbackConfirming;
  const messageLength = Array.from(commitMessage.trim()).length;
  const rawPatch = typeof diff?.patch === 'string' ? diff.patch : '';
  const hasPatch = rawPatch.trim().length > 0;
  const displayedPatch = hasPatch
    ? truncate(rawPatch, MAX_PATCH_PREVIEW_CHARS)
    : diff
      ? emptyPatchMessage(diff)
      : '';
  const patchIsTruncated = Boolean(
    diff && (diff.truncated || (hasPatch && displayedPatch !== rawPatch))
  );
  const diffSummary =
    normalizedDiff.summary ||
    (normalizedDiff.files.length > 0 ? `共 ${normalizedDiff.files.length} 个文件有改动` : '');

  function beginOperation(kind: BusyAction): number | null {
    if (!mountedRef.current || !openRef.current || operationKindRef.current) return null;
    operationKindRef.current = kind;
    actionGenerationRef.current += 1;
    setBusyAction(kind);
    return actionGenerationRef.current;
  }

  function isActionCurrent(token: number, targetSessionId: string): boolean {
    return (
      mountedRef.current &&
      openRef.current &&
      sessionIdRef.current === targetSessionId &&
      actionGenerationRef.current === token
    );
  }

  function endOperation(token: number): void {
    if (actionGenerationRef.current !== token) return;
    operationKindRef.current = null;
    setBusyAction(null);
  }

  function handleClose(): void {
    if (operationKindRef.current) return;
    loadSequenceRef.current += 1;
    actionGenerationRef.current += 1;
    operationKindRef.current = null;
    onClose();
  }

  function handleRefresh(): void {
    if (!sessionId || refreshLocked) return;
    void loadData(sessionId, 'refresh');
  }

  async function handleCommitSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!sessionId || actionsLocked) return;
    if (!hasChanges) {
      setCommitError(nonGit ? '非 Git 工作区，无法提交' : '没有可提交的改动');
      return;
    }

    const validationError = validateCommitMessage(commitMessage);
    if (validationError) {
      setCommitError(validationError);
      return;
    }

    const targetSessionId = sessionId;
    const message = commitMessage.trim();
    const token = beginOperation('commit');
    if (token === null) return;

    setCommitError('');
    setCommitSuccess(null);
    let succeeded = false;
    let updatedSession: AgentSessionSummary | undefined;

    try {
      const response = await api.commitAgentSession(targetSessionId, { message });
      if (!isActionCurrent(token, targetSessionId)) return;
      if (response?.ok === false) {
        setCommitError(formatCommitError(response));
        return;
      }

      const summary = commitSummary(response?.commit);
      setCommitSuccess({
        ...summary,
        subject: summary.subject || message
      });
      setCommitMessage('');
      setCommitError('');
      updatedSession = response?.session;
      succeeded = true;
    } catch (error: unknown) {
      if (!isActionCurrent(token, targetSessionId)) return;
      setCommitError(formatCommitError(error));
    } finally {
      endOperation(token);
    }

    if (succeeded && isActionCurrent(token, targetSessionId)) {
      onChanged?.();
      if (updatedSession) onSessionUpdated?.(updatedSession);
      void loadData(targetSessionId, 'refresh');
    }
  }

  function openRollbackConfirm(): void {
    if (!selectedCheckpoint || actionsLocked) return;
    setRollbackError('');
    setRollbackConfirming(true);
  }

  function cancelRollback(): void {
    if (operationKindRef.current === 'rollback') return;
    setRollbackError('');
    setRollbackConfirming(false);
  }

  async function confirmRollback(): Promise<void> {
    if (!sessionId || !selectedCheckpoint || isBusy || loading || refreshing) return;
    if (operationKindRef.current) return;

    const targetSessionId = sessionId;
    const checkpointId = selectedCheckpoint.id;
    const token = beginOperation('rollback');
    if (token === null) return;

    setRollbackError('');
    let succeeded = false;
    let updatedSession: AgentSessionSummary | undefined;
    let restoredState: RollbackSuccessState = { tracked: 0, removed: [] };

    try {
      const response = await api.rollbackAgentSession(targetSessionId, {
        checkpointId,
        confirm: true
      });
      if (!isActionCurrent(token, targetSessionId)) return;
      if (response?.ok === false) {
        setRollbackError(formatRollbackError(response));
        return;
      }

      const tracked =
        typeof response?.restored?.tracked === 'number' &&
        Number.isFinite(response.restored.tracked)
          ? Math.max(0, response.restored.tracked)
          : 0;
      const removed = Array.isArray(response?.restored?.removed) ? response.restored.removed : [];
      restoredState = { tracked, removed };
      setRollbackConfirming(false);
      setRollbackError('');
      updatedSession = response?.session;
      succeeded = true;
    } catch (error: unknown) {
      if (!isActionCurrent(token, targetSessionId)) return;
      setRollbackError(formatRollbackError(error));
    } finally {
      endOperation(token);
    }

    if (succeeded && isActionCurrent(token, targetSessionId)) {
      setRollbackSuccess(restoredState);
      onChanged?.();
      if (updatedSession) onSessionUpdated?.(updatedSession);
      void loadData(targetSessionId, 'refresh');
    }
  }

  async function runAnnotationOperation(
    operation: (targetSessionId: string) => Promise<unknown>,
    fallback: string
  ): Promise<void> {
    if (!sessionId || annotationBusyRef.current) return;
    const targetSessionId = sessionId;
    const isLive = (): boolean =>
      mountedRef.current && openRef.current && sessionIdRef.current === targetSessionId;

    annotationBusyRef.current = true;
    setAnnotationsBusy(true);
    setAnnotationsError('');

    try {
      const response = await operation(targetSessionId);
      if (!isLive()) return;
      if (responseFailed(response)) {
        const detail =
          response && typeof response === 'object' && 'error' in response
            ? (response as { error?: unknown }).error
            : '';
        throw new Error(typeof detail === 'string' && detail.trim() ? detail.trim() : fallback);
      }
      await loadAnnotations(targetSessionId, 'refresh');
    } catch (error: unknown) {
      if (!isLive()) return;
      setAnnotationsError(annotationErrorText(error, fallback));
    } finally {
      if (isLive()) {
        annotationBusyRef.current = false;
        setAnnotationsBusy(false);
      }
    }
  }

  function handleAddAnnotation(input: AnnotationDraftInput): Promise<void> {
    return runAnnotationOperation(
      (targetSessionId) => api.createSessionAnnotation(targetSessionId, input),
      '添加批注失败，请重试'
    );
  }

  function handleResolveAnnotation(annotationId: string): Promise<void> {
    return runAnnotationOperation(
      (targetSessionId) => api.resolveSessionAnnotation(targetSessionId, annotationId),
      '标记批注已解决失败，请重试'
    );
  }

  function handleDeleteAnnotation(annotationId: string): Promise<void> {
    return runAnnotationOperation(
      (targetSessionId) => api.deleteSessionAnnotation(targetSessionId, annotationId),
      '删除批注失败，请重试'
    );
  }

  function handleSendAnnotations(): Promise<void> {
    return runAnnotationOperation(
      (targetSessionId) => api.sendSessionAnnotations(targetSessionId),
      '发送批注失败，请重试'
    );
  }

  function handleRetryAnnotations(): void {
    if (!sessionId || annotationsLoading || annotationsBusy) return;
    void loadAnnotations(sessionId, annotations.length === 0 ? 'initial' : 'refresh');
  }

  if (!open) return null;

  const draftAnchor = selection
    ? {
        file: selection.file,
        line: selection.line,
        lineEnd: selection.lineEnd,
        lineContent: selection.lineContent
      }
    : null;

  return (
    <Modal
      open
      onClose={handleClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={closeButtonRef}
      busy={isBusy}
      ariaBusy={loading || isBusy}
      dialogClassName="ao-modal--lg ao-changes-dialog"
      testId="main-session-changes-modal"
    >
      <div className="ao-changes-panel">
        <header className="ao-changes-header">
          <div className="ao-changes-header__copy">
            <span className="ao-changes-eyebrow">主会话改动收口</span>
            <h2 id={titleId}>改动、提交与检查点</h2>
            <p id={descriptionId}>当前会话工作区的未提交改动与已保存检查点。</p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="ao-changes-button is-quiet"
            aria-label="关闭改动收口面板"
            title="关闭改动收口面板"
            disabled={isBusy}
            data-testid="changes-close"
            onClick={handleClose}
          >
            关闭
          </button>
        </header>

        <div className="ao-changes-body">
          {!hasLoaded && !loadError ? (
            <div
              className="ao-changes-loading"
              role="status"
              aria-busy="true"
              data-testid="changes-loading"
            >
              <span className="ao-changes-spinner" aria-hidden="true" />
              <span>正在加载改动与检查点…</span>
            </div>
          ) : null}

          {!hasLoaded && loadError ? (
            <div className="ao-changes-state" role="alert" data-testid="changes-error">
              <div>
                <strong>无法加载改动与检查点</strong>
                <p>{loadError}</p>
                <button
                  type="button"
                  className="ao-changes-button is-primary"
                  disabled={loading || isBusy}
                  aria-busy={loading || undefined}
                  data-testid="changes-retry"
                  onClick={handleRefresh}
                >
                  重试
                </button>
              </div>
            </div>
          ) : null}

          {hasLoaded ? (
            <>
              {refreshing && !loadError ? (
                <div
                  className="ao-changes-loading is-inline"
                  role="status"
                  aria-busy="true"
                  data-testid="changes-loading"
                >
                  <span className="ao-changes-spinner" aria-hidden="true" />
                  <span>正在刷新改动与检查点…</span>
                </div>
              ) : null}

              {loadError ? (
                <div className="ao-changes-banner" role="alert" data-testid="changes-error">
                  <span>{loadError}</span>
                  <button
                    type="button"
                    className="ao-changes-button"
                    disabled={loading || refreshing || isBusy}
                    aria-busy={refreshing || undefined}
                    data-testid="changes-retry"
                    onClick={handleRefresh}
                  >
                    {refreshing ? '重试中…' : '重试'}
                  </button>
                </div>
              ) : null}

              <section
                className="ao-changes-section"
                aria-labelledby={`${baseId}-diff-title`}
                data-testid="changes-diff-section"
              >
                <header className="ao-changes-section__head">
                  <div>
                    <h3 id={`${baseId}-diff-title`}>当前改动</h3>
                    {diffSummary ? <p className="ao-changes-section__hint">{diffSummary}</p> : null}
                  </div>
                  <button
                    type="button"
                    className="ao-changes-button"
                    aria-label="刷新当前改动与检查点"
                    disabled={refreshLocked}
                    aria-busy={refreshing || undefined}
                    data-testid="changes-refresh"
                    onClick={handleRefresh}
                  >
                    {refreshing ? <span className="ao-changes-spinner" aria-hidden="true" /> : null}
                    <span>{refreshing ? '刷新中…' : '刷新'}</span>
                  </button>
                </header>

                {normalizedDiff.stat ? (
                  <pre className="ao-changes-stat" tabIndex={0} data-testid="changes-diff-stat">
                    {normalizedDiff.stat}
                  </pre>
                ) : null}

                {normalizedDiff.files.length === 0 ? (
                  <div className="ao-changes-empty" role="status" data-testid="changes-empty">
                    {diff ? emptyDiffMessage(diff) : '工作区暂无未提交改动'}
                  </div>
                ) : (
                  <ul className="ao-changes-file-list" data-testid="changes-diff-files">
                    {normalizedDiff.files.map((file, index) => (
                      <li
                        className="ao-changes-file"
                        key={`${file.path}-${file.status || 'modified'}-${index}`}
                      >
                        <code className="ao-changes-file__path">{file.path}</code>
                        <span className="ao-changes-file__meta">
                          <span
                            className="ao-changes-file__status"
                            title={file.status ? `原始状态：${file.status}` : undefined}
                          >
                            {formatGitStatus(file.status)}
                          </span>
                          {typeof file.additions === 'number' ? (
                            <span className="ao-changes-file__count is-add">+{file.additions}</span>
                          ) : null}
                          {typeof file.deletions === 'number' ? (
                            <span className="ao-changes-file__count is-del">-{file.deletions}</span>
                          ) : null}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {hasPatch ? (
                  <div className="ao-changes-diff">
                    <DiffViewer
                      diffText={displayedPatch}
                      loading={refreshing}
                      truncated={patchIsTruncated}
                      selection={selection}
                      onSelectionChange={setSelection}
                    />
                  </div>
                ) : (
                  <pre className="ao-changes-patch" tabIndex={0} data-testid="changes-diff-patch">
                    {displayedPatch}
                  </pre>
                )}
                {patchIsTruncated ? (
                  <p className="ao-changes-truncated" role="status">
                    补丁内容较长，当前结果已截断。
                  </p>
                ) : null}
              </section>

              <section
                className="ao-changes-section"
                aria-labelledby={`${baseId}-commit-title`}
                data-testid="changes-commit-section"
              >
                <header className="ao-changes-section__head">
                  <div>
                    <h3 id={`${baseId}-commit-title`}>提交改动</h3>
                  </div>
                </header>

                <form
                  className="ao-changes-form"
                  onSubmit={(event) => void handleCommitSubmit(event)}
                >
                  <label className="ao-changes-field-label" htmlFor={messageId}>
                    提交说明
                  </label>
                  <div className="ao-changes-form__row">
                    <input
                      id={messageId}
                      className="ao-changes-input"
                      type="text"
                      value={commitMessage}
                      placeholder="提交说明（必填）"
                      autoComplete="off"
                      disabled={actionsLocked}
                      aria-invalid={commitError ? true : undefined}
                      aria-describedby={commitError || !hasChanges ? commitHintId : undefined}
                      data-testid="changes-commit-message"
                      onChange={(event) => {
                        setCommitMessage(event.target.value);
                        if (commitError) setCommitError('');
                      }}
                    />
                    <span className="ao-changes-char-count" aria-hidden="true">
                      {messageLength}/{MAX_COMMIT_MESSAGE_CHARS}
                    </span>
                  </div>

                  {commitError ? (
                    <p className="ao-changes-alert" role="alert" data-testid="changes-commit-error">
                      {commitError}
                    </p>
                  ) : null}

                  {!hasChanges ? (
                    <p
                      id={commitHintId}
                      className="ao-changes-hint"
                      data-testid="changes-commit-hint"
                    >
                      {nonGit ? '非 Git 工作区，无法提交。' : '工作区暂无可提交改动。'}
                    </p>
                  ) : rollbackConfirming ? (
                    <p id={commitHintId} className="ao-changes-hint">
                      请先完成或取消回滚确认。
                    </p>
                  ) : null}

                  <div className="ao-changes-actions">
                    <button
                      type="submit"
                      className="ao-changes-button is-primary"
                      disabled={actionsLocked || !hasChanges}
                      aria-busy={busyAction === 'commit' || undefined}
                      data-testid="changes-commit-submit"
                    >
                      {busyAction === 'commit' ? (
                        <span className="ao-changes-spinner" aria-hidden="true" />
                      ) : null}
                      <span>{busyAction === 'commit' ? '提交中…' : '提交改动'}</span>
                    </button>
                  </div>

                  {commitSuccess ? (
                    <div
                      className="ao-changes-success"
                      role="status"
                      data-testid="changes-commit-success"
                    >
                      <strong>提交成功</strong>
                      <p>
                        <code>{commitSuccess.shortHash}</code> ·{' '}
                        {commitSuccess.subject || '已创建提交'}
                      </p>
                      <p>共提交 {commitSuccess.fileCount} 个文件</p>
                    </div>
                  ) : null}
                </form>
              </section>

              <section
                className="ao-changes-section"
                aria-labelledby={`${baseId}-checkpoints-title`}
                data-testid="changes-checkpoints-section"
              >
                <header className="ao-changes-section__head">
                  <div>
                    <h3 id={`${baseId}-checkpoints-title`}>检查点与回滚</h3>
                  </div>
                </header>

                {checkpoints.length === 0 ? (
                  <p
                    className="ao-changes-checkpoints-empty"
                    role="status"
                    data-testid="changes-checkpoints-empty"
                  >
                    暂无可回滚检查点
                  </p>
                ) : (
                  <div
                    className="ao-changes-checkpoints"
                    role="radiogroup"
                    aria-label="检查点列表"
                    data-testid="changes-checkpoints-list"
                  >
                    {checkpoints.map((checkpoint) => {
                      const selected = checkpoint.id === selectedCheckpointId;
                      const untrackedCount = Array.isArray(checkpoint.untracked)
                        ? checkpoint.untracked.length
                        : 0;
                      const summary = summarizeCheckpoint(checkpoint);
                      return (
                        <label
                          className={`ao-changes-checkpoint${selected ? ' is-selected' : ''}`}
                          key={checkpoint.id}
                          data-testid={`changes-checkpoint-${checkpoint.id}`}
                        >
                          <input
                            type="radio"
                            name={radioGroupName}
                            value={checkpoint.id}
                            checked={selected}
                            disabled={actionsLocked}
                            onChange={() => setSelectedCheckpointId(checkpoint.id)}
                          />
                          <span className="ao-changes-checkpoint__body">
                            <span className="ao-changes-checkpoint__title">
                              {truncate(summary, 160)}
                            </span>
                            <span className="ao-changes-checkpoint__meta">
                              <time dateTime={checkpoint.createdAt}>
                                {formatCheckpointTime(checkpoint.createdAt)}
                              </time>
                              <span
                                className={`ao-changes-badge${
                                  checkpoint.hasChanges ? ' is-changed' : ''
                                }`}
                              >
                                {checkpoint.hasChanges ? '含改动' : '无改动'}
                              </span>
                              <span>未跟踪 {untrackedCount} 个</span>
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}

                {rollbackSuccess ? (
                  <div
                    className="ao-changes-success"
                    role="status"
                    data-testid="changes-rollback-success"
                  >
                    <strong>回滚完成</strong>
                    <p>已恢复 {rollbackSuccess.tracked} 个已跟踪文件</p>
                    {rollbackSuccess.removed.length > 0 ? (
                      <>
                        <p>已移除 {rollbackSuccess.removed.length} 个检查点后新建的未跟踪文件：</p>
                        <ul className="ao-changes-removed-list">
                          {rollbackSuccess.removed.map((file, index) => (
                            <li key={`${file}-${index}`}>
                              <code>{file}</code>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : (
                      <p>未移除未跟踪文件</p>
                    )}
                  </div>
                ) : null}

                <div className="ao-changes-actions">
                  <button
                    type="button"
                    className="ao-changes-button is-danger"
                    disabled={!selectedCheckpoint || actionsLocked || !hasLoaded}
                    aria-expanded={rollbackConfirming}
                    aria-controls={rollbackConfirming ? rollbackConfirmId : undefined}
                    data-testid="changes-rollback-open"
                    onClick={openRollbackConfirm}
                  >
                    回滚到所选检查点
                  </button>
                </div>

                {rollbackConfirming && selectedCheckpoint ? (
                  <div
                    id={rollbackConfirmId}
                    className="ao-changes-confirm"
                    role="group"
                    aria-labelledby={`${baseId}-rollback-confirm-title`}
                    aria-describedby={rollbackWarningId}
                    data-testid="changes-rollback-confirm"
                  >
                    <strong
                      id={`${baseId}-rollback-confirm-title`}
                      className="ao-changes-confirm__title"
                    >
                      确认回滚到所选检查点
                    </strong>
                    <p id={rollbackWarningId}>
                      将把已跟踪文件恢复到该检查点状态，并移除检查点之后新建的未跟踪文件；未提交改动可能丢失
                    </p>
                    <p className="ao-changes-confirm__target">
                      目标：{truncate(summarizeCheckpoint(selectedCheckpoint), 160)} ·{' '}
                      {formatCheckpointTime(selectedCheckpoint.createdAt)}
                    </p>

                    {rollbackError ? (
                      <p
                        className="ao-changes-alert"
                        role="alert"
                        data-testid="changes-rollback-error"
                      >
                        {rollbackError}
                      </p>
                    ) : null}

                    <div className="ao-changes-actions">
                      <button
                        type="button"
                        className="ao-changes-button"
                        disabled={busyAction === 'rollback'}
                        data-testid="changes-rollback-cancel"
                        onClick={cancelRollback}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="ao-changes-button is-danger"
                        disabled={isBusy || loading || refreshing}
                        aria-busy={busyAction === 'rollback' || undefined}
                        data-testid="changes-rollback-submit"
                        onClick={() => void confirmRollback()}
                      >
                        {busyAction === 'rollback' ? (
                          <span className="ao-changes-spinner" aria-hidden="true" />
                        ) : null}
                        <span>{busyAction === 'rollback' ? '回滚中…' : '确认回滚'}</span>
                      </button>
                    </div>
                  </div>
                ) : null}
              </section>

              <div className="ao-changes-annotations">
                <SessionAnnotations
                  annotations={annotations}
                  loading={annotationsLoading}
                  error={annotationsError}
                  busy={annotationsBusy}
                  draftAnchor={draftAnchor}
                  onAdd={handleAddAnnotation}
                  onResolve={handleResolveAnnotation}
                  onDelete={handleDeleteAnnotation}
                  onSend={handleSendAnnotations}
                  onRetry={handleRetryAnnotations}
                />
              </div>
            </>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
