import type { MouseEvent as ReactMouseEvent } from 'react';
import {
  BOT_AGENT_KINDS,
  botAvatarText,
  botStatusLabel,
  botStatusTone,
  boundAutomations,
  type AutomationLite,
  type BotRecord
} from './botsUtils';

export interface BotCardProps {
  bot: BotRecord;
  templateName?: string;
  automations: AutomationLite[];
  selected: boolean;
  busy?: boolean;
  onSelect: () => void;
  onToggle: () => void | Promise<void>;
  onChat: () => void | Promise<void>;
}

function runAction(
  event: ReactMouseEvent<HTMLButtonElement>,
  action: () => void | Promise<void>
): void {
  event.stopPropagation();
  try {
    const result = action();
    if (result && typeof (result as Promise<void>).then === 'function') {
      void (result as Promise<void>).catch(() => undefined);
    }
  } catch {
    // 具体错误由上层面板展示。
  }
}

export function BotCard({
  bot,
  templateName,
  automations,
  selected,
  busy = false,
  onSelect,
  onToggle,
  onChat
}: BotCardProps) {
  const bound = boundAutomations(bot, automations);
  const templateLabel = templateName || bot.templateId || '';
  const agentLabel =
    BOT_AGENT_KINDS.find((kind) => kind.id === bot.agentKind)?.label || bot.agentKind || '未知';
  const statusTone = botStatusTone(bot);
  const classes = ['ao-bot-card'];
  if (selected) classes.push('is-selected');
  if (!bot.enabled) classes.push('is-disabled');
  if (busy) classes.push('is-busy');
  const automationText = bound.length
    ? `已绑定 ${bound.length} 个自动化：${bound
        .slice(0, 2)
        .map((automation) => automation.name)
        .join('、')}${bound.length > 2 ? ' …' : ''}`
    : '未绑定自动化';

  return (
    <button
      type="button"
      className={classes.join(' ')}
      data-testid="bot-card"
      data-bot-id={bot.id}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <span className="ao-bot-card-top">
        <span className="ao-bot-card-avatar" aria-hidden="true">
          {botAvatarText(bot)}
        </span>
        <span className="ao-bot-card-heading">
          <span className="ao-bot-card-name">{bot.name}</span>
          <span
            className={`ao-bots-badge ao-bot-card-status is-${statusTone}`}
            data-testid="bot-card-status"
            data-tone={statusTone}
          >
            {botStatusLabel(bot)}
          </span>
        </span>
      </span>
      <span className="ao-bot-card-purpose">{bot.purpose || '（未填写职责）'}</span>
      <span className="ao-bot-card-meta">
        {templateLabel ? <span className="ao-bot-card-template">{templateLabel}</span> : null}
        <span className="ao-bot-card-agent">
          {agentLabel}
          {bot.model ? ` · ${bot.model}` : ''}
        </span>
      </span>
      <span className="ao-bot-card-automations">{automationText}</span>
      <span className="ao-bot-card-actions">
        <button
          type="button"
          className="ao-bots-button is-primary ao-bot-card-chat"
          data-testid="bot-card-chat"
          disabled={!bot.enabled || busy}
          onClick={(event) => runAction(event, onChat)}
        >
          对话
        </button>
        <button
          type="button"
          className="ao-bots-button ao-bot-card-toggle"
          data-testid="bot-card-toggle"
          disabled={busy}
          onClick={(event) => runAction(event, onToggle)}
        >
          {bot.enabled ? '停用' : '启用'}
        </button>
      </span>
    </button>
  );
}
