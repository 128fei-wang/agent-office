import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary, Workspace } from '../../api/types';
import { WorkspaceSidebar, type WorkspaceSidebarProps } from './WorkspaceSidebar';

const { getCurrentRunMock } = vi.hoisted(() => ({
  getCurrentRunMock: vi.fn()
}));

vi.mock('../../api/client', () => ({
  api: {
    getCurrentRun: getCurrentRunMock
  }
}));

const originalVersion = window.AGENT_OFFICE_VERSION;

beforeEach(() => {
  getCurrentRunMock.mockReset();
  getCurrentRunMock.mockRejectedValue(
    Object.assign(new Error('no current run'), {
      status: 404,
      code: 'no_current_run'
    })
  );
});

afterEach(() => {
  cleanup();
  if (originalVersion === undefined) delete window.AGENT_OFFICE_VERSION;
  else window.AGENT_OFFICE_VERSION = originalVersion;
});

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

function makeProps(overrides: Partial<WorkspaceSidebarProps> = {}): WorkspaceSidebarProps {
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
    expect(next).not.toHaveAttribute('aria-current');
    expect(failed).not.toHaveAttribute('aria-current');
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

  it('groups runs by workspace, defaults groups to expanded, and folds each group', () => {
    const groupedRuns: RunSummary[] = [
      {
        id: 'alpha-1',
        objective: 'Alpha 工作 1',
        status: 'running',
        workspaceId: 'ws-alpha',
        workspaceName: '项目 Alpha'
      },
      {
        id: 'beta-1',
        objective: 'Beta 工作',
        status: 'done',
        workspaceId: 'ws-beta',
        workspaceName: '项目 Beta'
      },
      {
        id: 'alpha-2',
        objective: 'Alpha 工作 2',
        status: 'done',
        workspaceId: 'ws-alpha',
        workspaceName: '项目 Alpha'
      },
      {
        id: 'ungrouped-1',
        objective: '未归属工作',
        status: 'failed'
      }
    ];

    render(<WorkspaceSidebar {...makeProps({ runs: groupedRuns })} />);

    const groups = screen.getAllByTestId('sidebar-group');
    expect(groups).toHaveLength(3);
    expect(groups[0]).toHaveAttribute('data-group-key', '项目 Alpha');
    expect(groups[0]).toHaveTextContent('项目 Alpha');
    expect(groups[0]).toHaveTextContent('2');
    expect(groups[1]).toHaveTextContent('项目 Beta');
    expect(groups[2]).toHaveTextContent('未分组');

    const alphaToggle = within(groups[0]).getByRole('button', { name: /项目 Alpha/ });
    expect(alphaToggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(groups[0]).getByText('Alpha 工作 1')).toBeInTheDocument();

    fireEvent.click(alphaToggle);
    expect(alphaToggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(groups[0]).queryByText('Alpha 工作 1')).not.toBeInTheDocument();
    expect(within(groups[1]).getByText('Beta 工作')).toBeInTheDocument();

    fireEvent.click(alphaToggle);
    expect(alphaToggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(groups[0]).getByText('Alpha 工作 1')).toBeInTheDocument();
  });

  it('filters runs across groups by workspace or run fields and keeps the clear-search empty state', () => {
    const groupedRuns: RunSummary[] = [
      {
        id: 'alpha-1',
        objective: 'Alpha 工作',
        status: 'running',
        workspaceId: 'ws-alpha',
        workspaceName: '项目 Alpha'
      },
      {
        id: 'beta-1',
        objective: 'Beta 工作',
        status: 'done',
        workspaceId: 'ws-beta',
        workspaceName: '项目 Beta'
      }
    ];
    render(<WorkspaceSidebar {...makeProps({ runs: groupedRuns })} />);
    const search = screen.getByLabelText('搜索运行');

    fireEvent.change(search, { target: { value: 'Beta' } });
    expect(screen.getAllByTestId('sidebar-group')).toHaveLength(1);
    expect(screen.getByText('Beta 工作')).toBeInTheDocument();
    expect(screen.queryByText('Alpha 工作')).not.toBeInTheDocument();
    expect(screen.getByText('1 / 2')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: '项目 Alpha' } });
    expect(screen.getAllByTestId('sidebar-group')).toHaveLength(1);
    expect(screen.getByText('Alpha 工作')).toBeInTheDocument();
    expect(screen.queryByText('Beta 工作')).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: '没有这个项目' } });
    expect(screen.getByText('没有匹配的运行')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '显示全部运行' }));
    expect(screen.getAllByTestId('sidebar-group')).toHaveLength(2);
    expect(search).toHaveValue('');
  });

  it('shows numeric and string unread badges, hides zero, and caps values at 99+', () => {
    const unreadRuns: RunSummary[] = [
      { id: 'unread-2', objective: '两条未读', status: 'running', unreadCount: 2 },
      { id: 'unread-7', objective: '字符串未读', status: 'done', unreadCount: '7' },
      { id: 'unread-zero', objective: '零未读', status: 'done', unreadCount: 0 },
      { id: 'unread-120', objective: '大量未读', status: 'failed', unreadCount: '120' },
      { id: 'unread-missing', objective: '缺少未读', status: 'done' }
    ];
    const { container } = render(
      <WorkspaceSidebar {...makeProps({ runs: unreadRuns, selectedRunId: 'unread-2' })} />
    );
    const badgeFor = (runId: string) => {
      const row = container.querySelector(`[data-run-id="${runId}"]`) as HTMLElement;
      return within(row).queryByTestId('sidebar-unread-badge');
    };

    expect(badgeFor('unread-2')).toHaveTextContent('2');
    expect(badgeFor('unread-2')).toHaveAttribute('aria-label', '2 条未读');
    expect(badgeFor('unread-7')).toHaveTextContent('7');
    expect(badgeFor('unread-zero')).not.toBeInTheDocument();
    expect(badgeFor('unread-120')).toHaveTextContent('99+');
    expect(badgeFor('unread-120')).toHaveAttribute('aria-label', '120 条未读');
    expect(badgeFor('unread-missing')).not.toBeInTheDocument();
  });

  it('shows the current bridge Run and switches to it when it differs from the selected run', async () => {
    getCurrentRunMock.mockResolvedValueOnce({
      currentRunId: 'run-beta',
      run: {
        id: 'run-beta',
        objective: '审查移动抽屉',
        status: 'done',
        workspaceName: '项目 Beta'
      }
    });
    const props = makeProps();
    render(<WorkspaceSidebar {...props} />);

    const current = await screen.findByTestId('sidebar-current-run');
    expect(current).toHaveTextContent('当前 bridge Run');
    expect(current).toHaveTextContent('审查移动抽屉');
    expect(current).toHaveTextContent('run-beta');
    expect(current).toHaveTextContent('已完成');

    const button = within(current).getByRole('button');
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(props.onSelectRun).toHaveBeenCalledWith('run-beta');
    expect(props.onCloseMobile).toHaveBeenCalledTimes(1);
  });

  it('silently ignores a missing bridge binding and skips fetching when a current run id is supplied', async () => {
    const first = render(<WorkspaceSidebar {...makeProps()} />);
    await waitFor(() => expect(getCurrentRunMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('sidebar-current-run')).not.toBeInTheDocument();
    expect(first.container).not.toHaveTextContent('no_current_run');
    expect(first.container).not.toHaveTextContent('读取当前 Run 失败');
    first.unmount();

    getCurrentRunMock.mockClear();
    render(
      <WorkspaceSidebar
        {...makeProps({
          runs: [
            ...runs,
            {
              id: 'run-delta',
              objective: '外部当前运行',
              status: 'running',
              workspaceName: '项目 Delta'
            }
          ],
          currentBridgeRunId: 'run-delta'
        })}
      />
    );
    expect(screen.getByTestId('sidebar-current-run')).toHaveTextContent('外部当前运行');
    expect(getCurrentRunMock).not.toHaveBeenCalled();
  });

  it('shows the injected bridge version at the bottom and omits it when absent', () => {
    delete window.AGENT_OFFICE_VERSION;
    const { rerender } = render(<WorkspaceSidebar {...makeProps()} />);
    expect(screen.queryByTestId('sidebar-version')).not.toBeInTheDocument();

    window.AGENT_OFFICE_VERSION = '1.72.0';
    rerender(<WorkspaceSidebar {...makeProps()} />);
    expect(screen.getByTestId('sidebar-version')).toHaveTextContent('v1.72.0');

    window.AGENT_OFFICE_VERSION = 'v1.73.0';
    rerender(<WorkspaceSidebar {...makeProps()} />);
    expect(screen.getByTestId('sidebar-version')).toHaveTextContent('v1.73.0');
  });

  it('keeps grouped controls usable in the mobile drawer without removing close behavior', () => {
    const props = makeProps({
      mobileOpen: true,
      runs: [
        {
          id: 'mobile-alpha',
          objective: '移动端 Alpha',
          status: 'running',
          workspaceName: '项目 Alpha'
        },
        {
          id: 'mobile-beta',
          objective: '移动端 Beta',
          status: 'done',
          workspaceName: '项目 Beta'
        }
      ]
    });
    render(<WorkspaceSidebar {...props} />);

    expect(screen.getByTestId('workspace-sidebar')).toHaveClass('is-mobile-open');
    const groupToggle = screen.getByRole('button', { name: /项目 Alpha/ });
    expect(groupToggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(groupToggle);
    expect(groupToggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('button', { name: '关闭导航' }));
    expect(props.onCloseMobile).toHaveBeenCalledTimes(1);
  });

  it('uses workspace names for groups, the current run and search', () => {
    const mappedRuns: RunSummary[] = [
      {
        id: 'run-alpha-1',
        objective: 'Alpha 工作 1',
        status: 'running',
        workspaceId: 'ws-alpha',
        workspaceName: '旧名称'
      },
      {
        id: 'run-alpha-2',
        objective: 'Alpha 工作 2',
        status: 'done',
        workspaceId: 'ws-alpha'
      },
      {
        id: 'run-beta',
        objective: 'Beta 工作',
        status: 'done',
        workspaceId: 'ws-beta'
      }
    ];
    const workspaceOptions: Workspace[] = [
      { id: 'ws-alpha', name: '真实项目 Alpha' },
      { id: 'ws-beta', name: '真实项目 Beta' }
    ];

    render(
      <WorkspaceSidebar
        {...makeProps({
          runs: mappedRuns,
          workspaces: workspaceOptions,
          selectedRunId: 'run-alpha-1',
          currentBridgeRunId: 'run-beta'
        })}
      />
    );

    const groups = screen.getAllByTestId('sidebar-group');
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveAttribute('data-group-key', 'ws-alpha');
    expect(groups[0]).toHaveTextContent('真实项目 Alpha');
    expect(groups[0]).toHaveTextContent('2');
    expect(groups[0]).not.toHaveTextContent('旧名称');
    expect(groups[1]).toHaveAttribute('data-group-key', 'ws-beta');
    expect(groups[1]).toHaveTextContent('真实项目 Beta');

    const current = screen.getByTestId('sidebar-current-run');
    expect(current).toHaveTextContent('Beta 工作');
    expect(current).toHaveTextContent('run-beta');
    expect(within(current).getByTestId('sidebar-current-workspace')).toHaveTextContent(
      '真实项目 Beta'
    );

    fireEvent.change(screen.getByLabelText('搜索运行'), {
      target: { value: '真实项目 Beta' }
    });
    const filteredGroups = screen.getAllByTestId('sidebar-group');
    expect(filteredGroups).toHaveLength(1);
    expect(filteredGroups[0]).toHaveAttribute('data-group-key', 'ws-beta');
    expect(within(filteredGroups[0]).getByText('Beta 工作')).toBeInTheDocument();
    expect(screen.queryByText('Alpha 工作 1')).not.toBeInTheDocument();
  });

  it('keeps same-named workspaces separate by workspace id', () => {
    const duplicateNameRuns: RunSummary[] = [
      { id: 'run-one', objective: '项目一工作', status: 'running', workspaceId: 'ws-one' },
      { id: 'run-two', objective: '项目二工作', status: 'done', workspaceId: 'ws-two' }
    ];
    const duplicateNameWorkspaces: Workspace[] = [
      { id: 'ws-one', name: '同名项目' },
      { id: 'ws-two', name: '同名项目' }
    ];

    render(
      <WorkspaceSidebar
        {...makeProps({ runs: duplicateNameRuns, workspaces: duplicateNameWorkspaces })}
      />
    );

    const groups = screen.getAllByTestId('sidebar-group');
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveAttribute('data-group-key', 'ws-one');
    expect(groups[1]).toHaveAttribute('data-group-key', 'ws-two');
    expect(within(groups[0]).getByText('同名项目')).toBeInTheDocument();
    expect(within(groups[1]).getByText('同名项目')).toBeInTheDocument();
    expect(within(groups[0]).getByText('项目一工作')).toBeInTheDocument();
    expect(within(groups[1]).getByText('项目二工作')).toBeInTheDocument();
  });

  it('falls back to workspace id and ungrouped when no workspace name exists', () => {
    const fallbackRuns: RunSummary[] = [
      { id: 'run-raw', objective: '只有工作区 ID', status: 'running', workspaceId: 'ws-raw' },
      { id: 'run-none', objective: '无工作区信息', status: 'done' }
    ];

    render(<WorkspaceSidebar {...makeProps({ runs: fallbackRuns, workspaces: [] })} />);

    const groups = screen.getAllByTestId('sidebar-group');
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveAttribute('data-group-key', 'ws-raw');
    expect(within(groups[0]).getByText('ws-raw')).toBeInTheDocument();
    expect(groups[1]).toHaveAttribute('data-group-key', '未分组');
    expect(within(groups[1]).getByText('未分组')).toBeInTheDocument();
  });

  it('waits for an injected bridge run summary instead of showing an unresolved placeholder', () => {
    const { rerender } = render(
      <WorkspaceSidebar
        {...makeProps({
          runs: [],
          loading: true,
          currentBridgeRunId: 'run-later'
        })}
      />
    );

    expect(screen.queryByTestId('sidebar-current-run')).not.toBeInTheDocument();
    expect(screen.queryByText('run-later')).not.toBeInTheDocument();

    rerender(
      <WorkspaceSidebar
        {...makeProps({
          runs: [
            {
              id: 'run-later',
              objective: '稍后加载的运行',
              status: 'running',
              workspaceId: 'ws-later'
            }
          ],
          workspaces: [{ id: 'ws-later', name: '稍后项目' }],
          loading: false,
          selectedRunId: 'run-later',
          currentBridgeRunId: 'run-later'
        })}
      />
    );

    const current = screen.getByTestId('sidebar-current-run');
    expect(current).toHaveTextContent('稍后加载的运行');
    expect(within(current).getByTestId('sidebar-current-workspace')).toHaveTextContent('稍后项目');
    const currentButton = within(current).getByRole('button');
    expect(currentButton).toBeDisabled();
    expect(currentButton).toHaveAttribute('data-current-selected', 'true');
    expect(currentButton).toHaveAttribute('aria-current', 'true');
  });

  it('keeps search and collapsed groups when switching the selected run', () => {
    const statefulRuns: RunSummary[] = [
      {
        id: 'stateful-a',
        objective: '保留搜索 Alpha',
        status: 'running',
        workspaceId: 'ws-state'
      },
      {
        id: 'stateful-b',
        objective: '切换运行 Beta',
        status: 'done',
        workspaceId: 'ws-state'
      }
    ];
    const workspaceOptions: Workspace[] = [{ id: 'ws-state', name: '状态项目' }];
    const { rerender } = render(
      <WorkspaceSidebar
        {...makeProps({
          runs: statefulRuns,
          workspaces: workspaceOptions,
          selectedRunId: 'stateful-a'
        })}
      />
    );

    const groupToggle = screen.getByRole('button', { name: /状态项目/ });
    fireEvent.click(groupToggle);
    expect(groupToggle).toHaveAttribute('aria-expanded', 'false');

    const search = screen.getByLabelText('搜索运行');
    fireEvent.change(search, { target: { value: '切换运行' } });
    expect(screen.getByText('切换运行 Beta')).toBeInTheDocument();

    rerender(
      <WorkspaceSidebar
        {...makeProps({
          runs: statefulRuns,
          workspaces: workspaceOptions,
          selectedRunId: 'stateful-b'
        })}
      />
    );
    expect(search).toHaveValue('切换运行');
    expect(screen.getByText('切换运行 Beta')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
    expect(screen.getByRole('button', { name: /状态项目/ })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
  });

  it('links to the classic workbench fallback beside the version information', () => {
    window.AGENT_OFFICE_VERSION = '1.72.0';
    const { rerender } = render(<WorkspaceSidebar {...makeProps()} />);

    const link = screen.getByTestId('sidebar-classic-link');
    expect(link.tagName).toBe('A');
    expect(link).toHaveAttribute('href', '/work.html');
    expect(link).toHaveAttribute('title', '打开经典工作台（旧入口回退）');
    expect(link).toHaveAttribute('aria-label', '打开经典版工作台');
    expect(link).toHaveTextContent('经典版');
    expect(screen.getByTestId('sidebar-version')).toHaveTextContent('v1.72.0');

    delete window.AGENT_OFFICE_VERSION;
    rerender(<WorkspaceSidebar {...makeProps()} />);
    expect(screen.queryByTestId('sidebar-version')).not.toBeInTheDocument();
    expect(screen.getByTestId('sidebar-classic-link')).toBeInTheDocument();
  });
});
