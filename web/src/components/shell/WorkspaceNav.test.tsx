import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceNav } from './WorkspaceNav';

afterEach(cleanup);

describe('WorkspaceNav', () => {
  it('renders six primary entries and marks the active view', () => {
    const onSelect = vi.fn();
    render(<WorkspaceNav activeView="main" onSelect={onSelect} />);
    const nav = screen.getByTestId('workspace-nav');
    expect(nav).toHaveAttribute('aria-label', '工作区主导航');
    expect(screen.getByTestId('nav-main')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('nav-worktrees')).toHaveTextContent('工作树');
    expect(screen.getByTestId('nav-main')).toHaveAttribute(
      'title',
      '和主 Agent 对话，直接完成或协调任务（g 然后 m）'
    );
    expect(screen.getByTestId('nav-worktrees')).toHaveAttribute(
      'title',
      'worktree 状态、PR 与同题竞速（g 然后 w）'
    );
    expect(screen.getByTestId('nav-bots')).toHaveTextContent('AI 同事');
    expect(screen.getByTestId('nav-bots')).toHaveAttribute(
      'title',
      '从模板创建 AI 同事，绑定自动化并对话（g 然后 b）'
    );
    expect(screen.getByTestId('nav-timeline')).toHaveAttribute(
      'title',
      '多 Agent 协作回放与回执（g 然后 t）'
    );
    expect(screen.getByTestId('nav-workflows')).toHaveAttribute(
      'title',
      'Durable Workflows 与触发记录（g 然后 f）'
    );
    expect(screen.getByTestId('nav-ecosystem')).toHaveAttribute(
      'title',
      '自动化、Skills/MCP 与 Agent 目录（g 然后 e）'
    );
    expect(screen.getByTestId('nav-timeline')).not.toHaveAttribute('aria-current');
    expect(screen.getByTestId('nav-workflows')).toBeInTheDocument();
    expect(screen.getByTestId('nav-ecosystem')).toBeInTheDocument();
    expect(nav).toHaveTextContent('一个工作区，六个入口');

    const buttons = within(nav).getAllByRole('button');
    expect(buttons).toHaveLength(6);
    expect(buttons.map((button) => button.getAttribute('data-testid'))).toEqual([
      'nav-main',
      'nav-worktrees',
      'nav-bots',
      'nav-timeline',
      'nav-workflows',
      'nav-ecosystem'
    ]);
    expect(buttons[2]).toBe(screen.getByTestId('nav-bots'));

    fireEvent.click(screen.getByTestId('nav-worktrees'));
    fireEvent.click(screen.getByTestId('nav-bots'));
    fireEvent.click(screen.getByTestId('nav-timeline'));
    fireEvent.click(screen.getByTestId('nav-workflows'));
    fireEvent.click(screen.getByTestId('nav-ecosystem'));
    fireEvent.click(screen.getByTestId('nav-main'));
    expect(onSelect.mock.calls.map((call) => call[0])).toEqual([
      'worktrees',
      'bots',
      'timeline',
      'workflows',
      'ecosystem',
      'main'
    ]);
  });

  it('marks bots as the active view', () => {
    render(<WorkspaceNav activeView="bots" onSelect={vi.fn()} />);
    expect(screen.getByTestId('nav-bots')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('nav-main')).not.toHaveAttribute('aria-current');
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
