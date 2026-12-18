import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspaceStore } from '../../store/workspaceStore';
import { GlobalFeedback } from './GlobalFeedback';

beforeEach(() => {
  useWorkspaceStore.setState({ feedbackItems: [] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('GlobalFeedback', () => {
  it('renders nothing until feedback exists', () => {
    render(<GlobalFeedback />);
    expect(screen.queryByTestId('global-feedback')).toBeNull();
  });

  it('shows pushed feedback, allows dismiss and auto-dismisses success items', () => {
    vi.useFakeTimers();
    render(<GlobalFeedback />);
    act(() => {
      useWorkspaceStore.getState().pushFeedback({
        id: 'f1',
        tone: 'success',
        title: '已验收并合入 dev',
        detail: '完成验收面板'
      });
    });
    expect(screen.getByTestId('global-feedback')).toBeTruthy();
    expect(screen.getByText('已验收并合入 dev')).toBeTruthy();
    expect(screen.getByText('完成验收面板')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(4500);
    });
    expect(screen.queryByTestId('global-feedback')).toBeNull();

    act(() => {
      useWorkspaceStore.getState().pushFeedback({ id: 'f2', tone: 'danger', title: '验收失败' });
    });
    expect(screen.getByRole('alert').textContent).toContain('验收失败');
    fireEvent.click(screen.getByLabelText('关闭提示：验收失败'));
    expect(screen.queryByTestId('global-feedback')).toBeNull();
  });

  it('keeps at most four recent items', () => {
    render(<GlobalFeedback />);
    act(() => {
      for (let i = 0; i < 6; i += 1) {
        useWorkspaceStore.getState().pushFeedback({ tone: 'info', title: `提示 ${i}` });
      }
    });
    expect(screen.getAllByRole('status')).toHaveLength(4);
    expect(screen.queryByText('提示 0')).toBeNull();
    expect(screen.getByText('提示 5')).toBeTruthy();
  });
});
