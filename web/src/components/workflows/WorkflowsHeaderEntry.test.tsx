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

describe('WorkspaceHeader workflow entry', () => {
  it('opens workflows from the overflow menu once and restores menu state', () => {
    const onOpenWorkflows = vi.fn();
    render(<WorkspaceHeader {...makeProps({ onOpenWorkflows })} />);
    const trigger = screen.getByRole('button', { name: '更多操作' });
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: '更多操作' });
    const item = within(menu).getByRole('menuitem', { name: '工作流…' });
    expect(item).toHaveAttribute('data-testid', 'open-workflows');
    fireEvent.click(item);
    expect(onOpenWorkflows).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: '更多操作' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('omits the menu item when the handler is not wired', () => {
    render(<WorkspaceHeader {...makeProps()} />);
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    expect(screen.queryByRole('menuitem', { name: '工作流…' })).not.toBeInTheDocument();
  });
});
