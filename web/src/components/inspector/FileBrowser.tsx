import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode
} from 'react';
import { api } from '../../api/client';
import type { FileEntry, FilePreview } from '../../api/types';
import { errorMessage, formatBytes } from '../../utils/format';
import './inspector.css';

export interface FileBrowserProps {
  codeRunId: string;
}

interface DirectoryState {
  entries: FileEntry[];
  loaded: boolean;
  loading: boolean;
  error: string;
  truncated: boolean;
}

type PreviewState =
  | { status: 'idle' }
  | { status: 'loading'; path: string }
  | { status: 'ready'; path: string; file: FilePreview }
  | { status: 'error'; path: string; error: string };

const GIT_STATUS_LABELS: Record<string, string> = {
  M: '已修改',
  A: '已新增',
  D: '已删除',
  R: '已重命名',
  C: '已复制',
  U: '存在冲突',
  '?': '未跟踪',
  '!': '已忽略'
};

function baseName(path: string): string {
  const pieces = path.split('/').filter(Boolean);
  return pieces[pieces.length - 1] || path;
}

function gitStatusInfo(rawStatus?: string): {
  code: string;
  tone: string;
  title: string;
} | null {
  const raw = String(rawStatus || '').trim();
  if (!raw) return null;
  const code = raw.slice(0, 1);
  const label = GIT_STATUS_LABELS[code] || '状态变化';
  let tone = 'other';
  if (code === 'M' || code === 'R' || code === 'C') tone = 'modified';
  if (code === 'A') tone = 'added';
  if (code === 'D') tone = 'deleted';
  if (code === '?' || code === '!') tone = 'untracked';
  if (code === 'U') tone = 'conflict';
  return { code, tone, title: `${raw} · ${label}` };
}

export function FileBrowser({ codeRunId }: FileBrowserProps) {
  const [directories, setDirectories] = useState<Record<string, DirectoryState>>({});
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [worktree, setWorktree] = useState('');
  const [preview, setPreview] = useState<PreviewState>({ status: 'idle' });

  const requestEpochRef = useRef(0);
  const directoryTokensRef = useRef<Record<string, number>>({});
  const previewTokenRef = useRef(0);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const treeRowRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const restoreTreeFocusRef = useRef('');
  const previewFocusPathRef = useRef('');

  const loadDirectory = useCallback(
    async (path: string): Promise<void> => {
      if (!codeRunId) return;
      const epoch = requestEpochRef.current;
      const token = (directoryTokensRef.current[path] || 0) + 1;
      directoryTokensRef.current[path] = token;

      setDirectories((previous) => {
        const existing = previous[path];
        return {
          ...previous,
          [path]: {
            entries: existing?.entries || [],
            loaded: existing?.loaded || false,
            loading: true,
            error: '',
            truncated: existing?.truncated || false
          }
        };
      });

      try {
        const data = await api.listRunFiles(codeRunId, path);
        if (epoch !== requestEpochRef.current || directoryTokensRef.current[path] !== token) {
          return;
        }
        const tree = data.tree;
        setDirectories((previous) => ({
          ...previous,
          [path]: {
            entries: Array.isArray(tree?.entries) ? tree.entries : [],
            loaded: true,
            loading: false,
            error: '',
            truncated: !!tree?.truncated
          }
        }));
        if (path === '') setWorktree(String(tree?.worktree || ''));
      } catch (err) {
        if (epoch !== requestEpochRef.current || directoryTokensRef.current[path] !== token) {
          return;
        }
        setDirectories((previous) => {
          const existing = previous[path];
          return {
            ...previous,
            [path]: {
              entries: existing?.entries || [],
              loaded: existing?.loaded || false,
              loading: false,
              error: errorMessage(err),
              truncated: existing?.truncated || false
            }
          };
        });
      }
    },
    [codeRunId]
  );

  useEffect(() => {
    const epoch = requestEpochRef.current + 1;
    requestEpochRef.current = epoch;
    directoryTokensRef.current = {};
    previewTokenRef.current += 1;
    setDirectories({});
    setExpandedPaths(new Set());
    setWorktree('');
    setPreview({ status: 'idle' });
    restoreTreeFocusRef.current = '';
    previewFocusPathRef.current = '';
    if (codeRunId) void loadDirectory('');
    return () => {
      if (requestEpochRef.current === epoch) requestEpochRef.current += 1;
    };
  }, [codeRunId, loadDirectory]);

  useEffect(() => {
    if (preview.status === 'idle') {
      const restorePath = restoreTreeFocusRef.current;
      restoreTreeFocusRef.current = '';
      previewFocusPathRef.current = '';
      if (restorePath) treeRowRefs.current[restorePath]?.focus();
      return;
    }
    if (previewFocusPathRef.current === preview.path) return;
    previewFocusPathRef.current = preview.path;
    backButtonRef.current?.focus();
  }, [preview]);

  const readFile = useCallback(
    async (path: string): Promise<void> => {
      if (!codeRunId || !path) return;
      const epoch = requestEpochRef.current;
      const token = previewTokenRef.current + 1;
      previewTokenRef.current = token;
      setPreview({ status: 'loading', path });
      try {
        const data = await api.readRunFile(codeRunId, path);
        if (epoch !== requestEpochRef.current || previewTokenRef.current !== token) {
          return;
        }
        setPreview({ status: 'ready', path, file: data.file });
      } catch (err) {
        if (epoch !== requestEpochRef.current || previewTokenRef.current !== token) {
          return;
        }
        setPreview({ status: 'error', path, error: errorMessage(err) });
      }
    },
    [codeRunId]
  );

  function toggleDirectory(entry: FileEntry): void {
    const nextOpen = !expandedPaths.has(entry.path);
    setExpandedPaths((previous) => {
      const next = new Set(previous);
      if (nextOpen) next.add(entry.path);
      else next.delete(entry.path);
      return next;
    });
    if (nextOpen) {
      const state = directories[entry.path];
      if (!state?.loaded && !state?.loading) void loadDirectory(entry.path);
    }
  }

  function backToTree(): void {
    if (preview.status !== 'idle') restoreTreeFocusRef.current = preview.path;
    previewTokenRef.current += 1;
    setPreview({ status: 'idle' });
  }

  function renderEntries(entries: FileEntry[], depth: number): ReactNode {
    return entries.map((entry) => {
      const isDirectory = entry.type === 'dir';
      const isExpanded = isDirectory && expandedPaths.has(entry.path);
      const dirState = directories[entry.path];
      const gitStatus = gitStatusInfo(entry.gitStatus);
      const rowStyle = { '--ao-tree-depth': String(depth) } as CSSProperties;

      return (
        <div className="ao-tree-node" key={entry.path}>
          <button
            ref={(node) => {
              if (node) treeRowRefs.current[entry.path] = node;
              else delete treeRowRefs.current[entry.path];
            }}
            type="button"
            className={`ao-tree-row${entry.hidden ? ' is-hidden' : ''}`}
            style={rowStyle}
            aria-label={entry.name}
            aria-expanded={isDirectory ? isExpanded : undefined}
            title={entry.path}
            onClick={() => {
              if (isDirectory) toggleDirectory(entry);
              else void readFile(entry.path);
            }}
          >
            <span
              className={`ao-tree-chevron${isDirectory ? '' : ' is-file'}${
                isExpanded ? ' is-open' : ''
              }`}
              aria-hidden="true"
            />
            <span className="ao-tree-row__name" title={entry.name}>
              {entry.name}
            </span>
            {gitStatus ? (
              <span
                className="ao-git-badge"
                data-tone={gitStatus.tone}
                data-git-status={entry.gitStatus}
                title={gitStatus.title}
                aria-label={`Git 状态：${gitStatus.title}`}
              >
                {gitStatus.code}
              </span>
            ) : null}
          </button>

          {isDirectory && isExpanded ? (
            <div className="ao-tree-children" role="group" aria-label={`${entry.name} 目录内容`}>
              {dirState?.loading && !dirState.loaded ? (
                <div className="ao-tree-state" role="status">
                  正在加载目录…
                </div>
              ) : null}

              {dirState?.error ? (
                <div className="ao-tree-state ao-tree-state--error" role="alert">
                  <span>{dirState.error}</span>
                  <button
                    type="button"
                    className="ao-btn ao-btn--small"
                    onClick={() => void loadDirectory(entry.path)}
                  >
                    重试
                  </button>
                </div>
              ) : null}

              {dirState?.loaded && !dirState.error && dirState.entries.length === 0 ? (
                <div className="ao-tree-state">空目录</div>
              ) : null}

              {dirState?.entries.length ? renderEntries(dirState.entries, depth + 1) : null}

              {dirState?.truncated ? <div className="ao-tree-state">目录内容已截断。</div> : null}
            </div>
          ) : null}
        </div>
      );
    });
  }

  if (preview.status !== 'idle') {
    const previewName =
      preview.status === 'ready'
        ? preview.file.name || baseName(preview.path)
        : baseName(preview.path);
    return (
      <div className="ao-file-browser" data-testid="file-browser">
        <div
          className="ao-file-preview"
          data-testid="file-preview"
          aria-busy={preview.status === 'loading' || undefined}
        >
          <header className="ao-file-preview__head">
            <button
              ref={backButtonRef}
              type="button"
              className="ao-btn ao-btn--small"
              onClick={backToTree}
              aria-label="返回文件树"
            >
              <span aria-hidden="true">←</span>
              <span>返回文件树</span>
            </button>
            <div className="ao-file-preview__identity">
              <strong title={previewName}>{previewName}</strong>
              <code title={preview.path}>{preview.path}</code>
            </div>
            {preview.status === 'ready' && typeof preview.file.size === 'number' ? (
              <span className="ao-file-preview__size">{formatBytes(preview.file.size)}</span>
            ) : null}
          </header>

          {preview.status === 'loading' ? (
            <div className="ao-inline-status" role="status">
              <span className="ao-spinner" aria-hidden="true" />
              正在读取文件…
            </div>
          ) : null}

          {preview.status === 'error' ? (
            <div className="ao-inline-alert" role="alert">
              <span>{preview.error}</span>
              <button
                type="button"
                className="ao-btn ao-btn--small"
                onClick={() => {
                  backButtonRef.current?.focus();
                  void readFile(preview.path);
                }}
              >
                重试
              </button>
            </div>
          ) : null}

          {preview.status === 'ready' ? (
            <div className="ao-file-preview__body">
              {preview.file.binary ? (
                <div className="ao-file-preview__notice" role="status" data-testid="binary-hint">
                  二进制文件，无法预览文本内容。
                </div>
              ) : null}
              {preview.file.truncated ? (
                <div className="ao-file-preview__notice" role="status" data-testid="truncated-hint">
                  文件内容较长，仅显示前部分内容。
                </div>
              ) : null}
              {!preview.file.binary ? (
                preview.file.content ? (
                  <pre
                    className="ao-file-preview__content"
                    tabIndex={0}
                    data-testid="file-preview-content"
                  >
                    <code>{preview.file.content}</code>
                  </pre>
                ) : (
                  <div className="ao-empty">
                    <span className="ao-empty-star" aria-hidden="true">
                      ✦
                    </span>
                    文件为空。
                  </div>
                )
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  const rootState = directories[''];
  const rootEntries = rootState?.entries || [];

  return (
    <div className="ao-file-browser" data-testid="file-browser">
      <div className="ao-file-browser__head">
        <span>Worktree</span>
        <code title={worktree}>{worktree || '文件列表'}</code>
      </div>

      <div className="ao-file-browser__body">
        {!rootState || (rootState.loading && !rootState.loaded) ? (
          <div className="ao-inline-status" role="status">
            <span className="ao-spinner" aria-hidden="true" />
            正在加载文件…
          </div>
        ) : null}

        {rootState?.error ? (
          <div className="ao-inline-alert" role="alert">
            <span>{rootState.error}</span>
            <button
              type="button"
              className="ao-btn ao-btn--small"
              onClick={() => void loadDirectory('')}
            >
              重试
            </button>
          </div>
        ) : null}

        {rootState?.loaded && !rootState.error && rootEntries.length === 0 ? (
          <div className="ao-empty" data-testid="file-tree-empty">
            <span className="ao-empty-star" aria-hidden="true">
              ✦
            </span>
            <strong>当前 worktree 为空</strong>
            <span>Worker 创建文件后会显示在这里。</span>
          </div>
        ) : null}

        {rootState?.loading && rootState.loaded && rootEntries.length > 0 ? (
          <div className="ao-inline-status" role="status">
            <span className="ao-spinner" aria-hidden="true" />
            正在刷新文件…
          </div>
        ) : null}

        {rootEntries.length > 0 ? (
          <div
            className="ao-file-tree"
            role="group"
            aria-label="worktree 文件"
            data-testid="file-tree"
          >
            {renderEntries(rootEntries, 0)}
          </div>
        ) : null}

        {rootState?.truncated ? (
          <div className="ao-file-browser__note">目录内容已截断。</div>
        ) : null}
      </div>
    </div>
  );
}
