import type { ComponentProps } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionAuditEntry } from './permissionPanelsUtils';
import { PermissionAuditPanel } from './PermissionAuditPanel';

const apiMocks = vi.hoisted(() => ({
  getAgentSessionAudit: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: apiMocks
}));

function makeAudit(overrides: Partial<PermissionAuditEntry> = {}): PermissionAuditEntry {
  return {
    seq: 1,
    ts: '2026-12-19T09:00:00',
    auditId: 'audit-1',
    sessionId: 'sess-1',
    workspaceId: 'ws-1',
    event: 'requested',
    toolKey: 'Bash',
    risk: 'low',
    resourcePreview: 'ls -la',
    requestId: 'req-1',
    prevHash: '',
    hash: 'hash-1',
    ...overrides
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderPanel(overrides: Partial<ComponentProps<typeof PermissionAuditPanel>> = {}) {
  const props: ComponentProps<typeof PermissionAuditPanel> = {
    sessionId: 'sess-1',
    open: true,
    onClose: vi.fn(),
    ...overrides
  };
  return {
    props,
    ...render(<PermissionAuditPanel {...props} />)
  };
}

function visibleEntryIds(): string[] {
  return screen
    .queryAllByTestId(/^permission-audit-entry-/)
    .map((node) => String(node.getAttribute('data-testid')).replace('permission-audit-entry-', ''));
}

beforeEach(() => {
  vi.resetAllMocks();
  apiMocks.getAgentSessionAudit.mockResolvedValue({ ok: true, entries: [] });
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('PermissionAuditPanel', () => {
  it('open=false 时返回 null 且不请求审计', () => {
    const view = renderPanel({ open: false });
    expect(view.container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('permission-audit-panel')).not.toBeInTheDocument();
    expect(apiMocks.getAgentSessionAudit).not.toHaveBeenCalled();
  });

  it('打开后立即 loading，按时间倒序展示字段并仅陈述服务端链状态', async () => {
    const pending = deferred<unknown>();
    apiMocks.getAgentSessionAudit.mockReturnValue(pending.promise);

    renderPanel();

    expect(apiMocks.getAgentSessionAudit).toHaveBeenCalledWith('sess-1', { limit: 50 });
    expect(screen.getByTestId('permission-audit-panel')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('permission-audit-loading')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('permission-audit-close')).toHaveFocus();

    await act(async () => {
      pending.resolve({
        ok: true,
        entries: [
          makeAudit({
            seq: 1,
            ts: '2026-12-19T09:00:00',
            auditId: 'audit-old',
            event: 'requested',
            toolKey: 'Bash',
            risk: 'low',
            scope: 'session',
            requestId: 'req-1',
            resourcePreview: 'ls -la',
            prevHash: '',
            hash: 'hash-1'
          }),
          makeAudit({
            seq: 2,
            ts: '2026-12-19T10:30:00',
            auditId: 'audit-rule',
            event: 'rule_created',
            decision: 'allow',
            toolKey: 'Edit',
            risk: 'medium',
            scope: 'project',
            requestId: 'req-rule',
            ruleId: 'rule-1',
            resourcePreview: 'src/config.ts',
            prevHash: 'hash-1',
            hash: 'hash-2'
          }),
          makeAudit({
            seq: 3,
            ts: '2026-12-19T11:45:00',
            auditId: 'audit-new',
            event: 'resolved',
            decision: 'allow',
            toolKey: 'Read',
            risk: 'high',
            scope: 'once',
            requestId: 'req-3',
            resourcePreview: 'README.md',
            prevHash: 'hash-2',
            hash: 'hash-3'
          })
        ]
      });
      await Promise.resolve();
    });

    await screen.findByTestId('permission-audit-list');
    expect(visibleEntryIds()).toEqual(['audit-new', 'audit-rule', 'audit-old']);

    const status = screen.getByTestId('permission-audit-chain-status');
    expect(status).toHaveTextContent('已加载 3 条');
    expect(status).toHaveTextContent('最新 auditId：audit-new');
    expect(status).toHaveTextContent('链状态：未提供校验结果');
    expect(status).not.toHaveTextContent('服务端校验通过');

    const newest = screen.getByTestId('permission-audit-entry-audit-new');
    expect(newest).toHaveTextContent('决定');
    expect(newest).toHaveTextContent('2026-12-19 11:45:00');
    expect(newest).toHaveTextContent('Read');
    expect(newest).toHaveTextContent('允许');
    expect(newest).toHaveTextContent('高风险');
    expect(newest).toHaveTextContent('仅本次');
    expect(newest).toHaveTextContent('req-3');
    expect(newest).toHaveTextContent('README.md');

    const old = screen.getByTestId('permission-audit-entry-audit-old');
    expect(old).toHaveTextContent('请求');
    expect(old).toHaveTextContent('Bash');
    expect(old).toHaveTextContent('低风险');
    expect(old).toHaveTextContent('本会话');
    expect(old).toHaveTextContent('req-1');
    expect(old).toHaveTextContent('ls -la');

    const rule = screen.getByTestId('permission-audit-entry-audit-rule');
    expect(rule).toHaveTextContent('规则创建');
    expect(rule).toHaveTextContent('rule-1');
    expect(screen.getByTestId('permission-audit-panel')).not.toHaveAttribute('aria-busy');
  });

  it('空响应展示暂无权限审计', async () => {
    apiMocks.getAgentSessionAudit.mockResolvedValueOnce({ ok: true, entries: [] });
    renderPanel();

    const empty = await screen.findByTestId('permission-audit-empty');
    expect(empty).toHaveTextContent('暂无权限审计');
    expect(screen.queryByTestId('permission-audit-list')).not.toBeInTheDocument();
    expect(screen.getByTestId('permission-audit-chain-status')).toHaveTextContent('已加载 0 条');
  });

  it('初始失败展示错误与重试，重试时立即 loading 并恢复数据', async () => {
    const retryPending = deferred<unknown>();
    apiMocks.getAgentSessionAudit
      .mockRejectedValueOnce(new Error('audit unavailable'))
      .mockReturnValueOnce(retryPending.promise);

    renderPanel();

    const error = await screen.findByTestId('permission-audit-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('审计加载失败，请重试');
    expect(error).not.toHaveTextContent('audit unavailable');

    fireEvent.click(screen.getByTestId('permission-audit-retry'));
    expect(screen.getByTestId('permission-audit-loading')).toHaveAttribute('aria-busy', 'true');
    expect(apiMocks.getAgentSessionAudit).toHaveBeenCalledTimes(2);

    await act(async () => {
      retryPending.resolve({
        ok: true,
        entries: [makeAudit({ auditId: 'audit-recovered' })]
      });
      await Promise.resolve();
    });

    expect(await screen.findByTestId('permission-audit-entry-audit-recovered')).toBeInTheDocument();
    expect(screen.queryByTestId('permission-audit-error')).not.toBeInTheDocument();
  });

  it('筛选全部/允许/拒绝/自动放行/规则，并对零匹配展示筛选空态', async () => {
    apiMocks.getAgentSessionAudit.mockResolvedValueOnce({
      ok: true,
      entries: [
        makeAudit({
          auditId: 'audit-allow',
          seq: 5,
          ts: '2026-12-19T13:00:00',
          event: 'resolved',
          decision: 'allow'
        }),
        makeAudit({
          auditId: 'audit-deny',
          seq: 4,
          ts: '2026-12-19T12:00:00',
          event: 'resolved',
          decision: 'deny'
        }),
        makeAudit({
          auditId: 'audit-auto',
          seq: 3,
          ts: '2026-12-19T11:00:00',
          event: 'resolved',
          decision: 'auto_allow',
          ruleId: 'rule-1'
        }),
        makeAudit({
          auditId: 'audit-created',
          seq: 2,
          ts: '2026-12-19T10:00:00',
          event: 'rule_created',
          ruleId: 'rule-1'
        }),
        makeAudit({
          auditId: 'audit-revoked',
          seq: 1,
          ts: '2026-12-19T09:00:00',
          event: 'rule_revoked',
          ruleId: 'rule-1'
        })
      ]
    });

    renderPanel();
    await screen.findByTestId('permission-audit-list');
    expect(visibleEntryIds()).toEqual([
      'audit-allow',
      'audit-deny',
      'audit-auto',
      'audit-created',
      'audit-revoked'
    ]);

    fireEvent.click(screen.getByTestId('permission-audit-filter-allow'));
    expect(visibleEntryIds()).toEqual(['audit-allow']);
    expect(screen.getByTestId('permission-audit-filter-allow')).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    fireEvent.click(screen.getByTestId('permission-audit-filter-deny'));
    expect(visibleEntryIds()).toEqual(['audit-deny']);

    fireEvent.click(screen.getByTestId('permission-audit-filter-auto_allow'));
    expect(visibleEntryIds()).toEqual(['audit-auto']);

    fireEvent.click(screen.getByTestId('permission-audit-filter-rules'));
    expect(visibleEntryIds()).toEqual(['audit-created', 'audit-revoked']);

    fireEvent.click(screen.getByTestId('permission-audit-filter-all'));
    expect(visibleEntryIds()).toHaveLength(5);
  });

  it('筛选无匹配时保留筛选控件并展示筛选空态', async () => {
    apiMocks.getAgentSessionAudit.mockResolvedValueOnce({
      ok: true,
      entries: [makeAudit({ auditId: 'audit-allow', decision: 'allow', event: 'resolved' })]
    });
    renderPanel();
    await screen.findByTestId('permission-audit-entry-audit-allow');

    fireEvent.click(screen.getByTestId('permission-audit-filter-deny'));
    expect(screen.getByTestId('permission-audit-empty')).toHaveTextContent('当前筛选暂无审计记录');
    expect(screen.queryByTestId('permission-audit-list')).not.toBeInTheDocument();
  });

  it('按 cursor 加载更多，立即禁用防重复并合并去重', async () => {
    const pageTwo = deferred<unknown>();
    const pageOne = makeAudit({
      auditId: 'audit-3',
      seq: 3,
      ts: '2026-12-19T11:00:00',
      event: 'resolved',
      decision: 'allow'
    });
    const pageTwoEntry = makeAudit({
      auditId: 'audit-2',
      seq: 2,
      ts: '2026-12-19T10:00:00',
      event: 'requested'
    });
    const pageThreeEntry = makeAudit({
      auditId: 'audit-1',
      seq: 1,
      ts: '2026-12-19T09:00:00',
      event: 'requested'
    });

    apiMocks.getAgentSessionAudit
      .mockResolvedValueOnce({
        ok: true,
        entries: [pageOne],
        nextCursor: 10,
        chainValid: true
      })
      .mockReturnValueOnce(pageTwo.promise)
      .mockResolvedValueOnce({
        ok: true,
        entries: [pageThreeEntry],
        nextCursor: null,
        chainValid: true
      });

    renderPanel();
    await screen.findByTestId('permission-audit-entry-audit-3');

    const loadMore = screen.getByTestId('permission-audit-load-more');
    expect(loadMore).toBeEnabled();
    expect(loadMore).toHaveTextContent('加载更多');
    expect(screen.getByTestId('permission-audit-chain-status')).toHaveTextContent(
      '链状态：服务端校验通过'
    );

    fireEvent.click(loadMore);
    fireEvent.click(loadMore);

    expect(apiMocks.getAgentSessionAudit).toHaveBeenCalledTimes(2);
    expect(apiMocks.getAgentSessionAudit).toHaveBeenNthCalledWith(2, 'sess-1', {
      limit: 50,
      cursor: 10
    });
    expect(loadMore).toBeDisabled();
    expect(loadMore).toHaveAttribute('aria-busy', 'true');
    expect(loadMore).toHaveTextContent('加载中…');
    expect(screen.getByTestId('permission-audit-panel')).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      pageTwo.resolve({
        ok: true,
        entries: [pageTwoEntry, pageOne],
        nextCursor: 5,
        chainValid: true
      });
      await Promise.resolve();
    });

    await waitFor(() => expect(loadMore).toBeEnabled());
    expect(visibleEntryIds()).toEqual(['audit-3', 'audit-2']);
    expect(screen.getByTestId('permission-audit-chain-status')).toHaveTextContent('已加载 2 条');

    fireEvent.click(loadMore);
    await waitFor(() => expect(visibleEntryIds()).toEqual(['audit-3', 'audit-2', 'audit-1']));
    expect(apiMocks.getAgentSessionAudit).toHaveBeenNthCalledWith(3, 'sess-1', {
      limit: 50,
      cursor: 5
    });
    expect(screen.queryByTestId('permission-audit-load-more')).not.toBeInTheDocument();
  });

  it('加载更多失败时保留已加载页，重试后继续追加', async () => {
    const pageTwoRetry = deferred<unknown>();
    apiMocks.getAgentSessionAudit
      .mockResolvedValueOnce({
        ok: true,
        entries: [makeAudit({ auditId: 'audit-new', seq: 2, ts: '2026-12-19T10:00:00' })],
        nextCursor: 2
      })
      .mockRejectedValueOnce(new Error('page failed'))
      .mockReturnValueOnce(pageTwoRetry.promise);

    renderPanel();
    await screen.findByTestId('permission-audit-entry-audit-new');
    fireEvent.click(screen.getByTestId('permission-audit-load-more'));

    const error = await screen.findByTestId('permission-audit-error');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('审计加载失败，请重试');
    expect(screen.getByTestId('permission-audit-entry-audit-new')).toBeInTheDocument();
    expect(screen.getByTestId('permission-audit-load-more')).toBeDisabled();

    fireEvent.click(screen.getByTestId('permission-audit-retry'));
    expect(apiMocks.getAgentSessionAudit).toHaveBeenCalledTimes(3);
    expect(apiMocks.getAgentSessionAudit).toHaveBeenNthCalledWith(3, 'sess-1', {
      limit: 50,
      cursor: 2
    });
    expect(screen.getByTestId('permission-audit-load-more')).toHaveAttribute('aria-busy', 'true');

    await act(async () => {
      pageTwoRetry.resolve({
        ok: true,
        entries: [makeAudit({ auditId: 'audit-old', seq: 1, ts: '2026-12-19T09:00:00' })],
        nextCursor: null
      });
      await Promise.resolve();
    });

    await waitFor(() => expect(visibleEntryIds()).toEqual(['audit-new', 'audit-old']));
    expect(screen.queryByTestId('permission-audit-error')).not.toBeInTheDocument();
  });

  it('服务端明确返回 chainValid=false 时显示链路异常与断点，但继续展示原文', async () => {
    apiMocks.getAgentSessionAudit.mockResolvedValueOnce({
      ok: true,
      entries: [makeAudit({ auditId: 'audit-broken' })],
      chainValid: false,
      brokenAt: 4
    });

    renderPanel();
    await screen.findByTestId('permission-audit-entry-audit-broken');

    const status = screen.getByTestId('permission-audit-chain-status');
    expect(status).toHaveClass('is-invalid');
    expect(status).toHaveTextContent('审计链异常，仍可查看原文');
    expect(status).toHaveTextContent('断点 4');
    expect(screen.getByTestId('permission-audit-entry-audit-broken')).toBeInTheDocument();
  });

  it('关闭按钮与 Escape 调用 onClose', async () => {
    const onClose = vi.fn();
    renderPanel({ onClose });
    await screen.findByTestId('permission-audit-empty');

    fireEvent.click(screen.getByTestId('permission-audit-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
