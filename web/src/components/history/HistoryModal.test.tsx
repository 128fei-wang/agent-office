import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryModal, type HistoryModalProps } from './HistoryModal';

const { getRunHistoryMock } = vi.hoisted(() => ({
  getRunHistoryMock: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: {
    getRunHistory: getRunHistoryMock
  }
}));

function makeProps(overrides: Partial<HistoryModalProps> = {}): HistoryModalProps {
  return {
    open: true,
    runId: 'run-1',
    handoffs: [
      { id: 'handoff-1', reason: 'retry' },
      { id: 'handoff-2', reason: 'followup' }
    ],
    initialHandoffId: 'handoff-1',
    onClose: vi.fn(),
    ...overrides
  };
}

describe('HistoryModal', () => {
  beforeEach(() => {
    getRunHistoryMock.mockReset();
  });

  it('加载 records、handoff 摘要、omittedItems 与预算/截断信息，安全展示长文', async () => {
    const longText = `<script>alert('x')</script>${'长历史内容'.repeat(100)}`;
    getRunHistoryMock.mockResolvedValueOnce({
      records: [
        {
          recordId: 'rec-1',
          kind: 'worker',
          label: 'Worker 摘要',
          at: '2026-12-16T10:00:00.000Z',
          offset: 0,
          chars: 2200,
          text: longText,
          truncated: true
        },
        {
          recordId: 'rec-2',
          kind: 'coordinator',
          label: '协调者结论',
          offset: 0,
          chars: 12,
          text: '结论：可以继续',
          truncated: false
        }
      ],
      total: 2,
      cursor: 0,
      nextCursor: null,
      handoff: {
        id: 'handoff-1',
        reason: 'retry',
        summary: '迁移摘要：保留约束并继续修复',
        budgetTokens: 1600,
        estimatedTokens: 1200,
        budgetSatisfied: true,
        truncated: true,
        omitted: { truncated: true, count: 2, omittedChars: 900 }
      },
      omittedItems: [
        { section: 'worker.log', omittedChars: 500, offset: 120 },
        { section: 'task.spec', omittedChars: 400, offset: 20 }
      ]
    });

    render(<HistoryModal {...makeProps()} />);
    const dialog = screen.getByRole('dialog', { name: '历史回读与检索' });

    await waitFor(() => {
      expect(getRunHistoryMock).toHaveBeenCalledWith('run-1', {
        handoffId: 'handoff-1',
        cursor: 0,
        limit: 8,
        maxChars: 1600
      });
      expect(screen.getAllByTestId('history-record')).toHaveLength(2);
    });

    expect(dialog.textContent).toContain("<script>alert('x')</script>");
    expect(dialog.querySelector('script')).toBeNull();
    const records = screen.getAllByTestId('history-record');
    const first = records[0];
    expect(first).toHaveTextContent('Worker');
    expect(first).toHaveTextContent('Worker 摘要');
    expect(first).toHaveTextContent('有界预览');
    expect(first.querySelector('time')).toBeInTheDocument();
    expect(within(first).getByText('展开完整预览')).toBeInTheDocument();
    expect(records[1]).toHaveTextContent('协调者');
    expect(records[1]).toHaveTextContent('结论：可以继续');

    const handoff = screen.getByTestId('history-handoff');
    expect(handoff).toHaveTextContent('handoff-1');
    expect(handoff).toHaveTextContent('重试迁移');
    expect(handoff).toHaveTextContent('迁移摘要：保留约束并继续修复');
    expect(handoff).toHaveTextContent('预算 1200 / 1600 tokens');
    expect(handoff).toHaveTextContent('已截断');

    const omitted = screen.getByTestId('history-omitted');
    expect(omitted).toHaveTextContent('worker.log');
    expect(omitted).toHaveTextContent('省略 500 字');
    expect(omitted).toHaveTextContent('偏移 120');

    expect(screen.getByText('共 2 条记录')).toBeInTheDocument();
    expect(screen.getByText('每页 8 条 · 单条最多 1600 字符')).toBeInTheDocument();
    expect(screen.getByText('有界预览 · 已截断，可回读')).toBeInTheDocument();
  });

  it('提交全文检索时立即显示 loading，使用搜索参数并纯文本高亮 matches', async () => {
    let resolveSearch!: (value: Record<string, unknown>) => void;
    getRunHistoryMock
      .mockResolvedValueOnce({
        records: [
          { recordId: 'rec-1', kind: 'task', label: '任务', offset: 0, chars: 20, text: '任务记录' }
        ],
        total: 1,
        cursor: 0,
        nextCursor: null
      })
      .mockReturnValueOnce(
        new Promise<Record<string, unknown>>((resolve) => {
          resolveSearch = resolve;
        })
      );
    render(<HistoryModal {...makeProps()} />);
    await waitFor(() => expect(screen.getAllByTestId('history-record')).toHaveLength(1));

    const searchInput = screen.getByLabelText('检索完整原始历史');
    fireEvent.change(searchInput, { target: { value: '约束' } });
    fireEvent.click(screen.getByRole('button', { name: '检索全文' }));

    expect(getRunHistoryMock).toHaveBeenCalledTimes(2);
    expect(getRunHistoryMock).toHaveBeenNthCalledWith(2, 'run-1', {
      handoffId: 'handoff-1',
      query: '约束',
      cursor: 0,
      limit: 20,
      maxChars: 3000
    });
    expect(screen.getByTestId('history-modal')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: '检索中…' })).toBeDisabled();
    expect(searchInput).toBeDisabled();

    resolveSearch({
      matches: [
        {
          recordId: 'rec-2',
          kind: 'worker',
          label: '执行计划',
          offset: 42,
          start: 30,
          end: 200,
          chars: 500,
          preview: '必须遵守的约束和 <b>原始标记</b>'
        }
      ],
      total: 1,
      cursor: 0,
      nextCursor: null
    });

    const match = await screen.findByTestId('history-match');
    expect(match.querySelector('mark')).toHaveTextContent('约束');
    expect(match.querySelector('b')).toBeNull();
    expect(match.textContent).toContain('<b>原始标记</b>');
    expect(match).toHaveTextContent('命中偏移 42');
    expect(screen.getByRole('status')).toHaveTextContent('全文检索“约束”：共 1 处匹配');
    expect(screen.getByTestId('history-modal')).not.toHaveAttribute('aria-busy');
  });

  it('空查询不请求；预览与检索失败展示 role=alert 并可重试，空结果显示清晰空态', async () => {
    getRunHistoryMock
      .mockRejectedValueOnce(new Error('history_unavailable (503)：历史服务不可用'))
      .mockResolvedValueOnce({
        records: [
          {
            recordId: 'rec-1',
            kind: 'task',
            label: '已恢复记录',
            offset: 0,
            chars: 24,
            text: '恢复后的预览记录'
          }
        ],
        total: 1,
        cursor: 0,
        nextCursor: null
      })
      .mockRejectedValueOnce(new Error('search_failed (502)：检索失败'))
      .mockResolvedValueOnce({ matches: [], total: 0, cursor: 0, nextCursor: null });
    render(<HistoryModal {...makeProps()} />);

    await waitFor(() => {
      expect(screen.getByTestId('history-error')).toHaveTextContent('history_unavailable (503)');
    });
    fireEvent.click(screen.getByRole('button', { name: '重试读取' }));
    await waitFor(() =>
      expect(screen.getByTestId('history-record')).toHaveTextContent('已恢复记录')
    );
    expect(screen.queryByTestId('history-error')).not.toBeInTheDocument();

    const input = screen.getByLabelText('检索完整原始历史');
    fireEvent.click(screen.getByRole('button', { name: '检索全文' }));
    expect(screen.getByTestId('history-error')).toHaveTextContent('请输入关键词后再检索');
    expect(getRunHistoryMock).toHaveBeenCalledTimes(2);

    fireEvent.change(input, { target: { value: '约束' } });
    fireEvent.click(screen.getByRole('button', { name: '检索全文' }));
    await waitFor(() => {
      expect(screen.getByTestId('history-error')).toHaveTextContent('search_failed (502)');
    });
    expect(screen.getByRole('button', { name: '重试检索' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: '重新检索' }));
    await waitFor(() => {
      expect(screen.queryByTestId('history-error')).not.toBeInTheDocument();
      expect(screen.getByText('没有匹配“约束”的原始历史记录。')).toBeInTheDocument();
    });
    expect(getRunHistoryMock).toHaveBeenCalledTimes(4);
    expect(getRunHistoryMock).toHaveBeenLastCalledWith('run-1', {
      handoffId: 'handoff-1',
      query: '约束',
      cursor: 0,
      limit: 20,
      maxChars: 3000
    });
  });

  it('按 nextCursor 加载更多并追加去重，游标不前进时停止继续请求', async () => {
    let resolveMore!: (value: Record<string, unknown>) => void;
    getRunHistoryMock
      .mockResolvedValueOnce({
        records: [
          {
            recordId: 'rec-1',
            kind: 'task',
            label: '记录一',
            offset: 0,
            chars: 10,
            text: '第一页一'
          },
          {
            recordId: 'rec-2',
            kind: 'task',
            label: '记录二',
            offset: 0,
            chars: 10,
            text: '第一页二'
          }
        ],
        total: 5,
        cursor: 0,
        nextCursor: 2
      })
      .mockReturnValueOnce(
        new Promise<Record<string, unknown>>((resolve) => {
          resolveMore = resolve;
        })
      );
    render(<HistoryModal {...makeProps({ handoffs: [], initialHandoffId: '' })} />);
    await waitFor(() => expect(screen.getAllByTestId('history-record')).toHaveLength(2));

    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    expect(getRunHistoryMock).toHaveBeenNthCalledWith(2, 'run-1', {
      cursor: 2,
      limit: 8,
      maxChars: 1600
    });
    expect(screen.getByRole('button', { name: '加载中…' })).toBeDisabled();

    resolveMore({
      records: [
        {
          recordId: 'rec-2',
          kind: 'task',
          label: '记录二',
          offset: 0,
          chars: 10,
          text: '重复记录'
        },
        { recordId: 'rec-3', kind: 'task', label: '记录三', offset: 0, chars: 10, text: '新记录' }
      ],
      total: 5,
      cursor: 2,
      nextCursor: 2
    });

    await waitFor(() => {
      expect(screen.getAllByTestId('history-record')).toHaveLength(3);
    });
    expect(screen.getByText('新记录')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '加载更多' })).not.toBeInTheDocument();
    expect(getRunHistoryMock).toHaveBeenCalledTimes(2);
  });

  it('按 recordId、offset、maxChars 回读原始片段，并可用 nextOffset 继续读取下一段', async () => {
    let resolveNextChunk!: (value: Record<string, unknown>) => void;
    getRunHistoryMock
      .mockResolvedValueOnce({
        records: [
          { recordId: 'rec-1', kind: 'task', label: '任务', offset: 0, chars: 20, text: '预览' }
        ],
        total: 1,
        cursor: 0,
        nextCursor: null
      })
      .mockResolvedValueOnce({
        matches: [
          {
            recordId: 'rec-1',
            kind: 'worker',
            label: 'Worker 摘要',
            offset: 500,
            start: 420,
            end: 900,
            chars: 1500,
            preview: '包含 约束 的命中片段'
          }
        ],
        total: 1,
        cursor: 0,
        nextCursor: null
      })
      .mockResolvedValueOnce({
        records: [
          {
            recordId: 'rec-1',
            kind: 'worker',
            label: 'Worker 摘要',
            offset: 500,
            chars: 1500,
            text: '第一段包含约束',
            nextOffset: 900
          }
        ]
      })
      .mockReturnValueOnce(
        new Promise<Record<string, unknown>>((resolve) => {
          resolveNextChunk = resolve;
        })
      );
    render(<HistoryModal {...makeProps()} />);
    await waitFor(() => expect(screen.getAllByTestId('history-record')).toHaveLength(1));

    fireEvent.change(screen.getByLabelText('检索完整原始历史'), { target: { value: '约束' } });
    fireEvent.click(screen.getByRole('button', { name: '检索全文' }));
    const match = await screen.findByTestId('history-match');

    fireEvent.click(within(match).getByRole('button', { name: /回读 Worker 摘要 字符偏移 500/ }));
    expect(getRunHistoryMock).toHaveBeenNthCalledWith(3, 'run-1', {
      handoffId: 'handoff-1',
      recordId: 'rec-1',
      offset: 500,
      maxChars: 2600
    });
    const detail = await screen.findByTestId('history-detail');
    expect(detail).toHaveTextContent('第一段包含约束');
    expect(detail.querySelector('mark')).toHaveTextContent('约束');

    fireEvent.click(within(detail).getByRole('button', { name: '读取下一段' }));
    expect(getRunHistoryMock).toHaveBeenNthCalledWith(4, 'run-1', {
      handoffId: 'handoff-1',
      recordId: 'rec-1',
      offset: 900,
      maxChars: 2600
    });
    expect(within(detail).getByText('读取中…')).toBeDisabled();

    resolveNextChunk({
      records: [
        {
          recordId: 'rec-1',
          kind: 'worker',
          label: 'Worker 摘要',
          offset: 900,
          chars: 1500,
          text: '；第二段结束',
          nextOffset: null
        }
      ]
    });
    await waitFor(() => {
      expect(screen.getByTestId('history-detail')).toHaveTextContent('第一段包含约束；第二段结束');
    });
    expect(screen.queryByRole('button', { name: '读取下一段' })).not.toBeInTheDocument();
  });

  it('切换 handoffId 过滤时使用新过滤参数与自定义预算，加载中禁用筛选', async () => {
    let resolveSecond!: (value: Record<string, unknown>) => void;
    getRunHistoryMock
      .mockResolvedValueOnce({
        records: [
          { recordId: 'rec-1', kind: 'task', label: '记录', offset: 0, chars: 4, text: '记录' }
        ],
        total: 1,
        cursor: 0,
        nextCursor: null
      })
      .mockReturnValueOnce(
        new Promise<Record<string, unknown>>((resolve) => {
          resolveSecond = resolve;
        })
      );
    render(<HistoryModal {...makeProps({ previewLimit: 5, previewMaxChars: 900 })} />);
    await waitFor(() => expect(screen.getAllByTestId('history-record')).toHaveLength(1));
    expect(getRunHistoryMock).toHaveBeenNthCalledWith(1, 'run-1', {
      handoffId: 'handoff-1',
      cursor: 0,
      limit: 5,
      maxChars: 900
    });

    const filter = screen.getByLabelText('Handoff 过滤') as HTMLSelectElement;
    expect(Array.from(filter.options).map((option) => option.textContent)).toContain(
      'handoff-2 · 续作'
    );
    fireEvent.change(filter, { target: { value: 'handoff-2' } });
    expect(getRunHistoryMock).toHaveBeenNthCalledWith(2, 'run-1', {
      handoffId: 'handoff-2',
      cursor: 0,
      limit: 5,
      maxChars: 900
    });
    expect(filter).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('正在读取有界预览…');

    resolveSecond({
      records: [
        { recordId: 'rec-2', kind: 'task', label: '第二条', offset: 0, chars: 6, text: '第二条' }
      ],
      total: 1,
      cursor: 0,
      nextCursor: null
    });
    await waitFor(() => {
      expect(screen.getAllByText('第二条').length).toBeGreaterThan(0);
    });
    expect(filter).toBeEnabled();
    expect(filter).toHaveValue('handoff-2');
  });

  it('打开聚焦检索框，Escape/遮罩/关闭按钮可关闭并归还焦点，重开不泄漏旧状态', async () => {
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.textContent = '历史回读';
    document.body.appendChild(trigger);
    trigger.focus();

    getRunHistoryMock
      .mockResolvedValueOnce({
        records: [
          {
            recordId: 'rec-old',
            kind: 'task',
            label: '旧记录',
            offset: 0,
            chars: 6,
            text: '旧记录正文'
          }
        ],
        total: 1,
        cursor: 0,
        nextCursor: null
      })
      .mockResolvedValueOnce({ records: [], total: 0, cursor: 0, nextCursor: null });
    const props = makeProps();
    const { rerender, unmount } = render(<HistoryModal {...props} />);

    const queryInput = screen.getByLabelText('检索完整原始历史');
    expect(queryInput).toHaveFocus();
    expect(screen.getByRole('button', { name: '关闭历史回读弹窗' })).toHaveAttribute(
      'title',
      '关闭历史回读弹窗'
    );
    await waitFor(() => expect(screen.getByText('旧记录正文')).toBeInTheDocument());
    fireEvent.change(queryInput, { target: { value: '旧查询' } });

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);
    rerender(<HistoryModal {...props} open={false} />);
    expect(screen.queryByTestId('history-modal')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    rerender(<HistoryModal {...props} open />);
    expect(screen.getByLabelText('检索完整原始历史')).toHaveValue('');
    expect(screen.getByLabelText('检索完整原始历史')).toHaveFocus();
    await waitFor(() => expect(screen.queryByText('旧记录正文')).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId('history-modal-overlay'));
    expect(props.onClose).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '关闭历史回读弹窗' }));
    expect(props.onClose).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(props.onClose).toHaveBeenCalledTimes(4);

    unmount();
    trigger.remove();
  });
});
