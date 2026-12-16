import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transcript, Worker } from '../../api/types';
import { ChildThreadPanel } from './ChildThreadPanel';

const { sendMessageMock, getStateMock } = vi.hoisted(() => {
  const sendMessageMock = vi.fn();
  const getStateMock = vi.fn(() => ({
    sendMessage: sendMessageMock,
    composerNotice: ''
  }));
  return { sendMessageMock, getStateMock };
});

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
});
