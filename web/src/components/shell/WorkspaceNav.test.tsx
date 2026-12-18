import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceNav } from './WorkspaceNav';

afterEach(cleanup);

describe('WorkspaceNav', () => {
  it('renders four primary entries and marks the active view', () => {
    const onSelect = vi.fn();
    render(<WorkspaceNav activeView="main" onSelect={onSelect} />);
    const nav = screen.getByTestId('workspace-nav');
    expect(nav).toHaveAttribute('aria-label', '工作区主导航');
    expect(screen.getByTestId('nav-main')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('nav-timeline')).not.toHaveAttribute('aria-current');
    expect(screen.getByTestId('nav-workflows')).toBeInTheDocument();
    expect(screen.getByTestId('nav-ecosystem')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('nav-timeline'));
    fireEvent.click(screen.getByTestId('nav-workflows'));
    fireEvent.click(screen.getByTestId('nav-ecosystem'));
    fireEvent.click(screen.getByTestId('nav-main'));
    expect(onSelect.mock.calls.map((call) => call[0])).toEqual([
      'timeline',
      'workflows',
      'ecosystem',
      'main'
    ]);
  });

  it('marks timeline as the active view', () => {
    render(<WorkspaceNav activeView="timeline" onSelect={vi.fn()} />);
    expect(screen.getByTestId('nav-timeline')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('nav-main')).not.toHaveAttribute('aria-current');
  });
});
