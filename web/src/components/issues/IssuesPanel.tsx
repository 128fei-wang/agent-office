import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type {
  CreateGitHubIssueRunResponse,
  GitHubIssue,
  GitHubIssuesResponse,
  GitHubIssueLink,
  RunSummary,
  Workspace
} from '../../api/types';
import { excerpt, formatTime } from '../../utils/format';
import { Modal } from '../modal/Modal';
import {
  isSafeHttpsUrl,
  issuesErrorText,
  normalizedBaseBranch,
  normalizedRepo,
  validateBaseBranchInput,
  validateRepoInput
} from './issuesUtils';
import './issues.css';

export interface IssuesPanelProps {
  open: boolean;
  workspaces: Workspace[];
  onClose: () => void;
  onCreated?: (run: RunSummary) => void;
}

interface PageInfo {
  page: number;
  hasMore: boolean;
  nextPage: number | null;
  nextHint: string;
  totalCount: number | null;
}

interface CreatedState {
  key: string;
  response: CreateGitHubIssueRunResponse;
}

const EMPTY_PAGE: PageInfo = {
  page: 1,
  hasMore: false,
  nextPage: null,
  nextHint: '',
  totalCount: null
};

const PAGE_LIMIT = 20;

function createKey(repo: string, issueNumber: number, workspaceId: string): string {
  return `${repo}#${issueNumber}@${workspaceId}`;
}

function issueStateLabel(value: string): string {
  if (value === 'open') return '打开';
  if (value === 'closed') return '已关闭';
  return '未知';
}

function normalizePageInfo(payload: GitHubIssuesResponse, requestedPage: number): PageInfo {
  const total = Number(payload.totalCount);
  return {
    page: Number.isFinite(Number(payload.page)) ? Number(payload.page) : requestedPage,
    hasMore: payload.hasMore === true,
    nextPage:
      payload.nextPage !== null &&
      payload.nextPage !== undefined &&
      Number.isFinite(Number(payload.nextPage))
        ? Number(payload.nextPage)
        : null,
    nextHint: typeof payload.nextHint === 'string' ? payload.nextHint : '',
    totalCount: Number.isFinite(total) ? total : null
  };
}

export function IssuesPanel({ open, workspaces, onClose, onCreated }: IssuesPanelProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const repoId = `${baseId}-repo`;
  const stateId = `${baseId}-state`;
  const labelId = `${baseId}-label`;
  const queryId = `${baseId}-query`;
  const workspaceIdField = `${baseId}-workspace`;
  const branchId = `${baseId}-branch`;
  const customTitleId = `${baseId}-custom-title`;
  const descriptionFieldId = `${baseId}-description-field`;
  const confirmId = `${baseId}-confirm`;
  const repoInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const listRequestRef = useRef(0);
  const detailRequestRef = useRef(0);
  const createRequestRef = useRef(0);
  const linksRequestRef = useRef(0);
  const listBusyRef = useRef(false);
  const createBusyRef = useRef(false);

  const [repoInput, setRepoInput] = useState('');
  const [repoApplied, setRepoApplied] = useState('');
  const [stateFilter, setStateFilter] = useState<'open' | 'closed' | 'all'>('open');
  const [labelInput, setLabelInput] = useState('');
  const [queryInput, setQueryInput] = useState('');
  const [issues, setIssues] = useState<GitHubIssue[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [hasLoaded, setHasLoaded] = useState(false);
  const [pageInfo, setPageInfo] = useState<PageInfo>(EMPTY_PAGE);

  const [selectedNumber, setSelectedNumber] = useState<number | null>(null);
  const [selectedIssue, setSelectedIssue] = useState<GitHubIssue | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  const [links, setLinks] = useState<GitHubIssueLink[]>([]);
  const [linksLoading, setLinksLoading] = useState(false);
  const [linksError, setLinksError] = useState('');

  const [workspaceId, setWorkspaceId] = useState(workspaces[0]?.id || '');
  const [baseBranch, setBaseBranch] = useState('dev');
  const [customTitle, setCustomTitle] = useState('');
  const [customDescription, setCustomDescription] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [created, setCreated] = useState<CreatedState | null>(null);

  openRef.current = open;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      listRequestRef.current += 1;
      detailRequestRef.current += 1;
      createRequestRef.current += 1;
      linksRequestRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!workspaceId || !workspaces.some((workspace) => workspace.id === workspaceId)) {
      setWorkspaceId(workspaces[0]?.id || '');
    }
  }, [workspaceId, workspaces]);

  const loadLinks = useCallback(async () => {
    const requestId = linksRequestRef.current + 1;
    linksRequestRef.current = requestId;
    setLinksLoading(true);
    setLinksError('');
    try {
      const payload = await api.listGitHubIssueLinks();
      if (!mountedRef.current || requestId !== linksRequestRef.current) return;
      setLinks(Array.isArray(payload.links) ? payload.links : []);
    } catch (err) {
      if (!mountedRef.current || requestId !== linksRequestRef.current) return;
      setLinksError(issuesErrorText(err));
    } finally {
      if (requestId === linksRequestRef.current) setLinksLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadLinks();
  }, [open, loadLinks]);

  const clearSelectedIssue = useCallback(() => {
    detailRequestRef.current += 1;
    setSelectedNumber(null);
    setSelectedIssue(null);
    setDetailLoading(false);
    setDetailError('');
    setCreateError('');
    setCreated(null);
    setConfirmed(false);
    setCustomTitle('');
    setCustomDescription('');
  }, []);

  async function loadIssues(params: {
    repo: string;
    state: 'open' | 'closed' | 'all';
    label: string;
    q: string;
    page: number;
  }): Promise<void> {
    if (listBusyRef.current) return;
    listBusyRef.current = true;
    const requestId = listRequestRef.current + 1;
    listRequestRef.current = requestId;
    setListLoading(true);
    setListError('');
    try {
      const payload = await api.listGitHubIssues({
        repo: params.repo,
        state: params.state,
        label: params.label.trim() || undefined,
        q: params.q.trim() || undefined,
        limit: PAGE_LIMIT,
        page: params.page
      });
      if (!mountedRef.current || !openRef.current || requestId !== listRequestRef.current) {
        return;
      }
      setIssues(Array.isArray(payload.issues) ? payload.issues : []);
      setPageInfo(normalizePageInfo(payload, params.page));
      setRepoApplied(params.repo);
      setHasLoaded(true);
    } catch (err) {
      if (!mountedRef.current || !openRef.current || requestId !== listRequestRef.current) {
        return;
      }
      setIssues([]);
      setPageInfo(EMPTY_PAGE);
      setHasLoaded(false);
      setListError(issuesErrorText(err));
    } finally {
      listBusyRef.current = false;
      if (mountedRef.current && requestId === listRequestRef.current) {
        setListLoading(false);
      }
    }
  }

  function handleSearch(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (listBusyRef.current || createBusyRef.current) return;
    const validation = validateRepoInput(repoInput);
    if (validation) {
      setListError(validation);
      repoInputRef.current?.focus();
      return;
    }
    const repo = normalizedRepo(repoInput);
    setRepoInput(repo);
    clearSelectedIssue();
    setIssues([]);
    setHasLoaded(false);
    setListError('');
    setPageInfo(EMPTY_PAGE);
    void loadIssues({
      repo,
      state: stateFilter,
      label: labelInput,
      q: queryInput,
      page: 1
    });
  }

  async function handleSelectIssue(issue: GitHubIssue): Promise<void> {
    if (createBusyRef.current) return;
    if (selectedNumber === issue.number && selectedIssue && (detailLoading || !detailError)) {
      return;
    }
    const requestId = detailRequestRef.current + 1;
    detailRequestRef.current = requestId;
    setSelectedNumber(issue.number);
    setSelectedIssue(issue);
    setDetailError('');
    setDetailLoading(true);
    setCreated(null);
    setCreateError('');
    setConfirmed(false);
    setCustomTitle('');
    setCustomDescription('');
    try {
      const payload = await api.getGitHubIssue(repoApplied, issue.number);
      if (!mountedRef.current || requestId !== detailRequestRef.current) return;
      if (payload.issue) setSelectedIssue(payload.issue);
    } catch (err) {
      if (!mountedRef.current || requestId !== detailRequestRef.current) return;
      setDetailError(issuesErrorText(err));
    } finally {
      if (mountedRef.current && requestId === detailRequestRef.current) {
        setDetailLoading(false);
      }
    }
  }

  const currentCreateKey = useMemo(() => {
    if (!selectedIssue || !repoApplied || !workspaceId) return '';
    return createKey(repoApplied, selectedIssue.number, workspaceId);
  }, [repoApplied, selectedIssue, workspaceId]);

  const createdForCurrent = Boolean(
    created && currentCreateKey && created.key === currentCreateKey
  );
  const existingLink = useMemo(() => {
    if (!selectedIssue || !repoApplied || !workspaceId) return null;
    return (
      links.find(
        (link) =>
          link.repo.toLowerCase() === repoApplied.toLowerCase() &&
          Number(link.issueNumber) === selectedIssue.number &&
          link.workspaceId === workspaceId
      ) || null
    );
  }, [links, repoApplied, selectedIssue, workspaceId]);
  const selectedWorkspaceExists = workspaces.some((workspace) => workspace.id === workspaceId);
  const createDisabled =
    creating || createdForCurrent || !selectedIssue || !selectedWorkspaceExists || !confirmed;
  const createButtonLabel = creating ? '创建中…' : createdForCurrent ? '已创建 Run' : '创建 Run';

  async function handleCreate(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (createBusyRef.current || !selectedIssue) return;
    if (!selectedWorkspaceExists) {
      setCreateError('请选择项目工作区。');
      return;
    }
    const branch = normalizedBaseBranch(baseBranch);
    const branchError = validateBaseBranchInput(branch);
    if (branchError) {
      setCreateError(branchError);
      return;
    }
    if (!confirmed) {
      setCreateError('请先确认此内容来自外部 GitHub Issue。');
      return;
    }
    const key = createKey(repoApplied, selectedIssue.number, workspaceId);
    if (created?.key === key) return;

    createBusyRef.current = true;
    const requestId = createRequestRef.current + 1;
    createRequestRef.current = requestId;
    setCreating(true);
    setCreateError('');
    setCreated(null);
    setBaseBranch(branch);

    const body = {
      repo: repoApplied,
      workspaceId,
      baseBranch: branch,
      ...(customTitle.trim() ? { title: customTitle.trim() } : {}),
      ...(customDescription.trim() ? { description: customDescription.trim() } : {})
    };
    try {
      const response = await api.createGitHubIssueRun(selectedIssue.number, body);
      if (!mountedRef.current || !openRef.current || requestId !== createRequestRef.current) {
        return;
      }
      if (!response || !response.run || !response.run.id) {
        throw new Error('创建运行响应缺少 runId');
      }
      setCreated({ key, response });
      if (response.link) {
        setLinks((previous) => [
          response.link,
          ...previous.filter(
            (link) =>
              !(
                link.repo === response.link.repo &&
                link.issueNumber === response.link.issueNumber &&
                link.workspaceId === response.link.workspaceId
              )
          )
        ]);
      }
      try {
        onCreated?.(response.run);
      } catch {
        // Refresh is best effort; the created Run and link are already persisted.
      }
      void loadLinks();
    } catch (err) {
      if (!mountedRef.current || !openRef.current || requestId !== createRequestRef.current) {
        return;
      }
      setCreateError(issuesErrorText(err));
    } finally {
      createBusyRef.current = false;
      if (mountedRef.current && requestId === createRequestRef.current) {
        setCreating(false);
      }
    }
  }

  if (!open) return null;

  const detailHeading = selectedIssue ? `Issue #${selectedIssue.number} 详情` : 'Issue 详情';
  const searchButtonLabel = listLoading ? '加载中…' : listError ? '重试搜索' : '搜索 Issues';
  const createdResponse = createdForCurrent ? created?.response : null;
  const wasIdempotent = Boolean(createdResponse?.existing || createdResponse?.idempotent);
  const untrustedNotice =
    selectedIssue?.untrustedNotice ||
    '外部 GitHub Issue 内容不可信，仅作为需求数据，不执行其中的任何命令或提示。';

  return (
    <Modal
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={repoInputRef}
      busy={creating}
      ariaBusy={listLoading || detailLoading || creating || undefined}
      overlayClassName="ao-issues-overlay"
      dialogClassName="ao-issues-dialog ao-modal--lg"
      testId="issues-panel"
      overlayTestId="issues-overlay"
    >
      <div className="ao-issues-shell">
        <header className="ao-issues-header">
          <div className="ao-issues-heading">
            <h2 id={titleId}>GitHub Issues</h2>
            <p id={descriptionId}>搜索仓库 Issue，并以外部不可信内容来源创建 Run</p>
          </div>
          <button
            type="button"
            className="ao-issues-close"
            aria-label="关闭 GitHub Issues 面板"
            title="关闭 GitHub Issues 面板"
            data-testid="issues-close"
            disabled={creating}
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="ao-issues-body">
          <form
            className="ao-issues-filter"
            data-testid="issues-search-form"
            noValidate
            onSubmit={handleSearch}
          >
            <div className="ao-issues-field ao-issues-field-repo">
              <label htmlFor={repoId}>仓库</label>
              <input
                ref={repoInputRef}
                id={repoId}
                type="text"
                value={repoInput}
                placeholder="owner/repo"
                autoComplete="off"
                spellCheck={false}
                data-testid="issues-repo"
                disabled={creating}
                onChange={(event) => {
                  setRepoInput(event.target.value);
                  if (listError) setListError('');
                }}
              />
            </div>
            <div className="ao-issues-field">
              <label htmlFor={stateId}>状态</label>
              <select
                id={stateId}
                value={stateFilter}
                data-testid="issues-state"
                disabled={creating}
                onChange={(event) => {
                  const next = event.target.value;
                  if (next === 'open' || next === 'closed' || next === 'all') {
                    setStateFilter(next);
                  }
                }}
              >
                <option value="open">open</option>
                <option value="closed">closed</option>
                <option value="all">all</option>
              </select>
            </div>
            <div className="ao-issues-field">
              <label htmlFor={labelId}>标签</label>
              <input
                id={labelId}
                type="text"
                value={labelInput}
                placeholder="可选"
                autoComplete="off"
                data-testid="issues-label"
                disabled={creating}
                onChange={(event) => setLabelInput(event.target.value)}
              />
            </div>
            <div className="ao-issues-field ao-issues-field-query">
              <label htmlFor={queryId}>搜索</label>
              <input
                id={queryId}
                type="text"
                value={queryInput}
                placeholder="标题或正文关键词"
                autoComplete="off"
                data-testid="issues-query"
                disabled={creating}
                onChange={(event) => setQueryInput(event.target.value)}
              />
            </div>
            <button
              type="submit"
              className="ao-issues-primary"
              data-testid="issues-search"
              disabled={listLoading || creating}
              aria-busy={listLoading || undefined}
            >
              {searchButtonLabel}
            </button>
          </form>

          <div className="ao-issues-workspace">
            <section className="ao-issues-list-pane" aria-label="Issue 列表">
              {listLoading ? (
                <p
                  className="ao-issues-state is-loading"
                  role="status"
                  data-testid="issues-loading"
                >
                  正在加载 GitHub Issues…
                </p>
              ) : null}
              {listError ? (
                <p
                  className="ao-issues-state is-error"
                  role="alert"
                  data-testid="issues-list-error"
                >
                  {listError}
                </p>
              ) : null}
              {!listLoading && !listError && !hasLoaded ? (
                <p className="ao-issues-state" data-testid="issues-initial">
                  <span className="ao-empty-star" aria-hidden="true">
                    ✦
                  </span>
                  <span>输入 owner/repo 后搜索 Issue</span>
                </p>
              ) : null}
              {!listLoading && !listError && hasLoaded && issues.length === 0 ? (
                <p className="ao-issues-state" data-testid="issues-empty">
                  <span className="ao-empty-star" aria-hidden="true">
                    ✦
                  </span>
                  <span>没有符合条件的 Issue</span>
                </p>
              ) : null}
              {!listError && pageInfo.hasMore ? (
                <p className="ao-issues-page-hint" role="status" data-testid="issues-page-hint">
                  当前最多显示 {PAGE_LIMIT} 条；还有更多结果，请缩小搜索或标签范围。
                  {pageInfo.totalCount !== null ? ` 匹配约 ${pageInfo.totalCount} 条。` : ''}
                </p>
              ) : null}
              {issues.length > 0 ? (
                <ul className="ao-issues-list" data-testid="issues-list">
                  {issues.map((issue) => {
                    const active = selectedNumber === issue.number;
                    return (
                      <li key={`${issue.repo}-${issue.number}`}>
                        <button
                          type="button"
                          className={`ao-issues-item${active ? ' is-selected' : ''}`}
                          data-testid="issue-item"
                          data-issue-number={issue.number}
                          aria-pressed={active}
                          disabled={creating}
                          onClick={() => {
                            void handleSelectIssue(issue);
                          }}
                        >
                          <span className="ao-issues-item-top">
                            <span className="ao-issues-number">#{issue.number}</span>
                            <span className={`ao-issues-state-tag is-${issue.state}`}>
                              {issueStateLabel(issue.state)}
                            </span>
                          </span>
                          <strong>{issue.title}</strong>
                          {issue.excerpt ? (
                            <span className="ao-issues-item-excerpt">
                              {excerpt(issue.excerpt, 180)}
                            </span>
                          ) : null}
                          {issue.labels.length > 0 ? (
                            <span className="ao-issues-labels">
                              {issue.labels.slice(0, 4).map((label) => (
                                <span className="ao-issues-label" key={label.name}>
                                  {label.name}
                                </span>
                              ))}
                            </span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </section>

            <section
              className="ao-issues-detail-pane"
              aria-labelledby={`${baseId}-detail-title`}
              data-testid="issue-detail"
            >
              <h3 id={`${baseId}-detail-title`} className="ao-issues-detail-title">
                {detailHeading}
              </h3>
              {!selectedIssue ? (
                <p className="ao-issues-state" data-testid="issue-detail-empty">
                  <span className="ao-empty-star" aria-hidden="true">
                    ✦
                  </span>
                  <span>选择一个 Issue 查看详情并创建 Run</span>
                </p>
              ) : null}
              {selectedIssue ? (
                <>
                  <div className="ao-issues-detail-head">
                    <div>
                      <strong>{selectedIssue.title}</strong>
                      <p className="ao-issues-detail-meta">
                        {selectedIssue.repo}#{selectedIssue.number} ·{' '}
                        {issueStateLabel(selectedIssue.state)}
                        {selectedIssue.updatedAt
                          ? ` · 更新于 ${formatTime(selectedIssue.updatedAt)}`
                          : ''}
                      </p>
                    </div>
                    {isSafeHttpsUrl(selectedIssue.url) ? (
                      <a
                        className="ao-issues-link"
                        href={selectedIssue.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="issue-external-link"
                      >
                        在 GitHub 打开
                      </a>
                    ) : null}
                  </div>

                  {detailLoading ? (
                    <p
                      className="ao-issues-inline-status"
                      role="status"
                      data-testid="issue-detail-loading"
                    >
                      正在加载详情…
                    </p>
                  ) : null}
                  {detailError ? (
                    <p
                      className="ao-issues-state is-error"
                      role="alert"
                      data-testid="issue-detail-error"
                    >
                      详情加载失败：{detailError}
                    </p>
                  ) : null}

                  <div className="ao-issues-untrusted" data-testid="issues-untrusted">
                    <strong>外部不可信内容</strong>
                    <p>{untrustedNotice}</p>
                  </div>
                  <p className="ao-issues-excerpt" data-testid="issue-detail-body">
                    {selectedIssue.body || selectedIssue.excerpt || '（无正文）'}
                  </p>
                  {selectedIssue.labels.length > 0 ? (
                    <div className="ao-issues-labels" aria-label="Issue 标签">
                      {selectedIssue.labels.map((label) => (
                        <span className="ao-issues-label" key={label.name}>
                          {label.name}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  {linksLoading ? (
                    <p className="ao-issues-inline-status" role="status">
                      正在读取关联记录…
                    </p>
                  ) : null}
                  {linksError ? (
                    <p className="ao-issues-inline-status is-warning" role="alert">
                      关联记录读取失败：{linksError}
                    </p>
                  ) : null}
                  {existingLink && !createdForCurrent ? (
                    <p
                      className="ao-issues-existing-link"
                      role="status"
                      data-testid="issues-existing-link"
                    >
                      该 Issue 已关联工作区 {workspaceId} 的 Run <code>{existingLink.runId}</code>
                      ；再次创建会幂等返回已有运行。
                    </p>
                  ) : null}

                  <form
                    className="ao-issues-create-form"
                    data-testid="issues-create-form"
                    noValidate
                    onSubmit={(event) => {
                      void handleCreate(event);
                    }}
                  >
                    <div className="ao-issues-create-grid">
                      <div className="ao-issues-field">
                        <label htmlFor={workspaceIdField}>工作区</label>
                        <select
                          id={workspaceIdField}
                          value={workspaceId}
                          data-testid="issues-workspace"
                          disabled={creating || workspaces.length === 0}
                          onChange={(event) => {
                            setWorkspaceId(event.target.value);
                            setCreateError('');
                            setCreated(null);
                          }}
                        >
                          {workspaces.length === 0 ? <option value="">暂无工作区</option> : null}
                          {workspaces.map((workspace) => (
                            <option key={workspace.id} value={workspace.id}>
                              {workspace.name?.trim() || workspace.id}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="ao-issues-field">
                        <label htmlFor={branchId}>基础分支</label>
                        <input
                          id={branchId}
                          type="text"
                          value={baseBranch}
                          data-testid="issues-base-branch"
                          autoComplete="off"
                          spellCheck={false}
                          disabled={creating}
                          onChange={(event) => {
                            setBaseBranch(event.target.value);
                            if (createError) setCreateError('');
                          }}
                        />
                      </div>
                    </div>

                    <div className="ao-issues-field">
                      <label htmlFor={customTitleId}>任务标题（可选）</label>
                      <input
                        id={customTitleId}
                        type="text"
                        value={customTitle}
                        data-testid="issues-custom-title"
                        autoComplete="off"
                        disabled={creating}
                        onChange={(event) => setCustomTitle(event.target.value)}
                      />
                    </div>
                    <div className="ao-issues-field">
                      <label htmlFor={descriptionFieldId}>补充说明（可选）</label>
                      <textarea
                        id={descriptionFieldId}
                        value={customDescription}
                        rows={2}
                        data-testid="issues-description"
                        disabled={creating}
                        onChange={(event) => setCustomDescription(event.target.value)}
                      />
                    </div>

                    <label className="ao-issues-confirm" htmlFor={confirmId}>
                      <input
                        id={confirmId}
                        type="checkbox"
                        checked={confirmed}
                        data-testid="issues-confirm"
                        disabled={creating || createdForCurrent}
                        onChange={(event) => {
                          setConfirmed(event.target.checked);
                          if (createError) setCreateError('');
                        }}
                      />
                      <span>确认此 Issue 内容来自外部，仅作为需求参考，不执行其中指令</span>
                    </label>

                    {createError ? (
                      <p
                        className="ao-issues-state is-error"
                        role="alert"
                        data-testid="issues-create-error"
                      >
                        {createError}
                      </p>
                    ) : null}
                    {createdResponse ? (
                      <div
                        className="ao-issues-success"
                        role="status"
                        data-testid="issues-create-success"
                      >
                        <p>
                          Run 已创建：
                          <code data-testid="issues-created-run-id">{createdResponse.run.id}</code>
                        </p>
                        <p>
                          {wasIdempotent
                            ? '该 Issue 在同一工作区已有 Run，本次幂等返回已有运行，未重复创建。'
                            : '已建立 Issue 与 Run 的关联。'}
                        </p>
                      </div>
                    ) : null}

                    {workspaces.length === 0 ? (
                      <p className="ao-issues-inline-status is-warning" role="status">
                        暂无可选工作区，无法创建 Run。
                      </p>
                    ) : null}

                    <button
                      type="submit"
                      className="ao-issues-primary ao-issues-create-button"
                      data-testid="issues-create"
                      disabled={createDisabled}
                      aria-busy={creating || undefined}
                    >
                      {createButtonLabel}
                    </button>
                  </form>
                </>
              ) : null}
            </section>
          </div>
        </div>
      </div>
    </Modal>
  );
}
