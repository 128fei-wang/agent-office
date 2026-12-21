import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent
} from 'react';
import { api } from '../../api/client';
import type { AgentSessionDiff, AgentSessionFileEntry } from '../../api/types';
import { Modal } from '../modal/Modal';
import {
  countPatchLines,
  diffFileStatusLabel,
  extractFileErrorCode,
  extractFilePatch,
  flattenVisibleEntries,
  formatFileError,
  formatFileSize,
  isFileDirty,
  languageLabel,
  mergeTreeChildren,
  normalizeDiffResponse,
  normalizeFileResponse,
  normalizeFilesResponse,
  parentPathOf,
  sortEntries,
  validateNewContent,
  type SessionFileTreeMap
} from './sessionFilesUtils';
import './sessionFiles.css';

type FilesTab = 'tree' | 'changes';
type DiffLoadMode = 'initial' | 'refresh';

interface DirectoryState {
  entries: AgentSessionFileEntry[];
  loaded: boolean;
  loading: boolean;
  error: string;
  truncated: boolean;
  limit?: number;
}

interface OpenFileState {
  path: string;
  name: string;
  content: string;
  original: string;
  size: number;
  hash: string;
  language?: string;
}

type PendingUnsavedAction =
  { kind: 'open'; entry: AgentSessionFileEntry } | { kind: 'reload' } | { kind: 'close' };

export interface MainSessionFilesPanelProps {
  open: boolean;
  sessionId: string;
  workspaceName?: string;
  readOnly?: boolean;
  onClose: () => void;
  onChanged?: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isFailedResponse(value: unknown): boolean {
  return isRecord(value) && value.ok === false;
}

function emptyDirectoryState(): DirectoryState {
  return {
    entries: [],
    loaded: false,
    loading: false,
    error: '',
    truncated: false
  };
}

function utf8ByteLength(value: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value).length;
  return value.length * 3;
}

function unsavedActionLabel(action: PendingUnsavedAction): string {
  if (action.kind === 'open') return action.entry.path;
  if (action.kind === 'reload') return '重新加载';
  return '关闭面板';
}

export function MainSessionFilesPanel({
  open,
  sessionId,
  workspaceName,
  readOnly = false,
  onClose,
  onChanged
}: MainSessionFilesPanelProps): JSX.Element | null {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const treeTabId = `${baseId}-tab-tree`;
  const changesTabId = `${baseId}-tab-changes`;
  const treePanelId = `${baseId}-panel-tree`;
  const changesPanelId = `${baseId}-panel-changes`;
  const searchId = `${baseId}-search`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const sessionIdRef = useRef(sessionId);
  const contextEpochRef = useRef(0);
  const directoryTokensRef = useRef<Record<string, number>>({});
  const readTokenRef = useRef(0);
  const saveTokenRef = useRef(0);
  const diffTokenRef = useRef(0);
  const savingRef = useRef(false);
  const diffLoadedRef = useRef(false);
  const diffLoadingRef = useRef(false);

  const [activeTab, setActiveTab] = useState<FilesTab>('tree');
  const [directories, setDirectories] = useState<Record<string, DirectoryState>>({});
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() => new Set<string>());
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPath, setSelectedPath] = useState('');
  const [file, setFile] = useState<OpenFileState | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState('');
  const [editorErrorCode, setEditorErrorCode] = useState('');
  const [saveSuccess, setSaveSuccess] = useState('');
  const [pendingUnsavedAction, setPendingUnsavedAction] = useState<PendingUnsavedAction | null>(
    null
  );
  const [diff, setDiff] = useState<AgentSessionDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffRefreshing, setDiffRefreshing] = useState(false);
  const [diffLoaded, setDiffLoaded] = useState(false);
  const [diffError, setDiffError] = useState('');
  const [selectedDiffPath, setSelectedDiffPath] = useState('');

  openRef.current = open;
  sessionIdRef.current = sessionId;

  const isLiveContext = useCallback((epoch: number, targetSessionId: string): boolean => {
    return (
      mountedRef.current &&
      openRef.current &&
      contextEpochRef.current === epoch &&
      sessionIdRef.current === targetSessionId
    );
  }, []);

  const invalidateRequests = useCallback((): void => {
    directoryTokensRef.current = {};
    readTokenRef.current += 1;
    saveTokenRef.current += 1;
    diffTokenRef.current += 1;
    savingRef.current = false;
    diffLoadedRef.current = false;
    diffLoadingRef.current = false;
  }, []);

  const loadDirectory = useCallback(
    async (
      dirPath: string,
      targetSessionId = sessionIdRef.current,
      epoch = contextEpochRef.current
    ): Promise<void> => {
      const normalizedDir = dirPath || '';
      if (!isLiveContext(epoch, targetSessionId)) return;

      if (!targetSessionId) {
        setDirectories((previous) => ({
          ...previous,
          [normalizedDir]: {
            ...(previous[normalizedDir] || emptyDirectoryState()),
            loading: false,
            error: '未选择主会话，无法加载文件'
          }
        }));
        return;
      }

      const token = (directoryTokensRef.current[normalizedDir] || 0) + 1;
      directoryTokensRef.current[normalizedDir] = token;
      setDirectories((previous) => {
        const existing = previous[normalizedDir];
        return {
          ...previous,
          [normalizedDir]: {
            ...(existing || emptyDirectoryState()),
            loading: true,
            error: ''
          }
        };
      });

      try {
        const response = await api.listAgentSessionFiles(targetSessionId, normalizedDir, 1);
        if (
          !isLiveContext(epoch, targetSessionId) ||
          directoryTokensRef.current[normalizedDir] !== token
        ) {
          return;
        }
        if (isFailedResponse(response)) throw response;

        const normalized = normalizeFilesResponse(response);
        if (!normalized) throw new Error('目录响应格式无效');
        const entries = sortEntries(normalized.entries);
        setDirectories((previous) => ({
          ...previous,
          [normalizedDir]: {
            entries,
            loaded: true,
            loading: false,
            error: '',
            truncated: normalized.truncated === true,
            ...(normalized.limit !== undefined ? { limit: normalized.limit } : {})
          }
        }));
      } catch (error: unknown) {
        if (
          !isLiveContext(epoch, targetSessionId) ||
          directoryTokensRef.current[normalizedDir] !== token
        ) {
          return;
        }
        const errorMessage = formatFileError(error, '加载文件目录失败，请重试');
        setDirectories((previous) => {
          const existing = previous[normalizedDir];
          return {
            ...previous,
            [normalizedDir]: {
              ...(existing || emptyDirectoryState()),
              loading: false,
              error: errorMessage
            }
          };
        });
      }
    },
    [isLiveContext]
  );

  const loadDiff = useCallback(
    async (
      mode: DiffLoadMode,
      targetSessionId = sessionIdRef.current,
      epoch = contextEpochRef.current
    ): Promise<void> => {
      if (!isLiveContext(epoch, targetSessionId) || diffLoadingRef.current) return;

      const token = diffTokenRef.current + 1;
      diffTokenRef.current = token;
      diffLoadingRef.current = true;
      if (mode === 'initial') setDiffLoading(true);
      else setDiffRefreshing(true);
      setDiffError('');

      if (!targetSessionId) {
        if (isLiveContext(epoch, targetSessionId) && diffTokenRef.current === token) {
          diffLoadingRef.current = false;
          diffLoadedRef.current = false;
          setDiffLoaded(false);
          setDiffLoading(false);
          setDiffRefreshing(false);
          setDiffError('未选择主会话，无法加载改动');
        }
        return;
      }

      try {
        const response = await api.getAgentSessionDiff(targetSessionId);
        if (!isLiveContext(epoch, targetSessionId) || diffTokenRef.current !== token) return;
        if (isFailedResponse(response)) throw response;

        const normalized = normalizeDiffResponse(response);
        if (!normalized) throw new Error('改动响应格式无效');
        diffLoadedRef.current = true;
        setDiff(normalized.diff);
        setDiffLoaded(true);
        setSelectedDiffPath((current) => {
          if (current && normalized.diff.files.some((item) => item.path === current)) {
            return current;
          }
          return normalized.diff.files[0]?.path || '';
        });
      } catch (error: unknown) {
        if (!isLiveContext(epoch, targetSessionId) || diffTokenRef.current !== token) return;
        setDiffError(formatFileError(error, '加载改动失败，请重试'));
        if (mode === 'initial') {
          diffLoadedRef.current = false;
          setDiff(null);
          setDiffLoaded(false);
          setSelectedDiffPath('');
        }
      } finally {
        if (isLiveContext(epoch, targetSessionId) && diffTokenRef.current === token) {
          diffLoadingRef.current = false;
          setDiffLoading(false);
          setDiffRefreshing(false);
        }
      }
    },
    [isLiveContext]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      contextEpochRef.current += 1;
      invalidateRequests();
    };
  }, [invalidateRequests]);

  useEffect(() => {
    if (!open) return;

    const epoch = contextEpochRef.current + 1;
    contextEpochRef.current = epoch;
    invalidateRequests();
    setActiveTab('tree');
    setDirectories({});
    setExpandedPaths(new Set<string>());
    setSearchQuery('');
    setSelectedPath('');
    setFile(null);
    setFileLoading(false);
    setSaving(false);
    setEditorError('');
    setEditorErrorCode('');
    setSaveSuccess('');
    setPendingUnsavedAction(null);
    setDiff(null);
    setDiffLoading(false);
    setDiffRefreshing(false);
    setDiffLoaded(false);
    setDiffError('');
    setSelectedDiffPath('');
    void loadDirectory('', sessionId, epoch);

    return () => {
      if (contextEpochRef.current === epoch) contextEpochRef.current += 1;
      invalidateRequests();
    };
  }, [invalidateRequests, loadDirectory, open, sessionId]);

  const treeMap = useMemo<SessionFileTreeMap>(() => {
    let next: SessionFileTreeMap = {};
    for (const [parentPath, state] of Object.entries(directories)) {
      if (state.loaded) next = mergeTreeChildren(next, parentPath, state.entries);
    }
    return next;
  }, [directories]);

  const flattenedEntries = useMemo(
    () => flattenVisibleEntries(expandedPaths, treeMap, searchQuery),
    [expandedPaths, searchQuery, treeMap]
  );

  const rootState = directories[''];
  const rootLoading = Boolean(rootState?.loading && !rootState.loaded);
  const rootError = rootState?.error || '';
  const dirty = file ? isFileDirty(file.content, file.original) : false;
  const pendingUnsavedActionRef = pendingUnsavedAction;
  const selectedDiffFile = diff
    ? diff.files.find((item) => item.path === selectedDiffPath) || diff.files[0] || null
    : null;
  const selectedPatch =
    diff && selectedDiffFile ? extractFilePatch(diff, selectedDiffFile.path) : '';
  const selectedDiffTruncated = Boolean(
    diff && (diff.truncated || selectedDiffFile?.patchTruncated)
  );
  const truncatedDirectory = Object.entries(directories).find(
    ([, state]) => state.loaded && state.truncated
  );
  const workspaceLabel = workspaceName?.trim() || '当前工作区';

  async function openFile(path: string, fallbackName = ''): Promise<void> {
    if (!path) return;
    const targetSessionId = sessionIdRef.current;
    const epoch = contextEpochRef.current;
    if (!isLiveContext(epoch, targetSessionId)) return;

    const token = readTokenRef.current + 1;
    readTokenRef.current = token;
    saveTokenRef.current += 1;
    savingRef.current = false;
    setSaving(false);
    setPendingUnsavedAction(null);
    setSelectedPath(path);
    setFile(null);
    setFileLoading(true);
    setEditorError('');
    setEditorErrorCode('');
    setSaveSuccess('');

    try {
      const response = await api.readAgentSessionFile(targetSessionId, path);
      if (!isLiveContext(epoch, targetSessionId) || readTokenRef.current !== token) {
        return;
      }
      if (isFailedResponse(response)) throw response;

      const normalized = normalizeFileResponse(response);
      if (!normalized) throw new Error('文件响应格式无效');
      const nextFile = normalized.file;
      setFile({
        path: nextFile.path,
        name: fallbackName || nextFile.path.split('/').pop() || '文件',
        content: nextFile.content,
        original: nextFile.content,
        size: nextFile.size,
        hash: nextFile.hash,
        language: nextFile.language
      });
      setSelectedPath(nextFile.path);
    } catch (error: unknown) {
      if (!isLiveContext(epoch, targetSessionId) || readTokenRef.current !== token) {
        return;
      }
      setFile(null);
      setEditorError(formatFileError(error, '读取文件失败，请重试'));
      setEditorErrorCode(extractFileErrorCode(error));
    } finally {
      if (isLiveContext(epoch, targetSessionId) && readTokenRef.current === token) {
        setFileLoading(false);
      }
    }
  }

  function handleEntryClick(entry: AgentSessionFileEntry): void {
    if (savingRef.current) return;
    if (entry.kind === 'dir') {
      const currentlyExpanded = expandedPaths.has(entry.path);
      setExpandedPaths((previous) => {
        const next = new Set(previous);
        if (currentlyExpanded) next.delete(entry.path);
        else next.add(entry.path);
        return next;
      });
      if (!currentlyExpanded) {
        const state = directories[entry.path];
        if (!state?.loaded && !state?.loading) {
          void loadDirectory(entry.path, sessionIdRef.current, contextEpochRef.current);
        }
      }
      return;
    }

    if (entry.path === selectedPath && (file || fileLoading)) return;
    if (dirty) {
      setPendingUnsavedAction({ kind: 'open', entry });
      return;
    }
    void openFile(entry.path, entry.name);
  }

  function handleTabChange(nextTab: FilesTab): void {
    if (savingRef.current || nextTab === activeTab) return;
    setPendingUnsavedAction(null);
    setActiveTab(nextTab);
    if (nextTab === 'changes' && !diffLoadedRef.current && !diffLoadingRef.current) {
      void loadDiff('initial', sessionIdRef.current, contextEpochRef.current);
    }
  }

  function handleClose(): void {
    if (savingRef.current) return;
    if (dirty) {
      setPendingUnsavedAction({ kind: 'close' });
      return;
    }
    setPendingUnsavedAction(null);
    contextEpochRef.current += 1;
    invalidateRequests();
    onClose();
  }

  function handleUnsavedConfirm(): void {
    const action = pendingUnsavedActionRef;
    if (!action) return;
    setPendingUnsavedAction(null);

    if (action.kind === 'open') {
      void openFile(action.entry.path, action.entry.name);
      return;
    }
    if (action.kind === 'reload') {
      if (file) void openFile(file.path, file.name);
      else if (selectedPath) void openFile(selectedPath);
      return;
    }

    setFile((previous) => (previous ? { ...previous, content: previous.original } : previous));
    contextEpochRef.current += 1;
    invalidateRequests();
    onClose();
  }

  function handleUnsavedCancel(): void {
    setPendingUnsavedAction(null);
  }

  function handleDiscardEditor(): void {
    if (!file || !dirty || saving) return;
    setFile((previous) => (previous ? { ...previous, content: previous.original } : previous));
    setEditorError('');
    setEditorErrorCode('');
    setSaveSuccess('');
    setPendingUnsavedAction(null);
  }

  function requestReload(): void {
    if (savingRef.current || fileLoading || !selectedPath) return;
    if (dirty) {
      setPendingUnsavedAction({ kind: 'reload' });
      return;
    }
    void openFile(file?.path || selectedPath, file?.name || '');
  }

  async function handleSave(): Promise<void> {
    if (!file || savingRef.current || readOnly) return;
    if (!isFileDirty(file.content, file.original)) return;

    const validationError = validateNewContent(file.content);
    if (validationError) {
      setEditorError(validationError);
      setEditorErrorCode('');
      setSaveSuccess('');
      return;
    }

    const targetSessionId = sessionIdRef.current;
    const epoch = contextEpochRef.current;
    if (!isLiveContext(epoch, targetSessionId)) return;

    const token = saveTokenRef.current + 1;
    saveTokenRef.current = token;
    savingRef.current = true;
    setSaving(true);
    setEditorError('');
    setEditorErrorCode('');
    setSaveSuccess('');

    const snapshotPath = file.path;
    const snapshotContent = file.content;
    const snapshotHash = file.hash;
    let nextSize = utf8ByteLength(snapshotContent);
    let nextHash = snapshotHash;
    let succeeded = false;

    try {
      const response = await api.writeAgentSessionFile(targetSessionId, {
        path: snapshotPath,
        content: snapshotContent,
        expectedHash: snapshotHash
      });
      if (!isLiveContext(epoch, targetSessionId) || saveTokenRef.current !== token) return;
      if (isFailedResponse(response)) throw response;

      const writtenFile = isRecord(response) && isRecord(response.file) ? response.file : null;
      const hashValue =
        writtenFile && typeof writtenFile.hash === 'string' ? writtenFile.hash.trim() : '';
      if (!hashValue) throw new Error('保存响应格式无效');
      nextHash = hashValue;
      if (
        writtenFile &&
        typeof writtenFile.size === 'number' &&
        Number.isFinite(writtenFile.size) &&
        writtenFile.size >= 0
      ) {
        nextSize = Math.trunc(writtenFile.size);
      }

      setFile((previous) =>
        previous && previous.path === snapshotPath
          ? {
              ...previous,
              original: snapshotContent,
              size: nextSize,
              hash: nextHash
            }
          : previous
      );
      setDirectories((previous) => {
        const parentPath = parentPathOf(snapshotPath);
        const parentState = previous[parentPath];
        if (!parentState) return previous;
        return {
          ...previous,
          [parentPath]: {
            ...parentState,
            entries: parentState.entries.map((entry) =>
              entry.kind === 'file' && entry.path === snapshotPath
                ? { ...entry, size: nextSize }
                : entry
            )
          }
        };
      });
      setSaveSuccess('已保存');
      succeeded = true;
    } catch (error: unknown) {
      if (!isLiveContext(epoch, targetSessionId) || saveTokenRef.current !== token) return;
      setEditorError(formatFileError(error, '保存失败，请重试'));
      setEditorErrorCode(extractFileErrorCode(error));
    } finally {
      if (isLiveContext(epoch, targetSessionId) && saveTokenRef.current === token) {
        savingRef.current = false;
        setSaving(false);
      }
    }
    if (succeeded && isLiveContext(epoch, targetSessionId) && saveTokenRef.current === token) {
      onChanged?.();
    }
  }

  function handleEditorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      void handleSave();
    }
  }

  function handleRefreshDiff(): void {
    if (diffLoadingRef.current) return;
    void loadDiff(
      diffLoadedRef.current ? 'refresh' : 'initial',
      sessionIdRef.current,
      contextEpochRef.current
    );
  }

  if (!open) return null;

  const pendingActionLabel = pendingUnsavedAction ? unsavedActionLabel(pendingUnsavedAction) : '';
  const currentFilePath = file?.path || selectedPath;
  const pendingMessage =
    pendingUnsavedAction?.kind === 'open'
      ? `当前文件${currentFilePath ? ` ${currentFilePath} ` : ''}有未保存改动。放弃改动并打开 ${pendingActionLabel}？`
      : pendingUnsavedAction?.kind === 'reload'
        ? `当前文件${currentFilePath ? ` ${currentFilePath} ` : ''}有未保存改动。放弃改动并重新加载？`
        : `当前文件${currentFilePath ? ` ${currentFilePath} ` : ''}有未保存改动。放弃改动并关闭面板？`;
  const pendingConfirmText =
    pendingUnsavedAction?.kind === 'open'
      ? '放弃并打开'
      : pendingUnsavedAction?.kind === 'reload'
        ? '放弃并重新加载'
        : '放弃并关闭';
  const diffSummaryText = diff
    ? diff.summary ||
      (diff.files.length > 0
        ? `共 ${diff.files.length} 个文件有未提交改动`
        : '工作区暂无未提交改动')
    : diffError
      ? '改动摘要加载失败'
      : '正在加载改动…';

  return (
    <Modal
      open
      onClose={handleClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={closeButtonRef}
      busy={saving}
      ariaBusy={saving || rootLoading || diffLoading || diffRefreshing}
      overlayClassName="ao-files-overlay"
      dialogClassName="ao-modal--xl ao-files-dialog"
      testId="main-session-files-panel"
    >
      <div className="ao-files-panel">
        <header className="ao-files-header">
          <div className="ao-files-header__copy">
            <span className="ao-files-eyebrow">主会话工作区</span>
            <h2 id={titleId}>文件与改动</h2>
            <p id={descriptionId}>工作区：{workspaceLabel}</p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="ao-files-button is-quiet"
            aria-label="关闭文件与改动面板"
            title="关闭文件与改动面板"
            disabled={saving}
            data-testid="files-panel-close"
            onClick={handleClose}
          >
            关闭
          </button>
        </header>

        <div className="ao-files-tabs" role="tablist" aria-label="文件与改动视图">
          <button
            id={treeTabId}
            type="button"
            role="tab"
            className="ao-files-tab"
            aria-selected={activeTab === 'tree'}
            aria-controls={treePanelId}
            disabled={saving}
            data-testid="files-tab-tree"
            onClick={() => handleTabChange('tree')}
          >
            文件
          </button>
          <button
            id={changesTabId}
            type="button"
            role="tab"
            className="ao-files-tab"
            aria-selected={activeTab === 'changes'}
            aria-controls={changesPanelId}
            disabled={saving}
            data-testid="files-tab-changes"
            onClick={() => handleTabChange('changes')}
          >
            改动
          </button>
        </div>

        <div className="ao-files-body">
          {pendingUnsavedAction ? (
            <div className="ao-files-unsaved" role="alert" data-testid="files-unsaved-warning">
              <span className="ao-files-unsaved__text">{pendingMessage}</span>
              <div className="ao-files-unsaved__actions">
                <button
                  type="button"
                  className="ao-files-button is-danger is-compact"
                  data-testid="files-unsaved-discard-open"
                  onClick={handleUnsavedConfirm}
                >
                  {pendingConfirmText}
                </button>
                <button
                  type="button"
                  className="ao-files-button is-compact"
                  data-testid="files-unsaved-cancel"
                  onClick={handleUnsavedCancel}
                >
                  取消
                </button>
              </div>
            </div>
          ) : null}

          {activeTab === 'tree' ? (
            <div
              id={treePanelId}
              role="tabpanel"
              aria-labelledby={treeTabId}
              className="ao-files-tree-layout"
            >
              <aside className="ao-files-tree-pane" aria-label="工作区文件树">
                <div className="ao-files-tree-tools">
                  <label className="ao-files-search" htmlFor={searchId}>
                    <span className="ao-files-search__label">搜索文件</span>
                    <input
                      id={searchId}
                      type="search"
                      className="ao-files-search__input"
                      value={searchQuery}
                      placeholder="按名称或路径过滤"
                      autoComplete="off"
                      data-testid="files-search"
                      onChange={(event) => setSearchQuery(event.target.value)}
                    />
                  </label>
                  <p className="ao-files-hint">仅搜索已加载的目录</p>
                </div>

                <div className="ao-files-tree-scroll">
                  {rootLoading ? (
                    <div
                      className="ao-files-state"
                      role="status"
                      aria-busy="true"
                      data-testid="files-tree-loading"
                    >
                      <span className="ao-files-spinner" aria-hidden="true" />
                      <span>正在加载文件…</span>
                    </div>
                  ) : null}

                  {!rootLoading && rootError ? (
                    <div
                      className="ao-files-state is-error"
                      role="alert"
                      data-testid="files-tree-error"
                    >
                      <strong>无法加载文件目录</strong>
                      <p>{rootError}</p>
                      <button
                        type="button"
                        className="ao-files-button is-primary"
                        disabled={rootState?.loading}
                        data-testid="files-tree-retry"
                        onClick={() =>
                          void loadDirectory('', sessionIdRef.current, contextEpochRef.current)
                        }
                      >
                        重试
                      </button>
                    </div>
                  ) : null}

                  {!rootLoading && !rootError ? (
                    <div
                      className="ao-files-tree"
                      role="tree"
                      aria-label="工作区文件"
                      data-testid="files-tree"
                    >
                      {rootState?.loaded && flattenedEntries.length === 0 ? (
                        <div
                          className="ao-files-state"
                          role="status"
                          data-testid="files-tree-empty"
                        >
                          {searchQuery.trim() ? '没有匹配的文件' : '空目录'}
                        </div>
                      ) : null}

                      {flattenedEntries.map(({ entry, depth, expanded, hasLoadedChildren }) => {
                        const directoryState = directories[entry.path];
                        const isDirectory = entry.kind === 'dir';
                        return (
                          <Fragment key={entry.path}>
                            <button
                              type="button"
                              role="treeitem"
                              className={`ao-files-entry${isDirectory ? ' is-dir' : ' is-file'}${
                                !isDirectory && entry.path === selectedPath ? ' is-active' : ''
                              }`}
                              style={{ paddingInlineStart: 8 + depth * 16 }}
                              title={entry.path}
                              aria-level={depth + 1}
                              aria-expanded={isDirectory ? expanded : undefined}
                              aria-current={
                                !isDirectory && entry.path === selectedPath ? 'true' : undefined
                              }
                              disabled={saving}
                              data-testid={`files-entry-${entry.path}`}
                              onClick={() => handleEntryClick(entry)}
                            >
                              <span className="ao-files-entry__chevron" aria-hidden="true">
                                {isDirectory ? (expanded ? '▼' : '▶') : '·'}
                              </span>
                              <span className="ao-files-entry__name">{entry.name}</span>
                              {!isDirectory && typeof entry.size === 'number' ? (
                                <span className="ao-files-entry__size">
                                  {formatFileSize(entry.size)}
                                </span>
                              ) : null}
                            </button>

                            {isDirectory && expanded ? (
                              <>
                                {directoryState?.loading && !directoryState.loaded ? (
                                  <div
                                    className="ao-files-tree-note"
                                    role="status"
                                    style={{ marginLeft: 24 + depth * 16 }}
                                    data-testid={`files-dir-loading-${entry.path}`}
                                  >
                                    正在加载目录…
                                  </div>
                                ) : null}

                                {directoryState?.error ? (
                                  <div
                                    className="ao-files-tree-note is-error"
                                    role="alert"
                                    style={{ marginLeft: 24 + depth * 16 }}
                                    data-testid={`files-dir-error-${entry.path}`}
                                  >
                                    <span>{directoryState.error}</span>
                                    <button
                                      type="button"
                                      className="ao-files-inline-button"
                                      disabled={directoryState.loading}
                                      data-testid={`files-dir-retry-${entry.path}`}
                                      onClick={() =>
                                        void loadDirectory(
                                          entry.path,
                                          sessionIdRef.current,
                                          contextEpochRef.current
                                        )
                                      }
                                    >
                                      重试
                                    </button>
                                  </div>
                                ) : null}

                                {hasLoadedChildren &&
                                directoryState?.loaded &&
                                !directoryState.error &&
                                directoryState.entries.length === 0 ? (
                                  <div
                                    className="ao-files-tree-note"
                                    style={{ marginLeft: 24 + depth * 16 }}
                                    data-testid={`files-dir-empty-${entry.path}`}
                                  >
                                    空目录
                                  </div>
                                ) : null}
                              </>
                            ) : null}
                          </Fragment>
                        );
                      })}

                      {truncatedDirectory ? (
                        <div
                          className="ao-files-truncated"
                          role="status"
                          data-testid="files-tree-truncated"
                        >
                          目录条目过多，仅显示前{' '}
                          {truncatedDirectory[1].limit ?? truncatedDirectory[1].entries.length} 项
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </aside>

              <section className="ao-files-editor-pane" aria-label="文件编辑器">
                {readOnly ? (
                  <div
                    className="ao-files-readonly-note"
                    role="status"
                    data-testid="files-readonly-note"
                  >
                    只读模式：归档会话不能保存文件。
                  </div>
                ) : null}

                {!file && !selectedPath && !fileLoading ? (
                  <div
                    className="ao-files-editor-empty"
                    role="status"
                    data-testid="files-editor-empty"
                  >
                    从左侧选择文件查看或编辑
                  </div>
                ) : null}

                {file || selectedPath || fileLoading ? (
                  <>
                    <header className="ao-files-editor-header">
                      <div className="ao-files-editor-identity">
                        <code
                          className="ao-files-editor-path"
                          title={file?.path || selectedPath}
                          data-testid="files-editor-path"
                        >
                          {file?.path || selectedPath || '正在读取文件'}
                        </code>
                        <span className="ao-files-badge">
                          {languageLabel(file?.language || file?.path || selectedPath)}
                        </span>
                        {file ? (
                          <span className="ao-files-size">{formatFileSize(file.size)}</span>
                        ) : null}
                        {dirty ? (
                          <span className="ao-files-dirty-tag" data-testid="files-editor-dirty">
                            未保存
                          </span>
                        ) : null}
                      </div>
                      <div className="ao-files-editor-actions">
                        <button
                          type="button"
                          className="ao-files-button is-primary"
                          disabled={!file || !dirty || readOnly || saving}
                          aria-busy={saving || undefined}
                          data-testid="files-editor-save"
                          onClick={() => void handleSave()}
                        >
                          {saving ? '保存中…' : '保存'}
                        </button>
                        <button
                          type="button"
                          className="ao-files-button"
                          disabled={!file || !dirty || saving}
                          data-testid="files-editor-discard"
                          onClick={handleDiscardEditor}
                        >
                          放弃
                        </button>
                        <button
                          type="button"
                          className="ao-files-button"
                          disabled={(!file && !selectedPath) || fileLoading || saving}
                          data-testid="files-editor-reload"
                          onClick={requestReload}
                        >
                          重新加载
                        </button>
                      </div>
                    </header>

                    {fileLoading ? (
                      <div
                        className="ao-files-state"
                        role="status"
                        aria-busy="true"
                        data-testid="files-editor-loading"
                      >
                        <span className="ao-files-spinner" aria-hidden="true" />
                        <span>正在读取文件…</span>
                      </div>
                    ) : null}

                    {editorError ? (
                      <div
                        className="ao-files-alert"
                        role="alert"
                        data-error-code={editorErrorCode || undefined}
                        data-testid="files-editor-error"
                      >
                        <span>{editorError}</span>
                      </div>
                    ) : null}

                    {saveSuccess ? (
                      <div
                        className="ao-files-success"
                        role="status"
                        data-testid="files-editor-success"
                      >
                        {saveSuccess}
                      </div>
                    ) : null}

                    {file && !fileLoading ? (
                      <textarea
                        className="ao-files-textarea"
                        aria-label={`${file.path} 文件内容`}
                        spellCheck={false}
                        value={file.content}
                        readOnly={readOnly || saving}
                        aria-readonly={readOnly || saving || undefined}
                        data-testid="files-editor"
                        onChange={(event) => {
                          const value = event.target.value;
                          setFile((previous) =>
                            previous ? { ...previous, content: value } : previous
                          );
                          if (saveSuccess) setSaveSuccess('');
                        }}
                        onKeyDown={handleEditorKeyDown}
                      />
                    ) : null}
                  </>
                ) : null}
              </section>
            </div>
          ) : (
            <div
              id={changesPanelId}
              role="tabpanel"
              aria-labelledby={changesTabId}
              className="ao-files-changes"
            >
              <div className="ao-files-changes-toolbar">
                <div className="ao-files-changes-summary" data-testid="files-changes-summary">
                  <p>{diffSummaryText}</p>
                  {diff?.stat ? (
                    <pre className="ao-files-stat" tabIndex={0}>
                      {diff.stat}
                    </pre>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="ao-files-button"
                  disabled={diffLoading || diffRefreshing}
                  aria-busy={diffLoading || diffRefreshing || undefined}
                  data-testid="files-changes-refresh"
                  onClick={handleRefreshDiff}
                >
                  {diffLoading || diffRefreshing ? (
                    <span className="ao-files-spinner" aria-hidden="true" />
                  ) : null}
                  <span>{diffRefreshing ? '刷新中…' : diffLoading ? '加载中…' : '刷新'}</span>
                </button>
              </div>

              {diffLoading ? (
                <div
                  className="ao-files-state"
                  role="status"
                  aria-busy="true"
                  data-testid="files-changes-loading"
                >
                  <span className="ao-files-spinner" aria-hidden="true" />
                  <span>正在加载改动…</span>
                </div>
              ) : null}

              {!diffLoading && diffError && !diffLoaded ? (
                <div
                  className="ao-files-state is-error"
                  role="alert"
                  data-testid="files-changes-error"
                >
                  <strong>无法加载改动</strong>
                  <p>{diffError}</p>
                  <button
                    type="button"
                    className="ao-files-button is-primary"
                    disabled={diffLoading || diffRefreshing}
                    data-testid="files-changes-retry"
                    onClick={handleRefreshDiff}
                  >
                    重试
                  </button>
                </div>
              ) : null}

              {!diffLoading && diffError && diffLoaded ? (
                <div
                  className="ao-files-tree-note is-error"
                  role="alert"
                  data-testid="files-changes-error"
                >
                  <span>{diffError}</span>
                  <button
                    type="button"
                    className="ao-files-inline-button"
                    disabled={diffLoading || diffRefreshing}
                    data-testid="files-changes-retry"
                    onClick={handleRefreshDiff}
                  >
                    重试
                  </button>
                </div>
              ) : null}

              {!diffLoading && !diffError && diffLoaded && (!diff || diff.files.length === 0) ? (
                <div className="ao-files-state" role="status" data-testid="files-changes-empty">
                  工作区暂无未提交改动
                </div>
              ) : null}

              {diff && diff.files.length > 0 ? (
                <>
                  {diffRefreshing ? (
                    <div
                      className="ao-files-tree-note"
                      role="status"
                      aria-busy="true"
                      data-testid="files-changes-loading"
                    >
                      <span className="ao-files-spinner" aria-hidden="true" />
                      <span>正在刷新改动…</span>
                    </div>
                  ) : null}

                  <div className="ao-files-changes-layout">
                    <div className="ao-files-changes-sidebar">
                      <ul className="ao-files-changes-list" data-testid="files-changes-list">
                        {diff.files.map((diffFile) => {
                          const lineCounts = countPatchLines(
                            typeof diffFile.patch === 'string' ? diffFile.patch : ''
                          );
                          const selected = diffFile.path === selectedDiffFile?.path;
                          return (
                            <li key={diffFile.path}>
                              <button
                                type="button"
                                className="ao-files-change-file"
                                aria-pressed={selected}
                                data-testid={`files-changes-file-${diffFile.path}`}
                                onClick={() => setSelectedDiffPath(diffFile.path)}
                              >
                                <code className="ao-files-change-file__path">{diffFile.path}</code>
                                <span className="ao-files-change-file__meta">
                                  <span className="ao-files-change-file__status">
                                    {diffFileStatusLabel(diffFile.status)}
                                  </span>
                                  <span className="ao-files-change-file__count is-add">
                                    +{lineCounts.additions}
                                  </span>
                                  <span className="ao-files-change-file__count is-del">
                                    -{lineCounts.deletions}
                                  </span>
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>

                    <section className="ao-files-changes-detail" aria-label="逐文件 diff">
                      {selectedDiffFile ? (
                        <>
                          <header className="ao-files-changes-detail__head">
                            <code className="ao-files-changes-detail__path">
                              {selectedDiffFile.path}
                            </code>
                            <span className="ao-files-badge">
                              {diffFileStatusLabel(selectedDiffFile.status)}
                            </span>
                          </header>
                          <div className="ao-files-changes-detail__body">
                            {selectedDiffTruncated ? (
                              <div
                                className="ao-files-truncated"
                                role="status"
                                data-testid="files-changes-truncated"
                              >
                                diff 过长已截断
                              </div>
                            ) : null}
                            {selectedPatch.trim() ? (
                              <pre
                                className="ao-files-patch"
                                tabIndex={0}
                                data-testid="files-changes-patch"
                              >
                                {selectedPatch}
                              </pre>
                            ) : (
                              <div
                                className="ao-files-state"
                                role="status"
                                data-testid="files-changes-no-patch"
                              >
                                该文件暂无文本 diff（可能是二进制、空文件或过大）
                              </div>
                            )}
                          </div>
                        </>
                      ) : null}
                    </section>
                  </div>
                </>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
