import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '../../api/types';
import type { SidebarProps } from '../contracts';
import { WorkspaceSidebar } from './WorkspaceSidebar';

afterEach(cleanup);

const runs: RunSummary[] = [
  {
    id: 'run-alpha',
    objective: '构建工作区外壳与运行侧栏',
    status: 'running',
    coordinatorStatus: 'working',
    coordinatorAgent: 'codex',
    permissionMode: 'auto-edits'
  },
  {
    id: 'run-beta',
    objective: '审查移动抽屉',
    status: 'done',
    coordinatorStatus: 'done',
    coordinatorAgent: 'claude',
    permissionMode: 'full'
  },
  {
    id: 'run-gamma',
    objective: '修复搜索状态',
    status: 'failed',
    coordinatorAgent: 'gemini',
    permissionMode: 'supervised'
  }
];

function makeProps(overrides: Partial<SidebarProps> = {}): SidebarProps {
  return {
    runs,
    selectedRunId: 'run-alpha',
    loading: false,
    onSelectRun: vi.fn(),
    onNewRun: vi.fn(),
    mobileOpen: false,
    onCloseMobile: vi.fn(),
    ...overrides
  };
}

describe('WorkspaceSidebar', () => {
  it('shows the brand, search field, list and primary new-run action', () => {
    const props = makeProps();
    render(<WorkspaceSidebar {...props} />);

    expect(screen.getByText('Agent Office')).toBeInTheDocument();
    expect(screen.getByText('工作区')).toBeInTheDocument();
    expect(screen.getByLabelText('搜索运行')).toHaveAttribute(
      'placeholder',
      '目标、ID、协调者或状态'
    );
    expect(screen.getByText('构建工作区外壳与运行侧栏')).toBeInTheDocument();
    expect(screen.getByText('审查移动抽屉')).toBeInTheDocument();
    expect(screen.getByText('修复搜索状态')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '新建运行' }));
    expect(props.onNewRun).toHaveBeenCalledTimes(1);
  });

  it('filters by objective, id, coordinator agent and raw or localized status', () => {
    render(<WorkspaceSidebar {...makeProps()} />);
    const search = screen.getByLabelText('搜索运行');

    fireEvent.change(search, { target: { value: '移动抽屉' } });
    expect(screen.getByText('审查移动抽屉')).toBeInTheDocument();
    expect(screen.queryByText('构建工作区外壳与运行侧栏')).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'run-alpha' } });
    expect(screen.getByText('构建工作区外壳与运行侧栏')).toBeInTheDocument();
    expect(screen.queryByText('修复搜索状态')).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'gemini' } });
    expect(screen.getByText('修复搜索状态')).toBeInTheDocument();
    expect(screen.queryByText('审查移动抽屉')).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'done' } });
    expect(screen.getByText('审查移动抽屉')).toBeInTheDocument();
    expect(screen.queryByText('构建工作区外壳与运行侧栏')).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: '已完成' } });
    expect(screen.getByText('审查移动抽屉')).toBeInTheDocument();
    expect(screen.queryByText('修复搜索状态')).not.toBeInTheDocument();
  });

  it('clears a search with the clear button and Escape', () => {
    render(<WorkspaceSidebar {...makeProps()} />);
    const search = screen.getByLabelText('搜索运行');

    expect(screen.queryByRole('button', { name: '清除搜索' })).not.toBeInTheDocument();
    fireEvent.change(search, { target: { value: '不存在' } });
    expect(screen.getByText('没有匹配的运行')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '新建运行' })).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(search).toHaveValue('');
    expect(screen.getByText('构建工作区外壳与运行侧栏')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: 'run-beta' } });
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).toHaveValue('');
  });

  it('marks the selected run, reflects status color and selects another run', () => {
    const props = makeProps();
    const { container } = render(<WorkspaceSidebar {...props} />);

    const selected = container.querySelector<HTMLButtonElement>('[data-run-id="run-alpha"]');
    const next = container.querySelector<HTMLButtonElement>('[data-run-id="run-beta"]');
    const failed = container.querySelector<HTMLButtonElement>('[data-run-id="run-gamma"]');
    expect(selected).not.toBeNull();
    expect(next).not.toBeNull();
    expect(failed).not.toBeNull();
    expect(selected).toHaveClass('is-selected');
    expect(selected).toHaveAttribute('aria-current', 'true');
    expect(selected?.querySelector('.ao-run-dot')).toHaveClass('is-running');
    expect(container.querySelector('[data-run-id="run-beta"] .ao-run-dot')).toHaveClass(
      'is-success'
    );
    expect(container.querySelector('[data-run-id="run-gamma"] .ao-run-dot')).toHaveClass(
      'is-danger'
    );
    expect(container.querySelector('[data-run-id="run-beta"] .ao-run-permission')).toHaveClass(
      'is-full'
    );

    fireEvent.click(next as HTMLButtonElement);
    expect(props.onSelectRun).toHaveBeenCalledWith('run-beta');
    expect(props.onCloseMobile).toHaveBeenCalledTimes(1);
  });

  it('renders loading text and skeleton instead of the empty state', () => {
    render(<WorkspaceSidebar {...makeProps({ runs: [], loading: true })} />);

    expect(screen.getByTestId('workspace-sidebar')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('正在加载运行…');
    expect(screen.getByTestId('sidebar-skeleton')).toBeInTheDocument();
    expect(screen.queryByText('还没有运行')).not.toBeInTheDocument();
  });

  it('shows an empty state with a new-run action when there are no runs', () => {
    const props = makeProps({ runs: [], loading: false });
    render(<WorkspaceSidebar {...props} />);

    expect(screen.getByText('还没有运行')).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: '新建运行' });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1]);
    expect(props.onNewRun).toHaveBeenCalledTimes(1);
  });

  it('applies mobile drawer state and closes from backdrop, button and Escape', () => {
    const props = makeProps({ mobileOpen: true });
    render(<WorkspaceSidebar {...props} />);

    expect(screen.getByTestId('workspace-sidebar')).toHaveClass('is-mobile-open');

    fireEvent.click(screen.getByRole('button', { name: '关闭导航遮罩' }));
    fireEvent.click(screen.getByRole('button', { name: '关闭导航' }));
    fireEvent.keyDown(document, { key: 'Escape' });

    expect(props.onCloseMobile).toHaveBeenCalledTimes(3);
  });

  it('omits the backdrop and drawer class while closed', () => {
    render(<WorkspaceSidebar {...makeProps({ mobileOpen: false })} />);

    expect(screen.getByTestId('workspace-sidebar')).not.toHaveClass('is-mobile-open');
    expect(screen.queryByRole('button', { name: '关闭导航遮罩' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '关闭导航' })).not.toBeInTheDocument();
  });

  it('moves focus into the open mobile drawer and restores it on close', async () => {
    const trigger = document.createElement('button');
    trigger.textContent = '打开导航';
    document.body.appendChild(trigger);
    trigger.focus();
    expect(trigger).toHaveFocus();

    const { rerender } = render(<WorkspaceSidebar {...makeProps({ mobileOpen: true })} />);
    await waitFor(() => expect(screen.getByRole('button', { name: '关闭导航' })).toHaveFocus());

    rerender(<WorkspaceSidebar {...makeProps({ mobileOpen: false })} />);
    await waitFor(() => expect(trigger).toHaveFocus());
    trigger.remove();
  });
});
