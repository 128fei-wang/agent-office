import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Gate, Message, Task, Transcript, Worker } from '../../api/types';
import {
  GATE_RESOLVED_PAGE_SIZE,
  MESSAGE_PAGE_SIZE,
  SessionStream,
  TASK_DISPLAY_LIMIT,
  WORKER_PAGE_SIZE
} from './SessionStream';

const { getStateMock, getRunHistoryMock, retryDispatchMock } = vi.hoisted(() => ({
  getStateMock: vi.fn(),
  getRunHistoryMock: vi.fn(),
  retryDispatchMock: vi.fn()
}));

vi.mock('../../store/workspaceStore', () => ({
  useWorkspaceStore: {
    getState: getStateMock
  }
}));

vi.mock('../../api/client', () => ({
  api: {
    getRunHistory: getRunHistoryMock,
    retryDispatch: retryDispatchMock,
    stopDispatch: vi.fn()
  }
}));

function makeTranscript(overrides: Partial<Transcript> = {}): Transcript {
  return {
    run: { id: 'run-performance', status: 'running', coordinatorAgent: '协调者' },
    ...overrides
  };
}

function makeMessages(count: number, start = 0): Message[] {
  return Array.from({ length: count }, (_, offset) => {
    const number = start + offset;
    return {
      id: `message-${number}`,
      type: number % 2 === 0 ? 'user' : 'coordinator',
      body: `消息 ${number}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + number * 1000).toISOString()
    };
  });
}

function makeWorker(index: number, overrides: Partial<Worker> = {}): Worker {
  return {
    id: `worker-${index}`,
    agentName: `Worker ${index}`,
    status: 'completed',
    ...overrides
  };
}

function makeGate(index: number, status: 'open' | 'resolved'): Gate {
  return {
    id: `gate-${index}`,
    kind: 'question',
    status,
    question: `Gate 问题 ${index}`,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + index * 1000).toISOString()
  };
}

function renderStream(transcript: Transcript) {
  return render(
    <SessionStream
      transcript={transcript}
      loading={false}
      error=""
      onRetry={vi.fn()}
      onResolveGate={vi.fn().mockResolvedValue(undefined)}
    />
  );
}

function workerCard(id: string): HTMLElement | null {
  return document.querySelector(`[data-testid="worker-card"][data-worker-id="${id}"]`);
}

describe('SessionStream large transcript windowing', () => {
  beforeEach(() => {
    getStateMock.mockReset().mockReturnValue({
      providers: [{ id: 'provider-a', name: 'Provider A', models: ['model-a'] }],
      refreshTranscript: vi.fn().mockResolvedValue(undefined)
    });
    getRunHistoryMock.mockReset();
    retryDispatchMock.mockReset();
  });

  it('renders only the latest message page for 200 messages and expands page by page to all', () => {
    renderStream(makeTranscript({ messages: makeMessages(200) }));

    const initialCards = screen.getAllByTestId('stream-message');
    expect(initialCards).toHaveLength(MESSAGE_PAGE_SIZE);
    expect(initialCards[0]).toHaveTextContent('消息 160');
    expect(initialCards[initialCards.length - 1]).toHaveTextContent('消息 199');
    expect(screen.queryByText('消息 159')).not.toBeInTheDocument();
    expect(screen.getByTestId('stream-message-window')).toHaveTextContent(
      `已显示最新 ${MESSAGE_PAGE_SIZE} / 共 200 条`
    );
    const more = screen.getByTestId('stream-more-messages');
    expect(more).toHaveTextContent(`显示更早的 ${MESSAGE_PAGE_SIZE} 条消息`);
    expect(more).toHaveAttribute('aria-controls', 'ao-message-list');
    expect(more).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(more);
    const expandedCards = screen.getAllByTestId('stream-message');
    expect(expandedCards).toHaveLength(MESSAGE_PAGE_SIZE * 2);
    expect(expandedCards[0]).toHaveTextContent('消息 120');
    expect(expandedCards[expandedCards.length - 1]).toHaveTextContent('消息 199');
    expect(screen.getByTestId('stream-message-window')).toHaveTextContent(
      `已显示最新 ${MESSAGE_PAGE_SIZE * 2} / 共 200 条`
    );
    expect(screen.getByTestId('stream-more-messages')).toHaveAttribute('aria-expanded', 'true');

    while (screen.queryByTestId('stream-more-messages')) {
      fireEvent.click(screen.getByTestId('stream-more-messages'));
    }
    const allCards = screen.getAllByTestId('stream-message');
    expect(allCards).toHaveLength(200);
    expect(allCards[0]).toHaveTextContent('消息 0');
    expect(allCards[199]).toHaveTextContent('消息 199');
    expect(screen.getByTestId('stream-message-window')).toHaveTextContent(
      '已显示最新 200 / 共 200 条'
    );
  });

  it('keeps the latest message page sliding when new messages arrive at the default window', () => {
    const { rerender } = renderStream(makeTranscript({ messages: makeMessages(50) }));

    expect(screen.getAllByTestId('stream-message')).toHaveLength(MESSAGE_PAGE_SIZE);
    expect(screen.getAllByTestId('stream-message')[0]).toHaveTextContent('消息 10');

    rerender(
      <SessionStream
        transcript={makeTranscript({ messages: makeMessages(52) })}
        loading={false}
        error=""
        onRetry={vi.fn()}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const cards = screen.getAllByTestId('stream-message');
    expect(cards).toHaveLength(MESSAGE_PAGE_SIZE);
    expect(cards[0]).toHaveTextContent('消息 12');
    expect(cards[cards.length - 1]).toHaveTextContent('消息 51');
    expect(screen.queryByText('消息 10')).not.toBeInTheDocument();
    expect(screen.getByTestId('stream-message-window')).toHaveTextContent(
      `已显示最新 ${MESSAGE_PAGE_SIZE} / 共 52 条`
    );
  });

  it('preserves expanded history without duplicates when new messages arrive while reading older content', () => {
    const { rerender } = renderStream(makeTranscript({ messages: makeMessages(100) }));
    fireEvent.click(screen.getByTestId('stream-more-messages'));
    expect(screen.getAllByTestId('stream-message')).toHaveLength(80);
    expect(screen.getAllByTestId('stream-message')[0]).toHaveTextContent('消息 20');

    const stream = screen.getByTestId('session-stream');
    Object.defineProperties(stream, {
      scrollHeight: { configurable: true, value: 2400 },
      clientHeight: { configurable: true, value: 400 },
      scrollTop: { configurable: true, writable: true, value: 120 }
    });
    fireEvent.scroll(stream);

    rerender(
      <SessionStream
        transcript={makeTranscript({ messages: makeMessages(102) })}
        loading={false}
        error=""
        onRetry={vi.fn()}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );

    const cards = screen.getAllByTestId('stream-message');
    expect(cards).toHaveLength(82);
    const bodies = cards.map((card) => card.querySelector('.ao-message-body')?.textContent || '');
    expect(bodies[0]).toBe('消息 20');
    expect(bodies[bodies.length - 1]).toBe('消息 101');
    expect(new Set(bodies).size).toBe(bodies.length);
    expect(screen.getByTestId('stream-message-window')).toHaveTextContent(
      '已显示最新 82 / 共 102 条'
    );
    expect(screen.getByTestId('stream-more-messages')).toHaveTextContent('显示更早的 20 条消息');
  });

  it('keeps small lists unchanged, activates the window at the threshold, and follows the bottom only when already there', () => {
    const { rerender } = renderStream(
      makeTranscript({ messages: makeMessages(MESSAGE_PAGE_SIZE) })
    );
    expect(screen.queryByTestId('stream-message-window')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('stream-message')).toHaveLength(MESSAGE_PAGE_SIZE);

    const stream = screen.getByTestId('session-stream');
    Object.defineProperties(stream, {
      scrollHeight: { configurable: true, value: 1200 },
      clientHeight: { configurable: true, value: 400 },
      scrollTop: { configurable: true, writable: true, value: 800 }
    });
    fireEvent.scroll(stream);

    rerender(
      <SessionStream
        transcript={makeTranscript({ messages: makeMessages(MESSAGE_PAGE_SIZE + 1) })}
        loading={false}
        error=""
        onRetry={vi.fn()}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(screen.getByTestId('stream-message-window')).toHaveTextContent(
      `已显示最新 ${MESSAGE_PAGE_SIZE} / 共 ${MESSAGE_PAGE_SIZE + 1} 条`
    );
    expect(screen.queryByText('消息 0')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('stream-message')[0]).toHaveTextContent('消息 1');
    expect(stream.scrollTop).toBe(stream.scrollHeight);

    stream.scrollTop = 100;
    fireEvent.scroll(stream);
    rerender(
      <SessionStream
        transcript={makeTranscript({ messages: makeMessages(MESSAGE_PAGE_SIZE + 2) })}
        loading={false}
        error=""
        onRetry={vi.fn()}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );
    expect(stream.scrollTop).toBe(100);
    expect(screen.getAllByTestId('stream-message')[0]).toHaveTextContent('消息 2');
  });

  it('windows 100 workers while keeping active and waiting workers visible and exposing retry controls', () => {
    const completed = Array.from({ length: 96 }, (_, index) => makeWorker(index));
    const workers = [
      ...completed,
      makeWorker(100, { status: 'running', agentName: '活动 Worker' }),
      makeWorker(101, {
        status: 'blocked',
        agentName: '等待 Worker',
        observation: { waitingOnHuman: true, reason: '需要人工确认' }
      }),
      makeWorker(102, {
        status: 'running',
        agentName: '子线程 Worker',
        parentDispatchId: 'worker-0',
        depth: 1
      }),
      makeWorker(103, { status: 'failed', agentName: '可重试 Worker' })
    ];
    renderStream(makeTranscript({ workers }));

    expect(screen.getAllByTestId('worker-card')).toHaveLength(WORKER_PAGE_SIZE);
    expect(workerCard('worker-100')).not.toBeNull();
    expect(workerCard('worker-101')).not.toBeNull();
    expect(workerCard('worker-102')).not.toBeNull();
    expect(workerCard('worker-103')).not.toBeNull();
    expect(workerCard('worker-0')).toBeNull();
    expect(screen.getByTestId('stream-worker-window')).toHaveTextContent(
      `已显示最新 ${WORKER_PAGE_SIZE} / 共 100 个 Worker`
    );
    const more = screen.getByTestId('stream-more-workers');
    expect(more).toHaveTextContent(`显示更早的 ${WORKER_PAGE_SIZE} 个 Worker`);
    expect(more).toHaveAttribute('aria-controls', 'ao-worker-list');
    expect(more).toHaveAttribute('aria-expanded', 'false');

    expect(
      within(workerCard('worker-103') as HTMLElement).getByTestId('retry-dispatch-button')
    ).toBeInTheDocument();
    fireEvent.click(more);
    expect(screen.getAllByTestId('worker-card')).toHaveLength(WORKER_PAGE_SIZE * 2);
    expect(workerCard('worker-76')).not.toBeNull();
    expect(screen.getByTestId('stream-worker-window')).toHaveTextContent(
      `已显示最新 ${WORKER_PAGE_SIZE * 2} / 共 100 个 Worker`
    );
    expect(screen.getByTestId('stream-more-workers')).toHaveAttribute('aria-expanded', 'true');
  });

  it('pins an open child thread and its full lineage even after the worker leaves the current window', () => {
    const parent = makeWorker(0, { agentName: '父 Worker' });
    const child = makeWorker(1, {
      agentName: '目标子 Worker',
      status: 'running',
      parentDispatchId: 'worker-0',
      depth: 1
    });
    const initialFillers = Array.from({ length: 98 }, (_, index) =>
      makeWorker(index + 10, { status: 'completed' })
    );
    const { rerender } = renderStream(
      makeTranscript({ workers: [parent, child, ...initialFillers] })
    );

    expect(workerCard('worker-1')).not.toBeNull();
    expect(workerCard('worker-0')).toBeNull();
    fireEvent.click(
      within(workerCard('worker-1') as HTMLElement).getByRole('button', { name: '查看子线程' })
    );
    let panel = screen.getByTestId('child-thread-panel');
    expect(panel).toHaveTextContent('父 Worker');
    expect(panel).toHaveTextContent('worker-0 → worker-1');

    const laterFillers = Array.from({ length: 118 }, (_, index) =>
      makeWorker(index + 200, { status: 'completed' })
    );
    rerender(
      <SessionStream
        transcript={makeTranscript({
          workers: [parent, { ...child, status: 'completed' }, ...laterFillers]
        })}
        loading={false}
        error=""
        onRetry={vi.fn()}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(workerCard('worker-1')).not.toBeNull();
    panel = screen.getByTestId('child-thread-panel');
    expect(panel).toHaveTextContent('父 Worker');
    expect(panel).toHaveTextContent('worker-0 → worker-1');
  });

  it('keeps an in-progress retry target visible when newer workers arrive', () => {
    const failed = makeWorker(99, { status: 'failed', agentName: '旧失败 Worker' });
    const initial = [...Array.from({ length: 99 }, (_, index) => makeWorker(index)), failed];
    const { rerender } = renderStream(makeTranscript({ workers: initial }));

    const card = workerCard('worker-99') as HTMLElement;
    fireEvent.click(within(card).getByTestId('retry-dispatch-button'));
    expect(screen.getByRole('dialog', { name: '重试 / 更换模型' })).toBeInTheDocument();

    rerender(
      <SessionStream
        transcript={makeTranscript({
          workers: [
            failed,
            ...Array.from({ length: 120 }, (_, index) =>
              makeWorker(index + 200, { status: 'completed' })
            )
          ]
        })}
        loading={false}
        error=""
        onRetry={vi.fn()}
        onResolveGate={vi.fn().mockResolvedValue(undefined)}
      />
    );

    expect(workerCard('worker-99')).not.toBeNull();
    expect(screen.getByRole('dialog', { name: '重试 / 更换模型' })).toBeInTheDocument();
  });

  it('keeps every open gate visible while folding only older resolved gates', () => {
    const gates = [
      ...Array.from({ length: 55 }, (_, index) => makeGate(index, 'resolved')),
      ...Array.from({ length: 5 }, (_, index) => makeGate(index + 55, 'open'))
    ];
    renderStream(makeTranscript({ gates }));

    expect(screen.getByTestId('stream-gate-window')).toHaveTextContent(
      `已显示最新 ${GATE_RESOLVED_PAGE_SIZE} / 共 55 个已解决 Gate · 5 项待处理全部显示`
    );
    for (let index = 55; index < 60; index += 1) {
      expect(document.querySelector(`[data-gate-id="gate-${index}"]`)).not.toBeNull();
    }
    expect(document.querySelector('[data-gate-id="gate-0"]')).toBeNull();
    expect(screen.getAllByTestId('gate-card')).toHaveLength(5 + GATE_RESOLVED_PAGE_SIZE);

    const more = screen.getByTestId('stream-more-gates');
    expect(more).toHaveTextContent(`显示更早的 ${GATE_RESOLVED_PAGE_SIZE} 个已解决 Gate`);
    expect(more).toHaveAttribute('aria-controls', 'ao-gate-stack');
    expect(more).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(more);
    expect(screen.getAllByTestId('gate-card')).toHaveLength(5 + GATE_RESOLVED_PAGE_SIZE * 2);
    expect(document.querySelector('[data-gate-id="gate-15"]')).not.toBeNull();
    expect(document.querySelector('[data-gate-id="gate-0"]')).toBeNull();

    fireEvent.click(screen.getByTestId('stream-more-gates'));
    expect(screen.getAllByTestId('gate-card')).toHaveLength(60);
    expect(document.querySelector('[data-gate-id="gate-0"]')).not.toBeNull();
    expect(screen.queryByTestId('stream-more-gates')).not.toBeInTheDocument();
  });

  it('limits large task lists and DAGs to 100 nodes with an explicit total count', () => {
    const tasks: Task[] = Array.from({ length: 120 }, (_, index) => ({
      id: `task-${index}`,
      title: `任务 ${index}`,
      status: index < 100 ? 'done' : 'pending',
      deps: []
    }));
    renderStream(makeTranscript({ tasks }));

    expect(screen.getAllByTestId('task-card')).toHaveLength(TASK_DISPLAY_LIMIT);
    expect(document.querySelector('[data-task-id="task-100"]')).toBeNull();
    expect(screen.getByTestId('stream-task-window')).toHaveTextContent(
      `显示前 ${TASK_DISPLAY_LIMIT} / 共 120 项`
    );

    fireEvent.click(screen.getByTestId('task-view-graph-tab'));
    expect(screen.getAllByTestId('task-dag-node')).toHaveLength(TASK_DISPLAY_LIMIT);
    expect(screen.getByTestId('task-dag-truncated-note')).toHaveTextContent(
      `仅绘制前 ${TASK_DISPLAY_LIMIT} / 共 120 项任务`
    );
    expect(screen.getByTestId('stream-task-window')).toHaveTextContent(
      `显示前 ${TASK_DISPLAY_LIMIT} / 共 120 项`
    );
    expect(screen.getByTestId('task-dag-text-fallback').querySelectorAll('li')).toHaveLength(
      TASK_DISPLAY_LIMIT
    );
  });

  it('keeps worker logs collapsed by default while capping the mounted pre text at 8000 chars', () => {
    const longLog = `LOG_HEAD_${'x'.repeat(9000)}_LOG_TAIL`;
    renderStream(
      makeTranscript({
        workers: [makeWorker(1, { status: 'completed', log: longLog })]
      })
    );

    const card = workerCard('worker-1') as HTMLElement;
    const log = within(card).getByTestId('worker-log') as HTMLDetailsElement;
    expect(log.open).toBe(false);
    expect(log).toHaveTextContent('仅末尾 8000 字符');
    const pre = log.querySelector('pre');
    expect(pre?.textContent).toHaveLength(8000);
    expect(pre?.textContent).toMatch(/_LOG_TAIL$/);

    fireEvent.click(log.querySelector('summary') as HTMLElement);
    expect(log.open).toBe(true);
    expect(log.querySelector('pre')?.textContent).toMatch(/_LOG_TAIL$/);
  });
});
