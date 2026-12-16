import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import type { MailboxResponse, Message, RunSummary } from '../../api/types';
import type { MailboxModalProps } from '../contracts';
import { MailboxModal } from './MailboxModal';

const { refreshRunsMock } = vi.hoisted(() => ({
  refreshRunsMock: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: {
    getMailbox: vi.fn(),
    markRunRead: vi.fn(),
    useRun: vi.fn(),
    getCurrentRun: vi.fn()
  }
}));

vi.mock('../../store/workspaceStore', () => ({
  useWorkspaceStore: (selector: (state: { refreshRuns: () => Promise<void> }) => unknown) =>
    selector({ refreshRuns: refreshRunsMock })
}));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const runs: RunSummary[] = [
  {
    id: 'run-1',
    objective: '修复邮箱未读状态',
    status: 'running',
    taskCount: 2,
    unreadCount: 3
  },
  {
    id: 'run-2',
    objective: '验收移动端布局',
    status: 'paused',
    taskCount: 1,
    unreadCount: 1
  }
];

const unreadMessage: Message = {
  id: 'qmsg-1',
  runId: 'run-1',
  text: '请检查构建日志',
  priority: 'urgent',
  threadId: 'thr-alpha',
  read: false,
  unread: true,
  status: 'queued',
  mode: 'immediate',
  createdBy: 'user',
  target: 'coordinator',
  targetType: 'coordinator',
  targetLabel: 'coordinator',
  createdAt: '2026-12-16T02:00:00Z',
  taskId: 'task-1',
  dispatchId: 'disp-1'
};

const readMessage: Message = {
  id: 'qmsg-2',
  runId: 'run-1',
  text: '<script>window.__mailboxInjected = true</script>安全纯文本',
  priority: 'low',
  threadId: 'thr-beta',
  read: true,
  unread: false,
  status: 'delivered',
  mode: 'queue',
  createdBy: 'coordinator',
  target: 'worker-1',
  targetType: 'worker',
  targetLabel: 'Worker One',
  createdAt: '2026-12-16T02:10:00Z',
  readAt: '2026-12-16T02:12:00Z',
  readBy: 'user'
};

function makeMailbox(overrides: Partial<MailboxResponse> = {}): MailboxResponse {
  return {
    messages: [unreadMessage, readMessage],
    threads: [
      {
        threadId: 'thr-alpha',
        count: 2,
        unreadCount: 1,
        latestAt: '2026-12-16T02:00:00Z',
        priorities: ['urgent'],
        targets: ['coordinator']
      },
      {
        threadId: 'thr-beta',
        count: 1,
        unreadCount: 0,
        latestAt: '2026-12-16T02:10:00Z',
        priorities: ['low'],
        targets: ['worker-1']
      }
    ],
    unreadCount: 3,
    filteredUnreadCount: 1,
    ...overrides
  };
}

function setup(overrides: Partial<MailboxModalProps> = {}) {
  const onClose = vi.fn();
  const onSelectRun = vi.fn();
  const props: MailboxModalProps = {
    open: true,
    runs,
    selectedRunId: 'run-1',
    onSelectRun,
    onClose,
    ...overrides
  };
  const view = render(<MailboxModal {...props} />);
  return { ...view, props, onClose, onSelectRun };
}

async function waitForInitialMailbox() {
  await waitFor(() => {
    expect(screen.getByTestId('mailbox-message-qmsg-1')).toBeInTheDocument();
  });
}

describe('MailboxModal', () => {
  beforeEach(() => {
    vi.mocked(api.getMailbox).mockReset().mockResolvedValue(makeMailbox());
    vi.mocked(api.markRunRead).mockReset().mockResolvedValue({
      ok: true,
      updated: 1,
      unreadCount: 2
    });
    vi.mocked(api.useRun).mockReset().mockResolvedValue({
      ok: true,
      run: runs[1],
      currentRunId: 'run-2'
    });
    vi.mocked(api.getCurrentRun).mockReset().mockResolvedValue({
      run: runs[0]
    });
    refreshRunsMock.mockReset().mockResolvedValue(undefined);
  });

  it('open=false 时不渲染也不发起请求', () => {
    setup({ open: false });

    expect(screen.queryByTestId('mailbox-modal')).not.toBeInTheDocument();
    expect(api.getMailbox).not.toHaveBeenCalled();
    expect(api.getCurrentRun).not.toHaveBeenCalled();
  });

  it('加载并展示当前 Run、bridge Run、未读、线程、消息与安全纯文本', async () => {
    setup();

    await waitForInitialMailbox();

    const dialog = screen.getByRole('dialog', { name: '邮箱、线程与多 Run' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('data-testid', 'mailbox-modal');
    expect(screen.getByTestId('mailbox-close')).toHaveFocus();
    expect(api.getMailbox).toHaveBeenCalledWith('run-1', {});
    expect(api.getCurrentRun).toHaveBeenCalledTimes(1);

    const selected = screen.getByTestId('mailbox-current-selected');
    expect(selected).toHaveTextContent('修复邮箱未读状态');
    expect(selected).toHaveTextContent('运行中');
    expect(selected).toHaveTextContent('run-1');
    expect(selected).toHaveTextContent('未读 3');

    const bridge = screen.getByTestId('mailbox-current-bridge');
    expect(bridge).toHaveTextContent('修复邮箱未读状态');
    expect(bridge).toHaveTextContent('run-1');

    expect(screen.getByTestId('mailbox-unread-total')).toHaveTextContent('3');
    expect(screen.getByTestId('mailbox-unread-filtered')).toHaveTextContent('1');

    const threadSelect = screen.getByLabelText('线程');
    expect(
      within(threadSelect).getByRole('option', { name: /thr-alpha · 2 条 · 未读 1/ })
    ).toBeInTheDocument();
    expect(
      within(threadSelect).getByRole('option', { name: /thr-beta · 1 条/ })
    ).toBeInTheDocument();

    const message = screen.getByTestId('mailbox-message-qmsg-1');
    expect(message).toHaveAttribute('data-mail-read', 'unread');
    expect(message).toHaveAttribute('data-mail-priority', 'urgent');
    expect(message).toHaveTextContent('发件人 用户');
    expect(message).toHaveTextContent('目标 协调者');
    expect(message).toHaveTextContent('紧急 · urgent');
    expect(message).toHaveTextContent('等待投递');
    expect(message).toHaveTextContent('立即');
    expect(message).toHaveTextContent('thr-alpha');
    expect(message).toHaveTextContent('task-1');
    expect(message).toHaveTextContent('disp-1');
    expect(message).toHaveTextContent('未读');

    const safeMessage = screen.getByTestId('mailbox-message-qmsg-2');
    expect(safeMessage).toHaveAttribute('data-mail-read', 'read');
    expect(safeMessage).toHaveTextContent(
      '<script>window.__mailboxInjected = true</script>安全纯文本'
    );
    expect(safeMessage.querySelector('script')).toBeNull();
    expect(
      (window as unknown as { __mailboxInjected?: boolean }).__mailboxInjected
    ).toBeUndefined();
  });

  it('线程、优先级与仅未读筛选传递正确参数，且忽略乱序过期响应', async () => {
    const threadRequest = deferred<MailboxResponse>();
    const priorityRequest = deferred<MailboxResponse>();
    const unreadRequest = deferred<MailboxResponse>();

    vi.mocked(api.getMailbox)
      .mockReset()
      .mockResolvedValueOnce(makeMailbox())
      .mockReturnValueOnce(threadRequest.promise)
      .mockReturnValueOnce(priorityRequest.promise)
      .mockReturnValueOnce(unreadRequest.promise);

    setup();
    await waitForInitialMailbox();

    fireEvent.change(screen.getByLabelText('线程'), { target: { value: 'thr-alpha' } });
    expect(api.getMailbox).toHaveBeenLastCalledWith('run-1', { threadId: 'thr-alpha' });
    expect(screen.getByText('正在刷新邮箱，暂留当前内容…')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '邮箱与线程' })).toHaveAttribute('aria-busy', 'true');

    fireEvent.change(screen.getByLabelText('优先级'), { target: { value: 'urgent' } });
    expect(api.getMailbox).toHaveBeenLastCalledWith('run-1', {
      threadId: 'thr-alpha',
      priority: 'urgent'
    });

    fireEvent.click(screen.getByLabelText('仅未读'));
    expect(api.getMailbox).toHaveBeenLastCalledWith('run-1', {
      threadId: 'thr-alpha',
      priority: 'urgent',
      unread: true
    });

    await act(async () => {
      unreadRequest.resolve({
        messages: [{ ...unreadMessage, text: '最新筛选结果' }],
        threads: [
          {
            threadId: 'thr-alpha',
            count: 1,
            unreadCount: 1,
            latestAt: '2026-12-16T02:20:00Z',
            priorities: ['urgent']
          }
        ],
        unreadCount: 3,
        filteredUnreadCount: 1
      });
      await unreadRequest.promise;
    });
    await waitFor(() => expect(screen.getByText('最新筛选结果')).toBeInTheDocument());

    await act(async () => {
      priorityRequest.resolve({
        messages: [{ ...unreadMessage, id: 'stale-priority', text: '过期的高优先级响应' }],
        threads: [],
        unreadCount: 1,
        filteredUnreadCount: 1
      });
      threadRequest.resolve({
        messages: [{ ...unreadMessage, id: 'stale-thread', text: '过期的线程响应' }],
        threads: [],
        unreadCount: 0,
        filteredUnreadCount: 0
      });
      await Promise.all([priorityRequest.promise, threadRequest.promise]);
    });

    expect(screen.queryByText('过期的高优先级响应')).not.toBeInTheDocument();
    expect(screen.queryByText('过期的线程响应')).not.toBeInTheDocument();
    expect(screen.getByText('最新筛选结果')).toBeInTheDocument();
    expect(screen.getByTestId('mailbox-unread-filtered')).toHaveTextContent('1');
  });

  it('单条标记已读只发送 messageId，处理中防重复并刷新未读数', async () => {
    const markRequest = deferred<Record<string, unknown>>();
    const refreshed = makeMailbox({
      messages: [{ ...unreadMessage, read: true, unread: false }, readMessage],
      threads: [
        {
          threadId: 'thr-alpha',
          count: 2,
          unreadCount: 0,
          latestAt: '2026-12-16T02:00:00Z',
          priorities: ['urgent']
        }
      ],
      unreadCount: 2,
      filteredUnreadCount: 0
    });
    vi.mocked(api.getMailbox)
      .mockReset()
      .mockResolvedValueOnce(makeMailbox())
      .mockResolvedValueOnce(refreshed);
    vi.mocked(api.markRunRead).mockReset().mockReturnValueOnce(markRequest.promise);

    setup();
    await waitForInitialMailbox();

    const readButton = screen.getByRole('button', {
      name: '将消息 qmsg-1 标记为已读'
    });
    fireEvent.click(readButton);
    fireEvent.click(readButton);

    expect(api.markRunRead).toHaveBeenCalledTimes(1);
    expect(api.markRunRead).toHaveBeenCalledWith('run-1', { messageId: 'qmsg-1' });
    expect(readButton).toBeDisabled();
    expect(readButton).toHaveTextContent('标记中…');
    expect(readButton).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      markRequest.resolve({ ok: true, updated: 1, unreadCount: 2 });
      await markRequest.promise;
    });

    await waitFor(() => expect(api.getMailbox).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(screen.getByTestId('mailbox-message-qmsg-1')).toHaveAttribute(
        'data-mail-read',
        'read'
      );
    });
    expect(screen.getByTestId('mailbox-unread-total')).toHaveTextContent('2');
    expect(screen.getByText(/已标记 1 条为已读 · 更新 1 条 · Run 未读 2/)).toBeInTheDocument();
    expect(api.markRunRead).toHaveBeenCalledTimes(1);
  });

  it('全部已读发送 { all: true }，线程已读发送 { threadId }', async () => {
    const refreshedAfterThread = makeMailbox({
      messages: [{ ...unreadMessage, read: true, unread: false }, readMessage],
      unreadCount: 2,
      filteredUnreadCount: 0
    });
    const refreshedAllRead = makeMailbox({
      messages: [
        { ...unreadMessage, read: true, unread: false },
        { ...readMessage, read: true, unread: false }
      ],
      threads: [
        {
          threadId: 'thr-alpha',
          count: 2,
          unreadCount: 0,
          latestAt: '2026-12-16T02:00:00Z',
          priorities: ['urgent']
        }
      ],
      unreadCount: 0,
      filteredUnreadCount: 0
    });
    vi.mocked(api.getMailbox)
      .mockReset()
      .mockResolvedValueOnce(makeMailbox())
      .mockResolvedValueOnce(refreshedAfterThread)
      .mockResolvedValueOnce(refreshedAllRead)
      .mockResolvedValue(refreshedAllRead);
    vi.mocked(api.markRunRead)
      .mockReset()
      .mockResolvedValueOnce({ ok: true, updated: 1, unreadCount: 2 })
      .mockResolvedValueOnce({ ok: true, updated: 2, unreadCount: 0 });

    setup();
    await waitForInitialMailbox();

    fireEvent.click(screen.getByRole('button', { name: '将线程 thr-alpha 标记为已读' }));
    await waitFor(() =>
      expect(api.markRunRead).toHaveBeenNthCalledWith(1, 'run-1', {
        threadId: 'thr-alpha'
      })
    );
    await waitFor(() => expect(api.getMailbox).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByText(/已标记整个线程为已读 · 更新 1 条 · Run 未读 2/)).toBeInTheDocument()
    );

    const markAll = screen.getByRole('button', {
      name: '将当前 Run 全部消息标为已读'
    });
    fireEvent.click(markAll);
    expect(markAll).toBeDisabled();
    expect(markAll).toHaveTextContent('标记中…');

    await waitFor(() => expect(api.markRunRead).toHaveBeenNthCalledWith(2, 'run-1', { all: true }));
    await waitFor(() => expect(api.getMailbox).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.getByTestId('mailbox-unread-total')).toHaveTextContent('0'));
    expect(markAll).toBeDisabled();
    expect(screen.getByText(/全部标记为已读 · 更新 2 条 · Run 未读 0/)).toBeInTheDocument();
  });

  it('加载 mailbox 与 bridge 当前 Run 失败时展示重试且不阻塞主流程', async () => {
    const bridgeRetry = deferred<{ run: RunSummary }>();
    vi.mocked(api.getMailbox)
      .mockReset()
      .mockRejectedValueOnce(new Error('邮箱服务暂不可用'))
      .mockResolvedValueOnce(makeMailbox());
    vi.mocked(api.getCurrentRun)
      .mockReset()
      .mockRejectedValueOnce(new Error('bridge 忙'))
      .mockReturnValueOnce(bridgeRetry.promise);

    setup();

    await waitFor(() => {
      expect(screen.getByTestId('mailbox-error')).toHaveTextContent(
        '读取邮箱失败：邮箱服务暂不可用'
      );
    });
    expect(screen.queryByTestId('mailbox-empty')).not.toBeInTheDocument();
    const bridgeArea = screen.getByTestId('mailbox-current-bridge');
    expect(within(bridgeArea).getByRole('alert')).toHaveTextContent('读取失败：bridge 忙');

    fireEvent.click(
      within(screen.getByTestId('mailbox-error')).getByRole('button', { name: '重新加载' })
    );
    fireEvent.click(within(bridgeArea).getByRole('button', { name: '重试读取当前 bridge Run' }));

    await waitFor(() => {
      expect(within(bridgeArea).getByRole('status')).toHaveTextContent('正在读取…');
    });
    expect(within(bridgeArea).queryByRole('alert')).not.toBeInTheDocument();
    await act(async () => {
      bridgeRetry.resolve({ run: runs[0] });
      await bridgeRetry.promise;
    });

    await waitForInitialMailbox();
    await waitFor(() => expect(bridgeArea).toHaveTextContent('修复邮箱未读状态'));
    expect(screen.queryByTestId('mailbox-error')).not.toBeInTheDocument();
    expect(within(bridgeArea).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('标记已读失败保留未读状态，重试成功后刷新', async () => {
    const refreshed = makeMailbox({
      messages: [{ ...unreadMessage, read: true, unread: false }, readMessage],
      unreadCount: 2,
      filteredUnreadCount: 0
    });
    vi.mocked(api.getMailbox)
      .mockReset()
      .mockResolvedValueOnce(makeMailbox())
      .mockResolvedValueOnce(refreshed);
    vi.mocked(api.markRunRead)
      .mockReset()
      .mockRejectedValueOnce(new Error('mark-read 写入失败'))
      .mockResolvedValueOnce({ ok: true, updated: 1, unreadCount: 2 });

    setup();
    await waitForInitialMailbox();

    fireEvent.click(screen.getByRole('button', { name: '将消息 qmsg-1 标记为已读' }));

    await waitFor(() => {
      expect(screen.getByTestId('mailbox-read-error')).toHaveTextContent(
        '标记已读失败：mark-read 写入失败'
      );
    });
    expect(screen.getByTestId('mailbox-message-qmsg-1')).toHaveAttribute(
      'data-mail-read',
      'unread'
    );
    expect(api.getMailbox).toHaveBeenCalledTimes(1);

    const retry = within(screen.getByTestId('mailbox-read-error')).getByRole('button', {
      name: '重试已读'
    });
    expect(retry).toBeEnabled();
    fireEvent.click(retry);

    await waitFor(() => expect(api.markRunRead).toHaveBeenCalledTimes(2));
    expect(api.markRunRead).toHaveBeenLastCalledWith('run-1', { messageId: 'qmsg-1' });
    await waitFor(() =>
      expect(screen.getByTestId('mailbox-message-qmsg-1')).toHaveAttribute('data-mail-read', 'read')
    );
    expect(screen.queryByTestId('mailbox-read-error')).not.toBeInTheDocument();
  });

  it('切换 Run 先调用 useRun，处理中防重复，成功后调用 onSelectRun', async () => {
    const switchRequest = deferred<Record<string, unknown>>();
    vi.mocked(api.useRun).mockReset().mockReturnValueOnce(switchRequest.promise);
    const { onSelectRun } = setup();
    await waitForInitialMailbox();

    const runButton = screen.getByTestId('mailbox-run-run-2');
    expect(runButton).toHaveAttribute('title');
    fireEvent.click(runButton);
    fireEvent.click(runButton);

    expect(api.useRun).toHaveBeenCalledTimes(1);
    expect(api.useRun).toHaveBeenCalledWith('run-2');
    expect(onSelectRun).not.toHaveBeenCalled();
    expect(screen.getByTestId('mailbox-run-run-1')).toBeDisabled();
    expect(screen.getByTestId('mailbox-run-run-2')).toBeDisabled();
    expect(screen.getByTestId('mailbox-run-run-2')).toHaveAttribute('aria-busy', 'true');
    expect(within(runButton).getByText('切换中…')).toBeInTheDocument();

    await act(async () => {
      switchRequest.resolve({ ok: true, run: runs[1], currentRunId: 'run-2' });
      await switchRequest.promise;
    });

    await waitFor(() => expect(onSelectRun).toHaveBeenCalledTimes(1));
    expect(onSelectRun).toHaveBeenCalledWith('run-2');
    expect(screen.getByTestId('mailbox-current-bridge')).toHaveTextContent('验收移动端布局');
    expect(screen.getByTestId('mailbox-current-bridge')).toHaveTextContent('run-2');
  });

  it('切换 Run 失败展示 alert、不调用 onSelectRun，重试可恢复', async () => {
    vi.mocked(api.useRun)
      .mockReset()
      .mockRejectedValueOnce(new Error('run_removed：该 Run 已移除'))
      .mockResolvedValueOnce({ ok: true, run: runs[1], currentRunId: 'run-2' });
    const { onSelectRun } = setup();
    await waitForInitialMailbox();

    fireEvent.click(screen.getByTestId('mailbox-run-run-2'));

    await waitFor(() => {
      expect(screen.getByTestId('mailbox-run-error')).toHaveTextContent(
        '切换失败：run_removed：该 Run 已移除。当前 Run 保持不变。'
      );
    });
    expect(onSelectRun).not.toHaveBeenCalled();
    expect(screen.getByTestId('mailbox-run-run-1')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByTestId('mailbox-current-selected')).toHaveTextContent('run-1');

    fireEvent.click(within(screen.getByTestId('mailbox-run-error')).getByRole('button'));
    await waitFor(() => expect(onSelectRun).toHaveBeenCalledWith('run-2'));
    expect(screen.queryByTestId('mailbox-run-error')).not.toBeInTheDocument();
  });

  it('支持 Escape、遮罩与关闭按钮关闭，并把焦点归还触发元素', async () => {
    const onClose = vi.fn();

    function Harness({ open }: { open: boolean }) {
      return (
        <>
          <button type="button">打开邮箱</button>
          <MailboxModal
            open={open}
            runs={runs}
            selectedRunId="run-1"
            onSelectRun={vi.fn()}
            onClose={onClose}
          />
        </>
      );
    }

    const { rerender } = render(<Harness open={false} />);
    const trigger = screen.getByRole('button', { name: '打开邮箱' });
    trigger.focus();
    expect(trigger).toHaveFocus();

    rerender(<Harness open />);
    await waitFor(() => expect(screen.getByTestId('mailbox-close')).toHaveFocus());

    const priority = screen.getByLabelText('优先级');
    priority.focus();
    fireEvent.keyDown(priority, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('mailbox-overlay'));
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('heading', { name: '邮箱、线程与多 Run' }));
    expect(onClose).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId('mailbox-close'));
    expect(onClose).toHaveBeenCalledTimes(3);

    rerender(<Harness open={false} />);
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('空邮箱与筛选空态均可恢复，长正文可展开和收起', async () => {
    const longText = `${'长正文'.repeat(120)}结束标记`;
    vi.mocked(api.getMailbox)
      .mockReset()
      .mockResolvedValueOnce({ messages: [], threads: [], unreadCount: 0, filteredUnreadCount: 0 })
      .mockResolvedValueOnce({ messages: [], threads: [], unreadCount: 0, filteredUnreadCount: 0 })
      .mockResolvedValueOnce({ messages: [], threads: [], unreadCount: 0, filteredUnreadCount: 0 })
      .mockResolvedValueOnce({
        messages: [{ ...unreadMessage, text: longText }],
        threads: [],
        unreadCount: 1,
        filteredUnreadCount: 1
      })
      .mockResolvedValue({ messages: [], threads: [], unreadCount: 0, filteredUnreadCount: 0 });

    setup();
    await waitFor(() =>
      expect(screen.getByTestId('mailbox-empty')).toHaveTextContent('这个 Run 还没有邮箱消息。')
    );

    fireEvent.change(screen.getByLabelText('优先级'), { target: { value: 'high' } });
    await waitFor(() =>
      expect(screen.getByTestId('mailbox-empty')).toHaveTextContent('当前筛选没有邮箱消息。')
    );
    fireEvent.click(
      within(screen.getByTestId('mailbox-empty')).getByRole('button', { name: '清除筛选' })
    );
    await waitFor(() => expect(api.getMailbox).toHaveBeenLastCalledWith('run-1', {}));
    await waitFor(() =>
      expect(screen.getByTestId('mailbox-empty')).toHaveTextContent('这个 Run 还没有邮箱消息。')
    );

    fireEvent.change(screen.getByLabelText('优先级'), { target: { value: 'urgent' } });
    await waitFor(() => expect(screen.getByTestId('mailbox-message-qmsg-1')).toBeInTheDocument());
    const message = screen.getByTestId('mailbox-message-qmsg-1');
    expect(message).toHaveTextContent('…');
    expect(message).not.toHaveTextContent(longText);

    const expand = within(message).getByRole('button', { name: '展开正文' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(expand);
    expect(expand).toHaveAttribute('aria-expanded', 'true');
    expect(message).toHaveTextContent(longText);

    const collapse = within(message).getByRole('button', { name: '收起正文' });
    fireEvent.click(collapse);
    expect(message).not.toHaveTextContent(longText);
  });

  it('刷新 Run 展示处理中并调用 store 刷新动作', async () => {
    const refreshRequest = deferred<void>();
    refreshRunsMock.mockReset().mockReturnValueOnce(refreshRequest.promise);
    setup();
    await waitForInitialMailbox();

    const refresh = screen.getByRole('button', {
      name: '刷新 Run 列表与当前 bridge Run'
    });
    fireEvent.click(refresh);

    expect(refreshRunsMock).toHaveBeenCalledTimes(1);
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveTextContent('刷新中…');
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('正在刷新 Run…')).toHaveAttribute('role', 'status');

    await act(async () => {
      refreshRequest.resolve();
      await refreshRequest.promise;
    });

    await waitFor(() => expect(refresh).toBeEnabled());
    expect(refresh).toHaveTextContent('刷新 Run');
    expect(screen.getByText('Run 列表与 bridge 当前 Run 已刷新')).toBeInTheDocument();
  });

  it('重新打开时不保留上一次错误和敏感内容，并重新拉取数据', async () => {
    const reopened = deferred<MailboxResponse>();
    vi.mocked(api.getMailbox)
      .mockReset()
      .mockRejectedValueOnce(new Error('旧错误不应保留'))
      .mockReturnValueOnce(reopened.promise);

    const { props, rerender } = setup();
    await waitFor(() =>
      expect(screen.getByTestId('mailbox-error')).toHaveTextContent('旧错误不应保留')
    );

    rerender(<MailboxModal {...props} open={false} />);
    expect(screen.queryByTestId('mailbox-modal')).not.toBeInTheDocument();

    rerender(<MailboxModal {...props} open />);
    expect(screen.queryByTestId('mailbox-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('mailbox-loading')).toBeInTheDocument();
    expect(api.getMailbox).toHaveBeenCalledTimes(2);

    await act(async () => {
      reopened.resolve(makeMailbox());
      await reopened.promise;
    });
    await waitForInitialMailbox();
    expect(screen.getByTestId('mailbox-unread-total')).toHaveTextContent('3');
  });

  it('传入 onReply 时显示可访问回复按钮并回传消息线程与父消息', async () => {
    const onReply = vi.fn();
    setup({ onReply });
    await waitForInitialMailbox();

    const reply = screen.getByRole('button', { name: '回复消息 qmsg-1' });
    expect(reply).toHaveAttribute('data-testid', 'mailbox-reply-qmsg-1');
    expect(reply).toBeEnabled();
    reply.focus();
    expect(reply).toHaveFocus();

    fireEvent.click(reply);

    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onReply).toHaveBeenCalledWith({
      threadId: 'thr-alpha',
      parentMessageId: 'qmsg-1'
    });
    expect(screen.getByTestId('mailbox-modal')).toBeInTheDocument();
  });

  it('未传入 onReply 时不显示回复按钮', async () => {
    setup();
    await waitForInitialMailbox();

    expect(screen.queryByRole('button', { name: /^回复消息/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('mailbox-reply-qmsg-1')).not.toBeInTheDocument();
  });

  it('标记已读处理中不阻塞回复入口', async () => {
    const markRequest = deferred<Record<string, unknown>>();
    vi.mocked(api.markRunRead).mockReset().mockReturnValueOnce(markRequest.promise);
    const onReply = vi.fn();
    setup({ onReply });
    await waitForInitialMailbox();

    fireEvent.click(screen.getByRole('button', { name: '将消息 qmsg-1 标记为已读' }));
    const reply = screen.getByRole('button', { name: '回复消息 qmsg-1' });
    expect(reply).toBeEnabled();

    fireEvent.click(reply);
    expect(onReply).toHaveBeenCalledWith({
      threadId: 'thr-alpha',
      parentMessageId: 'qmsg-1'
    });

    await act(async () => {
      markRequest.resolve({ ok: true, updated: 1, unreadCount: 2 });
      await markRequest.promise;
    });
  });

  it('线程筛选下缺少 threadId 的消息回退到当前筛选线程', async () => {
    vi.mocked(api.getMailbox)
      .mockReset()
      .mockResolvedValueOnce(makeMailbox())
      .mockResolvedValueOnce({
        messages: [{ ...unreadMessage, id: 'filtered-reply', threadId: '' }],
        threads: [
          {
            threadId: 'thr-alpha',
            count: 1,
            unreadCount: 1,
            latestAt: '2026-12-16T02:00:00Z',
            priorities: ['urgent'],
            targets: ['coordinator']
          }
        ],
        unreadCount: 1,
        filteredUnreadCount: 1
      });
    const onReply = vi.fn();
    setup({ onReply });
    await waitForInitialMailbox();

    fireEvent.change(screen.getByLabelText('线程'), { target: { value: 'thr-alpha' } });
    await waitFor(() =>
      expect(screen.getByTestId('mailbox-message-filtered-reply')).toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('button', { name: '回复消息 filtered-reply' }));

    expect(onReply).toHaveBeenCalledWith({
      threadId: 'thr-alpha',
      parentMessageId: 'filtered-reply'
    });
  });
});
