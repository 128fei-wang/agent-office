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

describe('WorkspaceHeader ecosystem entry', () => {
  it('opens the ecosystem center from the overflow menu once', () => {
    const onOpenEcosystem = vi.fn();
    render(<WorkspaceHeader {...makeProps({ onOpenEcosystem })} />);
    const trigger = screen.getByRole('button', { name: '更多操作' });
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: '更多操作' });
    const item = within(menu).getByRole('menuitem', { name: '生态中心…' });
    expect(item).toHaveAttribute('data-testid', 'open-ecosystem');
    fireEvent.click(item);
    expect(onOpenEcosystem).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: '更多操作' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('omits the menu item when the handler is not wired', () => {
    render(<WorkspaceHeader {...makeProps()} />);
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    expect(screen.queryByRole('menuitem', { name: '生态中心…' })).not.toBeInTheDocument();
  });
});
