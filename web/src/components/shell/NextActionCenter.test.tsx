import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Transcript } from '../../api/types';
import { NextActionCenter } from './NextActionCenter';

afterEach(cleanup);

function makeTranscript(overrides: Partial<Transcript> = {}): Transcript {
  return {
    run: { id: 'run-1', objective: '测试运行', status: 'running' },
    tasks: [],
    dispatches: [],
    workers: [],
    gates: [],
    messages: [],
    ...overrides
  };
}

describe('NextActionCenter', () => {
  it('renders nothing without a run or when nothing needs attention', () => {
    const { container, rerender } = render(
      <NextActionCenter transcript={null} onOpenNeedsYou={vi.fn()} onOpenAcceptance={vi.fn()} />
    );
    expect(container.firstChild).toBeNull();
    rerender(
      <NextActionCenter
        transcript={makeTranscript()}
        onOpenNeedsYou={vi.fn()}
        onOpenAcceptance={vi.fn()}
      />
    );
    expect(screen.queryByTestId('next-action-center')).toBeNull();
  });

  it('prioritizes attention items over review tasks and opens Needs You', () => {
    const onOpenNeedsYou = vi.fn();
    const onOpenAcceptance = vi.fn();
    const transcript = makeTranscript({
      gates: [
        {
          id: 'gate-1',
          runId: 'run-1',
          kind: 'question',
          status: 'open',
          question: '是否继续？'
        }
      ],
      tasks: [{ id: 'task-1', title: '待验收任务', status: 'review' }]
    });
    render(
      <NextActionCenter
        transcript={transcript}
        onOpenNeedsYou={onOpenNeedsYou}
        onOpenAcceptance={onOpenAcceptance}
      />
    );
    expect(screen.getByTestId('next-action-center')).toHaveAttribute('data-tone', 'attention');
    expect(screen.getByTestId('next-action-text').textContent).toContain('1 项需要你处理');
    fireEvent.click(screen.getByTestId('next-action-cta'));
    expect(onOpenNeedsYou).toHaveBeenCalledTimes(1);
    expect(onOpenAcceptance).not.toHaveBeenCalled();
  });

  it('surfaces review tasks with the task title and opens acceptance', () => {
    const onOpenAcceptance = vi.fn();
    const transcript = makeTranscript({
      tasks: [
        { id: 'task-1', title: '实现登录回跳', status: 'review' },
        { id: 'task-2', title: '补测试', status: 'review' },
        { id: 'task-3', title: '已完成任务', status: 'done' }
      ]
    });
    render(
      <NextActionCenter
        transcript={transcript}
        onOpenNeedsYou={vi.fn()}
        onOpenAcceptance={onOpenAcceptance}
      />
    );
    expect(screen.getByTestId('next-action-center')).toHaveAttribute('data-tone', 'review');
    expect(screen.getByTestId('next-action-text').textContent).toContain('2 个任务待验收');
    expect(screen.getByTestId('next-action-detail').textContent).toContain('实现登录回跳');
    fireEvent.click(screen.getByTestId('next-action-cta'));
    expect(onOpenAcceptance).toHaveBeenCalledTimes(1);
  });
});
