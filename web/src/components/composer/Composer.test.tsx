import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Transcript } from '../../api/types';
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
        status: 'queued'
      }
    ],
    ...overrides
  };
}

function setup(overrides: Partial<ComposerProps> = {}) {
  const onSend = vi.fn(async (_input: ComposerSendInput) => undefined);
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

describe('Composer', () => {
  it('默认发送给协调者，支持切换到 Worker 并传递目标与投递模式', async () => {
    const { onSend } = setup();

    const targetSelect = screen.getByTestId('composer-target') as HTMLSelectElement;
    expect(targetSelect).toHaveValue('coordinator');
    const optionLabels = Array.from(targetSelect.options).map((option) => option.textContent);
    expect(optionLabels.join(' ')).toContain('codex');
    expect(optionLabels.join(' ')).toContain('running');
    expect(optionLabels.join(' ')).toContain('123456');
    expect(optionLabels.join(' ')).toContain('gemini');
    expect(optionLabels.join(' ')).toContain('654321');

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
});
