import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceNav } from './WorkspaceNav';

afterEach(cleanup);

describe('WorkspaceNav', () => {
  it('renders five primary entries and marks the active view', () => {
    const onSelect = vi.fn();
    render(<WorkspaceNav activeView="main" onSelect={onSelect} />);
    const nav = screen.getByTestId('workspace-nav');
    expect(nav).toHaveAttribute('aria-label', '工作区主导航');
    expect(screen.getByTestId('nav-main')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('nav-worktrees')).toHaveTextContent('工作树');
    expect(screen.getByTestId('nav-worktrees')).toHaveAttribute(
      'title',
      'worktree 状态、PR 与同题竞速'
    );
    expect(screen.getByTestId('nav-timeline')).not.toHaveAttribute('aria-current');
    expect(screen.getByTestId('nav-workflows')).toBeInTheDocument();
    expect(screen.getByTestId('nav-ecosystem')).toBeInTheDocument();
    expect(nav).toHaveTextContent('一个工作区，五个入口');

    fireEvent.click(screen.getByTestId('nav-worktrees'));
    fireEvent.click(screen.getByTestId('nav-timeline'));
    fireEvent.click(screen.getByTestId('nav-workflows'));
    fireEvent.click(screen.getByTestId('nav-ecosystem'));
    fireEvent.click(screen.getByTestId('nav-main'));
    expect(onSelect.mock.calls.map((call) => call[0])).toEqual([
      'worktrees',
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

  it('marks worktrees as the active view', () => {
    render(<WorkspaceNav activeView="worktrees" onSelect={vi.fn()} />);
    expect(screen.getByTestId('nav-worktrees')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('nav-main')).not.toHaveAttribute('aria-current');
  });
});
