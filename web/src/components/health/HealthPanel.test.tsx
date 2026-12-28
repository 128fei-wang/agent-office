import { type ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RetentionRunReport, RetentionStorageSnapshot } from '../../api/types';
import { HealthPanel } from './HealthPanel';
import { formatGeneratedAt, type HealthReport } from './healthUtils';

const apiMocks = vi.hoisted(() => ({
  getRetentionStorage: vi.fn(),
  getRetentionStatus: vi.fn(),
  runRetention: vi.fn()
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
  apiMocks.getRetentionStorage.mockResolvedValue({ ok: true, storage: makeStorage() });
  apiMocks.getRetentionStatus.mockResolvedValue({ ok: true, retention: { configured: true } });
  apiMocks.runRetention.mockResolvedValue({ ok: true, report: makePreviewReport() });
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
});
