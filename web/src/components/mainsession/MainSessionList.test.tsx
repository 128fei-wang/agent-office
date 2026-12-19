import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentSessionSummary } from '../../api/types';
import { MainSessionList, type MainSessionListProps } from './MainSessionList';

type TestSession = AgentSessionSummary & { archivedAt?: string };

function makeSession(overrides: Partial<TestSession> = {}): TestSession {
  return {
    id: 'sess-1',
    workspaceId: 'ws-alpha',
    workspaceName: 'Alpha Workspace',
    workspacePath: '/tmp/alpha',
    title: '修复登录回跳',
    agentKind: 'codex',
    agentName: 'Codex CLI',
    model: 'gpt-5',
    permissionMode: 'auto-edits',
    status: 'idle',
    lastSeq: 0,
    createdAt: '2026-12-18T07:00:00.000Z',
    updatedAt: '2026-12-18T08:00:00.000Z',
    ...overrides
  };
}

function makeProps(overrides: Partial<MainSessionListProps> = {}): MainSessionListProps {
  return {
    sessions: [
      makeSession(),
      makeSession({
        id: 'sess-2',
        title: '发票导出',
        workspaceId: 'ws-beta',
        workspaceName: 'Billing API',
        agentKind: 'claude',
        agentName: 'Claude Code',
        status: 'waiting_permission',
        updatedAt: '2026-12-18T09:00:00.000Z'
      })
    ],
    selectedId: 'sess-1',
    onSelect: vi.fn(),
    onRename: vi.fn(),
    onArchive: vi.fn(),
    onUnarchive: vi.fn(),
    ...overrides
  };
}

function renderList(overrides: Partial<MainSessionListProps> = {}) {
  const props = makeProps(overrides);
  const view = render(<MainSessionList {...props} />);
  return { props, ...view };
}

function openSessionMenu(sessionId: string): void {
  fireEvent.click(screen.getByTestId(`main-session-item-menu-${sessionId}`));
}

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('MainSessionList 搜索与分组', () => {
  it('支持按标题、工作区名和 Agent 名进行大小写不敏感搜索，并可用清空按钮恢复', () => {
    renderList();
    const search = screen.getByTestId('main-session-search');

    fireEvent.change(search, { target: { value: 'BILLING' } });
    expect(screen.getByTestId('main-session-list-item-sess-2')).toBeInTheDocument();
    expect(screen.queryByTestId('main-session-list-item-sess-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('main-session-result-count')).toHaveTextContent('1 个结果');

    fireEvent.change(search, { target: { value: 'claude code' } });
    expect(screen.getByTestId('main-session-list-item-sess-2')).toBeInTheDocument();

    fireEvent.change(search, { target: { value: '修复登录' } });
    expect(screen.getByTestId('main-session-list-item-sess-1')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('main-session-search-clear'));
    expect(screen.getByTestId('main-session-search')).toHaveValue('');
    expect(screen.getByTestId('main-session-search')).toHaveFocus();
    expect(screen.getByTestId('main-session-result-count')).toHaveTextContent('2 个结果');
  });

  it('搜索无结果时展示独立空态，并可直接清空搜索', () => {
    renderList();
    fireEvent.change(screen.getByTestId('main-session-search'), {
      target: { value: '不存在的关键词' }
    });

    const empty = screen.getByTestId('main-session-list-empty');
    expect(empty).toHaveTextContent('无匹配结果');
    expect(screen.getByTestId('main-session-result-count')).toHaveTextContent('0 个结果');

    fireEvent.click(screen.getByTestId('main-session-empty-clear'));
    expect(screen.getByTestId('main-session-list-item-sess-1')).toBeInTheDocument();
    expect(screen.getByTestId('main-session-list-item-sess-2')).toBeInTheDocument();
  });

  it('按工作区分组，组内按 updatedAt 倒序，并显示单一强提示角标', () => {
    const sessions = [
      makeSession({
        id: 'alpha-old',
        title: 'Alpha 旧会话',
        workspaceId: 'ws-alpha',
        workspaceName: 'Alpha',
        updatedAt: '2026-12-18T07:00:00.000Z'
      }),
      makeSession({
        id: 'beta-new',
        title: 'Beta 新会话',
        workspaceId: 'ws-beta',
        workspaceName: 'Beta',
        status: 'failed',
        updatedAt: '2026-12-18T11:00:00.000Z'
      }),
      makeSession({
        id: 'alpha-new',
        title: 'Alpha 新会话',
        workspaceId: 'ws-alpha',
        workspaceName: 'Alpha',
        updatedAt: '2026-12-18T10:00:00.000Z'
      })
    ];
    renderList({ sessions });

    const groups = screen.getAllByTestId(/^main-session-group-/);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveTextContent('Beta');
    expect(groups[1]).toHaveTextContent('Alpha');
    expect(groups[0]).toHaveTextContent('Beta 新会话');
    expect(screen.getByTestId('main-session-attention-beta-new')).toHaveTextContent('失败');

    const groupItems = within(groups[1]!).getAllByTestId(/^main-session-list-item-/);
    expect(groupItems.map((item) => item.getAttribute('data-testid'))).toEqual([
      'main-session-list-item-alpha-new',
      'main-session-list-item-alpha-old'
    ]);
  });

  it('列表项根节点不是按钮，主按钮、更多按钮与改名输入不互相嵌套', () => {
    renderList();
    const item = screen.getByTestId('main-session-list-item-sess-1');
    const mainButton = within(item).getByRole('button', { name: /^修复登录回跳/ });
    const menuButton = screen.getByTestId('main-session-item-menu-sess-1');

    expect(item.tagName).toBe('LI');
    expect(item.querySelector('button button')).not.toBeInTheDocument();
    expect(mainButton.parentElement).toBe(item);
    expect(menuButton.parentElement).toBe(item);

    openSessionMenu('sess-1');
    fireEvent.click(screen.getByTestId('main-session-rename-sess-1'));
    const input = screen.getByTestId('main-session-rename-input-sess-1');
    expect(input.closest('button')).toBeNull();
    expect(input.closest('form')?.parentElement).toBe(item);
    expect(within(item).getByRole('button', { name: /^修复登录回跳/ })).toBe(mainButton);
  });
});

describe('MainSessionList 归档视图与状态', () => {
  it('切换到已归档视图后降低项对比度标记、显示已归档且不显示待审批角标', () => {
    const archived = makeSession({
      id: 'sess-archived',
      title: '已归档登录排查',
      status: 'waiting_permission',
      archivedAt: '2026-12-18T10:00:00.000Z'
    });
    renderList({ sessions: [makeSession(), archived] });

    expect(screen.queryByTestId('main-session-list-item-sess-archived')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('main-session-archived-toggle'));

    const item = screen.getByTestId('main-session-list-item-sess-archived');
    expect(item).toHaveAttribute('data-archived', 'true');
    expect(item).toHaveTextContent('已归档');
    expect(screen.queryByTestId('main-session-attention-sess-archived')).not.toBeInTheDocument();
    expect(screen.queryByTestId('main-session-status-sess-archived')).not.toBeInTheDocument();
    expect(within(item).queryByText(/待审批/)).not.toBeInTheDocument();
    expect(screen.getByTestId('main-session-archived-badge-sess-archived')).toHaveTextContent(
      '已归档'
    );
    expect(screen.queryByTestId('main-session-list-item-sess-1')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('main-session-archived-toggle'));
    expect(screen.getByTestId('main-session-list-item-sess-1')).toBeInTheDocument();
  });

  it('加载、错误重试和空列表四态均有明确可见反馈', () => {
    const onRetryLoad = vi.fn();
    const view = renderList({ sessions: [], loading: true, onRetryLoad });
    expect(screen.getByTestId('main-session-list-loading')).toHaveTextContent('正在加载会话');
    expect(screen.getByTestId('main-session-result-count')).toHaveTextContent('加载中');

    view.rerender(
      <MainSessionList {...view.props} sessions={[]} loading={false} error="后端暂时不可用" />
    );
    expect(screen.getByTestId('main-session-list-error')).toHaveTextContent('后端暂时不可用');
    const retry = screen.getByTestId('main-session-list-retry');
    fireEvent.click(retry);
    expect(onRetryLoad).toHaveBeenCalledTimes(1);
    expect(retry).toBeDisabled();
    expect(retry).toHaveAttribute('aria-busy', 'true');
    expect(retry).toHaveTextContent('重试中');
    fireEvent.click(retry);
    expect(onRetryLoad).toHaveBeenCalledTimes(1);

    view.rerender(
      <MainSessionList
        {...view.props}
        sessions={[]}
        loading
        error={null}
        onRetryLoad={onRetryLoad}
      />
    );
    expect(screen.getByTestId('main-session-list-loading')).toBeInTheDocument();

    view.rerender(
      <MainSessionList
        {...view.props}
        sessions={[]}
        loading={false}
        error={null}
        onRetryLoad={onRetryLoad}
      />
    );
    expect(screen.getByTestId('main-session-list-empty')).toHaveTextContent('还没有会话');
  });
});

describe('MainSessionList 菜单与键盘可达性', () => {
  it('更多菜单支持方向键、Escape 关闭并恢复触发按钮焦点', () => {
    renderList();
    const trigger = screen.getByTestId('main-session-item-menu-sess-1');

    trigger.focus();
    expect(trigger).toHaveFocus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });

    const renameItem = screen.getByTestId('main-session-rename-sess-1');
    const archiveItem = screen.getByTestId('main-session-archive-sess-1');
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(renameItem).toHaveFocus();

    fireEvent.keyDown(renameItem, { key: 'ArrowDown' });
    expect(archiveItem).toHaveFocus();
    fireEvent.keyDown(archiveItem, { key: 'Escape' });

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});

describe('MainSessionList 内联改名', () => {
  it('Escape 和失焦都会取消改名，不触发提交', () => {
    const onRename = vi.fn();
    renderList({ onRename });

    openSessionMenu('sess-1');
    fireEvent.click(screen.getByTestId('main-session-rename-sess-1'));
    const input = screen.getByTestId('main-session-rename-input-sess-1');
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: '临时标题' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByTestId('main-session-rename-input-sess-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('main-session-item-menu-sess-1')).toHaveFocus();

    openSessionMenu('sess-1');
    fireEvent.click(screen.getByTestId('main-session-rename-sess-1'));
    const nextInput = screen.getByTestId('main-session-rename-input-sess-1');
    fireEvent.blur(nextInput);
    expect(screen.queryByTestId('main-session-rename-input-sess-1')).not.toBeInTheDocument();
    expect(onRename).not.toHaveBeenCalled();
  });

  it('Enter 提交后立即进入 aria-busy 禁用态，重复事件只调用一次，成功后关闭编辑', () => {
    const onRename = vi.fn();
    const view = renderList({ onRename });

    openSessionMenu('sess-1');
    fireEvent.click(screen.getByTestId('main-session-rename-sess-1'));
    const input = screen.getByTestId('main-session-rename-input-sess-1');
    fireEvent.change(input, { target: { value: '新的登录标题' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onRename).toHaveBeenCalledWith('sess-1', '新的登录标题');
    expect(input).toBeDisabled();
    expect(input).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('main-session-rename-form-sess-1')).toHaveAttribute(
      'aria-busy',
      'true'
    );
    const save = screen.getByTestId('main-session-rename-save-sess-1');
    expect(save).toBeDisabled();
    expect(save).toHaveTextContent('保存中');

    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(save);
    fireEvent.submit(screen.getByTestId('main-session-rename-form-sess-1'));
    expect(onRename).toHaveBeenCalledTimes(1);

    view.rerender(<MainSessionList {...view.props} renameBusyId="sess-1" />);
    const renamedSessions = view.props.sessions.map((session) =>
      session.id === 'sess-1' ? { ...session, title: '新的登录标题' } : session
    );
    view.rerender(
      <MainSessionList {...view.props} sessions={renamedSessions} renameBusyId={null} />
    );

    expect(screen.queryByTestId('main-session-rename-input-sess-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('main-session-list-item-sess-1')).toHaveTextContent('新的登录标题');
  });

  it('失败后保留草稿并显示重试，修改后再次提交仍可立即进入忙碌态', () => {
    const onRename = vi.fn();
    const view = renderList({ onRename });

    openSessionMenu('sess-1');
    fireEvent.click(screen.getByTestId('main-session-rename-sess-1'));
    const input = screen.getByTestId('main-session-rename-input-sess-1');
    fireEvent.change(input, { target: { value: '失败草稿' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    view.rerender(<MainSessionList {...view.props} renameBusyId="sess-1" />);
    view.rerender(
      <MainSessionList
        {...view.props}
        renameBusyId={null}
        renameErrorById={{ 'sess-1': '标题包含不支持的字符' }}
      />
    );

    expect(screen.getByTestId('main-session-rename-input-sess-1')).toHaveValue('失败草稿');
    expect(screen.getByTestId('main-session-rename-error-sess-1')).toHaveTextContent(
      '标题包含不支持的字符'
    );
    expect(screen.getByTestId('main-session-rename-save-sess-1')).toHaveTextContent('重试');
    expect(screen.getByTestId('main-session-rename-input-sess-1')).toBeEnabled();

    fireEvent.change(screen.getByTestId('main-session-rename-input-sess-1'), {
      target: { value: '修复后的标题' }
    });
    fireEvent.click(screen.getByTestId('main-session-rename-save-sess-1'));

    expect(onRename).toHaveBeenCalledTimes(2);
    expect(onRename).toHaveBeenLastCalledWith('sess-1', '修复后的标题');
    expect(screen.getByTestId('main-session-rename-input-sess-1')).toBeDisabled();
    expect(screen.getByTestId('main-session-rename-save-sess-1')).toHaveTextContent('保存中');
  });
});

describe('MainSessionList 归档与取消归档', () => {
  it('归档点击后立即显示处理中并禁用，重复点击只调用一次，成功后移出当前视图', () => {
    const onArchive = vi.fn();
    const view = renderList({ onArchive });
    openSessionMenu('sess-1');

    const archiveButton = screen.getByTestId('main-session-archive-sess-1');
    fireEvent.click(archiveButton);

    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(onArchive).toHaveBeenCalledWith('sess-1');
    expect(archiveButton).toBeDisabled();
    expect(archiveButton).toHaveAttribute('aria-busy', 'true');
    expect(archiveButton).toHaveTextContent('归档中');
    expect(screen.getByTestId('main-session-archive-status-sess-1')).toHaveTextContent('正在归档');
    expect(screen.getByTestId('main-session-item-menu-sess-1')).toBeDisabled();

    fireEvent.click(archiveButton);
    expect(onArchive).toHaveBeenCalledTimes(1);

    view.rerender(<MainSessionList {...view.props} archiveBusyIds={['sess-1']} />);
    const archivedSessions = view.props.sessions.map((session) =>
      session.id === 'sess-1' ? { ...session, archivedAt: '2026-12-18T12:00:00.000Z' } : session
    );
    view.rerender(
      <MainSessionList {...view.props} sessions={archivedSessions} archiveBusyIds={[]} />
    );

    expect(screen.queryByTestId('main-session-list-item-sess-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('main-session-result-count')).toHaveTextContent('1 个结果');
    fireEvent.click(screen.getByTestId('main-session-archived-toggle'));
    expect(screen.getByTestId('main-session-list-item-sess-1')).toHaveAttribute(
      'data-archived',
      'true'
    );
  });

  it('归档失败显示错误并可通过重试重新提交', async () => {
    const onArchive = vi.fn();
    const view = renderList({ onArchive });
    openSessionMenu('sess-1');
    fireEvent.click(screen.getByTestId('main-session-archive-sess-1'));
    expect(onArchive).toHaveBeenCalledTimes(1);

    view.rerender(<MainSessionList {...view.props} archiveBusyIds={['sess-1']} />);
    view.rerender(
      <MainSessionList
        {...view.props}
        archiveBusyIds={[]}
        archiveErrorById={{ 'sess-1': '会话仍在执行，停止或等待完成后再归档' }}
      />
    );

    const error = await screen.findByTestId('main-session-archive-error-sess-1');
    expect(error).toHaveAttribute('role', 'alert');
    expect(error).toHaveTextContent('会话仍在执行');
    const retry = screen.getByTestId('main-session-archive-retry-sess-1');
    fireEvent.click(retry);

    expect(onArchive).toHaveBeenCalledTimes(2);
    expect(onArchive).toHaveBeenLastCalledWith('sess-1');
    expect(screen.getByTestId('main-session-archive-status-sess-1')).toHaveTextContent('正在归档');
    await waitFor(() => expect(screen.getByTestId('main-session-item-menu-sess-1')).toBeDisabled());
  });

  it('已归档项菜单提供取消归档，并立即禁用与显示处理中', () => {
    const archived = makeSession({
      id: 'sess-archived',
      title: '旧会话',
      archivedAt: '2026-12-18T10:00:00.000Z'
    });
    const onUnarchive = vi.fn();
    const view = renderList({ sessions: [archived], selectedId: 'sess-archived', onUnarchive });
    fireEvent.click(screen.getByTestId('main-session-archived-toggle'));
    openSessionMenu('sess-archived');

    const unarchive = screen.getByTestId('main-session-unarchive-sess-archived');
    fireEvent.click(unarchive);
    expect(onUnarchive).toHaveBeenCalledTimes(1);
    expect(onUnarchive).toHaveBeenCalledWith('sess-archived');
    expect(unarchive).toBeDisabled();
    expect(unarchive).toHaveAttribute('aria-busy', 'true');
    expect(unarchive).toHaveTextContent('取消归档中');
    expect(screen.getByTestId('main-session-archive-status-sess-archived')).toHaveTextContent(
      '正在取消归档'
    );

    view.rerender(<MainSessionList {...view.props} archiveBusyIds={['sess-archived']} />);
    view.rerender(
      <MainSessionList
        {...view.props}
        sessions={[{ ...archived, archivedAt: '' }]}
        archiveBusyIds={[]}
      />
    );
    expect(screen.getByTestId('main-session-list-empty')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('main-session-all-toggle'));
    expect(screen.getByTestId('main-session-list-item-sess-archived')).not.toHaveAttribute(
      'data-archived'
    );
    expect(
      screen.queryByTestId('main-session-archived-badge-sess-archived')
    ).not.toBeInTheDocument();
  });
});
