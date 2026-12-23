import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Gate, Transcript, Worker, WorkflowAsk } from '../../api/types';
import { NeedsYouInbox, type NeedsYouInboxProps } from './NeedsYouInbox';
import { NEEDS_YOU_FILTER_STORAGE_KEY, type NeedsYouItem } from './needsYouCenterUtils';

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

function makeTranscript(overrides: Partial<Transcript> = {}): Transcript {
  return {
    run: { id: 'run-1', status: 'running' },
    ...overrides
  };
}

function makeGate(overrides: Partial<Gate> = {}): Gate {
  return {
    id: 'gate-1',
    kind: 'question',
    status: 'open',
    agentName: 'Codex Worker',
    question: '选择哪个方案？',
    options: [],
    createdAt: '2026-12-16T10:00:00.000Z',
    ...overrides
  };
}

function makeWorker(overrides: Partial<Worker> = {}): Worker {
  return {
    id: 'worker-1',
    agentName: 'Codex Worker',
    status: 'running',
    ...overrides
  };
}

function makeWaitingWorker(overrides: Partial<Worker> = {}): Worker {
  return makeWorker({
    status: 'running',
    observation: { waitingOnHuman: true, reason: '等待人工确认' },
    ...overrides
  });
}

function renderInbox(transcript: Transcript | null, overrides: Partial<NeedsYouInboxProps> = {}) {
  const onResolveGate = overrides.onResolveGate ?? vi.fn().mockResolvedValue(undefined);
  const onClose = overrides.onClose ?? vi.fn();
  const props: NeedsYouInboxProps = {
    open: true,
    transcript,
    ...overrides,
    onResolveGate,
    onClose
  };
  const view = render(<NeedsYouInbox {...props} />);
  return { ...view, props, onResolveGate, onClose };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? (map.get(key) ?? null) : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    }
  };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', createMemoryStorage());
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('NeedsYouInbox', () => {
  it('renders nothing while closed', () => {
    renderInbox(makeTranscript(), { open: false });

    expect(screen.queryByTestId('needsyou-modal')).not.toBeInTheDocument();
  });

  it('renders the shared modal, empty state and close callback', () => {
    const onClose = vi.fn();
    renderInbox(makeTranscript(), { onClose });

    const dialog = screen.getByRole('dialog', { name: '需要你处理' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('needsyou-empty')).toHaveTextContent('目前没有需要你处理的事项');
    expect(screen.getByTestId('needsyou-count')).toHaveTextContent('共 0 项需要处理');

    fireEvent.click(screen.getByTestId('needsyou-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders gates with metadata and submits option buttons using the GateCard resolution convention', async () => {
    const onResolveGate = vi.fn().mockResolvedValue(undefined);
    const transcript = makeTranscript({
      gates: [
        makeGate({
          id: 'gate-later',
          kind: 'approval',
          agentName: 'Claude Worker',
          question: '允许修改 worktree 吗？',
          createdAt: '2026-12-16T11:00:00.000Z'
        }),
        makeGate({
          id: 'gate-early',
          kind: 'question',
          agentName: 'Codex Worker',
          question: '选择哪个方案？',
          options: [' 方案 A ', '方案 B', '方案 A', '拒绝'],
          createdAt: '2026-12-16T10:00:00.000Z'
        })
      ]
    });
    renderInbox(transcript, { onResolveGate });

    expect(screen.getByTestId('needsyou-count')).toHaveTextContent('共 2 项需要处理');
    const gates = screen.getAllByTestId('needsyou-gate-item');
    expect(gates.map((item) => item.getAttribute('data-gate-id'))).toEqual([
      'gate-early',
      'gate-later'
    ]);

    const first = gates[0];
    expect(within(first).getByText('提问')).toBeInTheDocument();
    expect(within(first).getByText('Codex Worker')).toBeInTheDocument();
    expect(within(first).getByText('选择哪个方案？')).toBeInTheDocument();
    expect(within(first).getByText(/发起于/)).toBeInTheDocument();
    expect(within(first).getByText('gate-early')).toBeInTheDocument();
    expect(within(first).getAllByTestId('needsyou-option')).toHaveLength(2);
    expect(within(first).getAllByRole('button', { name: '拒绝' })).toHaveLength(1);

    fireEvent.click(within(first).getByRole('button', { name: '方案 A' }));
    await waitFor(() => expect(onResolveGate).toHaveBeenCalledWith('gate-early', '方案 A'));
  });

  it('validates empty answers, limits text to 4000 chars, shows immediate busy state, prevents duplicates, and clears the draft after success', async () => {
    const pending = deferred<void>();
    const onResolveGate = vi.fn(() => pending.promise);
    const transcript = makeTranscript({ gates: [makeGate()] });
    const view = renderInbox(transcript, { onResolveGate });

    const gateItem = screen.getByTestId('needsyou-gate-item');
    const input = within(gateItem).getByTestId('needsyou-answer-input');
    const submit = within(gateItem).getByTestId('needsyou-resolve');
    expect(input).toHaveAttribute('maxlength', '4000');

    fireEvent.click(submit);
    expect(onResolveGate).not.toHaveBeenCalled();
    expect(screen.getByTestId('needsyou-error')).toHaveTextContent('请先填写回答后再提交');

    fireEvent.change(input, { target: { value: 'a'.repeat(4100) } });
    expect(input).toHaveValue('a'.repeat(4000));
    fireEvent.change(input, { target: { value: '  允许执行  ' } });
    expect(screen.queryByTestId('needsyou-error')).not.toBeInTheDocument();

    fireEvent.click(submit);
    expect(onResolveGate).toHaveBeenCalledTimes(1);
    expect(onResolveGate).toHaveBeenCalledWith('gate-1', '允许执行');
    expect(within(gateItem).getByTestId('needsyou-resolve')).toBeDisabled();
    expect(within(gateItem).getByTestId('needsyou-resolve')).toHaveTextContent('提交中…');
    expect(gateItem).toHaveAttribute('aria-busy', 'true');
    expect(within(gateItem).getByRole('status')).toHaveTextContent('正在提交决定…');

    fireEvent.click(within(gateItem).getByTestId('needsyou-resolve'));
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    expect(onResolveGate).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    await waitFor(() =>
      expect(within(gateItem).getByRole('status')).toHaveTextContent('决定已提交，等待状态刷新')
    );
    expect(input).toHaveValue('');
    expect(within(gateItem).getByTestId('needsyou-resolve')).toHaveTextContent('已提交');
    expect(within(gateItem).getByTestId('needsyou-resolve')).toBeDisabled();
    expect(onResolveGate).toHaveBeenCalledTimes(1);

    view.rerender(<NeedsYouInbox {...view.props} transcript={makeTranscript({ gates: [] })} />);
    expect(screen.getByTestId('needsyou-empty')).toBeInTheDocument();
  });

  it('shows a rejection error, preserves the draft, and allows a retry', async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    const onResolveGate = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    renderInbox(makeTranscript({ gates: [makeGate()] }), { onResolveGate });

    const gateItem = screen.getByTestId('needsyou-gate-item');
    const input = within(gateItem).getByTestId('needsyou-answer-input');
    fireEvent.change(input, { target: { value: '保留的回答' } });
    fireEvent.click(within(gateItem).getByTestId('needsyou-resolve'));

    await act(async () => {
      first.reject(new Error('网络中断'));
      await Promise.resolve();
    });

    expect(await screen.findByTestId('needsyou-error')).toHaveTextContent('网络中断');
    expect(input).toHaveValue('保留的回答');
    expect(within(gateItem).getByTestId('needsyou-resolve')).toBeEnabled();
    expect(gateItem).not.toHaveAttribute('aria-busy');

    fireEvent.click(within(gateItem).getByTestId('needsyou-resolve'));
    expect(onResolveGate).toHaveBeenCalledTimes(2);
    expect(onResolveGate).toHaveBeenLastCalledWith('gate-1', '保留的回答');

    await act(async () => {
      second.resolve();
      await second.promise;
    });
    await waitFor(() => expect(input).toHaveValue(''));
    expect(within(gateItem).getByRole('status')).toHaveTextContent('决定已提交，等待状态刷新');
  });

  it('submits direct reject for normal gates and confirms reject for push gates', async () => {
    const onResolveGate = vi.fn().mockResolvedValue(undefined);
    const transcript = makeTranscript({
      gates: [
        makeGate({
          id: 'gate-question',
          kind: 'question',
          createdAt: '2026-12-16T10:00:00.000Z'
        }),
        makeGate({
          id: 'gate-push',
          kind: 'push',
          agentName: 'Push Worker',
          question: '确认推送到 origin/main？',
          options: ['批准', '拒绝'],
          createdAt: '2026-12-16T11:00:00.000Z'
        })
      ]
    });
    renderInbox(transcript, { onResolveGate });

    const [questionItem, pushItem] = screen.getAllByTestId('needsyou-gate-item');
    fireEvent.click(within(questionItem).getByTestId('needsyou-reject'));
    await waitFor(() => expect(onResolveGate).toHaveBeenCalledWith('gate-question', '拒绝'));

    expect(within(pushItem).getByText(/批准不会自动执行 git push/)).toBeInTheDocument();
    expect(within(pushItem).getAllByRole('button', { name: '拒绝' })).toHaveLength(1);
    fireEvent.click(within(pushItem).getByTestId('needsyou-reject'));
    expect(within(pushItem).getByTestId('needsyou-reject-confirm')).toBeInTheDocument();
    expect(within(pushItem).getByTestId('needsyou-reject')).toBeDisabled();
    expect(onResolveGate).not.toHaveBeenCalledWith('gate-push', '拒绝');

    fireEvent.click(within(pushItem).getByRole('button', { name: '取消' }));
    expect(within(pushItem).queryByTestId('needsyou-reject-confirm')).not.toBeInTheDocument();
    expect(within(pushItem).getByTestId('needsyou-reject')).toBeEnabled();

    fireEvent.click(within(pushItem).getByTestId('needsyou-reject'));
    fireEvent.click(within(pushItem).getByTestId('needsyou-reject-confirm'));
    await waitFor(() => expect(onResolveGate).toHaveBeenCalledWith('gate-push', '拒绝'));
  });

  it('disables all gate controls while externally busy and renders the external error', () => {
    const onClose = vi.fn();
    const transcript = makeTranscript({
      gates: [
        makeGate({ id: 'gate-busy', options: ['继续'] }),
        makeGate({
          id: 'gate-other',
          createdAt: '2026-12-16T11:00:00.000Z',
          options: ['稍后']
        })
      ]
    });
    renderInbox(transcript, {
      busyGateId: 'gate-busy',
      error: '网关不可用',
      onClose
    });

    const [busyItem, otherItem] = screen.getAllByTestId('needsyou-gate-item');
    expect(screen.getByTestId('needsyou-modal')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('needsyou-error')).toHaveTextContent('网关不可用');
    expect(screen.getByTestId('needsyou-close')).toBeDisabled();
    expect(busyItem).toHaveAttribute('aria-busy', 'true');
    expect(within(busyItem).getByTestId('needsyou-resolve')).toHaveTextContent('提交中…');

    for (const item of [busyItem, otherItem]) {
      expect(within(item).getByTestId('needsyou-answer-input')).toBeDisabled();
      expect(within(item).getByTestId('needsyou-resolve')).toBeDisabled();
      expect(within(item).getByTestId('needsyou-reject')).toBeDisabled();
      for (const option of within(item).getAllByTestId('needsyou-option')) {
        expect(option).toBeDisabled();
      }
    }

    fireEvent.click(screen.getByTestId('needsyou-close'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('renders waiting workers and failures read-only with deduped counts, redaction and safe plain text', () => {
    const longError = `${'ERROR_DETAIL '.repeat(180)}ERROR_TAIL`;
    const transcript = makeTranscript({
      tasks: [
        { id: 'task-wait', title: '确认接口契约' },
        { id: 'task-fail', title: '修复发布阻塞' }
      ],
      gates: [
        makeGate({
          id: 'gate-linked',
          question: '是否允许执行 <img src=x onerror="window.__gate=1">？'
        })
      ],
      workers: [
        makeWorker({
          id: 'waiting-worker',
          taskId: 'task-wait',
          agentName: 'Codex <b>Worker</b>',
          observation: {
            waitingOnHuman: true,
            source: 'gate',
            gateId: 'gate-linked',
            reason: '请确认 <script>window.__bad=1</script> 接口'
          }
        }),
        makeWorker({
          id: 'failed-worker',
          taskId: 'task-fail',
          agentName: 'Claude Worker',
          status: 'failed',
          failedStage: 'readiness',
          error: `Authorization: Bearer secret-token-123456\n<img src=x onerror="window.__x=1"><a href="https://evil.test">link</a> token=abc123\n${longError}`
        })
      ],
      dispatches: [
        makeWorker({
          id: 'failed-worker',
          taskId: 'task-fail',
          agentName: 'Claude Worker',
          status: 'failed',
          failedStage: 'readiness',
          error: 'duplicate should not render twice'
        })
      ]
    });
    renderInbox(transcript);

    expect(screen.getByTestId('needsyou-count')).toHaveTextContent('共 2 项需要处理');
    expect(screen.getByTestId('needsyou-summary')).toHaveTextContent(
      '1 个等待 Worker 已关联 open Gate，汇总不重复计数'
    );

    const gateItem = screen.getByTestId('needsyou-gate-item');
    expect(within(gateItem).getByText(/是否允许执行/)).toHaveTextContent(
      '是否允许执行 <img src=x onerror="window.__gate=1">？'
    );
    expect(gateItem.querySelector('img, script, a, b')).toBeNull();

    const workerItem = screen.getByTestId('needsyou-worker-item');
    expect(within(workerItem).getByText('Codex <b>Worker</b>')).toBeInTheDocument();
    expect(within(workerItem).getByText('确认接口契约')).toBeInTheDocument();
    expect(
      within(workerItem).getByText('请确认 <script>window.__bad=1</script> 接口')
    ).toBeInTheDocument();
    expect(within(workerItem).getByText('gate-linked')).toBeInTheDocument();
    expect(within(workerItem).getByText(/关联 Gate/)).toBeInTheDocument();
    expect(within(workerItem).queryAllByRole('button')).toHaveLength(0);
    expect(workerItem.querySelector('img, script, a, b')).toBeNull();

    const failureItems = screen.getAllByTestId('needsyou-failure-item');
    expect(failureItems).toHaveLength(1);
    const failureItem = failureItems[0];
    expect(within(failureItem).getByText('Claude Worker')).toBeInTheDocument();
    expect(within(failureItem).getByText('修复发布阻塞')).toBeInTheDocument();
    expect(within(failureItem).getByText('失败阶段：就绪检查')).toBeInTheDocument();
    const summary = failureItem.querySelector('.ao-needsyou-failure-summary p') as HTMLElement;
    expect(summary).toHaveTextContent('ERROR_TAIL');
    expect(summary).toHaveTextContent('[已脱敏]');
    expect(summary).not.toHaveTextContent('secret-token-123456');
    expect(summary).not.toHaveTextContent('abc123');
    expect(summary).toHaveTextContent('<img src=x onerror="window.__x=1">');
    expect(summary).toHaveTextContent('<a href="https://evil.test">link</a>');
    expect(failureItem.querySelector('img, script, a, b')).toBeNull();
    expect(within(failureItem).queryAllByRole('button')).toHaveLength(0);
  });

  it('retries a failed worker with immediate busy state, duplicate protection and a locked submitted state', async () => {
    const pending = deferred<void>();
    const onRetryDispatch = vi.fn(() => pending.promise);
    const transcript = makeTranscript({
      dispatches: [
        makeWorker({
          id: 'dispatch-failed',
          agentName: 'Failed Worker',
          status: 'failed',
          error: '启动失败'
        })
      ]
    });
    renderInbox(transcript, { onRetryDispatch });

    const failureItem = screen.getByTestId('needsyou-failure-item');
    const retry = within(failureItem).getByTestId('needsyou-retry');
    expect(retry).toHaveAttribute('type', 'button');
    expect(retry).toHaveAttribute('data-dispatch-id', 'dispatch-failed');
    expect(retry).toHaveTextContent('重试 Worker');

    fireEvent.click(retry);
    expect(onRetryDispatch).toHaveBeenCalledTimes(1);
    expect(onRetryDispatch).toHaveBeenCalledWith('dispatch-failed');
    expect(retry).toBeDisabled();
    expect(retry).toHaveTextContent('重试中…');
    expect(retry).toHaveAttribute('aria-busy', 'true');
    expect(failureItem).toHaveAttribute('aria-busy', 'true');
    expect(within(failureItem).getByRole('status')).toHaveTextContent('正在重试 Worker');

    fireEvent.click(retry);
    retry.click();
    expect(onRetryDispatch).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve();
      await pending.promise;
    });

    await waitFor(() => expect(retry).toHaveTextContent('已重试'));
    expect(retry).toBeDisabled();
    expect(retry).not.toHaveAttribute('aria-busy');
    expect(failureItem).not.toHaveAttribute('aria-busy');
    expect(within(failureItem).getByRole('status')).toHaveTextContent('已提交重试，等待状态刷新');
    expect(within(failureItem).queryByTestId('needsyou-action-error')).not.toBeInTheDocument();
    expect(onRetryDispatch).toHaveBeenCalledTimes(1);
  });

  it('shows a retry error, restores the button and allows a second retry', async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    const onRetryDispatch = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    renderInbox(
      makeTranscript({
        dispatches: [makeWorker({ id: 'dispatch-failed', status: 'failed', error: '启动失败' })]
      }),
      { onRetryDispatch }
    );

    const failureItem = screen.getByTestId('needsyou-failure-item');
    const retry = within(failureItem).getByTestId('needsyou-retry');
    fireEvent.click(retry);
    await act(async () => {
      first.reject(new Error('网络中断'));
      await Promise.resolve();
    });

    const alert = await within(failureItem).findByTestId('needsyou-action-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('重试失败：网络中断');
    expect(retry).toBeEnabled();
    expect(retry).toHaveTextContent('重试 Worker');
    expect(failureItem).not.toHaveAttribute('aria-busy');

    fireEvent.click(retry);
    expect(onRetryDispatch).toHaveBeenCalledTimes(2);
    expect(within(failureItem).queryByTestId('needsyou-action-error')).not.toBeInTheDocument();
    expect(retry).toHaveTextContent('重试中…');

    await act(async () => {
      second.resolve();
      await second.promise;
    });
    await waitFor(() => expect(retry).toHaveTextContent('已重试'));
    expect(retry).toBeDisabled();
  });

  it('confirms before stopping a waiting worker, explains the linked Gate and supports cancellation', async () => {
    const onStopDispatch = vi.fn().mockResolvedValue(undefined);
    const transcript = makeTranscript({
      gates: [makeGate({ id: 'gate-linked', question: '是否允许执行？' })],
      workers: [
        makeWaitingWorker({
          id: 'worker-linked',
          observation: {
            waitingOnHuman: true,
            gateId: 'gate-linked',
            reason: '等待 Gate 回答'
          }
        })
      ]
    });
    renderInbox(transcript, { onStopDispatch });

    const workerItem = screen.getByTestId('needsyou-worker-item');
    const stop = within(workerItem).getByTestId('needsyou-stop-worker');
    expect(stop).toHaveTextContent('停止 Worker');
    expect(stop).toHaveAttribute('type', 'button');

    fireEvent.click(stop);
    expect(onStopDispatch).not.toHaveBeenCalled();
    const confirm = within(workerItem).getByTestId('needsyou-stop-confirm');
    const cancel = within(workerItem).getByTestId('needsyou-stop-cancel');
    expect(within(workerItem).getByRole('group', { name: '确认停止 Worker' })).toHaveTextContent(
      '停止后无法恢复，将等待真实停止证明'
    );
    expect(within(workerItem).getByRole('alert')).toHaveTextContent(
      '停止后无法恢复，将等待真实停止证明'
    );
    expect(workerItem).toHaveTextContent('停止 Worker 不会自动解决关联 Gate');
    expect(confirm).toHaveTextContent('确认停止');
    expect(stop).toBeDisabled();
    expect(stop).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(cancel).toHaveFocus());

    fireEvent.click(cancel);
    expect(within(workerItem).queryByTestId('needsyou-stop-confirm')).not.toBeInTheDocument();
    expect(stop).toBeEnabled();
    expect(stop).not.toHaveAttribute('aria-expanded');
    await waitFor(() => expect(stop).toHaveFocus());
    expect(onStopDispatch).not.toHaveBeenCalled();
  });

  it('stops with immediate busy state, blocks duplicate confirms and leaves refresh convergence visible', async () => {
    const pending = deferred<void>();
    const onStopDispatch = vi.fn(() => pending.promise);
    renderInbox(makeTranscript({ workers: [makeWaitingWorker({ id: 'worker-stop' })] }), {
      onStopDispatch
    });

    const workerItem = screen.getByTestId('needsyou-worker-item');
    const stop = within(workerItem).getByTestId('needsyou-stop-worker');
    fireEvent.click(stop);
    const confirm = within(workerItem).getByTestId('needsyou-stop-confirm');
    const cancel = within(workerItem).getByTestId('needsyou-stop-cancel');
    fireEvent.click(confirm);

    expect(onStopDispatch).toHaveBeenCalledTimes(1);
    expect(onStopDispatch).toHaveBeenCalledWith('worker-stop');
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent('停止中…');
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(cancel).toBeDisabled();
    expect(stop).toBeDisabled();
    expect(workerItem).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('needsyou-modal')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('needsyou-close')).toBeDisabled();
    expect(within(workerItem).getByRole('status')).toHaveTextContent(
      '正在停止 Worker 并等待真实停止证明'
    );

    confirm.click();
    fireEvent.click(cancel);
    expect(onStopDispatch).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve();
      await pending.promise;
    });

    await waitFor(() =>
      expect(within(workerItem).queryByTestId('needsyou-stop-confirm')).not.toBeInTheDocument()
    );
    expect(stop).toBeDisabled();
    expect(stop).toHaveTextContent('已提交');
    expect(stop).not.toHaveAttribute('aria-busy');
    expect(workerItem).not.toHaveAttribute('aria-busy');
    expect(screen.getByTestId('needsyou-modal')).not.toHaveAttribute('aria-busy');
    expect(screen.getByTestId('needsyou-close')).toBeEnabled();
    expect(within(workerItem).getByRole('status')).toHaveTextContent(
      '停止请求已完成，等待状态刷新'
    );
    expect(onStopDispatch).toHaveBeenCalledTimes(1);
  });

  it('shows an unconfirmed stop error, keeps confirmation open and allows retrying', async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    const onStopDispatch = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    renderInbox(makeTranscript({ workers: [makeWaitingWorker({ id: 'worker-stop' })] }), {
      onStopDispatch
    });

    const workerItem = screen.getByTestId('needsyou-worker-item');
    fireEvent.click(within(workerItem).getByTestId('needsyou-stop-worker'));
    const confirm = within(workerItem).getByTestId('needsyou-stop-confirm');
    fireEvent.click(confirm);
    await act(async () => {
      first.reject(new Error('stop_unverified (502)：could not verify worker process-exit'));
      await Promise.resolve();
    });

    const alert = await within(workerItem).findByTestId('needsyou-action-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('stop_unverified');
    expect(within(workerItem).getAllByRole('alert')).toHaveLength(1);
    expect(confirm).toBeEnabled();
    expect(confirm).toHaveTextContent('确认停止');
    expect(confirm).not.toHaveAttribute('aria-busy');
    expect(within(workerItem).getByTestId('needsyou-stop-cancel')).toBeEnabled();

    fireEvent.click(confirm);
    expect(onStopDispatch).toHaveBeenCalledTimes(2);
    expect(within(workerItem).queryByTestId('needsyou-action-error')).not.toBeInTheDocument();
    expect(confirm).toHaveTextContent('停止中…');

    await act(async () => {
      second.resolve();
      await second.promise;
    });
    await waitFor(() =>
      expect(within(workerItem).queryByTestId('needsyou-stop-confirm')).not.toBeInTheDocument()
    );
    expect(within(workerItem).getByTestId('needsyou-stop-worker')).toHaveTextContent('已提交');
  });

  it('keeps confirmation, busy and error state isolated per worker', async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    const onStopDispatch = vi.fn((dispatchId: string) =>
      dispatchId === 'worker-a' ? first.promise : second.promise
    );
    renderInbox(
      makeTranscript({
        workers: [
          makeWaitingWorker({ id: 'worker-a', agentName: 'Worker A' }),
          makeWaitingWorker({ id: 'worker-b', agentName: 'Worker B' })
        ]
      }),
      { onStopDispatch }
    );

    const items = screen.getAllByTestId('needsyou-worker-item');
    const itemA = items.find((item) => item.getAttribute('data-worker-id') === 'worker-a')!;
    const itemB = items.find((item) => item.getAttribute('data-worker-id') === 'worker-b')!;
    fireEvent.click(within(itemA).getByTestId('needsyou-stop-worker'));
    fireEvent.click(within(itemB).getByTestId('needsyou-stop-worker'));

    expect(within(itemA).getByTestId('needsyou-stop-confirm')).toBeInTheDocument();
    expect(within(itemB).getByTestId('needsyou-stop-confirm')).toBeInTheDocument();
    expect(within(itemB).getByTestId('needsyou-stop-worker')).toBeDisabled();

    fireEvent.click(within(itemA).getByTestId('needsyou-stop-confirm'));
    expect(within(itemA).getByTestId('needsyou-stop-confirm')).toHaveTextContent('停止中…');
    expect(within(itemB).getByTestId('needsyou-stop-cancel')).toBeEnabled();

    await act(async () => {
      first.reject(new Error('stop_unknown (502)：stop result unknown'));
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(within(itemA).getByTestId('needsyou-action-error')).toHaveTextContent('stop_unknown')
    );
    expect(within(itemB).queryByTestId('needsyou-action-error')).not.toBeInTheDocument();
    expect(within(itemB).getByTestId('needsyou-stop-confirm')).toBeEnabled();

    fireEvent.click(within(itemB).getByTestId('needsyou-stop-confirm'));
    expect(onStopDispatch).toHaveBeenCalledTimes(2);
    await act(async () => {
      second.resolve();
      await second.promise;
    });
    await waitFor(() =>
      expect(within(itemB).queryByTestId('needsyou-stop-confirm')).not.toBeInTheDocument()
    );
    expect(within(itemB).getByTestId('needsyou-stop-worker')).toHaveTextContent('已提交');
    expect(within(itemA).getByTestId('needsyou-action-error')).toBeInTheDocument();
  });

  it('hides stop controls for remote, child, non-running and finished Code Run workers', () => {
    const onStopDispatch = vi.fn();
    renderInbox(
      makeTranscript({
        workers: [
          makeWaitingWorker({ id: 'worker-local' }),
          makeWaitingWorker({ id: 'worker-remote', environment: 'remote' }),
          makeWaitingWorker({ id: 'worker-child', parentDispatchId: 'parent-1' }),
          makeWaitingWorker({ id: 'worker-finished', codeRunStatus: 'waiting_approval' }),
          makeWaitingWorker({ id: 'worker-queued', status: 'queued' }),
          makeWaitingWorker({ id: 'worker-stopped', status: 'stopped' })
        ]
      }),
      { onStopDispatch }
    );

    const items = screen.getAllByTestId('needsyou-worker-item');
    expect(items.map((item) => item.getAttribute('data-worker-id'))).toEqual([
      'worker-local',
      'worker-remote',
      'worker-child',
      'worker-finished',
      'worker-queued'
    ]);
    for (const item of items) {
      const workerId = item.getAttribute('data-worker-id');
      expect(within(item).queryByTestId('needsyou-stop-worker') !== null).toBe(
        workerId === 'worker-local'
      );
    }
  });

  it('resets stop confirmation and errors when the inbox closes and reopens', async () => {
    const pending = deferred<void>();
    const onStopDispatch = vi.fn(() => pending.promise);
    const view = renderInbox(makeTranscript({ workers: [makeWaitingWorker()] }), {
      onStopDispatch
    });
    const workerItem = screen.getByTestId('needsyou-worker-item');
    fireEvent.click(within(workerItem).getByTestId('needsyou-stop-worker'));
    fireEvent.click(within(workerItem).getByTestId('needsyou-stop-confirm'));
    await act(async () => {
      pending.reject(new Error('stop_unknown (502)：stop result unknown'));
      await Promise.resolve();
    });
    expect(await within(workerItem).findByTestId('needsyou-action-error')).toBeInTheDocument();

    view.rerender(<NeedsYouInbox {...view.props} open={false} />);
    expect(screen.queryByTestId('needsyou-modal')).not.toBeInTheDocument();
    view.rerender(<NeedsYouInbox {...view.props} open />);

    const reopenedItem = screen.getByTestId('needsyou-worker-item');
    expect(within(reopenedItem).queryByTestId('needsyou-stop-confirm')).not.toBeInTheDocument();
    expect(within(reopenedItem).queryByTestId('needsyou-action-error')).not.toBeInTheDocument();
    expect(within(reopenedItem).getByTestId('needsyou-stop-worker')).toBeEnabled();
  });

  it('lists pending workflow approvals, validates them, and submits answers', async () => {
    const workflowAsk: WorkflowAsk = {
      id: 'wa-1',
      runId: 'wr-1',
      workflowId: 'wf-1',
      workflowName: '发布检查',
      stepId: 'approve',
      question: '是否发布 v2？',
      options: ['批准', '拒绝'],
      requiredReason: true,
      status: 'pending',
      createdAt: '2026-12-17T08:00:00Z'
    };
    const onResolveWorkflowAsk = vi.fn().mockResolvedValue(undefined);
    renderInbox(makeTranscript(), { workflowAsks: [workflowAsk], onResolveWorkflowAsk });
    expect(screen.getByTestId('needsyou-workflow-asks')).toBeInTheDocument();
    expect(screen.getByTestId('needsyou-count')).toHaveTextContent('共 1 项需要处理');
    expect(screen.getByTestId('needsyou-summary')).toHaveTextContent('1 个工作流审批');
    const item = screen.getByTestId('needsyou-workflow-ask-wa-1');
    expect(item).toHaveTextContent('发布检查');
    expect(item).toHaveTextContent('是否发布 v2？');

    fireEvent.click(screen.getByTestId('needsyou-workflow-submit-wa-1'));
    expect(await screen.findByTestId('needsyou-workflow-error-wa-1')).toHaveTextContent(
      '请选择一个选项或填写回答'
    );
    expect(onResolveWorkflowAsk).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('needsyou-workflow-option-wa-1-批准'));
    fireEvent.click(screen.getByTestId('needsyou-workflow-submit-wa-1'));
    expect(await screen.findByTestId('needsyou-workflow-error-wa-1')).toHaveTextContent(
      '这次审批必须填写理由'
    );
    expect(onResolveWorkflowAsk).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('needsyou-workflow-reason-wa-1'), {
      target: { value: '检查通过' }
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('needsyou-workflow-submit-wa-1'));
    });
    await waitFor(() =>
      expect(onResolveWorkflowAsk).toHaveBeenCalledWith(workflowAsk, {
        answer: '批准',
        reason: '检查通过'
      })
    );
  });

  it('shows a workflow approval failure and keeps the approval pending', async () => {
    const workflowAsk: WorkflowAsk = {
      id: 'wa-2',
      runId: 'wr-2',
      workflowId: 'wf-1',
      workflowName: '发布检查',
      stepId: 'approve',
      question: '继续吗？',
      options: [],
      requiredReason: false,
      status: 'pending'
    };
    const onResolveWorkflowAsk = vi
      .fn()
      .mockRejectedValue(new Error('run_not_active (409)：workflow run is not active'));
    renderInbox(makeTranscript(), { workflowAsks: [workflowAsk], onResolveWorkflowAsk });
    fireEvent.change(screen.getByTestId('needsyou-workflow-custom-wa-2'), {
      target: { value: '继续' }
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('needsyou-workflow-submit-wa-2'));
    });
    const error = await screen.findByTestId('needsyou-workflow-error-wa-2');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error.textContent).toContain('workflow run is not active');
    expect(screen.getByTestId('needsyou-workflow-submit-wa-2')).toBeEnabled();
  });
});

function makeNeedsYouItem(overrides: Partial<NeedsYouItem> = {}): NeedsYouItem {
  return {
    id: 'needs-1',
    kind: 'permission',
    source: 'main_session',
    title: '需要批准 Bash 命令',
    detail: '允许执行 ls -la',
    createdAt: '2026-12-20T10:00:00.000Z',
    ...overrides
  };
}

describe('NeedsYouInbox unified items mode', () => {
  it('renders unified items grouped by kind with badges, risk, options, time, and unread state', () => {
    const items: NeedsYouItem[] = [
      makeNeedsYouItem({
        id: 'perm-1',
        kind: 'permission',
        source: 'main_session',
        title: '主会话权限审批',
        detail: '允许执行 Bash 命令',
        risk: 'high',
        options: ['允许', '拒绝'],
        createdAt: '2026-12-20T12:00:00.000Z',
        deepLink: { view: 'main', sessionId: 's-1' }
      }),
      makeNeedsYouItem({
        id: 'gate-1',
        kind: 'gate',
        source: 'orchestration',
        title: 'Worker 提问',
        detail: '选择哪个方案？',
        risk: 'low',
        options: ['选项 1', '选项 2', '选项 3', '选项 4', '选项 5', '选项 6', '选项 7', '选项 8'],
        createdAt: '2026-12-20T11:00:00.000Z',
        actions: [{ id: 'answer', label: '去回答' }],
        deepLink: { view: 'worktrees', runId: 'run-1', gateId: 'gate-1' }
      }),
      makeNeedsYouItem({
        id: 'fail-1',
        kind: 'dispatch_failed',
        source: 'orchestration',
        title: 'Worker 失败',
        detail: '启动失败',
        risk: 'medium',
        createdAt: '2026-12-20T09:00:00.000Z',
        deepLink: { view: 'worktrees', runId: 'run-1', dispatchId: 'fail-1' }
      })
    ];
    renderInbox(makeTranscript(), { items, seenIds: ['gate-1'] });

    const groups = Array.from(document.querySelectorAll('[data-testid^="needs-you-group-"]'));
    expect(groups.map((group) => group.getAttribute('data-testid'))).toEqual([
      'needs-you-group-permission',
      'needs-you-group-gate',
      'needs-you-group-dispatch_failed'
    ]);
    expect(screen.getByTestId('needs-you-group-permission')).toHaveTextContent('主会话审批');
    expect(screen.getByTestId('needs-you-group-gate')).toHaveTextContent('Worker 提问');
    expect(screen.getByTestId('needs-you-group-dispatch_failed')).toHaveTextContent('Worker 失败');

    const permItem = screen.getByTestId('needs-you-item-perm-1');
    expect(permItem).toHaveTextContent('主会话权限审批');
    expect(permItem).toHaveTextContent('允许执行 Bash 命令');
    expect(permItem).toHaveTextContent('高风险');
    expect(within(permItem).getByTestId('needs-you-item-badge')).toHaveTextContent('审批');
    expect(within(permItem).getByTestId('needs-you-item-badge')).toHaveClass('is-accent');
    expect(within(permItem).getAllByTestId('needs-you-item-option')).toHaveLength(2);
    expect(permItem.querySelector('time')).toHaveAttribute('dateTime', '2026-12-20T12:00:00.000Z');
    expect(within(permItem).getByTestId('needs-you-item-unread-perm-1')).toBeInTheDocument();
    expect(within(permItem).getByTestId('needs-you-item-action-perm-1')).toHaveTextContent(
      '打开主会话'
    );

    const gateItem = screen.getByTestId('needs-you-item-gate-1');
    expect(within(gateItem).getByTestId('needs-you-item-badge')).toHaveTextContent('提问');
    expect(within(gateItem).getByTestId('needs-you-item-badge')).toHaveClass('is-warn');
    expect(gateItem).toHaveTextContent('低风险');
    expect(within(gateItem).getAllByTestId('needs-you-item-option')).toHaveLength(6);
    expect(gateItem).not.toHaveTextContent('选项 7');
    expect(within(gateItem).getByTestId('needs-you-item-action-gate-1')).toHaveTextContent(
      '去回答'
    );
    expect(screen.queryByTestId('needs-you-item-unread-gate-1')).not.toBeInTheDocument();

    const failItem = screen.getByTestId('needs-you-item-fail-1');
    expect(within(failItem).getByTestId('needs-you-item-badge')).toHaveTextContent('失败');
    expect(within(failItem).getByTestId('needs-you-item-badge')).toHaveClass('is-danger');
    expect(failItem).toHaveTextContent('中风险');
    expect(within(failItem).getByTestId('needs-you-item-action-fail-1')).toHaveTextContent(
      '查看 Worker'
    );
    expect(within(failItem).getByTestId('needs-you-item-unread-fail-1')).toBeInTheDocument();

    expect(screen.queryByTestId('needsyou-summary')).not.toBeInTheDocument();
    expect(screen.queryByTestId('needsyou-empty')).not.toBeInTheDocument();
  });

  it('calls onJump with the item when clicking the row or inline action button', () => {
    const onJump = vi.fn();
    const items = [
      makeNeedsYouItem({
        id: 'perm-1',
        kind: 'permission',
        title: '主会话权限审批',
        deepLink: { view: 'main', sessionId: 's-1' }
      }),
      makeNeedsYouItem({
        id: 'gate-1',
        kind: 'gate',
        source: 'orchestration',
        title: 'Worker 提问',
        actions: [{ id: 'answer', label: '去回答' }]
      }),
      makeNeedsYouItem({
        id: 'fail-1',
        kind: 'dispatch_failed',
        source: 'orchestration',
        title: 'Worker 失败',
        deepLink: { view: 'worktrees', dispatchId: 'fail-1' }
      })
    ];
    renderInbox(makeTranscript(), { items, onJump });

    fireEvent.click(screen.getByTestId('needs-you-item-action-perm-1'));
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(onJump).toHaveBeenLastCalledWith(items[0]);

    fireEvent.click(within(screen.getByTestId('needs-you-item-gate-1')).getByText('Worker 提问'));
    expect(onJump).toHaveBeenCalledTimes(2);
    expect(onJump).toHaveBeenLastCalledWith(items[1]);

    fireEvent.click(screen.getByTestId('needs-you-item-action-fail-1'));
    expect(onJump).toHaveBeenCalledTimes(3);
    expect(onJump).toHaveBeenLastCalledWith(items[2]);
  });

  it('renders external agent results with the external group, badge and view result action', () => {
    const onJump = vi.fn();
    const item = makeNeedsYouItem({
      id: 'external_result:task-1',
      kind: 'external_result',
      source: 'external_agents',
      title: '外部 Agent 完成：写一首秋天的诗',
      detail: 'EXTERNAL_AGENT_DONE',
      actions: [{ id: 'view', label: '查看结果' }],
      deepLink: { view: 'external', agentId: 'agent-1', taskId: 'task-1' }
    });
    renderInbox(makeTranscript(), { items: [item], onJump });

    const group = screen.getByTestId('needs-you-group-external_result');
    expect(group).toHaveTextContent('外部 Agent 结果');
    const row = screen.getByTestId('needs-you-item-external_result:task-1');
    expect(row).toHaveTextContent('外部 Agent 完成：写一首秋天的诗');
    expect(row).toHaveTextContent('EXTERNAL_AGENT_DONE');
    expect(within(row).getByTestId('needs-you-item-badge')).toHaveTextContent('外部');
    const action = within(row).getByTestId('needs-you-item-action-external_result:task-1');
    expect(action).toHaveTextContent('查看结果');
    fireEvent.click(action);
    expect(onJump).toHaveBeenCalledWith(item);
  });

  it('renders rework escalation items in the last group with delivery deep link label', () => {
    const onJump = vi.fn();
    const item = makeNeedsYouItem({
      id: 'rework:chain-1',
      kind: 'rework_exhausted',
      source: 'rework',
      title: '返工升级：修复登录回跳',
      detail: '已自动返工 3/3 次 · 原因：返工次数达上限',
      risk: 'medium',
      actions: [{ id: 'view', label: '查看交付卡' }],
      deepLink: { view: 'worktrees', codeRunId: 'cr-9', open: 'delivery' }
    });
    renderInbox(makeTranscript(), { items: [item], onJump });

    const group = screen.getByTestId('needs-you-group-rework_exhausted');
    expect(group).toHaveTextContent('返工升级');
    const row = screen.getByTestId('needs-you-item-rework:chain-1');
    expect(row).toHaveTextContent('返工升级：修复登录回跳');
    expect(within(row).getByTestId('needs-you-item-badge')).toHaveTextContent('返工');
    expect(within(row).getByTestId('needs-you-item-badge')).toHaveClass('is-danger');
    const action = within(row).getByTestId('needs-you-item-action-rework:chain-1');
    expect(action).toHaveTextContent('查看结果');
    fireEvent.click(action);
    expect(onJump).toHaveBeenCalledWith(item);
  });

  it('wires refresh and mark-all-read actions and disables mark-all-read when nothing is unseen', () => {
    const onRefresh = vi.fn();
    const onMarkAllRead = vi.fn();
    const items = [
      makeNeedsYouItem({ id: 'perm-1' }),
      makeNeedsYouItem({ id: 'gate-1', kind: 'gate' })
    ];

    const view = renderInbox(makeTranscript(), {
      items,
      seenIds: [],
      onRefresh,
      onMarkAllRead
    });
    const markAll = screen.getByTestId('needs-you-mark-all-read');
    expect(markAll).toBeEnabled();
    fireEvent.click(markAll);
    expect(onMarkAllRead).toHaveBeenCalledTimes(1);

    const refresh = screen.getByTestId('needs-you-refresh');
    expect(refresh).toBeEnabled();
    fireEvent.click(refresh);
    expect(onRefresh).toHaveBeenCalledTimes(1);

    view.rerender(
      <NeedsYouInbox {...view.props} seenIds={['perm-1', 'gate-1']} onMarkAllRead={onMarkAllRead} />
    );
    expect(screen.getByTestId('needs-you-mark-all-read')).toBeDisabled();

    view.rerender(<NeedsYouInbox {...view.props} onMarkAllRead={undefined} />);
    expect(screen.getByTestId('needs-you-mark-all-read')).toBeDisabled();

    view.rerender(
      <NeedsYouInbox {...view.props} onRefresh={undefined} onMarkAllRead={undefined} />
    );
    expect(screen.getByTestId('needs-you-refresh')).toBeDisabled();
  });

  it('toggles mute state with aria-pressed and reflects the muted label', () => {
    const onToggleMute = vi.fn();
    const view = renderInbox(makeTranscript(), {
      items: [],
      muted: false,
      onToggleMute
    });

    const toggle = screen.getByTestId('needs-you-mute-toggle');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveTextContent('静音通知');
    fireEvent.click(toggle);
    expect(onToggleMute).toHaveBeenCalledTimes(1);

    view.rerender(<NeedsYouInbox {...view.props} muted />);
    const mutedToggle = screen.getByTestId('needs-you-mute-toggle');
    expect(mutedToggle).toHaveAttribute('aria-pressed', 'true');
    expect(mutedToggle).toHaveTextContent('已静音');
  });

  it('renders loading, error with retry, and empty states', () => {
    const onRefresh = vi.fn();

    const loadingView = renderInbox(makeTranscript(), { items: [], loading: true, onRefresh });
    expect(screen.getByTestId('needs-you-loading')).toHaveTextContent('正在加载需要你处理的事项…');
    expect(screen.queryByTestId('needs-you-empty')).not.toBeInTheDocument();
    loadingView.unmount();

    renderInbox(makeTranscript(), {
      items: [],
      error: '加载 Needs You 失败',
      onRefresh
    });
    const alert = screen.getByTestId('needs-you-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('加载 Needs You 失败');
    expect(screen.getByTestId('needs-you-empty')).toHaveTextContent('现在没有需要你处理的事项');
    fireEvent.click(screen.getByTestId('needs-you-retry'));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('keeps items visible while refreshing and shows the error bar alongside items', () => {
    const items = [makeNeedsYouItem({ id: 'perm-1' })];
    renderInbox(makeTranscript(), {
      items,
      loading: true,
      error: '刷新失败，显示上次结果'
    });

    expect(screen.queryByTestId('needs-you-loading')).not.toBeInTheDocument();
    expect(screen.getByTestId('needs-you-error')).toHaveTextContent('刷新失败，显示上次结果');
    expect(screen.getByTestId('needs-you-item-perm-1')).toBeInTheDocument();
  });

  it('renders the unified empty state when there are no items', () => {
    renderInbox(makeTranscript(), { items: [] });

    expect(screen.getByTestId('needs-you-empty')).toHaveTextContent('现在没有需要你处理的事项');
    expect(screen.queryByTestId('needs-you-loading')).not.toBeInTheDocument();
    expect(screen.queryByTestId('needs-you-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('needsyou-empty')).not.toBeInTheDocument();
  });

  it('renders kind filter chips with counts and filters the unified list by kind', () => {
    const items = [
      makeNeedsYouItem({ id: 'perm-1', kind: 'permission', title: '权限审批' }),
      makeNeedsYouItem({ id: 'gate-1', kind: 'gate', title: 'Worker 提问' }),
      makeNeedsYouItem({ id: 'fail-1', kind: 'dispatch_failed', title: 'Worker 失败' }),
      makeNeedsYouItem({ id: 'fail-2', kind: 'dispatch_failed', title: 'Worker 再次失败' })
    ];
    renderInbox(makeTranscript(), { items });

    const chips = screen.getByTestId('needs-you-kind-chips');
    expect(
      within(chips)
        .getAllByRole('button')
        .map((chip) => chip.getAttribute('data-testid'))
    ).toEqual([
      'needs-you-kind-chip-all',
      'needs-you-kind-chip-permission',
      'needs-you-kind-chip-gate',
      'needs-you-kind-chip-dispatch_failed',
      'needs-you-kind-chip-dispatch_waiting',
      'needs-you-kind-chip-workflow_ask',
      'needs-you-kind-chip-external_result',
      'needs-you-kind-chip-rework_exhausted'
    ]);
    expect(screen.getByTestId('needs-you-kind-chip-all')).toHaveTextContent('全部 4');
    expect(screen.getByTestId('needs-you-kind-chip-all')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('needs-you-kind-chip-permission')).toHaveTextContent('审批 1');
    expect(screen.getByTestId('needs-you-kind-chip-gate')).toHaveTextContent('Gate 1');
    expect(screen.getByTestId('needs-you-kind-chip-dispatch_failed')).toHaveTextContent('失败 2');
    expect(screen.getByTestId('needs-you-kind-chip-dispatch_waiting')).toHaveTextContent('等待 0');
    expect(screen.getByTestId('needs-you-kind-chip-workflow_ask')).toHaveTextContent('工作流 0');
    expect(screen.getByTestId('needs-you-kind-chip-external_result')).toHaveTextContent(
      '外部结果 0'
    );
    expect(screen.getByTestId('needs-you-kind-chip-rework_exhausted')).toHaveTextContent(
      '返工升级 0'
    );
    expect(screen.getByTestId('needs-you-toolbar')).toHaveTextContent('共 4 项 · 4 项未读');

    fireEvent.click(screen.getByTestId('needs-you-kind-chip-gate'));
    expect(screen.getByTestId('needs-you-kind-chip-gate')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('needs-you-kind-chip-all')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('needs-you-group-gate')).toBeInTheDocument();
    expect(screen.getByTestId('needs-you-item-gate-1')).toBeInTheDocument();
    expect(screen.queryByTestId('needs-you-group-permission')).not.toBeInTheDocument();
    expect(screen.queryByTestId('needs-you-group-dispatch_failed')).not.toBeInTheDocument();
    expect(screen.queryByTestId('needs-you-item-perm-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('needs-you-item-fail-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('needs-you-toolbar')).toHaveTextContent('共 4 项 · 4 项未读');
    expect(screen.getByTestId('needs-you-kind-chip-all')).toHaveTextContent('全部 4');

    fireEvent.click(screen.getByTestId('needs-you-kind-chip-all'));
    expect(screen.getByTestId('needs-you-group-permission')).toBeInTheDocument();
    expect(screen.getByTestId('needs-you-group-gate')).toBeInTheDocument();
    expect(screen.getByTestId('needs-you-group-dispatch_failed')).toBeInTheDocument();
  });

  it('shows a filter empty state and restores all items from 查看全部', () => {
    const items = [makeNeedsYouItem({ id: 'perm-1', kind: 'permission' })];
    renderInbox(makeTranscript(), { items });

    fireEvent.click(screen.getByTestId('needs-you-kind-chip-external_result'));
    const empty = screen.getByTestId('needs-you-filter-empty');
    expect(empty).toHaveTextContent('没有该类型的待处理项');
    expect(screen.queryByTestId('needs-you-item-perm-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('needs-you-empty')).not.toBeInTheDocument();
    expect(document.querySelectorAll('[data-testid^="needs-you-group-"]')).toHaveLength(0);

    fireEvent.click(screen.getByTestId('needs-you-filter-empty-clear'));
    expect(screen.queryByTestId('needs-you-filter-empty')).not.toBeInTheDocument();
    expect(screen.getByTestId('needs-you-item-perm-1')).toBeInTheDocument();
    expect(screen.getByTestId('needs-you-kind-chip-all')).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the active kind filter when items update', () => {
    const view = renderInbox(makeTranscript(), {
      items: [
        makeNeedsYouItem({ id: 'perm-1', kind: 'permission' }),
        makeNeedsYouItem({ id: 'gate-1', kind: 'gate' })
      ]
    });
    fireEvent.click(screen.getByTestId('needs-you-kind-chip-gate'));

    view.rerender(
      <NeedsYouInbox
        {...view.props}
        items={[
          makeNeedsYouItem({ id: 'perm-1', kind: 'permission' }),
          makeNeedsYouItem({ id: 'gate-2', kind: 'gate' })
        ]}
      />
    );
    expect(screen.getByTestId('needs-you-kind-chip-gate')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('needs-you-item-gate-2')).toBeInTheDocument();
    expect(screen.queryByTestId('needs-you-item-perm-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('needs-you-kind-chip-permission')).toHaveTextContent('审批 1');
  });

  it('restores the saved kind filter from localStorage on mount', () => {
    window.localStorage.setItem(NEEDS_YOU_FILTER_STORAGE_KEY, JSON.stringify('gate'));
    const items = [
      makeNeedsYouItem({ id: 'perm-1', kind: 'permission', title: '权限审批' }),
      makeNeedsYouItem({ id: 'gate-1', kind: 'gate', title: 'Worker 提问' })
    ];
    renderInbox(makeTranscript(), { items });

    expect(screen.getByTestId('needs-you-kind-chip-gate')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('needs-you-kind-chip-all')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('needs-you-item-gate-1')).toBeInTheDocument();
    expect(screen.queryByTestId('needs-you-item-perm-1')).not.toBeInTheDocument();
    expect(window.localStorage.getItem(NEEDS_YOU_FILTER_STORAGE_KEY)).toBe(JSON.stringify('gate'));
  });

  it('persists chip selections and 查看全部 to localStorage', () => {
    const items = [
      makeNeedsYouItem({ id: 'perm-1', kind: 'permission', title: '权限审批' }),
      makeNeedsYouItem({ id: 'gate-1', kind: 'gate', title: 'Worker 提问' })
    ];
    renderInbox(makeTranscript(), { items });

    fireEvent.click(screen.getByTestId('needs-you-kind-chip-permission'));
    expect(window.localStorage.getItem(NEEDS_YOU_FILTER_STORAGE_KEY)).toBe(
      JSON.stringify('permission')
    );

    fireEvent.click(screen.getByTestId('needs-you-kind-chip-external_result'));
    expect(window.localStorage.getItem(NEEDS_YOU_FILTER_STORAGE_KEY)).toBe(
      JSON.stringify('external_result')
    );
    expect(screen.getByTestId('needs-you-filter-empty')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('needs-you-filter-empty-clear'));
    expect(window.localStorage.getItem(NEEDS_YOU_FILTER_STORAGE_KEY)).toBe(JSON.stringify('all'));
    expect(screen.getByTestId('needs-you-kind-chip-all')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('needs-you-item-perm-1')).toBeInTheDocument();
    expect(screen.getByTestId('needs-you-item-gate-1')).toBeInTheDocument();
  });

  it('falls back to the all filter when stored data is invalid', () => {
    window.localStorage.setItem(NEEDS_YOU_FILTER_STORAGE_KEY, '{not json');
    const items = [
      makeNeedsYouItem({ id: 'perm-1', kind: 'permission' }),
      makeNeedsYouItem({ id: 'gate-1', kind: 'gate' })
    ];
    renderInbox(makeTranscript(), { items });

    expect(screen.getByTestId('needs-you-kind-chip-all')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('needs-you-item-perm-1')).toBeInTheDocument();
    expect(screen.getByTestId('needs-you-item-gate-1')).toBeInTheDocument();
  });

  it('keeps legacy transcript rendering when items is undefined even with new loading/error props', () => {
    renderInbox(makeTranscript({ gates: [makeGate()] }), {
      loading: true,
      error: '旧模式错误'
    });

    expect(screen.getByTestId('needsyou-gate-item')).toBeInTheDocument();
    expect(screen.getByTestId('needsyou-summary')).toBeInTheDocument();
    expect(screen.getByTestId('needsyou-error')).toHaveTextContent('旧模式错误');
    expect(screen.queryByTestId('needs-you-loading')).not.toBeInTheDocument();
    expect(screen.queryByTestId('needs-you-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('needs-you-toolbar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('needs-you-kind-chips')).not.toBeInTheDocument();
    expect(screen.queryByTestId('needs-you-filter-empty')).not.toBeInTheDocument();
  });
});

describe('NeedsYouInbox unified keyboard navigation', () => {
  const makeThreeItems = (): NeedsYouItem[] => [
    makeNeedsYouItem({ id: 'perm-1', kind: 'permission', title: '主会话权限审批' }),
    makeNeedsYouItem({ id: 'gate-1', kind: 'gate', title: 'Worker 提问' }),
    makeNeedsYouItem({ id: 'fail-1', kind: 'dispatch_failed', title: 'Worker 失败' })
  ];

  it('moves focus across visible item actions with j/k, arrows, Home and End', () => {
    renderInbox(makeTranscript(), { items: makeThreeItems() });
    const body = screen.getByTestId('needs-you-body');
    const first = screen.getByTestId('needs-you-item-action-perm-1');
    const second = screen.getByTestId('needs-you-item-action-gate-1');
    const third = screen.getByTestId('needs-you-item-action-fail-1');

    expect(fireEvent.keyDown(body, { key: 'j' })).toBe(false);
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(body, { key: 'j' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(body, { key: 'j' });
    expect(document.activeElement).toBe(third);
    fireEvent.keyDown(body, { key: 'j' });
    expect(document.activeElement).toBe(third);

    fireEvent.keyDown(body, { key: 'k' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(body, { key: 'k' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(body, { key: 'k' });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(body, { key: 'End' });
    expect(document.activeElement).toBe(third);
    fireEvent.keyDown(body, { key: 'Home' });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(body, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(body, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(body, { key: 'J' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(body, { key: 'K' });
    expect(document.activeElement).toBe(first);
  });

  it('also works when focus starts on the modal close button (outside the body)', () => {
    renderInbox(makeTranscript(), { items: makeThreeItems() });
    const close = screen.getByTestId('needsyou-close');
    const first = screen.getByTestId('needs-you-item-action-perm-1');
    close.focus();
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(close, { key: 'j' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'j' });
    expect(document.activeElement).toBe(screen.getByTestId('needs-you-item-action-gate-1'));
  });

  it('enters at the last item with k/ArrowUp and the first item with j/ArrowDown', () => {
    renderInbox(makeTranscript(), { items: makeThreeItems() });
    const body = screen.getByTestId('needs-you-body');
    const first = screen.getByTestId('needs-you-item-action-perm-1');
    const third = screen.getByTestId('needs-you-item-action-fail-1');

    fireEvent.keyDown(body, { key: 'k' });
    expect(document.activeElement).toBe(third);

    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(body, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(third);

    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(body, { key: 'j' });
    expect(document.activeElement).toBe(first);

    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(body, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(first);
  });

  it('navigates only the items visible under the active kind filter', () => {
    renderInbox(makeTranscript(), { items: makeThreeItems() });

    fireEvent.click(screen.getByTestId('needs-you-kind-chip-gate'));
    const body = screen.getByTestId('needs-you-body');
    fireEvent.keyDown(body, { key: 'j' });
    expect(document.activeElement).toBe(screen.getByTestId('needs-you-item-action-gate-1'));
    fireEvent.keyDown(body, { key: 'End' });
    expect(document.activeElement).toBe(screen.getByTestId('needs-you-item-action-gate-1'));
  });

  it('leaves focus untouched when typing in an editable target', () => {
    renderInbox(makeTranscript(), { items: makeThreeItems() });
    const body = screen.getByTestId('needs-you-body');
    const input = document.createElement('input');
    body.appendChild(input);
    input.focus();
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(input, { key: 'j' });
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: 'End' });
    expect(document.activeElement).toBe(input);
  });

  it('ignores navigation keys while modifier keys are held', () => {
    renderInbox(makeTranscript(), { items: makeThreeItems() });
    const body = screen.getByTestId('needs-you-body');
    const first = screen.getByTestId('needs-you-item-action-perm-1');
    first.focus();

    fireEvent.keyDown(body, { key: 'j', ctrlKey: true });
    fireEvent.keyDown(body, { key: 'j', metaKey: true });
    fireEvent.keyDown(body, { key: 'j', altKey: true });
    fireEvent.keyDown(body, { key: 'End', ctrlKey: true });
    expect(document.activeElement).toBe(first);
  });
});
