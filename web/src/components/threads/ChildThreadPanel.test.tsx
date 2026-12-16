import { createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transcript, Worker } from '../../api/types';
import { ChildThreadPanel } from './ChildThreadPanel';

const { sendMessageMock, stopDispatchMock, getStateMock } = vi.hoisted(() => {
  const sendMessageMock = vi.fn();
  const stopDispatchMock = vi.fn();
  const getStateMock = vi.fn((): Record<string, unknown> => ({
    sendMessage: sendMessageMock,
    composerNotice: ''
  }));
  return { sendMessageMock, stopDispatchMock, getStateMock };
});

vi.mock('../../api/client', () => ({
  api: {
    stopDispatch: stopDispatchMock
  }
}));

vi.mock('../../store/workspaceStore', () => ({
  useWorkspaceStore: {
    getState: getStateMock
  }
}));

function makeTranscript(workers: Worker[]): Transcript {
  return {
    run: { id: 'run-1', status: 'running' },
    workers
  };
}

describe('ChildThreadPanel', () => {
  beforeEach(() => {
    sendMessageMock.mockReset();
    stopDispatchMock.mockReset();
    getStateMock.mockClear();
    getStateMock.mockReturnValue({
      sendMessage: sendMessageMock,
      composerNotice: ''
    });
  });

  it('renders lineage, effective permission, events, and ignores fallback log when events exist', () => {
    const parent: Worker = {
      id: 'parent-1',
      agentName: '父 Worker',
      status: 'running',
      permissionMode: 'auto-edits'
    };
    const child: Worker = {
      id: 'child-1',
      agentName: '子 Worker',
      status: 'running',
      parentDispatchId: 'parent-1',
      depth: 1,
      permissionMode: 'supervised',
      events: [
        { id: 'text-1', kind: 'text', text: '检查测试\n第二行' },
        {
          id: 'tool-1',
          kind: 'tool',
          name: 'bash',
          command: 'pnpm test',
          status: 'completed',
          duration: '2.1s',
          output: 'PASS'
        }
      ],
      log: 'OLD_LOG_SHOULD_NOT_RENDER'
    };
    const transcript = makeTranscript([parent, child]);

    render(
      <ChildThreadPanel
        worker={child}
        workers={[parent, child]}
        transcript={transcript}
        onClose={vi.fn()}
      />
    );

    expect(screen.getByText('子线程时间线')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /父 Worker/ })).toHaveAttribute(
      'href',
      '#worker-parent-1'
    );
    expect(screen.getByText('Supervised')).toBeInTheDocument();
    expect(screen.getByText('父级上限 Auto-accept edits')).toBeInTheDocument();
    expect(screen.getByText(/检查测试/)).toHaveTextContent('检查测试 第二行');
    expect(screen.getByText('bash')).toBeInTheDocument();
    expect(screen.getByText('耗时 2.1s')).toBeInTheDocument();
    expect(screen.queryByText('OLD_LOG_SHOULD_NOT_RENDER')).not.toBeInTheDocument();
  });

  it('shows sending immediately, prevents duplicate submission, and reports success', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    sendMessageMock.mockReturnValue(pending);
    getStateMock.mockReturnValue({
      sendMessage: sendMessageMock,
      composerNotice: '已投递并打断'
    });
    const child: Worker = {
      id: 'child-1',
      agentName: '子 Worker',
      status: 'running',
      parentDispatchId: 'parent-1',
      depth: 1
    };

    render(
      <ChildThreadPanel worker={child} workers={[child]} transcript={makeTranscript([child])} />
    );

    const input = screen.getByRole('textbox', { name: '给子线程发送追问或指令' });
    const send = screen.getByRole('button', { name: '发送追问' });
    expect(send).toBeDisabled();

    fireEvent.change(input, { target: { value: '  继续检查边界  ' } });
    fireEvent.click(screen.getByRole('button', { name: '打断' }));
    expect(screen.getByRole('button', { name: '打断' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(send);

    const sending = screen.getByRole('button', { name: '发送中…' });
    expect(sending).toBeDisabled();
    expect(sending).toHaveAttribute('aria-busy', 'true');
    expect(input).toBeDisabled();
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(sendMessageMock).toHaveBeenCalledWith({
      text: '继续检查边界',
      target: 'child-1',
      mode: 'interrupt'
    });

    fireEvent.click(sending);
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(sendMessageMock).toHaveBeenCalledTimes(1);

    finish();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已投递并打断'));
    expect(screen.getByRole('textbox', { name: '给子线程发送追问或指令' })).toHaveValue('');
    expect(screen.getByRole('button', { name: '发送追问' })).toBeDisabled();
  });

  it('keeps the draft and mode after failure so the user can retry', async () => {
    sendMessageMock.mockRejectedValueOnce(new Error('网络超时')).mockResolvedValueOnce(undefined);
    const child: Worker = {
      id: 'child-retry',
      agentName: '子 Worker',
      status: 'running',
      parentDispatchId: 'parent-1',
      depth: 1
    };

    render(
      <ChildThreadPanel worker={child} workers={[child]} transcript={makeTranscript([child])} />
    );

    fireEvent.click(screen.getByRole('button', { name: '排队' }));
    const input = screen.getByRole('textbox', { name: '给子线程发送追问或指令' });
    fireEvent.change(input, { target: { value: '重试追问' } });
    fireEvent.click(screen.getByRole('button', { name: '发送追问' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('网络超时'));
    expect(input).toHaveValue('重试追问');
    expect(input).toBeEnabled();
    expect(screen.getByRole('button', { name: '发送追问' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '排队' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: '发送追问' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已加入队列'));
    expect(sendMessageMock).toHaveBeenCalledTimes(2);
    expect(sendMessageMock).toHaveBeenLastCalledWith({
      text: '重试追问',
      target: 'child-retry',
      mode: 'queue'
    });
  });

  it('closes on Escape', () => {
    const onClose = vi.fn();
    const child: Worker = { id: 'child-close', status: 'running' };
    render(
      <ChildThreadPanel
        worker={child}
        workers={[child]}
        transcript={makeTranscript([child])}
        onClose={onClose}
      />
    );

    fireEvent.keyDown(screen.getByTestId('child-thread-panel'), {
      key: 'Escape',
      code: 'Escape'
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows the stop action only for active workers', () => {
    const done: Worker = {
      id: 'child-done',
      agentName: '已完成 Worker',
      status: 'completed'
    };
    const failed: Worker = {
      id: 'child-failed',
      agentName: '失败 Worker',
      status: 'failed'
    };
    const { rerender } = render(
      <ChildThreadPanel worker={done} workers={[done]} transcript={makeTranscript([done])} />
    );

    expect(screen.queryByTestId('stop-thread-button')).not.toBeInTheDocument();

    rerender(
      <ChildThreadPanel worker={failed} workers={[failed]} transcript={makeTranscript([failed])} />
    );
    expect(screen.queryByTestId('stop-thread-button')).not.toBeInTheDocument();

    const running: Worker = {
      id: 'child-active',
      agentName: '运行中 Worker',
      status: 'running'
    };
    rerender(
      <ChildThreadPanel
        worker={running}
        workers={[running]}
        transcript={makeTranscript([running])}
      />
    );
    expect(
      screen.getByRole('button', { name: /停止此子线程：运行中 Worker（child-active）/ })
    ).toBeInTheDocument();
  });

  it('requires a second confirmation and supports cancel without calling the API', async () => {
    const child: Worker = {
      id: 'child-confirm',
      agentName: '子 Worker',
      status: 'running'
    };
    render(
      <ChildThreadPanel worker={child} workers={[child]} transcript={makeTranscript([child])} />
    );

    fireEvent.click(screen.getByTestId('stop-thread-button'));
    expect(stopDispatchMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('confirm-stop-thread')).toHaveTextContent('确认停止');
    const cancel = screen.getByTestId('cancel-stop-thread');
    await waitFor(() => expect(cancel).toHaveFocus());

    fireEvent.click(cancel);
    expect(screen.queryByTestId('confirm-stop-thread')).not.toBeInTheDocument();
    expect(screen.getByTestId('stop-thread-button')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('stop-thread-button')).toHaveFocus());
    expect(stopDispatchMock).not.toHaveBeenCalled();
  });

  it('Escape 先取消停止确认并把焦点还给停止按钮，不吞后续面板关闭', async () => {
    const onClose = vi.fn();
    const child: Worker = {
      id: 'child-escape-confirm',
      agentName: '子 Worker',
      status: 'running'
    };
    render(
      <ChildThreadPanel
        worker={child}
        workers={[child]}
        transcript={makeTranscript([child])}
        onClose={onClose}
      />
    );

    fireEvent.click(screen.getByTestId('stop-thread-button'));
    const cancel = screen.getByTestId('cancel-stop-thread');
    await waitFor(() => expect(cancel).toHaveFocus());

    const event = createEvent.keyDown(cancel, { key: 'Escape' });
    fireEvent(cancel, event);
    expect(event.defaultPrevented).toBe(true);
    expect(screen.queryByTestId('confirm-stop-thread')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('stop-thread-button')).toHaveFocus());

    fireEvent.keyDown(screen.getByTestId('child-thread-panel'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('disables duplicate stops while busy, shows verified proof, and refreshes transcript', async () => {
    let finishStop!: (value: Record<string, unknown>) => void;
    stopDispatchMock.mockReturnValue(
      new Promise<Record<string, unknown>>((resolve) => {
        finishStop = resolve;
      })
    );
    const refreshTranscript = vi.fn().mockResolvedValue(undefined);
    getStateMock.mockReturnValue({
      sendMessage: sendMessageMock,
      composerNotice: '',
      refreshTranscript
    });
    const child: Worker = {
      id: 'child-stop',
      agentName: '子 Worker',
      status: 'running'
    };
    render(
      <ChildThreadPanel worker={child} workers={[child]} transcript={makeTranscript([child])} />
    );

    fireEvent.click(screen.getByTestId('stop-thread-button'));
    const confirm = screen.getByTestId('confirm-stop-thread');
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    const busy = screen.getByTestId('confirm-stop-thread');
    expect(stopDispatchMock).toHaveBeenCalledTimes(1);
    expect(stopDispatchMock).toHaveBeenCalledWith('child-stop');
    expect(busy).toBeDisabled();
    expect(busy).toHaveTextContent('停止中…');
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('cancel-stop-thread')).toBeDisabled();

    finishStop({
      dispatch: { id: 'child-stop', status: 'stopped' },
      stopProof: {
        confirmed: true,
        signaled: true,
        reason: 'signaled',
        signalSequence: ['SIGTERM', 'SIGKILL']
      }
    });

    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('已停止子线程并验证进程退出')
    );
    const proof = screen.getByTestId('stop-proof');
    expect(proof).toHaveAttribute('data-confirmed', 'true');
    await waitFor(() => expect(screen.getByTestId('child-thread-panel')).toHaveFocus());
    const proofValue = (label: string) =>
      within(proof).getByText(label, { selector: 'dt' }).nextElementSibling;
    expect(proofValue('confirmed')).toHaveTextContent('true');
    expect(proofValue('signaled')).toHaveTextContent('true');
    expect(proofValue('reason')).toHaveTextContent('signaled');
    expect(proofValue('signalSequence')).toHaveTextContent('SIGTERM → SIGKILL');
    expect(refreshTranscript).toHaveBeenCalledWith(true);
    expect(screen.queryByTestId('confirm-stop-thread')).not.toBeInTheDocument();
    expect(screen.queryByTestId('stop-thread-button')).not.toBeInTheDocument();
  });

  it('renders cascade 502 failures as alerts with proof details and allows retry', async () => {
    const failure = {
      name: 'ApiError',
      message:
        'cascade_stop_unknown (502)：parent stopped but helper cascade could not be verified',
      code: 'cascade_stop_unknown',
      status: 502,
      payload: {
        error: 'parent stopped but helper cascade could not be verified',
        code: 'cascade_stop_unknown',
        dispatch: { id: 'child-stop', status: 'stopped' },
        stopProof: { confirmed: true, signaled: true, reason: 'signaled' },
        failedChildren: [
          {
            dispatchId: 'child-helper',
            parentDispatchId: 'child-stop',
            status: 'running',
            code: 'cascade_stop_unknown',
            stopProof: {
              confirmed: false,
              signaled: false,
              reason: 'stop_unknown',
              detail: 'could not prove worker stopped'
            }
          }
        ]
      }
    };
    stopDispatchMock.mockRejectedValueOnce(failure).mockResolvedValueOnce({
      dispatch: { id: 'child-stop', status: 'stopped' },
      stopProof: { confirmed: true, reason: 'already_settled', signaled: false }
    });
    const child: Worker = {
      id: 'child-stop',
      agentName: '子 Worker',
      status: 'running'
    };
    render(
      <ChildThreadPanel worker={child} workers={[child]} transcript={makeTranscript([child])} />
    );

    fireEvent.click(screen.getByTestId('stop-thread-button'));
    fireEvent.click(screen.getByTestId('confirm-stop-thread'));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('cascade_stop_unknown');
    expect(alert).toHaveTextContent('parent stopped but helper cascade could not be verified');
    expect(alert).toHaveTextContent('child-helper');
    const failedChildStatus = alert.querySelector('[data-status="running"]');
    expect(failedChildStatus).toHaveTextContent('状态 运行中');
    expect(failedChildStatus).toHaveAttribute('title', 'running');
    expect(failedChildStatus).not.toHaveTextContent('running');
    expect(alert).toHaveTextContent('stop_unknown');
    expect(alert).toHaveTextContent('could not prove worker stopped');
    expect(screen.getByTestId('stop-error-proof')).toHaveAttribute('data-confirmed', 'true');
    expect(screen.getByTestId('failed-child-proof-0')).toHaveAttribute('data-confirmed', 'false');
    expect(screen.queryByText(/已停止子线程并验证进程退出/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('stop-proof')).not.toBeInTheDocument();

    const retry = screen.getByTestId('confirm-stop-thread');
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('已确认子线程已结束（already_settled）')
    );
    expect(stopDispatchMock).toHaveBeenCalledTimes(2);
  });

  it('shows read-only cascade and stop proof metadata from transcript workers', () => {
    const stopped: Worker = {
      id: 'child-stopped',
      agentName: '已停止 Worker',
      status: 'stopped',
      cascadeStopped: true,
      stoppedByDispatchId: 'parent-origin',
      stopReason: 'cascade_parent_stop',
      stopProof: {
        confirmed: true,
        signaled: false,
        reason: 'already_settled',
        alreadySettled: true
      }
    };
    render(
      <ChildThreadPanel
        worker={stopped}
        workers={[stopped]}
        transcript={makeTranscript([stopped])}
      />
    );

    const info = screen.getByTestId('thread-stop-info');
    expect(info).toHaveTextContent('由父线程级联停止');
    expect(info).toHaveTextContent('parent-origin');
    expect(info).toHaveTextContent('cascade_parent_stop');
    expect(screen.getByTestId('thread-stop-proof')).toHaveTextContent('already_settled');
    expect(screen.getByTestId('thread-stop-proof')).toHaveTextContent('alreadySettled');
    expect(screen.queryByTestId('stop-thread-button')).not.toBeInTheDocument();
  });
});
