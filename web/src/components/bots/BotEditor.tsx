import { useEffect, useId, useRef, useState } from 'react';
import {
  BOT_AGENT_KINDS,
  BOT_PERMISSION_MODES,
  draftFromBot,
  draftFromTemplate,
  emptyBotDraft,
  validateBotDraft,
  type BotDraft,
  type BotEditorComponentProps,
  type BotRecord,
  type BotTemplate
} from './botsUtils';
import { NETWORK_UNREACHABLE_MESSAGE, isNetworkErrorMessage } from '../../utils/format';
import './botsEditor.css';

function buildDraft(
  mode: 'create' | 'edit',
  bot: BotRecord | null,
  templates: BotTemplate[]
): BotDraft {
  if (mode === 'edit' && bot) return draftFromBot(bot);
  return emptyBotDraft(templates);
}

function errorMessage(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err) {
    const message = (err as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) {
      return isNetworkErrorMessage(message) ? NETWORK_UNREACHABLE_MESSAGE : message;
    }
  }
  if (isNetworkErrorMessage(err)) return NETWORK_UNREACHABLE_MESSAGE;
  return fallback;
}

export function BotEditor({
  open,
  mode,
  bot,
  templates,
  workspaces,
  automations,
  busy,
  error,
  onClose,
  onSubmit,
  onWriteMemory,
  onBindAutomation,
  onUnbindAutomation
}: BotEditorComponentProps) {
  const baseId = useId();
  const nameId = `${baseId}-name`;
  const avatarId = `${baseId}-avatar`;
  const purposeId = `${baseId}-purpose`;
  const workspaceId = `${baseId}-workspace`;
  const agentId = `${baseId}-agent`;
  const modelId = `${baseId}-model`;
  const permissionId = `${baseId}-permission`;
  const soulId = `${baseId}-soul`;
  const memoryId = `${baseId}-memory`;

  const botRef = useRef(bot);
  botRef.current = bot;
  const templatesRef = useRef(templates);
  templatesRef.current = templates;
  const templateKey = (templates || []).map((template) => template.id).join('\u0000');

  const [draft, setDraft] = useState<BotDraft>(() => buildDraft(mode, bot, templates));
  const [localError, setLocalError] = useState('');
  const [memoryInput, setMemoryInput] = useState('');

  useEffect(() => {
    if (!open) return;
    setDraft(buildDraft(mode, botRef.current, templatesRef.current));
    setLocalError('');
    setMemoryInput('');
  }, [open, mode, bot?.id, templateKey]);

  if (!open) return null;

  const isEdit = mode === 'edit';
  const shownError = localError || error || '';
  const title = isEdit ? (bot?.name ? `编辑 ${bot.name}` : '编辑 AI 同事') : '新建 AI 同事';
  const currentTemplate = (templates || []).find(
    (template) => template.id === (draft.templateId || bot?.templateId || '')
  );
  const memoryText = memoryInput.trim();
  const memoryActionsDisabled = Boolean(busy) || !onWriteMemory;
  const boundIds = bot?.automationIds || [];

  function patchDraft(patch: Partial<BotDraft>): void {
    setDraft((prev) => ({ ...prev, ...patch }));
    setLocalError('');
  }

  function selectTemplate(template: BotTemplate): void {
    setDraft((prev) => draftFromTemplate(template, prev));
    setLocalError('');
  }

  async function submit(): Promise<void> {
    if (busy) return;
    const payload: BotDraft =
      isEdit && bot ? { ...draft, templateId: bot.templateId || draft.templateId } : draft;
    const validationError = validateBotDraft(payload, templates);
    if (validationError) {
      setLocalError(validationError);
      return;
    }
    setLocalError('');
    try {
      await onSubmit(payload);
    } catch (err) {
      setLocalError(errorMessage(err, '保存失败，请重试'));
    }
  }

  async function writeMemory(nextMode: 'append' | 'overwrite'): Promise<void> {
    if (busy || !onWriteMemory || !memoryText) return;
    setLocalError('');
    try {
      await onWriteMemory(nextMode, memoryText);
      setMemoryInput('');
    } catch (err) {
      setLocalError(errorMessage(err, '写入 MEMORY.md 失败，请重试'));
    }
  }

  async function toggleBinding(automationId: string, checked: boolean): Promise<void> {
    if (busy) return;
    if (checked ? !onUnbindAutomation : !onBindAutomation) return;
    setLocalError('');
    try {
      if (checked) {
        await onUnbindAutomation?.(automationId);
      } else {
        await onBindAutomation?.(automationId);
      }
    } catch (err) {
      setLocalError(errorMessage(err, '更新自动化绑定失败，请重试'));
    }
  }

  return (
    <section
      className="ao-bot-editor"
      data-testid="bot-editor"
      aria-label={isEdit ? '编辑 AI 同事' : '新建 AI 同事'}
    >
      <header className="ao-bot-editor-head">
        <h2 className="ao-bot-editor-title">{title}</h2>
        <button
          type="button"
          className="ao-bot-editor-close"
          data-testid="bot-editor-close"
          aria-label="关闭编辑器"
          title="关闭编辑器"
          onClick={onClose}
        >
          ×
        </button>
      </header>

      {shownError ? (
        <p className="ao-bot-editor-error" role="alert" data-testid="bot-editor-error">
          {shownError}
        </p>
      ) : null}

      {!isEdit ? (
        <div className="ao-bot-editor-section" data-testid="bot-editor-templates">
          <h3 className="ao-bot-editor-section-title">选择模板</h3>
          {templates.length ? (
            <div className="ao-bot-editor-template-grid" role="group" aria-label="AI 同事模板">
              {templates.map((template) => {
                const selected = draft.templateId === template.id;
                return (
                  <button
                    key={template.id}
                    type="button"
                    className={`ao-bot-editor-template${selected ? ' is-selected' : ''}`}
                    data-testid={`bot-editor-template-${template.id}`}
                    aria-pressed={selected}
                    onClick={() => selectTemplate(template)}
                  >
                    <span className="ao-bot-editor-template-name">{template.name}</span>
                    <span className="ao-bot-editor-template-desc">{template.description}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="ao-bot-editor-muted">暂无可用模板</p>
          )}
        </div>
      ) : (
        <div className="ao-bot-editor-template-current" data-testid="bot-editor-template-current">
          <span className="ao-bot-editor-label">当前模板</span>
          <span className="ao-bot-editor-template-current-name">
            {currentTemplate?.name || bot?.templateId || '未选模板'}
          </span>
        </div>
      )}

      <div className="ao-bot-editor-grid">
        <div className="ao-bot-editor-field">
          <label className="ao-bot-editor-label" htmlFor={nameId}>
            名称
          </label>
          <input
            id={nameId}
            type="text"
            className="ao-bot-editor-input"
            data-testid="bot-editor-name"
            maxLength={80}
            placeholder="例如：修 CI 的同事"
            value={draft.name}
            onChange={(event) => patchDraft({ name: event.target.value })}
          />
        </div>

        <div className="ao-bot-editor-field">
          <label className="ao-bot-editor-label" htmlFor={avatarId}>
            头像
          </label>
          <input
            id={avatarId}
            type="text"
            className="ao-bot-editor-input"
            data-testid="bot-editor-avatar"
            maxLength={8}
            placeholder="例如：🛠️"
            value={draft.avatar}
            onChange={(event) => patchDraft({ avatar: event.target.value })}
          />
        </div>

        <div className="ao-bot-editor-field is-wide">
          <label className="ao-bot-editor-label" htmlFor={purposeId}>
            职责
          </label>
          <textarea
            id={purposeId}
            className="ao-bot-editor-textarea"
            data-testid="bot-editor-purpose"
            rows={4}
            maxLength={600}
            placeholder="描述这位同事负责做什么"
            value={draft.purpose}
            onChange={(event) => patchDraft({ purpose: event.target.value })}
          />
        </div>

        <div className="ao-bot-editor-field">
          <label className="ao-bot-editor-label" htmlFor={workspaceId}>
            工作区
          </label>
          <select
            id={workspaceId}
            className="ao-bot-editor-select"
            data-testid="bot-editor-workspace"
            value={draft.workspaceId}
            onChange={(event) => patchDraft({ workspaceId: event.target.value })}
          >
            <option value="">不绑定工作区</option>
            {workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.name || workspace.id}
              </option>
            ))}
          </select>
        </div>

        <div className="ao-bot-editor-field">
          <label className="ao-bot-editor-label" htmlFor={agentId}>
            Agent
          </label>
          <select
            id={agentId}
            className="ao-bot-editor-select"
            data-testid="bot-editor-agent"
            value={draft.agentKind}
            onChange={(event) => patchDraft({ agentKind: event.target.value })}
          >
            {BOT_AGENT_KINDS.map((kind) => (
              <option key={kind.id} value={kind.id}>
                {kind.label}
              </option>
            ))}
          </select>
        </div>

        <div className="ao-bot-editor-field">
          <label className="ao-bot-editor-label" htmlFor={modelId}>
            模型
          </label>
          <input
            id={modelId}
            type="text"
            className="ao-bot-editor-input"
            data-testid="bot-editor-model"
            maxLength={60}
            placeholder="留空使用默认模型"
            value={draft.model}
            onChange={(event) => patchDraft({ model: event.target.value })}
          />
        </div>

        <div className="ao-bot-editor-field">
          <label className="ao-bot-editor-label" htmlFor={permissionId}>
            权限模式
          </label>
          <select
            id={permissionId}
            className="ao-bot-editor-select"
            data-testid="bot-editor-permission"
            value={draft.permissionMode}
            onChange={(event) => patchDraft({ permissionMode: event.target.value })}
          >
            {BOT_PERMISSION_MODES.map((permission) => (
              <option key={permission.id} value={permission.id}>
                {permission.label}
              </option>
            ))}
          </select>
        </div>

        <div className="ao-bot-editor-field is-wide">
          <label className="ao-bot-editor-label" htmlFor={soulId}>
            SOUL.md
          </label>
          <textarea
            id={soulId}
            className="ao-bot-editor-textarea ao-bot-editor-textarea--mono"
            data-testid="bot-editor-soul"
            rows={10}
            placeholder="定义这位同事的角色、语气与工作方式"
            value={draft.soul}
            onChange={(event) => patchDraft({ soul: event.target.value })}
          />
        </div>
      </div>

      {isEdit && bot ? (
        <section className="ao-bot-editor-section" data-testid="bot-editor-memory">
          <h3 className="ao-bot-editor-section-title">MEMORY.md</h3>
          <pre className="ao-bot-editor-memory-view" data-testid="bot-editor-memory-view">
            {bot.memory || '（空）'}
          </pre>
          <label className="ao-bot-editor-label" htmlFor={memoryId}>
            写入内容
          </label>
          <textarea
            id={memoryId}
            className="ao-bot-editor-textarea"
            data-testid="bot-editor-memory-input"
            rows={4}
            placeholder="输入要写入 MEMORY.md 的内容"
            value={memoryInput}
            onChange={(event) => {
              setMemoryInput(event.target.value);
              setLocalError('');
            }}
          />
          <div className="ao-bot-editor-inline-actions">
            <button
              type="button"
              className="ao-bot-editor-button"
              data-testid="bot-editor-memory-append"
              disabled={!memoryText || memoryActionsDisabled}
              onClick={() => {
                void writeMemory('append');
              }}
            >
              追加到 MEMORY.md
            </button>
            <button
              type="button"
              className="ao-bot-editor-button"
              data-testid="bot-editor-memory-overwrite"
              disabled={!memoryText || memoryActionsDisabled}
              onClick={() => {
                void writeMemory('overwrite');
              }}
            >
              覆盖 MEMORY.md
            </button>
          </div>
        </section>
      ) : null}

      {isEdit && bot ? (
        <section className="ao-bot-editor-section" data-testid="bot-editor-bindings">
          <h3 className="ao-bot-editor-section-title">自动化绑定</h3>
          {automations.length ? (
            <div className="ao-bot-editor-binding-list">
              {automations.map((automation) => {
                const checked = boundIds.includes(automation.id);
                const handlerMissing = checked ? !onUnbindAutomation : !onBindAutomation;
                return (
                  <label
                    key={automation.id}
                    className={`ao-bot-editor-binding${checked ? ' is-checked' : ''}`}
                  >
                    <input
                      type="checkbox"
                      className="ao-bot-editor-checkbox"
                      data-testid={`bot-editor-automation-${automation.id}`}
                      checked={checked}
                      disabled={Boolean(busy) || handlerMissing}
                      onChange={() => {
                        void toggleBinding(automation.id, checked);
                      }}
                    />
                    <span className="ao-bot-editor-binding-name">
                      {automation.name || automation.id}
                    </span>
                    <span
                      className={`ao-bot-editor-binding-status${
                        automation.enabled === false ? ' is-off' : ''
                      }`}
                    >
                      {automation.enabled === false ? '停用' : '启用'}
                    </span>
                  </label>
                );
              })}
            </div>
          ) : (
            <p className="ao-bot-editor-muted">暂无自动化，请先在「生态中心 → 自动化」创建</p>
          )}
        </section>
      ) : null}

      <div className="ao-bot-editor-actions">
        <button
          type="button"
          className="ao-bot-editor-button"
          data-testid="bot-editor-cancel"
          onClick={onClose}
        >
          取消
        </button>
        <button
          type="button"
          className="ao-bot-editor-button is-primary"
          data-testid="bot-editor-submit"
          disabled={Boolean(busy)}
          onClick={() => {
            void submit();
          }}
        >
          {isEdit ? '保存修改' : '创建同事'}
        </button>
      </div>
    </section>
  );
}
