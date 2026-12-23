import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotCard } from './BotCard';
import type { AutomationLite, BotRecord } from './botsUtils';

const automations: AutomationLite[] = [
  { id: 'auto-1', name: '每日巡检', trigger: { type: 'interval', everySeconds: 3600 } },
  { id: 'auto-2', name: 'PR 事件', trigger: { type: 'webhook' } },
  { id: 'auto-3', name: '发布检查', trigger: { type: 'webhook' } }
];

function makeBot(overrides: Partial<BotRecord> = {}): BotRecord {
  return {
    id: 'bot-1',
    name: '修 CI 同事',
    avatar: '🛠️',
    purpose: '定位并修复持续集成失败',
    templateId: 'fix-ci',
    workspaceId: 'ws-1',
    agentKind: 'claude',
    model: 'claude-sonnet-5-6',
    permissionMode: 'auto-edits',
    automationIds: ['auto-1', 'auto-2'],
    soul: '# SOUL',
    memory: '# MEMORY',
    soulFile: '',
    memoryFile: '',
    enabled: true,
    disabledAt: '',
    createdAt: '2026-12-17T08:00:00Z',
    updatedAt: '2026-12-17T08:00:00Z',
    ...overrides
  };
}

interface RenderOptions {
  bot?: BotRecord;
  templateName?: string;
  automations?: AutomationLite[];
  selected?: boolean;
  busy?: boolean;
}

function renderCard(options: RenderOptions = {}) {
  const onSelect = vi.fn();
  const onToggle = vi.fn();
  const onChat = vi.fn();
  const view = render(
    <BotCard
      bot={options.bot ?? makeBot()}
      templateName={options.templateName ?? '修 CI'}
      automations={options.automations ?? automations}
      selected={options.selected ?? false}
      busy={options.busy}
      onSelect={onSelect}
      onToggle={onToggle}
      onChat={onChat}
    />
  );
  return { ...view, onSelect, onToggle, onChat };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('BotCard', () => {
  it('renders bot identity, status, template, agent/model and bound automations', () => {
    const { onSelect } = renderCard();
    const card = screen.getByTestId('bot-card');
    expect(card.tagName).toBe('BUTTON');
    expect(card).toHaveAttribute('type', 'button');
    expect(card).toHaveAttribute('data-bot-id', 'bot-1');
    expect(card).toHaveAttribute('aria-pressed', 'false');
    expect(card).toHaveClass('ao-bot-card');
    expect(card).not.toHaveClass('is-selected');
    expect(card).not.toHaveClass('is-disabled');

    expect(card).toHaveTextContent('修 CI 同事');
    expect(card).toHaveTextContent('🛠️');
    expect(card).toHaveTextContent('定位并修复持续集成失败');
    expect(card).toHaveTextContent('修 CI');
    expect(card).toHaveTextContent('Claude Code');
    expect(card).toHaveTextContent('claude-sonnet-5-6');
    expect(card).toHaveTextContent('2 个自动化');
    expect(card).toHaveTextContent('每日巡检');
    expect(card).toHaveTextContent('PR 事件');
    expect(card).not.toHaveTextContent('发布检查');

    const status = screen.getByTestId('bot-card-status');
    expect(status).toHaveTextContent('启用中');
    expect(status).toHaveClass('is-ok');
    expect(status).toHaveAttribute('data-tone', 'ok');

    fireEvent.click(card);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('marks selected state with class and aria-pressed', () => {
    renderCard({ selected: true });
    const card = screen.getByTestId('bot-card');
    expect(card).toHaveClass('is-selected');
    expect(card).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows 未绑定自动化 when no automation is bound', () => {
    renderCard({ bot: makeBot({ automationIds: [] }) });
    expect(screen.getByTestId('bot-card')).toHaveTextContent('未绑定自动化');
  });

  it('shows enabled card actions and stops propagation on chat and toggle', () => {
    const { onSelect, onToggle, onChat } = renderCard();
    const chat = screen.getByTestId('bot-card-chat');
    const toggle = screen.getByTestId('bot-card-toggle');
    expect(chat).toHaveTextContent('对话');
    expect(chat).toBeEnabled();
    expect(toggle).toHaveTextContent('停用');
    expect(toggle).toBeEnabled();

    fireEvent.click(chat);
    expect(onChat).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('disables chat for a disabled bot and shows 启用', () => {
    renderCard({ bot: makeBot({ enabled: false, disabledAt: '2026-12-17T09:00:00Z' }) });
    const card = screen.getByTestId('bot-card');
    expect(card).toHaveClass('is-disabled');
    const status = screen.getByTestId('bot-card-status');
    expect(status).toHaveTextContent('已停用');
    expect(status).toHaveClass('is-muted');
    expect(status).toHaveAttribute('data-tone', 'muted');

    const chat = screen.getByTestId('bot-card-chat');
    expect(chat).toBeDisabled();
    expect(screen.getByTestId('bot-card-toggle')).toHaveTextContent('启用');
    expect(screen.getByTestId('bot-card-toggle')).toBeEnabled();
  });

  it('disables actions while busy', () => {
    renderCard({ busy: true });
    expect(screen.getByTestId('bot-card-chat')).toBeDisabled();
    expect(screen.getByTestId('bot-card-toggle')).toBeDisabled();
  });

  it('falls back to the bot template id and name initial when optional props are missing', () => {
    renderCard({
      bot: makeBot({ avatar: '', name: '审阅同事', templateId: 'review', agentKind: 'custom' }),
      templateName: ''
    });
    const card = screen.getByTestId('bot-card');
    expect(card).toHaveTextContent('审');
    expect(card).toHaveTextContent('review');
    expect(card).toHaveTextContent('custom');
    expect(within(card).getByTestId('bot-card-chat')).toBeInTheDocument();
  });
});
