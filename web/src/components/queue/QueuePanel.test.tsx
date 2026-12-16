import { createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueMessage, Transcript } from '../../api/types';
import { QueuePanel } from './QueuePanel';

const { editQueueMessageMock, cancelQueueMessageMock, sendQueueMessageNowMock, getStateMock } =
  vi.hoisted(() => ({
    editQueueMessageMock: vi.fn(),
    cancelQueueMessageMock: vi.fn(),
    sendQueueMessageNowMock: vi.fn(),
    getStateMock: vi.fn()
  }));

vi.mock('../../api/client', () => ({
  api: {
    editQueueMessage: editQueueMessageMock,
    cancelQueueMessage: cancelQueueMessageMock,
    sendQueueMessageNow: sendQueueMessageNowMock
  }
}));

vi.mock('../../store/workspaceStore', () => ({
  useWorkspaceStore: {
    getState: getStateMock
  }
}));

function makeTranscript(queue: QueueMessage[], overrides: Partial<Transcript> = {}): Transcript {
  return {
    run: { id: 'run-1', status: 'running', messageQueue: queue },
    workers: [
      {
        id: 'worker-1',
        agentName: '编码 Worker',
        status: 'running'
      }
    ],
    queue,
    ...overrides
  };
}

function makeMessage(overrides: Partial<QueueMessage> = {}): QueueMessage {
  return {
    id: 'q1',
    order: 1,
    target: 'coordinator',
    targetType: 'coordinator',
    targetLabel: 'coordinator',
    mode: 'queue',
    status: 'queued',
    priority: 'normal',
    text: '第一条消息',
    threadId: 'thread-1',
    read: false,
    unread: true,
    providerId: 'anthropic',
    model: 'claude-sonnet',
    effort: 'high',
    deferredReason: '等待协调者当前轮结束',
    ...overrides
  };
}

describe('QueuePanel', () => {
  const refreshTranscript = vi.fn();
  const refreshAll = vi.fn();

  beforeEach(() => {
    editQueueMessageMock.mockReset();
    cancelQueueMessageMock.mockReset();
    sendQueueMessageNowMock.mockReset();
    getStateMock.mockReset();
    refreshTranscript.mockReset().mockResolvedValue(undefined);
    refreshAll.mockReset().mockResolvedValue(undefined);
    getStateMock.mockReturnValue({ refreshTranscript, refreshAll });
  });

  it('无队列时返回 null，有队列时渲染完整元信息、可折叠且非 queued 不显示操作', () => {
    const { container, rerender } = render(<QueuePanel transcript={null} />);
    expect(container).toBeEmptyDOMElement();

    rerender(<QueuePanel transcript={makeTranscript([])} />);
    expect(container).toBeEmptyDOMElement();

    const queued = makeMessage({
      id: 'q1',
      order: 2,
      priority: 'urgent',
      text: '先处理发布阻塞',
      blockedReason: '等待人工确认',
      keepOpen: true
    });
    const delivered = makeMessage({
      id: 'q2',
      order: 1,
      target: 'worker-1',
      targetType: 'worker',
      targetLabel: 'worker-1',
      mode: 'immediate',
      status: 'delivered',
      priority: 'high',
      text: '已交给 Worker 的任务',
      deliveredAt: '2026-12-16T10:00:00.000Z',
      deliveryAction: 'followup',
      deliveredToDispatchId: 'dispatch-9',
      deliveryNote: '已写入 keep-open 线程',
      error: 'worker 已重启'
    });
    rerender(
      <QueuePanel
        transcript={makeTranscript([], {
          queue: [],
          messageQueue: [queued, delivered],
          run: { id: 'run-1', messageQueue: [] }
        })}
      />
    );

    expect(screen.getByTestId('queue-panel')).toBeInTheDocument();
    const items = screen.getAllByTestId('queue-item');
    expect(items.map((item) => item.getAttribute('data-queue-id'))).toEqual(['q2', 'q1']);
    expect(screen.getByText('2 条')).toBeInTheDocument();

    const workerItem = items[0];
    expect(workerItem).toHaveTextContent('#1');
    expect(workerItem).toHaveTextContent('立即投递');
    expect(workerItem).toHaveTextContent('已投递');
    expect(workerItem).toHaveTextContent('高 · high');
    expect(workerItem).toHaveTextContent('目标 Worker · 编码 Worker');
    expect(workerItem).toHaveTextContent('线程 thread-1');
    expect(workerItem).toHaveTextContent('未读');
    expect(workerItem).toHaveTextContent('已交给 Worker 的任务');
    expect(workerItem).toHaveTextContent('keep-open 续作已启动');
    expect(workerItem).toHaveTextContent('dispatch-9');
    expect(workerItem).toHaveTextContent('回执：已写入 keep-open 线程');
    expect(within(workerItem).getByRole('alert')).toHaveTextContent('worker 已重启');
    expect(within(workerItem).queryAllByRole('button')).toHaveLength(0);

    const coordinatorItem = items[1];
    expect(coordinatorItem).toHaveTextContent('#2');
    expect(coordinatorItem).toHaveTextContent('排队投递');
    expect(coordinatorItem).toHaveTextContent('待投递');
    expect(coordinatorItem).toHaveTextContent('紧急 · urgent');
    expect(coordinatorItem).toHaveTextContent('目标 协调者');
    expect(coordinatorItem).toHaveTextContent('请求路由：Provider anthropic');
    expect(coordinatorItem).toHaveTextContent('延迟原因：等待协调者当前轮结束');
    expect(coordinatorItem).toHaveTextContent('阻断条件：等待人工确认');
    expect(
      within(coordinatorItem).getByRole('button', { name: /编辑第 2 条发给协调者/ })
    ).toBeInTheDocument();
    expect(
      within(coordinatorItem).getByRole('button', { name: /立即发送第 2 条发给协调者/ })
    ).toBeInTheDocument();

    const collapse = screen.getByRole('button', { name: '收起消息队列' });
    expect(collapse).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(collapse);
    expect(screen.getByRole('button', { name: '展开消息队列' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(document.getElementById(collapse.getAttribute('aria-controls') || '')).toHaveAttribute(
      'hidden'
    );
  });

  it('支持目标、状态、优先级、线程与未读筛选，并在空结果时清除筛选', () => {
    const rows = [
      makeMessage({
        id: 'q1',
        order: 1,
        priority: 'urgent',
        threadId: 'thread-a',
        unread: true,
        read: false
      }),
      makeMessage({
        id: 'q2',
        order: 2,
        target: 'worker-1',
        targetType: 'worker',
        priority: 'normal',
        threadId: 'thread-b',
        unread: false,
        read: true
      }),
      makeMessage({
        id: 'q3',
        order: 3,
        status: 'delivered',
        priority: 'high',
        threadId: 'thread-a',
        unread: false,
        read: true
      })
    ];
    render(<QueuePanel transcript={makeTranscript(rows)} />);
    expect(screen.getAllByTestId('queue-item')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: '清除筛选' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('按目标筛选'), { target: { value: 'worker-1' } });
    expect(
      screen.getAllByTestId('queue-item').map((row) => row.getAttribute('data-queue-id'))
    ).toEqual(['q2']);

    fireEvent.change(screen.getByLabelText('按状态筛选'), { target: { value: 'delivered' } });
    expect(screen.getByText('当前筛选没有匹配的队列消息。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(screen.getAllByTestId('queue-item')).toHaveLength(3);

    fireEvent.change(screen.getByLabelText('按状态筛选'), { target: { value: 'undelivered' } });
    expect(screen.getAllByTestId('queue-item')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));

    fireEvent.change(screen.getByLabelText('按优先级筛选'), { target: { value: 'urgent' } });
    expect(screen.getAllByTestId('queue-item')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));

    fireEvent.change(screen.getByLabelText('按线程筛选'), { target: { value: 'thread-a' } });
    expect(screen.getAllByTestId('queue-item')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));

    fireEvent.click(screen.getByLabelText('仅未读'));
    expect(
      screen.getAllByTestId('queue-item').map((row) => row.getAttribute('data-queue-id'))
    ).toEqual(['q1']);
  });

  it('编辑支持空白校验、Enter 保存、保存中防重复、独立 busy，并应用返回 message 后刷新', async () => {
    let resolveEdit!: (value: Record<string, unknown>) => void;
    editQueueMessageMock.mockReturnValue(
      new Promise<Record<string, unknown>>((resolve) => {
        resolveEdit = resolve;
      })
    );
    const rows = [
      makeMessage({ id: 'q1', order: 1, text: '原始消息一' }),
      makeMessage({ id: 'q2', order: 2, text: '原始消息二' })
    ];
    render(<QueuePanel transcript={makeTranscript(rows)} />);
    const first = document.querySelector('[data-queue-id="q1"]') as HTMLElement;
    const second = document.querySelector('[data-queue-id="q2"]') as HTMLElement;

    fireEvent.click(within(first).getByRole('button', { name: /编辑第 1 条/ }));
    const textarea = within(first).getByLabelText(/^编辑第 1 条/);
    await waitFor(() => expect(textarea).toHaveFocus());
    expect(textarea).toHaveValue('原始消息一');

    fireEvent.change(textarea, { target: { value: '   ' } });
    fireEvent.click(within(first).getByRole('button', { name: /保存第 1 条/ }));
    expect(within(first).getByRole('alert')).toHaveTextContent('消息内容不能为空');
    expect(editQueueMessageMock).not.toHaveBeenCalled();

    fireEvent.change(textarea, { target: { value: '原始消息一' } });
    fireEvent.click(within(first).getByRole('button', { name: /保存第 1 条/ }));
    expect(within(first).getByRole('alert')).toHaveTextContent('消息内容未变化');
    expect(editQueueMessageMock).not.toHaveBeenCalled();

    fireEvent.change(textarea, { target: { value: '  更新后的消息  ' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(editQueueMessageMock).toHaveBeenCalledTimes(1);
    expect(editQueueMessageMock).toHaveBeenCalledWith('run-1', 'q1', '更新后的消息');
    expect(first).toHaveAttribute('aria-busy', 'true');
    expect(within(first).getByRole('button', { name: /保存第 1 条/ })).toBeDisabled();
    expect(within(first).getByText('正在保存修改…')).toBeInTheDocument();
    expect(within(second).getByRole('button', { name: /编辑第 2 条/ })).toBeEnabled();
    expect(within(second).getByRole('button', { name: /立即发送第 2 条/ })).toBeEnabled();

    fireEvent.click(within(first).getByRole('button', { name: /保存第 1 条/ }));
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(editQueueMessageMock).toHaveBeenCalledTimes(1);

    resolveEdit({
      message: { id: 'q1', text: '服务器返回的正文', status: 'queued' }
    });
    await waitFor(() => {
      expect(within(first).getByText('服务器返回的正文')).toBeInTheDocument();
    });
    expect(within(first).getByRole('status')).toHaveTextContent('已保存修改');
    expect(refreshTranscript).toHaveBeenCalledWith(true);

    fireEvent.click(within(second).getByRole('button', { name: /编辑第 2 条/ }));
    const secondEditor = within(second).getByLabelText(/^编辑第 2 条/);
    fireEvent.change(secondEditor, { target: { value: '不会保存' } });
    fireEvent.keyDown(secondEditor, { key: 'Escape' });
    expect(within(second).queryByRole('textbox', { name: /^编辑第 2 条/ })).not.toBeInTheDocument();
    expect(within(second).getByText('原始消息二')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(second).getByRole('button', { name: /编辑第 2 条/ })).toHaveFocus()
    );
    expect(editQueueMessageMock).toHaveBeenCalledTimes(1);
  });

  it('编辑失败时保留草稿并显示错误，恢复可编辑与重试', async () => {
    let rejectEdit!: (reason?: unknown) => void;
    editQueueMessageMock.mockReturnValue(
      new Promise<Record<string, unknown>>((_resolve, reject) => {
        rejectEdit = reject;
      })
    );
    const row = makeMessage({ id: 'q1', text: '原始内容' });
    render(<QueuePanel transcript={makeTranscript([row])} />);
    const item = screen.getByTestId('queue-item');

    fireEvent.click(within(item).getByRole('button', { name: /编辑第 1 条/ }));
    const textarea = within(item).getByLabelText(/^编辑第 1 条/);
    fireEvent.change(textarea, { target: { value: '保留的失败草稿' } });
    fireEvent.click(within(item).getByRole('button', { name: /保存第 1 条/ }));
    expect(editQueueMessageMock).toHaveBeenCalledTimes(1);

    rejectEdit(new Error('immutable_field (409)：消息已状态变更'));
    await waitFor(() => {
      expect(within(item).getByRole('alert')).toHaveTextContent('immutable_field (409)');
    });
    expect(within(item).getByLabelText(/^编辑第 1 条/)).toHaveValue('保留的失败草稿');
    expect(within(item).getByRole('button', { name: /保存第 1 条/ })).toBeEnabled();
    expect(refreshTranscript).not.toHaveBeenCalled();
  });

  it('取消需要二次确认，失败后可重试，成功后更新状态并刷新', async () => {
    let resolveCancel!: (value: Record<string, unknown>) => void;
    cancelQueueMessageMock
      .mockRejectedValueOnce(new Error('message_delivering (409)：正在投递'))
      .mockReturnValueOnce(
        new Promise<Record<string, unknown>>((resolve) => {
          resolveCancel = resolve;
        })
      );
    render(<QueuePanel transcript={makeTranscript([makeMessage()])} />);
    const item = screen.getByTestId('queue-item');

    fireEvent.click(within(item).getByRole('button', { name: /^取消第 1 条/ }));
    expect(cancelQueueMessageMock).not.toHaveBeenCalled();
    expect(within(item).getByRole('button', { name: /确认取消第 1 条/ })).toBeInTheDocument();
    expect(within(item).getByRole('group', { name: /确认取消第 1 条/ })).toBeInTheDocument();
    await waitFor(() =>
      expect(within(item).getByRole('button', { name: /暂不取消第 1 条/ })).toHaveFocus()
    );

    fireEvent.click(within(item).getByRole('button', { name: /暂不取消第 1 条/ }));
    expect(cancelQueueMessageMock).not.toHaveBeenCalled();
    expect(within(item).getByRole('button', { name: /编辑第 1 条/ })).toBeInTheDocument();
    await waitFor(() =>
      expect(within(item).getByRole('button', { name: /^取消第 1 条/ })).toHaveFocus()
    );

    fireEvent.click(within(item).getByRole('button', { name: /^取消第 1 条/ }));
    fireEvent.click(within(item).getByRole('button', { name: /确认取消第 1 条/ }));
    expect(cancelQueueMessageMock).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(within(item).getByRole('alert')).toHaveTextContent('message_delivering (409)');
    });
    expect(within(item).getByRole('button', { name: /确认取消第 1 条/ })).toBeEnabled();

    fireEvent.click(within(item).getByRole('button', { name: /确认取消第 1 条/ }));
    expect(cancelQueueMessageMock).toHaveBeenCalledTimes(2);
    expect(item).toHaveAttribute('aria-busy', 'true');
    expect(within(item).getByText('取消中…')).toBeDisabled();
    fireEvent.click(within(item).getByText('取消中…'));
    expect(cancelQueueMessageMock).toHaveBeenCalledTimes(2);

    resolveCancel({
      message: { id: 'q1', status: 'cancelled', text: '第一条消息' }
    });
    await waitFor(() => {
      expect(item).toHaveAttribute('data-queue-status', 'cancelled');
    });
    expect(item).toHaveTextContent('已取消消息');
    expect(within(item).queryAllByRole('button')).toHaveLength(0);
    await waitFor(() => expect(item).toHaveFocus());
    expect(refreshTranscript).toHaveBeenCalledWith(true);
  });

  it('取消确认区按 Escape 只退出确认并归还触发按钮焦点', async () => {
    render(<QueuePanel transcript={makeTranscript([makeMessage()])} />);
    const item = screen.getByTestId('queue-item');

    fireEvent.click(within(item).getByRole('button', { name: /^取消第 1 条/ }));
    const dismiss = within(item).getByRole('button', { name: /暂不取消第 1 条/ });
    await waitFor(() => expect(dismiss).toHaveFocus());

    const event = createEvent.keyDown(dismiss, { key: 'Escape' });
    fireEvent(dismiss, event);
    expect(event.defaultPrevented).toBe(true);
    expect(cancelQueueMessageMock).not.toHaveBeenCalled();
    expect(within(item).queryByRole('button', { name: /确认取消第 1 条/ })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(within(item).getByRole('button', { name: /^取消第 1 条/ })).toHaveFocus()
    );
  });

  it('立即发送立即进入 busy 并防重复，展示延迟回执、成功回执与失败错误', async () => {
    let resolveDeferred!: (value: Record<string, unknown>) => void;
    sendQueueMessageNowMock
      .mockReturnValueOnce(
        new Promise<Record<string, unknown>>((resolve) => {
          resolveDeferred = resolve;
        })
      )
      .mockRejectedValueOnce(new Error('worker_start_failed (502)：Worker 启动失败'))
      .mockResolvedValueOnce({
        delivered: true,
        note: '已写入协调者线程',
        message: { id: 'q1', status: 'delivered', text: '第一条消息' }
      });
    const rows = [
      makeMessage({ id: 'q1', order: 1, text: '第一条消息' }),
      makeMessage({
        id: 'q2',
        order: 2,
        target: 'worker-1',
        targetType: 'worker',
        text: '第二条消息'
      })
    ];
    render(<QueuePanel transcript={makeTranscript(rows)} />);
    const first = document.querySelector('[data-queue-id="q1"]') as HTMLElement;
    const second = document.querySelector('[data-queue-id="q2"]') as HTMLElement;

    const sendFirst = within(first).getByRole('button', { name: /立即发送第 1 条/ });
    fireEvent.click(sendFirst);
    expect(sendQueueMessageNowMock).toHaveBeenCalledTimes(1);
    expect(first).toHaveAttribute('aria-busy', 'true');
    expect(within(first).getByText('发送中…')).toBeDisabled();
    fireEvent.click(sendFirst);
    expect(sendQueueMessageNowMock).toHaveBeenCalledTimes(1);

    resolveDeferred({
      delivered: false,
      note: '当前 Worker 将在本轮结束后续作',
      message: { id: 'q1', status: 'queued' }
    });
    await waitFor(() => {
      expect(within(first).getByRole('status')).toHaveTextContent(
        '已请求立即发送 · 当前 Worker 将在本轮结束后续作'
      );
    });
    expect(first).not.toHaveAttribute('aria-busy');
    expect(refreshTranscript).toHaveBeenCalledWith(true);

    fireEvent.click(within(second).getByRole('button', { name: /立即发送第 2 条/ }));
    await waitFor(() => {
      expect(within(second).getByRole('alert')).toHaveTextContent('worker_start_failed (502)');
    });
    expect(within(second).getByRole('button', { name: /立即发送第 2 条/ })).toBeEnabled();

    fireEvent.click(within(first).getByRole('button', { name: /立即发送第 1 条/ }));
    await waitFor(() => {
      expect(first).toHaveAttribute('data-queue-status', 'delivered');
      expect(within(first).getByRole('status')).toHaveTextContent('已投递 · 已写入协调者线程');
    });
    expect(within(first).queryAllByRole('button')).toHaveLength(0);
    await waitFor(() => expect(first).toHaveFocus());
    expect(refreshTranscript).toHaveBeenCalledTimes(2);
  });
});
