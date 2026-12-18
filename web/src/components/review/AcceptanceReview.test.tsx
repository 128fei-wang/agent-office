import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Dispatch, Task, Transcript } from '../../api/types';
import { AcceptanceReview, type AcceptanceReviewProps } from './AcceptanceReview';

afterEach(() => {
  cleanup();
});

function makeTask(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    title: `任务 ${id}`,
    status: 'review',
    ...overrides
  };
}

function makeDispatch(id: string, overrides: Partial<Dispatch> = {}): Dispatch {
  return {
    id,
    taskId: 'task-1',
    status: 'completed',
    agentName: `Worker ${id}`,
    branch: `feature/${id}`,
    diffStat: '2 files changed, 12 insertions(+), 3 deletions(-)',
    tests: 'PASS unit\nPASS integration',
    startedAt: '2026-12-18T09:00:00Z',
    endedAt: '2026-12-18T09:02:05Z',
    ...overrides
  };
}

function makeTranscript(tasks: Task[], dispatches: Dispatch[]): Transcript {
  return {
    run: { id: 'run-1', workspaceName: 'Agent Office' },
    tasks,
    dispatches,
    messages: []
  };
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderReview(
  transcript: Transcript,
  overrides: Partial<AcceptanceReviewProps> = {}
): { rerender: ReturnType<typeof render>['rerender']; onAccept: ReturnType<typeof vi.fn> } {
  const onAccept = vi.fn().mockResolvedValue(undefined);
  const view = render(
    <AcceptanceReview transcript={transcript} onAccept={onAccept} {...overrides} />
  );
  return { rerender: view.rerender, onAccept };
}

describe('AcceptanceReview', () => {
  it('没有待验收任务时展示空态', () => {
    renderReview(makeTranscript([], []));

    expect(screen.getByRole('heading', { name: '待验收' })).toBeInTheDocument();
    expect(screen.getByTestId('acceptance-count')).toHaveTextContent('0');
    expect(screen.getByTestId('acceptance-empty')).toHaveAttribute('role', 'status');
    expect(screen.getByTestId('acceptance-empty')).toHaveTextContent('暂无待验收任务');
  });

  it('展示多项待验收任务、关键元数据与审阅意见数量', () => {
    const older = makeTask('older', { title: '旧任务' });
    const newer = makeTask('newer', { title: '新任务' });
    const transcript: Transcript = {
      run: { id: 'run-1', workspaceName: 'Agent Office' },
      tasks: [older, newer],
      dispatches: [
        makeDispatch('d-older', {
          taskId: 'older',
          agentName: 'Worker Old',
          endedAt: '2026-12-18T09:00:00Z'
        }),
        makeDispatch('d-newer', {
          taskId: 'newer',
          agentName: 'Worker New',
          branch: 'feature/newer',
          diffStat: '3 files changed, +8 -2',
          tests: 'PASS unit\nPASS e2e',
          endedAt: '2026-12-18T11:00:00Z'
        })
      ],
      messages: [
        { id: 'm-1', taskId: 'newer', type: 'review', body: '请检查边界' },
        { id: 'm-2', taskId: 'other', type: 'review', body: '无关任务' }
      ]
    };

    renderReview(transcript);

    expect(screen.getByTestId('acceptance-count')).toHaveTextContent('2');
    const cards = screen.getAllByTestId(/^acceptance-item-/);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveAttribute('data-testid', 'acceptance-item-newer');
    expect(cards[0]).toHaveTextContent('新任务');
    expect(cards[0]).toHaveTextContent('Worker New');
    expect(cards[0]).toHaveTextContent('Agent Office');
    expect(cards[0]).toHaveTextContent('feature/newer');
    expect(cards[0]).toHaveTextContent('3 files changed, +8 -2');
    expect(cards[0]).toHaveTextContent('3 个文件');
    expect(cards[0]).toHaveTextContent('+8');
    expect(cards[0]).toHaveTextContent('-2');
    expect(cards[0]).toHaveTextContent('PASS e2e');
    expect(cards[0]).toHaveTextContent('审阅意见 1');
    expect(cards[1]).toHaveTextContent('旧任务');
    expect(cards[1]).not.toHaveTextContent('审阅意见');
  });

  it('点击验收后立即显示处理中并禁用，处理完成前不重复调用', async () => {
    const pending = deferred<void>();
    const onAccept = vi.fn().mockReturnValue(pending.promise);
    const transcript = makeTranscript([makeTask('task-1')], [makeDispatch('d-1')]);
    renderReview(transcript, { onAccept });

    const card = screen.getByTestId('acceptance-item-task-1');
    const accept = within(card).getByRole('button', { name: '验收' });
    expect(accept).toHaveAttribute('type', 'button');
    fireEvent.click(accept);

    const busy = within(card).getByRole('button', { name: '处理中…' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('acceptance-review')).toHaveAttribute('aria-busy', 'true');
    await waitFor(() => {
      expect(onAccept).toHaveBeenCalledTimes(1);
      expect(onAccept).toHaveBeenCalledWith('task-1', 'd-1');
    });
    fireEvent.click(busy);
    expect(onAccept).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve();
    });
    await waitFor(() => {
      const restored = within(card).getByRole('button', { name: '验收' });
      expect(restored).not.toBeDisabled();
    });
  });

  it('成功后展示已合入分支与短哈希，并从待验收列表移除该任务', () => {
    const transcript = makeTranscript([makeTask('task-1')], [makeDispatch('d-1')]);
    const { rerender, onAccept } = renderReview(transcript);

    rerender(
      <AcceptanceReview
        transcript={transcript}
        onAccept={onAccept}
        lastResult={{
          ok: true,
          taskId: 'task-1',
          dispatchId: 'd-1',
          mergedToBase: true,
          mergeCommit: 'abcdef1234567890',
          baseMerge: {
            ok: true,
            branch: 'dev',
            mergeCommit: 'abcdef1234567890'
          }
        }}
      />
    );

    const result = screen.getByTestId('acceptance-result');
    expect(result).toHaveAttribute('role', 'status');
    expect(result).toHaveTextContent('已合入');
    expect(result).toHaveTextContent('已验收并合入 dev（commit abcdef1）');
    expect(screen.queryByTestId('acceptance-item-task-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('acceptance-empty')).toHaveTextContent('暂无待验收任务');
  });

  it('成功但未合入时以 alert 展示中文冲突原因、建议与重新验收操作', async () => {
    const transcript = makeTranscript([makeTask('task-1')], [makeDispatch('d-1')]);
    const onAccept = vi.fn().mockResolvedValue(undefined);
    render(
      <AcceptanceReview
        transcript={transcript}
        onAccept={onAccept}
        lastResult={{
          ok: true,
          taskId: 'task-1',
          dispatchId: 'd-1',
          mergedToBase: false,
          baseMerge: {
            ok: false,
            code: 'merge_conflict',
            branch: 'main',
            error: 'run cannot be merged cleanly'
          }
        }}
      />
    );

    const result = screen.getByTestId('acceptance-result');
    expect(result).toHaveAttribute('role', 'alert');
    expect(result).toHaveTextContent('未合入');
    expect(result).toHaveTextContent('已验收，但未合入');
    expect(result).toHaveTextContent('原因：无法干净合入/有冲突');
    expect(result).toHaveTextContent('建议：请手动解决冲突后重试，或切换到合适分支。');
    expect(result).toHaveTextContent('merge_conflict');
    expect(result).toHaveTextContent('run cannot be merged cleanly');

    fireEvent.click(within(result).getByRole('button', { name: '重新验收' }));
    expect(onAccept).toHaveBeenCalledWith('task-1', 'd-1');
    await waitFor(() => {
      expect(within(result).getByRole('button', { name: '重新验收' })).not.toBeDisabled();
    });
  });

  it('失败时展示中文错误，点击重试立即进入处理中且再次调用 onAccept', async () => {
    const pending = deferred<void>();
    const onAccept = vi.fn().mockReturnValue(pending.promise);
    const transcript = makeTranscript([makeTask('task-1')], [makeDispatch('d-1')]);
    renderReview(transcript, {
      onAccept,
      error: 'gate_open (409)：task has an open gate'
    });

    const result = screen.getByTestId('acceptance-result');
    expect(result).toHaveAttribute('role', 'alert');
    expect(result).toHaveTextContent('验收失败');
    expect(result).toHaveTextContent('任务仍有未处理的审批，请先完成审批后再验收');
    expect(result).toHaveTextContent('gate_open');
    expect(result).toHaveTextContent('task has an open gate');

    fireEvent.click(within(result).getByRole('button', { name: '重试' }));
    const retryBusy = within(result).getByRole('button', { name: '处理中…' });
    expect(retryBusy).toBeDisabled();
    expect(retryBusy).toHaveAttribute('aria-busy', 'true');
    await waitFor(() => {
      expect(onAccept).toHaveBeenCalledTimes(1);
      expect(onAccept).toHaveBeenCalledWith('task-1', 'd-1');
    });
    fireEvent.click(retryBusy);
    expect(onAccept).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve();
    });
  });

  it('onAccept 拒绝时本地展示可读错误，重试成功后清除错误并恢复操作', async () => {
    const onAccept = vi
      .fn()
      .mockRejectedValueOnce(new Error('network timeout'))
      .mockResolvedValueOnce(undefined);
    const transcript = makeTranscript([makeTask('task-1')], [makeDispatch('d-1')]);
    renderReview(transcript, { onAccept });

    const card = screen.getByTestId('acceptance-item-task-1');
    fireEvent.click(within(card).getByRole('button', { name: '验收' }));

    const result = await screen.findByTestId('acceptance-result');
    expect(result).toHaveAttribute('role', 'alert');
    expect(result).toHaveTextContent('验收失败：network timeout');
    const retry = within(result).getByRole('button', { name: '重试' });
    fireEvent.click(retry);
    await waitFor(() => {
      expect(onAccept).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId('acceptance-result')).not.toBeInTheDocument();
      expect(within(card).getByRole('button', { name: '验收' })).not.toBeDisabled();
    });
  });

  it('展开与收起详情时可查看任务 ID、Worker ID、完整改动与测试信息', () => {
    const transcript = makeTranscript(
      [makeTask('task-1', { title: '审阅详情任务' })],
      [
        makeDispatch('d-1', {
          branch: 'feature/detail',
          diffStat: '1 file changed, +3 -1',
          tests: '第一行测试\n最终通过'
        })
      ]
    );
    renderReview(transcript);

    const toggle = screen.getByRole('button', { name: '展开详情' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('acceptance-details-task-1')).not.toBeInTheDocument();

    fireEvent.click(toggle);
    const details = screen.getByTestId('acceptance-details-task-1');
    expect(details).toHaveTextContent('task-1');
    expect(details).toHaveTextContent('d-1');
    expect(details).toHaveTextContent('1 file changed, +3 -1');
    expect(details).toHaveTextContent('第一行测试');
    expect(details).toHaveTextContent('最终通过');
    expect(screen.getByRole('button', { name: '收起详情' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );

    fireEvent.click(screen.getByRole('button', { name: '收起详情' }));
    expect(screen.queryByTestId('acceptance-details-task-1')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '展开详情' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
  });

  it('多候选存在分歧时可切换验收对象，并按选择传入查看改动与验收回调', async () => {
    const onAccept = vi.fn().mockResolvedValue(undefined);
    const onOpenDiff = vi.fn();
    const transcript = makeTranscript(
      [makeTask('task-1')],
      [
        makeDispatch('d-a', {
          taskId: 'task-1',
          agentName: 'Worker A',
          branch: 'feature/a',
          diffStat: '1 file changed, +3 -1',
          tests: 'PASS',
          endedAt: '2026-12-18T09:00:00Z'
        }),
        makeDispatch('d-b', {
          taskId: 'task-1',
          agentName: 'Worker B',
          branch: 'feature/b',
          diffStat: '2 files changed, +5 -0',
          tests: 'PASS',
          endedAt: '2026-12-18T10:00:00Z'
        })
      ]
    );
    renderReview(transcript, { onAccept, onOpenDiff });

    const card = screen.getByTestId('acceptance-item-task-1');
    expect(card).toHaveTextContent('2 个候选有分歧');
    expect(card).toHaveTextContent('候选在分支、改动上存在分歧');
    expect(card).toHaveTextContent('Worker B');

    fireEvent.click(within(card).getByRole('radio', { name: /Worker A/ }));
    expect(card).toHaveTextContent('Worker A');
    expect(card).toHaveTextContent('feature/a');
    expect(card).toHaveTextContent('+3');

    fireEvent.click(within(card).getByRole('button', { name: '查看改动' }));
    expect(onOpenDiff).toHaveBeenCalledWith('task-1', 'd-a');

    fireEvent.click(within(card).getByRole('button', { name: '验收' }));
    expect(onAccept).toHaveBeenCalledWith('task-1', 'd-a');
    await waitFor(() => {
      expect(within(card).getByRole('button', { name: '验收' })).not.toBeDisabled();
    });
  });
});
