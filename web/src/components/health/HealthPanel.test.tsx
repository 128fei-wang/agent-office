import { type ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  RetentionHistoryEntry,
  RetentionPolicySettings,
  RetentionRunReport,
  RetentionStorageSnapshot,
  WorktreeCleanupResponse
} from '../../api/types';
import { HealthPanel } from './HealthPanel';
import {
  formatBytes,
  formatGeneratedAt,
  formatHistoryTime,
  type HealthReport
} from './healthUtils';

const apiMocks = vi.hoisted(() => ({
  getRetentionStorage: vi.fn(),
  getRetentionStatus: vi.fn(),
  runRetention: vi.fn(),
  cleanupWorkbenchWorktrees: vi.fn(),
  getRetentionSettings: vi.fn(),
  setRetentionSettings: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

function makeStorage(overrides: Partial<RetentionStorageSnapshot> = {}): RetentionStorageSnapshot {
  return {
    generatedAt: '2026-12-28T08:00:00Z',
    totalBytes: 2560,
    totalFiles: 5,
    categories: [
      {
        key: 'worktrees',
        label: '工作树',
        bytes: 2048,
        files: 3,
        count: 2,
        actionable: false,
        hint: '工作树由既有清理流程管理：在工作树看板 → 清理旧工作树 预览并释放'
      },
      {
        key: 'logs',
        label: '运行日志',
        bytes: 512,
        files: 2,
        count: 2,
        actionable: true,
        hint: '归档 / 轮转旧日志'
      }
    ],
    ...overrides
  };
}

function makePreviewReport(overrides: Partial<RetentionRunReport> = {}): RetentionRunReport {
  return {
    ok: true,
    dryRun: true,
    governanceWouldFreeBytes: 2048,
    archivesWouldPrune: 2,
    backupsWouldPrune: 1,
    bridgeStatesWouldPrune: 3,
    logsWouldArchive: 4,
    logsRotated: 5,
    errors: [],
    ...overrides
  };
}

function makeRunReport(overrides: Partial<RetentionRunReport> = {}): RetentionRunReport {
  return {
    ok: true,
    dryRun: false,
    governanceFreedBytes: 1024,
    archivesPruned: 1,
    backupsPruned: 1,
    bridgeStatesPruned: 1,
    databasesVacuumed: 1,
    databaseBytesBefore: 4096,
    databaseBytesAfter: 2048,
    logsArchived: 2,
    logsRotated: 3,
    errors: [],
    ...overrides
  };
}

function makeHistoryEntry(overrides: Partial<RetentionHistoryEntry> = {}): RetentionHistoryEntry {
  return {
    ts: '2026-12-29T04:00:00Z',
    kind: 'snapshot',
    totalBytes: 2048,
    totalFiles: 2,
    freedBytes: 0,
    ...overrides
  };
}

function makeWorktreePreview(
  overrides: Partial<WorktreeCleanupResponse> = {}
): WorktreeCleanupResponse {
  return {
    ok: true,
    dryRun: true,
    keepDays: 7,
    scanned: 5,
    eligible: 3,
    keptActive: 2,
    keptRecent: 1,
    released: 0,
    alreadyReleased: 0,
    retained: 0,
    branchesDeleted: 0,
    branchesRetained: 1,
    branchesAbsent: 0,
    errors: 0,
    plan: {
      inspected: 5,
      unknown: 0,
      releaseWorktrees: 3,
      alreadyReleasedWorktrees: 0,
      retainWorktrees: 1,
      retainWorktreeReasons: {},
      deleteBranches: 2,
      retainBranches: 1,
      retainBranchReasons: {},
      absentBranches: 0,
      reclaimableBytes: 2048
    },
    ...overrides
  };
}

function makeWorktreeResult(
  overrides: Partial<WorktreeCleanupResponse> = {}
): WorktreeCleanupResponse {
  return {
    ...makeWorktreePreview(),
    dryRun: false,
    released: 3,
    branchesDeleted: 2,
    ...overrides
  };
}

function makePolicySettings(
  overrides: Partial<RetentionPolicySettings> = {}
): RetentionPolicySettings {
  const defaults: Record<string, number | boolean> = {
    keepRuns: 80,
    keepTasks: 2000,
    keepDispatches: 2000,
    keepMessages: 5000,
    keepQueue: 5000,
    logKeepFiles: 120,
    logArchiveDays: 14,
    archiveKeepCount: 20,
    archiveMaxAgeDays: 60,
    backupKeepUpdater: 1,
    backupKeepOthers: 3,
    backupMaxAgeDays: 14,
    bridgeStateMaxAgeDays: 7,
    evidenceKeepDays: 14,
    approvalLogArchiveDays: 7,
    approvalWorktreeArchiveDays: 14,
    vacuumDatabases: true
  };
  const bounds: Record<string, [number, number]> = {
    keepRuns: [1, 10000],
    logKeepFiles: [1, 5000],
    logArchiveDays: [1, 3650],
    archiveKeepCount: [1, 500],
    archiveMaxAgeDays: [1, 3650],
    backupMaxAgeDays: [1, 3650],
    bridgeStateMaxAgeDays: [1, 365],
    evidenceKeepDays: [1, 3650],
    approvalLogArchiveDays: [0, 365],
    approvalWorktreeArchiveDays: [0, 365]
  };
  const baseOverrides = overrides.overrides ?? {};
  return {
    overrides: baseOverrides,
    effective: {
      ...defaults,
      ...baseOverrides,
      ...(overrides.effective ?? {})
    },
    defaults: overrides.defaults ?? defaults,
    bounds: overrides.bounds ?? bounds,
    settingsPath: overrides.settingsPath ?? 'data-retention-settings.json'
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function makeReport(overrides: Partial<HealthReport> = {}): HealthReport {
  return {
    generatedAt: '2026-12-16T08:00:00Z',
    version: '1.82.0',
    overall: 'warn',
    data: {
      status: 'warn',
      summary: '数据验证发现一项提醒。',
      checks: [
        {
          id: 'data.orchestration.ids',
          status: 'ok',
          summary: '所有编排 ID 均可读。'
        },
        {
          id: 'data.orchestration.references',
          status: 'warn',
          summary: '存在未解析的引用，请检查。',
          details: { count: 2, sample: ['run-1', 'task-2'] }
        },
        {
          id: 'data.secrets.leak-scan',
          status: 'error',
          summary: '发现疑似泄露（后端已脱敏）。'
        },
        {
          id: 'data.cache',
          status: 'skip',
          summary: '本次跳过缓存检查。'
        }
      ]
    },
    sources: {
      status: 'ok',
      checks: [
        {
          id: 'sources.providers.structure',
          status: 'ok',
          summary: 'Provider 配置结构正常。'
        },
        {
          id: 'sources.bridge',
          status: 'ok',
          summary: 'Bridge 服务可用。'
        }
      ]
    },
    ...overrides
  };
}

function renderPanel(overrides: Partial<ComponentProps<typeof HealthPanel>> = {}) {
  const onClose = vi.fn();
  const onRefresh = vi.fn();
  const view = render(
    <HealthPanel
      open
      report={makeReport()}
      onClose={onClose}
      onRefresh={onRefresh}
      {...overrides}
    />
  );
  return { ...view, onClose, onRefresh };
}

beforeEach(() => {
  vi.resetAllMocks();
  apiMocks.getRetentionStorage.mockResolvedValue({
    ok: true,
    storage: makeStorage(),
    history: []
  });
  apiMocks.getRetentionStatus.mockResolvedValue({ ok: true, retention: { configured: true } });
  apiMocks.runRetention.mockResolvedValue({ ok: true, report: makePreviewReport() });
  apiMocks.cleanupWorkbenchWorktrees.mockResolvedValue(makeWorktreePreview());
  apiMocks.getRetentionSettings.mockResolvedValue({
    ok: true,
    settings: makePolicySettings()
  });
  apiMocks.setRetentionSettings.mockImplementation(
    async (overrides: Record<string, number | boolean>) => ({
      ok: true,
      settings: makePolicySettings({ overrides })
    })
  );
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('HealthPanel', () => {
  it('open=false 时返回 null，不渲染弹窗', () => {
    const view = render(<HealthPanel open={false} report={makeReport()} onClose={vi.fn()} />);
    expect(screen.queryByTestId('health-panel')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(view.container).toBeEmptyDOMElement();
  });

  it('无报告且 loading 时显示即时加载态，刷新按钮禁用并暴露 busy', () => {
    renderPanel({ report: null, loading: true });
    const dialog = screen.getByRole('dialog', { name: '系统健康' });
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('health-loading')).toHaveAttribute('role', 'status');
    expect(screen.getByTestId('health-loading')).toHaveTextContent('正在检查数据与数据源…');
    const refresh = screen.getByTestId('health-refresh');
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveTextContent('刷新中…');
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByTestId('health-empty')).not.toBeInTheDocument();
  });

  it('有旧报告且 loading 时保留旧内容，仅在刷新按钮显示 busy', () => {
    renderPanel({ loading: true });
    expect(screen.queryByTestId('health-loading')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('health-check-item')).toHaveLength(6);
    expect(screen.getByTestId('health-refresh')).toBeDisabled();
    expect(screen.getByTestId('health-refresh')).toHaveTextContent('刷新中…');
    expect(screen.getByTestId('health-refresh')).toHaveAttribute('aria-busy', 'true');
  });

  it('无报告且出错时显示 role=alert 中文与服务端消息，不显示空态', () => {
    renderPanel({ report: null, error: 'HTTP 503：健康检查服务暂不可用' });
    const alert = screen.getByTestId('health-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('健康检查失败');
    expect(alert).toHaveTextContent('HTTP 503：健康检查服务暂不可用');
    expect(screen.queryByTestId('health-empty')).not.toBeInTheDocument();
    expect(screen.queryByTestId('health-loading')).not.toBeInTheDocument();
    expect(screen.getByTestId('health-refresh')).toBeEnabled();
  });

  it('无报告且非 loading/error 时显示空态，点击刷新立即进入处理中并恢复', async () => {
    const { onRefresh } = renderPanel({ report: null });
    expect(screen.getByTestId('health-empty')).toHaveTextContent(
      '暂无健康检查结果，点击刷新开始检查'
    );
    const refresh = screen.getByTestId('health-refresh');
    expect(refresh).toBeEnabled();
    fireEvent.click(refresh);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveTextContent('刷新中…');
    expect(screen.getByTestId('health-loading')).toBeInTheDocument();
    await waitFor(() => expect(refresh).toBeEnabled());
  });

  it('完整渲染总览、两个分区、计数、所有检查项与折叠详情，并保持后端顺序', () => {
    renderPanel();
    const report = makeReport();
    expect(screen.getByTestId('health-panel')).toBeInTheDocument();
    expect(screen.getByText('只读检查本机数据与数据源，不修改任何文件')).toBeInTheDocument();

    const overall = screen.getByTestId('health-overall');
    expect(overall).toHaveAttribute('data-status', 'warn');
    expect(overall).toHaveTextContent('有提醒');

    expect(
      screen.getByText(`生成时间：${formatGeneratedAt(report.generatedAt)}`)
    ).toBeInTheDocument();
    expect(screen.getByText('版本：1.82.0')).toBeInTheDocument();

    expect(screen.getByRole('heading', { name: '数据验证' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '数据源验证' })).toBeInTheDocument();
    const sectionStatuses = screen.getAllByTestId('health-section-status');
    expect(sectionStatuses).toHaveLength(2);
    expect(sectionStatuses[0]).toHaveAttribute('data-status', 'warn');
    expect(sectionStatuses[1]).toHaveAttribute('data-status', 'ok');

    const countLines = screen.getAllByTestId('health-section-counts');
    expect(countLines).toHaveLength(2);
    expect(countLines[0]).toHaveTextContent('共 4 项：1 通过 / 1 提醒 / 1 错误 / 1 跳过');
    expect(countLines[1]).toHaveTextContent('共 2 项：2 通过 / 0 提醒 / 0 错误 / 0 跳过');
    expect(screen.getByText('数据验证发现一项提醒。')).toBeInTheDocument();

    const lists = screen.getAllByTestId('health-check-list');
    expect(lists).toHaveLength(2);
    const items = screen.getAllByTestId('health-check-item');
    expect(items.map((item) => item.getAttribute('data-check-id'))).toEqual([
      'data.orchestration.ids',
      'data.orchestration.references',
      'data.secrets.leak-scan',
      'data.cache',
      'sources.providers.structure',
      'sources.bridge'
    ]);
    expect(items.map((item) => item.getAttribute('data-status'))).toEqual([
      'ok',
      'warn',
      'error',
      'skip',
      'ok',
      'ok'
    ]);
    expect(items[0]).toHaveTextContent('编排 ID 完整性');
    expect(items[0]).toHaveTextContent('通过');
    expect(items[1]).toHaveTextContent('编排引用完整性');
    expect(items[1]).toHaveTextContent('提醒');
    expect(items[1]).toHaveClass('is-warn');
    expect(items[2]).toHaveTextContent('密钥泄露扫描');
    expect(items[2]).toHaveTextContent('错误');
    expect(items[2]).toHaveClass('is-error');
    expect(items[3]).toHaveTextContent('跳过');
    expect(items[4]).toHaveTextContent('Provider 配置结构');
    expect(items[5]).toHaveTextContent('Bridge 服务');

    for (const check of [...(report.data?.checks ?? []), ...(report.sources?.checks ?? [])]) {
      expect(screen.getByText(check.summary || '')).toBeInTheDocument();
    }

    const details = screen.getAllByTestId('health-check-details');
    expect(details).toHaveLength(1);
    expect(within(items[1]).getByTestId('health-check-details')).toBeInTheDocument();
    expect(within(items[1]).getByText('查看脱敏详情')).toBeInTheDocument();
    expect(items[1].textContent).toContain('"count": 2');
    expect(within(items[0]).queryByText('查看脱敏详情')).not.toBeInTheDocument();
    expect(within(items[0]).queryByTestId('health-check-details')).not.toBeInTheDocument();

    const checkDetails = within(items[1]).getByTestId('health-check-details');
    expect(checkDetails).not.toHaveAttribute('open');
    fireEvent.click(within(items[1]).getByText('查看脱敏详情'));
    expect(checkDetails).toHaveAttribute('open');
  });

  it('未知 check id、未知状态、长文本与特殊字符均作为纯文本显示，不执行内容', () => {
    const longText = `长摘要${'很长'.repeat(120)}`;
    const scriptText = '<script>window.__healthPanelExecuted = true</script>';
    renderPanel({
      report: {
        overall: 'maintenance',
        data: {
          status: 'maintenance',
          checks: [
            {
              id: 'data.vendor.unknown with a very long identifier that must wrap inside the panel',
              status: 'maintenance',
              summary: `${scriptText}\n${longText}`,
              details: {
                markup: '<img src=x onerror="window.__healthPanelExecuted=true">',
                nested: { count: 1 }
              }
            },
            {
              id: 'data.no-details.empty-object',
              status: 'skip',
              summary: '空对象不应显示折叠摘要',
              details: {}
            }
          ]
        },
        sources: { checks: [] }
      }
    });

    expect(screen.getByTestId('health-overall')).toHaveAttribute('data-status', 'maintenance');
    expect(screen.getByTestId('health-overall')).toHaveTextContent('未知');
    const item = screen.getAllByTestId('health-check-item')[0];
    expect(item).toHaveAttribute('data-status', 'maintenance');
    expect(item).toHaveTextContent('maintenance');
    expect(item).toHaveTextContent(
      'data.vendor.unknown with a very long identifier that must wrap inside the panel'
    );
    expect(item.textContent).toContain(scriptText);
    expect(item.textContent).toContain(longText);
    expect(item.querySelector('script')).toBeNull();
    expect(item.querySelector('img')).toBeNull();
    expect(document.body.textContent).toContain('<img src=x onerror=');
    expect(document.body.textContent).toContain('window.__healthPanelExecuted=true');
    expect(
      (window as unknown as { __healthPanelExecuted?: boolean }).__healthPanelExecuted
    ).toBeUndefined();

    expect(screen.getAllByTestId('health-check-details')).toHaveLength(1);
    expect(within(item).getByTestId('health-check-details')).toBeInTheDocument();
    const second = screen.getAllByTestId('health-check-item')[1];
    expect(within(second).queryByTestId('health-check-details')).not.toBeInTheDocument();
  });

  it('点击刷新立即 busy 防重复提交，旧内容保留，完成后恢复可点击并应用新报告', async () => {
    const pending = deferred<void>();
    const onRefresh = vi.fn(() => pending.promise);
    const view = renderPanel({ onRefresh });
    const refresh = screen.getByTestId('health-refresh');

    fireEvent.click(refresh);
    fireEvent.click(refresh);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveTextContent('刷新中…');
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    expect(screen.getAllByTestId('health-check-item')).toHaveLength(6);
    expect(screen.getByTestId('health-panel')).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    await waitFor(() => expect(refresh).toBeEnabled());
    expect(refresh).toHaveTextContent('刷新');
    expect(refresh).not.toHaveAttribute('aria-busy');
    expect(screen.getByTestId('health-panel')).not.toHaveAttribute('aria-busy');

    const updated = makeReport({ overall: 'ok' });
    view.rerender(
      <HealthPanel open report={updated} onClose={view.onClose} onRefresh={onRefresh} />
    );
    expect(screen.getByTestId('health-overall')).toHaveAttribute('data-status', 'ok');
    expect(screen.getByTestId('health-overall')).toHaveTextContent('全部正常');
  });

  it('Promise reject 转为可见错误且不产生未处理拒绝，保留旧数据并支持重试成功', async () => {
    const onRefresh = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce(undefined);
    renderPanel({ onRefresh });

    const refresh = screen.getByTestId('health-refresh');
    fireEvent.click(refresh);
    const alert = await screen.findByTestId('health-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('上次检查结果，可能不是最新');
    expect(alert).toHaveTextContent('请检查服务状态后重试');
    expect(screen.getAllByTestId('health-check-item')).toHaveLength(6);
    await waitFor(() => expect(refresh).toBeEnabled());

    fireEvent.click(refresh);
    expect(onRefresh).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByTestId('health-error')).not.toBeInTheDocument());
    await waitFor(() => expect(refresh).toBeEnabled());
    expect(screen.getAllByTestId('health-check-item')).toHaveLength(6);
  });

  it('props.error 与旧报告并存时展示可能不是最新的提示并继续显示旧分区', () => {
    renderPanel({ error: '请求超时（504）' });
    const alert = screen.getByTestId('health-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('请求超时（504）');
    expect(alert).toHaveTextContent('可能不是最新');
    expect(screen.getAllByTestId('health-check-item')).toHaveLength(6);
    expect(screen.getByRole('heading', { name: '数据验证' })).toBeInTheDocument();
  });

  it('无检查项的分区展示无检查项空态，两个分区仍然存在', () => {
    renderPanel({
      report: {
        overall: 'ok',
        data: { status: 'ok', checks: [] },
        sources: { status: 'error' }
      }
    });
    expect(screen.getAllByTestId('health-section')).toHaveLength(2);
    expect(screen.getAllByTestId('health-check-list')).toHaveLength(2);
    expect(screen.getAllByTestId('health-section-empty')).toHaveLength(2);
    expect(screen.getAllByText('无检查项')).toHaveLength(2);
    expect(screen.queryAllByTestId('health-check-item')).toHaveLength(0);
    const statuses = screen.getAllByTestId('health-section-status');
    expect(statuses[0]).toHaveAttribute('data-status', 'ok');
    expect(statuses[1]).toHaveAttribute('data-status', 'error');
  });

  it('关闭按钮、遮罩与 Escape 均调用 onClose', () => {
    const { onClose } = renderPanel();
    fireEvent.click(screen.getByTestId('health-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('health-close')).toHaveAttribute('aria-label', '关闭系统健康面板');
    expect(screen.getByTestId('health-close')).toHaveFocus();

    fireEvent.click(screen.getByTestId('health-overlay'));
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('渲染数据治理区：标题、说明、总量、按 bytes 降序的类目、可治理标记与 hint', async () => {
    renderPanel();
    expect(screen.getByRole('heading', { name: '数据治理' })).toBeInTheDocument();
    expect(
      screen.getByText(
        '管理本机存储占用；执行前先预览，确认后才会删除归档 / 备份 / 临时状态并 VACUUM 数据库'
      )
    ).toBeInTheDocument();

    const total = await screen.findByTestId('data-governance-total');
    expect(total).toHaveTextContent('2.5 KB · 5 个文件');
    expect(apiMocks.getRetentionStorage).toHaveBeenCalled();
    expect(apiMocks.getRetentionStatus).toHaveBeenCalled();

    const worktrees = screen.getByTestId('data-governance-category-worktrees');
    const logs = screen.getByTestId('data-governance-category-logs');
    expect(worktrees).toHaveTextContent('工作树');
    expect(worktrees).toHaveTextContent('2 KB');
    expect(worktrees).toHaveTextContent('2');
    expect(worktrees).toHaveTextContent('工作树看板 → 清理旧工作树');
    expect(within(worktrees).queryByText('可治理')).not.toBeInTheDocument();
    expect(logs).toHaveTextContent('运行日志');
    expect(logs).toHaveTextContent('512 B');
    expect(logs).toHaveTextContent('归档 / 轮转旧日志');
    expect(within(logs).getByText('可治理')).toBeInTheDocument();

    const items = screen.getAllByTestId(/^data-governance-category-/);
    expect(items.map((item) => item.getAttribute('data-testid'))).toEqual([
      'data-governance-category-worktrees',
      'data-governance-category-logs'
    ]);
  });

  it('预览调用 dryRun 且执行按钮仅在成功预览后启用，并展示报告', async () => {
    renderPanel();
    await screen.findByTestId('data-governance-total');
    const runButton = screen.getByTestId('data-governance-run');
    expect(runButton).toBeDisabled();

    fireEvent.click(screen.getByTestId('data-governance-preview'));
    await waitFor(() => expect(apiMocks.runRetention).toHaveBeenCalledWith({ dryRun: true }));
    const report = await screen.findByTestId('data-governance-report');
    expect(report).toHaveAttribute('role', 'status');
    expect(report).toHaveTextContent(
      '预览：可释放 2 KB（归档 2、备份 1、桥状态 3）；日志将归档 4 个 / 轮转 5 个'
    );
    expect(runButton).toBeEnabled();
  });

  it('执行按钮确认调用 dryRun=false 与 confirm=true，并在成功后重新加载快照与保留状态', async () => {
    apiMocks.getRetentionStorage
      .mockResolvedValueOnce({ ok: true, storage: makeStorage() })
      .mockResolvedValueOnce({
        ok: true,
        storage: makeStorage({ totalBytes: 512, totalFiles: 1 })
      });
    apiMocks.runRetention
      .mockResolvedValueOnce({ ok: true, report: makePreviewReport() })
      .mockResolvedValueOnce({ ok: true, report: makeRunReport() });

    renderPanel();
    await screen.findByTestId('data-governance-total');
    expect(apiMocks.getRetentionStorage).toHaveBeenCalledTimes(1);
    expect(apiMocks.getRetentionStatus).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('data-governance-preview'));
    await waitFor(() => expect(screen.getByTestId('data-governance-run')).toBeEnabled());

    fireEvent.click(screen.getByTestId('data-governance-run'));
    await waitFor(() =>
      expect(apiMocks.runRetention).toHaveBeenLastCalledWith({ dryRun: false, confirm: true })
    );
    await waitFor(() =>
      expect(screen.getByTestId('data-governance-report')).toHaveTextContent(
        '已释放 1 KB（归档 1、备份 1、桥状态 1、数据库 VACUUM 1：4 KB → 2 KB）；日志归档 2 个、轮转 3 个'
      )
    );
    await waitFor(() => expect(apiMocks.getRetentionStorage).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(apiMocks.getRetentionStatus).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId('data-governance-total')).toHaveTextContent('512 B · 1 个文件')
    );
  });

  it('运行中按钮禁用并暴露 aria-busy', async () => {
    let resolvePreview!: (value: unknown) => void;
    const pendingPreview = new Promise((resolve) => {
      resolvePreview = resolve;
    });
    apiMocks.runRetention.mockReturnValueOnce(pendingPreview);

    renderPanel();
    await screen.findByTestId('data-governance-total');
    const previewButton = screen.getByTestId('data-governance-preview');
    const runButton = screen.getByTestId('data-governance-run');
    const refreshButton = screen.getByTestId('data-governance-refresh');

    fireEvent.click(previewButton);
    expect(previewButton).toBeDisabled();
    expect(previewButton).toHaveAttribute('aria-busy', 'true');
    expect(runButton).toBeDisabled();
    expect(refreshButton).toBeDisabled();

    await act(async () => {
      resolvePreview({ ok: true, report: makePreviewReport() });
      await Promise.resolve();
    });
    await waitFor(() => expect(previewButton).toBeEnabled());
    expect(previewButton).not.toHaveAttribute('aria-busy');
  });

  it('治理区加载失败只显示治理区错误，不影响健康报告', async () => {
    apiMocks.getRetentionStorage.mockRejectedValue(new Error('storage down'));
    renderPanel();
    const alert = await screen.findByTestId('data-governance-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('数据治理加载失败');
    expect(screen.queryByTestId('health-error')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('health-check-item')).toHaveLength(6);
    expect(screen.getByRole('heading', { name: '数据验证' })).toBeInTheDocument();
  });

  it('保留状态加载失败同样只影响治理区', async () => {
    apiMocks.getRetentionStatus.mockRejectedValue(new Error('status down'));
    renderPanel();
    const alert = await screen.findByTestId('data-governance-error');
    expect(alert).toHaveTextContent('数据治理加载失败');
    expect(screen.getAllByTestId('health-check-item')).toHaveLength(6);
  });

  it('治理操作失败显示操作错误文案', async () => {
    apiMocks.runRetention.mockRejectedValue(new Error('boom'));
    renderPanel();
    await screen.findByTestId('data-governance-total');
    fireEvent.click(screen.getByTestId('data-governance-preview'));
    const alert = await screen.findByTestId('data-governance-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('数据治理操作失败，请重试');
    expect(screen.getByTestId('data-governance-run')).toBeDisabled();
  });

  it('点击 health-refresh 时并行重新加载快照与保留状态', async () => {
    renderPanel();
    await screen.findByTestId('data-governance-total');
    expect(apiMocks.getRetentionStorage).toHaveBeenCalledTimes(1);
    expect(apiMocks.getRetentionStatus).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('health-refresh'));
    await waitFor(() => expect(apiMocks.getRetentionStorage).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(apiMocks.getRetentionStatus).toHaveBeenCalledTimes(2));
  });

  it('快照无工作树占用时不渲染工作树释放区', async () => {
    apiMocks.getRetentionStorage.mockResolvedValue({
      ok: true,
      storage: makeStorage({
        totalBytes: 512,
        totalFiles: 2,
        categories: [
          {
            key: 'worktrees',
            label: '工作树',
            bytes: 0,
            files: 0,
            count: 0,
            actionable: false,
            hint: ''
          },
          {
            key: 'logs',
            label: '运行日志',
            bytes: 512,
            files: 2,
            count: 2,
            actionable: true,
            hint: '归档 / 轮转旧日志'
          }
        ]
      })
    });
    renderPanel();
    await screen.findByTestId('data-governance-total');
    expect(screen.queryByTestId('data-governance-worktrees')).not.toBeInTheDocument();
  });

  it('快照存在工作树占用时显示工作树释放区，预览调用 dryRun=true 并展示报告与启用确认释放', async () => {
    apiMocks.cleanupWorkbenchWorktrees.mockResolvedValueOnce(makeWorktreePreview());
    renderPanel();

    const section = await screen.findByTestId('data-governance-worktrees');
    expect(section).toHaveTextContent(
      '工作树占用较大时，可在此预览并释放已终结运行的工作树（与工作树看板同一套安全清理）'
    );
    const previewButton = screen.getByTestId('data-governance-worktree-preview');
    const runButton = screen.getByTestId('data-governance-worktree-run');
    expect(previewButton).toHaveTextContent('预览可释放');
    expect(runButton).toHaveTextContent('确认释放');
    expect(runButton).toBeDisabled();

    fireEvent.click(previewButton);
    await waitFor(() =>
      expect(apiMocks.cleanupWorkbenchWorktrees).toHaveBeenCalledWith({ dryRun: true })
    );
    const report = await screen.findByTestId('data-governance-worktree-report');
    expect(report).toHaveAttribute('role', 'status');
    expect(report).toHaveTextContent('可释放 3 个工作树（2 KB）、删除 2 个分支；保留活跃运行 2 个');
    expect(runButton).toBeEnabled();
  });

  it('工作树预览响应缺少 plan 时防御式回退 eligible 与缺省字段', async () => {
    apiMocks.cleanupWorkbenchWorktrees.mockResolvedValueOnce(
      makeWorktreePreview({ plan: undefined, eligible: 4, keptActive: 1 })
    );
    renderPanel();
    await screen.findByTestId('data-governance-total');
    fireEvent.click(screen.getByTestId('data-governance-worktree-preview'));
    const report = await screen.findByTestId('data-governance-worktree-report');
    expect(report).toHaveTextContent('可释放 4 个工作树（0 B）、删除 0 个分支；保留活跃运行 1 个');
  });

  it('确认释放工作树调用 dryRun=false，展示结果并重新加载快照与保留状态', async () => {
    const secondStorage = makeStorage({
      totalBytes: 512,
      totalFiles: 1,
      categories: [
        {
          key: 'worktrees',
          label: '工作树',
          bytes: 512,
          files: 1,
          count: 1,
          actionable: false,
          hint: '剩余工作树'
        }
      ]
    });
    apiMocks.getRetentionStorage
      .mockResolvedValueOnce({ ok: true, storage: makeStorage() })
      .mockResolvedValueOnce({ ok: true, storage: secondStorage });
    apiMocks.cleanupWorkbenchWorktrees
      .mockResolvedValueOnce(makeWorktreePreview())
      .mockResolvedValueOnce(makeWorktreeResult());

    renderPanel();
    await screen.findByTestId('data-governance-total');
    expect(apiMocks.getRetentionStorage).toHaveBeenCalledTimes(1);
    expect(apiMocks.getRetentionStatus).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('data-governance-worktree-preview'));
    await waitFor(() => expect(screen.getByTestId('data-governance-worktree-run')).toBeEnabled());

    fireEvent.click(screen.getByTestId('data-governance-worktree-run'));
    await waitFor(() =>
      expect(apiMocks.cleanupWorkbenchWorktrees).toHaveBeenLastCalledWith({ dryRun: false })
    );
    await waitFor(() =>
      expect(screen.getByTestId('data-governance-worktree-report')).toHaveTextContent(
        '已释放 3 个工作树、删除 2 个分支'
      )
    );
    await waitFor(() => expect(apiMocks.getRetentionStorage).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(apiMocks.getRetentionStatus).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId('data-governance-total')).toHaveTextContent('512 B · 1 个文件')
    );
    expect(screen.getByTestId('data-governance-worktree-run')).toBeDisabled();
  });

  it('工作树预览失败显示错误文案且确认按钮保持禁用', async () => {
    apiMocks.cleanupWorkbenchWorktrees.mockRejectedValueOnce(new Error('preview down'));
    renderPanel();
    await screen.findByTestId('data-governance-total');

    fireEvent.click(screen.getByTestId('data-governance-worktree-preview'));
    const alert = await screen.findByTestId('data-governance-worktree-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('工作树预览失败，请重试');
    expect(screen.getByTestId('data-governance-worktree-run')).toBeDisabled();
    expect(screen.queryByTestId('data-governance-worktree-report')).not.toBeInTheDocument();
  });

  it('工作树释放失败显示错误文案', async () => {
    apiMocks.cleanupWorkbenchWorktrees
      .mockResolvedValueOnce(makeWorktreePreview())
      .mockRejectedValueOnce(new Error('run down'));
    renderPanel();
    await screen.findByTestId('data-governance-total');

    fireEvent.click(screen.getByTestId('data-governance-worktree-preview'));
    await waitFor(() => expect(screen.getByTestId('data-governance-worktree-run')).toBeEnabled());
    fireEvent.click(screen.getByTestId('data-governance-worktree-run'));
    const alert = await screen.findByTestId('data-governance-worktree-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('工作树释放失败，请重试');
  });

  it('工作树预览与释放进行中按钮禁用并暴露 aria-busy', async () => {
    const preview = deferred<WorktreeCleanupResponse>();
    const run = deferred<WorktreeCleanupResponse>();
    apiMocks.cleanupWorkbenchWorktrees
      .mockReturnValueOnce(preview.promise)
      .mockReturnValueOnce(run.promise);
    renderPanel();
    await screen.findByTestId('data-governance-total');

    const previewButton = screen.getByTestId('data-governance-worktree-preview');
    const runButton = screen.getByTestId('data-governance-worktree-run');
    fireEvent.click(previewButton);
    expect(previewButton).toBeDisabled();
    expect(previewButton).toHaveAttribute('aria-busy', 'true');
    expect(runButton).toBeDisabled();

    await act(async () => {
      preview.resolve(makeWorktreePreview());
      await preview.promise;
    });
    await waitFor(() => expect(previewButton).toBeEnabled());
    expect(previewButton).not.toHaveAttribute('aria-busy');
    expect(runButton).toBeEnabled();

    fireEvent.click(runButton);
    expect(runButton).toBeDisabled();
    expect(runButton).toHaveAttribute('aria-busy', 'true');
    expect(previewButton).toBeDisabled();

    await act(async () => {
      run.resolve(makeWorktreeResult());
      await run.promise;
    });
    await waitFor(() => expect(previewButton).toBeEnabled());
    expect(runButton).not.toHaveAttribute('aria-busy');
    expect(runButton).toBeDisabled();
  });

  it('打开策略设置后加载并回填有效策略值，点击刷新会重新加载策略', async () => {
    apiMocks.getRetentionSettings.mockResolvedValueOnce({
      ok: true,
      settings: makePolicySettings({
        overrides: { evidenceKeepDays: 7 },
        effective: { evidenceKeepDays: 7 }
      })
    });
    renderPanel();
    await screen.findByTestId('data-governance-total');
    await waitFor(() => expect(apiMocks.getRetentionSettings).toHaveBeenCalledTimes(1));

    expect(screen.queryByTestId('retention-policy-keepRuns')).not.toBeInTheDocument();
    const openButton = screen.getByTestId('data-governance-policy-open');
    expect(openButton).toHaveTextContent('策略设置');
    fireEvent.click(openButton);

    expect(await screen.findByTestId('retention-policy-keepRuns')).toHaveValue('80');
    expect(screen.getByTestId('retention-policy-logKeepFiles')).toHaveValue('120');
    expect(screen.getByTestId('retention-policy-logArchiveDays')).toHaveValue('14');
    expect(screen.getByTestId('retention-policy-archiveKeepCount')).toHaveValue('20');
    expect(screen.getByTestId('retention-policy-archiveMaxAgeDays')).toHaveValue('60');
    expect(screen.getByTestId('retention-policy-backupMaxAgeDays')).toHaveValue('14');
    expect(screen.getByTestId('retention-policy-bridgeStateMaxAgeDays')).toHaveValue('7');
    expect(screen.getByTestId('retention-policy-evidenceKeepDays')).toHaveValue('7');
    expect(screen.getByTestId('retention-policy-vacuumDatabases')).toBeChecked();
    expect(
      screen.getByText('保存后下次清理生效；与默认值相同的项不会写入覆盖')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('data-governance-refresh'));
    await waitFor(() => expect(apiMocks.getRetentionSettings).toHaveBeenCalledTimes(2));
  });

  it('保存策略只提交与默认值不同的差异项，成功后提示并刷新表单', async () => {
    apiMocks.setRetentionSettings.mockResolvedValueOnce({
      ok: true,
      settings: makePolicySettings({
        overrides: { evidenceKeepDays: 7 },
        effective: { evidenceKeepDays: 7 }
      })
    });
    renderPanel();
    await screen.findByTestId('data-governance-total');
    fireEvent.click(screen.getByTestId('data-governance-policy-open'));
    const input = await screen.findByTestId('retention-policy-evidenceKeepDays');
    expect(input).toHaveValue('14');

    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.click(screen.getByTestId('retention-policy-save'));
    await waitFor(() =>
      expect(apiMocks.setRetentionSettings).toHaveBeenCalledWith({ evidenceKeepDays: 7 })
    );
    const saved = await screen.findByTestId('retention-policy-saved');
    expect(saved).toHaveAttribute('role', 'status');
    expect(saved).toHaveTextContent('策略已保存，下次清理生效');
    await waitFor(() =>
      expect(screen.getByTestId('retention-policy-evidenceKeepDays')).toHaveValue('7')
    );
  });

  it('保存策略保留服务端已有的其它 override 键', async () => {
    apiMocks.getRetentionSettings.mockResolvedValueOnce({
      ok: true,
      settings: makePolicySettings({
        overrides: { keepTasks: 1234, backupKeepUpdater: 2, evidenceKeepDays: 7 },
        effective: { evidenceKeepDays: 7 }
      })
    });
    apiMocks.setRetentionSettings.mockResolvedValueOnce({
      ok: true,
      settings: makePolicySettings({
        overrides: { keepTasks: 1234, backupKeepUpdater: 2, evidenceKeepDays: 5 },
        effective: { evidenceKeepDays: 5 }
      })
    });
    renderPanel();
    await screen.findByTestId('data-governance-total');
    fireEvent.click(screen.getByTestId('data-governance-policy-open'));
    const input = await screen.findByTestId('retention-policy-evidenceKeepDays');
    await waitFor(() => expect(input).toHaveValue('7'));

    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('retention-policy-save'));
    await waitFor(() =>
      expect(apiMocks.setRetentionSettings).toHaveBeenCalledWith({
        keepTasks: 1234,
        backupKeepUpdater: 2,
        evidenceKeepDays: 5
      })
    );
  });

  it('清空数字输入视为使用默认并移除该覆盖项', async () => {
    apiMocks.getRetentionSettings.mockResolvedValueOnce({
      ok: true,
      settings: makePolicySettings({
        overrides: { evidenceKeepDays: 7 },
        effective: { evidenceKeepDays: 7 }
      })
    });
    renderPanel();
    await screen.findByTestId('data-governance-total');
    fireEvent.click(screen.getByTestId('data-governance-policy-open'));
    const input = await screen.findByTestId('retention-policy-evidenceKeepDays');
    await waitFor(() => expect(input).toHaveValue('7'));

    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(screen.getByTestId('retention-policy-save'));
    await waitFor(() => expect(apiMocks.setRetentionSettings).toHaveBeenCalledWith({}));
  });

  it('恢复默认提交空覆盖并刷新表单与提示', async () => {
    apiMocks.getRetentionSettings.mockResolvedValueOnce({
      ok: true,
      settings: makePolicySettings({
        overrides: { evidenceKeepDays: 7 },
        effective: { evidenceKeepDays: 7 }
      })
    });
    apiMocks.setRetentionSettings.mockResolvedValueOnce({
      ok: true,
      settings: makePolicySettings()
    });
    renderPanel();
    await screen.findByTestId('data-governance-total');
    fireEvent.click(screen.getByTestId('data-governance-policy-open'));
    const input = await screen.findByTestId('retention-policy-evidenceKeepDays');
    await waitFor(() => expect(input).toHaveValue('7'));

    const reset = screen.getByTestId('retention-policy-reset');
    expect(reset).toHaveTextContent('恢复默认');
    fireEvent.click(reset);
    await waitFor(() => expect(apiMocks.setRetentionSettings).toHaveBeenCalledWith({}));
    await waitFor(() =>
      expect(screen.getByTestId('retention-policy-evidenceKeepDays')).toHaveValue('14')
    );
    expect(await screen.findByTestId('retention-policy-saved')).toHaveTextContent(
      '策略已保存，下次清理生效'
    );
  });

  it('策略前端校验失败时不发请求并提示不合法', async () => {
    renderPanel();
    await screen.findByTestId('data-governance-total');
    fireEvent.click(screen.getByTestId('data-governance-policy-open'));
    const input = await screen.findByTestId('retention-policy-evidenceKeepDays');

    for (const raw of ['abc', '1.5', '3651']) {
      fireEvent.change(input, { target: { value: raw } });
      fireEvent.click(screen.getByTestId('retention-policy-save'));
      const error = await screen.findByTestId('retention-policy-error');
      expect(error).toHaveAttribute('role', 'alert');
      expect(error).toHaveTextContent('不合法');
      expect(apiMocks.setRetentionSettings).not.toHaveBeenCalled();
    }
  });

  it('策略保存失败显示错误提示', async () => {
    apiMocks.setRetentionSettings.mockRejectedValueOnce(new Error('save down'));
    renderPanel();
    await screen.findByTestId('data-governance-total');
    fireEvent.click(screen.getByTestId('data-governance-policy-open'));
    const input = await screen.findByTestId('retention-policy-evidenceKeepDays');
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.click(screen.getByTestId('retention-policy-save'));
    const error = await screen.findByTestId('retention-policy-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('保存失败，请重试');
    expect(screen.queryByTestId('retention-policy-saved')).not.toBeInTheDocument();
  });

  it('恢复默认失败显示错误提示', async () => {
    apiMocks.setRetentionSettings.mockRejectedValueOnce(new Error('reset down'));
    renderPanel();
    await screen.findByTestId('data-governance-total');
    fireEvent.click(screen.getByTestId('data-governance-policy-open'));
    await screen.findByTestId('retention-policy-reset');
    fireEvent.click(screen.getByTestId('retention-policy-reset'));
    const error = await screen.findByTestId('retention-policy-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('保存失败，请重试');
  });

  it('策略保存进行中按钮禁用并暴露 aria-busy', async () => {
    const pendingSave = deferred<unknown>();
    apiMocks.setRetentionSettings.mockReturnValueOnce(pendingSave.promise);
    renderPanel();
    await screen.findByTestId('data-governance-total');
    fireEvent.click(screen.getByTestId('data-governance-policy-open'));
    const input = await screen.findByTestId('retention-policy-evidenceKeepDays');
    fireEvent.change(input, { target: { value: '7' } });

    const save = screen.getByTestId('retention-policy-save');
    const reset = screen.getByTestId('retention-policy-reset');
    fireEvent.click(save);
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute('aria-busy', 'true');
    expect(reset).toBeDisabled();

    await act(async () => {
      pendingSave.resolve({
        ok: true,
        settings: makePolicySettings({ overrides: { evidenceKeepDays: 7 } })
      });
      await pendingSave.promise;
    });
    await waitFor(() => expect(save).toBeEnabled());
    expect(save).not.toHaveAttribute('aria-busy');
  });

  it('策略表单显示并回填待验收归档两项（7/14），拦截非法值并只提交差异项', async () => {
    renderPanel();
    await screen.findByTestId('data-governance-total');
    fireEvent.click(screen.getByTestId('data-governance-policy-open'));
    const logInput = await screen.findByTestId('retention-policy-approvalLogArchiveDays');
    const worktreeInput = screen.getByTestId('retention-policy-approvalWorktreeArchiveDays');
    expect(logInput).toHaveValue('7');
    expect(worktreeInput).toHaveValue('14');
    expect(screen.getByText('待验收/审批日志归档天数（0=关闭）')).toBeInTheDocument();
    expect(screen.getByText('待验收/审批工作树归档天数（0=关闭）')).toBeInTheDocument();

    for (const raw of ['-1', '366']) {
      fireEvent.change(logInput, { target: { value: raw } });
      fireEvent.click(screen.getByTestId('retention-policy-save'));
      const error = await screen.findByTestId('retention-policy-error');
      expect(error).toHaveAttribute('role', 'alert');
      expect(error).toHaveTextContent('不合法');
    }
    expect(apiMocks.setRetentionSettings).not.toHaveBeenCalled();

    fireEvent.change(logInput, { target: { value: '3' } });
    fireEvent.change(worktreeInput, { target: { value: '30' } });
    fireEvent.click(screen.getByTestId('retention-policy-save'));
    await waitFor(() =>
      expect(apiMocks.setRetentionSettings).toHaveBeenCalledWith({
        approvalLogArchiveDays: 3,
        approvalWorktreeArchiveDays: 30
      })
    );
  });

  it('恢复默认同步回填待验收归档两项为 7/14 并提交空覆盖', async () => {
    apiMocks.getRetentionSettings.mockResolvedValueOnce({
      ok: true,
      settings: makePolicySettings({
        overrides: { approvalLogArchiveDays: 3, approvalWorktreeArchiveDays: 30 },
        effective: { approvalLogArchiveDays: 3, approvalWorktreeArchiveDays: 30 }
      })
    });
    renderPanel();
    await screen.findByTestId('data-governance-total');
    fireEvent.click(screen.getByTestId('data-governance-policy-open'));
    const logInput = await screen.findByTestId('retention-policy-approvalLogArchiveDays');
    const worktreeInput = screen.getByTestId('retention-policy-approvalWorktreeArchiveDays');
    await waitFor(() => expect(logInput).toHaveValue('3'));
    expect(worktreeInput).toHaveValue('30');

    fireEvent.click(screen.getByTestId('retention-policy-reset'));
    await waitFor(() => expect(apiMocks.setRetentionSettings).toHaveBeenCalledWith({}));
    await waitFor(() =>
      expect(screen.getByTestId('retention-policy-approvalLogArchiveDays')).toHaveValue('7')
    );
    expect(screen.getByTestId('retention-policy-approvalWorktreeArchiveDays')).toHaveValue('14');
  });

  it('治理历史为空（history 为空数组）时显示空态文案', async () => {
    renderPanel();
    await screen.findByTestId('data-governance-total');
    const section = screen.getByTestId('data-governance-history-section');
    expect(within(section).getByTestId('data-governance-history-empty')).toHaveTextContent(
      '暂无治理历史'
    );
    expect(
      within(section).queryByTestId('data-governance-history-summary')
    ).not.toBeInTheDocument();
    expect(screen.queryAllByTestId('data-governance-history-bar')).toHaveLength(0);
  });

  it('storage 响应缺少 history 字段时按空处理', async () => {
    apiMocks.getRetentionStorage.mockResolvedValueOnce({ ok: true, storage: makeStorage() });
    renderPanel();
    await screen.findByTestId('data-governance-total');
    expect(screen.getByTestId('data-governance-history-section')).toBeInTheDocument();
    expect(screen.getByTestId('data-governance-history-empty')).toHaveTextContent('暂无治理历史');
    expect(screen.queryAllByTestId('data-governance-history-bar')).toHaveLength(0);
  });

  it('治理历史非空时渲染摘要、最近 12 条升序迷你条与 cleanup 样式和 title', async () => {
    const baseTs = Date.UTC(2026, 11, 29, 4, 0, 0);
    const entries: RetentionHistoryEntry[] = Array.from({ length: 15 }, (_, index) =>
      makeHistoryEntry({
        ts: new Date(baseTs + index * 60_000).toISOString(),
        kind: index === 12 ? 'cleanup' : 'snapshot',
        totalBytes: (index + 1) * 1024,
        totalFiles: index + 1,
        freedBytes: index === 12 ? 2048 : 0
      })
    );
    apiMocks.getRetentionStorage.mockResolvedValueOnce({
      ok: true,
      storage: makeStorage(),
      history: entries
    });
    renderPanel();
    await screen.findByTestId('data-governance-total');
    const section = screen.getByTestId('data-governance-history-section');
    const summary = within(section).getByTestId('data-governance-history-summary');
    expect(summary).toHaveTextContent(
      '共 15 条记录：最近 15 KB，较最早 +14 KB（+1400%）；最近清理释放 2 KB'
    );
    expect(within(section).queryByTestId('data-governance-history-empty')).not.toBeInTheDocument();

    const bars = within(section).getAllByTestId('data-governance-history-bar');
    expect(bars).toHaveLength(12);
    const visible = entries.slice(-12);
    expect(bars[0].getAttribute('title')).toContain(formatHistoryTime(visible[0].ts));
    expect(bars[0].getAttribute('title')).toContain(formatBytes(visible[0].totalBytes));
    expect(bars[0].getAttribute('title')).not.toContain('清理释放');
    expect(bars[bars.length - 1].getAttribute('title')).toContain(
      formatHistoryTime(entries[14].ts)
    );
    expect(bars[bars.length - 1].style.height).toBe('100%');

    const cleanupBar = bars.find((bar) => bar.classList.contains('is-cleanup'));
    expect(cleanupBar).toBeDefined();
    expect(cleanupBar?.getAttribute('title')).toContain(formatHistoryTime(entries[12].ts));
    expect(cleanupBar?.getAttribute('title')).toContain(formatBytes(entries[12].totalBytes));
    expect(cleanupBar?.getAttribute('title')).toContain('· 清理释放 2 KB');
    expect(cleanupBar).toHaveAttribute('data-kind', 'cleanup');
  });

  it('预览与执行报告含审批归档字段时追加对应文案', async () => {
    apiMocks.runRetention
      .mockResolvedValueOnce({
        ok: true,
        report: makePreviewReport({
          approvalLogsWouldArchive: 2,
          approvalWorktreesWouldArchive: 1
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        report: makeRunReport({
          approvalLogsArchived: 3,
          approvalWorktreesArchived: 2
        })
      });
    renderPanel();
    await screen.findByTestId('data-governance-total');
    fireEvent.click(screen.getByTestId('data-governance-preview'));
    await waitFor(() =>
      expect(screen.getByTestId('data-governance-report')).toHaveTextContent(
        '预览：可释放 2 KB（归档 2、备份 1、桥状态 3）；日志将归档 4 个 / 轮转 5 个；审批日志将归档 2 个；审批工作树将归档 1 个'
      )
    );
    fireEvent.click(screen.getByTestId('data-governance-run'));
    await waitFor(() =>
      expect(screen.getByTestId('data-governance-report')).toHaveTextContent(
        '已释放 1 KB（归档 1、备份 1、桥状态 1、数据库 VACUUM 1：4 KB → 2 KB）；日志归档 2 个、轮转 3 个、审批日志归档 3 个、审批工作树归档 2 个'
      )
    );
  });

  it('留存策略加载失败只影响策略区，不阻塞快照与清理', async () => {
    apiMocks.getRetentionSettings.mockRejectedValueOnce(new Error('settings down'));
    renderPanel();

    const error = await screen.findByTestId('data-governance-policy-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('留存策略加载失败');
    expect(await screen.findByTestId('data-governance-total')).toHaveTextContent(
      '2.5 KB · 5 个文件'
    );
    expect(screen.getByTestId('data-governance-worktrees')).toBeInTheDocument();
    expect(screen.queryByTestId('data-governance-error')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('health-check-item')).toHaveLength(6);

    fireEvent.click(screen.getByTestId('data-governance-preview'));
    await waitFor(() => expect(apiMocks.runRetention).toHaveBeenCalledWith({ dryRun: true }));
    expect(screen.queryByTestId('data-governance-error')).not.toBeInTheDocument();
  });
});
