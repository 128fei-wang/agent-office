import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Dispatch, ProviderInfo, Task } from '../../api/types';
import { RetryDialog, type RetryDialogProps } from './RetryDialog';

const { retryDispatchMock } = vi.hoisted(() => ({
  retryDispatchMock: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: {
    retryDispatch: retryDispatchMock
  }
}));

const PROVIDERS: ProviderInfo[] = [
  { id: 'anthropic', name: 'Anthropic', models: ['claude-sonnet-4', 'claude-opus-4'] },
  { id: 'openai', name: 'OpenAI', models: ['gpt-5', 'gpt-5.1'] }
];

function makeDispatch(overrides: Partial<Dispatch> = {}): Dispatch {
  return {
    id: 'dispatch-1',
    taskId: 'task-1',
    agentName: 'codex',
    status: 'failed',
    providerId: 'anthropic',
    model: 'claude-sonnet-4',
    effort: 'medium',
    error: 'exit 1',
    summary: '测试失败，需要修正',
    ...overrides
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: '实现队列管理',
    status: 'pending',
    ...overrides
  };
}

function makeProps(overrides: Partial<RetryDialogProps> = {}): RetryDialogProps {
  return {
    open: true,
    dispatch: makeDispatch(),
    task: makeTask(),
    providers: PROVIDERS,
    onClose: vi.fn(),
    onRetried: vi.fn(),
    ...overrides
  };
}

describe('RetryDialog', () => {
  beforeEach(() => {
    retryDispatchMock.mockReset();
  });

  it('展示 dispatch 摘要与 Provider 模型建议，只提交已填写的非空字段', async () => {
    retryDispatchMock.mockResolvedValueOnce({
      dispatch: { id: 'dispatch-2', status: 'starting', providerId: 'openai', model: 'gpt-5.1' }
    });
    const props = makeProps();
    render(<RetryDialog {...props} />);

    const dialog = screen.getByTestId('retry-dialog');
    expect(dialog).toHaveAccessibleName('重试 / 更换模型');
    expect(within(dialog).getByText('实现队列管理')).toBeInTheDocument();
    expect(within(dialog).getByText(/Worker codex/)).toBeInTheDocument();
    expect(within(dialog).getByText(/dispatch-1/)).toBeInTheDocument();
    expect(within(dialog).getByText('失败')).toBeInTheDocument();
    expect(within(dialog).getByText('exit 1')).toBeInTheDocument();
    expect(within(dialog).getByText('测试失败，需要修正')).toBeInTheDocument();
    expect(within(dialog).getByText(/Provider anthropic/)).toBeInTheDocument();

    const providerSelect = screen.getByLabelText('Provider');
    fireEvent.change(providerSelect, { target: { value: 'openai' } });
    const modelInput = screen.getByLabelText('Model');
    const listId = modelInput.getAttribute('list');
    expect(listId).toBeTruthy();
    const datalist = document.getElementById(listId as string);
    expect(datalist?.querySelector('option[value="gpt-5.1"]')).toBeInTheDocument();
    expect(datalist?.querySelector('option[value="gpt-5"]')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('新指令（可选）'), {
      target: { value: '   \n  ' }
    });
    fireEvent.click(screen.getByRole('button', { name: '重试并迁移上下文' }));

    await waitFor(() => {
      expect(retryDispatchMock).toHaveBeenCalledTimes(1);
      expect(retryDispatchMock).toHaveBeenCalledWith('dispatch-1', {
        providerId: 'openai'
      });
    });
    expect(props.onRetried).toHaveBeenCalledWith({
      dispatch: { id: 'dispatch-2', status: 'starting', providerId: 'openai', model: 'gpt-5.1' }
    });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('校验 handoffTokenBudget 整数与 64–128000 范围，并提交精确 payload', async () => {
    let resolveRetry!: (value: Record<string, unknown>) => void;
    retryDispatchMock.mockReturnValue(
      new Promise<Record<string, unknown>>((resolve) => {
        resolveRetry = resolve;
      })
    );
    const props = makeProps();
    render(<RetryDialog {...props} />);

    const budget = screen.getByLabelText('Handoff Token 预算（可选）');
    const submit = screen.getByTestId('retry-submit');
    fireEvent.change(budget, { target: { value: '63' } });
    fireEvent.click(submit);
    expect(screen.getByRole('alert')).toHaveTextContent('64 到 128000');
    expect(budget).toHaveAttribute('aria-invalid', 'true');
    expect(budget).toHaveFocus();
    expect(retryDispatchMock).not.toHaveBeenCalled();

    fireEvent.change(budget, { target: { value: '128001' } });
    fireEvent.click(submit);
    expect(screen.getByRole('alert')).toHaveTextContent('64 到 128000');
    expect(retryDispatchMock).not.toHaveBeenCalled();

    fireEvent.change(budget, { target: { value: '200.5' } });
    fireEvent.click(submit);
    expect(screen.getByRole('alert')).toHaveTextContent('必须是整数');
    expect(retryDispatchMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Provider'), { target: { value: 'openai' } });
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: '  gpt-5.1  ' } });
    fireEvent.change(screen.getByLabelText('Effort'), { target: { value: 'high' } });
    fireEvent.change(screen.getByLabelText('新指令（可选）'), {
      target: { value: '  保留现有测试覆盖  ' }
    });
    fireEvent.change(budget, { target: { value: '64000' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    fireEvent.click(submit);
    expect(retryDispatchMock).toHaveBeenCalledTimes(1);
    expect(retryDispatchMock).toHaveBeenCalledWith('dispatch-1', {
      providerId: 'openai',
      model: 'gpt-5.1',
      effort: 'high',
      newInstruction: '  保留现有测试覆盖  ',
      handoffTokenBudget: 64000
    });
    expect(screen.getByTestId('retry-dialog')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: '正在重试…' })).toBeDisabled();
    expect(screen.getByLabelText('Provider')).toBeDisabled();
    expect(screen.getByLabelText('Model')).toBeDisabled();

    fireEvent.click(screen.getByTestId('retry-submit'));
    fireEvent.submit(screen.getByTestId('retry-dialog').querySelector('form') as HTMLFormElement);
    expect(retryDispatchMock).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(props.onClose).not.toHaveBeenCalled();

    resolveRetry({ dispatch: { id: 'dispatch-2', status: 'running' } });
    await waitFor(() => {
      expect(props.onRetried).toHaveBeenCalledWith({
        dispatch: { id: 'dispatch-2', status: 'running' }
      });
      expect(props.onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('409 等 API 错误留在弹窗内展示，保留输入并支持再次提交', async () => {
    const conflict = Object.assign(new Error('task_not_ready (409)：task is not ready for retry'), {
      status: 409,
      code: 'task_not_ready'
    });
    retryDispatchMock.mockRejectedValueOnce(conflict).mockResolvedValueOnce({
      dispatch: { id: 'dispatch-3', status: 'starting' }
    });
    const props = makeProps();
    render(<RetryDialog {...props} />);
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'claude-opus-4' } });
    fireEvent.click(screen.getByTestId('retry-submit'));

    await waitFor(() => {
      expect(screen.getByTestId('retry-error')).toHaveTextContent('task_not_ready (409)');
    });
    expect(screen.getByLabelText('Model')).toHaveValue('claude-opus-4');
    expect(screen.getByTestId('retry-submit')).toHaveTextContent('重试提交');
    expect(screen.getByTestId('retry-submit')).toBeEnabled();
    expect(props.onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('retry-submit'));
    await waitFor(() => {
      expect(retryDispatchMock).toHaveBeenCalledTimes(2);
      expect(props.onRetried).toHaveBeenCalledWith({
        dispatch: { id: 'dispatch-3', status: 'starting' }
      });
    });
  });

  it('将 superseded 展示为中文并保留原始状态元数据', () => {
    render(<RetryDialog {...makeProps({ dispatch: makeDispatch({ status: 'superseded' }) })} />);

    const status = screen.getByTestId('retry-dialog').querySelector('[data-status="superseded"]');
    expect(status).toHaveTextContent('已被取代');
    expect(status).toHaveAttribute('title', 'superseded');
    expect(status).not.toHaveTextContent('superseded');
  });

  it('打开时聚焦，Escape、遮罩、关闭与取消按钮均可关闭，关闭后归还焦点', () => {
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.textContent = '原触发按钮';
    document.body.appendChild(trigger);
    trigger.focus();

    const props = makeProps();
    const { rerender, unmount } = render(<RetryDialog {...props} />);
    expect(screen.getByLabelText('Provider')).toHaveFocus();
    expect(screen.getByRole('button', { name: '关闭重试弹窗' })).toHaveAttribute(
      'title',
      '关闭重试弹窗'
    );

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);

    rerender(<RetryDialog {...props} open={false} />);
    expect(screen.queryByTestId('retry-dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    rerender(<RetryDialog {...props} open />);
    expect(screen.getByTestId('retry-dialog')).toBeInTheDocument();
    expect(screen.getByLabelText('Provider')).toHaveFocus();

    fireEvent.click(screen.getByTestId('retry-modal-overlay'));
    expect(props.onClose).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: '关闭重试弹窗' }));
    expect(props.onClose).toHaveBeenCalledTimes(3);

    fireEvent.click(screen.getByRole('button', { name: '取消重试' }));
    expect(props.onClose).toHaveBeenCalledTimes(4);

    unmount();
    trigger.remove();
  });
});
