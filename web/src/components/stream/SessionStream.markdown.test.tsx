import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transcript } from '../../api/types';
import { SessionStream } from './SessionStream';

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
    retryDispatch: retryDispatchMock
  }
}));

function makeTranscript(overrides: Partial<Transcript> = {}): Transcript {
  return {
    run: { id: 'run-markdown', status: 'running', coordinatorAgent: '协调者' },
    ...overrides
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

beforeEach(() => {
  getStateMock.mockReset().mockReturnValue({ providers: [], refreshTranscript: vi.fn() });
  getRunHistoryMock.mockReset();
  retryDispatchMock.mockReset();
});

afterEach(cleanup);

describe('SessionStream Markdown integration', () => {
  it('renders safe Markdown in messages and task results without injecting raw HTML', () => {
    const { container } = renderStream(
      makeTranscript({
        messages: [
          {
            id: 'message-markdown',
            type: 'coordinator',
            body: '## 方案\n\n**关键** [文档](https://example.com) [危险](javascript:alert(1)) <script>alert(1)</script>'
          }
        ],
        tasks: [
          {
            id: 'task-markdown',
            title: '实现安全渲染',
            status: 'done',
            result: '**核心完成**，运行 `pnpm test`'
          }
        ]
      })
    );

    const message = screen.getByTestId('stream-message');
    expect(within(message).getByRole('heading', { level: 2, name: '方案' })).toBeInTheDocument();
    expect(within(message).getByText('关键').tagName).toBe('STRONG');
    const link = within(message).getByRole('link', { name: '文档' });
    expect(link).toHaveAttribute('href', 'https://example.com');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(message).queryByRole('link', { name: '危险' })).not.toBeInTheDocument();
    expect(message).toHaveTextContent('[危险](javascript:alert(1))');
    expect(container.querySelector('script')).toBeNull();

    const task = screen.getByTestId('task-card');
    expect(within(task).getByText('核心完成').tagName).toBe('STRONG');
    expect(within(task).getByText('pnpm test').tagName).toBe('CODE');
  });

  it('renders coordinator text and worker summary as Markdown while keeping tool output and logs as pre text', () => {
    const { container } = renderStream(
      makeTranscript({
        coordinatorEvents: [
          { id: 'coord-text', kind: 'text', text: '## 协调\n\n**开始处理**' },
          {
            id: 'coord-tool',
            kind: 'tool',
            name: 'bash',
            command: 'echo **literal**',
            output: '**原始工具输出** <img src=x onerror="alert(1)">'
          }
        ],
        workers: [
          {
            id: 'worker-markdown',
            agentName: 'Markdown Worker',
            status: 'completed',
            summary: '**摘要** [记录](https://example.com)',
            log: '**raw log**\n<script>alert(2)</script>'
          }
        ]
      })
    );

    const coordinator = screen.getByTestId('coordinator-run');
    expect(
      within(coordinator).getByRole('heading', { level: 2, name: '协调' })
    ).toBeInTheDocument();
    expect(within(coordinator).getByText('开始处理').tagName).toBe('STRONG');
    const toolOutput = coordinator.querySelector('.ao-event-output');
    expect(toolOutput?.tagName).toBe('PRE');
    expect(toolOutput?.textContent).toBe('**原始工具输出** <img src=x onerror="alert(1)">');
    expect(toolOutput?.querySelector('strong')).toBeNull();

    const worker = document.querySelector('[data-worker-id="worker-markdown"]') as HTMLElement;
    expect(within(worker).getByText('摘要').tagName).toBe('STRONG');
    expect(within(worker).getByRole('link', { name: '记录' })).toBeInTheDocument();
    const workerLog = within(worker).getByTestId('worker-log').querySelector('pre');
    expect(workerLog?.textContent).toBe('**raw log**\n<script>alert(2)</script>');
    expect(workerLog?.querySelector('strong')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('renders coordinator fallback and long task specs with Markdown structure', () => {
    const longSpec = `# 完整规格\n\n${'详细要求'.repeat(60)}`;
    renderStream(
      makeTranscript({
        coordinatorText: '> **引用结论**',
        tasks: [
          {
            id: 'task-long-spec',
            title: '长规格任务',
            status: 'running',
            spec: longSpec,
            note: '_等待回归_',
            result: '1. 第一项\n2. 第二项'
          }
        ]
      })
    );

    const coordinator = screen.getByTestId('coordinator-run');
    expect(within(coordinator).getByText('引用结论').tagName).toBe('STRONG');
    expect(coordinator.querySelector('blockquote.ao-markdown-blockquote')).not.toBeNull();

    const task = screen.getByTestId('task-card');
    expect(within(task).getByRole('heading', { level: 1, name: '完整规格' })).toBeInTheDocument();
    expect(within(task).getByText('等待回归').tagName).toBe('EM');
    expect(within(task).getAllByRole('listitem')).toHaveLength(2);
  });
});
