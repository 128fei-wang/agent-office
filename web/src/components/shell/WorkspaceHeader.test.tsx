import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary, Transcript } from '../../api/types';
import type { HeaderProps } from '../contracts';
import { PERMISSION_HINTS } from '../../utils/format';
import { WorkspaceHeader } from './WorkspaceHeader';

afterEach(cleanup);

const run: RunSummary = {
  id: 'run-header-1',
  objective: '重构工作区外壳并验证长标题在窄屏中的单行省略表现',
  status: 'running',
  coordinatorStatus: 'working',
  coordinatorAgent: 'codex',
  providerId: 'openai',
  model: 'gpt-5',
  effort: 'high',
  permissionMode: 'full'
};

function makeProps(overrides: Partial<HeaderProps> = {}): HeaderProps {
  return {
    run,
    transcript: null,
    loading: false,
    onToggleSidebar: vi.fn(),
    onNewRun: vi.fn(),
    onRefresh: vi.fn(),
    ...overrides
  };
}

describe('WorkspaceHeader', () => {
  it('shows run title, statuses, full access warning and coordinator route', () => {
    render(<WorkspaceHeader {...makeProps()} />);

    const heading = screen.getByRole('heading', { level: 1, name: run.objective });
    expect(heading).toHaveAttribute('title', run.objective);
    expect(screen.getByText('运行中')).toBeInTheDocument();
    expect(screen.getByText('· 工作中…')).toBeInTheDocument();

    const permission = screen.getByText('Full access');
    expect(permission).toHaveClass('is-full');
    expect(permission.getAttribute('title')).toContain(PERMISSION_HINTS.full);
    expect(screen.getByText('codex · openai / gpt-5 / high')).toBeInTheDocument();
  });

  it('uses the regular permission style for non-full access', () => {
    render(
      <WorkspaceHeader
        {...makeProps({
          run: { ...run, permissionMode: 'auto-edits', coordinatorStatus: 'idle' }
        })}
      />
    );

    const permission = screen.getByText('Auto-accept edits');
    expect(permission).not.toHaveClass('is-full');
    expect(permission.getAttribute('title')).toContain(PERMISSION_HINTS['auto-edits']);
  });

  it('wires navigation, refresh and new-run actions', () => {
    const props = makeProps();
    render(<WorkspaceHeader {...props} />);

    fireEvent.click(screen.getByRole('button', { name: '切换导航' }));
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    fireEvent.click(screen.getByRole('button', { name: '新建运行' }));

    expect(props.onToggleSidebar).toHaveBeenCalledTimes(1);
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
    expect(props.onNewRun).toHaveBeenCalledTimes(1);
  });

  it('disables refresh and blocks duplicate calls while loading', () => {
    const props = makeProps({ loading: true });
    const { container } = render(<WorkspaceHeader {...props} />);

    const refresh = screen.getByRole('button', { name: '刷新中…' });
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('刷新中…')).toBeInTheDocument();
    expect(container.querySelector('.ao-spinner')).toBeInTheDocument();

    fireEvent.click(refresh);
    expect(props.onRefresh).not.toHaveBeenCalled();
  });

  it('keeps the app title and actions available without a selected run', () => {
    const props = makeProps({ run: null, transcript: null });
    render(<WorkspaceHeader {...props} />);

    expect(screen.getByRole('heading', { level: 1, name: 'Agent Office' })).toBeInTheDocument();
    expect(screen.getByText('未选择运行')).toBeInTheDocument();
    expect(screen.queryByText('Full access')).not.toBeInTheDocument();

    const refresh = screen.getByRole('button', { name: '刷新' });
    expect(refresh).toBeEnabled();
    fireEvent.click(refresh);
    fireEvent.click(screen.getByRole('button', { name: '新建运行' }));

    expect(props.onRefresh).toHaveBeenCalledTimes(1);
    expect(props.onNewRun).toHaveBeenCalledTimes(1);
  });

  it('falls back to coordinator status copy when run status is absent', () => {
    const transcript: Transcript = { run };
    render(
      <WorkspaceHeader
        {...makeProps({
          run: { ...run, status: undefined, coordinatorStatus: 'waking' },
          transcript
        })}
      />
    );

    expect(screen.getByText('唤醒中…')).toBeInTheDocument();
  });

  it('shows mailbox, remote and inspector entries only when handlers are provided', () => {
    const props = makeProps({
      onOpenMailbox: vi.fn(),
      onOpenRemote: vi.fn(),
      onOpenInspector: vi.fn()
    });
    render(<WorkspaceHeader {...props} />);

    fireEvent.click(screen.getByRole('button', { name: '邮箱、线程与多 Run' }));
    fireEvent.click(screen.getByRole('button', { name: '主机、配对与放置' }));
    fireEvent.click(screen.getByRole('button', { name: '打开审查面板' }));

    expect(props.onOpenMailbox).toHaveBeenCalledTimes(1);
    expect(props.onOpenRemote).toHaveBeenCalledTimes(1);
    expect(props.onOpenInspector).toHaveBeenCalledTimes(1);
  });

  it('omits optional entries when their handlers are absent', () => {
    render(<WorkspaceHeader {...makeProps()} />);

    expect(screen.queryByRole('button', { name: '邮箱、线程与多 Run' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '主机、配对与放置' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '打开审查面板' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('open-external-agents')).not.toBeInTheDocument();
  });

  it('shows the external agents entry in the header and overflow menu only when wired', () => {
    const onOpenExternalAgents = vi.fn();
    render(<WorkspaceHeader {...makeProps()} onOpenExternalAgents={onOpenExternalAgents} />);

    const direct = screen.getByTestId('open-external-agents');
    expect(direct).toHaveClass(
      'ao-header-button',
      'ao-header-utility',
      'ao-header-overflow-direct'
    );
    expect(direct).toHaveAttribute('aria-label', '添加外部 Agent');
    expect(direct).toHaveAttribute('title', '添加外部 Agent（g 然后 x）');
    expect(direct).toHaveTextContent('添加外部 Agent');
    fireEvent.click(direct);
    expect(onOpenExternalAgents).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    const menu = screen.getByRole('menu', { name: '更多操作' });
    const item = within(menu).getByTestId('open-external-agents');
    expect(item).toHaveAttribute('role', 'menuitem');
    expect(item).toHaveAttribute('aria-label', '添加外部 Agent');
    expect(item.getAttribute('title')).toContain('（g 然后 x）');
    expect(item).toHaveTextContent('添加外部 Agent');
    fireEvent.click(item);
    expect(onOpenExternalAgents).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('menu', { name: '更多操作' })).not.toBeInTheDocument();
  });

  it('links to the root Workbench entry with stable accessible metadata', () => {
    render(<WorkspaceHeader {...makeProps()} />);

    const link = screen.getByRole('link', { name: '打开 Workbench' });
    expect(link).toHaveAttribute('href', '/workbench.html');
    expect(link).toHaveAttribute('title', '打开 Workbench');
    expect(link).toHaveClass('ao-header-button', 'ao-header-workbench');
    expect(link).toHaveTextContent('Workbench');
  });

  it('shows pause and resume controls based on run scheduling state', () => {
    const onTogglePause = vi.fn();
    const { rerender } = render(<WorkspaceHeader {...makeProps({ onTogglePause })} />);

    const pause = screen.getByRole('button', { name: '暂停调度' });
    fireEvent.click(pause);
    expect(onTogglePause).toHaveBeenCalledTimes(1);

    rerender(<WorkspaceHeader {...makeProps({ run: { ...run, auto: false }, onTogglePause })} />);
    const resume = screen.getByRole('button', { name: '继续调度' });
    fireEvent.click(resume);
    expect(onTogglePause).toHaveBeenCalledTimes(2);

    rerender(
      <WorkspaceHeader
        {...makeProps({ run: { ...run, status: 'paused', auto: true }, onTogglePause })}
      />
    );
    expect(screen.getByRole('button', { name: '继续调度' })).toBeInTheDocument();

    rerender(<WorkspaceHeader {...makeProps({ run: null, onTogglePause })} />);
    expect(screen.queryByRole('button', { name: /调度/ })).not.toBeInTheDocument();
  });

  it('disables the schedule toggle and blocks duplicate clicks while busy', () => {
    const onTogglePause = vi.fn();
    render(<WorkspaceHeader {...makeProps({ onTogglePause, pauseBusy: true })} />);

    const button = screen.getByRole('button', { name: '处理中…' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveTextContent('处理中…');
    fireEvent.click(button);
    expect(onTogglePause).not.toHaveBeenCalled();
  });

  it('shows a capped mailbox unread badge and preserves the stable accessible name', () => {
    const props = makeProps({ onOpenMailbox: vi.fn(), unreadCount: 5 });
    const { rerender } = render(<WorkspaceHeader {...props} />);

    const mailbox = screen.getByRole('button', { name: '邮箱、线程与多 Run' });
    expect(mailbox).toHaveAttribute('title', '邮箱、线程与多 Run · 5 条未读');
    expect(screen.getByTestId('mailbox-unread-badge')).toHaveTextContent('5');

    rerender(<WorkspaceHeader {...props} unreadCount={135} />);
    expect(screen.getByRole('button', { name: '邮箱、线程与多 Run' })).toHaveAttribute(
      'title',
      '邮箱、线程与多 Run · 135 条未读'
    );
    expect(screen.getByTestId('mailbox-unread-badge')).toHaveTextContent('99+');

    rerender(<WorkspaceHeader {...props} unreadCount={0} />);
    const idleMailbox = screen.getByRole('button', { name: '邮箱、线程与多 Run' });
    expect(idleMailbox).toHaveAttribute('title', '邮箱、线程与多 Run');
    expect(screen.queryByTestId('mailbox-unread-badge')).not.toBeInTheDocument();
  });

  it('keeps primary actions direct and exposes secondary actions in the overflow menu', () => {
    const props = makeProps({
      onOpenMailbox: vi.fn(),
      onOpenRemote: vi.fn(),
      onOpenInspector: vi.fn()
    });
    render(<WorkspaceHeader {...props} />);

    const trigger = screen.getByRole('button', { name: '更多操作' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu', { name: '更多操作' })).not.toBeInTheDocument();

    expect(screen.getByRole('button', { name: '打开审查面板' })).not.toHaveClass(
      'ao-header-overflow-direct'
    );
    expect(screen.getByRole('button', { name: '邮箱、线程与多 Run' })).not.toHaveClass(
      'ao-header-overflow-direct'
    );
    expect(screen.getByRole('link', { name: '打开 Workbench' })).toHaveClass(
      'ao-header-overflow-direct'
    );
    expect(screen.getByRole('button', { name: '主机、配对与放置' })).toHaveClass(
      'ao-header-overflow-direct'
    );
    expect(screen.getByRole('button', { name: '刷新' })).toHaveClass('ao-header-overflow-direct');

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    const menu = screen.getByRole('menu', { name: '更多操作' });
    expect(within(menu).getByRole('menuitem', { name: '打开 Workbench' })).toHaveAttribute(
      'href',
      '/workbench.html'
    );
    expect(within(menu).getByRole('menuitem', { name: '主机、配对与放置' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: '刷新' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: '打开审查面板' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '关闭更多操作菜单' }));
    expect(screen.queryByRole('menu', { name: '更多操作' })).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveFocus();
  });

  it('supports arrow navigation, Escape dismissal and focus restoration in the overflow menu', async () => {
    render(<WorkspaceHeader {...makeProps({ onOpenRemote: vi.fn() })} />);

    const trigger = screen.getByRole('button', { name: '更多操作' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });

    const menu = await screen.findByRole('menu', { name: '更多操作' });
    const workbench = within(menu).getByRole('menuitem', { name: '打开 Workbench' });
    const remote = within(menu).getByRole('menuitem', { name: '主机、配对与放置' });
    const refresh = within(menu).getByRole('menuitem', { name: '刷新' });
    await waitFor(() => expect(workbench).toHaveFocus());

    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(remote).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'End' });
    expect(refresh).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'Home' });
    expect(workbench).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(refresh).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu', { name: '更多操作' })).not.toBeInTheDocument();
  });

  it('runs overflow actions once, closes the menu, and disables refresh while loading', () => {
    const props = makeProps({ onOpenRemote: vi.fn() });
    const { rerender } = render(<WorkspaceHeader {...props} />);

    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    fireEvent.click(
      within(screen.getByRole('menu', { name: '更多操作' })).getByRole('menuitem', {
        name: '主机、配对与放置'
      })
    );
    expect(props.onOpenRemote).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: '更多操作' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '更多操作' })).toHaveFocus();

    rerender(
      <WorkspaceHeader
        {...makeProps({
          loading: true,
          onOpenRemote: props.onOpenRemote,
          onRefresh: props.onRefresh
        })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    const refresh = within(screen.getByRole('menu', { name: '更多操作' })).getByRole('menuitem', {
      name: '刷新中…'
    });
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(refresh);
    expect(props.onRefresh).not.toHaveBeenCalled();
  });

  it('shows the remove-run menu item only for a selected run with a handler and invokes it once', () => {
    const onRemoveRun = vi.fn();
    const props = makeProps({ onRemoveRun });
    const { rerender } = render(<WorkspaceHeader {...props} />);

    const trigger = screen.getByRole('button', { name: '更多操作' });
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: '更多操作' });
    const removeItem = within(menu).getByRole('menuitem', { name: '移除当前运行…' });
    expect(removeItem).toHaveAttribute('data-testid', 'open-remove-run');
    expect(removeItem).toHaveTextContent('移除当前运行…');
    fireEvent.click(removeItem);

    expect(onRemoveRun).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: '更多操作' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    rerender(<WorkspaceHeader {...makeProps({ onRemoveRun: undefined })} />);
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    expect(screen.queryByRole('menuitem', { name: '移除当前运行…' })).not.toBeInTheDocument();

    rerender(<WorkspaceHeader {...makeProps({ run: null, onRemoveRun })} />);
    const noRunTrigger = screen.getByRole('button', { name: '更多操作' });
    if (noRunTrigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(noRunTrigger);
    expect(screen.queryByRole('menuitem', { name: '移除当前运行…' })).not.toBeInTheDocument();
  });

  it('reaches the remove-run action with menu keyboard navigation', async () => {
    const onRemoveRun = vi.fn();
    render(<WorkspaceHeader {...makeProps({ onRemoveRun })} />);

    const trigger = screen.getByRole('button', { name: '更多操作' });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = await screen.findByRole('menu', { name: '更多操作' });
    const workbench = within(menu).getByRole('menuitem', { name: '打开 Workbench' });
    const refresh = within(menu).getByRole('menuitem', { name: '刷新' });
    const remove = within(menu).getByRole('menuitem', { name: '移除当前运行…' });
    await waitFor(() => expect(workbench).toHaveFocus());

    fireEvent.keyDown(menu, { key: 'End' });
    expect(remove).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(refresh).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'Home' });
    expect(workbench).toHaveFocus();
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(remove).toHaveFocus();

    fireEvent.click(remove);
    expect(onRemoveRun).toHaveBeenCalledTimes(1);
  });

  it('keeps the full permission accessible name while showing a short narrow-screen label', () => {
    render(<WorkspaceHeader {...makeProps()} />);

    const pill = screen.getByLabelText('权限模式：Full access');
    expect(pill).toHaveClass('is-full');
    expect(pill.getAttribute('title')).toContain(PERMISSION_HINTS.full);
    expect(within(pill).getByText('Full access')).toHaveClass('ao-perm-pill-full', 'is-full');
    expect(within(pill).getByText('全权')).toHaveClass('ao-perm-pill-short');
  });

  it('shows the Needs You badge, calls its handler, and hides the badge at zero', () => {
    const onOpenNeedsYou = vi.fn();
    const { rerender } = render(
      <WorkspaceHeader
        {...makeProps({ onOpenNeedsYou, needsYouCount: 3, onOpenMailbox: vi.fn() })}
      />
    );

    const button = screen.getByRole('button', { name: '需要你处理（3 项）' });
    expect(button).toHaveClass('ao-header-needsyou', 'has-items');
    expect(button.getAttribute('title')).toMatch(/：Gate 审批、等待输入与失败 Worker（g 然后 n）$/);
    expect(screen.getByTestId('needsyou-badge')).toHaveTextContent('3');
    fireEvent.click(button);
    expect(onOpenNeedsYou).toHaveBeenCalledTimes(1);

    rerender(
      <WorkspaceHeader
        {...makeProps({ onOpenNeedsYou, needsYouCount: 0, onOpenMailbox: vi.fn() })}
      />
    );
    const idle = screen.getByRole('button', { name: '需要你处理' });
    expect(idle).not.toHaveClass('has-items');
    expect(idle.getAttribute('title')).toMatch(/：Gate 审批、等待输入与失败 Worker（g 然后 n）$/);
    expect(screen.queryByTestId('needsyou-badge')).not.toBeInTheDocument();

    rerender(
      <WorkspaceHeader
        {...makeProps({ onOpenNeedsYou, needsYouCount: 150, onOpenMailbox: vi.fn() })}
      />
    );
    expect(screen.getByTestId('needsyou-badge')).toHaveTextContent('99+');
  });

  it('offers the command palette and Needs You in both the header and overflow menu', () => {
    const onOpenNeedsYou = vi.fn();
    const onOpenCommandPalette = vi.fn();
    render(
      <WorkspaceHeader
        {...makeProps({
          onOpenNeedsYou,
          onOpenCommandPalette,
          needsYouCount: 2,
          onOpenMailbox: vi.fn()
        })}
      />
    );

    const command = screen.getByRole('button', { name: '快速打开命令面板' });
    expect(command).toHaveClass('ao-header-overflow-direct');
    expect(command).toHaveAttribute('aria-keyshortcuts', 'Meta+K Control+K');
    fireEvent.click(command);
    expect(onOpenCommandPalette).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    const menu = screen.getByRole('menu', { name: '更多操作' });
    expect(within(menu).getByRole('menuitem', { name: '需要你处理（2 项）' })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole('menuitem', { name: '快速打开命令面板' }));
    expect(onOpenCommandPalette).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('menu', { name: '更多操作' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    fireEvent.click(
      within(screen.getByRole('menu', { name: '更多操作' })).getByRole('menuitem', {
        name: '需要你处理（2 项）'
      })
    );
    expect(onOpenNeedsYou).toHaveBeenCalledTimes(1);
  });

  it('offers system health from the overflow menu when wired', () => {
    const onOpenHealth = vi.fn();
    render(<WorkspaceHeader {...makeProps({ onOpenHealth, onOpenRemote: vi.fn() })} />);

    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    const menu = screen.getByRole('menu', { name: '更多操作' });
    const item = within(menu).getByRole('menuitem', { name: '系统健康…' });
    expect(item).toHaveAttribute('data-testid', 'open-health');
    fireEvent.click(item);
    expect(onOpenHealth).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: '更多操作' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '更多操作' })).toHaveFocus();
  });

  it('omits the system health entry when no handler is provided', () => {
    render(<WorkspaceHeader {...makeProps({ onOpenRemote: vi.fn() })} />);
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    expect(screen.queryByRole('menuitem', { name: '系统健康…' })).not.toBeInTheDocument();
  });

  it('exposes local notification opt-in, busy, denied/error, and enabled states', () => {
    const onToggleNotifications = vi.fn();
    const { rerender } = render(
      <WorkspaceHeader
        {...makeProps()}
        onToggleNotifications={onToggleNotifications}
        notificationsEnabled={false}
        notificationPermission="default"
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    let menu = screen.getByRole('menu', { name: '更多操作' });
    const optIn = within(menu).getByRole('menuitem', { name: '开启本地通知' });
    fireEvent.click(optIn);
    expect(onToggleNotifications).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('menu', { name: '更多操作' })).toBeInTheDocument();

    rerender(
      <WorkspaceHeader
        {...makeProps()}
        onToggleNotifications={onToggleNotifications}
        notificationsEnabled={false}
        notificationPermission="default"
        notificationBusy
      />
    );
    menu = screen.getByRole('menu', { name: '更多操作' });
    const busy = within(menu).getByRole('menuitem', { name: '正在请求通知权限…' });
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(busy);
    expect(onToggleNotifications).toHaveBeenCalledTimes(1);

    rerender(
      <WorkspaceHeader
        {...makeProps()}
        onToggleNotifications={onToggleNotifications}
        notificationsEnabled={false}
        notificationPermission="denied"
        notificationError="浏览器已拒绝本地通知权限"
      />
    );
    menu = screen.getByRole('menu', { name: '更多操作' });
    expect(within(menu).getByRole('menuitem', { name: '本地通知权限已拒绝' })).toBeInTheDocument();
    expect(within(menu).getByRole('alert')).toHaveTextContent('已拒绝本地通知权限');

    rerender(
      <WorkspaceHeader
        {...makeProps()}
        onToggleNotifications={onToggleNotifications}
        notificationsEnabled
        notificationPermission="granted"
      />
    );
    menu = screen.getByRole('menu', { name: '更多操作' });
    expect(within(menu).getByRole('menuitem', { name: '关闭本地通知' })).toBeEnabled();
    expect(within(menu).queryByRole('alert')).not.toBeInTheDocument();

    rerender(
      <WorkspaceHeader
        {...makeProps()}
        onToggleNotifications={onToggleNotifications}
        notificationsEnabled={false}
        notificationPermission="unsupported"
      />
    );
    menu = screen.getByRole('menu', { name: '更多操作' });
    expect(within(menu).getByRole('menuitem', { name: '浏览器不支持本地通知' })).toBeDisabled();
  });

  it('offers multi-repo Task Folder from the overflow menu only when wired', () => {
    const onOpenMultiRepo = vi.fn();
    const { rerender } = render(
      <WorkspaceHeader {...makeProps({ onOpenMultiRepo, onOpenHealth: vi.fn() })} />
    );

    const trigger = screen.getByRole('button', { name: '更多操作' });
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: '更多操作' });
    const item = within(menu).getByRole('menuitem', { name: '多仓 Task Folder…' });
    expect(item).toHaveAttribute('data-testid', 'open-multi-repo');
    expect(item).toHaveTextContent('多仓 Task Folder…');
    expect(within(menu).getByRole('menuitem', { name: '系统健康…' })).toBeInTheDocument();

    fireEvent.click(item);
    expect(onOpenMultiRepo).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu', { name: '更多操作' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    rerender(<WorkspaceHeader {...makeProps({ onOpenRemote: vi.fn() })} />);
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    expect(screen.queryByRole('menuitem', { name: '多仓 Task Folder…' })).not.toBeInTheDocument();
  });
});
