import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessagePriority, Transcript } from '../../api/types';
import { COMPOSER_DRAFTS_STORAGE_KEY, loadDraft, readDrafts, saveDraft } from '../../utils/drafts';
import { loadOfflineQueue } from '../../utils/offlineQueue';
import type { ComposerProps, ComposerSendInput } from '../contracts';
import { Composer } from './Composer';

vi.mock('../../store/workspaceStore', () => ({
  useWorkspaceStore: (
    selector: (state: {
      providers: Array<{ id: string; name?: string; models?: string[] }>;
    }) => unknown
  ) =>
    selector({
      providers: [
        { id: 'openai', name: 'OpenAI', models: ['gpt-5', 'gpt-5.1'] },
        { id: 'anthropic', name: 'Anthropic' }
      ]
    })
}));

function makeTranscript(overrides: Partial<Transcript> = {}): Transcript {
  return {
    run: {
      id: 'run-1',
      providerId: 'anthropic',
      model: 'claude-sonnet-4',
      effort: 'high'
    },
    workers: [
      {
        id: 'dispatch-abcdef123456',
        agentName: 'codex',
        status: 'running',
        providerId: 'openai',
        model: 'gpt-5',
        effort: 'medium'
      }
    ],
    dispatches: [
      {
        id: 'dispatch-fedcba654321',
        agentName: 'gemini',
        status: 'superseded'
      }
    ],
    ...overrides
  };
}

function setup(overrides: Partial<ComposerProps> = {}) {
  const onSend = vi.fn(async (_input: ComposerSendInput): Promise<void> => undefined);
  const props: ComposerProps = {
    transcript: makeTranscript(),
    sending: false,
    error: '',
    notice: '',
    onSend,
    ...overrides
  };
  const view = render(<Composer {...props} />);
  return { ...view, props, onSend };
}

function setNavigatorOnline(online: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', {
    configurable: true,
    get: () => online
  });
}

describe('Composer', () => {
  beforeEach(() => {
    window.localStorage.clear();
    setNavigatorOnline(true);
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    Reflect.deleteProperty(window.navigator, 'onLine');
    vi.restoreAllMocks();
  });

  it('默认发送给协调者，支持切换到 Worker 并传递目标与投递模式', async () => {
    const { onSend } = setup();

    const targetSelect = screen.getByTestId('composer-target') as HTMLSelectElement;
    expect(targetSelect).toHaveValue('coordinator');
    const optionLabels = Array.from(targetSelect.options).map((option) => option.textContent);
    expect(optionLabels.join(' ')).toContain('codex');
    expect(optionLabels.join(' ')).toContain('运行中');
    expect(optionLabels.join(' ')).not.toContain('running');
    expect(optionLabels.join(' ')).toContain('123456');
    expect(optionLabels.join(' ')).toContain('gemini');
    expect(optionLabels.join(' ')).toContain('已被取代');
    expect(optionLabels.join(' ')).not.toContain('superseded');
    expect(optionLabels.join(' ')).toContain('654321');
    const supersededOption = Array.from(targetSelect.options).find(
      (option) => option.value === 'dispatch-fedcba654321'
    );
    expect(supersededOption).toHaveAttribute('data-status', 'superseded');

    fireEvent.click(screen.getByRole('button', { name: '排队' }));
    expect(screen.getByText(/等待协调者当前轮结束/)).toBeInTheDocument();

    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: '整理下一步计划' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => {
      expect(onSend).toHaveBeenNthCalledWith(1, {
        text: '整理下一步计划',
        target: 'coordinator',
        mode: 'queue',
        priority: 'normal'
      });
    });
    await waitFor(() => expect(input).toHaveValue(''));

    fireEvent.change(targetSelect, { target: { value: 'dispatch-abcdef123456' } });
    fireEvent.click(screen.getByRole('button', { name: '打断' }));
    expect(screen.getByText(/先证明停止 Worker 当前轮/)).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '停止并改用方案 B' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => {
      expect(onSend).toHaveBeenNthCalledWith(2, {
        text: '停止并改用方案 B',
        target: 'dispatch-abcdef123456',
        mode: 'interrupt',
        priority: 'normal'
      });
    });
  });

  it('展示当前生效路由，并把非空覆盖字段传入 payload', async () => {
    const { onSend } = setup();

    expect(screen.getByTestId('composer-effective-route')).toHaveTextContent('anthropic');
    expect(screen.getByTestId('composer-effective-route')).toHaveTextContent('claude-sonnet-4');
    expect(screen.getByTestId('composer-effective-route')).toHaveTextContent('high');

    const provider = screen.getByLabelText('Provider');
    expect(within(provider).getByRole('option', { name: '不改（沿用当前）' })).toBeInTheDocument();
    expect(within(provider).getByRole('option', { name: 'OpenAI · openai' })).toBeInTheDocument();

    fireEvent.change(provider, { target: { value: 'openai' } });
    fireEvent.change(screen.getByLabelText('模型'), { target: { value: '  gpt-5.1  ' } });
    fireEvent.change(screen.getByLabelText('Effort'), { target: { value: 'xhigh' } });
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '用新模型继续' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith({
        text: '用新模型继续',
        target: 'coordinator',
        mode: 'immediate',
        priority: 'normal',
        providerId: 'openai',
        model: 'gpt-5.1',
        effort: 'xhigh'
      });
    });
  });

  it('路由覆盖区可以折叠和展开', () => {
    setup();
    const toggle = screen.getByTestId('composer-route-toggle');
    const routing = screen.getByTestId('composer-routing');

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(routing).not.toHaveAttribute('hidden');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(routing).toHaveAttribute('hidden');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(routing).not.toHaveAttribute('hidden');
  });

  it('发送失败时保留草稿并展示 error / notice 状态', async () => {
    const onSend = vi.fn(async (_input: ComposerSendInput) => {
      throw new Error('bridge unavailable');
    });
    const { props, rerender } = setup({ onSend });
    const input = screen.getByTestId('composer-input');

    fireEvent.change(input, { target: { value: '这条草稿不能丢' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(screen.getByTestId('composer-send')).toHaveTextContent('发送');
    });

    rerender(<Composer {...props} error="发送失败，请重试" />);
    expect(screen.getByRole('alert')).toHaveTextContent('发送失败，请重试');
    expect(input).toHaveValue('这条草稿不能丢');

    rerender(<Composer {...props} notice="已投递" />);
    expect(screen.getByTestId('composer-notice')).toHaveTextContent('已投递');
    expect(screen.getByTestId('composer-notice')).toHaveAttribute('role', 'status');
  });

  it('提交后立即进入发送中并阻止重复提交，完成后清空草稿', async () => {
    let resolveSend: (() => void) | undefined;
    const onSend = vi.fn(
      (_input: ComposerSendInput) =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        })
    );
    setup({ onSend });
    const input = screen.getByTestId('composer-input');
    const sendButton = screen.getByTestId('composer-send');

    fireEvent.change(input, { target: { value: '只提交一次' } });
    fireEvent.click(sendButton);
    fireEvent.click(sendButton);
    fireEvent.submit(screen.getByTestId('composer'));

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(sendButton).toBeDisabled();
    expect(sendButton).toHaveTextContent('发送中…');
    expect(sendButton).toHaveAttribute('aria-busy', 'true');
    expect(input).toBeDisabled();
    expect(screen.getByTestId('composer-target')).toBeDisabled();
    expect(screen.getByTestId('composer-priority')).toBeDisabled();

    await act(async () => {
      resolveSend?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(sendButton).toHaveTextContent('发送'));
    await waitFor(() => expect(input).toHaveValue(''));
    expect(sendButton).toBeDisabled();
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('props.sending 为 true 时禁用输入与发送，并显示发送中状态', () => {
    setup({ sending: true });

    const sendButton = screen.getByTestId('composer-send');
    expect(sendButton).toBeDisabled();
    expect(sendButton).toHaveTextContent('发送中…');
    expect(sendButton).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('composer-input')).toBeDisabled();
    expect(screen.getByTestId('composer-target')).toBeDisabled();
    expect(screen.getByTestId('composer-priority')).toBeDisabled();
    expect(screen.getByTestId('composer-provider')).toBeDisabled();
    expect(screen.getByTestId('composer-model')).toBeDisabled();
    expect(screen.getByTestId('composer-effort')).toBeDisabled();
  });

  it('支持 Ctrl+Enter 与 Cmd+Enter 发送，普通 Enter 不发送', async () => {
    const { onSend } = setup();
    const input = screen.getByTestId('composer-input');

    fireEvent.change(input, { target: { value: '快捷键发送' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(input).toHaveValue(''));

    fireEvent.change(input, { target: { value: 'Mac 快捷键发送' } });
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    expect(onSend).toHaveBeenLastCalledWith(
      expect.objectContaining({
        text: 'Mac 快捷键发送',
        target: 'coordinator',
        mode: 'immediate',
        priority: 'normal'
      })
    );
  });

  it('选中的 Worker 从 transcript 消失时回退到协调者', async () => {
    const { props, rerender, onSend } = setup();
    const targetSelect = screen.getByTestId('composer-target');

    fireEvent.change(targetSelect, { target: { value: 'dispatch-abcdef123456' } });
    expect(targetSelect).toHaveValue('dispatch-abcdef123456');

    rerender(<Composer {...props} transcript={makeTranscript({ workers: [], dispatches: [] })} />);
    await waitFor(() => expect(screen.getByTestId('composer-target')).toHaveValue('coordinator'));

    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '回到协调者' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith({
        text: '回到协调者',
        target: 'coordinator',
        mode: 'immediate',
        priority: 'normal'
      });
    });
  });

  it('默认选择普通优先级并把 normal 放进发送 payload', async () => {
    const { onSend } = setup();
    const priority = screen.getByTestId('composer-priority') as HTMLSelectElement;

    expect(priority).toHaveValue('normal');
    expect(Array.from(priority.options).map((option) => option.textContent)).toEqual([
      '低',
      '普通',
      '高',
      '紧急'
    ]);

    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '默认优先级' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith({
        text: '默认优先级',
        target: 'coordinator',
        mode: 'immediate',
        priority: 'normal'
      });
    });
  });

  it('选择紧急优先级后传递 urgent，并在发送中禁用、成功后保持选择', async () => {
    let resolveSend: (() => void) | undefined;
    const onSend = vi.fn(
      (_input: ComposerSendInput) =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        })
    );
    setup({ onSend });
    const priority = screen.getByTestId('composer-priority') as HTMLSelectElement;
    const input = screen.getByTestId('composer-input');

    fireEvent.change(priority, { target: { value: 'urgent' } });
    fireEvent.change(input, { target: { value: '立即处理' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    expect(onSend).toHaveBeenCalledWith({
      text: '立即处理',
      target: 'coordinator',
      mode: 'immediate',
      priority: 'urgent'
    });
    expect(priority).toBeDisabled();
    expect(priority).toHaveValue('urgent');

    await act(async () => {
      resolveSend?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('composer-send')).toHaveTextContent('发送'));
    expect(priority).toBeEnabled();
    expect(priority).toHaveValue('urgent');
  });

  it('发送失败后保留优先级选择以便重试', async () => {
    const onSend = vi
      .fn(async (_input: ComposerSendInput) => undefined)
      .mockRejectedValueOnce(new Error('发送失败'));
    setup({ onSend });
    const priority = screen.getByTestId('composer-priority') as HTMLSelectElement;
    const input = screen.getByTestId('composer-input');

    fireEvent.change(priority, { target: { value: 'urgent' } });
    fireEvent.change(input, { target: { value: '需要重试的紧急消息' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => expect(screen.getByTestId('composer-send')).toHaveTextContent('发送'));
    expect(priority).toHaveValue('urgent');
    expect(priority).toBeEnabled();
    expect(input).toHaveValue('需要重试的紧急消息');
  });

  it('应用 prefill 的文本、优先级、目标与回复上下文', async () => {
    const { props, rerender } = setup();
    const input = screen.getByTestId('composer-input');
    const threadId = 'thread-reply-context-1234567890';
    const parentMessageId = 'message-parent-context-9876543210';

    fireEvent.change(input, { target: { value: '旧草稿' } });
    rerender(
      <Composer
        {...props}
        prefill={{
          nonce: 1,
          text: '同意这个方案',
          priority: 'high',
          target: 'dispatch-abcdef123456',
          threadId,
          parentMessageId
        }}
      />
    );

    await waitFor(() => expect(input).toHaveValue('同意这个方案'));
    expect(screen.getByTestId('composer-priority')).toHaveValue('high');
    expect(screen.getByTestId('composer-target')).toHaveValue('dispatch-abcdef123456');

    const context = screen.getByTestId('composer-reply-context');
    expect(context).toHaveAttribute('role', 'group');
    expect(context).toHaveTextContent('回复消息');
    expect(context).toHaveTextContent('线程');
    expect(screen.getByTestId('composer-reply-parent')).toHaveAttribute('title', parentMessageId);
    expect(screen.getByTestId('composer-reply-parent').textContent).toContain('…');
    expect(screen.getByTestId('composer-reply-parent').textContent).not.toBe(parentMessageId);
    expect(screen.getByTestId('composer-reply-thread')).toHaveAttribute('title', threadId);
    expect(screen.getByTestId('composer-reply-thread').textContent).toContain('…');
    expect(loadDraft('run-1')).toMatchObject({
      text: '同意这个方案',
      priority: 'high',
      target: 'dispatch-abcdef123456'
    });
  });

  it('空 prefill.text 保留草稿，非法目标与优先级不覆盖当前选择', async () => {
    const { props, rerender } = setup();
    const input = screen.getByTestId('composer-input');
    const target = screen.getByTestId('composer-target');
    const priority = screen.getByTestId('composer-priority');

    fireEvent.change(input, { target: { value: '已有草稿' } });
    fireEvent.change(target, { target: { value: 'dispatch-abcdef123456' } });
    fireEvent.change(priority, { target: { value: 'low' } });

    rerender(
      <Composer
        {...props}
        prefill={{
          nonce: 2,
          text: '   ',
          target: 'missing-dispatch',
          priority: 'bogus' as MessagePriority,
          threadId: 'thr-1',
          parentMessageId: 'qmsg-1'
        }}
      />
    );

    await waitFor(() => expect(screen.getByTestId('composer-reply-context')).toBeInTheDocument());
    expect(input).toHaveValue('已有草稿');
    expect(target).toHaveValue('dispatch-abcdef123456');
    expect(priority).toHaveValue('low');
  });

  it('prefill nonce 变化时应用新预填，不因同 nonce 重渲染覆盖用户编辑', async () => {
    const { props, rerender } = setup();
    const input = screen.getByTestId('composer-input');
    const firstPrefill = {
      nonce: 10,
      text: '第一次预填',
      threadId: 'thr-one',
      parentMessageId: 'parent-one'
    };

    rerender(<Composer {...props} prefill={firstPrefill} />);
    await waitFor(() => expect(input).toHaveValue('第一次预填'));

    fireEvent.change(input, { target: { value: '用户继续编辑' } });
    rerender(<Composer {...props} prefill={{ ...firstPrefill }} />);
    expect(input).toHaveValue('用户继续编辑');
    expect(screen.getByTestId('composer-reply-parent')).toHaveAttribute('title', 'parent-one');

    rerender(
      <Composer
        {...props}
        prefill={{
          ...firstPrefill,
          nonce: 11,
          text: '第二次预填',
          threadId: 'thr-two',
          parentMessageId: 'parent-two'
        }}
      />
    );
    await waitFor(() => expect(input).toHaveValue('第二次预填'));
    expect(screen.getByTestId('composer-reply-thread')).toHaveAttribute('title', 'thr-two');
    expect(screen.getByTestId('composer-reply-parent')).toHaveAttribute('title', 'parent-two');
  });

  it('手动切换目标、优先级与模式后发送仍携带 threadId 和 parentMessageId', async () => {
    const { onSend } = setup({
      prefill: {
        nonce: 1,
        text: '按这个方向继续',
        threadId: 'thr-reply',
        parentMessageId: 'qmsg-parent'
      }
    });
    await waitFor(() => expect(screen.getByTestId('composer-reply-context')).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('composer-target'), {
      target: { value: 'dispatch-abcdef123456' }
    });
    fireEvent.change(screen.getByTestId('composer-priority'), { target: { value: 'urgent' } });
    fireEvent.click(screen.getByRole('button', { name: '排队' }));
    expect(screen.getByTestId('composer-reply-context')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith({
        text: '按这个方向继续',
        target: 'dispatch-abcdef123456',
        mode: 'queue',
        priority: 'urgent',
        threadId: 'thr-reply',
        parentMessageId: 'qmsg-parent'
      });
    });
  });

  it('清除回复上下文后保留输入、通知父组件并从发送 payload 移除上下文字段', async () => {
    const onClearPrefill = vi.fn();
    const { onSend } = setup({
      prefill: {
        nonce: 1,
        text: '继续处理',
        threadId: 'thr-clear',
        parentMessageId: 'qmsg-clear'
      },
      onClearPrefill
    });
    await waitFor(() => expect(screen.getByTestId('composer-reply-context')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '清除回复上下文' }));

    expect(screen.queryByTestId('composer-reply-context')).not.toBeInTheDocument();
    expect(onClearPrefill).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('composer-input')).toHaveValue('继续处理');
    expect(screen.getByTestId('composer-input')).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith({
        text: '继续处理',
        target: 'coordinator',
        mode: 'immediate',
        priority: 'normal'
      });
    });
    expect(onSend.mock.calls[0][0]).not.toHaveProperty('threadId');
    expect(onSend.mock.calls[0][0]).not.toHaveProperty('parentMessageId');
  });

  it('发送成功后清除回复上下文并调用 onClearPrefill，保留优先级', async () => {
    const onClearPrefill = vi.fn();
    const { onSend } = setup({
      prefill: {
        nonce: 1,
        text: '成功回复',
        priority: 'high',
        threadId: 'thr-success',
        parentMessageId: 'qmsg-success'
      },
      onClearPrefill
    });
    await waitFor(() => expect(screen.getByTestId('composer-reply-context')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => expect(onClearPrefill).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByTestId('composer-reply-context')).not.toBeInTheDocument()
    );
    expect(screen.getByTestId('composer-input')).toHaveValue('');
    expect(screen.getByTestId('composer-priority')).toHaveValue('high');
    expect(onSend).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: 'thr-success',
        parentMessageId: 'qmsg-success'
      })
    );
  });

  it('发送失败保留回复上下文、草稿与优先级，且不调用 onClearPrefill', async () => {
    const onSend = vi
      .fn(async (_input: ComposerSendInput) => undefined)
      .mockRejectedValueOnce(new Error('发送失败'));
    const onClearPrefill = vi.fn();
    setup({
      onSend,
      onClearPrefill,
      prefill: {
        nonce: 1,
        text: '失败后重试',
        priority: 'urgent',
        target: 'dispatch-abcdef123456',
        threadId: 'thr-fail',
        parentMessageId: 'qmsg-fail'
      }
    });
    await waitFor(() => expect(screen.getByTestId('composer-reply-context')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => expect(screen.getByTestId('composer-send')).toHaveTextContent('发送'));
    expect(screen.getByTestId('composer-reply-context')).toBeInTheDocument();
    expect(screen.getByTestId('composer-input')).toHaveValue('失败后重试');
    expect(screen.getByTestId('composer-priority')).toHaveValue('urgent');
    expect(screen.getByTestId('composer-target')).toHaveValue('dispatch-abcdef123456');
    expect(onClearPrefill).not.toHaveBeenCalled();
  });

  it('切换 Run 后清除回复上下文，避免旧线程带入新运行', async () => {
    const { props, rerender } = setup({
      prefill: {
        nonce: 1,
        text: '旧运行回复',
        threadId: 'thr-old',
        parentMessageId: 'qmsg-old'
      }
    });
    await waitFor(() => expect(screen.getByTestId('composer-reply-context')).toBeInTheDocument());

    rerender(<Composer {...props} transcript={makeTranscript({ run: { id: 'run-2' } })} />);

    await waitFor(() =>
      expect(screen.queryByTestId('composer-reply-context')).not.toBeInTheDocument()
    );
    expect(screen.getByTestId('composer-priority')).toHaveValue('normal');
  });

  it('父组件清空 prefill 后同步移除回复上下文', async () => {
    const { props, rerender } = setup({
      prefill: {
        nonce: 1,
        threadId: 'thr-parent-clear',
        parentMessageId: 'qmsg-parent-clear'
      }
    });
    await waitFor(() => expect(screen.getByTestId('composer-reply-context')).toBeInTheDocument());

    rerender(<Composer {...props} prefill={null} />);

    await waitFor(() =>
      expect(screen.queryByTestId('composer-reply-context')).not.toBeInTheDocument()
    );
  });

  it('选择 @all 时忽略单个目标发送 route，成功后重置路由并保留目标值', async () => {
    const { onSend } = setup();
    const routeSelect = screen.getByTestId('composer-route-select') as HTMLSelectElement;
    const targetSelect = screen.getByTestId('composer-target') as HTMLSelectElement;

    expect(Array.from(routeSelect.options).map((option) => option.textContent)).toEqual([
      '默认（按“发送给”目标）',
      '全部 Worker（群发）',
      '空闲 Worker',
      '指定 Agent 名称',
      '指定 Worktree'
    ]);

    fireEvent.change(targetSelect, { target: { value: 'dispatch-abcdef123456' } });
    fireEvent.change(routeSelect, { target: { value: '@all' } });
    expect(targetSelect).toHaveValue('dispatch-abcdef123456');
    expect(targetSelect).toBeDisabled();
    expect(screen.getByTestId('composer-route-broadcast-hint')).toHaveTextContent(
      '将按路由投递给多个 Worker（忽略单个发送目标）'
    );

    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '全体注意' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith({
        text: '全体注意',
        route: '@all',
        mode: 'immediate',
        priority: 'normal'
      });
    });
    expect(onSend.mock.calls[0][0]).not.toHaveProperty('target');

    await waitFor(() => expect(routeSelect).toHaveValue(''));
    expect(targetSelect).toBeEnabled();
    expect(targetSelect).toHaveValue('dispatch-abcdef123456');
    expect(screen.queryByTestId('composer-route-broadcast-hint')).not.toBeInTheDocument();
    expect(screen.getByTestId('composer-input')).toHaveValue('');
  });

  it('选择 @idle 发送群发路由并保留优先级', async () => {
    const { onSend } = setup();

    fireEvent.change(screen.getByTestId('composer-priority'), { target: { value: 'high' } });
    fireEvent.change(screen.getByTestId('composer-route-select'), {
      target: { value: '@idle' }
    });
    expect(screen.getByTestId('composer-target')).toBeDisabled();
    expect(screen.getByTestId('composer-route-broadcast-hint')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('composer-input'), {
      target: { value: '空闲 Worker 接手' }
    });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith({
        text: '空闲 Worker 接手',
        route: '@idle',
        mode: 'immediate',
        priority: 'high'
      });
    });
    expect(onSend.mock.calls[0][0]).not.toHaveProperty('target');
    await waitFor(() => expect(screen.getByTestId('composer-route-select')).toHaveValue(''));
    expect(screen.getByTestId('composer-priority')).toHaveValue('high');
  });

  it('@agent 空白值阻止发送并显示 alert，填写后 trim 再拼接 route', async () => {
    const { onSend } = setup();

    fireEvent.change(screen.getByTestId('composer-route-select'), {
      target: { value: '@agent' }
    });
    const agentInput = screen.getByTestId('composer-route-agent') as HTMLInputElement;
    expect(agentInput).toHaveAttribute('placeholder', 'Worker agent 名称');
    fireEvent.change(screen.getByTestId('composer-input'), {
      target: { value: '指定 Agent 处理' }
    });
    fireEvent.change(agentInput, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    expect(onSend).not.toHaveBeenCalled();
    expect(agentInput).toHaveFocus();
    expect(agentInput).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('composer-route-error')).toHaveAttribute('role', 'alert');
    expect(screen.getByTestId('composer-route-error')).toHaveTextContent(
      '请填写目标 Agent 名称，不能为空'
    );

    fireEvent.change(agentInput, { target: { value: '  codex  ' } });
    expect(screen.queryByTestId('composer-route-error')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith({
        text: '指定 Agent 处理',
        route: '@agent:codex',
        mode: 'immediate',
        priority: 'normal'
      });
    });
    expect(onSend.mock.calls[0][0]).not.toHaveProperty('target');
  });

  it('@worktree 支持分支或路径并 trim 后拼接 route', async () => {
    const { onSend } = setup();

    fireEvent.change(screen.getByTestId('composer-route-select'), {
      target: { value: '@worktree' }
    });
    const worktreeInput = screen.getByTestId('composer-route-worktree') as HTMLInputElement;
    expect(worktreeInput).toHaveAttribute('placeholder', '分支名或 worktree 路径');
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '按工作树投递' } });
    fireEvent.change(worktreeInput, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(onSend).not.toHaveBeenCalled();
    expect(worktreeInput).toHaveFocus();
    expect(screen.getByTestId('composer-route-error')).toHaveTextContent(
      '请填写目标 Worktree，不能为空'
    );

    fireEvent.change(worktreeInput, { target: { value: '  feature/composer route  ' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith({
        text: '按工作树投递',
        route: '@worktree:feature/composer route',
        mode: 'immediate',
        priority: 'normal'
      });
    });
    expect(onSend.mock.calls[0][0]).not.toHaveProperty('target');
  });

  it('显式路由可与优先级、模式、模型覆盖和回复上下文组合发送', async () => {
    const { onSend } = setup({
      prefill: {
        nonce: 1,
        text: '沿线程群发',
        target: 'dispatch-abcdef123456',
        threadId: 'thr-route-combo',
        parentMessageId: 'qmsg-route-combo'
      }
    });
    await waitFor(() => expect(screen.getByTestId('composer-reply-context')).toBeInTheDocument());

    fireEvent.change(screen.getByTestId('composer-route-select'), {
      target: { value: '@worktree' }
    });
    fireEvent.change(screen.getByTestId('composer-route-worktree'), {
      target: { value: 'feature/combo' }
    });
    fireEvent.change(screen.getByTestId('composer-priority'), { target: { value: 'urgent' } });
    fireEvent.click(screen.getByRole('button', { name: '排队' }));
    fireEvent.change(screen.getByTestId('composer-provider'), { target: { value: 'openai' } });
    fireEvent.change(screen.getByTestId('composer-model'), { target: { value: '  gpt-5.1  ' } });
    fireEvent.change(screen.getByTestId('composer-effort'), { target: { value: 'xhigh' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith({
        text: '沿线程群发',
        route: '@worktree:feature/combo',
        mode: 'queue',
        priority: 'urgent',
        threadId: 'thr-route-combo',
        parentMessageId: 'qmsg-route-combo',
        providerId: 'openai',
        model: 'gpt-5.1',
        effort: 'xhigh'
      });
    });
    expect(onSend.mock.calls[0][0]).not.toHaveProperty('target');
  });

  it('发送失败保留路由、路由值、草稿、优先级与上下文，重试成功后重置', async () => {
    const onSend = vi
      .fn(async (_input: ComposerSendInput) => undefined)
      .mockRejectedValueOnce(new Error('发送失败'));
    const onClearPrefill = vi.fn();
    setup({
      onSend,
      onClearPrefill,
      prefill: {
        nonce: 1,
        text: '失败后继续使用路由',
        target: 'dispatch-abcdef123456',
        priority: 'urgent',
        threadId: 'thr-route-fail',
        parentMessageId: 'qmsg-route-fail'
      }
    });
    await waitFor(() => expect(screen.getByTestId('composer-reply-context')).toBeInTheDocument());

    const routeSelect = screen.getByTestId('composer-route-select') as HTMLSelectElement;
    fireEvent.change(routeSelect, { target: { value: '@agent' } });
    const agentInput = screen.getByTestId('composer-route-agent') as HTMLInputElement;
    fireEvent.change(agentInput, { target: { value: '  codex  ' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('composer-send')).toBeEnabled());
    expect(routeSelect).toHaveValue('@agent');
    expect(agentInput).toHaveValue('  codex  ');
    expect(screen.getByTestId('composer-input')).toHaveValue('失败后继续使用路由');
    expect(screen.getByTestId('composer-priority')).toHaveValue('urgent');
    expect(screen.getByTestId('composer-reply-context')).toBeInTheDocument();
    expect(onClearPrefill).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(routeSelect).toHaveValue(''));
    expect(screen.queryByTestId('composer-route-agent')).not.toBeInTheDocument();
    expect(screen.getByTestId('composer-input')).toHaveValue('');
    expect(onClearPrefill).toHaveBeenCalledTimes(1);
  });

  it('切换 Run 重置投递路由、路由值输入与校验错误', async () => {
    const { props, rerender } = setup();

    fireEvent.change(screen.getByTestId('composer-route-select'), {
      target: { value: '@agent' }
    });
    const agentInput = screen.getByTestId('composer-route-agent') as HTMLInputElement;
    fireEvent.change(agentInput, { target: { value: 'codex' } });
    fireEvent.change(agentInput, { target: { value: '   ' } });
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '旧运行消息' } });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(screen.getByTestId('composer-route-error')).toBeInTheDocument();

    rerender(<Composer {...props} transcript={makeTranscript({ run: { id: 'run-2' } })} />);

    await waitFor(() => expect(screen.getByTestId('composer-route-select')).toHaveValue(''));
    expect(screen.queryByTestId('composer-route-agent')).not.toBeInTheDocument();
    expect(screen.queryByTestId('composer-route-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('composer-target')).toBeEnabled();

    fireEvent.change(screen.getByTestId('composer-route-select'), {
      target: { value: '@agent' }
    });
    expect(screen.getByTestId('composer-route-agent')).toHaveValue('');
  });

  it('发送中立即禁用投递路由与路由值输入', async () => {
    let resolveSend: (() => void) | undefined;
    const onSend = vi.fn(
      (_input: ComposerSendInput) =>
        new Promise<void>((resolve) => {
          resolveSend = resolve;
        })
    );
    setup({ onSend });

    fireEvent.change(screen.getByTestId('composer-route-select'), {
      target: { value: '@worktree' }
    });
    const worktreeInput = screen.getByTestId('composer-route-worktree') as HTMLInputElement;
    fireEvent.change(worktreeInput, { target: { value: 'feature/busy' } });
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '发送中禁用路由' } });
    fireEvent.click(screen.getByTestId('composer-send'));

    expect(screen.getByTestId('composer-route-select')).toBeDisabled();
    expect(worktreeInput).toBeDisabled();
    expect(screen.getByTestId('composer-target')).toBeDisabled();
    expect(screen.getByTestId('composer-send')).toBeDisabled();

    await act(async () => {
      resolveSend?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByTestId('composer-route-select')).toBeEnabled());
    expect(screen.getByTestId('composer-route-select')).toHaveValue('');
    expect(screen.queryByTestId('composer-route-worktree')).not.toBeInTheDocument();
  });

  it('输入与选项变更后防抖保存草稿', async () => {
    setup();
    const input = screen.getByTestId('composer-input');

    fireEvent.change(screen.getByTestId('composer-target'), {
      target: { value: 'dispatch-abcdef123456' }
    });
    fireEvent.change(screen.getByTestId('composer-priority'), { target: { value: 'high' } });
    fireEvent.click(screen.getByTestId('composer-mode-queue'));
    fireEvent.change(input, { target: { value: '防抖保存草稿' } });

    expect(loadDraft('run-1')).toBeNull();
    await waitFor(() => {
      expect(loadDraft('run-1')).toMatchObject({
        text: '防抖保存草稿',
        target: 'dispatch-abcdef123456',
        mode: 'queue',
        priority: 'high'
      });
    });
    expect(loadDraft('run-1')?.updatedAt).toEqual(expect.any(Number));
  });

  it('切换 Run 前落盘旧草稿，并恢复各 Run 的文本、目标、模式与优先级', async () => {
    const { props, rerender } = setup();
    const workerId = 'dispatch-abcdef123456';

    fireEvent.change(screen.getByTestId('composer-target'), { target: { value: workerId } });
    fireEvent.change(screen.getByTestId('composer-priority'), { target: { value: 'high' } });
    fireEvent.click(screen.getByTestId('composer-mode-queue'));
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '运行一草稿' } });

    rerender(<Composer {...props} transcript={makeTranscript({ run: { id: 'run-2' } })} />);

    expect(loadDraft('run-1')).toMatchObject({
      text: '运行一草稿',
      target: workerId,
      mode: 'queue',
      priority: 'high'
    });
    expect(screen.getByTestId('composer-input')).toHaveValue('');
    expect(screen.getByTestId('composer-target')).toHaveValue('coordinator');
    expect(screen.getByTestId('composer-priority')).toHaveValue('normal');
    expect(screen.getByTestId('composer-mode-immediate')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.change(screen.getByTestId('composer-priority'), { target: { value: 'urgent' } });
    fireEvent.click(screen.getByTestId('composer-mode-interrupt'));
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '运行二草稿' } });

    rerender(<Composer {...props} transcript={makeTranscript({ run: { id: 'run-1' } })} />);

    await waitFor(() => expect(screen.getByTestId('composer-input')).toHaveValue('运行一草稿'));
    expect(screen.getByTestId('composer-target')).toHaveValue(workerId);
    expect(screen.getByTestId('composer-priority')).toHaveValue('high');
    expect(screen.getByTestId('composer-mode-queue')).toHaveAttribute('aria-pressed', 'true');
    expect(loadDraft('run-2')).toMatchObject({
      text: '运行二草稿',
      target: 'coordinator',
      mode: 'interrupt',
      priority: 'urgent'
    });
  });

  it('清空文本时立即移除该 Run 草稿', () => {
    const first = setup();
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '待清空草稿' } });
    first.unmount();
    expect(loadDraft('run-1')?.text).toBe('待清空草稿');

    setup();
    const restoredInput = screen.getByTestId('composer-input');
    expect(restoredInput).toHaveValue('待清空草稿');
    expect(screen.getByTestId('composer-draft-restored')).toBeInTheDocument();

    fireEvent.change(restoredInput, { target: { value: '' } });
    expect(loadDraft('run-1')).toBeNull();
    expect(screen.queryByTestId('composer-draft-restored')).not.toBeInTheDocument();
  });

  it('发送失败时保留草稿与选项并立即持久化', async () => {
    const onSend = vi.fn(async (_input: ComposerSendInput) => {
      throw new Error('网络中断');
    });
    setup({ onSend });

    fireEvent.change(screen.getByTestId('composer-target'), {
      target: { value: 'dispatch-abcdef123456' }
    });
    fireEvent.change(screen.getByTestId('composer-priority'), { target: { value: 'urgent' } });
    fireEvent.click(screen.getByTestId('composer-mode-interrupt'));
    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '失败后保留' } });
    fireEvent.click(screen.getByTestId('composer-send'));

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('composer-send')).toHaveTextContent('发送'));
    expect(screen.getByTestId('composer-input')).toHaveValue('失败后保留');
    expect(loadDraft('run-1')).toMatchObject({
      text: '失败后保留',
      target: 'dispatch-abcdef123456',
      mode: 'interrupt',
      priority: 'urgent'
    });
  });

  it('发送成功后清除草稿并取消待执行的防抖保存', async () => {
    const onSend = vi.fn(async (_input: ComposerSendInput): Promise<void> => undefined);
    setup({ onSend });

    fireEvent.change(screen.getByTestId('composer-input'), { target: { value: '成功即清除' } });
    fireEvent.click(screen.getByTestId('composer-send'));

    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('composer-input')).toHaveValue(''));
    expect(loadDraft('run-1')).toBeNull();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    expect(loadDraft('run-1')).toBeNull();
  });

  it('卸载时同步 flush 防抖窗口内的最新草稿与选项', () => {
    const { unmount } = setup();

    fireEvent.change(screen.getByTestId('composer-target'), {
      target: { value: 'dispatch-abcdef123456' }
    });
    fireEvent.change(screen.getByTestId('composer-priority'), { target: { value: 'urgent' } });
    fireEvent.click(screen.getByTestId('composer-mode-queue'));
    fireEvent.change(screen.getByTestId('composer-input'), {
      target: { value: '卸载前最后输入' }
    });

    expect(loadDraft('run-1')).toBeNull();
    unmount();
    expect(loadDraft('run-1')).toMatchObject({
      text: '卸载前最后输入',
      target: 'dispatch-abcdef123456',
      mode: 'queue',
      priority: 'urgent'
    });
  });

  it('离线时显示提示、禁用并阻止发送，但允许输入并保存草稿', async () => {
    setNavigatorOnline(false);
    const { onSend } = setup();

    const offlineHint = screen.getByTestId('composer-offline');
    expect(offlineHint).toHaveAttribute('role', 'status');
    expect(offlineHint).toHaveTextContent(
      '当前离线：草稿会保存在本机，可继续输入或加入离线发送队列'
    );

    const input = screen.getByTestId('composer-input');
    const sendButton = screen.getByTestId('composer-send');
    expect(input).toBeEnabled();
    fireEvent.change(input, { target: { value: '离线也能输入' } });
    expect(sendButton).toBeDisabled();
    expect(sendButton).not.toHaveAttribute('aria-busy', 'true');

    fireEvent.click(sendButton);
    fireEvent.submit(screen.getByTestId('composer'));
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(onSend).not.toHaveBeenCalled();
    expect(input).toHaveValue('离线也能输入');
    expect(screen.getByTestId('composer-offline')).toBeInTheDocument();

    await waitFor(() => {
      expect(loadDraft('run-1')).toMatchObject({ text: '离线也能输入' });
    });
  });

  it('恢复在线只显示提示、不自动发送，随后可手动发送成功', async () => {
    setNavigatorOnline(false);
    const { onSend } = setup();
    const input = screen.getByTestId('composer-input');

    fireEvent.change(input, { target: { value: '恢复后手动发送' } });
    expect(screen.getByTestId('composer-offline')).toBeInTheDocument();

    setNavigatorOnline(true);
    fireEvent(window, new Event('online'));

    await waitFor(() => expect(screen.queryByTestId('composer-offline')).not.toBeInTheDocument());
    const onlineHint = screen.getByTestId('composer-online');
    expect(onlineHint).toHaveAttribute('role', 'status');
    expect(onlineHint).toHaveTextContent('网络已恢复，草稿已保留，可继续发送');
    expect(input).toHaveValue('恢复后手动发送');
    expect(onSend).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(loadDraft('run-1')).toMatchObject({ text: '恢复后手动发送' });
    });

    const sendButton = screen.getByTestId('composer-send');
    expect(sendButton).toBeEnabled();
    fireEvent.click(sendButton);
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(input).toHaveValue(''));
    expect(screen.queryByTestId('composer-online')).not.toBeInTheDocument();
    expect(loadDraft('run-1')).toBeNull();
  });

  it('离线可加入队列，重连不自动发送，手动发送使用稳定 requestId 并移除', async () => {
    setNavigatorOnline(false);
    const onSend = vi.fn(async (_input: ComposerSendInput) => undefined);
    setup({ onSend });
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: '离线队列消息' } });
    expect(screen.queryByTestId('composer-offline-enqueue')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('composer-offline-enqueue'));
    expect(screen.queryByTestId('composer-offline-enqueue')).not.toBeInTheDocument();
    expect(input).toHaveValue('');
    expect(loadDraft('run-1')).toBeNull();
    expect(screen.getByTestId('composer-offline-queue-notice')).toHaveTextContent(
      '恢复网络后需手动发送'
    );
    const queued = loadOfflineQueue('run-1');
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      text: '离线队列消息',
      target: 'coordinator'
    });
    expect(queued[0].requestId).toMatch(/^offline-/);
    expect(screen.getByTestId(`composer-offline-item-${queued[0].requestId}`)).toHaveTextContent(
      '离线队列消息'
    );
    expect(onSend).not.toHaveBeenCalled();

    setNavigatorOnline(true);
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(screen.queryByTestId('composer-offline')).not.toBeInTheDocument());
    expect(screen.getByTestId('composer-online')).toHaveTextContent('不会自动提交');
    expect(onSend).not.toHaveBeenCalled();

    let resolveQueueSend!: (value: undefined) => void;
    onSend.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          resolveQueueSend = resolve;
        })
    );
    const send = screen.getByTestId(`composer-offline-send-${queued[0].requestId}`);
    fireEvent.click(send);
    expect(send).toBeDisabled();
    expect(send).toHaveTextContent('发送中…');
    expect(send).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId(`composer-offline-cancel-${queued[0].requestId}`)).toBeDisabled();
    fireEvent.click(send);
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '离线队列消息',
        requestId: queued[0].requestId
      })
    );
    await act(async () => {
      resolveQueueSend(undefined);
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.queryByTestId('composer-offline-queue')).not.toBeInTheDocument()
    );
    expect(loadOfflineQueue('run-1')).toEqual([]);
    expect(screen.getByTestId('composer-offline-queue-notice')).toHaveTextContent(
      '离线队列消息已发送'
    );
  });

  it('发送失败后可显式入队，并支持逐条失败重试与取消', async () => {
    const onSend = vi
      .fn(async (_input: ComposerSendInput): Promise<void> => undefined)
      .mockRejectedValueOnce(new Error('network down'));
    setup({ onSend });
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: '失败后入队' } });
    fireEvent.click(screen.getByTestId('composer-send'));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('composer-offline-enqueue')).toBeInTheDocument();
    expect(input).toHaveValue('失败后入队');
    expect(loadDraft('run-1')).toMatchObject({ text: '失败后入队' });

    fireEvent.click(screen.getByTestId('composer-offline-enqueue'));
    expect(loadOfflineQueue('run-1')).toHaveLength(1);
    expect(input).toHaveValue('');
    const first = loadOfflineQueue('run-1')[0];

    setNavigatorOnline(false);
    fireEvent(window, new Event('offline'));
    fireEvent.change(input, { target: { value: '稍后取消' } });
    fireEvent.click(screen.getByTestId('composer-offline-enqueue'));
    const second = loadOfflineQueue('run-1').find((item) => item.requestId !== first.requestId)!;
    expect(second.text).toBe('稍后取消');
    setNavigatorOnline(true);
    fireEvent(window, new Event('online'));

    let rejectSend!: (reason?: unknown) => void;
    onSend.mockImplementationOnce(
      (_input: ComposerSendInput) =>
        new Promise<undefined>((_resolve, reject) => {
          rejectSend = reject;
        })
    );
    const sendFirst = screen.getByTestId(`composer-offline-send-${first.requestId}`);
    fireEvent.click(sendFirst);
    expect(sendFirst).toHaveTextContent('发送中…');
    await act(async () => {
      rejectSend(new Error('server down'));
      await Promise.resolve();
    });
    expect(
      await screen.findByTestId(`composer-offline-error-${first.requestId}`)
    ).toHaveTextContent('server down');
    expect(sendFirst).toHaveTextContent('重试发送');
    expect(screen.getByTestId(`composer-offline-cancel-${second.requestId}`)).toBeEnabled();

    fireEvent.click(screen.getByTestId(`composer-offline-cancel-${second.requestId}`));
    expect(loadOfflineQueue('run-1').map((item) => item.requestId)).toEqual([first.requestId]);

    onSend.mockResolvedValueOnce(undefined);
    fireEvent.click(sendFirst);
    await waitFor(() => expect(loadOfflineQueue('run-1')).toEqual([]));
    expect(onSend).toHaveBeenCalledTimes(3);
    expect(onSend.mock.calls[1][0].requestId).toBe(first.requestId);
    expect(onSend.mock.calls[2][0].requestId).toBe(first.requestId);
  });

  it('离线队列按 Run 持久化，切换 Run 不串消息', () => {
    setNavigatorOnline(false);
    const first = setup();
    fireEvent.change(screen.getByTestId('composer-input'), {
      target: { value: '运行一待发送' }
    });
    fireEvent.click(screen.getByTestId('composer-offline-enqueue'));
    expect(loadOfflineQueue('run-1')).toHaveLength(1);
    first.unmount();

    const second = setup();
    expect(screen.getByTestId('composer-offline-queue')).toHaveTextContent('运行一待发送');
    second.rerender(
      <Composer {...second.props} transcript={makeTranscript({ run: { id: 'run-2' } })} />
    );
    expect(screen.queryByTestId('composer-offline-queue')).not.toBeInTheDocument();
    expect(loadOfflineQueue('run-2')).toEqual([]);
  });

  it('加载已有草稿时恢复选项并显示非阻断提示', async () => {
    saveDraft('run-1', {
      text: '上次未发送',
      target: 'dispatch-abcdef123456',
      mode: 'queue',
      priority: 'high',
      updatedAt: 123
    });
    setup();

    await waitFor(() => expect(screen.getByTestId('composer-input')).toHaveValue('上次未发送'));
    expect(screen.getByTestId('composer-target')).toHaveValue('dispatch-abcdef123456');
    expect(screen.getByTestId('composer-priority')).toHaveValue('high');
    expect(screen.getByTestId('composer-mode-queue')).toHaveAttribute('aria-pressed', 'true');

    const restoredHint = screen.getByTestId('composer-draft-restored');
    expect(restoredHint).toHaveAttribute('role', 'status');
    expect(restoredHint).toHaveTextContent('已恢复上次未发送的草稿');
  });

  it('恢复草稿时已失效的目标回退为协调者', async () => {
    saveDraft('run-1', {
      text: '目标已失效的草稿',
      target: 'dispatch-missing',
      updatedAt: 123
    });
    setup();

    await waitFor(() =>
      expect(screen.getByTestId('composer-input')).toHaveValue('目标已失效的草稿')
    );
    expect(screen.getByTestId('composer-target')).toHaveValue('coordinator');
  });

  it('没有 runId 时不写草稿、不崩溃，离线提示仍可显示', () => {
    setNavigatorOnline(false);
    const { unmount } = setup({ transcript: null });

    expect(screen.getByTestId('composer-offline')).toBeInTheDocument();
    const input = screen.getByTestId('composer-input');
    fireEvent.change(input, { target: { value: '没有 runId 的文本' } });
    expect(input).toHaveValue('没有 runId 的文本');

    unmount();
    expect(window.localStorage.getItem(COMPOSER_DRAFTS_STORAGE_KEY)).toBeNull();
    expect(readDrafts()).toEqual({});
  });
});
