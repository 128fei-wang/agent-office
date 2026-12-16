import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Gate } from '../../api/types';
import { GateCard } from './GateCard';

function makeGate(overrides: Partial<Gate> = {}): Gate {
  return {
    id: 'gate-1',
    kind: 'question',
    status: 'open',
    agentName: 'worker-alpha',
    question: '选择哪个方案？',
    options: ['方案 A', '方案 B'],
    createdAt: '2026-12-16T10:00:00.000Z',
    ...overrides
  };
}

describe('GateCard', () => {
  it('renders gate metadata and resolves a selected option', async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    render(
      <GateCard
        gate={makeGate({
          agentName: '',
          parentDispatchId: 'dispatch-parent',
          depth: 2
        })}
        onResolve={onResolve}
      />
    );

    expect(screen.getByText('未知 Worker')).toBeInTheDocument();
    expect(screen.getByText('提问')).toBeInTheDocument();
    expect(screen.getByText('dispatch-parent')).toBeInTheDocument();
    expect(screen.getByText('depth 2')).toBeInTheDocument();
    expect(screen.getByText('选择哪个方案？')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '方案 A' }));
    await waitFor(() => expect(onResolve).toHaveBeenCalledWith('gate-1', '方案 A'));
    expect(await screen.findByText('已提交结果')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '方案 A' })).not.toBeInTheDocument();
  });

  it('submits a trimmed custom answer with Enter', async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    render(<GateCard gate={makeGate({ kind: 'approval', options: [] })} onResolve={onResolve} />);

    expect(screen.getByText('审批')).toBeInTheDocument();
    const input = screen.getByRole('textbox', { name: '自定义回答' });
    const submit = screen.getByRole('button', { name: '回复' });
    expect(submit).toBeDisabled();

    fireEvent.change(input, { target: { value: '  允许执行  ' } });
    expect(submit).toBeEnabled();
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });

    await waitFor(() => expect(onResolve).toHaveBeenCalledWith('gate-1', '允许执行'));
  });

  it('requires a second confirmation for push gates and supports cancel and Escape', async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    render(
      <GateCard
        gate={makeGate({
          id: 'push-1',
          kind: 'push',
          question: '确认推送到 origin/main？',
          options: ['批准', '拒绝']
        })}
        onResolve={onResolve}
      />
    );

    expect(screen.getAllByText('推送确认').length).toBeGreaterThan(0);
    expect(
      screen.getByText('批准不会自动执行 git push，真正 push 仍需单独确认')
    ).toBeInTheDocument();

    const approve = screen.getByRole('button', { name: '批准' });
    fireEvent.click(approve);
    expect(onResolve).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '确认批准 push gate' })).toBeInTheDocument();
    expect(approve).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onResolve).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '确认批准 push gate' })).not.toBeInTheDocument();
    expect(approve).toBeEnabled();

    const input = screen.getByRole('textbox', { name: '自定义回答' });
    fireEvent.change(input, { target: { value: '推送到 origin/main' } });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    expect(onResolve).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '确认提交 push gate' })).toBeInTheDocument();

    const confirmGroup = screen.getByRole('group', { name: '确认推送 Gate 决定' });
    confirmGroup.addEventListener('keydown', (event) => event.preventDefault(), { once: true });
    fireEvent.keyDown(confirmGroup, { key: 'Escape', code: 'Escape' });
    expect(screen.getByRole('group', { name: '确认推送 Gate 决定' })).toBeInTheDocument();

    fireEvent.keyDown(confirmGroup, {
      key: 'Escape',
      code: 'Escape'
    });
    expect(screen.queryByRole('group', { name: '确认推送 Gate 决定' })).not.toBeInTheDocument();

    fireEvent.click(approve);
    fireEvent.click(screen.getByRole('button', { name: '确认批准 push gate' }));
    await waitFor(() => expect(onResolve).toHaveBeenCalledTimes(1));
    expect(onResolve).toHaveBeenCalledWith('push-1', '批准');
  });

  it('moves focus into the push confirmation and restores it after cancel or completion', async () => {
    const onResolve = vi.fn().mockResolvedValue(undefined);
    render(
      <GateCard
        gate={makeGate({
          id: 'push-focus',
          kind: 'push',
          question: '确认推送到 origin/main？',
          options: ['批准']
        })}
        onResolve={onResolve}
      />
    );

    const approve = screen.getByRole('button', { name: '批准' });
    fireEvent.click(approve);
    const confirm = screen.getByRole('button', { name: '确认批准 push gate' });
    await waitFor(() => expect(confirm).toHaveFocus());

    fireEvent.keyDown(confirm, { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(approve).toHaveFocus());
    expect(screen.queryByRole('group', { name: '确认推送 Gate 决定' })).not.toBeInTheDocument();

    fireEvent.click(approve);
    const confirmAgain = screen.getByRole('button', { name: '确认批准 push gate' });
    await waitFor(() => expect(confirmAgain).toHaveFocus());
    fireEvent.click(confirmAgain);

    expect(await screen.findByText('已提交结果')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('gate-card')).toHaveFocus());
  });

  it('shows processing state, recovers from rejection, and allows retry without losing pending state', async () => {
    let rejectFirst!: (reason?: unknown) => void;
    const firstAttempt = new Promise<void>((_, reject) => {
      rejectFirst = reject;
    });
    const onResolve = vi
      .fn()
      .mockImplementationOnce(() => firstAttempt)
      .mockResolvedValueOnce(undefined);

    render(
      <GateCard
        gate={makeGate({
          id: 'push-retry',
          kind: 'push',
          options: ['批准']
        })}
        onResolve={onResolve}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '批准' }));
    fireEvent.click(screen.getByRole('button', { name: '确认批准 push gate' }));

    const submitting = screen.getByRole('button', { name: '提交中…' });
    expect(submitting).toBeDisabled();
    expect(screen.getByTestId('gate-card')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('正在提交决定…');

    rejectFirst(new Error('网络中断'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('网络中断'));

    const retry = screen.getByRole('button', { name: '确认批准 push gate' });
    expect(retry).toBeEnabled();
    expect(screen.getByTestId('gate-card')).not.toHaveAttribute('aria-busy');

    fireEvent.click(retry);
    await waitFor(() => expect(onResolve).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('已提交结果')).toBeInTheDocument();
  });

  it('disables controls for external busy and error props', () => {
    const onResolve = vi.fn();
    render(<GateCard gate={makeGate()} busy error="暂时无法提交" onResolve={onResolve} />);

    expect(screen.getByTestId('gate-card')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: '方案 A' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '方案 B' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: '自定义回答' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '回复' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('暂时无法提交');
  });

  it('renders resolved state with resolution and resolver instead of controls', () => {
    render(
      <GateCard
        gate={makeGate({
          id: 'gate-resolved',
          kind: 'push',
          status: 'resolved',
          resolution: '批准',
          resolvedBy: 'alice',
          resolvedAt: '2026-12-16T10:05:00.000Z'
        })}
        onResolve={vi.fn()}
      />
    );

    expect(screen.getByText('已解决')).toBeInTheDocument();
    expect(screen.getByText('已解决结果')).toBeInTheDocument();
    expect(screen.getByText('批准')).toBeInTheDocument();
    expect(screen.getByText('由 alice')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
