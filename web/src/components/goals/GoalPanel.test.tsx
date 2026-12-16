import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GoalCheck, RunGoal } from '../../api/types';
import { ApiError, api } from '../../api/client';
import { useWorkspaceStore } from '../../store/workspaceStore';
import { GoalPanel } from './GoalPanel';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getRunGoal: vi.fn(),
      setRunGoal: vi.fn(),
      pauseRunGoal: vi.fn(),
      clearRunGoal: vi.fn()
    }
  };
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function makeCheck(overrides: Partial<GoalCheck> = {}): GoalCheck {
  return {
    at: '2026-12-16T09:00:00Z',
    met: false,
    source: 'command',
    exitCode: 1,
    summary: '验证命令失败（exit 1）\n测试未通过',
    ...overrides
  };
}

function makeGoal(overrides: Partial<RunGoal> = {}): RunGoal {
  return {
    criteria: '实现完成标准并补齐测试',
    verifyCommand: 'pnpm test',
    maxIterations: 5,
    iterations: 1,
    status: 'active',
    lastCheck: makeCheck(),
    history: [makeCheck({ iteration: 0 })],
    createdAt: '2026-12-16T09:00:00Z',
    updatedAt: '2026-12-16T09:01:00Z',
    ...overrides
  };
}

function resetStore(goal: RunGoal | null = null): void {
  useWorkspaceStore.setState({
    runs: [{ id: 'run-1', objective: 'Goal 测试', goal }],
    selectedRunId: 'run-1',
    transcript: { run: { id: 'run-1', objective: 'Goal 测试', goal } },
    error: ''
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetStore();
  vi.mocked(api.getRunGoal).mockResolvedValue({ runId: 'run-1', goal: null });
  vi.mocked(api.setRunGoal).mockImplementation(async (_runId, body) => ({
    goal: makeGoal({
      criteria: body.criteria,
      verifyCommand: body.verifyCommand || '',
      maxIterations: body.maxIterations ?? 5
    })
  }));
  vi.mocked(api.pauseRunGoal).mockImplementation(async (_runId, paused) => ({
    goal: makeGoal({ status: paused ? 'paused' : 'active' })
  }));
  vi.mocked(api.clearRunGoal).mockResolvedValue({
    goal: makeGoal({ status: 'cleared' })
  });
});

afterEach(() => {
  cleanup();
});

describe('GoalPanel', () => {
  it('无目标时校验必填与迭代范围，提交数字 payload，并在保存中防重复', async () => {
    const pending = deferred<{ goal: RunGoal }>();
    vi.mocked(api.setRunGoal).mockReturnValue(pending.promise);
    render(<GoalPanel runId="run-1" initialGoal={null} />);

    await screen.findByTestId('goal-criteria-input');
    fireEvent.click(screen.getByTestId('goal-save'));
    expect(screen.getByTestId('goal-error')).toHaveTextContent('请填写完成标准');
    expect(api.setRunGoal).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('goal-criteria-input'), {
      target: { value: '  完成目标并验证  ' }
    });
    fireEvent.change(screen.getByTestId('goal-max-iterations'), { target: { value: '21' } });
    fireEvent.click(screen.getByTestId('goal-save'));
    expect(screen.getByTestId('goal-error')).toHaveTextContent('1–20');

    fireEvent.change(screen.getByTestId('goal-max-iterations'), { target: { value: '5.5' } });
    fireEvent.click(screen.getByTestId('goal-save'));
    expect(screen.getByTestId('goal-error')).toHaveTextContent('整数');

    fireEvent.change(screen.getByTestId('goal-verify-input'), {
      target: { value: '  pnpm test  ' }
    });
    fireEvent.change(screen.getByTestId('goal-max-iterations'), { target: { value: '7' } });
    fireEvent.click(screen.getByTestId('goal-save'));

    expect(api.setRunGoal).toHaveBeenCalledTimes(1);
    expect(api.setRunGoal).toHaveBeenCalledWith('run-1', {
      criteria: '完成目标并验证',
      verifyCommand: 'pnpm test',
      maxIterations: 7
    });
    const save = screen.getByTestId('goal-save');
    expect(save).toBeDisabled();
    expect(save).toHaveTextContent('保存中…');
    expect(save).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(save);
    expect(api.setRunGoal).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({
        goal: makeGoal({
          criteria: '完成目标并验证',
          verifyCommand: 'pnpm test',
          maxIterations: 7
        })
      });
    });

    expect(await screen.findByTestId('goal-status')).toHaveTextContent('进行中');
    expect(screen.getByTestId('goal-status')).toHaveAttribute('data-status', 'active');
    expect(screen.getByTestId('goal-iteration')).toHaveTextContent('已自动继续 1 / 7');
    expect(useWorkspaceStore.getState().transcript?.run.goal?.criteria).toBe('完成目标并验证');
  });

  it('编辑时预填当前值，取消不保存，ApiError 失败后保留输入并可重试', async () => {
    const initial = makeGoal();
    vi.mocked(api.getRunGoal).mockResolvedValue({ runId: 'run-1', goal: initial });
    vi.mocked(api.setRunGoal).mockRejectedValueOnce(
      new ApiError(
        'bad_goal_criteria (400)：criteria must not be empty',
        400,
        'bad_goal_criteria',
        { error: 'criteria must not be empty', code: 'bad_goal_criteria' }
      )
    );
    render(<GoalPanel runId="run-1" initialGoal={initial} />);

    fireEvent.click(screen.getByTestId('goal-edit'));
    expect(screen.getByTestId('goal-criteria-input')).toHaveValue(initial.criteria);
    expect(screen.getByTestId('goal-verify-input')).toHaveValue('pnpm test');
    expect(screen.getByTestId('goal-max-iterations')).toHaveValue(5);
    fireEvent.click(screen.getByRole('button', { name: '取消编辑' }));
    expect(screen.queryByTestId('goal-criteria-input')).not.toBeInTheDocument();
    expect(api.setRunGoal).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('goal-edit'));
    fireEvent.change(screen.getByTestId('goal-criteria-input'), {
      target: { value: '失败时保留的草稿' }
    });
    fireEvent.click(screen.getByTestId('goal-save'));

    const alert = await screen.findByTestId('goal-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('完成标准不能为空');
    expect(alert).toHaveTextContent('criteria must not be empty');
    expect(screen.getByTestId('goal-criteria-input')).toHaveValue('失败时保留的草稿');
    expect(screen.getByTestId('goal-save')).toBeEnabled();
  });

  it('按状态展示徽标、终态说明与暂停/继续按钮，并防止重复操作', async () => {
    const active = makeGoal({ status: 'active' });
    vi.mocked(api.getRunGoal).mockResolvedValue({ runId: 'run-1', goal: active });
    const pausePending = deferred<{ goal: RunGoal }>();
    vi.mocked(api.pauseRunGoal).mockReturnValueOnce(pausePending.promise);
    const { rerender } = render(<GoalPanel runId="run-1" initialGoal={active} />);

    expect(screen.getByTestId('goal-status')).toHaveTextContent('进行中');
    expect(screen.getByTestId('goal-status')).toHaveAttribute('data-status', 'active');
    expect(screen.queryByTestId('goal-resume')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('goal-pause'));
    expect(api.pauseRunGoal).toHaveBeenCalledWith('run-1', true);
    const pause = screen.getByTestId('goal-pause');
    expect(pause).toBeDisabled();
    expect(pause).toHaveTextContent('暂停中…');
    fireEvent.click(pause);
    expect(api.pauseRunGoal).toHaveBeenCalledTimes(1);
    await act(async () => {
      pausePending.resolve({ goal: makeGoal({ status: 'paused' }) });
    });

    const resume = await screen.findByTestId('goal-resume');
    expect(screen.getByTestId('goal-status')).toHaveTextContent('已暂停');
    expect(screen.getByText('目标已暂停，不会执行验证或自动继续。')).toBeInTheDocument();
    expect(screen.queryByTestId('goal-pause')).not.toBeInTheDocument();
    vi.mocked(api.pauseRunGoal).mockResolvedValueOnce({
      goal: makeGoal({ status: 'active' })
    });
    fireEvent.click(resume);
    await waitFor(() => expect(api.pauseRunGoal).toHaveBeenLastCalledWith('run-1', false));
    expect(await screen.findByTestId('goal-pause')).toBeInTheDocument();

    for (const [status, label, note] of [
      ['met', '已满足', '目标已满足，不再自动继续。'],
      ['max_reached', '已达上限', '已达到最大自动继续次数，不再自动继续。'],
      ['cleared', '已清除', '目标已清除，历史记录保留供审计。']
    ] as const) {
      const goal = makeGoal({ status });
      vi.mocked(api.getRunGoal).mockResolvedValue({ runId: 'run-1', goal });
      rerender(<GoalPanel key={status} runId="run-1" initialGoal={goal} />);
      const badge = screen.getByTestId('goal-status');
      expect(badge).toHaveTextContent(label);
      expect(badge).toHaveAttribute('data-status', status);
      expect(screen.getByText(note)).toBeInTheDocument();
      expect(screen.queryByTestId('goal-pause')).not.toBeInTheDocument();
      expect(screen.queryByTestId('goal-resume')).not.toBeInTheDocument();
      if (status === 'cleared') expect(screen.queryByTestId('goal-clear')).not.toBeInTheDocument();
      await waitFor(() => expect(screen.getByTestId('goal-refresh')).toBeEnabled());
    }
  });

  it('清除需要二次确认，取消不调用接口，确认中防重复并更新为已清除', async () => {
    const goal = makeGoal();
    vi.mocked(api.getRunGoal).mockResolvedValue({ runId: 'run-1', goal });
    const pending = deferred<{ goal: RunGoal }>();
    vi.mocked(api.clearRunGoal).mockReturnValue(pending.promise);
    render(<GoalPanel runId="run-1" initialGoal={goal} />);

    fireEvent.click(screen.getByTestId('goal-clear'));
    const dialog = screen.getByTestId('goal-clear-modal');
    expect(dialog).toHaveAttribute('role', 'dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByTestId('goal-clear-modal')).not.toBeInTheDocument();
    expect(api.clearRunGoal).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('goal-clear'));
    fireEvent.click(screen.getByTestId('goal-clear-confirm'));
    expect(api.clearRunGoal).toHaveBeenCalledWith('run-1');
    const confirm = screen.getByTestId('goal-clear-confirm');
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent('清除中…');
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(confirm);
    expect(api.clearRunGoal).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ goal: makeGoal({ status: 'cleared' }) });
    });
    expect(screen.queryByTestId('goal-clear-modal')).not.toBeInTheDocument();
    expect(screen.getByTestId('goal-status')).toHaveAttribute('data-status', 'cleared');
    expect(screen.getByRole('status')).toHaveTextContent('目标已清除');
  });

  it('渲染最近检查与最近 5 条历史，长摘要保持文本内容', async () => {
    const lastCheck = makeCheck({
      met: true,
      source: 'coordinator',
      exitCode: null,
      summary: '协调者最终回复包含独立行 GOAL_MET\n长摘要内容 '.repeat(8)
    });
    const history = Array.from({ length: 7 }, (_, index) =>
      makeCheck({
        iteration: index,
        met: index === 6,
        source: index % 2 ? 'coordinator' : 'command',
        exitCode: index % 2 ? null : index,
        summary: `历史摘要 ${index}`
      })
    );
    const goal = makeGoal({ status: 'met', lastCheck, history });
    vi.mocked(api.getRunGoal).mockResolvedValue({ runId: 'run-1', goal });
    render(<GoalPanel runId="run-1" initialGoal={goal} />);
    await waitFor(() => expect(screen.getByTestId('goal-refresh')).toBeEnabled());

    const last = screen.getByTestId('goal-last-check');
    expect(last).toHaveTextContent('已满足');
    expect(last).toHaveTextContent('协调者标记');
    expect(last).toHaveTextContent('exitCode：—');
    expect(last).toHaveTextContent('协调者最终回复包含独立行 GOAL_MET');

    const historyNode = screen.getByTestId('goal-history');
    expect(historyNode).toHaveTextContent('历史摘要 6');
    expect(historyNode).toHaveTextContent('历史摘要 2');
    expect(historyNode).not.toHaveTextContent('历史摘要 1');
    expect(within(historyNode).getAllByRole('listitem')).toHaveLength(5);
  });

  it('刷新重新拉取目标，编辑与草稿期间不被轮询数据覆盖', async () => {
    const active = makeGoal();
    const met = makeGoal({ status: 'met', iterations: 2 });
    vi.mocked(api.getRunGoal)
      .mockResolvedValueOnce({ runId: 'run-1', goal: active })
      .mockResolvedValueOnce({ runId: 'run-1', goal: met });
    const { rerender } = render(<GoalPanel runId="run-1" initialGoal={null} />);

    expect(await screen.findByTestId('goal-status')).toHaveTextContent('进行中');
    fireEvent.click(screen.getByTestId('goal-edit'));
    fireEvent.change(screen.getByTestId('goal-criteria-input'), {
      target: { value: '正在编辑的草稿' }
    });
    rerender(
      <GoalPanel
        runId="run-1"
        initialGoal={makeGoal({ criteria: '轮询更新', updatedAt: '2026-12-16T10:00:00Z' })}
      />
    );
    expect(screen.getByTestId('goal-criteria-input')).toHaveValue('正在编辑的草稿');

    fireEvent.click(screen.getByRole('button', { name: '取消编辑' }));
    fireEvent.click(screen.getByTestId('goal-refresh'));
    await waitFor(() => expect(api.getRunGoal).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId('goal-status')).toHaveAttribute('data-status', 'met')
    );
    expect(screen.getByTestId('goal-status')).toHaveTextContent('已满足');
  });
});
