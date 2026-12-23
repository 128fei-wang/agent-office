import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunSummary } from '../../api/types';
import { CommandPalette, type CommandAction, type CommandPaletteProps } from './CommandPalette';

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

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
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
});
