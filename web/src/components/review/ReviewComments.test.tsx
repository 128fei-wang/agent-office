import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReviewComments } from './ReviewComments';

afterEach(() => {
  cleanup();
});

describe('ReviewComments', () => {
  it('展示投递与回复回执，并支持评论编辑器提交和取消', () => {
    const onSubmit = vi.fn();
    const onCancelSelection = vi.fn();
    const onDraftChange = vi.fn();

    render(
      <ReviewComments
        comments={[
          {
            id: 'c-1',
            file: 'src/app.ts',
            line: 2,
            lineEnd: 3,
            side: 'new',
            body: '请补充边界测试',
            scope: 'uncommitted',
            deliveryStatus: 'delivered',
            replyStatus: 'replied',
            replySummary: '已补充两个边界用例',
            error: '历史投递告警',
            createdAt: '2026-12-16T01:00:00Z'
          }
        ]}
        selection={{
          file: 'src/app.ts',
          line: 2,
          lineEnd: 3,
          side: 'new',
          lineContent: '2 | const value = 2;',
          rowIds: [1, 2],
          anchorRowId: 1
        }}
        draft="请保留这段校验"
        onDraftChange={onDraftChange}
        submitting={false}
        submitError=""
        submitNotice=""
        onSubmit={onSubmit}
        onCancelSelection={onCancelSelection}
      />
    );

    expect(screen.getByTestId('review-comment-c-1')).toHaveTextContent('src/app.ts:2-3');
    expect(screen.getByTestId('review-comment-c-1')).toHaveTextContent('投递：已投递');
    expect(screen.getByTestId('review-comment-c-1')).toHaveTextContent('回复：已回复');
    expect(screen.getByTestId('review-comment-c-1')).toHaveTextContent('回复：已补充两个边界用例');
    expect(screen.getByTestId('review-comment-c-1')).toHaveTextContent('历史投递告警');
    expect(screen.getByRole('alert')).toHaveTextContent('历史投递告警');

    const textarea = screen.getByLabelText('行内评论内容');
    fireEvent.change(textarea, { target: { value: '更新意见' } });
    expect(onDraftChange).toHaveBeenCalledWith('更新意见');

    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '取消行内评论' }));
    expect(onCancelSelection).toHaveBeenCalledTimes(1);
  });

  it('Escape 取消行内评论并阻止外层继续处理同一事件', () => {
    const onCancelSelection = vi.fn();
    const onOuterKeyDown = vi.fn();

    render(
      <div onKeyDown={onOuterKeyDown}>
        <ReviewComments
          comments={[]}
          selection={{
            file: 'src/app.ts',
            line: 2,
            lineEnd: 2,
            side: 'new',
            lineContent: 'const value = 2;',
            rowIds: [1],
            anchorRowId: 1
          }}
          draft="草稿"
          onDraftChange={vi.fn()}
          submitting={false}
          submitError=""
          submitNotice=""
          onSubmit={vi.fn()}
          onCancelSelection={onCancelSelection}
        />
      </div>
    );

    const textarea = screen.getByLabelText('行内评论内容');
    const event = createEvent.keyDown(textarea, { key: 'Escape' });
    fireEvent(textarea, event);

    expect(event.defaultPrevented).toBe(true);
    expect(onCancelSelection).toHaveBeenCalledTimes(1);
    expect(onOuterKeyDown).not.toHaveBeenCalled();
  });
});
