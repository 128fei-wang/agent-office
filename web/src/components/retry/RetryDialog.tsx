import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent
} from 'react';
import { api } from '../../api/client';
import type { Dispatch, ProviderInfo, Task } from '../../api/types';
import { errorMessage, statusLabel } from '../../utils/format';
import './retry.css';

const EFFORT_OPTIONS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
const MIN_HANDOFF_BUDGET = 64;
const MAX_HANDOFF_BUDGET = 128000;
const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'select:not([disabled])',
  'input:not([disabled])',
  'textarea:not([disabled])',
  '[href]',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

export interface RetryDialogProps {
  open: boolean;
  dispatch: Dispatch | null;
  task?: Task | null;
  providers?: ProviderInfo[];
  returnFocusTo?: HTMLElement | null;
  onClose: () => void;
  onRetried: (response: Record<string, unknown>) => void;
}

function normalizeText(value: unknown): string {
  return String(value ?? '').trim();
}

function providerLabel(provider: ProviderInfo): string {
  const name = normalizeText(provider.name);
  return name && name !== provider.id ? `${name} · ${provider.id}` : provider.id;
}

export function RetryDialog({
  open,
  dispatch,
  task,
  providers = [],
  returnFocusTo,
  onClose,
  onRetried
}: RetryDialogProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const providerId = `${baseId}-provider`;
  const modelId = `${baseId}-model`;
  const effortId = `${baseId}-effort`;
  const instructionId = `${baseId}-instruction`;
  const budgetId = `${baseId}-budget`;
  const budgetErrorId = `${baseId}-budget-error`;
  const modelListId = `${baseId}-models`;

  const [selectedProviderId, setSelectedProviderId] = useState('');
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [newInstruction, setNewInstruction] = useState('');
  const [handoffBudget, setHandoffBudget] = useState('');
  const [budgetError, setBudgetError] = useState('');
  const [requestError, setRequestError] = useState('');
  const [pending, setPending] = useState(false);

  const dialogRef = useRef<HTMLElement>(null);
  const providerRef = useRef<HTMLSelectElement>(null);
  const budgetRef = useRef<HTMLInputElement>(null);
  const pendingRef = useRef(false);
  const mountedRef = useRef(true);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const returnFocusToRef = useRef<HTMLElement | null>(null);
  returnFocusToRef.current = returnFocusTo || null;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open || !dispatch?.id) return;
    setSelectedProviderId('');
    setModel('');
    setEffort('');
    setNewInstruction('');
    setHandoffBudget('');
    setBudgetError('');
    setRequestError('');
    setPending(false);
    pendingRef.current = false;
  }, [open, dispatch?.id]);

  useEffect(() => {
    if (!open || !dispatch?.id) return;
    returnFocusRef.current =
      returnFocusToRef.current ||
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    providerRef.current?.focus();
    return () => {
      const target = returnFocusRef.current;
      if (target?.isConnected) target.focus();
    };
  }, [open, dispatch?.id]);

  useEffect(() => {
    if (!open || !dispatch?.id) return;
    function handleDocumentKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (pendingRef.current) return;
      event.preventDefault();
      onClose();
    }
    document.addEventListener('keydown', handleDocumentKeyDown);
    window.addEventListener('keydown', handleDocumentKeyDown);
    return () => {
      document.removeEventListener('keydown', handleDocumentKeyDown);
      window.removeEventListener('keydown', handleDocumentKeyDown);
    };
  }, [open, dispatch?.id, onClose]);

  if (!open || !dispatch) return null;

  const busy = pending;
  const currentProviderId = normalizeText(dispatch.providerId || dispatch.provider);
  const currentModel = normalizeText(dispatch.model);
  const currentEffort = normalizeText(dispatch.effort);
  const currentStatus = normalizeText(dispatch.status) || 'unknown';
  const agentName = normalizeText(dispatch.agentName) || 'Worker';
  const taskTitle = normalizeText(task?.title);
  const dispatchError = normalizeText(dispatch.error);
  const dispatchSummary = normalizeText(dispatch.summary || dispatch.workerSummary);
  const providerRows = Array.isArray(providers) ? providers.filter((row) => row?.id) : [];
  const providerOptions = [...providerRows];
  if (currentProviderId && !providerOptions.some((row) => row.id === currentProviderId)) {
    providerOptions.unshift({ id: currentProviderId, name: '当前 Provider' });
  }
  const suggestionProviderId = selectedProviderId || currentProviderId;
  const suggestionProvider = providerRows.find((row) => row.id === suggestionProviderId) || null;
  const suggestedModels = Array.isArray(suggestionProvider?.models)
    ? suggestionProvider.models.filter((item): item is string => Boolean(item))
    : [];
  const currentRoute = [
    currentProviderId ? `Provider ${currentProviderId}` : '',
    currentModel ? `模型 ${currentModel}` : '',
    currentEffort ? `Effort ${currentEffort}` : ''
  ].filter(Boolean);

  function buildPayload(): { body: Record<string, unknown>; error: string } {
    const body: Record<string, unknown> = {};
    const trimmedProvider = selectedProviderId.trim();
    const trimmedModel = model.trim();
    const trimmedEffort = effort.trim();
    if (trimmedProvider) body.providerId = trimmedProvider;
    if (trimmedModel) body.model = trimmedModel;
    if (trimmedEffort) body.effort = trimmedEffort;
    if (newInstruction.trim()) body.newInstruction = newInstruction;

    const rawBudget = handoffBudget.trim();
    let error = '';
    if (rawBudget) {
      if (!/^\d+$/.test(rawBudget)) {
        error = 'Handoff Token 预算必须是整数。';
      } else {
        const parsed = Number(rawBudget);
        if (
          !Number.isSafeInteger(parsed) ||
          parsed < MIN_HANDOFF_BUDGET ||
          parsed > MAX_HANDOFF_BUDGET
        ) {
          error = `Handoff Token 预算需在 ${MIN_HANDOFF_BUDGET} 到 ${MAX_HANDOFF_BUDGET} 之间。`;
        } else {
          body.handoffTokenBudget = parsed;
        }
      }
    }
    return { body, error };
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dispatch || pendingRef.current || busy) return;
    const payload = buildPayload();
    if (payload.error) {
      setBudgetError(payload.error);
      budgetRef.current?.focus();
      return;
    }

    pendingRef.current = true;
    setPending(true);
    setBudgetError('');
    setRequestError('');
    try {
      const response = await api.retryDispatch(dispatch.id, payload.body);
      if (!mountedRef.current) return;
      onRetried(response);
      onClose();
    } catch (err) {
      if (!mountedRef.current) return;
      setRequestError(errorMessage(err));
    } finally {
      pendingRef.current = false;
      if (mountedRef.current) setPending(false);
    }
  }

  function handleOverlayClick(event: MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget && !busy) onClose();
  }

  function handleDialogKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Tab') return;
    const root = dialogRef.current;
    if (!root) return;
    const focusable = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    if (!focusable.length) {
      event.preventDefault();
      root.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || !root.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !root.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <div
      className="ao-retry-overlay"
      data-testid="retry-modal-overlay"
      onClick={handleOverlayClick}
    >
      <section
        ref={dialogRef}
        className="ao-retry-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        aria-busy={busy ? true : undefined}
        data-testid="retry-dialog"
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
      >
        <header className="ao-retry-header">
          <div>
            <span className="ao-retry-kicker">Portable Handoff · Retry</span>
            <h2 id={titleId}>重试 / 更换模型</h2>
            <p id={descriptionId}>
              重试会先创建 Portable Handoff，再启动新的 Worker；未填写的路由字段沿用当前配置。
            </p>
          </div>
          <button
            type="button"
            className="ao-retry-close"
            aria-label="关闭重试弹窗"
            disabled={busy}
            onClick={() => {
              if (!busy) onClose();
            }}
          >
            ×
          </button>
        </header>

        <form className="ao-retry-form" noValidate onSubmit={handleSubmit}>
          <div className="ao-retry-body">
            <section className="ao-retry-summary" aria-label="Dispatch 摘要">
              <div className="ao-retry-summary-head">
                <h3>{taskTitle || '重试 Worker'}</h3>
                <span className={`ao-retry-status is-${currentStatus}`}>
                  {statusLabel(currentStatus)}
                </span>
              </div>
              <p className="ao-retry-identity">
                Worker {agentName} · dispatch <code>{dispatch.id}</code>
                {task?.status ? ` · 任务 ${statusLabel(String(task.status))}` : ''}
              </p>
              {currentRoute.length ? (
                <p className="ao-retry-route">当前路由：{currentRoute.join(' · ')}</p>
              ) : (
                <p className="ao-retry-route">当前路由：沿用运行默认配置</p>
              )}
              {dispatchError ? (
                <div className="ao-retry-dispatch-error">
                  <strong>上次错误</strong>
                  <p>{dispatchError}</p>
                </div>
              ) : null}
              {dispatchSummary ? (
                <div className="ao-retry-dispatch-summary">
                  <strong>上次摘要</strong>
                  <p>{dispatchSummary}</p>
                </div>
              ) : null}
            </section>

            <div className="ao-retry-grid">
              <div className="ao-retry-field">
                <label htmlFor={providerId}>Provider</label>
                <select
                  ref={providerRef}
                  id={providerId}
                  value={selectedProviderId}
                  disabled={busy}
                  onChange={(event) => setSelectedProviderId(event.target.value)}
                >
                  <option value="">
                    {currentProviderId ? `沿用当前（${currentProviderId}）` : '沿用当前 Provider'}
                  </option>
                  {providerOptions.map((provider) => (
                    <option key={provider.id} value={provider.id}>
                      {providerLabel(provider)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="ao-retry-field">
                <label htmlFor={modelId}>Model</label>
                <input
                  id={modelId}
                  type="text"
                  list={suggestedModels.length ? modelListId : undefined}
                  value={model}
                  maxLength={200}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                  placeholder={
                    selectedProviderId
                      ? '留空使用 Provider 默认模型'
                      : currentModel
                        ? `沿用当前（${currentModel}）`
                        : '留空沿用当前模型'
                  }
                  onChange={(event) => setModel(event.target.value)}
                />
                {suggestedModels.length ? (
                  <datalist id={modelListId}>
                    {suggestedModels.map((item) => (
                      <option key={item} value={item} />
                    ))}
                  </datalist>
                ) : null}
              </div>

              <div className="ao-retry-field">
                <label htmlFor={effortId}>Effort</label>
                <select
                  id={effortId}
                  value={effort}
                  disabled={busy}
                  onChange={(event) => setEffort(event.target.value)}
                >
                  <option value="">
                    {currentEffort ? `沿用当前（${currentEffort}）` : '沿用当前 Effort'}
                  </option>
                  {EFFORT_OPTIONS.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </div>

              <div className="ao-retry-field">
                <label htmlFor={budgetId}>Handoff Token 预算（可选）</label>
                <input
                  ref={budgetRef}
                  id={budgetId}
                  type="number"
                  inputMode="numeric"
                  min={MIN_HANDOFF_BUDGET}
                  max={MAX_HANDOFF_BUDGET}
                  step={1}
                  value={handoffBudget}
                  disabled={busy}
                  aria-invalid={Boolean(budgetError)}
                  aria-describedby={budgetError ? budgetErrorId : undefined}
                  placeholder={`${MIN_HANDOFF_BUDGET}–${MAX_HANDOFF_BUDGET}，留空沿用当前`}
                  onChange={(event) => {
                    setHandoffBudget(event.target.value);
                    if (budgetError) setBudgetError('');
                  }}
                />
                {budgetError ? (
                  <p id={budgetErrorId} className="ao-retry-field-error" role="alert">
                    {budgetError}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="ao-retry-field">
              <label htmlFor={instructionId}>新指令（可选）</label>
              <textarea
                id={instructionId}
                rows={4}
                maxLength={4000}
                value={newInstruction}
                disabled={busy}
                placeholder="例如：保留现有测试覆盖，先修复 provider 切换失败"
                onChange={(event) => setNewInstruction(event.target.value)}
              />
              <p className="ao-retry-hint">新指令会原样写入 Handoff，不计入 Handoff Token 预算。</p>
            </div>

            {requestError ? (
              <p className="ao-retry-error" role="alert" data-testid="retry-error">
                {requestError}
              </p>
            ) : null}
          </div>

          <footer className="ao-retry-actions">
            <button
              type="button"
              className="ao-retry-button"
              aria-label="取消重试"
              disabled={busy}
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="submit"
              className="ao-retry-button is-primary"
              disabled={busy}
              aria-busy={busy ? true : undefined}
              data-testid="retry-submit"
            >
              {busy ? '正在重试…' : requestError ? '重试提交' : '重试并迁移上下文'}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}
