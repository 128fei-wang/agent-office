import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api } from '../../api/client';
import type { AgentContextSettings } from '../../api/types';
import { Modal } from '../modal/Modal';
import './quickAsk.css';

export interface ContextBudgetModalProps {
  open: boolean;
  onClose: () => void;
  onSaved?: (settings: AgentContextSettings) => void;
}

const DEFAULT_SETTINGS = {
  budgetTokens: 16000,
  handoffBudgetTokens: 16000,
  warnRatio: 0.7,
  criticalRatio: 0.9
} as const;

const TOKEN_PRESETS = [16000, 32000, 64000, 128000, 200000] as const;

interface BudgetFormValues {
  tokensText: string;
  handoffText: string;
  warnText: string;
  criticalText: string;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function extractSettings(payload: unknown): AgentContextSettings {
  const root = asRecord(payload);
  if (!root) throw new Error('invalid settings response');
  if (root.ok === false) throw new Error('settings request failed');
  const source = asRecord(root.settings) ?? root;
  const budget = finiteNumber(source.budgetTokens);
  const handoff = finiteNumber(source.handoffBudgetTokens);
  const warn = finiteNumber(source.warnRatio);
  const critical = finiteNumber(source.criticalRatio);
  const settings: AgentContextSettings = {
    budgetTokens:
      budget !== null && budget > 0 ? Math.trunc(budget) : DEFAULT_SETTINGS.budgetTokens,
    handoffBudgetTokens:
      handoff !== null && handoff > 0 ? Math.trunc(handoff) : DEFAULT_SETTINGS.handoffBudgetTokens,
    warnRatio: warn !== null ? warn : DEFAULT_SETTINGS.warnRatio,
    criticalRatio: critical !== null ? critical : DEFAULT_SETTINGS.criticalRatio
  };
  const version = finiteNumber(source.version);
  if (version !== null) settings.version = Math.trunc(version);
  return settings;
}

function settingsToForm(settings: AgentContextSettings): BudgetFormValues {
  return {
    tokensText: String(settings.budgetTokens ?? DEFAULT_SETTINGS.budgetTokens),
    handoffText: String(settings.handoffBudgetTokens ?? DEFAULT_SETTINGS.handoffBudgetTokens),
    warnText: String(settings.warnRatio ?? DEFAULT_SETTINGS.warnRatio),
    criticalText: String(settings.criticalRatio ?? DEFAULT_SETTINGS.criticalRatio)
  };
}

function validateForm(
  form: BudgetFormValues
): { ok: true; settings: AgentContextSettings } | { ok: false; message: string } {
  const tokens = finiteNumber(form.tokensText);
  const handoff = finiteNumber(form.handoffText);
  const warn = finiteNumber(form.warnText);
  const critical = finiteNumber(form.criticalText);

  if (
    form.tokensText.trim() === '' ||
    tokens === null ||
    !Number.isInteger(tokens) ||
    tokens < 1024 ||
    tokens > 2000000
  ) {
    return {
      ok: false,
      message: '预算不合法：budgetTokens 需为 1024–2000000 的整数'
    };
  }
  if (
    form.handoffText.trim() === '' ||
    handoff === null ||
    !Number.isInteger(handoff) ||
    handoff < 1024 ||
    handoff > 200000
  ) {
    return {
      ok: false,
      message: '交接预算不合法：handoffBudgetTokens 需为 1024–200000 的整数'
    };
  }
  if (form.warnText.trim() === '' || warn === null || warn < 0.1 || warn > 0.95) {
    return {
      ok: false,
      message: '预警阈值不合法：warnRatio 需在 0.1–0.95 之间'
    };
  }
  if (form.criticalText.trim() === '' || critical === null || critical < 0.15 || critical > 1.0) {
    return {
      ok: false,
      message: '严重阈值不合法：criticalRatio 需在 0.15–1.0 之间'
    };
  }
  if (critical <= warn) {
    return {
      ok: false,
      message: '阈值不合法：criticalRatio 必须大于 warnRatio'
    };
  }
  return {
    ok: true,
    settings: {
      budgetTokens: Math.trunc(tokens),
      handoffBudgetTokens: Math.trunc(handoff),
      warnRatio: warn,
      criticalRatio: critical
    }
  };
}

export function ContextBudgetModal({
  open,
  onClose,
  onSaved
}: ContextBudgetModalProps): JSX.Element | null {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const onSavedRef = useRef(onSaved);
  const loadSeqRef = useRef(0);
  const firstInputRef = useRef<HTMLInputElement>(null);

  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<BudgetFormValues>(() => settingsToForm(DEFAULT_SETTINGS));

  openRef.current = open;
  onSavedRef.current = onSaved;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadSettings = useCallback(async (): Promise<void> => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadFailed(false);
    setLoadError('');
    setSaveError('');
    try {
      if (typeof api.getContextSettings !== 'function') {
        throw new Error('context settings endpoint unavailable');
      }
      const payload = await api.getContextSettings();
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setForm(settingsToForm(extractSettings(payload)));
    } catch {
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setLoadFailed(true);
      setLoadError('设置加载失败');
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) {
      loadSeqRef.current += 1;
      return;
    }
    void loadSettings();
  }, [open, loadSettings]);

  if (!open) return null;

  const errorText = loadError || saveError;

  function updateField(field: keyof BudgetFormValues, value: string): void {
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function handleSave(): Promise<void> {
    if (loading || saving || loadFailed) return;
    const validated = validateForm(form);
    if (!validated.ok) {
      setSaveError(validated.message);
      return;
    }
    if (typeof api.setContextSettings !== 'function') {
      setSaveError('保存失败，请重试');
      return;
    }
    setSaveError('');
    setSaving(true);
    try {
      const response = await api.setContextSettings(validated.settings);
      if (!mountedRef.current) return;
      if (!openRef.current) return;
      const root = asRecord(response);
      if (root && root.ok === false) throw new Error('save failed');
      const saved = root && asRecord(root.settings) ? extractSettings(root) : validated.settings;
      onSavedRef.current?.(saved);
      onClose();
    } catch {
      if (mountedRef.current && openRef.current) {
        setSaveError('保存失败，请重试');
      }
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocusRef={firstInputRef}
      dialogClassName="ao-modal--md ao-context-budget-dialog"
      overlayClassName="ao-context-budget-overlay"
      busy={saving}
      testId="context-budget-modal"
    >
      <div className="ao-context-budget">
        <header className="ao-context-budget__head">
          <h2 id={titleId} className="ao-context-budget__title">
            上下文预算设置
          </h2>
          <p id={descriptionId} className="ao-context-budget__desc">
            调整上下文预算、交接预算与预警阈值；保存后立即生效。
          </p>
        </header>

        {loading ? (
          <p
            className="ao-context-budget__status"
            role="status"
            data-testid="context-budget-loading"
          >
            正在读取预算设置…
          </p>
        ) : null}

        {errorText ? (
          <div className="ao-context-budget__error" role="alert">
            <p data-testid="context-budget-error">{errorText}</p>
            {loadFailed ? (
              <button
                type="button"
                className="ao-context-budget__button"
                data-testid="context-budget-retry"
                onClick={() => {
                  void loadSettings();
                }}
              >
                重试
              </button>
            ) : null}
          </div>
        ) : null}

        {!loading && !loadFailed ? (
          <form
            className="ao-context-budget__form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void handleSave();
            }}
          >
            <label className="ao-context-budget__field">
              <span>上下文预算（tokens）</span>
              <input
                ref={firstInputRef}
                type="number"
                data-testid="context-budget-tokens"
                min={1024}
                max={2000000}
                step={1}
                value={form.tokensText}
                onChange={(event) => updateField('tokensText', event.target.value)}
              />
            </label>
            <div className="ao-context-budget__presets" role="group" aria-label="预算预设">
              {TOKEN_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className="ao-context-budget__preset"
                  data-testid={`context-budget-preset-${preset}`}
                  onClick={() => updateField('tokensText', String(preset))}
                >
                  {preset / 1000}k
                </button>
              ))}
            </div>
            <label className="ao-context-budget__field">
              <span>交接预算（tokens）</span>
              <input
                type="number"
                data-testid="context-budget-handoff"
                min={1024}
                max={200000}
                step={1}
                value={form.handoffText}
                onChange={(event) => updateField('handoffText', event.target.value)}
              />
            </label>
            <label className="ao-context-budget__field">
              <span>预警阈值（0.1–0.95）</span>
              <input
                type="number"
                data-testid="context-budget-warn"
                min={0.1}
                max={0.95}
                step={0.05}
                value={form.warnText}
                onChange={(event) => updateField('warnText', event.target.value)}
              />
            </label>
            <label className="ao-context-budget__field">
              <span>严重阈值（0.15–1.0）</span>
              <input
                type="number"
                data-testid="context-budget-critical"
                min={0.15}
                max={1}
                step={0.05}
                value={form.criticalText}
                onChange={(event) => updateField('criticalText', event.target.value)}
              />
            </label>
            <div className="ao-context-budget__actions">
              <button
                type="button"
                className="ao-context-budget__button"
                data-testid="context-budget-cancel"
                onClick={onClose}
              >
                取消
              </button>
              <button
                type="submit"
                className="ao-context-budget__button is-primary"
                data-testid="context-budget-save"
                disabled={saving}
                aria-busy={saving || undefined}
              >
                {saving ? '保存中…' : '保存'}
              </button>
            </div>
          </form>
        ) : (
          <div className="ao-context-budget__actions">
            <button
              type="button"
              className="ao-context-budget__button"
              data-testid="context-budget-cancel"
              onClick={onClose}
            >
              取消
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
