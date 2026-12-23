import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeliveryCard } from './DeliveryCard';
import {
  buildDeliverySummary,
  buildReworkFeedback,
  type DeliveryData,
  type DeliveryVerdict
} from './deliveryUtils';

type DeliveryOverrides = {
  target?: Partial<DeliveryData['target']>;
  diff?: Partial<DeliveryData['diff']>;
  checks?: Partial<Omit<DeliveryData['checks'], 'tests'>> & {
    tests?: Partial<DeliveryData['checks']['tests']>;
  };
  comments?: Partial<DeliveryData['comments']>;
  annotations?: Partial<DeliveryData['annotations']>;
  verdicts?: DeliveryVerdict[];
  rework?: Partial<DeliveryData['rework']>;
  evidence?: DeliveryData['evidence'];
  actions?: DeliveryData['actions'];
};

const PR_URL = 'https://github.com/org/repo/pull/7';
const COMMIT_SHA = 'abcdef1234567890abcdef1234567890abcdef12';

function makeDelivery(overrides: DeliveryOverrides = {}): DeliveryData {
  return {
    target: {
      codeRunId: 'cr-123',
      workspaceId: 'ws-1',
      title: '实现交付卡组件',
      agentKind: 'claude',
      model: 'claude-opus-5',
      status: 'review',
      branch: 'ao/cr-123',
      worktree: '/tmp/wt-123',
      createdAt: '2026-12-23T01:00:00Z',
      endedAt: '2026-12-23T02:00:00Z',
      mainSessionId: 'ms-1',
      ...overrides.target
    },
    diff: {
      scope: 'turn',
      files: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
      filesChanged: 3,
      additions: 12,
      deletions: 4,
      truncated: false,
      ...overrides.diff
    },
    checks: {
      commit: COMMIT_SHA,
      pushedAt: '2026-12-23T02:10:00Z',
      pushedRemote: 'origin',
      prUrl: PR_URL,
      prWatch: {
        id: 'pw-1',
        prUrl: PR_URL,
        enabled: true,
        lastActionAt: '2026-12-23T02:30:00Z',
        lastActionInfo: { fingerprint: 'abc' },
        lastError: '检查脚本超时'
      },
      ...overrides.checks,
      tests: {
        command: 'pnpm --dir web test',
        outputTail: 'line1\nline2\nall tests passed',
        ...overrides.checks?.tests
      }
    },
    comments: { total: 3, open: 1, sent: 2, ...overrides.comments },
    annotations: { count: 4, ...overrides.annotations },
    verdicts: overrides.verdicts ?? [],
    rework: { attempts: 0, max: 3, history: [], ...overrides.rework },
    evidence: overrides.evidence ?? [
      { id: 'diff', label: '改动', value: '3 个文件 +12 -4' },
      { id: 'tests', label: '测试', value: 'pnpm --dir web test' },
      { id: 'commit', label: 'Commit', value: 'abcdef12' },
      { id: 'pr', label: 'PR', value: PR_URL }
    ],
    actions: overrides.actions ?? [
      { id: 'copy_summary', label: '复制摘要' },
      { id: 'open_worker', label: '查看 Worker 详情' },
      { id: 'open_pr', label: '打开 PR', url: PR_URL }
    ]
  };
}

function makeVerdict(overrides: Partial<DeliveryVerdict> = {}): DeliveryVerdict {
  return {
    id: 'v-1',
    verdict: 'request_changes',
    summary: '缺少边界测试',
    findings: [{ severity: 'major', file: 'src/a.js', line: 3, body: '请补充空输入测试' }],
    provider: 'openai',
    model: 'gpt-4o',
    tokensIn: 120,
    tokensOut: 80,
    createdAt: '2026-12-23T03:00:00Z',
    ...overrides
  };
}

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const originalExecCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');

function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, 'clipboard', {
    value,
    configurable: true,
    writable: true
  });
}

function restoreClipboard(): void {
  if (originalClipboard) {
    Object.defineProperty(navigator, 'clipboard', originalClipboard);
  } else {
    delete (navigator as unknown as Record<string, unknown>).clipboard;
  }
}

function setExecCommand(value: unknown): void {
  Object.defineProperty(document, 'execCommand', {
    value,
    configurable: true,
    writable: true
  });
}

function restoreExecCommand(): void {
  if (originalExecCommand) {
    Object.defineProperty(document, 'execCommand', originalExecCommand);
  } else {
    delete (document as unknown as Record<string, unknown>).execCommand;
  }
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  restoreClipboard();
  restoreExecCommand();
});

describe('DeliveryCard states', () => {
  it('loading 显示加载文案', () => {
    render(<DeliveryCard delivery={null} loading />);
    expect(screen.getByTestId('delivery-card')).toHaveAttribute('data-state', 'loading');
    expect(screen.getByText('加载交付卡…')).toBeInTheDocument();
    expect(screen.queryByText('暂无交付信息')).not.toBeInTheDocument();
  });

  it('error 显示错误文本并可重试；无 onRetry 时不显示重试按钮', () => {
    const onRetry = vi.fn();
    const { unmount } = render(
      <DeliveryCard delivery={null} error="加载交付失败：网络错误" onRetry={onRetry} />
    );
    expect(screen.getByTestId('delivery-card')).toHaveAttribute('data-state', 'error');
    expect(screen.getByText('加载交付失败：网络错误')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    unmount();

    render(<DeliveryCard delivery={null} error="加载交付失败" />);
    expect(screen.getByText('加载交付失败')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument();
  });

  it('无 loading/error 且无数据时显示空态', () => {
    render(<DeliveryCard delivery={null} />);
    expect(screen.getByTestId('delivery-card')).toHaveAttribute('data-state', 'empty');
    expect(screen.getByText('暂无交付信息')).toBeInTheDocument();
  });
});

describe('DeliveryCard content', () => {
  it('完整数据渲染头部、摘要、改动、检查、评论、证据与操作', () => {
    render(
      <DeliveryCard
        delivery={makeDelivery()}
        onClose={vi.fn()}
        onOpenWorker={vi.fn()}
        onOpenPr={vi.fn()}
      />
    );

    expect(screen.getByTestId('delivery-card')).toHaveAttribute('data-state', 'ready');
    expect(screen.getByText('交付卡')).toBeInTheDocument();
    expect(screen.getByTestId('delivery-title')).toHaveTextContent('实现交付卡组件');
    expect(screen.getByTestId('delivery-status')).toHaveTextContent('待验收');
    expect(screen.getByTestId('delivery-meta-run')).toHaveTextContent('cr-123');
    expect(screen.getByTestId('delivery-meta-branch')).toHaveTextContent('ao/cr-123');
    expect(screen.getByTestId('delivery-meta-agent')).toHaveTextContent('claude');
    expect(screen.getByTestId('delivery-meta-agent')).toHaveTextContent('claude-opus-5');

    expect(screen.getByTestId('delivery-diff-stats')).toHaveTextContent('3 个文件 +12 -4');
    expect(screen.getByTestId('delivery-diff-scope')).toHaveTextContent('本轮改动');
    const files = screen.getByTestId('delivery-diff-files');
    expect(files).toHaveTextContent('src/a.ts');
    expect(files).toHaveTextContent('src/b.ts');
    expect(files).toHaveTextContent('src/c.ts');
    expect(screen.queryByTestId('delivery-diff-truncated')).not.toBeInTheDocument();

    expect(screen.getByTestId('delivery-commit')).toHaveTextContent('abcdef12');
    expect(screen.getByTestId('delivery-commit')).not.toHaveTextContent(COMMIT_SHA);
    expect(screen.getByTestId('delivery-push')).toHaveTextContent('origin');
    expect(screen.getByTestId('delivery-push')).toHaveTextContent('2026-12-23T02:10:00Z');
    expect(screen.getByTestId('delivery-pr-open')).toHaveTextContent('打开 PR');
    expect(screen.getByTestId('delivery-pr-watch')).toBeInTheDocument();
    expect(screen.getByTestId('delivery-pr-watch-state')).toHaveTextContent('已启用');
    expect(screen.getByTestId('delivery-pr-watch-at')).toHaveTextContent('2026-12-23T02:30:00Z');
    expect(screen.getByTestId('delivery-pr-watch-error')).toHaveTextContent('检查脚本超时');

    expect(screen.getByTestId('delivery-test-command')).toHaveTextContent('pnpm --dir web test');
    expect(screen.getByTestId('delivery-test-output')).toHaveTextContent('all tests passed');

    expect(screen.getByTestId('delivery-comments')).toHaveTextContent(
      '评论 3 · 待处理 1 · 已送达 2'
    );
    expect(screen.getByTestId('delivery-annotations')).toHaveTextContent('批注 4 条');

    expect(screen.getAllByTestId('delivery-evidence-item')).toHaveLength(4);
    expect(screen.getByText('改动：3 个文件 +12 -4')).toBeInTheDocument();
    expect(screen.getByText('测试：pnpm --dir web test')).toBeInTheDocument();
    expect(screen.getByText('Commit：abcdef12')).toBeInTheDocument();
    expect(screen.getByText(`PR：${PR_URL}`)).toBeInTheDocument();

    expect(screen.getByTestId('delivery-action-copy_summary')).toHaveTextContent('复制摘要');
    expect(screen.getByTestId('delivery-action-open_worker')).toHaveTextContent('查看 Worker 详情');
    expect(screen.getByTestId('delivery-action-open_pr')).toHaveTextContent('打开 PR');
  });

  it('truncated 显示提示，文件列表最多 50 个', () => {
    const files = Array.from(
      { length: 60 },
      (_, index) => `src/file-${String(index).padStart(2, '0')}.ts`
    );
    render(
      <DeliveryCard
        delivery={makeDelivery({
          diff: { files, filesChanged: 60, additions: 100, deletions: 20, truncated: true }
        })}
      />
    );

    expect(screen.getByTestId('delivery-diff-truncated')).toHaveTextContent('改动过大，仅显示摘要');
    const items = screen.getByTestId('delivery-diff-files').querySelectorAll('li');
    expect(items).toHaveLength(50);
    expect(items[0]).toHaveTextContent('src/file-00.ts');
    expect(items[49]).toHaveTextContent('src/file-49.ts');
    expect(screen.queryByText('src/file-50.ts')).not.toBeInTheDocument();
  });

  it('测试输出按尾部保留 1200 字符，不保留开头', () => {
    const outputTail = `HEAD-MARKER${'x'.repeat(1300)}TAIL-MARKER`;
    render(
      <DeliveryCard
        delivery={makeDelivery({
          checks: { tests: { command: 'npm test', outputTail } }
        })}
      />
    );
    const pre = screen.getByTestId('delivery-test-output');
    expect(pre.textContent).toHaveLength(1200);
    expect(pre.textContent).toContain('TAIL-MARKER');
    expect(pre.textContent).not.toContain('HEAD-MARKER');
  });

  it('缺省字段显示降级文案且省略空区块', () => {
    render(
      <DeliveryCard
        delivery={makeDelivery({
          target: { title: '', codeRunId: 'cr-fallback', agentKind: '', model: '' },
          diff: { files: [], filesChanged: 0, additions: 0, deletions: 0 },
          checks: {
            commit: '',
            pushedRemote: '',
            pushedAt: '',
            prUrl: '',
            prWatch: null,
            tests: { command: '', outputTail: '' }
          },
          evidence: [],
          actions: []
        })}
      />
    );

    expect(screen.getByTestId('delivery-title')).toHaveTextContent('cr-fallback');
    expect(screen.getByTestId('delivery-meta-agent')).toHaveTextContent('—');
    expect(screen.getByTestId('delivery-diff-stats')).toHaveTextContent('0 个文件 +0 -0');
    expect(screen.queryByTestId('delivery-diff-files')).not.toBeInTheDocument();
    expect(screen.getByTestId('delivery-commit')).toHaveTextContent('未提交');
    expect(screen.getByTestId('delivery-push')).toHaveTextContent('未推送');
    expect(screen.getByTestId('delivery-pr-empty')).toHaveTextContent('未创建 PR');
    expect(screen.queryByTestId('delivery-pr-open')).not.toBeInTheDocument();
    expect(screen.queryByTestId('delivery-pr-watch')).not.toBeInTheDocument();
    expect(screen.getByTestId('delivery-test-command')).toHaveTextContent('未记录测试命令');
    expect(screen.queryByTestId('delivery-test-output')).not.toBeInTheDocument();
    expect(screen.getByText('暂无证据')).toBeInTheDocument();
    expect(screen.queryByTestId('delivery-actions')).not.toBeInTheDocument();
  });

  it('PR 看护停用显示「已停用」，非 http(s) PR 链接不渲染按钮', () => {
    render(
      <DeliveryCard
        delivery={makeDelivery({
          checks: {
            prUrl: 'javascript:alert(1)',
            prWatch: {
              id: 'pw-2',
              prUrl: '',
              enabled: false,
              lastActionAt: '',
              lastActionInfo: {},
              lastError: ''
            }
          },
          actions: [{ id: 'copy_summary', label: '复制摘要' }]
        })}
      />
    );

    expect(screen.getByTestId('delivery-pr-watch-state')).toHaveTextContent('已停用');
    expect(screen.getByTestId('delivery-pr-empty')).toHaveTextContent('javascript:alert(1)');
    expect(screen.queryByTestId('delivery-pr-open')).not.toBeInTheDocument();
  });

  it('六种状态标签都能渲染对应中文徽标', () => {
    const expected: Array<[string, string]> = [
      ['review', '待验收'],
      ['done', '已完成'],
      ['failed', '失败'],
      ['waiting_approval', '待验收'],
      ['working', '进行中'],
      ['blocked', '已阻塞'],
      ['idle', '空闲']
    ];
    for (const [status, label] of expected) {
      const { unmount } = render(<DeliveryCard delivery={makeDelivery({ target: { status } })} />);
      expect(screen.getByTestId('delivery-status')).toHaveTextContent(label);
      unmount();
    }
  });
});

describe('DeliveryCard interactions', () => {
  it('点击复制摘要调用 copyText 并显示「已复制」约 2 秒', async () => {
    vi.useFakeTimers();
    const delivery = makeDelivery();
    const copyText = vi.fn(() => undefined);
    render(<DeliveryCard delivery={delivery} copyText={copyText} />);

    fireEvent.click(screen.getByTestId('delivery-action-copy_summary'));
    expect(copyText).toHaveBeenCalledTimes(1);
    expect(copyText).toHaveBeenCalledWith(buildDeliverySummary(delivery));

    await flushMicrotasks();
    expect(screen.getByTestId('delivery-copied')).toHaveTextContent('已复制');
    expect(screen.getByTestId('delivery-action-copy_summary')).toHaveTextContent('复制摘要');

    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(screen.getByTestId('delivery-copied')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByTestId('delivery-copied')).not.toBeInTheDocument();
  });

  it('copyText 抛错时不崩溃并仍显示「已复制」', async () => {
    const copyText = vi.fn(() => {
      throw new Error('copy failed');
    });
    render(<DeliveryCard delivery={makeDelivery()} copyText={copyText} />);
    fireEvent.click(screen.getByTestId('delivery-action-copy_summary'));
    await waitFor(() => expect(screen.getByTestId('delivery-copied')).toBeInTheDocument());
  });

  it('未传 copyText 时默认使用 navigator.clipboard.writeText', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    const delivery = makeDelivery();
    render(<DeliveryCard delivery={delivery} />);

    fireEvent.click(screen.getByTestId('delivery-action-copy_summary'));
    await waitFor(() => expect(screen.getByTestId('delivery-copied')).toBeInTheDocument());
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(buildDeliverySummary(delivery));
  });

  it('剪贴板 API 失败时降级文本域 + execCommand', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    const execCommand = vi.fn(() => true);
    setClipboard({ writeText });
    setExecCommand(execCommand);
    render(<DeliveryCard delivery={makeDelivery()} />);

    fireEvent.click(screen.getByTestId('delivery-action-copy_summary'));
    await waitFor(() => expect(screen.getByTestId('delivery-copied')).toBeInTheDocument());
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.querySelector('.ao-delivery-card__clipboard-proxy')).not.toBeInTheDocument();
  });

  it('剪贴板与 execCommand 均不可用时静默成功并显示「已复制」', async () => {
    setClipboard(undefined);
    setExecCommand(undefined);
    render(<DeliveryCard delivery={makeDelivery()} />);

    fireEvent.click(screen.getByTestId('delivery-action-copy_summary'));
    await waitFor(() => expect(screen.getByTestId('delivery-copied')).toBeInTheDocument());
  });

  it('PR 按钮与打开 PR 操作优先调用 onOpenPr', () => {
    const onOpenPr = vi.fn();
    render(<DeliveryCard delivery={makeDelivery()} onOpenPr={onOpenPr} />);

    fireEvent.click(screen.getByTestId('delivery-pr-open'));
    expect(onOpenPr).toHaveBeenCalledTimes(1);
    expect(onOpenPr).toHaveBeenCalledWith(PR_URL);

    fireEvent.click(screen.getByTestId('delivery-action-open_pr'));
    expect(onOpenPr).toHaveBeenCalledTimes(2);
    expect(onOpenPr).toHaveBeenLastCalledWith(PR_URL);
  });

  it('无 onOpenPr 时 PR 按钮回退 window.open', () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    render(<DeliveryCard delivery={makeDelivery()} />);

    fireEvent.click(screen.getByTestId('delivery-pr-open'));
    expect(openSpy).toHaveBeenCalledWith(PR_URL, '_blank', 'noopener,noreferrer');
  });

  it('查看 Worker 详情调用 onOpenWorker(codeRunId)', () => {
    const onOpenWorker = vi.fn();
    render(<DeliveryCard delivery={makeDelivery()} onOpenWorker={onOpenWorker} />);

    fireEvent.click(screen.getByTestId('delivery-action-open_worker'));
    expect(onOpenWorker).toHaveBeenCalledTimes(1);
    expect(onOpenWorker).toHaveBeenCalledWith('cr-123');
  });

  it('未提供 onReview/onRequestRework 时不渲染 AI 审阅区', () => {
    render(
      <DeliveryCard
        delivery={makeDelivery({
          verdicts: [makeVerdict()],
          rework: { attempts: 1, max: 3, history: [] }
        })}
      />
    );
    expect(screen.queryByTestId('delivery-ai-review-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('delivery-ai-review')).not.toBeInTheDocument();
    expect(screen.queryByTestId('delivery-request-rework')).not.toBeInTheDocument();
    expect(screen.queryByTestId('delivery-verdict')).not.toBeInTheDocument();
    expect(screen.queryByTestId('delivery-rework-progress')).not.toBeInTheDocument();
  });

  it('onClose 存在时渲染关闭按钮并触发回调，否则不渲染', () => {
    const onClose = vi.fn();
    const { unmount } = render(<DeliveryCard delivery={makeDelivery()} onClose={onClose} />);
    const close = screen.getByRole('button', { name: '关闭交付卡' });
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();

    render(<DeliveryCard delivery={makeDelivery()} />);
    expect(screen.queryByRole('button', { name: '关闭交付卡' })).not.toBeInTheDocument();
  });
});

describe('DeliveryCard AI review and rework', () => {
  it('点击 AI 审阅调用 onReview，reviewing 时显示审阅中并禁用', () => {
    const onReview = vi.fn();
    const { rerender } = render(<DeliveryCard delivery={makeDelivery()} onReview={onReview} />);

    const button = screen.getByTestId('delivery-ai-review');
    expect(button).toHaveTextContent('AI 审阅');
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onReview).toHaveBeenCalledTimes(1);
    expect(onReview).toHaveBeenCalledWith();

    rerender(<DeliveryCard delivery={makeDelivery()} onReview={onReview} reviewing />);
    const busy = screen.getByTestId('delivery-ai-review');
    expect(busy).toHaveTextContent('AI 审阅中…');
    expect(busy).toBeDisabled();
    fireEvent.click(busy);
    expect(onReview).toHaveBeenCalledTimes(1);
  });

  it('reviewError 与 reworkError 展示中文错误文本', () => {
    render(
      <DeliveryCard
        delivery={makeDelivery()}
        onReview={vi.fn()}
        onRequestRework={vi.fn()}
        reviewError="未配置可用的 AI 审阅 Provider，请先在设置中配置 Provider"
        reworkError="返工次数已达上限"
      />
    );
    const reviewAlert = screen.getByTestId('delivery-review-error');
    expect(reviewAlert).toHaveAttribute('role', 'alert');
    expect(reviewAlert).toHaveTextContent('未配置可用的 AI 审阅 Provider');
    const reworkAlert = screen.getByTestId('delivery-rework-error');
    expect(reworkAlert).toHaveAttribute('role', 'alert');
    expect(reworkAlert).toHaveTextContent('返工次数已达上限');
  });

  it('verdict 列表最新在前，渲染 findings、provider/model、tokens 与时间', () => {
    const older = makeVerdict({
      id: 'v-old',
      verdict: 'approve',
      summary: '整体可接受',
      findings: [],
      provider: 'anthropic',
      model: 'claude-sonnet',
      tokensIn: 10,
      tokensOut: 5,
      createdAt: '2026-12-23T01:00:00Z'
    });
    const newer = makeVerdict();
    render(
      <DeliveryCard delivery={makeDelivery({ verdicts: [older, newer] })} onReview={vi.fn()} />
    );

    const cards = screen.getAllByTestId('delivery-verdict');
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveTextContent('需修改');
    expect(cards[0]).toHaveTextContent('缺少边界测试');
    expect(cards[0]).toHaveTextContent('[major] src/a.js:3 请补充空输入测试');
    expect(cards[0]).toHaveTextContent('openai/gpt-4o');
    expect(cards[0]).toHaveTextContent('tokens 120 / 80');
    expect(cards[0]).toHaveTextContent('2026-12-23T03:00:00Z');

    expect(cards[1]).toHaveTextContent('通过');
    expect(cards[1]).toHaveTextContent('整体可接受');
    expect(cards[1]).toHaveTextContent('无具体问题');
    expect(cards[1]).not.toHaveTextContent('[major]');
    expect(cards[1]).toHaveTextContent('anthropic/claude-sonnet');
    expect(cards[1]).toHaveTextContent('tokens 10 / 5');
  });

  it('点击发回返工携带最新 verdict 反馈文本；无 verdict 时传 undefined', () => {
    const onRequestRework = vi.fn();
    const older = makeVerdict({ id: 'v-old', verdict: 'comment', summary: '旧建议' });
    const newer = makeVerdict({ id: 'v-new', verdict: 'request_changes', summary: '新问题' });
    const { unmount } = render(
      <DeliveryCard
        delivery={makeDelivery({
          verdicts: [older, newer],
          rework: { attempts: 1, max: 3, history: [] }
        })}
        onReview={vi.fn()}
        onRequestRework={onRequestRework}
      />
    );

    fireEvent.click(screen.getByTestId('delivery-request-rework'));
    expect(onRequestRework).toHaveBeenCalledTimes(1);
    expect(onRequestRework).toHaveBeenCalledWith(buildReworkFeedback(newer));
    unmount();

    const second = vi.fn();
    render(
      <DeliveryCard
        delivery={makeDelivery({ verdicts: [], rework: { attempts: 0, max: 3, history: [] } })}
        onReview={vi.fn()}
        onRequestRework={second}
      />
    );
    fireEvent.click(screen.getByTestId('delivery-request-rework'));
    expect(second).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledWith(undefined);
  });

  it('reworking 或 attempts >= max 时禁用一个发回返工并显示进度、预算、历史与升级提示', () => {
    const delivery = makeDelivery({
      rework: {
        attempts: 3,
        max: 3,
        budgetTokens: 1000,
        spentTokens: 900,
        escalated: true,
        escalatedAt: '2026-12-23T05:00:00Z',
        history: [
          { at: '2026-12-23T01:00:00Z', newCodeRunId: 'cr-1' },
          { at: '2026-12-23T02:00:00Z', error: '启动失败' },
          { at: '2026-12-23T03:00:00Z', newCodeRunId: 'cr-2' },
          { at: '2026-12-23T04:00:00Z', newCodeRunId: 'cr-3' }
        ]
      }
    });
    const { rerender } = render(
      <DeliveryCard delivery={delivery} onReview={vi.fn()} onRequestRework={vi.fn()} />
    );

    const progress = screen.getByTestId('delivery-rework-progress');
    expect(progress).toHaveTextContent('返工 3/3');
    expect(progress).toHaveTextContent('已用 900 / 1000 tokens');
    const history = screen.getAllByTestId('delivery-rework-history-item');
    expect(history).toHaveLength(3);
    expect(screen.getByTestId('delivery-rework-history')).not.toHaveTextContent('cr-1');
    expect(screen.getByTestId('delivery-rework-history')).toHaveTextContent('cr-3');
    expect(screen.getByTestId('delivery-rework-history')).toHaveTextContent('cr-2');
    expect(screen.getByTestId('delivery-rework-history')).toHaveTextContent('启动失败');
    expect(screen.getByTestId('delivery-rework-escalated')).toHaveTextContent(
      '返工已达上限，已升级到 Needs You'
    );
    expect(screen.getByTestId('delivery-request-rework')).toBeDisabled();

    rerender(
      <DeliveryCard
        delivery={makeDelivery({ rework: { attempts: 0, max: 3, history: [] } })}
        onReview={vi.fn()}
        onRequestRework={vi.fn()}
        reworking
      />
    );
    expect(screen.getByTestId('delivery-request-rework')).toBeDisabled();
    expect(screen.queryByTestId('delivery-rework-escalated')).not.toBeInTheDocument();
    expect(screen.getByTestId('delivery-rework-progress')).toHaveTextContent('返工 0/3');
    expect(screen.getByTestId('delivery-rework-progress')).toHaveTextContent('已用 0 tokens');
  });

  it('actions 中的 ai_review/request_rework 复用同一套回调', () => {
    const onReview = vi.fn();
    const onRequestRework = vi.fn();
    render(
      <DeliveryCard
        delivery={makeDelivery({
          verdicts: [makeVerdict()],
          actions: [
            { id: 'ai_review', label: 'AI 审阅' },
            { id: 'request_rework', label: '发回返工' }
          ]
        })}
        onReview={onReview}
        onRequestRework={onRequestRework}
      />
    );
    fireEvent.click(screen.getByTestId('delivery-action-ai_review'));
    expect(onReview).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('delivery-action-request_rework'));
    expect(onRequestRework).toHaveBeenCalledTimes(1);
  });
});
