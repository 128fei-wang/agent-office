import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SHORTCUT_GROUPS } from './shortcuts';
import { ShortcutsHelpModal } from './ShortcutsHelpModal';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('ShortcutsHelpModal', () => {
  it('open=false 时不渲染弹窗或内容', () => {
    const view = render(<ShortcutsHelpModal open={false} onClose={vi.fn()} />);

    expect(view.container).toBeEmptyDOMElement();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByTestId('shortcuts-help-modal')).not.toBeInTheDocument();
    expect(screen.queryByTestId('shortcuts-help-overlay')).not.toBeInTheDocument();
  });

  it('open 时通过 Modal 渲染标题、说明、分组与 keycap', () => {
    render(<ShortcutsHelpModal open onClose={vi.fn()} />);

    const dialog = screen.getByRole('dialog', { name: '键盘快捷键' });
    expect(screen.getByTestId('shortcuts-help-modal')).toBe(dialog);
    expect(screen.getByTestId('shortcuts-help-overlay')).toContainElement(dialog);
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByText('键盘快捷键')).toBeInTheDocument();
    expect(within(dialog).getByText('按 ? 随时打开；Esc 关闭')).toBeInTheDocument();

    const groups = screen.getAllByTestId('shortcut-group');
    expect(groups).toHaveLength(SHORTCUT_GROUPS.length);
    expect(groups.map((group) => within(group).getByRole('heading').textContent)).toEqual(
      SHORTCUT_GROUPS.map((group) => group.title)
    );

    const expectedRows = SHORTCUT_GROUPS.reduce((sum, group) => sum + group.rows.length, 0);
    expect(screen.getAllByTestId('shortcut-row')).toHaveLength(expectedRows);

    const expectedKeys = SHORTCUT_GROUPS.reduce(
      (sum, group) => sum + group.rows.reduce((rowSum, row) => rowSum + row.keys.length, 0),
      0
    );
    const keycaps = screen.getAllByTestId('shortcut-key');
    expect(keycaps).toHaveLength(expectedKeys);
    expect(keycaps.every((keycap) => keycap.tagName === 'KBD')).toBe(true);
    expect(keycaps.map((keycap) => keycap.textContent)).toContain('⌘K');
    expect(keycaps.map((keycap) => keycap.textContent)).toContain('?');
    expect(keycaps.map((keycap) => keycap.textContent)).toContain('Esc');

    const listGroup = groups.find(
      (group) => within(group).getByRole('heading').textContent === '列表'
    );
    expect(listGroup).toBeDefined();
    expect(
      within(listGroup as HTMLElement)
        .getAllByTestId('shortcut-key')
        .map((keycap) => keycap.textContent)
    ).toEqual(['J', 'K', 'Home', 'End']);
  });

  it('点击关闭按钮调用 onClose', () => {
    const onClose = vi.fn();
    render(<ShortcutsHelpModal open onClose={onClose} />);

    const closeButton = screen.getByTestId('shortcuts-help-close');
    expect(closeButton).toHaveAttribute('aria-label', '关闭快捷键帮助');
    fireEvent.click(closeButton);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('按 Esc 调用 onClose', () => {
    const onClose = vi.fn();
    render(<ShortcutsHelpModal open onClose={onClose} />);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
