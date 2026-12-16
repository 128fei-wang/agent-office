import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api/client';
import { PushConfirm } from './PushConfirm';

vi.mock('../../api/client', () => ({
  api: {
    pushRun: vi.fn()
  }
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('PushConfirm', () => {
  it('显示目标与警告，取消和 Esc 都不发推送请求', () => {
    const onClose = vi.fn();
    render(<PushConfirm open codeRunId="cr-1" branch="feature/push-review" onClose={onClose} />);

    const dialog = screen.getByRole('dialog', { name: '确认推送' });
    expect(dialog).toHaveTextContent('推送将发送提交到远端，需要明确确认');
    expect(dialog).toHaveTextContent('origin');
    expect(dialog).toHaveTextContent('feature/push-review');
    expect(screen.getByRole('button', { name: '关闭推送确认' })).toHaveAttribute(
      'title',
      '关闭推送确认'
    );

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(api.pushRun).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(api.pushRun).not.toHaveBeenCalled();
  });

  it('只有点击确认推送才调用 confirm:true，处理中防重复并展示 pushConfirmedAt', async () => {
    const pending = deferred<Record<string, unknown>>();
    vi.mocked(api.pushRun).mockReturnValueOnce(pending.promise);
    const onPushed = vi.fn();
    render(
      <PushConfirm
        open
        codeRunId="cr-1"
        branch="feature/push-review"
        onClose={vi.fn()}
        onPushed={onPushed}
      />
    );

    expect(api.pushRun).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认推送' }));

    expect(api.pushRun).toHaveBeenCalledTimes(1);
    expect(api.pushRun).toHaveBeenCalledWith('cr-1', { remote: 'origin', confirm: true });

    const busyButton = screen.getByRole('button', { name: '推送中…' });
    expect(busyButton).toBeDisabled();
    expect(busyButton).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(busyButton);
    expect(api.pushRun).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({
        run: {
          pushConfirmedAt: '2026-12-16T01:02:03Z',
          pushedBranch: 'feature/push-review',
          pushedRemote: 'origin'
        }
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('push-success')).toHaveTextContent(
        'pushConfirmedAt：2026-12-16T01:02:03Z'
      );
    });
    expect(onPushed).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '已推送' })).toBeDisabled();
  });

  it('409 push_confirmation_required 展示真实错误且不假装成功', async () => {
    const error = Object.assign(
      new Error('push_confirmation_required (409)：push requires explicit confirmation'),
      { code: 'push_confirmation_required', status: 409 }
    );
    vi.mocked(api.pushRun).mockRejectedValueOnce(error);
    const onPushed = vi.fn();
    render(
      <PushConfirm
        open
        codeRunId="cr-1"
        branch="feature/push-review"
        onClose={vi.fn()}
        onPushed={onPushed}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '确认推送' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'push_confirmation_required (409)：push requires explicit confirmation'
    );
    expect(onPushed).not.toHaveBeenCalled();
    expect(screen.queryByTestId('push-success')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认推送' })).not.toBeDisabled();
  });
});
