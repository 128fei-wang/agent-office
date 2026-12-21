import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import type { WorkflowAsk, WorkflowDefinition, WorkflowRun } from '../../api/types';
import { formatTime } from '../../utils/format';
import { Modal } from '../modal/Modal';
import {
  appendWorkflowStepTemplate,
  answerFromWorkflowForm,
  BRANCH_WORKFLOW_STEPS_TEMPLATE,
  canRetryWorkflowRun,
  createWorkflowIdempotencyKey,
  DEFAULT_WORKFLOW_STEPS_JSON,
  formatWorkflowSchedule,
  isTerminalWorkflowStatus,
  mergeWorkflowRun,
  PARALLEL_WORKFLOW_STEPS_TEMPLATE,
  PR_TRIGGER_TEMPLATE,
  parseWorkflowCreateForm,
  summarizePrTrigger,
  summarizeWorkflowSteps,
  workflowDefinitionToForm,
  workflowErrorText,
  workflowStatusLabel,
  workflowStatusTone,
  workflowTriggerLabel,
  type WorkflowFormValues
} from './workflowUtils';
import './workflows.css';

export interface WorkflowsPanelProps {
  open: boolean;
  onClose: () => void;
}

interface AskDraft {
  selected: string;
  custom: string;
  reason: string;
}

const EMPTY_FORM: WorkflowFormValues = {
  name: '',
  description: '',
  workspace: '',
  everySeconds: '',
  timeoutSeconds: '',
  maxConcurrency: '1',
  stepsJson: DEFAULT_WORKFLOW_STEPS_JSON,
  prTriggerJson: ''
};

const EMPTY_ASK_DRAFT: AskDraft = {
  selected: '',
  custom: '',
  reason: ''
};

function removeKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

function runProgressText(run: WorkflowRun): string {
  const steps = Array.isArray(run.stepStates) ? run.stepStates : [];
  if (!steps.length) return '';
  const leafSteps: Array<{ status?: string }> = [];
  const visit = (rows: Array<{ status?: string; children?: unknown }>) => {
    for (const row of rows) {
      const children = Array.isArray(row.children)
        ? (row.children as Array<{ status?: string; children?: unknown }>)
        : [];
      if (children.length) visit(children);
      else leafSteps.push(row);
    }
  };
  visit(steps);
  const total = leafSteps.length || steps.length;
  const done = leafSteps.filter((step) => step.status === 'succeeded').length;
  const failed = leafSteps.filter((step) => step.status === 'failed').length;
  const skipped = leafSteps.filter((step) => step.status === 'skipped').length;
  const suffix = failed ? ` · 失败 ${failed}` : '';
  const skippedSuffix = skipped ? ` · 跳过 ${skipped}` : '';
  return `${done}/${total} 步已完成${suffix}${skippedSuffix}`;
}

export function WorkflowsPanel({ open, onClose }: WorkflowsPanelProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const formId = `${baseId}-form`;
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const [definitions, setDefinitions] = useState<WorkflowDefinition[]>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [asks, setAsks] = useState<WorkflowAsk[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');

  const [createOpen, setCreateOpen] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [form, setForm] = useState<WorkflowFormValues>(EMPTY_FORM);
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState('');
  const createBusyRef = useRef(false);

  const [tokenViews, setTokenViews] = useState<Record<string, string>>({});
  const [tokenBusy, setTokenBusy] = useState<Record<string, boolean>>({});
  const [tokenErrors, setTokenErrors] = useState<Record<string, string>>({});
  const [confirmRotateId, setConfirmRotateId] = useState('');
  const tokenBusyRef = useRef<Set<string>>(new Set());

  const [confirmDeleteId, setConfirmDeleteId] = useState('');
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});
  const [deleteErrors, setDeleteErrors] = useState<Record<string, string>>({});
  const deletingIdsRef = useRef<Set<string>>(new Set());

  const [startingIds, setStartingIds] = useState<Record<string, boolean>>({});
  const [startErrors, setStartErrors] = useState<Record<string, string>>({});
  const startingIdsRef = useRef<Set<string>>(new Set());
  const startKeysRef = useRef<Record<string, string>>({});

  const [cancellingIds, setCancellingIds] = useState<Record<string, boolean>>({});
  const [cancelErrors, setCancelErrors] = useState<Record<string, string>>({});
  const cancellingIdsRef = useRef<Set<string>>(new Set());

  const [retryingIds, setRetryingIds] = useState<Record<string, boolean>>({});
  const [retryErrors, setRetryErrors] = useState<Record<string, string>>({});
  const retryingIdsRef = useRef<Set<string>>(new Set());
  const retryKeysRef = useRef<Record<string, string>>({});

  const [askDrafts, setAskDrafts] = useState<Record<string, AskDraft>>({});
  const [askBusy, setAskBusy] = useState<Record<string, boolean>>({});
  const [askErrors, setAskErrors] = useState<Record<string, string>>({});
  const askBusyRef = useRef<Set<string>>(new Set());

  const mountedRef = useRef(true);
  const loadInFlightRef = useRef(false);
  const loadRequestRef = useRef(0);

  function supersedePendingLoad(): void {
    loadRequestRef.current += 1;
    loadInFlightRef.current = false;
    if (mountedRef.current) {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadAll = useCallback(async (silent = false) => {
    if (loadInFlightRef.current) return;
    loadInFlightRef.current = true;
    const requestId = loadRequestRef.current + 1;
    loadRequestRef.current = requestId;
    if (!silent) setRefreshing(true);
    setLoadError('');
    try {
      const [definitionResponse, runResponse, askResponse] = await Promise.all([
        api.listWorkflows(),
        api.listWorkflowRuns({ limit: 100 }),
        api.listWorkflowAsks()
      ]);
      if (!mountedRef.current || !openRef.current || requestId !== loadRequestRef.current) return;
      setDefinitions(
        Array.isArray(definitionResponse.workflows) ? definitionResponse.workflows : []
      );
      setRuns(Array.isArray(runResponse.runs) ? runResponse.runs : []);
      setAsks(Array.isArray(askResponse.asks) ? askResponse.asks : []);
      setLoaded(true);
    } catch (err) {
      if (!mountedRef.current || !openRef.current || requestId !== loadRequestRef.current) return;
      setLoadError(workflowErrorText(err));
    } finally {
      if (requestId === loadRequestRef.current) {
        loadInFlightRef.current = false;
        if (mountedRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setLoaded(false);
    setLoadError('');
    setNotice('');
    setCreateError('');
    setEditingId('');
    setCreateOpen(false);
    setForm(EMPTY_FORM);
    setTokenViews({});
    setTokenErrors({});
    setConfirmRotateId('');
    setConfirmDeleteId('');
    setDeleteErrors({});
    setStartErrors({});
    setCancelErrors({});
    setAskErrors({});
    void loadAll(false);
  }, [open, loadAll]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => {
      void loadAll(true);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [open, loadAll]);

  function openCreateForm(): void {
    if (editingId) {
      setEditingId('');
      setForm(EMPTY_FORM);
    }
    setCreateOpen((current) => (editingId ? true : !current));
    setCreateError('');
    setNotice('');
  }

  function openEditForm(definition: WorkflowDefinition): void {
    setEditingId(definition.id);
    setForm(workflowDefinitionToForm(definition));
    setCreateOpen(true);
    setCreateError('');
    setNotice('');
    setConfirmDeleteId('');
    setConfirmRotateId('');
  }

  function closeForm(): void {
    if (createBusyRef.current) return;
    setEditingId('');
    setForm(EMPTY_FORM);
    setCreateOpen(false);
    setCreateError('');
  }

  function updateForm<K extends keyof WorkflowFormValues>(
    key: K,
    value: WorkflowFormValues[K]
  ): void {
    setForm((current) => ({ ...current, [key]: value }));
    if (createError) setCreateError('');
  }

  async function handleSaveDefinition(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (createBusyRef.current) return;
    const parsed = parseWorkflowCreateForm(form, editingId ? 'edit' : 'create');
    if (!parsed.ok) {
      setCreateError(parsed.error);
      return;
    }
    createBusyRef.current = true;
    setCreateBusy(true);
    setCreateError('');
    setNotice('');
    try {
      const response = editingId
        ? await api.updateWorkflow(editingId, parsed.body)
        : await api.createWorkflow(parsed.body);
      if (!mountedRef.current || !openRef.current) return;
      supersedePendingLoad();
      setDefinitions((current) =>
        editingId
          ? current.map((item) => (item.id === response.workflow.id ? response.workflow : item))
          : [response.workflow, ...current.filter((item) => item.id !== response.workflow.id)]
      );
      setForm(EMPTY_FORM);
      setEditingId('');
      setCreateOpen(false);
      setNotice(
        editingId
          ? `已更新工作流「${response.workflow.name}」`
          : `已创建工作流「${response.workflow.name}」`
      );
    } catch (err) {
      if (!mountedRef.current || !openRef.current) return;
      setCreateError(workflowErrorText(err));
    } finally {
      createBusyRef.current = false;
      if (mountedRef.current) setCreateBusy(false);
    }
  }

  async function handleToggleToken(definition: WorkflowDefinition): Promise<void> {
    if (tokenViews[definition.id]) {
      setTokenViews((current) => removeKey(current, definition.id));
      return;
    }
    if (tokenBusyRef.current.has(definition.id)) return;
    tokenBusyRef.current.add(definition.id);
    setTokenBusy((current) => ({ ...current, [definition.id]: true }));
    setTokenErrors((current) => removeKey(current, definition.id));
    setNotice('');
    try {
      const response = await api.getWorkflowWebhookToken(definition.id);
      if (!mountedRef.current || !openRef.current) return;
      setTokenViews((current) => ({
        ...current,
        [definition.id]: response.webhook.token
      }));
    } catch (err) {
      if (!mountedRef.current || !openRef.current) return;
      setTokenErrors((current) => ({
        ...current,
        [definition.id]: workflowErrorText(err)
      }));
    } finally {
      tokenBusyRef.current.delete(definition.id);
      if (mountedRef.current) {
        setTokenBusy((current) => removeKey(current, definition.id));
      }
    }
  }

  async function handleRotateToken(definition: WorkflowDefinition): Promise<void> {
    if (tokenBusyRef.current.has(definition.id)) return;
    tokenBusyRef.current.add(definition.id);
    setTokenBusy((current) => ({ ...current, [definition.id]: true }));
    setTokenErrors((current) => removeKey(current, definition.id));
    setNotice('');
    try {
      const response = await api.rotateWorkflowWebhookToken(definition.id);
      if (!mountedRef.current || !openRef.current) return;
      setTokenViews((current) => ({
        ...current,
        [definition.id]: response.webhook.token
      }));
      setConfirmRotateId('');
      setNotice(`已轮换「${definition.name}」的 Webhook 访问令牌，旧令牌已失效`);
    } catch (err) {
      if (!mountedRef.current || !openRef.current) return;
      setTokenErrors((current) => ({
        ...current,
        [definition.id]: workflowErrorText(err)
      }));
    } finally {
      tokenBusyRef.current.delete(definition.id);
      if (mountedRef.current) {
        setTokenBusy((current) => removeKey(current, definition.id));
      }
    }
  }

  async function handleDelete(definition: WorkflowDefinition): Promise<void> {
    if (deletingIdsRef.current.has(definition.id)) return;
    deletingIdsRef.current.add(definition.id);
    setDeletingIds((current) => ({ ...current, [definition.id]: true }));
    setDeleteErrors((current) => removeKey(current, definition.id));
    setNotice('');
    try {
      await api.deleteWorkflow(definition.id);
      if (!mountedRef.current || !openRef.current) return;
      supersedePendingLoad();
      setDefinitions((current) => current.filter((item) => item.id !== definition.id));
      setTokenViews((current) => removeKey(current, definition.id));
      setConfirmDeleteId('');
      setNotice(`已删除工作流「${definition.name}」`);
    } catch (err) {
      if (!mountedRef.current || !openRef.current) return;
      setDeleteErrors((current) => ({
        ...current,
        [definition.id]: workflowErrorText(err)
      }));
    } finally {
      deletingIdsRef.current.delete(definition.id);
      if (mountedRef.current) {
        setDeletingIds((current) => removeKey(current, definition.id));
      }
    }
  }

  async function handleStart(definition: WorkflowDefinition): Promise<void> {
    if (startingIdsRef.current.has(definition.id)) return;
    startingIdsRef.current.add(definition.id);
    setStartingIds((current) => ({ ...current, [definition.id]: true }));
    setStartErrors((current) => removeKey(current, definition.id));
    setNotice('');
    const idempotencyKey =
      startKeysRef.current[definition.id] || createWorkflowIdempotencyKey('ui-start');
    startKeysRef.current[definition.id] = idempotencyKey;
    try {
      const response = await api.startWorkflow(definition.id, { idempotencyKey });
      if (!mountedRef.current || !openRef.current) return;
      supersedePendingLoad();
      delete startKeysRef.current[definition.id];
      setRuns((current) => mergeWorkflowRun(current, response.run));
      setNotice(`已启动「${definition.name}」`);
    } catch (err) {
      if (!mountedRef.current || !openRef.current) return;
      setStartErrors((current) => ({
        ...current,
        [definition.id]: workflowErrorText(err)
      }));
    } finally {
      startingIdsRef.current.delete(definition.id);
      if (mountedRef.current) {
        setStartingIds((current) => removeKey(current, definition.id));
      }
    }
  }

  async function handleCancel(run: WorkflowRun): Promise<void> {
    if (cancellingIdsRef.current.has(run.id)) return;
    cancellingIdsRef.current.add(run.id);
    setCancellingIds((current) => ({ ...current, [run.id]: true }));
    setCancelErrors((current) => removeKey(current, run.id));
    setNotice('');
    try {
      const response = await api.cancelWorkflowRun(run.id);
      if (!mountedRef.current || !openRef.current) return;
      supersedePendingLoad();
      setRuns((current) => mergeWorkflowRun(current, response.run));
      setNotice(`已取消运行 ${run.id}`);
    } catch (err) {
      if (!mountedRef.current || !openRef.current) return;
      setCancelErrors((current) => ({
        ...current,
        [run.id]: workflowErrorText(err)
      }));
    } finally {
      cancellingIdsRef.current.delete(run.id);
      if (mountedRef.current) {
        setCancellingIds((current) => removeKey(current, run.id));
      }
    }
  }

  async function handleRetry(run: WorkflowRun): Promise<void> {
    if (retryingIdsRef.current.has(run.id)) return;
    retryingIdsRef.current.add(run.id);
    setRetryingIds((current) => ({ ...current, [run.id]: true }));
    setRetryErrors((current) => removeKey(current, run.id));
    setNotice('');
    const idempotencyKey =
      retryKeysRef.current[run.id] || createWorkflowIdempotencyKey(`ui-retry-${run.id}`);
    retryKeysRef.current[run.id] = idempotencyKey;
    try {
      const response = await api.retryWorkflowRun(run.id, { idempotencyKey });
      if (!mountedRef.current || !openRef.current) return;
      supersedePendingLoad();
      delete retryKeysRef.current[run.id];
      setRuns((current) => mergeWorkflowRun(current, response.run));
      setNotice(`已创建重试运行 ${response.run.id}`);
    } catch (err) {
      if (!mountedRef.current || !openRef.current) return;
      setRetryErrors((current) => ({
        ...current,
        [run.id]: workflowErrorText(err)
      }));
    } finally {
      retryingIdsRef.current.delete(run.id);
      if (mountedRef.current) {
        setRetryingIds((current) => removeKey(current, run.id));
      }
    }
  }

  function askDraft(askId: string): AskDraft {
    return askDrafts[askId] || EMPTY_ASK_DRAFT;
  }

  function updateAskDraft<K extends keyof AskDraft>(
    askId: string,
    key: K,
    value: AskDraft[K]
  ): void {
    setAskDrafts((current) => ({
      ...current,
      [askId]: {
        ...(current[askId] || EMPTY_ASK_DRAFT),
        [key]: value
      }
    }));
    if (askErrors[askId]) {
      setAskErrors((current) => removeKey(current, askId));
    }
  }

  async function handleResolveAsk(ask: WorkflowAsk): Promise<void> {
    if (askBusyRef.current.has(ask.id)) return;
    const draft = askDraft(ask.id);
    const answer = answerFromWorkflowForm(draft.selected, draft.custom);
    const reason = draft.reason.trim();
    if (!answer) {
      setAskErrors((current) => ({ ...current, [ask.id]: '请选择选项或填写回答' }));
      return;
    }
    if (ask.requiredReason && !reason) {
      setAskErrors((current) => ({ ...current, [ask.id]: '请填写理由' }));
      return;
    }
    askBusyRef.current.add(ask.id);
    setAskBusy((current) => ({ ...current, [ask.id]: true }));
    setAskErrors((current) => removeKey(current, ask.id));
    setNotice('');
    try {
      const response = await api.resolveWorkflowAsk(ask.runId, ask.stepId, {
        answer,
        reason: reason || undefined
      });
      if (!mountedRef.current || !openRef.current) return;
      supersedePendingLoad();
      setAsks((current) => current.filter((item) => item.id !== ask.id));
      setRuns((current) => mergeWorkflowRun(current, response.run));
      setAskDrafts((current) => removeKey(current, ask.id));
      setNotice(`已回答「${ask.workflowName || ask.workflowId}」的问题`);
      void loadAll(true);
    } catch (err) {
      if (!mountedRef.current || !openRef.current) return;
      setAskErrors((current) => ({
        ...current,
        [ask.id]: workflowErrorText(err)
      }));
    } finally {
      askBusyRef.current.delete(ask.id);
      if (mountedRef.current) {
        setAskBusy((current) => removeKey(current, ask.id));
      }
    }
  }

  const busy = loading || refreshing;
  const initialLoading = open && loading && !loaded;

  return (
    <Modal
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={closeButtonRef}
      dialogClassName="ao-workflows-dialog ao-modal--lg"
      overlayClassName="ao-workflows-overlay"
      ariaBusy={busy || undefined}
      testId="workflows-panel"
      overlayTestId="workflows-overlay"
    >
      <div className="ao-workflows-shell">
        <header className="ao-workflows-header">
          <div className="ao-workflows-heading">
            <h2 id={titleId}>工作流</h2>
            <p id={descriptionId}>保存可重复执行的流程，支持人工确认、定时和 PR 自动触发</p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="ao-workflows-close"
            aria-label="关闭工作流面板"
            title="关闭工作流面板"
            data-testid="workflows-close"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="ao-workflows-body">
          <div className="ao-workflows-toolbar">
            <div className="ao-workflows-toolbar-actions">
              <button
                type="button"
                className="ao-workflows-button"
                data-testid="workflows-refresh"
                disabled={busy}
                aria-busy={busy || undefined}
                onClick={() => {
                  void loadAll(false);
                }}
              >
                {busy ? '刷新中…' : '刷新'}
              </button>
              <button
                type="button"
                className="ao-workflows-button is-primary"
                data-testid="workflow-create-toggle"
                aria-expanded={createOpen}
                onClick={openCreateForm}
              >
                {createOpen ? '收起表单' : '新建工作流'}
              </button>
            </div>
            <div className="ao-workflows-counts" aria-live="polite">
              <span>{definitions.length} 个工作流</span>
              <span>{runs.length} 条运行记录</span>
              <span>{asks.length} 个待回答</span>
            </div>
          </div>

          {notice ? (
            <p className="ao-workflows-notice" role="status" data-testid="workflows-notice">
              {notice}
            </p>
          ) : null}

          {loadError ? (
            <div className="ao-workflows-alert" role="alert" data-testid="workflows-error">
              <span>加载工作流失败：{loadError}</span>
              <button
                type="button"
                className="ao-workflows-button"
                disabled={busy}
                onClick={() => {
                  void loadAll(false);
                }}
              >
                {busy ? '重试中…' : '重试'}
              </button>
            </div>
          ) : null}

          {initialLoading ? (
            <div className="ao-workflows-loading" role="status" data-testid="workflows-loading">
              <span className="ao-spinner" aria-hidden="true" />
              正在加载工作流…
            </div>
          ) : null}

          {createOpen ? (
            <form
              className="ao-workflows-create"
              data-testid="workflow-create-form"
              onSubmit={(event) => {
                void handleSaveDefinition(event);
              }}
            >
              <div className="ao-workflows-section-head">
                <h3>{editingId ? '编辑工作流' : '新建工作流'}</h3>
                <p className="ao-workflows-section-note">
                  带“可选”的项目可以留空，稍后也能回来编辑。
                </p>
              </div>
              <div className="ao-workflows-field">
                <label htmlFor={`${formId}-name`}>工作流名称</label>
                <input
                  id={`${formId}-name`}
                  data-testid="workflow-create-name"
                  type="text"
                  value={form.name}
                  maxLength={120}
                  placeholder="例如：发布前检查"
                  aria-required="true"
                  disabled={createBusy}
                  onChange={(event) => updateForm('name', event.target.value)}
                />
              </div>
              <div className="ao-workflows-field">
                <label htmlFor={`${formId}-description`}>用途说明（可选）</label>
                <textarea
                  id={`${formId}-description`}
                  data-testid="workflow-create-description"
                  rows={2}
                  value={form.description}
                  placeholder="说明什么时候要运行，以及完成后会做什么"
                  disabled={createBusy}
                  onChange={(event) => updateForm('description', event.target.value)}
                />
              </div>
              <div className="ao-workflows-field">
                <label htmlFor={`${formId}-workspace`}>工作区目录（可选）</label>
                <input
                  id={`${formId}-workspace`}
                  data-testid="workflow-create-workspace"
                  type="text"
                  value={form.workspace}
                  placeholder="/path/to/project"
                  disabled={createBusy}
                  onChange={(event) => updateForm('workspace', event.target.value)}
                />
                <p className="ao-workflows-field-hint">
                  留空则使用默认工作区；执行步骤会在这个目录下运行。
                </p>
              </div>
              <div className="ao-workflows-form-grid">
                <div className="ao-workflows-field">
                  <label htmlFor={`${formId}-every`}>自动运行间隔（秒，可选）</label>
                  <input
                    id={`${formId}-every`}
                    data-testid="workflow-create-every"
                    type="text"
                    inputMode="numeric"
                    value={form.everySeconds}
                    placeholder="3600"
                    disabled={createBusy}
                    onChange={(event) => updateForm('everySeconds', event.target.value)}
                  />
                  <p className="ao-workflows-field-hint">
                    留空表示仅手动启动；例如每 1 小时填写 3600。
                  </p>
                </div>
                <div className="ao-workflows-field">
                  <label htmlFor={`${formId}-timeout`}>单次超时时间（秒，可选）</label>
                  <input
                    id={`${formId}-timeout`}
                    data-testid="workflow-create-timeout"
                    type="text"
                    inputMode="numeric"
                    value={form.timeoutSeconds}
                    placeholder="3600"
                    disabled={createBusy}
                    onChange={(event) => updateForm('timeoutSeconds', event.target.value)}
                  />
                  <p className="ao-workflows-field-hint">超过时间会自动停止并标记失败。</p>
                </div>
                <div className="ao-workflows-field">
                  <label htmlFor={`${formId}-concurrency`}>最多同时运行数</label>
                  <input
                    id={`${formId}-concurrency`}
                    data-testid="workflow-create-concurrency"
                    type="text"
                    inputMode="numeric"
                    value={form.maxConcurrency}
                    placeholder="1"
                    disabled={createBusy}
                    onChange={(event) => updateForm('maxConcurrency', event.target.value)}
                  />
                  <p className="ao-workflows-field-hint">填写 1 到 16；建议保持 1。</p>
                </div>
              </div>
              <div className="ao-workflows-field">
                <div className="ao-workflows-field-head">
                  <label htmlFor={`${formId}-steps`}>执行步骤（JSON）</label>
                  <div className="ao-workflows-template-actions">
                    <button
                      type="button"
                      className="ao-workflows-button is-compact"
                      data-testid="workflow-insert-branch"
                      disabled={createBusy}
                      onClick={() => updateForm('stepsJson', BRANCH_WORKFLOW_STEPS_TEMPLATE)}
                    >
                      填入分支示例
                    </button>
                    <button
                      type="button"
                      className="ao-workflows-button is-compact"
                      data-testid="workflow-insert-parallel"
                      disabled={createBusy}
                      onClick={() => updateForm('stepsJson', PARALLEL_WORKFLOW_STEPS_TEMPLATE)}
                    >
                      填入并行示例
                    </button>
                    <button
                      type="button"
                      className="ao-workflows-button is-compact"
                      data-testid="workflow-append-step"
                      disabled={createBusy}
                      onClick={() =>
                        updateForm(
                          'stepsJson',
                          appendWorkflowStepTemplate(
                            form.stepsJson,
                            JSON.stringify([
                              {
                                id: `step-${Date.now()}`,
                                type: 'code',
                                argv: ['python3', '-c', "print('step')"]
                              }
                            ])
                          )
                        )
                      }
                    >
                      追加代码步骤
                    </button>
                  </div>
                </div>
                <p className="ao-workflows-field-hint">
                  每个步骤描述一个操作；类型可选 agent（智能体）、code（代码）、ask（人工确认）或
                  parallel（并行组）。
                </p>
                <textarea
                  id={`${formId}-steps`}
                  data-testid="workflow-create-steps"
                  className="ao-workflows-json"
                  rows={11}
                  spellCheck={false}
                  value={form.stepsJson}
                  disabled={createBusy}
                  onChange={(event) => updateForm('stepsJson', event.target.value)}
                />
              </div>
              <div className="ao-workflows-field">
                <div className="ao-workflows-field-head">
                  <label htmlFor={`${formId}-pr-trigger`}>PR 自动响应规则（JSON，可选）</label>
                  <button
                    type="button"
                    className="ao-workflows-button is-compact"
                    data-testid="workflow-pr-template"
                    disabled={createBusy}
                    onClick={() => updateForm('prTriggerJson', PR_TRIGGER_TEMPLATE)}
                  >
                    填入示例
                  </button>
                </div>
                <p className="ao-workflows-field-hint">
                  需要 PR 更新或失败时自动启动时填写；不需要时留空即可。
                </p>
                <textarea
                  id={`${formId}-pr-trigger`}
                  data-testid="workflow-create-pr-trigger"
                  className="ao-workflows-json is-short"
                  rows={5}
                  spellCheck={false}
                  value={form.prTriggerJson || ''}
                  disabled={createBusy}
                  placeholder='{"enabled":true,"events":["pull_request"],"signals":["update"]}'
                  onChange={(event) => updateForm('prTriggerJson', event.target.value)}
                />
              </div>
              {createError ? (
                <p
                  className="ao-workflows-field-error"
                  role="alert"
                  data-testid="workflow-create-error"
                >
                  {createError}
                </p>
              ) : null}
              <div className="ao-workflows-form-actions">
                <button
                  type="button"
                  className="ao-workflows-button"
                  disabled={createBusy}
                  onClick={() => {
                    if (editingId) closeForm();
                    else setForm(EMPTY_FORM);
                    setCreateError('');
                  }}
                >
                  {editingId ? '取消编辑' : '清空表单'}
                </button>
                <button
                  type="submit"
                  className="ao-workflows-button is-primary"
                  data-testid="workflow-create-submit"
                  disabled={createBusy}
                  aria-busy={createBusy || undefined}
                >
                  {createBusy
                    ? editingId
                      ? '保存中…'
                      : '创建中…'
                    : createError
                      ? editingId
                        ? '重试保存'
                        : '重试创建'
                      : editingId
                        ? '保存修改'
                        : '创建工作流'}
                </button>
              </div>
            </form>
          ) : null}

          {!initialLoading && loaded ? (
            <div className="ao-workflows-layout">
              <div className="ao-workflows-column">
                <section className="ao-workflows-section" aria-labelledby={`${baseId}-defs`}>
                  <div className="ao-workflows-section-head">
                    <h3 id={`${baseId}-defs`}>已保存工作流</h3>
                  </div>
                  {definitions.length ? (
                    <div className="ao-workflows-list">
                      {definitions.map((definition) => {
                        const starting = Boolean(startingIds[definition.id]);
                        const startError = startErrors[definition.id] || '';
                        const token = tokenViews[definition.id] || '';
                        const tokenLoading = Boolean(tokenBusy[definition.id]);
                        const tokenError = tokenErrors[definition.id] || '';
                        const confirmingRotate = confirmRotateId === definition.id;
                        const confirmingDelete = confirmDeleteId === definition.id;
                        const deleting = Boolean(deletingIds[definition.id]);
                        const deleteError = deleteErrors[definition.id] || '';
                        return (
                          <article
                            key={definition.id}
                            className="ao-workflows-item"
                            data-testid={`workflow-definition-${definition.id}`}
                          >
                            <div className="ao-workflows-item-head">
                              <div className="ao-workflows-item-title">
                                <strong>{definition.name}</strong>
                                <code>{definition.id}</code>
                              </div>
                              <button
                                type="button"
                                className="ao-workflows-button is-primary"
                                data-testid={`start-workflow-${definition.id}`}
                                aria-label={`启动工作流 ${definition.name}`}
                                disabled={starting}
                                aria-busy={starting || undefined}
                                onClick={() => {
                                  void handleStart(definition);
                                }}
                              >
                                {starting ? '启动中…' : startError ? '重试启动' : '启动'}
                              </button>
                            </div>
                            {definition.description ? (
                              <p className="ao-workflows-description">{definition.description}</p>
                            ) : null}
                            <div className="ao-workflows-meta">
                              <span>{formatWorkflowSchedule(definition.everySeconds)}</span>
                              <span>并发 {definition.maxConcurrency || 1}</span>
                              <span>
                                {definition.webhookConfigured === false
                                  ? 'Webhook 未配置'
                                  : 'Webhook 已配置'}
                              </span>
                            </div>
                            <p className="ao-workflows-steps">
                              {summarizeWorkflowSteps(definition.steps)}
                            </p>
                            <p className="ao-workflows-trigger">
                              {summarizePrTrigger(definition.prTrigger)}
                            </p>
                            <div className="ao-workflows-item-actions">
                              <button
                                type="button"
                                className="ao-workflows-button"
                                data-testid={`edit-workflow-${definition.id}`}
                                aria-label={`编辑工作流 ${definition.name}`}
                                disabled={createBusy}
                                onClick={() => openEditForm(definition)}
                              >
                                编辑
                              </button>
                              <button
                                type="button"
                                className="ao-workflows-button"
                                data-testid={`workflow-token-toggle-${definition.id}`}
                                aria-label={
                                  token
                                    ? `隐藏 ${definition.name} 的 Webhook 访问令牌`
                                    : `查看 ${definition.name} 的 Webhook 访问令牌`
                                }
                                disabled={tokenLoading || deleting}
                                aria-busy={tokenLoading || undefined}
                                onClick={() => {
                                  void handleToggleToken(definition);
                                }}
                              >
                                {tokenLoading
                                  ? '读取中…'
                                  : token
                                    ? '隐藏访问令牌'
                                    : tokenError
                                      ? '重试获取令牌'
                                      : '查看访问令牌'}
                              </button>
                              <button
                                type="button"
                                className="ao-workflows-button"
                                data-testid={`workflow-token-rotate-${definition.id}`}
                                aria-label={`轮换 ${definition.name} 的 Webhook 访问令牌`}
                                disabled={tokenLoading || deleting}
                                aria-busy={tokenLoading || undefined}
                                onClick={() => {
                                  setConfirmRotateId((current) =>
                                    current === definition.id ? '' : definition.id
                                  );
                                  setTokenErrors((current) => removeKey(current, definition.id));
                                }}
                              >
                                {confirmingRotate ? '取消轮换' : '轮换访问令牌'}
                              </button>
                              <button
                                type="button"
                                className="ao-workflows-button is-danger"
                                data-testid={`delete-workflow-${definition.id}`}
                                aria-label={`删除工作流 ${definition.name}`}
                                disabled={deleting || createBusy}
                                aria-busy={deleting || undefined}
                                onClick={() => {
                                  setConfirmDeleteId((current) =>
                                    current === definition.id ? '' : definition.id
                                  );
                                  setDeleteErrors((current) => removeKey(current, definition.id));
                                }}
                              >
                                {confirmingDelete ? '取消删除' : '删除'}
                              </button>
                            </div>
                            {token ? (
                              <div
                                className="ao-workflows-token"
                                data-testid={`workflow-token-value-${definition.id}`}
                              >
                                <span>Webhook 访问令牌</span>
                                <code>{token}</code>
                              </div>
                            ) : null}
                            {tokenError ? (
                              <p
                                className="ao-workflows-field-error"
                                role="alert"
                                data-testid={`workflow-token-error-${definition.id}`}
                              >
                                {tokenError}
                              </p>
                            ) : null}
                            {confirmingRotate ? (
                              <div
                                className="ao-workflows-confirm"
                                data-testid={`workflow-token-confirm-${definition.id}`}
                              >
                                <span>
                                  轮换后旧令牌立即失效，现有外部 Webhook 需要更新为新令牌。
                                </span>
                                <div className="ao-workflows-form-actions">
                                  <button
                                    type="button"
                                    className="ao-workflows-button"
                                    disabled={tokenLoading}
                                    onClick={() => setConfirmRotateId('')}
                                  >
                                    取消
                                  </button>
                                  <button
                                    type="button"
                                    className="ao-workflows-button is-primary"
                                    data-testid={`workflow-token-confirm-button-${definition.id}`}
                                    disabled={tokenLoading}
                                    aria-busy={tokenLoading || undefined}
                                    onClick={() => {
                                      void handleRotateToken(definition);
                                    }}
                                  >
                                    {tokenLoading
                                      ? '轮换中…'
                                      : tokenError
                                        ? '重试轮换'
                                        : '确认轮换'}
                                  </button>
                                </div>
                              </div>
                            ) : null}
                            {confirmingDelete ? (
                              <div
                                className="ao-workflows-confirm is-danger"
                                data-testid={`workflow-delete-confirm-${definition.id}`}
                              >
                                <span>
                                  确认删除这个定义？历史运行会保留，已有活动运行时无法删除。
                                </span>
                                <div className="ao-workflows-form-actions">
                                  <button
                                    type="button"
                                    className="ao-workflows-button"
                                    disabled={deleting}
                                    onClick={() => setConfirmDeleteId('')}
                                  >
                                    取消
                                  </button>
                                  <button
                                    type="button"
                                    className="ao-workflows-button is-danger"
                                    data-testid={`workflow-delete-confirm-button-${definition.id}`}
                                    disabled={deleting}
                                    aria-busy={deleting || undefined}
                                    onClick={() => {
                                      void handleDelete(definition);
                                    }}
                                  >
                                    {deleting ? '删除中…' : deleteError ? '重试删除' : '确认删除'}
                                  </button>
                                </div>
                              </div>
                            ) : null}
                            {deleteError ? (
                              <p
                                className="ao-workflows-field-error"
                                role="alert"
                                data-testid={`workflow-delete-error-${definition.id}`}
                              >
                                {deleteError}
                              </p>
                            ) : null}
                            {startError ? (
                              <p
                                className="ao-workflows-field-error"
                                role="alert"
                                data-testid={`workflow-start-error-${definition.id}`}
                              >
                                {startError}
                              </p>
                            ) : null}
                          </article>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="ao-workflows-empty" data-testid="workflows-empty">
                      还没有工作流，点击「新建工作流」开始创建
                    </p>
                  )}
                </section>

                <section className="ao-workflows-section" aria-labelledby={`${baseId}-runs`}>
                  <div className="ao-workflows-section-head">
                    <h3 id={`${baseId}-runs`}>运行记录</h3>
                  </div>
                  {runs.length ? (
                    <div className="ao-workflows-list">
                      {runs.map((run) => {
                        const tone = workflowStatusTone(run.status);
                        const active = !isTerminalWorkflowStatus(run.status);
                        const cancelling = Boolean(cancellingIds[run.id]);
                        const cancelError = cancelErrors[run.id] || '';
                        const retrying = Boolean(retryingIds[run.id]);
                        const retryError = retryErrors[run.id] || '';
                        const retryable = canRetryWorkflowRun(run);
                        return (
                          <article
                            key={run.id}
                            className="ao-workflows-item"
                            data-testid={`workflow-run-${run.id}`}
                            data-status={run.status}
                          >
                            <div className="ao-workflows-item-head">
                              <div className="ao-workflows-item-title">
                                <strong>{run.workflowName || run.workflowId}</strong>
                                <code>{run.id}</code>
                              </div>
                              <span className={`ao-workflows-badge is-${tone}`}>
                                {workflowStatusLabel(run.status)}
                              </span>
                            </div>
                            <div className="ao-workflows-meta">
                              <span>{workflowTriggerLabel(run.trigger)}</span>
                              {run.trigger?.repo ? (
                                <span>
                                  {run.trigger.repo}
                                  {run.trigger.prNumbers?.length
                                    ? ` #${run.trigger.prNumbers.join(', #')}`
                                    : ''}
                                </span>
                              ) : null}
                              {run.createdAt ? (
                                <time dateTime={run.createdAt}>{formatTime(run.createdAt)}</time>
                              ) : null}
                              {runProgressText(run) ? <span>{runProgressText(run)}</span> : null}
                            </div>
                            {run.retryOf ? (
                              <p className="ao-workflows-steps">
                                重试自：<code>{run.retryOf}</code>
                                {run.retriedFromStatus
                                  ? `（原状态：${workflowStatusLabel(run.retriedFromStatus)}）`
                                  : ''}
                              </p>
                            ) : null}
                            {run.currentStepId ? (
                              <p className="ao-workflows-steps">
                                当前步骤：<code>{run.currentStepId}</code>
                              </p>
                            ) : null}
                            {Array.isArray(run.stepStates) && run.stepStates.length ? (
                              <div
                                className="ao-workflows-run-steps"
                                aria-label={`${run.workflowName || run.id} 步骤状态`}
                              >
                                {run.stepStates.map((state) => (
                                  <div
                                    key={state.stepId}
                                    className="ao-workflows-run-step"
                                    data-testid={`workflow-run-step-${run.id}-${state.stepId}`}
                                  >
                                    <code>{state.stepId}</code>
                                    <span
                                      className={`ao-workflows-badge is-${workflowStatusTone(
                                        state.status
                                      )}`}
                                    >
                                      {workflowStatusLabel(state.status)}
                                    </span>
                                    {Array.isArray(state.children) && state.children.length ? (
                                      <span className="ao-workflows-run-children">
                                        {state.children
                                          .map(
                                            (child) =>
                                              `${child.stepId}:${workflowStatusLabel(child.status)}`
                                          )
                                          .join(' · ')}
                                      </span>
                                    ) : null}
                                    {state.error ? (
                                      <span
                                        className="ao-workflows-step-error"
                                        data-testid={`workflow-run-step-error-${run.id}-${state.stepId}`}
                                      >
                                        {state.error}
                                      </span>
                                    ) : null}
                                  </div>
                                ))}
                              </div>
                            ) : null}
                            {run.error ? (
                              <p className="ao-workflows-field-error">
                                {workflowErrorText(run.error)}
                              </p>
                            ) : null}
                            {active ? (
                              <div className="ao-workflows-item-actions">
                                <button
                                  type="button"
                                  className="ao-workflows-button is-danger"
                                  data-testid={`cancel-workflow-run-${run.id}`}
                                  aria-label={`取消运行 ${run.id}`}
                                  disabled={cancelling}
                                  aria-busy={cancelling || undefined}
                                  onClick={() => {
                                    void handleCancel(run);
                                  }}
                                >
                                  {cancelling ? '取消中…' : cancelError ? '重试取消' : '取消'}
                                </button>
                              </div>
                            ) : null}
                            {cancelError ? (
                              <p
                                className="ao-workflows-field-error"
                                role="alert"
                                data-testid={`workflow-cancel-error-${run.id}`}
                              >
                                {cancelError}
                              </p>
                            ) : null}
                            {retryable ? (
                              <div className="ao-workflows-item-actions">
                                <button
                                  type="button"
                                  className="ao-workflows-button is-primary"
                                  data-testid={`retry-workflow-run-${run.id}`}
                                  aria-label={`重试运行 ${run.id}`}
                                  disabled={retrying}
                                  aria-busy={retrying || undefined}
                                  onClick={() => {
                                    void handleRetry(run);
                                  }}
                                >
                                  {retrying ? '重试中…' : retryError ? '重试创建' : '重试运行'}
                                </button>
                              </div>
                            ) : null}
                            {retryError ? (
                              <p
                                className="ao-workflows-field-error"
                                role="alert"
                                data-testid={`workflow-retry-error-${run.id}`}
                              >
                                {retryError}
                              </p>
                            ) : null}
                          </article>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="ao-workflows-empty">还没有运行记录</p>
                  )}
                </section>
              </div>

              <section className="ao-workflows-section" aria-labelledby={`${baseId}-asks`}>
                <div className="ao-workflows-section-head">
                  <h3 id={`${baseId}-asks`}>需要你回答</h3>
                </div>
                {asks.length ? (
                  <div className="ao-workflows-list">
                    {asks.map((ask) => {
                      const draft = askDraft(ask.id);
                      const busyAsk = Boolean(askBusy[ask.id]);
                      const error = askErrors[ask.id] || '';
                      const options = Array.isArray(ask.options) ? ask.options : [];
                      return (
                        <article
                          key={ask.id}
                          className="ao-workflows-ask"
                          data-testid={`workflow-ask-${ask.id}`}
                        >
                          <div className="ao-workflows-item-head">
                            <div className="ao-workflows-item-title">
                              <strong>{ask.workflowName || ask.workflowId}</strong>
                              <code>{ask.runId}</code>
                            </div>
                            <span className="ao-workflows-badge is-warn">等待回答</span>
                          </div>
                          <p className="ao-workflows-question">{ask.question}</p>
                          {options.length ? (
                            <div className="ao-workflows-field">
                              <label htmlFor={`${baseId}-option-${ask.id}`}>选项</label>
                              <select
                                id={`${baseId}-option-${ask.id}`}
                                data-testid={`workflow-ask-option-${ask.id}`}
                                value={draft.selected}
                                disabled={busyAsk}
                                onChange={(event) =>
                                  updateAskDraft(ask.id, 'selected', event.target.value)
                                }
                              >
                                <option value="">请选择</option>
                                {options.map((option) => (
                                  <option key={option} value={option}>
                                    {option}
                                  </option>
                                ))}
                              </select>
                            </div>
                          ) : null}
                          <div className="ao-workflows-field">
                            <label htmlFor={`${baseId}-custom-${ask.id}`}>自定义回答（可选）</label>
                            <input
                              id={`${baseId}-custom-${ask.id}`}
                              data-testid={`workflow-ask-custom-${ask.id}`}
                              type="text"
                              value={draft.custom}
                              disabled={busyAsk}
                              onChange={(event) =>
                                updateAskDraft(ask.id, 'custom', event.target.value)
                              }
                            />
                          </div>
                          <div className="ao-workflows-field">
                            <label htmlFor={`${baseId}-reason-${ask.id}`}>
                              {ask.requiredReason ? '理由（必填）' : '补充说明（可选）'}
                            </label>
                            <textarea
                              id={`${baseId}-reason-${ask.id}`}
                              data-testid={`workflow-ask-reason-${ask.id}`}
                              rows={2}
                              value={draft.reason}
                              disabled={busyAsk}
                              onChange={(event) =>
                                updateAskDraft(ask.id, 'reason', event.target.value)
                              }
                            />
                          </div>
                          {error ? (
                            <p
                              className="ao-workflows-field-error"
                              role="alert"
                              data-testid={`workflow-ask-error-${ask.id}`}
                            >
                              {error}
                            </p>
                          ) : null}
                          <div className="ao-workflows-form-actions">
                            <button
                              type="button"
                              className="ao-workflows-button is-primary"
                              data-testid={`workflow-ask-submit-${ask.id}`}
                              disabled={busyAsk}
                              aria-busy={busyAsk || undefined}
                              onClick={() => {
                                void handleResolveAsk(ask);
                              }}
                            >
                              {busyAsk ? '提交中…' : error ? '重试提交' : '提交回答'}
                            </button>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                ) : (
                  <p className="ao-workflows-empty">目前没有需要回答的问题</p>
                )}
              </section>
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}
