import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Gate, Transcript, Worker } from '../../api/types';
import { NeedsYouInbox, type NeedsYouInboxProps } from './NeedsYouInbox';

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

afterEach(() => {
  cleanup();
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
});
