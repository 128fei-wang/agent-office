import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CheckpointsResponse,
  RestoreCheckpointResponse,
  RunCheckpoint
} from '../../api/types';
import { ApiError, api } from '../../api/client';
import { useWorkspaceStore } from '../../store/workspaceStore';
import { CheckpointsPanel } from './CheckpointsPanel';

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      getTranscript: vi.fn(),
      listCheckpoints: vi.fn(),
      createCheckpoint: vi.fn(),
      restoreCheckpoint: vi.fn(),
      deleteCheckpoint: vi.fn()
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

function makeCheckpoint(overrides: Partial<RunCheckpoint> = {}): RunCheckpoint {
  return {
    id: 'cp-111111111111',
    runId: 'run-1',
    label: '合入前基线',
    kind: 'manual',
    createdAt: '2026-12-16T09:00:00Z',
    head: '1111111111111111111111111111111111111111',
    commit: 'abcdef1234567890abcdef1234567890abcdef12',
    branch: 'feature/checkpoints',
    fileCount: 3,
    restoredAt: '',
    ...overrides
  };
}

function listResponse(checkpoints: RunCheckpoint[]): CheckpointsResponse {
  return {
    runId: 'run-1',
    checkpoints,
    limits: { max: 30, labelMax: 120 }
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceStore.setState({
    runs: [{ id: 'run-1', objective: 'Checkpoint 测试' }],
    selectedRunId: 'run-1',
    transcript: { run: { id: 'run-1', objective: 'Checkpoint 测试' } },
    loadingTranscript: false,
    error: ''
  });
  vi.mocked(api.getTranscript).mockResolvedValue({
    run: { id: 'run-1', objective: 'Checkpoint 测试' }
  });
  vi.mocked(api.listCheckpoints).mockResolvedValue(listResponse([]));
  vi.mocked(api.createCheckpoint).mockResolvedValue({
    checkpoint: makeCheckpoint()
  });
  vi.mocked(api.restoreCheckpoint).mockResolvedValue({
    restored: makeCheckpoint({ restoredAt: '2026-12-16T10:00:00Z' }),
    safetyCheckpoint: makeCheckpoint({
      id: 'cp-safety',
      label: '恢复前自动保存',
      kind: 'safety',
      commit: '9999999999999999999999999999999999999999'
    }),
    head: '1111111111111111111111111111111111111111'
  });
  vi.mocked(api.deleteCheckpoint).mockResolvedValue({ deleted: true });
});

afterEach(() => {
  cleanup();
});

describe('CheckpointsPanel', () => {
  it('列表支持空态、完整元信息、刷新与重复标签的独立操作', async () => {
    vi.mocked(api.listCheckpoints)
      .mockResolvedValueOnce(listResponse([]))
      .mockResolvedValueOnce(
        listResponse([
          makeCheckpoint(),
          makeCheckpoint({
            id: 'cp-safety',
            label: '恢复前自动保存',
            kind: 'safety',
            commit: '2222222222222222222222222222222222222222',
            branch: '',
            fileCount: 0,
            restoredAt: '2026-12-16T10:30:00Z'
          })
        ])
      );
    render(<CheckpointsPanel runId="run-1" />);

    expect(await screen.findByTestId('checkpoints-empty')).toHaveTextContent('尚无检查点');
    fireEvent.click(screen.getByTestId('checkpoints-refresh'));
    await waitFor(() => expect(api.listCheckpoints).toHaveBeenCalledTimes(2));
    expect(await screen.findAllByTestId('checkpoint-item')).toHaveLength(2);

    const items = screen.getAllByTestId('checkpoint-item');
    const manual = items[0];
    expect(manual).toHaveTextContent('合入前基线');
    expect(manual).toHaveTextContent('手动');
    expect(manual).toHaveTextContent('3 个');
    expect(manual).toHaveTextContent('feature/checkpoints');
    expect(within(manual).getByText('abcdef1')).toHaveAttribute(
      'title',
      'abcdef1234567890abcdef1234567890abcdef12'
    );
    expect(manual.querySelector('time')).toHaveAttribute('dateTime', '2026-12-16T09:00:00Z');
    expect(within(manual).getByTestId('checkpoint-restore')).toBeInTheDocument();
    expect(within(manual).getByTestId('checkpoint-delete')).toBeInTheDocument();

    const safety = items[1];
    expect(safety).toHaveTextContent('自动保存');
    expect(safety).toHaveTextContent('detached HEAD');
    expect(safety).toHaveTextContent('0 个');
    expect(safety).toHaveTextContent('最近恢复于');
    expect(within(safety).getByText('2222222')).toHaveAttribute(
      'title',
      '2222222222222222222222222222222222222222'
    );
  });

  it('创建时 trim 标签、立即进入 busy 防重复、成功后清空输入并刷新列表', async () => {
    const created = makeCheckpoint({ id: 'cp-created', label: '合入前基线' });
    const pending = deferred<{ checkpoint: RunCheckpoint }>();
    vi.mocked(api.createCheckpoint).mockReturnValue(pending.promise);
    vi.mocked(api.listCheckpoints)
      .mockResolvedValueOnce(listResponse([]))
      .mockResolvedValueOnce(listResponse([created]));
    render(<CheckpointsPanel runId="run-1" />);
    await screen.findByTestId('checkpoints-empty');

    const input = screen.getByTestId('checkpoint-label-input');
    fireEvent.change(input, { target: { value: '  合入前基线  ' } });
    fireEvent.click(screen.getByTestId('checkpoint-create'));

    expect(api.createCheckpoint).toHaveBeenCalledWith('run-1', '合入前基线');
    const button = screen.getByTestId('checkpoint-create');
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('创建中…');
    expect(button).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(button);
    expect(api.createCheckpoint).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ checkpoint: created });
    });
    await waitFor(() => expect(input).toHaveValue(''));
    expect(await screen.findByTestId('checkpoint-notice')).toHaveTextContent('已创建检查点');
    expect(screen.getByTestId('checkpoint-notice')).toHaveAttribute('role', 'status');
    await waitFor(() => expect(api.listCheckpoints).toHaveBeenCalledTimes(2));
  });

  it('创建失败展示 ApiError 中文与服务端消息，保留标签并恢复可重试', async () => {
    vi.mocked(api.createCheckpoint).mockRejectedValue(
      new ApiError('run_busy (409)：run has active workers or coordinator', 409, 'run_busy', {
        error: 'run has active workers or coordinator',
        code: 'run_busy'
      })
    );
    render(<CheckpointsPanel runId="run-1" />);
    await screen.findByTestId('checkpoints-empty');

    const input = screen.getByTestId('checkpoint-label-input');
    fireEvent.change(input, { target: { value: '失败保留' } });
    fireEvent.click(screen.getByTestId('checkpoint-create'));

    const alert = await screen.findByTestId('checkpoint-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('当前运行仍有活动 Worker 或协调者');
    expect(alert).toHaveTextContent('run has active workers or coordinator');
    expect(input).toHaveValue('失败保留');
    expect(screen.getByTestId('checkpoint-create')).toBeEnabled();
  });

  it('恢复取消不发请求；确认后防重复并展示安全检查点结果、刷新列表与 transcript', async () => {
    const checkpoint = makeCheckpoint();
    const restored: RestoreCheckpointResponse = {
      restored: { ...checkpoint, restoredAt: '2026-12-16T10:00:00Z' },
      safetyCheckpoint: makeCheckpoint({
        id: 'cp-safety',
        label: '恢复前自动保存',
        kind: 'safety'
      }),
      head: checkpoint.head
    };
    vi.mocked(api.listCheckpoints)
      .mockResolvedValueOnce(listResponse([checkpoint]))
      .mockResolvedValueOnce(listResponse([restored.safetyCheckpoint!, restored.restored]));
    const pending = deferred<RestoreCheckpointResponse>();
    vi.mocked(api.restoreCheckpoint).mockReturnValue(pending.promise);
    render(<CheckpointsPanel runId="run-1" />);
    const item = await screen.findByTestId('checkpoint-item');

    fireEvent.click(within(item).getByTestId('checkpoint-restore'));
    let dialog = screen.getByTestId('checkpoint-confirm-modal');
    expect(dialog).toHaveTextContent('恢复后当前改动会先自动保存为安全检查点');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(screen.queryByTestId('checkpoint-confirm-modal')).not.toBeInTheDocument();
    expect(api.restoreCheckpoint).not.toHaveBeenCalled();

    fireEvent.click(within(item).getByTestId('checkpoint-restore'));
    dialog = screen.getByTestId('checkpoint-confirm-modal');
    fireEvent.click(within(dialog).getByTestId('checkpoint-restore-confirm'));
    expect(api.restoreCheckpoint).toHaveBeenCalledWith('run-1', checkpoint.id);
    const confirm = screen.getByTestId('checkpoint-restore-confirm');
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent('恢复中…');
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(confirm);
    expect(api.restoreCheckpoint).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve(restored);
    });
    expect(screen.queryByTestId('checkpoint-confirm-modal')).not.toBeInTheDocument();
    const notice = await screen.findByTestId('checkpoint-notice');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent('已恢复到「合入前基线」');
    expect(notice).toHaveTextContent('已生成安全检查点「恢复前自动保存」');
    await waitFor(() => expect(api.getTranscript).toHaveBeenCalledWith('run-1'));
    await waitFor(() => expect(api.listCheckpoints).toHaveBeenCalledTimes(2));
    expect(screen.getAllByTestId('checkpoint-item')).toHaveLength(2);
  });

  it('恢复无差异时明确提示未生成安全检查点', async () => {
    const checkpoint = makeCheckpoint();
    vi.mocked(api.listCheckpoints).mockResolvedValue(listResponse([checkpoint]));
    vi.mocked(api.restoreCheckpoint).mockResolvedValue({
      restored: { ...checkpoint, restoredAt: '2026-12-16T10:00:00Z' },
      safetyCheckpoint: null,
      head: checkpoint.head
    });
    render(<CheckpointsPanel runId="run-1" />);
    const item = await screen.findByTestId('checkpoint-item');
    fireEvent.click(within(item).getByTestId('checkpoint-restore'));
    fireEvent.click(screen.getByTestId('checkpoint-restore-confirm'));

    const notice = await screen.findByTestId('checkpoint-notice');
    expect(notice).toHaveTextContent('未生成安全检查点（当前内容一致）');
  });

  it('恢复失败按错误码展示中文说明与服务端消息，保留列表和确认弹窗', async () => {
    const checkpoint = makeCheckpoint();
    vi.mocked(api.listCheckpoints).mockResolvedValue(listResponse([checkpoint]));
    vi.mocked(api.restoreCheckpoint).mockRejectedValue(
      new ApiError('run_busy (409)：run has active workers or coordinator', 409, 'run_busy', {
        error: 'run has active workers or coordinator',
        code: 'run_busy'
      })
    );
    render(<CheckpointsPanel runId="run-1" />);
    const item = await screen.findByTestId('checkpoint-item');
    fireEvent.click(within(item).getByTestId('checkpoint-restore'));
    fireEvent.click(screen.getByTestId('checkpoint-restore-confirm'));

    const dialog = screen.getByTestId('checkpoint-confirm-modal');
    const alert = await within(dialog).findByTestId('checkpoint-error');
    expect(alert).toHaveTextContent('当前运行仍有活动 Worker 或协调者');
    expect(alert).toHaveTextContent('run has active workers or coordinator');
    expect(screen.getByTestId('checkpoint-item')).toHaveTextContent('合入前基线');
    expect(screen.getByTestId('checkpoint-restore-confirm')).toBeEnabled();
  });

  it('删除取消不调用接口；确认时分别展示 busy 防重并在成功后移除条目', async () => {
    const checkpoint = makeCheckpoint();
    vi.mocked(api.listCheckpoints)
      .mockResolvedValueOnce(listResponse([checkpoint]))
      .mockResolvedValueOnce(listResponse([]));
    const pending = deferred<{ deleted: boolean }>();
    vi.mocked(api.deleteCheckpoint).mockReturnValue(pending.promise);
    render(<CheckpointsPanel runId="run-1" />);
    const item = await screen.findByTestId('checkpoint-item');

    fireEvent.click(within(item).getByTestId('checkpoint-delete'));
    let dialog = screen.getByTestId('checkpoint-confirm-modal');
    expect(dialog).toHaveTextContent('删除后将移除该检查点快照');
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(api.deleteCheckpoint).not.toHaveBeenCalled();

    fireEvent.click(within(item).getByTestId('checkpoint-delete'));
    dialog = screen.getByTestId('checkpoint-confirm-modal');
    fireEvent.click(within(dialog).getByTestId('checkpoint-delete-confirm'));
    expect(api.deleteCheckpoint).toHaveBeenCalledWith('run-1', checkpoint.id);
    const confirm = screen.getByTestId('checkpoint-delete-confirm');
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent('删除中…');
    fireEvent.click(confirm);
    expect(api.deleteCheckpoint).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ deleted: true });
    });
    expect(screen.queryByTestId('checkpoint-confirm-modal')).not.toBeInTheDocument();
    expect(await screen.findByTestId('checkpoint-notice')).toHaveTextContent('已删除检查点');
    await waitFor(() => expect(api.listCheckpoints).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('checkpoints-empty')).toBeInTheDocument();
  });
});
