import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorktreeCard } from './WorktreeCard';
import type { WorktreeCardData, WorktreeStatus } from './worktreeUtils';

function makeCard(overrides: Partial<WorktreeCardData> = {}): WorktreeCardData {
  return {
    id: 'card-1',
    codeRunId: 'cr-1',
    workspaceId: 'ws-1',
    workspaceName: '工作区一',
    title: '修复登录回跳',
    status: 'working',
    ...overrides
  };
}

afterEach(() => {
  cleanup();
});

describe('WorktreeCard', () => {
  it('展示状态、原因、标题、Agent、分支、PR 外链、批注与时间，并触发两个回调', () => {
    const card = makeCard({
      id: 'k1',
      title: '实现工作树看板',
      status: 'blocked',
      statusReason: 'gate_open',
      agentName: 'Claude Code',
      model: 'claude-opus-5',
      branch: 'ao/worktree-board',
      prUrl: 'https://github.com/org/repo/pull/7',
      pr: {
        url: 'https://github.com/org/repo/pull/7',
        state: 'OPEN',
        mergeable: 'MERGEABLE',
        checks: { total: 3, passing: 2, failing: 0, pending: 1 }
      },
      commentsCount: 3,
      updatedAt: new Date(Date.now() - 5 * 60_000 - 2_000).toISOString()
    });
    const onOpen = vi.fn();
    const onOpenDiff = vi.fn();
    const onOpenDelivery = vi.fn();
    render(
      <WorktreeCard
        card={card}
        onOpen={onOpen}
        onOpenDiff={onOpenDiff}
        onOpenDelivery={onOpenDelivery}
      />
    );

    const root = screen.getByTestId('worktree-card-k1');
    expect(root).toHaveClass('ao-worktree-card');
    expect(root).toHaveAttribute('data-status', 'blocked');
    expect(screen.getByTestId('worktree-card-status')).toHaveTextContent('需处理');
    expect(screen.getByTestId('worktree-card-reason')).toHaveTextContent('等待回答');
    expect(root).toHaveTextContent('实现工作树看板');
    expect(root).toHaveTextContent('Claude Code');
    expect(root).toHaveTextContent('claude-opus-5');
    expect(root).toHaveTextContent('ao/worktree-board');
    expect(screen.getByTestId('worktree-card-comments')).toHaveTextContent('3 条批注');
    expect(screen.getByTestId('worktree-card-time')).toHaveTextContent('5 分钟前');

    const link = screen.getByRole('link', { name: '检查 2/3 通过' });
    expect(link).toHaveAttribute('href', 'https://github.com/org/repo/pull/7');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noreferrer');
    fireEvent.click(link);
    expect(onOpen).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('worktree-card-open-k1'));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(card);

    const diff = screen.getByTestId('worktree-card-diff-k1');
    expect(diff).toHaveTextContent('查看改动');
    fireEvent.click(diff);
    expect(onOpenDiff).toHaveBeenCalledTimes(1);
    expect(onOpenDiff).toHaveBeenCalledWith(card);
    expect(onOpen).toHaveBeenCalledTimes(1);

    const delivery = screen.getByTestId('worktree-card-delivery-k1');
    expect(delivery).toHaveTextContent('交付卡');
    fireEvent.click(delivery);
    expect(onOpenDelivery).toHaveBeenCalledTimes(1);
    expect(onOpenDelivery).toHaveBeenCalledWith('cr-1');
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('无 diff 回调、无批注、非 http(s) PR 链接时降级展示', () => {
    const card = makeCard({
      id: 'k2',
      status: 'review',
      statusReason: 'unknown_reason',
      prUrl: 'javascript:alert(1)',
      pr: { state: 'OPEN' },
      commentsCount: 0,
      branch: '',
      agentName: '',
      model: '',
      updatedAt: undefined,
      createdAt: undefined
    });
    render(<WorktreeCard card={card} />);

    const root = screen.getByTestId('worktree-card-k2');
    expect(root).toHaveAttribute('data-status', 'review');
    expect(screen.getByTestId('worktree-card-status')).toHaveTextContent('待验收');
    expect(screen.queryByTestId('worktree-card-reason')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-diff-k2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-comments')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-time')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-branch')).not.toBeInTheDocument();
    expect(screen.queryByTestId('worktree-card-agent')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByTestId('worktree-card-pr')).toHaveTextContent('PR 已创建');
    expect(screen.getByTestId('worktree-card-pr').tagName).not.toBe('A');

    fireEvent.click(screen.getByTestId('worktree-card-open-k2'));
  });

  it('http(s) prUrl 渲染外链，非 http(s) 或缺少 prUrl 时不渲染外链', () => {
    const withPr = makeCard({
      id: 'k3',
      prUrl: 'https://github.com/org/repo/pull/9',
      pr: {
        url: 'https://github.com/org/repo/pull/9',
        state: 'MERGED'
      }
    });
    const { rerender } = render(<WorktreeCard card={withPr} />);
    const link = screen.getByRole('link', { name: '已合并' });
    expect(link).toHaveAttribute('href', 'https://github.com/org/repo/pull/9');

    rerender(
      <WorktreeCard
        card={makeCard({
          id: 'k3',
          prUrl: undefined,
          pr: { url: 'https://github.com/org/repo/pull/9', state: 'MERGED' }
        })}
      />
    );
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByTestId('worktree-card-pr')).toHaveTextContent('已合并');

    rerender(<WorktreeCard card={makeCard({ id: 'k3', pr: null, prUrl: undefined })} />);
    expect(screen.queryByTestId('worktree-card-pr')).not.toBeInTheDocument();
  });

  it('缺少 codeRunId 或未提供 onOpenDelivery 时不显示交付卡按钮', () => {
    const { rerender } = render(
      <WorktreeCard card={makeCard({ id: 'd1', codeRunId: '' })} onOpenDelivery={vi.fn()} />
    );
    expect(screen.queryByTestId('worktree-card-delivery-d1')).not.toBeInTheDocument();

    rerender(<WorktreeCard card={makeCard({ id: 'd2', codeRunId: 'cr-2' })} />);
    expect(screen.queryByTestId('worktree-card-delivery-d2')).not.toBeInTheDocument();
  });

  it('六种状态都有对应字形与中文标签', () => {
    const expected: Array<[WorktreeStatus, string]> = [
      ['working', '进行中'],
      ['blocked', '需处理'],
      ['review', '待验收'],
      ['done', '已完成'],
      ['failed', '失败'],
      ['idle', '空闲']
    ];
    for (const [status, label] of expected) {
      const { unmount } = render(
        <WorktreeCard card={makeCard({ id: `s-${status}`, status, title: `${status} 任务` })} />
      );
      const root = screen.getByTestId(`worktree-card-s-${status}`);
      expect(root).toHaveAttribute('data-status', status);
      expect(screen.getByTestId('worktree-card-status')).toHaveTextContent(label);
      unmount();
    }
  });
});
