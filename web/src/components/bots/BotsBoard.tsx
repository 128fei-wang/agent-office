import { useCallback, useEffect, useId, useRef, useState, type ComponentType } from 'react';
import { api } from '../../api/client';
import { Modal } from '../modal/Modal';
import { BotCard } from './BotCard';
import {
  BOT_AGENT_KINDS,
  BOT_PERMISSION_MODES,
  BOT_STATUS_FILTERS,
  automationTriggerText,
  botAvatarText,
  botCounts,
  botStatusLabel,
  botStatusTone,
  boundAutomations,
  filterBots,
  formatBotTime,
  loadBotsFilterState,
  runStatusLabel,
  runStatusTone,
  saveBotsFilterState,
  type AutomationLite,
  type BotDraft,
  type BotEditorComponentProps,
  type BotRecord,
  type BotRunRow,
  type BotStatusFilter,
  type BotTemplate,
  type WorkspaceLite
} from './botsUtils';
import './bots.css';

export interface BotsBoardProps {
  open: boolean;
  onClose: () => void;
  onStartChat?: (bot: BotRecord) => void | Promise<void>;
  editorComponent?: ComponentType<BotEditorComponentProps>;
}

interface EditorState {
  mode: 'create' | 'edit';
  bot: BotRecord | null;
}

const ACTION_ERROR_FALLBACK = '操作失败，请重试';
const LOAD_ERROR_FALLBACK = '加载失败，请重试';

function apiErrorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return fallback;
}

function agentKindLabel(id: string): string {
  return BOT_AGENT_KINDS.find((kind) => kind.id === id)?.label || id || '未知';
}

function permissionModeLabel(id: string): string {
  return BOT_PERMISSION_MODES.find((mode) => mode.id === id)?.label || id || '未知';
}

export function BotsBoard({ open, onClose, onStartChat, editorComponent }: BotsBoardProps) {
  const Editor = editorComponent;
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  const [bots, setBots] = useState<BotRecord[]>([]);
  const [templates, setTemplates] = useState<BotTemplate[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceLite[]>([]);
  const [automations, setAutomations] = useState<AutomationLite[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<BotStatusFilter>('all');
  const [selectedId, setSelectedId] = useState('');

  const [runs, setRuns] = useState<BotRunRow[]>([]);
  const [runsError, setRunsError] = useState('');
  const [runsNonce, setRunsNonce] = useState(0);

  const [detailError, setDetailError] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [editorState, setEditorState] = useState<EditorState | null>(null);
  const [editorError, setEditorError] = useState('');
  const [editorBusy, setEditorBusy] = useState(false);

  const mountedRef = useRef(true);
  const openRef = useRef(open);
  openRef.current = open;
  const loadRequestRef = useRef(0);
  const runsRequestRef = useRef(0);
  const chatBusyRef = useRef(false);
  const toggleBusyRef = useRef(false);
  const deleteBusyRef = useRef(false);
  const editorBusyRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadAll = useCallback(async () => {
    const requestId = loadRequestRef.current + 1;
    loadRequestRef.current = requestId;
    setLoading(true);
    setLoadError('');
    try {
      const [botsResult, workspacesResult, automationsResult] = await Promise.allSettled([
        api.listBots(),
        api.listWorkspaces(),
        api.listAutomations()
      ]);
      if (!mountedRef.current || !openRef.current || requestId !== loadRequestRef.current) {
        return;
      }

      if (botsResult.status === 'rejected') {
        setLoadError(apiErrorMessage(botsResult.reason, LOAD_ERROR_FALLBACK));
      } else {
        const payload = botsResult.value;
        const nextBots = Array.isArray(payload?.bots) ? payload.bots : [];
        setBots(nextBots);
        setTemplates(Array.isArray(payload?.templates) ? payload.templates : []);
        setSelectedId((current) =>
          current && nextBots.some((bot) => bot.id === current) ? current : ''
        );
      }

      if (workspacesResult.status === 'fulfilled') {
        const list = Array.isArray(workspacesResult.value?.workspaces)
          ? workspacesResult.value.workspaces
          : [];
        setWorkspaces(
          list.map((workspace) => ({
            id: workspace.id,
            name: workspace.name || workspace.id
          }))
        );
      } else {
        setWorkspaces([]);
      }

      if (automationsResult.status === 'fulfilled') {
        const list = Array.isArray(automationsResult.value?.automations)
          ? automationsResult.value.automations
          : [];
        setAutomations(
          list.map((automation) => ({
            id: automation.id,
            name: automation.name || automation.id,
            enabled: automation.enabled,
            description: automation.description,
            trigger: automation.trigger
          }))
        );
      } else {
        setAutomations([]);
      }
    } finally {
      if (requestId === loadRequestRef.current && mountedRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const savedFilters = loadBotsFilterState();
    setQuery(savedFilters.query);
    setStatusFilter(savedFilters.status);
    setSelectedId('');
    setRuns([]);
    setRunsError('');
    setDetailError('');
    setConfirmDelete(false);
    setEditorState(null);
    setEditorError('');
    void loadAll();
  }, [open, loadAll]);

  useEffect(() => {
    if (!open) return;
    saveBotsFilterState({ query, status: statusFilter });
  }, [open, query, statusFilter]);

  useEffect(() => {
    if (!open || !selectedId) {
      setRuns([]);
      setRunsError('');
      return;
    }
    const requestId = runsRequestRef.current + 1;
    runsRequestRef.current = requestId;
    setRuns([]);
    setRunsError('');
    void api
      .listBotRuns(selectedId)
      .then((response) => {
        if (!mountedRef.current || requestId !== runsRequestRef.current) return;
        setRuns(Array.isArray(response?.runs) ? response.runs : []);
      })
      .catch((err) => {
        if (!mountedRef.current || requestId !== runsRequestRef.current) return;
        setRunsError(apiErrorMessage(err, LOAD_ERROR_FALLBACK));
      });
  }, [open, selectedId, runsNonce]);

  function handleRefresh(): void {
    setRunsNonce((value) => value + 1);
    void loadAll();
  }

  function selectBot(botId: string): void {
    setSelectedId(botId);
    setDetailError('');
    setConfirmDelete(false);
  }

  function openEditor(next: EditorState): void {
    if (!Editor) return;
    setEditorState(next);
    setEditorError('');
    setDetailError('');
    setConfirmDelete(false);
  }

  function closeEditor(): void {
    if (editorBusyRef.current) return;
    setEditorState(null);
    setEditorError('');
  }

  function replaceBot(updated: BotRecord): void {
    setBots((current) => current.map((item) => (item.id === updated.id ? updated : item)));
  }

  function applyUpdatedBot(updated: BotRecord): void {
    replaceBot(updated);
    setEditorState((current) => (current && current.bot ? { ...current, bot: updated } : current));
  }

  async function handleEditorSubmit(draft: BotDraft): Promise<void> {
    if (!editorState || editorBusyRef.current) return;
    editorBusyRef.current = true;
    setEditorBusy(true);
    setEditorError('');
    try {
      if (editorState.mode === 'create') {
        const response = await api.createBot(draft);
        const created = response?.bot;
        if (!created) throw new Error(ACTION_ERROR_FALLBACK);
        setBots((current) => [created, ...current.filter((item) => item.id !== created.id)]);
        setSelectedId(created.id);
        setConfirmDelete(false);
        setDetailError('');
        setEditorState(null);
        setRunsNonce((value) => value + 1);
      } else {
        const target = editorState.bot;
        if (!target) {
          setEditorState(null);
          return;
        }
        const response = await api.updateBot(target.id, draft);
        const updated = response?.bot;
        if (!updated) throw new Error(ACTION_ERROR_FALLBACK);
        replaceBot(updated);
        setEditorState(null);
      }
    } catch (err) {
      setEditorError(apiErrorMessage(err, ACTION_ERROR_FALLBACK));
    } finally {
      editorBusyRef.current = false;
      setEditorBusy(false);
    }
  }

  async function handleWriteMemory(mode: 'append' | 'overwrite', content: string): Promise<void> {
    const target = editorState?.bot;
    if (!target || editorBusyRef.current) return;
    editorBusyRef.current = true;
    setEditorBusy(true);
    setEditorError('');
    try {
      const response = await api.writeBotMemory(target.id, { mode, content });
      const updated = response?.bot;
      if (!updated) throw new Error(ACTION_ERROR_FALLBACK);
      applyUpdatedBot(updated);
    } catch (err) {
      setEditorError(apiErrorMessage(err, ACTION_ERROR_FALLBACK));
    } finally {
      editorBusyRef.current = false;
      setEditorBusy(false);
    }
  }

  async function handleBindAutomation(automationId: string): Promise<void> {
    const target = editorState?.bot;
    if (!target || editorBusyRef.current) return;
    editorBusyRef.current = true;
    setEditorBusy(true);
    setEditorError('');
    try {
      const response = await api.bindBotAutomation(target.id, automationId);
      const updated = response?.bot;
      if (!updated) throw new Error(ACTION_ERROR_FALLBACK);
      applyUpdatedBot(updated);
    } catch (err) {
      setEditorError(apiErrorMessage(err, ACTION_ERROR_FALLBACK));
    } finally {
      editorBusyRef.current = false;
      setEditorBusy(false);
    }
  }

  async function handleUnbindAutomation(automationId: string): Promise<void> {
    const target = editorState?.bot;
    if (!target || editorBusyRef.current) return;
    editorBusyRef.current = true;
    setEditorBusy(true);
    setEditorError('');
    try {
      const response = await api.unbindBotAutomation(target.id, automationId);
      const updated = response?.bot;
      if (!updated) throw new Error(ACTION_ERROR_FALLBACK);
      applyUpdatedBot(updated);
    } catch (err) {
      setEditorError(apiErrorMessage(err, ACTION_ERROR_FALLBACK));
    } finally {
      editorBusyRef.current = false;
      setEditorBusy(false);
    }
  }

  async function handleChat(bot: BotRecord): Promise<void> {
    if (!onStartChat || !bot.enabled || chatBusyRef.current) return;
    chatBusyRef.current = true;
    setChatBusy(true);
    setDetailError('');
    try {
      await onStartChat(bot);
    } catch (err) {
      setDetailError(apiErrorMessage(err, ACTION_ERROR_FALLBACK));
    } finally {
      chatBusyRef.current = false;
      setChatBusy(false);
    }
  }

  async function handleToggle(bot: BotRecord): Promise<void> {
    if (toggleBusyRef.current) return;
    toggleBusyRef.current = true;
    setToggleBusy(true);
    setDetailError('');
    try {
      const response = bot.enabled ? await api.disableBot(bot.id) : await api.enableBot(bot.id);
      const updated = response?.bot;
      if (!updated) throw new Error(ACTION_ERROR_FALLBACK);
      replaceBot(updated);
    } catch (err) {
      setDetailError(apiErrorMessage(err, ACTION_ERROR_FALLBACK));
    } finally {
      toggleBusyRef.current = false;
      setToggleBusy(false);
    }
  }

  async function handleDelete(bot: BotRecord): Promise<void> {
    if (deleteBusyRef.current) return;
    deleteBusyRef.current = true;
    setDeleteBusy(true);
    setDetailError('');
    try {
      await api.deleteBot(bot.id);
      setBots((current) => current.filter((item) => item.id !== bot.id));
      setSelectedId((current) => (current === bot.id ? '' : current));
      setConfirmDelete(false);
      setRuns([]);
      setRunsError('');
    } catch (err) {
      setDetailError(apiErrorMessage(err, ACTION_ERROR_FALLBACK));
    } finally {
      deleteBusyRef.current = false;
      setDeleteBusy(false);
    }
  }

  const busy = loading || chatBusy || toggleBusy || deleteBusy || editorBusy;
  const counts = botCounts(bots);
  const visibleBots = filterBots(bots, query, statusFilter);
  const selectedBot = bots.find((bot) => bot.id === selectedId) || null;
  const selectedTemplateName = selectedBot
    ? templates.find((template) => template.id === selectedBot.templateId)?.name || ''
    : '';
  const selectedBound = selectedBot ? boundAutomations(selectedBot, automations) : [];
  const showingEditor = Boolean(editorState && Editor);

  return (
    <Modal
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={closeButtonRef}
      dialogClassName="ao-bots-dialog ao-modal--lg"
      overlayClassName="ao-bots-overlay"
      testId="bots-board"
      ariaBusy={busy || undefined}
    >
      <div className="ao-bots-shell">
        <header className="ao-bots-header">
          <div className="ao-bots-heading">
            <h2 id={titleId}>AI 同事</h2>
            <p id={descriptionId}>从模板创建 AI 同事，绑定自动化并一键对话</p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="ao-bots-close"
            aria-label="关闭 AI 同事面板"
            title="关闭 AI 同事面板"
            data-testid="bots-close"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        {showingEditor && editorState && Editor ? (
          <div className="ao-bots-body is-editor">
            <Editor
              open
              mode={editorState.mode}
              bot={editorState.bot}
              templates={templates}
              workspaces={workspaces}
              automations={automations}
              busy={editorBusy}
              error={editorError}
              onClose={closeEditor}
              onSubmit={handleEditorSubmit}
              onWriteMemory={handleWriteMemory}
              onBindAutomation={handleBindAutomation}
              onUnbindAutomation={handleUnbindAutomation}
            />
          </div>
        ) : (
          <div className="ao-bots-body">
            <div className="ao-bots-toolbar">
              <div className="ao-bots-toolbar-actions">
                <button
                  type="button"
                  className="ao-bots-button"
                  data-testid="bots-refresh"
                  aria-busy={loading || undefined}
                  onClick={handleRefresh}
                >
                  {loading ? '刷新中…' : '刷新'}
                </button>
                <button
                  type="button"
                  className="ao-bots-button is-primary"
                  data-testid="bots-create"
                  disabled={!Editor}
                  onClick={() => openEditor({ mode: 'create', bot: null })}
                >
                  新建同事
                </button>
              </div>
              <div className="ao-bots-counts" data-testid="bots-counts" aria-live="polite">
                共 {counts.total} 位 · 启用 {counts.enabled} · 停用 {counts.disabled}
              </div>
            </div>

            {loadError ? (
              <div className="ao-bots-alert" role="alert" data-testid="bots-error">
                <span>{loadError}</span>
                <button type="button" className="ao-bots-button" onClick={handleRefresh}>
                  重试
                </button>
              </div>
            ) : null}

            <div className="ao-bots-layout">
              <section className="ao-bots-column ao-bots-left" aria-label="AI 同事列表">
                <input
                  type="search"
                  className="ao-bots-search"
                  data-testid="bots-search"
                  aria-label="搜索 AI 同事"
                  placeholder="搜索名称、职责或模板"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
                <div className="ao-bots-filters" role="group" aria-label="按状态筛选">
                  {BOT_STATUS_FILTERS.map((filter) => (
                    <button
                      key={filter.id}
                      type="button"
                      className={`ao-bots-filter${statusFilter === filter.id ? ' is-active' : ''}`}
                      data-testid={`bot-filter-${filter.id}`}
                      aria-pressed={statusFilter === filter.id}
                      onClick={() => setStatusFilter(filter.id)}
                    >
                      {filter.label}
                    </button>
                  ))}
                </div>
                {visibleBots.length ? (
                  <div className="ao-bots-list" data-testid="bots-list">
                    {visibleBots.map((bot) => (
                      <BotCard
                        key={bot.id}
                        bot={bot}
                        templateName={
                          templates.find((template) => template.id === bot.templateId)?.name
                        }
                        automations={automations}
                        selected={selectedId === bot.id}
                        busy={busy}
                        onSelect={() => selectBot(bot.id)}
                        onToggle={() => handleToggle(bot)}
                        onChat={() => handleChat(bot)}
                      />
                    ))}
                  </div>
                ) : bots.length ? (
                  <p className="ao-bots-muted ao-bots-list-empty" data-testid="bots-list-empty">
                    <span className="ao-empty-star" aria-hidden="true">
                      ✦
                    </span>
                    没有匹配的同事
                  </p>
                ) : null}
              </section>

              <section className="ao-bots-column ao-bots-right" aria-label="AI 同事详情">
                {selectedBot ? (
                  <div className="ao-bots-detail" data-testid="bot-detail">
                    <header className="ao-bots-detail-head">
                      <span className="ao-bots-avatar" aria-hidden="true">
                        {botAvatarText(selectedBot)}
                      </span>
                      <div className="ao-bots-detail-heading">
                        <div className="ao-bots-detail-title-row">
                          <h3 data-testid="bot-detail-name">{selectedBot.name}</h3>
                          <span
                            className={`ao-bots-badge is-${botStatusTone(selectedBot)}`}
                            data-testid="bot-detail-status"
                            data-tone={botStatusTone(selectedBot)}
                          >
                            {botStatusLabel(selectedBot)}
                          </span>
                        </div>
                        <p className="ao-bots-detail-purpose">
                          {selectedBot.purpose || '（未填写职责）'}
                        </p>
                      </div>
                    </header>

                    <div className="ao-bots-detail-meta">
                      <span>
                        模板：
                        {selectedTemplateName || selectedBot.templateId || '未选模板'}
                      </span>
                      <span>Agent：{agentKindLabel(selectedBot.agentKind)}</span>
                      <span>模型：{selectedBot.model || '默认'}</span>
                      <span>权限：{permissionModeLabel(selectedBot.permissionMode)}</span>
                    </div>

                    <div className="ao-bots-detail-block">
                      <h4>SOUL.md</h4>
                      <pre className="ao-bots-doc" data-testid="bot-soul">
                        {selectedBot.soul || '（空）'}
                      </pre>
                    </div>

                    <div className="ao-bots-detail-block">
                      <h4>MEMORY.md</h4>
                      <pre className="ao-bots-doc" data-testid="bot-memory">
                        {selectedBot.memory || '（空）'}
                      </pre>
                    </div>

                    <div className="ao-bots-detail-block" data-testid="bot-detail-automations">
                      <h4>已绑定自动化</h4>
                      {selectedBound.length ? (
                        <ul className="ao-bots-automation-list">
                          {selectedBound.map((automation) => (
                            <li key={automation.id} className="ao-bots-automation-item">
                              <span className="ao-bots-automation-name">{automation.name}</span>
                              <span className="ao-bots-automation-trigger">
                                {automationTriggerText(automation.trigger)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="ao-bots-muted">未绑定自动化</p>
                      )}
                    </div>

                    <div className="ao-bots-runs" data-testid="bot-runs">
                      <h4>运行记录</h4>
                      {runsError ? (
                        <p
                          className="ao-bots-field-error"
                          role="alert"
                          data-testid="bot-runs-error"
                        >
                          {runsError}
                        </p>
                      ) : runs.length ? (
                        <div className="ao-bots-run-list">
                          {runs.map((run) => {
                            const tone = runStatusTone(run.status);
                            const time = formatBotTime(run.createdAt);
                            return (
                              <article
                                key={run.id}
                                className={`ao-bot-run is-${tone}`}
                                data-testid="bot-run"
                                data-run-id={run.id}
                                data-status={run.status}
                                data-tone={tone}
                              >
                                <div className="ao-bot-run-head">
                                  <span className={`ao-bots-badge is-${tone}`}>
                                    {runStatusLabel(run.status)}
                                  </span>
                                  {time ? (
                                    <time className="ao-bot-run-time" dateTime={run.createdAt}>
                                      {time}
                                    </time>
                                  ) : null}
                                  <span className="ao-bot-run-automation">
                                    {run.automationName || run.automationId}
                                  </span>
                                </div>
                                {run.error ? <p className="ao-bot-run-error">{run.error}</p> : null}
                              </article>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="ao-bots-muted" data-testid="bot-runs-empty">
                          暂无运行记录
                        </p>
                      )}
                    </div>

                    {detailError ? (
                      <p
                        className="ao-bots-field-error"
                        role="alert"
                        data-testid="bot-detail-error"
                      >
                        {detailError}
                      </p>
                    ) : null}

                    <div className="ao-bots-actions">
                      <button
                        type="button"
                        className="ao-bots-button is-primary"
                        data-testid="bot-detail-chat"
                        disabled={!selectedBot.enabled || busy || !onStartChat}
                        onClick={() => {
                          void handleChat(selectedBot);
                        }}
                      >
                        对话
                      </button>
                      <button
                        type="button"
                        className="ao-bots-button"
                        data-testid="bot-detail-edit"
                        disabled={!Editor || busy}
                        onClick={() => openEditor({ mode: 'edit', bot: selectedBot })}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="ao-bots-button"
                        data-testid="bot-detail-toggle"
                        disabled={busy}
                        onClick={() => {
                          void handleToggle(selectedBot);
                        }}
                      >
                        {selectedBot.enabled ? '停用' : '启用'}
                      </button>
                      <button
                        type="button"
                        className="ao-bots-button is-danger"
                        data-testid="bot-detail-delete"
                        disabled={busy}
                        onClick={() => {
                          setConfirmDelete(true);
                          setDetailError('');
                        }}
                      >
                        删除
                      </button>
                    </div>

                    {confirmDelete ? (
                      <div className="ao-bots-confirm" data-testid="bot-delete-confirm-panel">
                        <p>确认删除这位同事？已绑定的自动化不会被删除。</p>
                        <div className="ao-bots-confirm-actions">
                          <button
                            type="button"
                            className="ao-bots-button is-danger"
                            data-testid="bot-delete-confirm"
                            disabled={busy}
                            onClick={() => {
                              void handleDelete(selectedBot);
                            }}
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            className="ao-bots-button"
                            data-testid="bot-delete-cancel"
                            disabled={deleteBusy}
                            onClick={() => setConfirmDelete(false)}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <div className="ao-bots-empty" data-testid="bots-empty">
                    <span className="ao-empty-star" aria-hidden="true">
                      ✦
                    </span>
                    {bots.length === 0 ? (
                      <>
                        <p>还没有 AI 同事，点击「新建同事」开始</p>
                        <p className="ao-empty-poem" aria-hidden="true">
                          星辰记录过去，而我推倒重演。
                        </p>
                        <button
                          type="button"
                          className="ao-bots-button is-primary"
                          data-testid="bots-empty-create"
                          disabled={!Editor}
                          onClick={() => openEditor({ mode: 'create', bot: null })}
                        >
                          新建同事
                        </button>
                      </>
                    ) : (
                      <p>选择一位同事查看详情</p>
                    )}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
