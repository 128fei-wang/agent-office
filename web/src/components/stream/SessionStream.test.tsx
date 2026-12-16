import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transcript, Worker } from '../../api/types';
import { SessionStream } from './SessionStream';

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

vi.mock('../../api/client', () => ({
  api: {
    getRunHistory: vi.fn(),
    retryDispatch: vi.fn()
  }
}));

function makeTranscript(overrides: Partial<Transcript> = {}): Transcript {
  return {
    run: { id: 'run-1', status: 'running', coordinatorAgent: '协调者' },
    ...overrides
  };
}

describe('SessionStream', () => {
  beforeEach(() => {
    sendMessageMock.mockReset();
    getStateMock.mockClear();
    getStateMock.mockReturnValue({
      sendMessage: sendMessageMock,
      composerNotice: ''
    });
  });

  it('handles no-run empty, loading, error, and non-blocking error retry states', () => {
    const onRetry = vi.fn();
    const onResolveGate = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(
      <SessionStream
        transcript={null}
        loading={false}
        error=""
        onRetry={onRetry}
        onResolveGate={onResolveGate}
      />
    );

    expect(screen.getByText('还没有选中的运行')).toBeInTheDocument();
    expect(screen.getByText(/新建运行/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <SessionStream
        transcript={null}
        loading
        error=""
        onRetry={onRetry}
        onResolveGate={onResolveGate}
      />
    );
    expect(screen.getByText('正在读取会话…')).toBeInTheDocument();
    expect(screen.getByTestId('session-stream')).toHaveAttribute('aria-busy', 'true');

    rerender(
      <SessionStream
        transcript={null}
        loading={false}
        error="无法连接桥接服务"
        onRetry={onRetry}
        onResolveGate={onResolveGate}
      />
    );
    expect(screen.getByRole('alert')).toHaveTextContent('无法连接桥接服务');
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalledTimes(2);

    rerender(
      <SessionStream
        transcript={makeTranscript({
          messages: [{ id: 'still-visible', type: 'user', body: '已有消息仍需显示' }]
        })}
        loading={false}
        error="刷新失败"
        onRetry={onRetry}
        onResolveGate={onResolveGate}
      />
    );
    expect(screen.getByTestId('stream-error-bar')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('刷新失败');
    expect(screen.getByText('已有消息仍需显示')).toBeInTheDocument();

    rerender(
      <SessionStream
        transcript={makeTranscript({
          messages: [{ id: 'still-visible', type: 'user', body: '已有消息仍需显示' }]
        })}
        loading
        error="刷新失败"
        onRetry={onRetry}
        onResolveGate={onResolveGate}
      />
    );
    expect(screen.getByRole('button', { name: '正在重试…' })).toBeDisabled();
  });

  it('sorts messages by createdAt, preserves full newline bodies, and folds long task specs', () => {
    const instructionTail = '不得截断的尾部指令';
    const specTail = '规格全文尾部';
    render(
      <SessionStream
        transcript={makeTranscript({
          messages: [
            {
              id: 'later',
              type: 'coordinator',
              body: '最新消息\n第二行',
              createdAt: '2026-12-16T10:02:00.000Z'
            },
            {
              id: 'earlier',
              type: 'user',
              body: `新指令：\n${'完整内容'.repeat(40)}\n${instructionTail}`,
              createdAt: '2026-12-16T10:00:00.000Z'
            },
            {
              id: 'failure',
              type: 'failure',
              body: '执行失败',
              createdAt: '2026-12-16T10:03:00.000Z'
            }
          ],
          tasks: [
            {
              id: 'task-1',
              title: '实现会话流',
              status: 'running',
              spec: `第一段规格\n${'详细要求'.repeat(50)}\n${specTail}`,
              deps: ['task-a', 'task-b'],
              result: '核心完成',
              note: '等待回归',
              gateOpen: true
            }
          ]
        })}
        loading={false}
        error=""
        onRetry={vi.fn()}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const messages = screen.getAllByTestId('stream-message');
    expect(messages.map((node) => node.getAttribute('data-message-type'))).toEqual([
      'user',
      'coordinator',
      'failure'
    ]);
    expect(messages[0]).toHaveTextContent('新指令：');
    expect(messages[0]).toHaveTextContent(instructionTail);
    expect(messages[0].querySelector('.ao-message-body')?.textContent).toContain('\n');
    expect(messages[2]).toHaveTextContent('执行失败');

    const task = screen.getByTestId('task-card');
    expect(within(task).getByText('实现会话流')).toBeInTheDocument();
    expect(within(task).getByText('运行中')).toBeInTheDocument();
    expect(within(task).getByText('待处理 Gate')).toBeInTheDocument();
    expect(within(task).getByText(/task-a/)).toBeInTheDocument();
    expect(within(task).getByText('核心完成')).toBeInTheDocument();
    expect(within(task).getByText('等待回归')).toBeInTheDocument();
    expect(within(task).getByText('查看完整规格')).toBeInTheDocument();
    expect(within(task).getByText(new RegExp(specTail))).toBeInTheDocument();
  });

  it('renders only the most recent 80 coordinator events with omission count and tool details', () => {
    const events = Array.from({ length: 85 }, (_, index) =>
      index === 84
        ? {
            id: 'last-tool',
            kind: 'tool',
            name: 'bash',
            command: 'pnpm test',
            status: 'completed',
            duration: '1.2s',
            output: 'ALL GREEN'
          }
        : {
            id: `event-${index}`,
            kind: 'text',
            text: `事件 ${index}`
          }
    );
    const { rerender } = render(
      <SessionStream
        transcript={makeTranscript({ coordinatorEvents: events })}
        loading={false}
        error=""
        onRetry={vi.fn()}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByText('已省略前 5 条较早事件，仅显示最近 80 条。')).toBeInTheDocument();
    expect(screen.getByText('事件 5')).toBeInTheDocument();
    expect(screen.queryByText('事件 4')).not.toBeInTheDocument();
    expect(screen.getByText('bash')).toBeInTheDocument();
    expect(screen.getByText('pnpm test')).toBeInTheDocument();
    expect(screen.getByText('已完成')).toBeInTheDocument();
    expect(screen.getByText('耗时 1.2s')).toBeInTheDocument();
    expect(screen.getByText('ALL GREEN')).toBeInTheDocument();

    rerender(
      <SessionStream
        transcript={makeTranscript({ coordinatorEvents: [], coordinatorText: '协调者兜底文本' })}
        loading={false}
        error=""
        onRetry={vi.fn()}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(screen.getByText('协调者兜底文本')).toBeInTheDocument();
    expect(screen.queryByText(/已省略前/)).not.toBeInTheDocument();
  });

  it('merges workers and dispatches, shows waiting and badges, helper lineage, cascade notes, and truncated logs', () => {
    const longLog = `LOG_HEAD${'x'.repeat(9000)}LOG_TAIL`;
    const workers: Worker[] = [
      {
        id: 'worker-alpha',
        taskId: 'task-1',
        agentName: 'worker-alpha',
        status: 'running',
        branch: 'feature/stream',
        worktree: '/tmp/worktrees/stream',
        diffStat: '2 files changed, +20 -3',
        tests: 'PASS tests\n最终通过',
        providerId: 'anthropic',
        model: 'claude-sonnet',
        effort: 'high',
        permissionMode: 'auto-edits',
        error: '执行出错',
        observation: {
          waitingOnHuman: true,
          reason: '需要确认接口契约'
        }
      },
      {
        id: 'worker-parent',
        agentName: '父 Worker',
        status: 'running'
      },
      {
        id: 'worker-child',
        agentName: '子 Worker',
        status: 'stopped',
        parentDispatchId: 'worker-parent',
        depth: 1,
        cascadeStopped: true,
        stoppedByDispatchId: 'worker-parent',
        log: longLog
      }
    ];
    const transcript = makeTranscript({
      tasks: [{ id: 'task-1', title: '会话流任务', status: 'running' }],
      dispatches: [
        {
          id: 'worker-alpha',
          agentName: 'should-not-win',
          status: 'queued',
          branch: 'dispatch-branch'
        },
        {
          id: 'worker-dispatch-only',
          agentName: '仅 dispatch Worker',
          status: 'queued'
        }
      ],
      workers
    });

    render(
      <SessionStream
        transcript={transcript}
        loading={false}
        error=""
        onRetry={vi.fn()}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getAllByTestId('worker-card')).toHaveLength(4);
    expect(document.querySelectorAll('[data-worker-id="worker-alpha"]')).toHaveLength(1);
    expect(screen.queryByText('should-not-win')).not.toBeInTheDocument();
    expect(screen.getByText('仅 dispatch Worker')).toBeInTheDocument();

    const alpha = document.querySelector('[data-worker-id="worker-alpha"]') as HTMLElement;
    expect(within(alpha).getByText('等待回答')).toBeInTheDocument();
    expect(within(alpha).getByText('需要确认接口契约')).toBeInTheDocument();
    expect(within(alpha).getByText('服务 anthropic')).toBeInTheDocument();
    expect(within(alpha).getByText('模型 claude-sonnet')).toBeInTheDocument();
    expect(within(alpha).getByText('推理 high')).toBeInTheDocument();
    expect(within(alpha).getByText('权限 Auto-accept edits')).toBeInTheDocument();
    expect(within(alpha).getByText('最终通过')).toBeInTheDocument();
    expect(within(alpha).getByRole('alert')).toHaveTextContent('执行出错');

    const parent = document.querySelector('[data-worker-id="worker-parent"]') as HTMLElement;
    expect(within(parent).getByText('子线程 1')).toBeInTheDocument();
    expect(within(parent).getByText('子 Worker')).toBeInTheDocument();

    const child = document.querySelector('[data-worker-id="worker-child"]') as HTMLElement;
    expect(within(child).getByTestId('worker-lineage')).toHaveTextContent('worker-parent');
    expect(within(child).getByText('随父级停止')).toBeInTheDocument();
    expect(
      within(within(child).getByTestId('worker-lineage')).getByText('worker-parent')
    ).toBeInTheDocument();
    expect(within(child).getByTestId('worker-log')).toHaveTextContent('仅末尾 8000 字符');
    expect(within(child).queryByText(/LOG_HEAD/)).not.toBeInTheDocument();
    expect(within(child).getByTestId('worker-log').querySelector('pre')?.textContent).toMatch(
      /LOG_TAIL$/
    );
  });

  it('opens child thread lineage and sends follow-up through store with duplicate protection', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    sendMessageMock.mockReturnValue(pending);
    getStateMock.mockReturnValue({
      sendMessage: sendMessageMock,
      composerNotice: '已投递并打断'
    });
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
      events: [{ id: 'child-event', kind: 'text', text: '子线程事件' }]
    };

    render(
      <SessionStream
        transcript={makeTranscript({ workers: [parent, child] })}
        loading={false}
        error=""
        onRetry={vi.fn()}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.queryByTestId('child-thread-panel')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看子线程' }));

    const panel = screen.getByTestId('child-thread-panel');
    expect(panel).toHaveTextContent('子线程时间线');
    expect(panel).toHaveTextContent('parent-1');
    expect(panel).toHaveTextContent('Supervised');
    expect(screen.getByRole('button', { name: '收起子线程' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );

    fireEvent.change(screen.getByRole('textbox', { name: '给子线程发送追问或指令' }), {
      target: { value: '继续检查边界' }
    });
    fireEvent.click(screen.getByRole('button', { name: '打断' }));
    fireEvent.click(screen.getByRole('button', { name: '发送追问' }));

    expect(screen.getByRole('button', { name: '发送中…' })).toBeDisabled();
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(sendMessageMock).toHaveBeenCalledWith({
      text: '继续检查边界',
      target: 'child-1',
      mode: 'interrupt'
    });
    fireEvent.click(screen.getByRole('button', { name: '发送中…' }));
    expect(sendMessageMock).toHaveBeenCalledTimes(1);

    finish();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('已投递并打断'));
    fireEvent.click(screen.getByRole('button', { name: '收起子线程' }));
    expect(screen.queryByTestId('child-thread-panel')).not.toBeInTheDocument();
  });

  it('shows waiting-for-approval from an explicit observation kind', () => {
    render(
      <SessionStream
        transcript={makeTranscript({
          workers: [
            {
              id: 'worker-approval',
              agentName: '审批 Worker',
              status: 'running',
              observation: {
                waitingOnHuman: true,
                kind: 'approval',
                reason: '等待批准写入'
              }
            }
          ]
        })}
        loading={false}
        error=""
        onRetry={vi.fn()}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const waiting = screen.getByTestId('worker-waiting');
    expect(waiting).toHaveTextContent('等待审批');
    expect(waiting).toHaveTextContent('等待批准写入');
  });

  it('sorts gates with open first by createdAt and forwards gate resolution', async () => {
    const onResolveGate = vi.fn().mockResolvedValue(undefined);
    render(
      <SessionStream
        transcript={makeTranscript({
          gates: [
            {
              id: 'gate-resolved',
              kind: 'approval',
              status: 'resolved',
              createdAt: '2026-12-16T08:00:00.000Z',
              resolution: '允许',
              resolvedBy: 'alice',
              options: ['允许']
            },
            {
              id: 'gate-open-late',
              kind: 'question',
              status: 'open',
              createdAt: '2026-12-16T11:00:00.000Z',
              question: '晚的问题',
              options: ['继续']
            },
            {
              id: 'gate-open-early',
              kind: 'question',
              status: 'open',
              createdAt: '2026-12-16T09:00:00.000Z',
              question: '早的问题',
              options: ['继续']
            }
          ]
        })}
        loading={false}
        error=""
        onRetry={vi.fn()}
        onResolveGate={onResolveGate}
      />
    );

    const cards = screen.getAllByTestId('gate-card');
    expect(cards.map((card) => card.getAttribute('data-gate-id'))).toEqual([
      'gate-open-early',
      'gate-open-late',
      'gate-resolved'
    ]);
    expect(within(cards[2]).getByText('允许')).toBeInTheDocument();
    expect(within(cards[2]).getByText('由 alice')).toBeInTheDocument();

    fireEvent.click(within(cards[0]).getByRole('button', { name: '继续' }));
    await waitFor(() => expect(onResolveGate).toHaveBeenCalledWith('gate-open-early', '继续'));
  });
});
