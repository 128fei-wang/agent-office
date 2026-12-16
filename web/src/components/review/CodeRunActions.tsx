import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import type { CodeRunDetail, CreatePrResult } from '../../api/types';
import { statusLabel } from '../../utils/format';
import { Modal } from '../modal/Modal';
import { CreatePrDialog } from './CreatePrDialog';
import { codeRunErrorMessage, safeHttpUrl } from './codeRunErrors';
import { PrWatchPanel } from './PrWatchPanel';
import './review.css';

export interface CodeRunActionsProps {
  codeRunId: string;
  runId?: string;
  refreshKey?: number;
  onChanged?: (run?: CodeRunDetail) => void;
  onOpenPush?: () => void;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isFolderRun(run: CodeRunDetail): boolean {
  return (
    run.projectMode === 'folder' || run.worktreeMode === 'folder' || run.worktreeState === 'folder'
  );
}

function shortSha(value: string): string {
  return value ? value.slice(0, 7) : '';
}

function clipTitle(value: string): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= 160) return normalized;
  return `${normalized.slice(0, 159)}…`;
}

function stageHint(run: CodeRunDetail): string {
  const committed = !!asText(run.committedAt);
  const pushed = !!asText(run.pushedAt);
  if (asText(run.prUrl)) return 'PR 已创建';
  if (committed && pushed) return '已推送，可创建 PR';
  if (committed) return '已提交，待推送';
  if (isFolderRun(run)) return '文件夹项目，不支持 Git 提交/推送/PR';
  const status = asText(run.status).toLowerCase();
  if (status === 'waiting_approval') return '待审核提交';
  if (status === 'starting' || status === 'queued' || status === 'running') {
    return '运行中，尚不可提交';
  }
  if (status === 'failed') return '运行失败，暂无待提交内容';
  if (status === 'stopped') return '已停止';
  if (pushed) return '已推送，但缺少提交记录';
  return '等待可提交状态';
}

export function CodeRunActions({
  codeRunId,
  runId = '',
  refreshKey = 0,
  onChanged,
  onOpenPush
}: CodeRunActionsProps) {
  const [run, setRun] = useState<CodeRunDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [commitOpen, setCommitOpen] = useState(false);
  const [commitBusy, setCommitBusy] = useState(false);
  const [commitError, setCommitError] = useState('');
  const [commitResult, setCommitResult] = useState<{ mergeCommit: string } | null>(null);
  const [prOpen, setPrOpen] = useState(false);

  const mountedRef = useRef(true);
  const runRef = useRef<CodeRunDetail | null>(null);
  const onChangedRef = useRef(onChanged);
  const loadTokenRef = useRef(0);
  const commitTokenRef = useRef(0);
  const commitBusyRef = useRef(false);
  const cancelCommitRef = useRef<HTMLButtonElement | null>(null);
  const lastRefreshKeyRef = useRef(refreshKey);

  runRef.current = run;
  onChangedRef.current = onChanged;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadTokenRef.current += 1;
      commitTokenRef.current += 1;
      commitBusyRef.current = false;
    };
  }, []);

  const loadDetail = useCallback(async (): Promise<void> => {
    const token = loadTokenRef.current + 1;
    loadTokenRef.current = token;
    setLoading(true);
    setLoadError('');

    // 兼容隔离测试只 mock 所需 API 的场景；生产客户端始终提供该方法。
    const fetcher = api.getCodeRunDetail as typeof api.getCodeRunDetail | undefined;
    if (typeof fetcher !== 'function') {
      if (mountedRef.current && loadTokenRef.current === token) setLoading(false);
      return;
    }

    try {
      const data = await fetcher(codeRunId);
      if (!mountedRef.current || loadTokenRef.current !== token) return;
      const incoming = data && data.run;
      if (!incoming || typeof incoming !== 'object') {
        throw new Error('服务端未返回运行详情');
      }
      setRun(incoming);
    } catch (err) {
      if (!mountedRef.current || loadTokenRef.current !== token) return;
      setLoadError(codeRunErrorMessage(err));
    } finally {
      if (mountedRef.current && loadTokenRef.current === token) setLoading(false);
    }
  }, [codeRunId]);

  useEffect(() => {
    loadTokenRef.current += 1;
    commitTokenRef.current += 1;
    commitBusyRef.current = false;
    setRun(null);
    setLoadError('');
    setCommitOpen(false);
    setCommitBusy(false);
    setCommitError('');
    setCommitResult(null);
    setPrOpen(false);
    void loadDetail();

    return () => {
      loadTokenRef.current += 1;
      commitTokenRef.current += 1;
      commitBusyRef.current = false;
    };
  }, [codeRunId, loadDetail]);

  useEffect(() => {
    if (lastRefreshKeyRef.current === refreshKey) return;
    lastRefreshKeyRef.current = refreshKey;
    void loadDetail();
  }, [loadDetail, refreshKey]);

  function openCommit(): void {
    if (commitBusyRef.current) return;
    setCommitError('');
    setCommitResult(null);
    setCommitOpen(true);
  }

  function closeCommit(): void {
    if (commitBusyRef.current) return;
    setCommitOpen(false);
  }

  async function confirmCommit(): Promise<void> {
    if (commitBusyRef.current || commitResult) return;
    if (!codeRunId) {
      setCommitError('缺少 codeRunId，无法提交');
      return;
    }

    commitBusyRef.current = true;
    setCommitBusy(true);
    setCommitError('');
    const token = commitTokenRef.current + 1;
    commitTokenRef.current = token;

    try {
      const data = await api.commitRun(codeRunId);
      if (!mountedRef.current || commitTokenRef.current !== token) return;
      const payload = asRecord(data);
      if (payload.ok === false) {
        const failure = Object.assign(new Error(asText(payload.error) || '服务端未确认提交成功'), {
          code: asText(payload.code),
          status: 409
        });
        throw failure;
      }
      const returnedRun =
        payload.run && typeof payload.run === 'object' ? (payload.run as CodeRunDetail) : null;
      const mergeCommit = asText(payload.mergeCommit) || asText(returnedRun?.mergeCommit) || '';
      const currentRun = runRef.current;
      const nextRun = returnedRun
        ? { ...(currentRun || {}), ...returnedRun, ...(mergeCommit ? { mergeCommit } : {}) }
        : currentRun
          ? { ...currentRun, ...(mergeCommit ? { mergeCommit } : {}) }
          : null;

      if (nextRun) {
        const normalizedRun = nextRun as CodeRunDetail;
        setRun((previous) => ({ ...(previous || {}), ...normalizedRun }) as CodeRunDetail);
        onChangedRef.current?.(normalizedRun);
      } else {
        onChangedRef.current?.(undefined);
      }
      setCommitResult({ mergeCommit });
      void loadDetail();
    } catch (err) {
      if (!mountedRef.current || commitTokenRef.current !== token) return;
      setCommitError(codeRunErrorMessage(err));
    } finally {
      if (token === commitTokenRef.current) {
        commitBusyRef.current = false;
        setCommitBusy(false);
      }
    }
  }

  function handlePrCreated(result: CreatePrResult): void {
    const returnedRun =
      result.run && typeof result.run === 'object' ? (result.run as CodeRunDetail) : null;
    const url = asText(result.url) || asText(returnedRun?.prUrl);
    const currentRun = runRef.current;
    const mergedRun = currentRun
      ? { ...currentRun, ...(returnedRun || {}) }
      : returnedRun
        ? { ...returnedRun }
        : null;
    const nextRun = mergedRun
      ? ({ ...mergedRun, ...(url ? { prUrl: url } : {}) } as CodeRunDetail)
      : url
        ? ({ id: codeRunId, prUrl: url } as CodeRunDetail)
        : null;

    if (nextRun) {
      const normalizedRun = nextRun as CodeRunDetail;
      setRun((previous) => ({ ...(previous || {}), ...normalizedRun }) as CodeRunDetail);
      onChangedRef.current?.(normalizedRun);
    } else {
      onChangedRef.current?.(undefined);
    }
    void loadDetail();
  }

  const isFolder = run ? isFolderRun(run) : false;
  const hasPrUrl = !!asText(run?.prUrl);
  const committed = !!asText(run?.committedAt);
  const pushed = !!asText(run?.pushedAt);
  const canCommit =
    !!run && run.status === 'waiting_approval' && !committed && !pushed && !hasPrUrl && !isFolder;
  const canPush = !!run && committed && !pushed && !hasPrUrl && !isFolder;
  const canCreatePr = !!run && committed && pushed && !hasPrUrl && !isFolder;
  const prUrl = asText(run?.prUrl);
  const safePrUrl = safeHttpUrl(prUrl);
  const defaultPrTitle = run ? clipTitle(asText(run.prompt) || asText(run.branch)) : '';

  return (
    <div className="ao-run-actions" data-testid="code-run-actions">
      <div className="ao-run-actions__status-row">
        <div
          className="ao-run-actions__status"
          data-testid="code-run-status"
          role="status"
          aria-live="polite"
        >
          {loading && !run ? (
            <>
              <span className="ao-spinner" aria-hidden="true" />
              <span>正在加载运行状态…</span>
            </>
          ) : run ? (
            <>
              <span className="ao-badge">{statusLabel(run.status)}</span>
              <span className="ao-run-actions__hint">{stageHint(run)}</span>
              {loading ? <span className="ao-run-actions__refreshing">正在刷新…</span> : null}
            </>
          ) : loadError ? (
            <span>运行状态加载失败</span>
          ) : (
            <span>运行状态暂不可用</span>
          )}
        </div>
        <button
          type="button"
          className="ao-btn ao-btn--small ao-btn--ghost"
          onClick={() => void loadDetail()}
          disabled={loading}
          aria-busy={loading || undefined}
          title="刷新运行状态"
          data-testid="code-run-refresh"
        >
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      {loadError ? (
        <div className="ao-inline-alert" role="alert" data-testid="code-run-load-error">
          <span>{loadError}</span>
          <button type="button" className="ao-btn ao-btn--small" onClick={() => void loadDetail()}>
            重试
          </button>
        </div>
      ) : null}

      {run ? (
        <>
          <div className="ao-run-actions__controls">
            {canCommit ? (
              <button
                type="button"
                className="ao-btn ao-btn--small ao-btn--primary"
                onClick={openCommit}
                disabled={loading}
                data-testid="code-run-commit"
              >
                审核通过并提交
              </button>
            ) : null}

            {canPush ? (
              <button
                type="button"
                className="ao-btn ao-btn--small ao-btn--primary"
                onClick={onOpenPush}
                disabled={loading || !onOpenPush}
                title={onOpenPush ? undefined : '当前无法打开推送确认'}
                data-testid="code-run-push"
              >
                Push…
              </button>
            ) : null}

            {canCreatePr ? (
              <button
                type="button"
                className="ao-btn ao-btn--small ao-btn--primary"
                onClick={() => setPrOpen(true)}
                disabled={loading}
                data-testid="code-run-open-pr"
              >
                创建 PR…
              </button>
            ) : null}

            {hasPrUrl && safePrUrl ? (
              <a
                className="ao-run-actions__pr-link"
                href={safePrUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={safePrUrl}
                data-testid="code-run-pr-link"
              >
                <span>在 GitHub 查看 PR</span>
                <code>{safePrUrl}</code>
              </a>
            ) : null}

            {hasPrUrl && !safePrUrl ? (
              <span
                className="ao-run-actions__invalid-link"
                data-testid="code-run-pr-invalid"
                title={prUrl}
              >
                PR 已创建，但链接不是安全的 http(s) 地址：{prUrl}
              </span>
            ) : null}
          </div>
          {hasPrUrl && safePrUrl ? (
            <PrWatchPanel runId={runId} codeRunId={codeRunId} prUrl={safePrUrl} />
          ) : null}
        </>
      ) : null}

      {commitOpen ? (
        <Modal
          open
          onClose={closeCommit}
          labelledBy="ao-commit-confirm-title"
          describedBy="ao-commit-confirm-description"
          initialFocusRef={cancelCommitRef}
          busy={commitBusy}
          overlayClassName="ao-modal-backdrop"
          dialogClassName="ao-run-modal ao-modal--sm"
          overlayTestId="code-run-commit-backdrop"
          testId="code-run-commit-modal"
        >
          <header className="ao-run-modal__head">
            <strong id="ao-commit-confirm-title">确认提交审核结果</strong>
            <button
              type="button"
              className="ao-icon-btn"
              aria-label="关闭提交确认"
              title="关闭提交确认"
              onClick={closeCommit}
              disabled={commitBusy}
            >
              ×
            </button>
          </header>

          <p id="ao-commit-confirm-description" className="ao-run-modal__copy">
            将校验审批绑定，并把已审核的 diff 提交/合并到当前分支。此操作不会推送到远端。
          </p>

          <dl className="ao-run-modal__target">
            <div>
              <dt>分支</dt>
              <dd>
                <code>{asText(run?.branch) || '当前分支（由服务端解析）'}</code>
              </dd>
            </div>
            <div>
              <dt>合并目标</dt>
              <dd>
                <code>{asText(run?.baseBranch) || '由服务端解析'}</code>
              </dd>
            </div>
          </dl>

          {commitError ? (
            <p className="ao-inline-alert" role="alert" data-testid="code-run-action-error">
              {commitError}
            </p>
          ) : null}

          {commitResult ? (
            <div
              className="ao-run-modal__success"
              role="status"
              data-testid="code-run-commit-result"
            >
              <strong>提交成功</strong>
              {commitResult.mergeCommit ? (
                <span>
                  mergeCommit：
                  <code title={commitResult.mergeCommit}>{shortSha(commitResult.mergeCommit)}</code>
                </span>
              ) : (
                <span>服务端已确认提交</span>
              )}
            </div>
          ) : null}

          <footer className="ao-run-modal__actions">
            <button
              ref={cancelCommitRef}
              type="button"
              className="ao-btn ao-btn--secondary"
              onClick={closeCommit}
              disabled={commitBusy}
              data-testid="code-run-commit-cancel"
            >
              {commitResult ? '关闭' : '取消'}
            </button>
            <button
              type="button"
              className="ao-btn ao-btn--primary"
              onClick={() => void confirmCommit()}
              disabled={commitBusy || !!commitResult}
              aria-busy={commitBusy || undefined}
              data-testid="code-run-commit-confirm"
            >
              {commitResult ? '已提交' : commitBusy ? '提交中…' : '确认提交'}
            </button>
          </footer>
        </Modal>
      ) : null}

      <CreatePrDialog
        open={prOpen}
        codeRunId={codeRunId}
        branch={asText(run?.branch)}
        defaultTitle={defaultPrTitle}
        onClose={() => setPrOpen(false)}
        onCreated={handlePrCreated}
      />
    </div>
  );
}
