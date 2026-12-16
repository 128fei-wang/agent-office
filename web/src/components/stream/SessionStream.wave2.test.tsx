import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transcript, Worker } from '../../api/types';
import { SessionStream } from './SessionStream';

const { retryDispatchMock, getRunHistoryMock, getStateMock } = vi.hoisted(() => ({
  retryDispatchMock: vi.fn(),
  getRunHistoryMock: vi.fn(),
  getStateMock: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: {
    retryDispatch: retryDispatchMock,
    getRunHistory: getRunHistoryMock
  }
}));

vi.mock('../../store/workspaceStore', () => ({
  useWorkspaceStore: {
    getState: getStateMock
  }
}));

function makeTranscript(overrides: Partial<Transcript> = {}): Transcript {
  return {
    run: { id: 'run-1', status: 'running', coordinatorAgent: '协调者' },
    ...overrides
  };
}

function renderStream(transcript: Transcript) {
  return render(
    <SessionStream
      transcript={transcript}
      loading={false}
      error=""
      onRetry={vi.fn()}
      onResolveGate={vi.fn().mockResolvedValue(undefined)}
    />
  );
}

describe('SessionStream Wave 2 entry points', () => {
  const refreshTranscript = vi.fn();

  beforeEach(() => {
    retryDispatchMock.mockReset();
    getRunHistoryMock.mockReset();
    getStateMock.mockReset();
    refreshTranscript.mockReset().mockResolvedValue(undefined);
    getStateMock.mockReturnValue({
      providers: [
        { id: 'openai', name: 'OpenAI', models: ['gpt-5', 'gpt-5.1'] },
        { id: 'anthropic', name: 'Anthropic', models: ['claude-sonnet-4'] }
      ],
      refreshTranscript
    });
  });

  it('显示省略历史入口，打开 HistoryModal 使用省略 Handoff 过滤并在 Escape 后归还焦点', async () => {
    getRunHistoryMock.mockResolvedValueOnce({
      records: [
        {
          recordId: 'rec-1',
          kind: 'worker',
          label: '被省略的记录',
          offset: 0,
          chars: 24,
          text: '上下文过长时被省略的原始记录'
        }
      ],
      total: 1,
      cursor: 0,
      nextCursor: null,
      handoff: {
        id: 'handoff-old',
        reason: 'retry',
        summary: '被截断的 Handoff',
        truncated: true,
        omitted: { truncated: true, count: 1 }
      }
    });
    renderStream(
      makeTranscript({
        handoffs: [
          {
            id: 'handoff-old',
            reason: 'retry',
            truncated: true,
            omitted: { truncated: true, count: 1 }
          },
          { id: 'handoff-new', reason: 'followup', truncated: false }
        ]
      })
    );

    expect(screen.getByTestId('stream-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('history-omitted-chip')).toHaveTextContent('含省略历史');
    const openButton = screen.getByTestId('open-history');
    expect(openButton).toHaveAccessibleName('打开历史回读与全文检索');

    fireEvent.click(openButton);
    await waitFor(() => {
      expect(getRunHistoryMock).toHaveBeenCalledWith('run-1', {
        handoffId: 'handoff-old',
        cursor: 0,
        limit: 8,
        maxChars: 1600
      });
    });
    expect(await screen.findByText('上下文过长时被省略的原始记录')).toBeInTheDocument();
    expect(screen.getByTestId('history-handoff')).toHaveTextContent('被截断的 Handoff');

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '历史回读与检索' })).not.toBeInTheDocument();
      expect(openButton).toHaveFocus();
    });
  });

  it('按旧版条件只给非 active 且任务未阻塞的 Worker/dispatch 显示重试按钮，并使用 store providers', () => {
    const workers: Worker[] = [
      { id: 'worker-running', agentName: '运行中', status: 'running', taskId: 'task-active' },
      { id: 'worker-failed', agentName: '失败 Worker', status: 'failed', taskId: 'task-active' },
      {
        id: 'worker-done-task',
        agentName: '完成 Worker',
        status: 'completed',
        taskId: 'task-done'
      },
      { id: 'dispatch-failed', agentName: '仅 dispatch', status: 'failed' }
    ];
    renderStream(
      makeTranscript({
        tasks: [
          { id: 'task-active', title: '正在执行的任务', status: 'pending' },
          { id: 'task-done', title: '已完成任务', status: 'done' }
        ],
        workers
      })
    );

    const retryButtons = screen.getAllByTestId('retry-dispatch-button');
    expect(retryButtons).toHaveLength(2);
    const runningCard = document.querySelector('[data-worker-id="worker-running"]') as HTMLElement;
    const failedCard = document.querySelector('[data-worker-id="worker-failed"]') as HTMLElement;
    const doneCard = document.querySelector('[data-worker-id="worker-done-task"]') as HTMLElement;
    const dispatchCard = document.querySelector(
      '[data-worker-id="dispatch-failed"]'
    ) as HTMLElement;
    expect(within(runningCard).queryByTestId('retry-dispatch-button')).not.toBeInTheDocument();
    expect(within(doneCard).queryByTestId('retry-dispatch-button')).not.toBeInTheDocument();

    const failedRetry = within(failedCard).getByRole('button', {
      name: '重试或更换模型：失败 Worker（worker-failed）'
    });
    expect(failedRetry).toHaveTextContent('重试 / 换模型…');
    expect(
      within(dispatchCard).getByRole('button', {
        name: '重试或更换模型：仅 dispatch（dispatch-failed）'
      })
    ).toBeInTheDocument();

    fireEvent.click(failedRetry);
    const dialog = screen.getByRole('dialog', { name: '重试 / 更换模型' });
    expect(within(dialog).getByText('正在执行的任务')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Provider')).toHaveFocus();
    expect(within(dialog).getByRole('option', { name: 'OpenAI · openai' })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: '关闭重试弹窗' }));
    expect(screen.queryByRole('dialog', { name: '重试 / 更换模型' })).not.toBeInTheDocument();
    expect(failedRetry).toHaveFocus();
  });

  it('重试成功后关闭弹窗、展示新 dispatch 状态与路由，并异步刷新 transcript', async () => {
    retryDispatchMock.mockResolvedValueOnce({
      dispatch: {
        id: 'dispatch-new',
        status: 'starting',
        providerId: 'openai',
        model: 'gpt-5.1',
        effort: 'high'
      }
    });
    renderStream(
      makeTranscript({
        tasks: [{ id: 'task-1', title: '修复队列', status: 'pending' }],
        workers: [
          {
            id: 'dispatch-1',
            taskId: 'task-1',
            agentName: 'codex',
            status: 'failed',
            providerId: 'anthropic',
            model: 'claude-sonnet-4'
          }
        ]
      })
    );

    const retryButton = screen.getByTestId('retry-dispatch-button');
    fireEvent.click(retryButton);
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'gpt-5.1' } });
    fireEvent.change(screen.getByLabelText('新指令（可选）'), {
      target: { value: '继续修复队列边界' }
    });
    fireEvent.click(screen.getByRole('button', { name: '重试并迁移上下文' }));

    await waitFor(() => {
      expect(retryDispatchMock).toHaveBeenCalledWith('dispatch-1', {
        model: 'gpt-5.1',
        newInstruction: '继续修复队列边界'
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '重试 / 更换模型' })).not.toBeInTheDocument();
    });
    const notice = screen.getByTestId('retry-success-notice');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent('重试已启动');
    expect(notice).toHaveTextContent('dispatch-new');
    expect(notice).toHaveTextContent('启动中');
    expect(notice).toHaveTextContent('openai / gpt-5.1 / high');
    expect(refreshTranscript).toHaveBeenCalledWith(true);
    expect(retryButton).toHaveFocus();
  });

  it('重试遇到 409 时弹窗保持打开并展示错误，不伪造成功通知或刷新', async () => {
    retryDispatchMock.mockRejectedValueOnce(
      Object.assign(new Error('circuit_broken (409)：retry chain is circuit broken'), {
        status: 409,
        code: 'circuit_broken'
      })
    );
    renderStream(
      makeTranscript({
        tasks: [{ id: 'task-1', title: '修复队列', status: 'pending' }],
        workers: [{ id: 'dispatch-1', taskId: 'task-1', agentName: 'codex', status: 'failed' }]
      })
    );

    fireEvent.click(screen.getByTestId('retry-dispatch-button'));
    fireEvent.click(screen.getByRole('button', { name: '重试并迁移上下文' }));
    await waitFor(() => {
      expect(screen.getByTestId('retry-error')).toHaveTextContent('circuit_broken (409)');
    });
    expect(screen.getByRole('dialog', { name: '重试 / 更换模型' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重试提交' })).toBeEnabled();
    expect(screen.queryByTestId('retry-success-notice')).not.toBeInTheDocument();
    expect(refreshTranscript).not.toHaveBeenCalled();
  });

  it('即使没有顶层 handoffs，也可从 Worker 的 handoffId 打开历史回读', async () => {
    getRunHistoryMock.mockResolvedValueOnce({
      records: [
        { recordId: 'rec-1', kind: 'worker', label: '记录', offset: 0, chars: 2, text: '记录' }
      ],
      total: 1,
      cursor: 0,
      nextCursor: null
    });
    renderStream(
      makeTranscript({
        workers: [
          {
            id: 'worker-1',
            agentName: 'codex',
            status: 'completed',
            handoffId: 'handoff-worker-1',
            handoffReason: 'retry'
          }
        ]
      })
    );

    expect(screen.queryByTestId('history-omitted-chip')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('open-history'));
    await waitFor(() => {
      expect(getRunHistoryMock).toHaveBeenCalledWith('run-1', {
        handoffId: 'handoff-worker-1',
        cursor: 0,
        limit: 8,
        maxChars: 1600
      });
    });
  });
});
