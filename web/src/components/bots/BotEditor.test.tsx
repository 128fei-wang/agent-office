import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NETWORK_UNREACHABLE_MESSAGE } from '../../utils/format';
import { BotEditor } from './BotEditor';
import {
  draftFromBot,
  type BotDraft,
  type BotEditorComponentProps,
  type BotRecord,
  type BotTemplate
} from './botsUtils';

afterEach(cleanup);

const templates: BotTemplate[] = [
  {
    id: 'fix-ci',
    name: '修 CI',
    description: '修复 CI 失败',
    purpose: '定位并修复持续集成失败',
    soul: '# 修 CI SOUL'
  },
  {
    id: 'review',
    name: '审阅',
    description: '审阅 PR 改动',
    purpose: '审阅代码改动',
    soul: '# 审阅 SOUL'
  }
];

const workspaces = [
  { id: 'ws-1', name: '主工作区' },
  { id: 'ws-2', name: '' }
];

const automations = [
  { id: 'auto-1', name: '每日巡检', enabled: true },
  { id: 'auto-2', name: 'PR 事件', enabled: false }
];

const bot: BotRecord = {
  id: 'bot-1',
  name: '审阅同事',
  avatar: '🔍',
  purpose: '审阅 PR 改动',
  templateId: 'review',
  workspaceId: 'ws-1',
  agentKind: 'codex',
  model: 'gpt-5',
  permissionMode: 'supervised',
  automationIds: ['auto-1'],
  soul: '# MY SOUL',
  memory: '现有记忆内容',
  soulFile: '/state/bots/bot-1/SOUL.md',
  memoryFile: '/state/bots/bot-1/MEMORY.md',
  enabled: true,
  disabledAt: '',
  createdAt: '2026-12-17T08:00:00Z',
  updatedAt: '2026-12-17T08:00:00Z'
};

function setup(overrides: Partial<BotEditorComponentProps> = {}) {
  const onClose = vi.fn();
  const onSubmit = vi.fn(async (_draft: BotDraft): Promise<void> => {});
  const onWriteMemory = vi.fn(
    async (_mode: 'append' | 'overwrite', _content: string): Promise<void> => {}
  );
  const onBindAutomation = vi.fn(async (_automationId: string): Promise<void> => {});
  const onUnbindAutomation = vi.fn(async (_automationId: string): Promise<void> => {});

  const merged = {
    onClose,
    onSubmit,
    onWriteMemory,
    onBindAutomation,
    onUnbindAutomation,
    ...overrides
  };

  const props: BotEditorComponentProps = {
    open: true,
    mode: 'create',
    bot: null,
    templates,
    workspaces,
    automations,
    ...merged
  };

  const view = render(<BotEditor {...props} />);
  return {
    ...view,
    props,
    onClose: merged.onClose as typeof onClose,
    onSubmit: merged.onSubmit as typeof onSubmit,
    onWriteMemory: merged.onWriteMemory as typeof onWriteMemory,
    onBindAutomation: merged.onBindAutomation as typeof onBindAutomation,
    onUnbindAutomation: merged.onUnbindAutomation as typeof onUnbindAutomation
  };
}

function changeValue(testId: string, value: string): void {
  fireEvent.change(screen.getByTestId(testId), { target: { value } });
}

describe('BotEditor', () => {
  it('open=false 不渲染；create 渲染标题与模板网格，点模板填入职责与 SOUL', () => {
    const { container } = render(
      <BotEditor
        open={false}
        mode="create"
        bot={null}
        templates={templates}
        workspaces={workspaces}
        automations={automations}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />
    );
    expect(screen.queryByTestId('bot-editor')).not.toBeInTheDocument();
    expect(container.firstChild).toBeNull();

    cleanup();
    setup();

    expect(screen.getByTestId('bot-editor')).toHaveAttribute('aria-label', '新建 AI 同事');
    expect(screen.getByRole('heading', { name: '新建 AI 同事' })).toBeInTheDocument();
    expect(screen.getByTestId('bot-editor-templates')).toBeInTheDocument();
    expect(screen.getByTestId('bot-editor-template-fix-ci')).toHaveTextContent('修 CI');
    expect(screen.getByTestId('bot-editor-template-review')).toHaveTextContent('审阅 PR 改动');

    const reviewTemplate = screen.getByTestId('bot-editor-template-review');
    expect(reviewTemplate).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(reviewTemplate);

    expect(reviewTemplate).toHaveAttribute('aria-pressed', 'true');
    expect(reviewTemplate).toHaveClass('is-selected');
    expect(screen.getByTestId('bot-editor-purpose')).toHaveValue('审阅代码改动');
    expect(screen.getByTestId('bot-editor-soul')).toHaveValue('# 审阅 SOUL');
    expect(screen.getByTestId('bot-editor-template-fix-ci')).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  });

  it('校验必填项，填好后以完整 draft 调用 onSubmit', async () => {
    const { onSubmit } = setup();

    fireEvent.click(screen.getByTestId('bot-editor-submit'));
    expect(screen.getByTestId('bot-editor-error')).toHaveTextContent('请填写同事名称（1–40 字）');
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('bot-editor-template-review'));
    changeValue('bot-editor-name', '发布助手');
    changeValue('bot-editor-avatar', '🚀');
    changeValue('bot-editor-purpose', '负责发布前检查');
    changeValue('bot-editor-workspace', 'ws-1');
    changeValue('bot-editor-agent', 'claude');
    changeValue('bot-editor-model', 'claude-sonnet-5-6');
    changeValue('bot-editor-permission', 'auto');
    changeValue('bot-editor-soul', '# 发布助手 SOUL');

    expect(screen.queryByTestId('bot-editor-error')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('bot-editor-submit'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({
      name: '发布助手',
      avatar: '🚀',
      purpose: '负责发布前检查',
      templateId: 'review',
      workspaceId: 'ws-1',
      agentKind: 'claude',
      model: 'claude-sonnet-5-6',
      permissionMode: 'auto',
      soul: '# 发布助手 SOUL'
    });
  });

  it('edit 模式回填 bot、不显示模板选择器，改名称后提交并可由关闭/取消触发 onClose', async () => {
    const { onSubmit, onClose } = setup({ mode: 'edit', bot });

    expect(screen.getByTestId('bot-editor')).toHaveAttribute('aria-label', '编辑 AI 同事');
    expect(screen.getByRole('heading', { name: '编辑 审阅同事' })).toBeInTheDocument();
    expect(screen.queryByTestId('bot-editor-templates')).not.toBeInTheDocument();
    expect(screen.queryByTestId('bot-editor-template-review')).not.toBeInTheDocument();
    expect(screen.getByTestId('bot-editor-template-current')).toHaveTextContent('审阅');

    expect(screen.getByTestId('bot-editor-name')).toHaveValue('审阅同事');
    expect(screen.getByTestId('bot-editor-avatar')).toHaveValue('🔍');
    expect(screen.getByTestId('bot-editor-purpose')).toHaveValue('审阅 PR 改动');
    expect(screen.getByTestId('bot-editor-workspace')).toHaveValue('ws-1');
    expect(screen.getByTestId('bot-editor-agent')).toHaveValue('codex');
    expect(screen.getByTestId('bot-editor-model')).toHaveValue('gpt-5');
    expect(screen.getByTestId('bot-editor-permission')).toHaveValue('supervised');
    expect(screen.getByTestId('bot-editor-soul')).toHaveValue('# MY SOUL');
    expect(screen.getByTestId('bot-editor-submit')).toHaveTextContent('保存修改');

    changeValue('bot-editor-name', '审阅专家');
    fireEvent.click(screen.getByTestId('bot-editor-submit'));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith({
      ...draftFromBot(bot),
      name: '审阅专家',
      templateId: 'review'
    });

    fireEvent.click(screen.getByTestId('bot-editor-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('bot-editor-cancel'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('edit 模式 MEMORY 追加/覆盖、空内容禁用与错误显示', async () => {
    const { onWriteMemory } = setup({ mode: 'edit', bot });

    expect(screen.getByTestId('bot-editor-memory-view')).toHaveTextContent('现有记忆内容');
    expect(screen.getByTestId('bot-editor-memory-append')).toBeDisabled();
    expect(screen.getByTestId('bot-editor-memory-overwrite')).toBeDisabled();

    changeValue('bot-editor-memory-input', '   ');
    expect(screen.getByTestId('bot-editor-memory-append')).toBeDisabled();

    changeValue('bot-editor-memory-input', '新增记忆');
    expect(screen.getByTestId('bot-editor-memory-append')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('bot-editor-memory-append'));
    await waitFor(() => expect(onWriteMemory).toHaveBeenCalledWith('append', '新增记忆'));
    await waitFor(() => expect(screen.getByTestId('bot-editor-memory-input')).toHaveValue(''));
    expect(screen.getByTestId('bot-editor-memory-append')).toBeDisabled();

    changeValue('bot-editor-memory-input', '重置记忆');
    fireEvent.click(screen.getByTestId('bot-editor-memory-overwrite'));
    await waitFor(() => expect(onWriteMemory).toHaveBeenCalledWith('overwrite', '重置记忆'));
    await waitFor(() => expect(screen.getByTestId('bot-editor-memory-input')).toHaveValue(''));

    cleanup();
    setup({
      mode: 'edit',
      bot,
      onWriteMemory: vi.fn().mockRejectedValue(new Error('磁盘只读'))
    });
    changeValue('bot-editor-memory-input', '会失败的内容');
    fireEvent.click(screen.getByTestId('bot-editor-memory-append'));
    await waitFor(() =>
      expect(screen.getByTestId('bot-editor-error')).toHaveTextContent('磁盘只读')
    );
    expect(screen.getByTestId('bot-editor-memory-input')).toHaveValue('会失败的内容');

    cleanup();
    setup({ mode: 'edit', bot: { ...bot, memory: '' } });
    expect(screen.getByTestId('bot-editor-memory-view')).toHaveTextContent('（空）');
  });

  it('绑定：已绑定勾选、绑定/解绑回调、空列表文案与 busy 禁用', async () => {
    const { onBindAutomation, onUnbindAutomation } = setup({ mode: 'edit', bot });

    const bound = screen.getByTestId('bot-editor-automation-auto-1') as HTMLInputElement;
    const unbound = screen.getByTestId('bot-editor-automation-auto-2') as HTMLInputElement;
    expect(bound.checked).toBe(true);
    expect(unbound.checked).toBe(false);
    expect(screen.getByTestId('bot-editor-bindings')).toHaveTextContent('每日巡检');
    expect(screen.getByTestId('bot-editor-bindings')).toHaveTextContent('停用');

    fireEvent.click(unbound);
    await waitFor(() => expect(onBindAutomation).toHaveBeenCalledWith('auto-2'));
    expect(onUnbindAutomation).not.toHaveBeenCalled();

    fireEvent.click(bound);
    await waitFor(() => expect(onUnbindAutomation).toHaveBeenCalledWith('auto-1'));

    cleanup();
    setup({ mode: 'edit', bot, automations: [] });
    expect(screen.getByTestId('bot-editor-bindings')).toHaveTextContent(
      '暂无自动化，请先在「生态中心 → 自动化」创建'
    );

    cleanup();
    setup({ mode: 'edit', bot, busy: true });
    expect(screen.getByTestId('bot-editor-submit')).toBeDisabled();
    expect(screen.getByTestId('bot-editor-memory-append')).toBeDisabled();
    expect(screen.getByTestId('bot-editor-memory-overwrite')).toBeDisabled();
    expect(screen.getByTestId('bot-editor-automation-auto-1')).toBeDisabled();
    expect(screen.getByTestId('bot-editor-automation-auto-2')).toBeDisabled();

    cleanup();
    setup({ mode: 'edit', bot, onUnbindAutomation: undefined });
    expect(screen.getByTestId('bot-editor-automation-auto-1')).toBeDisabled();
    expect(screen.getByTestId('bot-editor-automation-auto-2')).not.toBeDisabled();
  });

  it('onSubmit 抛错显示错误；props.error 显示且 localError 优先', async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error('网络异常'));
    setup({ mode: 'edit', bot, onSubmit });

    fireEvent.click(screen.getByTestId('bot-editor-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('bot-editor-error')).toHaveTextContent('网络异常')
    );

    cleanup();
    const rejectedUnknown = vi.fn().mockRejectedValue('boom');
    setup({ mode: 'edit', bot, onSubmit: rejectedUnknown });
    fireEvent.click(screen.getByTestId('bot-editor-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('bot-editor-error')).toHaveTextContent('保存失败，请重试')
    );

    cleanup();
    setup({ error: '服务端出错' });
    expect(screen.getByTestId('bot-editor-error')).toHaveTextContent('服务端出错');

    fireEvent.click(screen.getByTestId('bot-editor-submit'));
    expect(screen.getByTestId('bot-editor-error')).toHaveTextContent('请填写同事名称（1–40 字）');

    cleanup();
    const rejectedNetwork = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    setup({ mode: 'edit', bot, onSubmit: rejectedNetwork });
    fireEvent.click(screen.getByTestId('bot-editor-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('bot-editor-error')).toHaveTextContent(NETWORK_UNREACHABLE_MESSAGE)
    );
    expect(screen.getByTestId('bot-editor-error')).not.toHaveTextContent('Failed to fetch');
  });
});
