import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HeaderProps } from '../contracts';
import { WorkspaceHeader } from '../shell/WorkspaceHeader';

function makeProps(overrides: Partial<HeaderProps> = {}): HeaderProps {
  return {
    run: null,
    transcript: null,
    loading: false,
    onToggleSidebar: vi.fn(),
    onNewRun: vi.fn(),
    onRefresh: vi.fn(),
    ...overrides
  };
}

afterEach(cleanup);

describe('WorkspaceHeader timeline entry', () => {
  it('opens the collaboration timeline from the overflow menu once', () => {
    const onOpenTimeline = vi.fn();
    render(<WorkspaceHeader {...makeProps({ onOpenTimeline })} />);
    const trigger = screen.getByRole('button', { name: '更多操作' });
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: '更多操作' });
    const item = within(menu).getByRole('menuitem', { name: '协作时间线…' });
    expect(item).toHaveAttribute('data-testid', 'open-timeline');
    fireEvent.click(item);
    expect(onOpenTimeline).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: '更多操作' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('omits the menu item when the handler is not wired', () => {
    render(<WorkspaceHeader {...makeProps()} />);
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    expect(screen.queryByRole('menuitem', { name: '协作时间线…' })).not.toBeInTheDocument();
  });
});
