import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import type {
  PrWatch,
  PrWatchCheckResult,
  PrWatchCreateResponse,
  PrWatchDeleteResponse,
  PrWatchListResponse,
  PrWatchResponse
} from '../../api/types';
import { PrWatchPanel, type PrWatchPanelProps } from './PrWatchPanel';

vi.mock('../../api/client', () => ({
  api: {
    listPrWatches: vi.fn(),
    createPrWatch: vi.fn(),
    getPrWatch: vi.fn(),
    checkPrWatch: vi.fn(),
    togglePrWatch: vi.fn(),
    deletePrWatch: vi.fn()
  }
}));

const PR_URL = 'https://github.com/acme/office/pull/42';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeWatch(overrides: Partial<PrWatch> = {}): PrWatch {
  return {
    id: 'watch-1',
    runId: 'orch-1',
    codeRunId: 'cr-1',
    prUrl: PR_URL,
    branch: 'feature/pr-watch',
    enabled: true,
    createdAt: '2026-12-16T03:00:00Z',
    updatedAt: '2026-12-16T03:00:00Z',
    lastPollAt: '2026-12-16T04:00:00Z',
    polls: 3,
    commentsSeen: 1,
    lastStatus: {
      state: 'OPEN',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      reviewDecision: 'APPROVED',
      checks: { total: 4, passing: 3, failing: 0, pending: 1, skipped: 0 },
      failingChecks: [],
      commentsCount: 2,
      reviewsCount: 1
    },
    lastActionAt: '',
    lastActionInfo: null,
    lastError: '',
    lastErrorCode: '',
    history: [],
    ...overrides
  };
}

function renderPanel(overrides: Partial<PrWatchPanelProps> = {}) {
  return render(<PrWatchPanel runId="orch-1" codeRunId="cr-1" prUrl={PR_URL} {...overrides} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.listPrWatches).mockResolvedValue({ watches: [] });
});

afterEach(() => {
  cleanup();
});

describe('PrWatchPanel', () => {
  it('缺少 runId 时不请求接口，禁用开启按钮并给出说明', async () => {
    renderPanel({ runId: '' });

    expect(api.listPrWatches).not.toHaveBeenCalled();
    expect(await screen.findByText(/缺少运行 ID/)).toBeInTheDocument();
    const start = screen.getByTestId('pr-watch-start');
    expect(start).toBeDisabled();
    expect(start).toHaveTextContent('开启 PR 看护');
    fireEvent.click(start);
    expect(api.createPrWatch).not.toHaveBeenCalled();
    expect(screen.queryByTestId('pr-watch-card')).not.toBeInTheDocument();
  });

  it('展示加载态，列表查询失败映射中文并保留诊断，可重试恢复', async () => {
    const pending = deferred<PrWatchListResponse>();
    vi.mocked(api.listPrWatches)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ watches: [] });
    renderPanel();

    expect(screen.getByTestId('pr-watch-loading')).toHaveTextContent('正在查询 PR 看护状态…');
    expect(screen.queryByTestId('pr-watch-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('pr-watch-start')).not.toBeInTheDocument();

    await act(async () => {
      pending.reject(
        Object.assign(new Error('pr_url_mismatch (409)：PR URL does not match run'), {
          code: 'pr_url_mismatch',
          status: 409
        })
      );
    });

    const alert = await screen.findByTestId('pr-watch-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('PR 链接与当前运行不匹配');
    expect(alert).toHaveTextContent('pr_url_mismatch');
    expect(alert).toHaveTextContent('PR URL does not match run');

    const retry = screen.getByTestId('pr-watch-refresh');
    expect(retry).toHaveTextContent('重试');
    fireEvent.click(retry);
    expect(await screen.findByTestId('pr-watch-start')).toBeInTheDocument();
    expect(api.listPrWatches).toHaveBeenCalledTimes(2);
  });

  it('无 watch 时点击开启：提交精确 payload、处理中防重、成功后展示卡片', async () => {
    const pending = deferred<PrWatchCreateResponse>();
    vi.mocked(api.createPrWatch).mockReturnValueOnce(pending.promise);
    const onWatchChanged = vi.fn();
    renderPanel({ onWatchChanged });

    const start = await screen.findByTestId('pr-watch-start');
    expect(start).toHaveTextContent('开启 PR 看护');
    fireEvent.click(start);

    expect(api.createPrWatch).toHaveBeenCalledTimes(1);
    expect(api.createPrWatch).toHaveBeenCalledWith({
      runId: 'orch-1',
      codeRunId: 'cr-1',
      prUrl: PR_URL
    });
    const busy = screen.getByTestId('pr-watch-start');
    expect(busy).toHaveTextContent('开启中…');
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(busy);
    expect(api.createPrWatch).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ watch: makeWatch() });
    });

    const card = await screen.findByTestId('pr-watch-card');
    expect(card).toHaveAttribute('data-watch-id', 'watch-1');
    expect(card).toHaveAttribute('data-enabled', 'true');
    expect(within(card).getByText('看护中')).toBeInTheDocument();
    expect(screen.getByTestId('pr-watch-notice')).toHaveTextContent('已开启 PR 看护');
    expect(onWatchChanged).toHaveBeenCalledTimes(1);
  });

  it('创建响应 existing=true 时直接展示已有关看护', async () => {
    vi.mocked(api.createPrWatch).mockResolvedValueOnce({
      watch: makeWatch({ enabled: false }),
      existing: true
    });
    renderPanel();

    fireEvent.click(await screen.findByTestId('pr-watch-start'));
    const card = await screen.findByTestId('pr-watch-card');
    expect(card).toHaveAttribute('data-enabled', 'false');
    expect(within(card).getByText('已暂停')).toBeInTheDocument();
    expect(screen.getByTestId('pr-watch-notice')).toHaveTextContent('已加载已有 PR 看护');
  });

  it.each([
    ['bad_pr_url', 'PR 链接格式不正确'],
    ['pr_not_created', 'PR 尚未创建或缺少有效链接'],
    ['pr_url_mismatch', 'PR 链接与当前运行不匹配'],
    ['code_run_mismatch', '当前代码运行与审阅记录不匹配'],
    ['run_removed', '运行已被移除，无法开启或查看看护'],
    ['not_found', '未找到对应的运行或 PR 看护'],
    ['gh_missing', '未检测到 GitHub CLI (gh) 或未登录，无法轮询 PR']
  ])('创建错误 %s 映射为中文并保留服务端诊断', async (code, friendly) => {
    vi.mocked(api.createPrWatch).mockRejectedValueOnce(
      Object.assign(new Error(`${code} (409)：server detail`), { code, status: 409 })
    );
    renderPanel();

    fireEvent.click(await screen.findByTestId('pr-watch-start'));
    const alert = await screen.findByTestId('pr-watch-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent(friendly);
    expect(alert).toHaveTextContent(code);
    expect(alert).toHaveTextContent('server detail');
    const retry = screen.getByTestId('pr-watch-start');
    expect(retry).not.toBeDisabled();
    expect(retry).toHaveTextContent('开启 PR 看护');
    expect(screen.queryByTestId('pr-watch-card')).not.toBeInTheDocument();
  });

  it('创建失败后再次点击可恢复为成功状态', async () => {
    vi.mocked(api.createPrWatch)
      .mockRejectedValueOnce(
        Object.assign(new Error('pr_not_created (409)：PR not ready'), {
          code: 'pr_not_created',
          status: 409
        })
      )
      .mockResolvedValueOnce({ watch: makeWatch() });
    renderPanel();

    fireEvent.click(await screen.findByTestId('pr-watch-start'));
    expect(await screen.findByTestId('pr-watch-error')).toHaveTextContent('PR 尚未创建');
    fireEvent.click(screen.getByTestId('pr-watch-start'));
    expect(await screen.findByTestId('pr-watch-card')).toBeInTheDocument();
    expect(api.createPrWatch).toHaveBeenCalledTimes(2);
  });

  it('列表优先匹配 codeRunId 与 prUrl，且暂停的 watch 也会命中', async () => {
    vi.mocked(api.listPrWatches).mockResolvedValue({
      watches: [
        makeWatch({ id: 'same-pr-other-code', codeRunId: 'cr-other', enabled: true }),
        makeWatch({ id: 'exact-watch', codeRunId: 'cr-1', prUrl: PR_URL, enabled: false })
      ]
    });
    renderPanel();

    const card = await screen.findByTestId('pr-watch-card');
    expect(card).toHaveAttribute('data-watch-id', 'exact-watch');
    expect(card).toHaveAttribute('data-enabled', 'false');
    expect(within(card).getByText('已暂停')).toBeInTheDocument();
  });

  it('没有精确 codeRunId 匹配时按 prUrl 回退匹配', async () => {
    vi.mocked(api.listPrWatches).mockResolvedValue({
      watches: [makeWatch({ id: 'pr-fallback', codeRunId: 'cr-old' })]
    });
    renderPanel();

    expect(await screen.findByTestId('pr-watch-card')).toHaveAttribute(
      'data-watch-id',
      'pr-fallback'
    );
  });

  it('渲染 PR 状态、冲突、审阅结论、检查计数与失败项、轮询及最近动作和错误', async () => {
    vi.mocked(api.listPrWatches).mockResolvedValue({
      watches: [
        makeWatch({
          lastPollAt: '2026-12-16T04:20:00Z',
          polls: 7,
          lastStatus: {
            state: 'OPEN',
            mergeable: 'CONFLICTING',
            mergeStateStatus: 'DIRTY',
            reviewDecision: 'CHANGES_REQUESTED',
            checks: { total: 4, passing: 1, failing: 2, pending: 1, skipped: 0 },
            failingChecks: [
              { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
              { name: 'unit-tests', status: 'COMPLETED', conclusion: 'FAILURE' }
            ],
            commentsCount: 3,
            reviewsCount: 2
          },
          lastActionAt: '2026-12-16T04:21:00Z',
          lastActionInfo: {
            triggered: true,
            reason: 'merge_conflict',
            messageId: 'msg-1',
            fingerprint: 'fp-1'
          },
          lastError: 'gh failed: authorization [redacted]',
          lastErrorCode: 'gh_failed'
        })
      ]
    });
    renderPanel();

    const card = await screen.findByTestId('pr-watch-card');
    expect(card).toHaveAttribute('data-enabled', 'true');
    expect(within(card).getByText('看护中')).toBeInTheDocument();
    expect(screen.getByTestId('pr-watch-conflict')).toHaveTextContent('存在合并冲突');
    expect(screen.getByTestId('pr-watch-status')).toHaveTextContent('开放中');
    expect(screen.getByTestId('pr-watch-status')).toHaveTextContent('OPEN');
    expect(screen.getByTestId('pr-watch-status')).toHaveTextContent('要求修改');
    expect(screen.getByTestId('pr-watch-status')).toHaveTextContent('CHANGES_REQUESTED');
    expect(screen.getByTestId('pr-watch-checks')).toHaveTextContent('总计 4');
    expect(screen.getByTestId('pr-watch-checks')).toHaveTextContent('通过 1');
    expect(screen.getByTestId('pr-watch-checks')).toHaveTextContent('失败 2');
    expect(screen.getByTestId('pr-watch-checks')).toHaveTextContent('等待 1');
    expect(screen.getByTestId('pr-watch-checks')).toHaveTextContent('跳过 0');
    expect(screen.getByTestId('pr-watch-failing-checks')).toHaveTextContent('lint');
    expect(screen.getByTestId('pr-watch-failing-checks')).toHaveTextContent('unit-tests');
    expect(screen.getByTestId('pr-watch-activity')).toHaveTextContent('评论 3');
    expect(screen.getByTestId('pr-watch-activity')).toHaveTextContent('审阅 2');
    expect(screen.getByTestId('pr-watch-poll')).toHaveTextContent('轮询次数：7');
    expect(screen.getByTestId('pr-watch-poll').querySelector('time')).toHaveAttribute(
      'dateTime',
      '2026-12-16T04:20:00Z'
    );
    expect(screen.getByTestId('pr-watch-last-action')).toHaveTextContent(/已于 .* 通知协调者/);
    expect(screen.getByTestId('pr-watch-last-action')).toHaveTextContent('PR 存在合并冲突');
    const error = screen.getByTestId('pr-watch-last-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('读取 PR 状态失败');
    expect(error).toHaveTextContent('gh_failed');
    expect(error).toHaveTextContent('[redacted]');
  });

  it('立即检查：处理中禁用且防重，成功更新 watch 并展示通知结果', async () => {
    const current = makeWatch();
    const pending = deferred<PrWatchCheckResult>();
    vi.mocked(api.listPrWatches).mockResolvedValue({ watches: [current] });
    vi.mocked(api.checkPrWatch).mockReturnValueOnce(pending.promise);
    const onWatchChanged = vi.fn();
    renderPanel({ onWatchChanged });

    await screen.findByTestId('pr-watch-card');
    fireEvent.click(screen.getByTestId('pr-watch-check'));
    expect(api.checkPrWatch).toHaveBeenCalledWith('watch-1');
    const busy = screen.getByTestId('pr-watch-check');
    expect(busy).toHaveTextContent('检查中…');
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('pr-watch-toggle')).toBeDisabled();
    expect(screen.getByTestId('pr-watch-refresh')).toBeDisabled();
    expect(screen.getByTestId('pr-watch-delete')).toBeDisabled();
    fireEvent.click(busy);
    expect(api.checkPrWatch).toHaveBeenCalledTimes(1);

    const updated = makeWatch({
      polls: 4,
      lastPollAt: '2026-12-16T04:30:00Z',
      lastStatus: {
        ...current.lastStatus,
        mergeable: 'CONFLICTING',
        mergeStateStatus: 'DIRTY'
      }
    });
    await act(async () => {
      pending.resolve({
        watch: updated,
        check: {
          ok: true,
          action: {
            triggered: true,
            reason: 'merge_conflict',
            messageId: 'msg-check'
          }
        }
      });
    });

    expect(await screen.findByTestId('pr-watch-conflict')).toHaveTextContent('存在合并冲突');
    const notice = screen.getByTestId('pr-watch-notice');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent('已通知协调者');
    expect(notice).toHaveTextContent('PR 存在合并冲突');
    expect(screen.getByTestId('pr-watch-poll')).toHaveTextContent('轮询次数：4');
    expect(onWatchChanged).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['duplicate', '重复状态，未重复通知'],
    ['no_action', '无需处理'],
    ['watch_paused', '看护已暂停'],
    ['run_paused', '协调者未运行'],
    ['run_not_coordinator', '当前 Run 没有协调者，未发送提醒'],
    ['run_missing', '关联的 Run 不存在'],
    ['run_removed', '关联的 Run 已归档/移除']
  ])('持久最近动作未通知时映射原因 %s', async (reason, expected) => {
    vi.mocked(api.listPrWatches).mockResolvedValue({
      watches: [
        makeWatch({
          lastActionAt: '2026-12-16T04:25:00Z',
          lastActionInfo: { triggered: false, reason }
        })
      ]
    });
    renderPanel();

    expect(await screen.findByTestId('pr-watch-last-action')).toHaveTextContent(
      `最近动作：${expected}`
    );
  });

  it.each([
    ['duplicate', '重复状态，未重复通知'],
    ['no_action', '无需处理'],
    ['watch_paused', '看护已暂停'],
    ['run_paused', '协调者未运行'],
    ['run_not_coordinator', '当前 Run 没有协调者，未发送提醒'],
    ['run_missing', '关联的 Run 不存在'],
    ['run_removed', '关联的 Run 已归档/移除']
  ])('立即检查未触发通知时映射原因 %s', async (reason, expected) => {
    const current = makeWatch();
    vi.mocked(api.listPrWatches).mockResolvedValue({ watches: [current] });
    vi.mocked(api.checkPrWatch).mockResolvedValueOnce({
      watch: makeWatch({ polls: 4 }),
      check: { ok: true, action: { triggered: false, reason } }
    });
    renderPanel();

    await screen.findByTestId('pr-watch-card');
    fireEvent.click(screen.getByTestId('pr-watch-check'));
    expect(await screen.findByTestId('pr-watch-notice')).toHaveTextContent(expected);
  });

  it('立即检查返回 check.ok=false 时更新 watch、显示中文错误并可重试成功', async () => {
    const current = makeWatch();
    const failedWatch = makeWatch({
      polls: 4,
      lastPollAt: '2026-12-16T04:40:00Z',
      lastError: 'graphql parse failure password=[redacted]',
      lastErrorCode: 'gh_failed'
    });
    vi.mocked(api.listPrWatches).mockResolvedValue({ watches: [current] });
    vi.mocked(api.checkPrWatch)
      .mockResolvedValueOnce({
        watch: failedWatch,
        check: {
          ok: false,
          code: 'gh_failed',
          error: 'graphql parse failure password=[redacted]'
        }
      })
      .mockResolvedValueOnce({
        watch: makeWatch({ polls: 5, lastPollAt: '2026-12-16T04:41:00Z' }),
        check: { ok: true, action: { triggered: false, reason: 'no_action' } }
      });
    const onWatchChanged = vi.fn();
    renderPanel({ onWatchChanged });

    await screen.findByTestId('pr-watch-card');
    fireEvent.click(screen.getByTestId('pr-watch-check'));

    const alert = await screen.findByTestId('pr-watch-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('读取 PR 状态失败');
    expect(alert).toHaveTextContent('gh_failed');
    expect(alert).toHaveTextContent('graphql parse failure');
    expect(screen.getByTestId('pr-watch-card')).toBeInTheDocument();
    expect(screen.getByTestId('pr-watch-poll')).toHaveTextContent('轮询次数：4');
    expect(onWatchChanged).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('pr-watch-check')).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('pr-watch-check'));
    expect(await screen.findByTestId('pr-watch-notice')).toHaveTextContent('无需处理');
    expect(screen.queryByTestId('pr-watch-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('pr-watch-poll')).toHaveTextContent('轮询次数：5');
  });

  it('暂停与恢复看护：发送相反 enabled payload、busy 防重并更新卡片状态', async () => {
    const first = deferred<PrWatchResponse>();
    vi.mocked(api.listPrWatches).mockResolvedValue({ watches: [makeWatch({ enabled: true })] });
    vi.mocked(api.togglePrWatch)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ watch: makeWatch({ enabled: true }) });
    renderPanel();

    await screen.findByTestId('pr-watch-card');
    fireEvent.click(screen.getByTestId('pr-watch-toggle'));
    expect(api.togglePrWatch).toHaveBeenCalledWith('watch-1', false);
    const pausing = screen.getByTestId('pr-watch-toggle');
    expect(pausing).toHaveTextContent('暂停中…');
    expect(pausing).toBeDisabled();
    expect(pausing).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(pausing);
    expect(api.togglePrWatch).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.resolve({ watch: makeWatch({ enabled: false }) });
    });
    const card = screen.getByTestId('pr-watch-card');
    expect(card).toHaveAttribute('data-enabled', 'false');
    expect(within(card).getByText('已暂停')).toBeInTheDocument();
    expect(screen.getByTestId('pr-watch-toggle')).toHaveTextContent('恢复看护');

    fireEvent.click(screen.getByTestId('pr-watch-toggle'));
    expect(api.togglePrWatch).toHaveBeenLastCalledWith('watch-1', true);
    await waitFor(() => {
      expect(screen.getByTestId('pr-watch-card')).toHaveAttribute('data-enabled', 'true');
    });
    expect(within(screen.getByTestId('pr-watch-card')).getByText('看护中')).toBeInTheDocument();
  });

  it('切换失败时保留 watch 并允许重试', async () => {
    vi.mocked(api.listPrWatches).mockResolvedValue({ watches: [makeWatch({ enabled: true })] });
    vi.mocked(api.togglePrWatch)
      .mockRejectedValueOnce(
        Object.assign(new Error('run_removed (409)：run removed'), {
          code: 'run_removed',
          status: 409
        })
      )
      .mockResolvedValueOnce({ watch: makeWatch({ enabled: false }) });
    renderPanel();

    await screen.findByTestId('pr-watch-card');
    fireEvent.click(screen.getByTestId('pr-watch-toggle'));
    const alert = await screen.findByTestId('pr-watch-error');
    expect(alert).toHaveTextContent('运行已被移除');
    expect(alert).toHaveTextContent('run removed');
    expect(screen.getByTestId('pr-watch-card')).toHaveAttribute('data-enabled', 'true');
    fireEvent.click(screen.getByTestId('pr-watch-toggle'));
    await waitFor(() => {
      expect(screen.getByTestId('pr-watch-card')).toHaveAttribute('data-enabled', 'false');
    });
  });

  it('刷新状态只调用 getPrWatch，处理中防重，失败保留卡片并可重试', async () => {
    const first = deferred<PrWatchResponse>();
    vi.mocked(api.listPrWatches).mockResolvedValue({ watches: [makeWatch({ polls: 3 })] });
    vi.mocked(api.getPrWatch)
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({
        watch: makeWatch({ polls: 9, lastPollAt: '2026-12-16T05:00:00Z' })
      });
    renderPanel();

    await screen.findByTestId('pr-watch-card');
    fireEvent.click(screen.getByTestId('pr-watch-refresh'));
    expect(api.getPrWatch).toHaveBeenCalledWith('watch-1');
    const busy = screen.getByTestId('pr-watch-refresh');
    expect(busy).toHaveTextContent('刷新中…');
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(busy);
    expect(api.getPrWatch).toHaveBeenCalledTimes(1);

    await act(async () => {
      first.reject(
        Object.assign(new Error('timeout (0)：refresh timed out'), {
          code: 'timeout',
          status: 0
        })
      );
    });
    const alert = await screen.findByTestId('pr-watch-error');
    expect(alert).toHaveTextContent('请求超时');
    expect(screen.getByTestId('pr-watch-card')).toBeInTheDocument();
    expect(screen.getByTestId('pr-watch-poll')).toHaveTextContent('轮询次数：3');
    expect(screen.getByTestId('pr-watch-refresh')).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('pr-watch-refresh'));
    await waitFor(() => {
      expect(screen.getByTestId('pr-watch-poll')).toHaveTextContent('轮询次数：9');
    });
    expect(screen.getByTestId('pr-watch-notice')).toHaveTextContent('已更新 PR 看护状态');
    expect(api.checkPrWatch).not.toHaveBeenCalled();
    expect(api.getPrWatch).toHaveBeenCalledTimes(2);
  });

  it('停止看护支持取消不发请求，确认后处理中防重，成功清除 watch 并回到开启态', async () => {
    const pending = deferred<PrWatchDeleteResponse>();
    vi.mocked(api.listPrWatches).mockResolvedValue({ watches: [makeWatch()] });
    vi.mocked(api.deletePrWatch).mockReturnValueOnce(pending.promise);
    const onWatchChanged = vi.fn();
    renderPanel({ onWatchChanged });

    await screen.findByTestId('pr-watch-card');
    fireEvent.click(screen.getByTestId('pr-watch-delete'));
    expect(screen.getByTestId('pr-watch-delete-confirmation')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('pr-watch-delete-cancel'));
    expect(api.deletePrWatch).not.toHaveBeenCalled();
    expect(screen.queryByTestId('pr-watch-delete-confirmation')).not.toBeInTheDocument();
    expect(screen.getByTestId('pr-watch-card')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('pr-watch-delete'));
    fireEvent.click(screen.getByTestId('pr-watch-delete-confirm'));
    expect(api.deletePrWatch).toHaveBeenCalledTimes(1);
    expect(api.deletePrWatch).toHaveBeenCalledWith('watch-1');
    const busy = screen.getByTestId('pr-watch-delete-confirm');
    expect(busy).toHaveTextContent('停止中…');
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('pr-watch-delete-cancel')).toBeDisabled();
    expect(screen.getByTestId('pr-watch-check')).toBeDisabled();
    fireEvent.click(busy);
    expect(api.deletePrWatch).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ ok: true, removed: true });
    });

    expect(await screen.findByTestId('pr-watch-start')).toBeInTheDocument();
    expect(screen.queryByTestId('pr-watch-card')).not.toBeInTheDocument();
    expect(screen.queryByTestId('pr-watch-delete-confirmation')).not.toBeInTheDocument();
    expect(screen.getByTestId('pr-watch-notice')).toHaveTextContent('已停止 PR 看护');
    expect(onWatchChanged).toHaveBeenCalledTimes(1);
  });

  it('停止看护失败时保留 watch 与确认区，显示错误并可重试成功', async () => {
    vi.mocked(api.listPrWatches).mockResolvedValue({ watches: [makeWatch()] });
    vi.mocked(api.deletePrWatch)
      .mockRejectedValueOnce(
        Object.assign(new Error('not_found (404)：watch not found'), {
          code: 'not_found',
          status: 404
        })
      )
      .mockResolvedValueOnce({ ok: true, removed: true });
    renderPanel();

    await screen.findByTestId('pr-watch-card');
    fireEvent.click(screen.getByTestId('pr-watch-delete'));
    fireEvent.click(screen.getByTestId('pr-watch-delete-confirm'));
    const alert = await screen.findByTestId('pr-watch-error');
    expect(alert).toHaveTextContent('未找到对应的运行或 PR 看护');
    expect(alert).toHaveTextContent('watch not found');
    expect(screen.getByTestId('pr-watch-card')).toBeInTheDocument();
    expect(screen.getByTestId('pr-watch-delete-confirmation')).toBeInTheDocument();
    expect(screen.getByTestId('pr-watch-delete-confirm')).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('pr-watch-delete-confirm'));
    expect(await screen.findByTestId('pr-watch-start')).toBeInTheDocument();
    expect(screen.queryByTestId('pr-watch-card')).not.toBeInTheDocument();
    expect(api.deletePrWatch).toHaveBeenCalledTimes(2);
  });

  it('长检查名与错误文本按纯文本安全渲染，不执行脚本或 HTML', async () => {
    const scriptText = '<script>globalThis.__prWatchXss = true</script>';
    const errorText = '<img src=x onerror="globalThis.__prWatchXss = true">';
    vi.mocked(api.listPrWatches).mockResolvedValue({
      watches: [
        makeWatch({
          lastStatus: {
            ...makeWatch().lastStatus,
            failingChecks: [{ name: scriptText, status: 'FAILURE' }]
          },
          lastError: errorText,
          lastErrorCode: 'gh_failed'
        })
      ]
    });
    renderPanel();

    const card = await screen.findByTestId('pr-watch-card');
    expect(card.textContent).toContain(scriptText);
    expect(card.textContent).toContain(errorText);
    expect(card.querySelector('script')).toBeNull();
    expect(card.querySelector('img')).toBeNull();
    expect((globalThis as { __prWatchXss?: boolean }).__prWatchXss).toBeUndefined();
  });

  it('展示 Webhook 配置、鉴权方式、复检策略与最近 webhook 摘要', async () => {
    vi.mocked(api.listPrWatches).mockResolvedValue({
      watches: [
        makeWatch({
          webhook: {
            configured: true,
            hasWatchSecret: true,
            hasGlobalSecret: true,
            endpoint: '/pr-watches/webhook/watch-1',
            watchEndpoint: '/pr-watches/webhook/watch-1',
            globalEndpoint: '/pr-watches/webhook',
            authMethods: ['hmac-sha256', 'token'],
            events: ['pull_request', 'check_run']
          },
          recheckPolicy: {
            failureImmediate: true,
            periodicSeconds: 120,
            recoveryReset: true,
            backoffSeconds: 5,
            backoffMultiplier: 2,
            maxBackoffSeconds: 300
          },
          nextCheckAt: '2026-12-16T04:05:00Z',
          lastWebhookAt: '2026-12-16T04:01:00Z',
          lastWebhookEvent: 'check_run',
          lastWebhookAction: 'completed',
          lastWebhookSignal: 'failure',
          lastWebhookStatus: 'queued'
        })
      ]
    });
    renderPanel();

    const webhook = await screen.findByTestId('pr-watch-webhook');
    expect(webhook).toHaveTextContent('已配置');
    expect(webhook).toHaveTextContent('/pr-watches/webhook/watch-1');
    expect(screen.getByTestId('pr-watch-config')).toHaveTextContent('单 watch secret');
    expect(screen.getByTestId('pr-watch-config')).toHaveTextContent('全局 secret');
    expect(screen.getByTestId('pr-watch-config')).toHaveTextContent('HMAC-SHA256 / Token');
    expect(screen.getByTestId('pr-watch-policy')).toHaveTextContent('失败立即复检');
    expect(screen.getByTestId('pr-watch-policy')).toHaveTextContent('每 120 秒强制复检');
    expect(screen.getByTestId('pr-watch-policy')).toHaveTextContent('恢复后重置');
    expect(screen.getByTestId('pr-watch-policy')).toHaveTextContent('退避 5 秒 → 300 秒');
    expect(screen.getByTestId('pr-watch-next-check')).toBeInTheDocument();
    const lastWebhook = screen.getByTestId('pr-watch-last-webhook');
    expect(lastWebhook).toHaveTextContent('check_run · completed');
  });

  it('未配置 Webhook 时展示仅轮询回退状态与默认复检策略', async () => {
    vi.mocked(api.listPrWatches).mockResolvedValue({
      watches: [
        makeWatch({
          webhook: {
            configured: false,
            hasWatchSecret: false,
            hasGlobalSecret: false,
            endpoint: '',
            watchEndpoint: '/pr-watches/webhook/watch-1',
            globalEndpoint: '/pr-watches/webhook',
            authMethods: [],
            events: []
          }
        })
      ]
    });
    renderPanel();

    const webhook = await screen.findByTestId('pr-watch-webhook');
    expect(webhook).toHaveTextContent('未配置（仅轮询）');
    expect(screen.getByTestId('pr-watch-config')).toHaveTextContent('未配置，仍可手动或周期轮询');
    expect(screen.getByTestId('pr-watch-policy')).toHaveTextContent('按默认间隔周期复检');
  });

  it('390px 结构下操作区与长文本均处于可收缩容器并保留按钮类型', async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    vi.mocked(api.listPrWatches).mockResolvedValue({
      watches: [
        makeWatch({
          branch: 'feature/very-long-branch-name-for-mobile-layout',
          lastStatus: {
            ...makeWatch().lastStatus,
            failingChecks: [
              {
                name: 'a-very-long-check-name-that-must-wrap-without-horizontal-overflow',
                status: 'COMPLETED',
                conclusion: 'FAILURE'
              }
            ]
          }
        })
      ]
    });
    try {
      renderPanel();
      const card = await screen.findByTestId('pr-watch-card');
      expect(card.closest('.ao-pr-watch')).not.toBeNull();
      expect(card.querySelector('.ao-pr-watch__actions')).not.toBeNull();
      expect(card.querySelector('.ao-pr-watch__failing ul')).not.toBeNull();
      const buttons = within(card).getAllByRole('button');
      expect(buttons.length).toBe(4);
      buttons.forEach((button) => {
        expect(button).toHaveAttribute('type', 'button');
        expect(button).not.toHaveStyle({ width: '500px' });
      });
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
    }
  });
});
