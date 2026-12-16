import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
});
