import { fireEvent, render, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Transcript, Worker } from '../../api/types';
import { SessionStream } from './SessionStream';

const { getStateMock } = vi.hoisted(() => ({
  getStateMock: vi.fn(() => ({ providers: [] }))
}));

vi.mock('../../store/workspaceStore', () => ({
  useWorkspaceStore: {
    getState: getStateMock
  }
}));

vi.mock('../../api/client', () => ({
  api: {
    getRunHistory: vi.fn(),
    retryDispatch: vi.fn()
  }
}));

function renderWorkers(workers: Worker[]) {
  const transcript: Transcript = {
    run: { id: 'run-workers', status: 'running', coordinatorAgent: '协调者' },
    workers
  };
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

function workerCard(id: string): HTMLElement {
  return document.querySelector(`[data-worker-id="${id}"]`) as HTMLElement;
}

describe('SessionStream worker failure and stop evidence', () => {
  beforeEach(() => {
    getStateMock.mockReset().mockReturnValue({ providers: [] });
  });

  it('maps failedStage to Chinese, preserves unknown stages, and renders only safe errorDetails', () => {
    renderWorkers([
      {
        id: 'readiness-worker',
        agentName: 'Readiness Worker',
        status: 'failed',
        failedStage: 'readiness',
        error: '就绪检查失败',
        errorDetails: {
          code: 'readiness_failed',
          retryPolicy: 'manual_only',
          retryable: true,
          token: 'super-secret-token',
          password: 'hidden-password',
          detail: 'Authorization: Bearer abcdef1234567890'
        }
      },
      {
        id: 'custom-stage-worker',
        agentName: 'Custom Worker',
        status: 'failed',
        failedStage: 'custom_stage',
        error: '未知阶段错误'
      }
    ]);

    const readinessCard = workerCard('readiness-worker');
    const stage = within(readinessCard).getByTestId('worker-failed-stage');
    expect(stage).toHaveTextContent('失败阶段：就绪检查');
    expect(stage).toHaveAttribute('title', 'readiness');

    const errorDetails = within(readinessCard).getByTestId('worker-error-details');
    expect(errorDetails).toHaveTextContent('错误码 readiness_failed');
    expect(errorDetails).toHaveTextContent('仅手动重试');
    expect(errorDetails).toHaveTextContent('可重试');
    expect(errorDetails).toHaveTextContent('详情');
    expect(errorDetails).toHaveTextContent('[已脱敏]');
    expect(readinessCard).not.toHaveTextContent('super-secret-token');
    expect(readinessCard).not.toHaveTextContent('hidden-password');
    expect(readinessCard).not.toHaveTextContent('abcdef1234567890');

    expect(
      within(workerCard('custom-stage-worker')).getByTestId('worker-failed-stage')
    ).toHaveTextContent('失败阶段：custom_stage');
  });

  it('shows confirmed stop proof, signal sequence, process-group verification, and cascade details', () => {
    renderWorkers([
      {
        id: 'stopped-worker',
        agentName: 'Stopped Worker',
        status: 'stopped',
        stopReason: 'cascade_parent_stop',
        cascadeStopped: true,
        stoppedByDispatchId: 'parent-dispatch',
        stopProof: {
          confirmed: true,
          signaled: true,
          signalSequence: ['SIGTERM', 'SIGKILL'],
          reason: 'signaled',
          groupVerifiedGone: true
        }
      },
      {
        id: 'incomplete-cascade',
        agentName: 'Incomplete Cascade Worker',
        status: 'stopped',
        cascadeStopped: true,
        cascadeIncomplete: true,
        stoppedByDispatchId: 'parent-dispatch-2'
      }
    ]);

    const stopped = workerCard('stopped-worker');
    const proof = within(stopped).getByTestId('worker-stop-proof');
    expect(proof).toHaveAttribute('data-confirmed', 'true');
    expect(proof).toHaveTextContent('停止已确认');
    expect(proof).toHaveTextContent('SIGTERM → SIGKILL');
    expect(proof).toHaveTextContent('进程组已退出');
    expect(within(proof).getByText('已确认')).toBeInTheDocument();
    expect(within(proof).getByText('已发送信号')).toBeInTheDocument();
    expect(within(proof).getByText('信号序列')).toBeInTheDocument();
    expect(within(proof).getByText('原因')).toBeInTheDocument();
    expect(within(proof).getByText('进程组已退出')).toBeInTheDocument();

    const cascade = within(stopped).getByTestId('worker-cascade');
    expect(cascade).toHaveTextContent('随父级停止');
    expect(cascade).toHaveTextContent('parent-dispatch');
    expect(cascade).toHaveTextContent('随父级级联停止 · cascade_parent_stop');

    const incomplete = within(workerCard('incomplete-cascade')).getByTestId('worker-cascade');
    expect(incomplete).toHaveTextContent('部分子线程未确认');
    expect(incomplete).toHaveTextContent('部分子线程停止未确认');
  });

  it('does not render empty failure, proof, cascade, circuit, or residual placeholders', () => {
    renderWorkers([
      {
        id: 'plain-running',
        agentName: 'Running Worker',
        status: 'running'
      }
    ]);

    const card = workerCard('plain-running');
    expect(within(card).queryByTestId('worker-failure')).not.toBeInTheDocument();
    expect(within(card).queryByTestId('worker-failed-stage')).not.toBeInTheDocument();
    expect(within(card).queryByTestId('worker-error-details')).not.toBeInTheDocument();
    expect(within(card).queryByTestId('worker-stop-proof')).not.toBeInTheDocument();
    expect(within(card).queryByTestId('worker-cascade')).not.toBeInTheDocument();
    expect(within(card).queryByTestId('worker-circuit-broken')).not.toBeInTheDocument();
    expect(within(card).queryByTestId('worker-residual-resources')).not.toBeInTheDocument();
    expect(card).not.toHaveTextContent('残留资源');
  });

  it('truncates long evidence summaries and expands the full redacted text on click', () => {
    const longErrorDetail = `DETAIL_HEAD-${'错误详情'.repeat(180)}-DETAIL_TAIL`;
    const longProofDetail = `PROOF_HEAD-${'证明详情'.repeat(180)}-PROOF_TAIL`;
    renderWorkers([
      {
        id: 'long-error',
        status: 'failed',
        errorDetails: { detail: longErrorDetail }
      },
      {
        id: 'long-proof',
        status: 'stopped',
        stopProof: {
          confirmed: true,
          signaled: true,
          reason: 'signaled',
          detail: longProofDetail
        }
      }
    ]);

    const errorDetails = within(workerCard('long-error')).getByTestId('worker-error-details');
    const errorSummary = errorDetails.querySelector(':scope > summary') as HTMLElement;
    expect(errorSummary).not.toHaveTextContent('DETAIL_TAIL');
    fireEvent.click(errorSummary);
    expect(errorDetails).toHaveAttribute('open');
    const errorValue = errorDetails.querySelector(
      'details.ao-evidence-value'
    ) as HTMLDetailsElement;
    expect(errorValue.querySelector('summary')).toHaveTextContent('…');
    expect(errorValue.querySelector('pre')).toHaveTextContent('DETAIL_TAIL');
    fireEvent.click(errorValue.querySelector('summary')!);
    expect(errorValue.open).toBe(true);

    const proof = within(workerCard('long-proof')).getByTestId('worker-stop-proof');
    const proofDetails = proof.querySelector('details') as HTMLDetailsElement;
    fireEvent.click(proofDetails.querySelector('summary')!);
    const proofValue = proofDetails.querySelector(
      'details.ao-evidence-value'
    ) as HTMLDetailsElement;
    expect(proofValue.querySelector('summary')).toHaveTextContent('…');
    expect(proofValue.querySelector('pre')).toHaveTextContent('PROOF_TAIL');
    fireEvent.click(proofValue.querySelector('summary')!);
    expect(proofValue.open).toBe(true);
  });

  it('shows residual resources and circuit-breaker details while filtering secret object fields', () => {
    renderWorkers([
      {
        id: 'circuit-worker',
        status: 'failed',
        failedStage: 'worker_start',
        error: '启动失败',
        circuitBroken: true,
        startFailures: 3,
        attempt: 4,
        automaticRetry: false,
        errorDetails: {
          retryPolicy: 'manual_only',
          automaticRetry: false,
          retryable: true
        },
        residualResources: [
          'worktree:/tmp/agent-office-long-worktree-name',
          { type: 'process', pid: 4321 },
          '',
          null,
          { token: 'hidden-residual-secret' }
        ]
      }
    ]);

    const card = workerCard('circuit-worker');
    const circuit = within(card).getByTestId('worker-circuit-broken');
    expect(circuit).toHaveTextContent('重试熔断');
    expect(circuit).toHaveTextContent('连续启动失败');
    expect(circuit).toHaveTextContent('3 次');
    expect(circuit).toHaveTextContent('仅手动重试');
    expect(circuit).toHaveTextContent('自动重试');
    expect(circuit).toHaveTextContent('否');

    const residual = within(card).getByTestId('worker-residual-resources');
    expect(residual).toHaveTextContent('2 项');
    expect(residual).toHaveTextContent('worktree:/tmp/agent-office-long-worktree-name');
    expect(residual).toHaveTextContent('type=process · pid=4321');
    expect(card).not.toHaveTextContent('hidden-residual-secret');
  });

  it('renders failure evidence as plain text without injecting HTML and distinguishes failed from stopped cards', () => {
    const { container } = renderWorkers([
      {
        id: 'failed-html',
        status: 'failed',
        failedStage: 'code_run',
        error: '<img src=x onerror="alert(1)">',
        errorDetails: { detail: '<script>alert(2)</script>' },
        stopProof: {
          confirmed: false,
          signaled: false,
          reason: 'stop_unknown',
          detail: '<iframe src="javascript:alert(3)"></iframe>'
        },
        residualResources: ['<b>raw-resource</b>']
      },
      {
        id: 'stopped-card',
        status: 'stopped',
        stopProof: { confirmed: true, signaled: false, reason: 'already_settled' }
      }
    ]);

    const failedCard = workerCard('failed-html');
    const stoppedCard = workerCard('stopped-card');
    expect(failedCard).toHaveClass('is-failed');
    expect(failedCard).not.toHaveClass('is-stopped');
    expect(stoppedCard).toHaveClass('is-stopped');
    expect(stoppedCard).not.toHaveClass('is-failed');
    expect(within(failedCard).getByText('失败')).toBeInTheDocument();
    expect(within(stoppedCard).getByText('已停止')).toBeInTheDocument();

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(failedCard).toHaveTextContent('<img src=x onerror="alert(1)">');
    expect(failedCard).toHaveTextContent('<script>alert(2)</script>');
    expect(failedCard).toHaveTextContent('<iframe src="javascript:alert(3)"></iframe>');
    expect(failedCard).toHaveTextContent('<b>raw-resource</b>');
    expect(within(failedCard).getByTestId('worker-stop-proof')).toHaveAttribute(
      'data-confirmed',
      'false'
    );
    expect(within(failedCard).getByTestId('worker-stop-proof')).toHaveTextContent('停止未确认');
  });
});
