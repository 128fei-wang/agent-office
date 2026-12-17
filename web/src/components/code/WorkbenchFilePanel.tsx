import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode
} from 'react';
import { api } from '../../api/client';
import type { FileEntry } from '../../api/types';
import { formatBytes } from '../../utils/format';
import { terminalErrorMessage } from './terminalText';
import './workbench.css';

export interface WorkbenchFilePanelProps {
  codeRunId: string;
}

interface DirectoryState {
  entries: FileEntry[];
  loaded: boolean;
  loading: boolean;
  error: string;
  truncated: boolean;
}

interface OpenFileState {
  path: string;
  name: string;
  content: string;
  original: string;
  size: number;
  binary: boolean;
  truncated: boolean;
}

export function WorkbenchFilePanel({ codeRunId }: WorkbenchFilePanelProps) {
  const [directories, setDirectories] = useState<Record<string, DirectoryState>>({});
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [worktree, setWorktree] = useState('');
  const [file, setFile] = useState<OpenFileState | null>(null);
  const [selectedPath, setSelectedPath] = useState('');
  const [loadingFile, setLoadingFile] = useState(false);
  const [fileError, setFileError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');

  const epochRef = useRef(0);
  const directoryTokensRef = useRef<Record<string, number>>({});
  const readTokenRef = useRef(0);
  const savingRef = useRef(false);
  const draftsRef = useRef<Record<string, OpenFileState>>({});

  const loadDirectory = useCallback(
    async (path: string): Promise<void> => {
      if (!codeRunId) return;
      const epoch = epochRef.current;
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
        if (epoch !== epochRef.current || directoryTokensRef.current[path] !== token) {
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
            truncated: Boolean(tree?.truncated)
          }
        }));
        if (path === '') setWorktree(String(tree?.worktree || ''));
      } catch (err) {
        if (epoch !== epochRef.current || directoryTokensRef.current[path] !== token) {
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
              error: terminalErrorMessage(err),
              truncated: existing?.truncated || false
            }
          };
        });
      }
    },
    [codeRunId]
  );

  useEffect(() => {
    const epoch = epochRef.current + 1;
    epochRef.current = epoch;
    directoryTokensRef.current = {};
    readTokenRef.current += 1;
    savingRef.current = false;
    draftsRef.current = {};
    setDirectories({});
    setExpandedPaths(new Set());
    setWorktree('');
    setFile(null);
    setSelectedPath('');
    setLoadingFile(false);
    setFileError('');
    setSaving(false);
    setSaveError('');
    setSaveNotice('');
    if (codeRunId) void loadDirectory('');
    return () => {
      if (epochRef.current === epoch) epochRef.current += 1;
    };
  }, [codeRunId, loadDirectory]);

  async function openFile(entry: FileEntry): Promise<void> {
    if (!codeRunId || !entry.path) return;
    if (file && file.content !== file.original) {
      draftsRef.current[file.path] = file;
    }
    const epoch = epochRef.current;
    const token = readTokenRef.current + 1;
    readTokenRef.current = token;
    setSelectedPath(entry.path);
    setLoadingFile(true);
    setFileError('');
    setSaveError('');
    setSaveNotice('');
    try {
      const data = await api.readRunFile(codeRunId, entry.path);
      if (epoch !== epochRef.current || readTokenRef.current !== token) return;
      const preview = data.file;
      const previewPath = String(preview.path || entry.path);
      const cachedDraft = draftsRef.current[previewPath];
      if (cachedDraft) {
        setFile(cachedDraft);
        return;
      }
      const content = preview.binary ? '' : String(preview.content || '');
      setFile({
        path: previewPath,
        name: String(preview.name || entry.name),
        content,
        original: content,
        size: Number(preview.size || 0),
        binary: Boolean(preview.binary),
        truncated: Boolean(preview.truncated)
      });
    } catch (err) {
      if (epoch !== epochRef.current || readTokenRef.current !== token) return;
      setFile(null);
      setFileError(terminalErrorMessage(err));
    } finally {
      if (epoch === epochRef.current && readTokenRef.current === token) {
        setLoadingFile(false);
      }
    }
  }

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

  async function saveFile(): Promise<void> {
    if (!file || savingRef.current) return;
    if (file.binary || file.truncated || file.content === file.original) return;
    const savingPath = file.path;
    const savingContent = file.content;
    const epoch = epochRef.current;
    savingRef.current = true;
    setSaving(true);
    setSaveError('');
    setSaveNotice('');
    try {
      const data = await api.writeRunFile(codeRunId, savingPath, savingContent);
      if (epoch !== epochRef.current) return;
      const result = data.file;
      delete draftsRef.current[savingPath];
      setFile((previous) =>
        previous && previous.path === savingPath
          ? {
              ...previous,
              original: savingContent,
              size: Number(result.size ?? previous.size),
              binary: Boolean(result.binary),
              truncated: Boolean(result.truncated)
            }
          : previous
      );
      setSaveNotice('已保存');
    } catch (err) {
      if (epoch !== epochRef.current) return;
      setSaveError(terminalErrorMessage(err));
    } finally {
      if (epoch === epochRef.current) {
        savingRef.current = false;
        setSaving(false);
      }
    }
  }

  function handleEditorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void saveFile();
    }
  }

  function renderEntries(entries: FileEntry[], depth: number): ReactNode {
    return entries.map((entry) => {
      const isDirectory = entry.type === 'dir';
      const isExpanded = isDirectory && expandedPaths.has(entry.path);
      const dirState = directories[entry.path];
      const style = { paddingLeft: 8 + depth * 14 } as CSSProperties;
      return (
        <div key={entry.path} className="ao-wb-tree-node">
          <button
            type="button"
            className={`ao-wb-tree-row${entry.path === selectedPath ? ' is-active' : ''}`}
            style={style}
            title={entry.path}
            aria-label={entry.path}
            aria-expanded={isDirectory ? isExpanded : undefined}
            onClick={() => {
              if (isDirectory) toggleDirectory(entry);
              else void openFile(entry);
            }}
          >
            <span
              className={`ao-wb-tree-chevron${isDirectory ? '' : ' is-file'}${
                isExpanded ? ' is-open' : ''
              }`}
              aria-hidden="true"
            />
            <span className="ao-wb-tree-name">{entry.name}</span>
            {entry.gitStatus ? (
              <span className="ao-wb-tree-status" title={entry.gitStatus}>
                {String(entry.gitStatus).slice(0, 1)}
              </span>
            ) : null}
          </button>
          {isDirectory && isExpanded ? (
            <div className="ao-wb-tree-children" role="group" aria-label={`${entry.name} 目录`}>
              {dirState?.loading && !dirState.loaded ? (
                <div className="ao-wb-tree-note" role="status">
                  正在加载目录…
                </div>
              ) : null}
              {dirState?.error ? (
                <div className="ao-wb-tree-note is-error" role="alert">
                  <span>{dirState.error}</span>
                  <button
                    type="button"
                    className="ao-wb-link-button"
                    onClick={() => void loadDirectory(entry.path)}
                  >
                    重试
                  </button>
                </div>
              ) : null}
              {dirState?.loaded && !dirState.error && !dirState.entries.length ? (
                <div className="ao-wb-tree-note">空目录</div>
              ) : null}
              {dirState?.entries.length ? renderEntries(dirState.entries, depth + 1) : null}
              {dirState?.truncated ? <div className="ao-wb-tree-note">目录内容已截断。</div> : null}
            </div>
          ) : null}
        </div>
      );
    });
  }

  const rootState = directories[''];
  const dirty = Boolean(file && file.content !== file.original);
  const readOnly = Boolean(file && (file.binary || file.truncated));

  return (
    <div className="ao-wb-file-panel" data-testid="workbench-file-panel">
      <aside className="ao-wb-file-tree" aria-label="文件树" data-testid="workbench-file-tree">
        <div className="ao-wb-file-tree-head">
          <strong>文件</strong>
          {worktree ? <code title={worktree}>{worktree}</code> : <span>当前 code run</span>}
        </div>
        <div className="ao-wb-file-tree-body">
          {rootState?.loading && !rootState.loaded ? (
            <div className="ao-wb-empty-inline" role="status">
              <span className="ao-spinner" aria-hidden="true" />
              正在加载文件…
            </div>
          ) : null}
          {rootState?.error ? (
            <div className="ao-wb-inline-error" role="alert">
              <span>{rootState.error}</span>
              <button
                type="button"
                className="ao-wb-link-button"
                onClick={() => void loadDirectory('')}
              >
                重试
              </button>
            </div>
          ) : null}
          {rootState?.loaded && !rootState.error && !rootState.entries.length ? (
            <div className="ao-wb-empty-inline">当前 worktree 为空</div>
          ) : null}
          {rootState?.entries.length ? renderEntries(rootState.entries, 0) : null}
          {rootState?.truncated ? <div className="ao-wb-tree-note">目录内容已截断。</div> : null}
        </div>
      </aside>

      <section className="ao-wb-editor" aria-label="文本编辑器" data-testid="workbench-editor">
        {file || loadingFile ? (
          <>
            <header className="ao-wb-editor-head">
              <div className="ao-wb-editor-identity">
                <strong>{file?.name || selectedPath.split('/').pop() || '文件'}</strong>
                <code title={file?.path || selectedPath}>{file?.path || selectedPath}</code>
                {dirty ? <span className="ao-wb-dirty">未保存</span> : null}
              </div>
              <div className="ao-wb-editor-actions">
                {file ? <span className="ao-wb-file-size">{formatBytes(file.size)}</span> : null}
                <button
                  type="button"
                  className="ao-wb-primary"
                  onClick={() => void saveFile()}
                  disabled={saving || !file || !dirty || readOnly}
                  aria-busy={saving || undefined}
                  data-testid="workbench-save"
                >
                  {saving ? '保存中…' : '保存'}
                </button>
              </div>
            </header>
            {loadingFile ? (
              <div className="ao-wb-empty-inline" role="status">
                <span className="ao-spinner" aria-hidden="true" />
                正在读取文件…
              </div>
            ) : null}
            {file?.binary ? (
              <div
                className="ao-wb-inline-notice"
                role="status"
                data-testid="workbench-binary-hint"
              >
                二进制文件，无法在文本编辑器中打开。
              </div>
            ) : null}
            {file?.truncated ? (
              <div
                className="ao-wb-inline-notice"
                role="status"
                data-testid="workbench-truncated-hint"
              >
                文件较大，仅显示前部分内容；为避免截断原文件，当前只读。
              </div>
            ) : null}
            {file && !file.binary && !file.truncated ? (
              <textarea
                className="ao-wb-textarea"
                aria-label="文件内容"
                spellCheck={false}
                value={file.content}
                onChange={(event) => {
                  const value = event.target.value;
                  setFile((previous) => (previous ? { ...previous, content: value } : previous));
                  setSaveNotice('');
                }}
                onKeyDown={handleEditorKeyDown}
                data-testid="workbench-textarea"
              />
            ) : null}
            {saveError ? (
              <div className="ao-wb-inline-error" role="alert" data-testid="workbench-save-error">
                <span>{saveError}</span>
                <button type="button" className="ao-wb-link-button" onClick={() => void saveFile()}>
                  重试保存
                </button>
              </div>
            ) : null}
            {saveNotice ? (
              <div
                className="ao-wb-inline-notice"
                role="status"
                data-testid="workbench-save-notice"
              >
                {saveNotice}
              </div>
            ) : null}
          </>
        ) : (
          <div className="ao-wb-empty-panel" role="status">
            <strong>选择文件开始编辑</strong>
            <span>从左侧文件树打开一个文本文件，或使用下方终端。</span>
          </div>
        )}
        {fileError ? (
          <div className="ao-wb-inline-error" role="alert" data-testid="workbench-file-error">
            <span>{fileError}</span>
            {selectedPath ? (
              <button
                type="button"
                className="ao-wb-link-button"
                onClick={() =>
                  void openFile({
                    name: selectedPath.split('/').pop() || selectedPath,
                    path: selectedPath,
                    type: 'file'
                  })
                }
              >
                重试打开
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
