import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '../../api/types';
import { RemoveRunDialog, type RemoveRunDialogProps } from './RemoveRunDialog';

afterEach(cleanup);

const run: RunSummary = {
  id: 'run-archive-1',
  objective: '整理归档流程并验证非常非常长的运行标题在窄屏中可以安全换行',
  status: 'ready'
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function makeProps(overrides: Partial<RemoveRunDialogProps> = {}): RemoveRunDialogProps {
  return {
    open: true,
    run,
    active: false,
    activeReason: '',
    busy: false,
    error: '',
    onConfirm: vi.fn(),
    onClose: vi.fn(),
    ...overrides
  };
}

describe('RemoveRunDialog', () => {
  it('renders archive semantics, target metadata, cancel and confirm actions', async () => {
    const props = makeProps();
    render(<RemoveRunDialog {...props} />);

    const dialog = screen.getByRole('dialog', { name: '移除运行' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByText(run.objective || '')).toBeInTheDocument();
    expect(within(dialog).getByText(run.id)).toBeInTheDocument();
    expect(dialog).toHaveTextContent('从活动列表归档隐藏');
    expect(dialog).toHaveTextContent('历史数据会保留');
    expect(dialog).toHaveTextContent('不会删除 worktree、分支或文件');
    expect(within(dialog).queryByTestId('remove-run-active-warning')).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByTestId('remove-run-cancel'));
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onConfirm).not.toHaveBeenCalled();

    const confirm = within(dialog).getByTestId('remove-run-confirm');
    fireEvent.click(confirm);
    expect(props.onConfirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(confirm).not.toBeDisabled());
  });

  it('disables confirmation and warns when the run is still executing', () => {
    const props = makeProps({ active: true });
    render(<RemoveRunDialog {...props} />);

    const dialog = screen.getByRole('dialog', { name: '移除运行' });
    const warning = within(dialog).getByTestId('remove-run-active-warning');
    expect(warning).toHaveTextContent('运行仍在执行，请先停止或等待空闲后再移除');
    const confirm = within(dialog).getByTestId('remove-run-confirm');
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(props.onConfirm).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByTestId('remove-run-cancel'));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('shows a custom active reason when provided', () => {
    render(
      <RemoveRunDialog {...makeProps({ active: true, activeReason: '仍有 Worker 正在运行。' })} />
    );
    expect(screen.getByTestId('remove-run-active-warning')).toHaveTextContent(
      '仍有 Worker 正在运行。'
    );
  });

  it('enters a disabled busy state immediately and blocks duplicate confirmation', async () => {
    const pending = deferred<void>();
    const onConfirm = vi.fn(() => pending.promise);
    const onClose = vi.fn();
    render(<RemoveRunDialog {...makeProps({ onConfirm, onClose })} />);

    const dialog = screen.getByRole('dialog', { name: '移除运行' });
    const confirm = within(dialog).getByTestId('remove-run-confirm');
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => {
      expect(confirm).toBeDisabled();
      expect(confirm).toHaveAttribute('aria-busy', 'true');
      expect(confirm).toHaveTextContent('移除中…');
    });
    expect(within(dialog).getByTestId('remove-run-cancel')).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: '关闭移除运行对话框' })).toBeDisabled();
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    pending.resolve();
    await waitFor(() => expect(confirm).not.toBeDisabled());
  });

  it('respects a controlled busy prop and prevents closing while busy', () => {
    const onClose = vi.fn();
    render(<RemoveRunDialog {...makeProps({ busy: true, onClose })} />);

    const dialog = screen.getByRole('dialog', { name: '移除运行' });
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    expect(within(dialog).getByTestId('remove-run-confirm')).toBeDisabled();
    expect(within(dialog).getByTestId('remove-run-cancel')).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('resets its local error every time it is opened again', async () => {
    const onConfirm = vi
      .fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValue(undefined);
    const { rerender } = render(<RemoveRunDialog {...makeProps({ onConfirm })} />);

    fireEvent.click(screen.getByTestId('remove-run-confirm'));
    await waitFor(() =>
      expect(screen.getByTestId('remove-run-error')).toHaveTextContent('network down')
    );

    rerender(<RemoveRunDialog {...makeProps({ open: false, onConfirm })} />);
    rerender(<RemoveRunDialog {...makeProps({ open: true, onConfirm })} />);
    expect(screen.queryByTestId('remove-run-error')).not.toBeInTheDocument();
  });

  it('renders an error, keeps the dialog retryable, and clears it on reopen', async () => {
    const firstAttempt = deferred<void>();
    const onConfirm = vi
      .fn()
      .mockImplementationOnce(() => firstAttempt.promise)
      .mockResolvedValue(undefined);
    const { rerender } = render(<RemoveRunDialog {...makeProps({ onConfirm })} />);

    const dialog = screen.getByRole('dialog', { name: '移除运行' });
    fireEvent.click(within(dialog).getByTestId('remove-run-confirm'));
    firstAttempt.reject(new Error('bridge unavailable'));
    await waitFor(() =>
      expect(within(dialog).getByTestId('remove-run-error')).toHaveTextContent('bridge unavailable')
    );
    expect(within(dialog).getByTestId('remove-run-error')).toHaveAttribute('role', 'alert');

    const retry = within(dialog).getByTestId('remove-run-confirm');
    expect(retry).not.toBeDisabled();
    fireEvent.click(retry);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(retry).not.toBeDisabled());

    rerender(<RemoveRunDialog {...makeProps({ open: false, onConfirm })} />);
    rerender(
      <RemoveRunDialog
        {...makeProps({
          open: true,
          error: '移除运行失败：HTTP 500',
          onConfirm
        })}
      />
    );
    expect(screen.getByTestId('remove-run-error')).toHaveTextContent('移除运行失败：HTTP 500');

    rerender(<RemoveRunDialog {...makeProps({ open: false, onConfirm })} />);
    rerender(<RemoveRunDialog {...makeProps({ open: true, error: '', onConfirm })} />);
    expect(screen.queryByTestId('remove-run-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('remove-run-confirm')).not.toBeDisabled();
  });
});
