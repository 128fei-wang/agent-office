import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSessionSummary, RunSummary } from '../../api/types';
import { CommandPalette, type CommandAction, type CommandPaletteProps } from './CommandPalette';
import { clearRecentCommandIds, RECENT_COMMANDS_KEY } from './recentCommands';
import { buildSessionCommands } from './sessionCommands';

const runs: RunSummary[] = [
  { id: 'run-1', objective: '修复登录页面溢出', status: 'running' },
  { id: 'run-2', objective: '验收命令面板键盘操作', status: 'paused' }
];

function makeActions() {
  const newRun = vi.fn();
  const mailbox = vi.fn();
  const actions: CommandAction[] = [
    {
      id: 'action:new',
      label: '新建运行',
      keywords: ['new', 'xinjian'],
      hint: '⌘N',
      run: newRun
    },
    {
      id: 'action:mailbox',
      label: '打开邮箱',
      keywords: ['mail', 'inbox'],
      group: '操作',
      run: mailbox
    }
  ];
  return { actions, newRun, mailbox };
}

function setup(overrides: Partial<CommandPaletteProps> = {}) {
  const onClose = vi.fn();
  const onSelectRun = vi.fn();
  const props: CommandPaletteProps = {
    open: true,
    onClose,
    runs,
    selectedRunId: 'run-1',
    onSelectRun,
    actions: [],
    ...overrides
  };
  const view = render(<CommandPalette {...props} />);
  return { ...view, props, onClose, onSelectRun };
}

function optionIds(): string[] {
  return screen
    .getAllByTestId('command-palette-item')
    .map((item) => item.getAttribute('data-command-id') ?? '');
}

function selectedOptionId(): string | null {
  return (
    screen
      .getAllByTestId('command-palette-item')
      .find((item) => item.getAttribute('aria-selected') === 'true')
      ?.getAttribute('data-command-id') ?? null
  );
}

function optionElement(id: string): HTMLElement | undefined {
  return screen
    .getAllByTestId('command-palette-item')
    .find((item) => item.getAttribute('data-command-id') === id);
}

function reopen(rerender: (ui: ReactElement) => void, props: CommandPaletteProps): void {
  rerender(<CommandPalette {...props} open={false} />);
  rerender(<CommandPalette {...props} open />);
}

function ConditionalPalette({ actions }: { actions: CommandAction[] }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        打开命令面板
      </button>
      {open ? (
        <CommandPalette
          open
          onClose={() => setOpen(false)}
          runs={[]}
          onSelectRun={vi.fn()}
          actions={actions}
        />
      ) : null}
    </>
  );
}

function makeSession(overrides: Partial<AgentSessionSummary> = {}): AgentSessionSummary {
  return {
    id: 'sess-1',
    workspaceId: 'ws-1',
    workspaceName: 'Alpha',
    title: '修复登录回跳',
    agentKind: 'claude',
    agentName: 'Claude Code',
    model: 'sonnet',
    permissionMode: 'auto-edits',
    status: 'idle',
    lastSeq: 0,
    createdAt: '2026-12-18T07:50:00.000Z',
    updatedAt: '2026-12-18T08:00:00.000Z',
    ...overrides
  };
}

function ensureLocalStorage(): Storage {
  let existing: Storage | undefined;
  try {
    existing = window.localStorage;
  } catch {
    existing = undefined;
  }
  if (existing) return existing;

  const store = new Map<string, string>();
  const fallback: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    writable: true,
    value: fallback
  });
  return fallback;
}

beforeEach(() => {
  ensureLocalStorage().clear();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
  ensureLocalStorage().clear();
});

describe('CommandPalette', () => {
  it('open=false 时不渲染弹窗、输入框或列表', () => {
    const { container } = setup({ open: false });

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByTestId('command-palette')).not.toBeInTheDocument();
    expect(screen.queryByTestId('command-palette-input')).not.toBeInTheDocument();
  });

  it('打开后复用 Modal 渲染，并自动聚焦搜索输入', () => {
    const { actions } = makeActions();
    setup({ actions });

    const palette = screen.getByTestId('command-palette');
    const dialog = screen.getByRole('dialog', { name: '命令面板' });
    const input = screen.getByTestId('command-palette-input');

    expect(dialog).toContainElement(palette);
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(input).toBe(screen.getByLabelText('搜索命令或运行'));
    expect(input).toHaveAttribute('placeholder', '搜索视图、运行或命令…');
    expect(input).toHaveFocus();
  });

  it('按运行与操作分组展示项目，保留顺序并显示当前提示和高亮关联', () => {
    const { actions } = makeActions();
    setup({ actions });

    const list = screen.getByTestId('command-palette-list');
    const input = screen.getByTestId('command-palette-input');
    const groups = screen.getAllByTestId('command-palette-group');
    const options = within(list).getAllByRole('option');

    expect(list).toHaveAttribute('role', 'listbox');
    expect(groups.map((group) => group.textContent)).toEqual(['运行', '操作']);
    expect(options.map((item) => item.getAttribute('data-command-id'))).toEqual([
      'run:run-1',
      'run:run-2',
      'action:new',
      'action:mailbox'
    ]);
    expect(options[0]).toHaveTextContent('修复登录页面溢出');
    expect(options[0]).toHaveTextContent('当前');
    expect(options[1]).not.toHaveTextContent('当前');
    expect(options[2]).toHaveTextContent('新建运行');
    expect(options[2]).toHaveTextContent('⌘N');
    expect(options[0]).toHaveClass('is-active');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(options[1]).toHaveAttribute('aria-selected', 'false');
    expect(input).toHaveAttribute('aria-activedescendant', options[0].id);
    expect(document.getElementById(options[0].id)).toBe(options[0]);
  });

  it('输入变化实时按 label、keywords 和 id 过滤，忽略大小写与首尾空白', () => {
    const { actions } = makeActions();
    setup({ actions });
    const input = screen.getByTestId('command-palette-input');

    fireEvent.change(input, { target: { value: '  邮箱  ' } });
    expect(optionIds()).toEqual(['action:mailbox']);
    expect(input).toHaveAttribute('aria-activedescendant', screen.getByRole('option').id);

    fireEvent.change(input, { target: { value: '  XINJIAN  ' } });
    expect(optionIds()).toEqual(['action:new']);
    expect(input).toHaveAttribute('aria-activedescendant', screen.getByRole('option').id);

    fireEvent.change(input, { target: { value: ' RUN-2 ' } });
    expect(optionIds()).toEqual(['run:run-2']);

    fireEvent.change(input, { target: { value: '' } });
    expect(optionIds()).toEqual(['run:run-1', 'run:run-2', 'action:new', 'action:mailbox']);
  });

  it('查询「新建」时命令排在运行之前且高亮首项为新建运行', () => {
    const { actions, newRun } = makeActions();
    const queryRuns: RunSummary[] = [{ id: 'run-new', objective: '新建运行后的收尾' }];
    setup({ runs: queryRuns, actions });
    const input = screen.getByTestId('command-palette-input');

    fireEvent.change(input, { target: { value: '新建' } });

    expect(optionIds()).toEqual(['action:new', 'run:run-new']);
    expect(selectedOptionId()).toBe('action:new');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(newRun).toHaveBeenCalledTimes(1);
  });

  it('无匹配项或 runs/actions 均为空时显示明确空态', () => {
    const { actions } = makeActions();
    const { props, rerender } = setup({ actions });
    const input = screen.getByTestId('command-palette-input');

    fireEvent.change(input, { target: { value: '不存在的命令' } });

    expect(screen.getByTestId('command-palette-empty')).toHaveTextContent('没有匹配的运行或命令');
    expect(screen.getByTestId('command-palette-list')).toHaveAttribute('role', 'listbox');
    expect(screen.getByTestId('command-palette-list')).toHaveAttribute('hidden');
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('aria-activedescendant');

    fireEvent.change(input, { target: { value: '' } });
    rerender(<CommandPalette {...props} runs={[]} actions={[]} />);
    expect(screen.getByTestId('command-palette-empty')).toHaveTextContent('没有匹配的运行或命令');
  });

  it('ArrowDown/ArrowUp 循环移动高亮，跳过 disabled 项并支持 Home/End', () => {
    const { actions } = makeActions();
    const disabledRun = vi.fn();
    actions.unshift({
      id: 'action:disabled',
      label: '不可用操作',
      disabled: true,
      run: disabledRun
    });
    setup({ actions });
    const input = screen.getByTestId('command-palette-input');

    expect(selectedOptionId()).toBe('run:run-1');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(selectedOptionId()).toBe('run:run-2');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(selectedOptionId()).toBe('action:new');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(selectedOptionId()).toBe('action:mailbox');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(selectedOptionId()).toBe('run:run-1');

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(selectedOptionId()).toBe('action:mailbox');

    fireEvent.keyDown(input, { key: 'Home' });
    expect(selectedOptionId()).toBe('run:run-1');

    fireEvent.keyDown(input, { key: 'End' });
    expect(selectedOptionId()).toBe('action:mailbox');

    const disabledOption = screen
      .getAllByTestId('command-palette-item')
      .find((item) => item.getAttribute('data-command-id') === 'action:disabled');
    expect(disabledOption).toHaveAttribute('aria-disabled', 'true');
    expect(disabledOption).not.toHaveClass('is-active');
    expect(disabledRun).not.toHaveBeenCalled();
  });

  it('鼠标悬停更新高亮，忽略 disabled 项', () => {
    const { actions } = makeActions();
    actions.unshift({
      id: 'action:disabled',
      label: '不可用操作',
      disabled: true,
      run: vi.fn()
    });
    setup({ actions });
    const input = screen.getByTestId('command-palette-input');
    const disabledOption = screen
      .getAllByTestId('command-palette-item')
      .find((item) => item.getAttribute('data-command-id') === 'action:disabled');
    const enabledOption = screen
      .getAllByTestId('command-palette-item')
      .find((item) => item.getAttribute('data-command-id') === 'action:new');

    expect(disabledOption).toBeDefined();
    expect(enabledOption).toBeDefined();
    fireEvent.mouseEnter(disabledOption!);
    expect(selectedOptionId()).toBe('run:run-1');

    fireEvent.mouseEnter(enabledOption!);
    expect(selectedOptionId()).toBe('action:new');
    expect(enabledOption).toHaveClass('is-active');
    expect(input).toHaveAttribute('aria-activedescendant', enabledOption!.id);
  });

  it('Enter 执行高亮运行项并立即关闭，调用 onSelectRun(runId)', () => {
    const onClose = vi.fn();
    const onSelectRun = vi.fn();
    setup({ onClose, onSelectRun });
    const input = screen.getByTestId('command-palette-input');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onSelectRun).toHaveBeenCalledTimes(1);
    expect(onSelectRun).toHaveBeenCalledWith('run-2');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSelectRun.mock.invocationCallOrder[0]).toBeLessThan(
      onClose.mock.invocationCallOrder[0]
    );
  });

  it('Enter 执行操作项，不等待异步结果即关闭，并捕获 Promise 拒绝', async () => {
    const actionRun = vi.fn(() => Promise.reject(new Error('action failed')));
    const onClose = vi.fn();
    setup({
      runs: [],
      actions: [{ id: 'action:async', label: '异步操作', run: actionRun }],
      onClose
    });

    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Enter' });

    expect(actionRun).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(actionRun.mock.invocationCallOrder[0]).toBeLessThan(onClose.mock.invocationCallOrder[0]);
    await Promise.resolve();
    await Promise.resolve();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('点击可用项执行，点击 disabled 项无效，关闭前不重复执行', () => {
    const disabledRun = vi.fn();
    const enabledRun = vi.fn();
    const onClose = vi.fn();
    setup({
      runs: [],
      actions: [
        { id: 'action:disabled', label: '不可用操作', disabled: true, run: disabledRun },
        { id: 'action:enabled', label: '可用操作', run: enabledRun }
      ],
      onClose
    });
    const options = screen.getAllByTestId('command-palette-item');

    fireEvent.click(options[0]);
    expect(disabledRun).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(options[1]);
    fireEvent.click(options[1]);
    expect(enabledRun).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape 只触发一次关闭并交还给 Modal 处理', () => {
    const { actions } = makeActions();
    const { onClose } = setup({ actions });

    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('支持自定义 placeholder', () => {
    setup({ placeholder: '输入运行名或操作' });

    expect(screen.getByTestId('command-palette-input')).toHaveAttribute(
      'placeholder',
      '输入运行名或操作'
    );
  });

  it('重新打开时重置搜索词、高亮与输入焦点', () => {
    const { actions } = makeActions();
    const { rerender, props } = setup({ actions });
    const input = screen.getByTestId('command-palette-input');

    fireEvent.change(input, { target: { value: '邮箱' } });
    expect(selectedOptionId()).toBe('action:mailbox');

    rerender(<CommandPalette {...props} open={false} />);
    expect(screen.queryByTestId('command-palette')).not.toBeInTheDocument();

    rerender(<CommandPalette {...props} open />);
    const reopenedInput = screen.getByTestId('command-palette-input');
    expect(reopenedInput).toHaveValue('');
    expect(reopenedInput).toHaveFocus();
    expect(optionIds()).toHaveLength(4);
    expect(selectedOptionId()).toBe('run:run-1');
  });

  it('执行 action 后关闭再打开，最近使用分组置顶并写入 localStorage', () => {
    const worktreesRun = vi.fn();
    const { actions } = makeActions();
    actions.push({
      id: 'view-worktrees',
      label: '工作树',
      keywords: ['worktree'],
      group: '导航',
      run: worktreesRun
    });
    const { rerender, props } = setup({ actions });

    fireEvent.click(optionElement('view-worktrees')!);

    expect(worktreesRun).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(RECENT_COMMANDS_KEY)).toBe(
      JSON.stringify(['view-worktrees'])
    );

    reopen(rerender, props);

    const groups = screen.getAllByTestId('command-palette-group');
    expect(groups[0]).toHaveTextContent('最近使用');
    expect(optionIds()).toEqual([
      'view-worktrees',
      'run:run-1',
      'run:run-2',
      'action:new',
      'action:mailbox'
    ]);
    expect(optionIds().filter((id) => id === 'view-worktrees')).toHaveLength(1);
  });

  it('键盘 Enter 执行 action 同样记录最近使用', () => {
    const worktreesRun = vi.fn();
    const { rerender, props } = setup({
      runs: [],
      actions: [{ id: 'view-worktrees', label: '工作树', group: '导航', run: worktreesRun }]
    });

    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Enter' });

    expect(worktreesRun).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(RECENT_COMMANDS_KEY)).toBe(
      JSON.stringify(['view-worktrees'])
    );

    reopen(rerender, props);

    expect(screen.getAllByTestId('command-palette-group')[0]).toHaveTextContent('最近使用');
    expect(optionIds()).toEqual(['view-worktrees']);
  });

  it('多次执行按 MRU 顺序排列，重复执行移到最前', () => {
    const { actions } = makeActions();
    actions.push(
      { id: 'view-worktrees', label: '工作树', group: '导航', run: vi.fn() },
      { id: 'view-bots', label: 'AI 同事', group: '导航', run: vi.fn() }
    );
    const { rerender, props } = setup({ actions });

    fireEvent.click(optionElement('view-worktrees')!);
    reopen(rerender, props);
    expect(optionIds().slice(0, 2)).toEqual(['view-worktrees', 'run:run-1']);

    fireEvent.click(optionElement('action:mailbox')!);
    reopen(rerender, props);
    expect(optionIds().slice(0, 3)).toEqual(['action:mailbox', 'view-worktrees', 'run:run-1']);

    fireEvent.click(optionElement('view-worktrees')!);
    reopen(rerender, props);
    expect(optionIds().slice(0, 3)).toEqual(['view-worktrees', 'action:mailbox', 'run:run-1']);
    expect(optionIds().filter((id) => id === 'view-worktrees')).toHaveLength(1);
    expect(optionIds().filter((id) => id === 'action:mailbox')).toHaveLength(1);
    expect(window.localStorage.getItem(RECENT_COMMANDS_KEY)).toBe(
      JSON.stringify(['view-worktrees', 'action:mailbox'])
    );
  });

  it('输入查询时按普通过滤展示，不出现重复项也不出现最近使用分组', () => {
    const { actions } = makeActions();
    actions.push({ id: 'view-worktrees', label: '工作树', group: '导航', run: vi.fn() });
    window.localStorage.setItem(
      RECENT_COMMANDS_KEY,
      JSON.stringify(['view-worktrees', 'action:new'])
    );
    setup({ actions });
    const input = screen.getByTestId('command-palette-input');

    expect(screen.getAllByTestId('command-palette-group')[0]).toHaveTextContent('最近使用');

    fireEvent.change(input, { target: { value: '工作树' } });
    expect(optionIds()).toEqual(['view-worktrees']);
    expect(
      screen.getAllByTestId('command-palette-group').map((group) => group.textContent)
    ).toEqual(['导航']);

    fireEvent.change(input, { target: { value: 'action' } });
    expect(optionIds()).toEqual(['action:new', 'action:mailbox']);

    fireEvent.change(input, { target: { value: '' } });
    expect(optionIds()).toEqual([
      'view-worktrees',
      'action:new',
      'run:run-1',
      'run:run-2',
      'action:mailbox'
    ]);
  });

  it('执行「清除最近使用命令」后关闭再打开，空查询不再出现最近使用分组', () => {
    const { actions } = makeActions();
    actions.push(
      { id: 'view-worktrees', label: '工作树', group: '导航', run: vi.fn() },
      {
        id: 'clear-recent-commands',
        label: '清除最近使用命令',
        keywords: ['clear', 'recent', 'history', 'palette', '清除', '清空', '最近使用'],
        group: '操作',
        run: () => {
          clearRecentCommandIds();
        }
      }
    );
    window.localStorage.setItem(
      RECENT_COMMANDS_KEY,
      JSON.stringify(['view-worktrees', 'action:new'])
    );
    const { rerender, props } = setup({ actions });
    const input = screen.getByTestId('command-palette-input');

    fireEvent.change(input, { target: { value: '清除最近使用' } });
    expect(optionIds()).toEqual(['clear-recent-commands']);

    fireEvent.click(optionElement('clear-recent-commands')!);

    expect(window.localStorage.getItem(RECENT_COMMANDS_KEY)).toBeNull();

    reopen(rerender, props);

    expect(
      screen.queryAllByTestId('command-palette-group').map((group) => group.textContent)
    ).not.toContain('最近使用');
    expect(optionIds()).toEqual([
      'run:run-1',
      'run:run-2',
      'action:new',
      'action:mailbox',
      'clear-recent-commands',
      'view-worktrees'
    ]);
  });

  it('disabled 项点击不记录，运行项执行也不记录', () => {
    const disabledRun = vi.fn();
    const onSelectRun = vi.fn();
    const { rerender, props } = setup({
      actions: [
        { id: 'action:disabled', label: '不可用操作', disabled: true, run: disabledRun },
        { id: 'view-worktrees', label: '工作树', group: '导航', run: vi.fn() }
      ],
      onSelectRun
    });

    fireEvent.click(optionElement('action:disabled')!);
    expect(disabledRun).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(RECENT_COMMANDS_KEY)).toBeNull();

    reopen(rerender, props);
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Enter' });
    expect(onSelectRun).toHaveBeenCalledWith('run-1');
    expect(window.localStorage.getItem(RECENT_COMMANDS_KEY)).toBeNull();

    reopen(rerender, props);
    expect(
      screen.getAllByTestId('command-palette-group').map((group) => group.textContent)
    ).toEqual(['运行', '操作', '导航']);
  });

  it('同一打开周期内只执行一次，关闭后重新打开恢复可执行', () => {
    const actionRun = vi.fn();
    const onClose = vi.fn();
    const { rerender, props } = setup({
      runs: [],
      actions: [{ id: 'action:once', label: '只执行一次', run: actionRun }],
      onClose
    });
    const input = screen.getByTestId('command-palette-input');

    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByTestId('command-palette-item'));

    expect(actionRun).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(<CommandPalette {...props} open={false} />);
    rerender(<CommandPalette {...props} open />);
    fireEvent.keyDown(screen.getByTestId('command-palette-input'), { key: 'Enter' });

    expect(actionRun).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('条件渲染的真实父组件卸载面板后仍同步写入最近使用，再开首组为最近使用', () => {
    const actionRun = vi.fn();
    render(
      <ConditionalPalette
        actions={[
          {
            id: 'view-ecosystem',
            label: '生态中心',
            group: '导航',
            run: actionRun
          }
        ]}
      />
    );

    fireEvent.click(optionElement('view-ecosystem')!);

    expect(actionRun).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('command-palette')).not.toBeInTheDocument();
    expect(window.localStorage.getItem(RECENT_COMMANDS_KEY)).toBe(
      JSON.stringify(['view-ecosystem'])
    );

    fireEvent.click(screen.getByRole('button', { name: '打开命令面板' }));
    expect(screen.getByTestId('command-palette')).toBeInTheDocument();
    expect(screen.getAllByTestId('command-palette-group')[0]).toHaveTextContent('最近使用');
    expect(optionIds()).toEqual(['view-ecosystem']);
  });

  it('60 条 runs 时可按查询搜索到默认列表之外的运行并点击执行', () => {
    const manyRuns: RunSummary[] = Array.from({ length: 60 }, (_, index) => ({
      id: `run-${index}`,
      objective: `运行 ${index}`
    }));
    const onSelectRun = vi.fn();
    const onClose = vi.fn();
    setup({ runs: manyRuns, onSelectRun, onClose });
    const input = screen.getByTestId('command-palette-input');

    expect(optionElement('run:run-55')).toBeUndefined();

    fireEvent.change(input, { target: { value: 'run-55' } });
    expect(optionIds()).toEqual(['run:run-55']);

    fireEvent.click(optionElement('run:run-55')!);
    expect(onSelectRun).toHaveBeenCalledTimes(1);
    expect(onSelectRun).toHaveBeenCalledWith('run-55');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('60 条 runs 空查询仍只展示 50 条以内，操作项不被挤出且可点击', () => {
    const manyRuns: RunSummary[] = Array.from({ length: 60 }, (_, index) => ({
      id: `run-${index}`,
      objective: `运行 ${index}`
    }));
    const { actions, mailbox } = makeActions();
    const onClose = vi.fn();
    setup({ runs: manyRuns, actions, onClose });

    const ids = optionIds();
    expect(ids).toHaveLength(50);
    expect(ids.filter((id) => id.startsWith('run:'))).toHaveLength(48);
    expect(ids.slice(-2)).toEqual(['action:new', 'action:mailbox']);
    expect(optionElement('run:run-48')).toBeUndefined();

    fireEvent.click(optionElement('action:mailbox')!);
    expect(mailbox).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('60 条 runs 时空查询仍保留最近使用分组', () => {
    const manyRuns: RunSummary[] = Array.from({ length: 60 }, (_, index) => ({
      id: `run-${index}`,
      objective: `运行 ${index}`
    }));
    const { actions } = makeActions();
    actions.push({ id: 'view-worktrees', label: '工作树', group: '导航', run: vi.fn() });
    window.localStorage.setItem(RECENT_COMMANDS_KEY, JSON.stringify(['view-worktrees']));
    setup({ runs: manyRuns, actions });

    expect(screen.getAllByTestId('command-palette-group')[0]).toHaveTextContent('最近使用');
    expect(optionIds()[0]).toBe('view-worktrees');
    expect(optionIds().filter((id) => id === 'view-worktrees')).toHaveLength(1);
  });

  it('会话命令按「会话」分组展示，支持当前提示、关键词过滤与执行', () => {
    const onSelectSession = vi.fn();
    const actions = buildSessionCommands(
      [
        makeSession({ id: 'sess-1', title: '修复登录回跳', workspaceName: 'Alpha' }),
        makeSession({
          id: 'sess-2',
          title: '整理发布说明',
          workspaceName: 'Beta',
          agentName: 'Codex CLI',
          agentKind: 'codex',
          status: 'running'
        })
      ],
      { selectedSessionId: 'sess-2', onSelectSession }
    );
    setup({ runs: [], actions });

    expect(
      screen.getAllByTestId('command-palette-group').map((group) => group.textContent)
    ).toEqual(['会话']);
    expect(optionIds()).toEqual(['session:sess-1', 'session:sess-2']);
    expect(optionElement('session:sess-1')).not.toHaveTextContent('当前');
    expect(optionElement('session:sess-2')).toHaveTextContent('当前');

    const input = screen.getByTestId('command-palette-input');
    fireEvent.change(input, { target: { value: 'Alpha' } });
    expect(optionIds()).toEqual(['session:sess-1']);

    fireEvent.change(input, { target: { value: 'codex' } });
    expect(optionIds()).toEqual(['session:sess-2']);

    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(optionElement('session:sess-1')!);

    expect(onSelectSession).toHaveBeenCalledTimes(1);
    expect(onSelectSession).toHaveBeenCalledWith('sess-1');
    expect(window.localStorage.getItem(RECENT_COMMANDS_KEY)).toBe(
      JSON.stringify(['session:sess-1'])
    );
  });
});
