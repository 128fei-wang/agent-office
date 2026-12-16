import { createRef } from 'react';
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Modal } from './Modal';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  document.body.style.overflow = '';
  document.body.style.paddingRight = '';
});

describe('Modal', () => {
  it('open=false 时不渲染 portal 或子内容', () => {
    const view = render(
      <Modal open={false} onClose={vi.fn()} label="关闭的弹窗" testId="closed-modal">
        <button type="button">不应出现</button>
      </Modal>
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '不应出现' })).not.toBeInTheDocument();
    expect(view.container).toBeEmptyDOMElement();
  });

  it('通过 createPortal 渲染到 document.body，并关联标题与描述', () => {
    const view = render(
      <Modal
        open
        onClose={vi.fn()}
        labelledBy="modal-title"
        describedBy="modal-description"
        testId="portal-modal"
      >
        <h2 id="modal-title">可访问弹窗</h2>
        <p id="modal-description">这是弹窗说明。</p>
        <button type="button">操作</button>
      </Modal>
    );

    const dialog = screen.getByRole('dialog', { name: '可访问弹窗' });
    expect(document.body).toContainElement(dialog);
    expect(view.container).not.toContainElement(dialog);
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'modal-title');
    expect(dialog).toHaveAttribute('aria-describedby', 'modal-description');
    expect(dialog).toHaveAccessibleDescription('这是弹窗说明。');
    expect(dialog).toHaveAttribute('tabindex', '-1');
  });

  it('支持 aria-label，并在没有可聚焦子元素时聚焦 dialog 自身', () => {
    render(
      <Modal open onClose={vi.fn()} label="纯文本弹窗">
        <p>没有可交互控件</p>
      </Modal>
    );

    const dialog = screen.getByRole('dialog', { name: '纯文本弹窗' });
    expect(dialog).toHaveAttribute('aria-label', '纯文本弹窗');
    expect(dialog).toHaveFocus();
  });

  it('优先聚焦 initialFocusRef，而不是首个可聚焦元素', () => {
    const preferredRef = createRef<HTMLButtonElement>();
    render(
      <Modal open onClose={vi.fn()} label="初始焦点" initialFocusRef={preferredRef}>
        <button type="button">第一个按钮</button>
        <button ref={preferredRef} type="button">
          指定按钮
        </button>
      </Modal>
    );

    expect(screen.getByRole('button', { name: '指定按钮' })).toHaveFocus();
  });

  it('未指定 initialFocusRef 时聚焦首个可聚焦元素，并跳过隐藏、禁用与 aria-hidden 项', () => {
    render(
      <Modal open onClose={vi.fn()} label="回退焦点">
        <div hidden>
          <button type="button">隐藏按钮</button>
        </div>
        <button type="button" disabled>
          禁用按钮
        </button>
        <div aria-hidden="true">
          <button type="button">读屏隐藏按钮</button>
        </div>
        <button type="button" tabIndex={-1}>
          不可 Tab 按钮
        </button>
        <button type="button">首个可聚焦按钮</button>
        <button type="button">末尾按钮</button>
      </Modal>
    );

    expect(screen.getByRole('button', { name: '首个可聚焦按钮' })).toHaveFocus();
  });

  it('Tab 与 Shift+Tab 在首尾元素之间循环', () => {
    render(
      <Modal open onClose={vi.fn()} label="焦点循环" testId="focus-trap">
        <button type="button">首项</button>
        <button type="button">中项</button>
        <button type="button">末项</button>
      </Modal>
    );

    const first = screen.getByRole('button', { name: '首项' });
    const last = screen.getByRole('button', { name: '末项' });
    expect(first).toHaveFocus();

    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(first).toHaveFocus();

    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
  });

  it('焦点位于 dialog 外时，Tab 会把焦点拉回 dialog 内', () => {
    const outside = document.createElement('button');
    outside.type = 'button';
    outside.textContent = '外部按钮';
    document.body.appendChild(outside);

    render(
      <Modal open onClose={vi.fn()} label="外部焦点">
        <button type="button">内部首项</button>
        <button type="button">内部末项</button>
      </Modal>
    );

    outside.focus();
    expect(outside).toHaveFocus();
    fireEvent.keyDown(outside, { key: 'Tab' });
    expect(screen.getByRole('button', { name: '内部首项' })).toHaveFocus();

    outside.focus();
    fireEvent.keyDown(outside, { key: 'Tab', shiftKey: true });
    expect(screen.getByRole('button', { name: '内部末项' })).toHaveFocus();
  });

  it('Escape 调用 onClose 并阻止默认行为，closeOnEscape=false 时保持打开', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal open onClose={onClose} label="Escape 可关闭">
        <button type="button">内部</button>
      </Modal>
    );

    const event = createEvent.keyDown(window, { key: 'Escape' });
    fireEvent(window, event);
    expect(event.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);

    const disabledClose = vi.fn();
    rerender(
      <Modal open onClose={disabledClose} closeOnEscape={false} label="禁用 Escape">
        <button type="button">内部</button>
      </Modal>
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(disabledClose).not.toHaveBeenCalled();
  });

  it('busy 时忽略 Escape 与遮罩点击，并暴露 aria-busy', () => {
    const onClose = vi.fn();
    render(
      <Modal open busy onClose={onClose} label="处理中" overlayTestId="busy-overlay">
        <button type="button">处理中操作</button>
      </Modal>
    );

    const dialog = screen.getByRole('dialog', { name: '处理中' });
    expect(dialog).toHaveAttribute('aria-busy', 'true');
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByTestId('busy-overlay'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('只点击遮罩关闭，点击内容不关闭；closeOnBackdrop=false 时不关闭', () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal open onClose={onClose} label="遮罩关闭" overlayTestId="backdrop">
        <button type="button">内部按钮</button>
      </Modal>
    );

    fireEvent.click(screen.getByRole('button', { name: '内部按钮' }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('backdrop'));
    expect(onClose).toHaveBeenCalledTimes(1);

    const disabledClose = vi.fn();
    rerender(
      <Modal
        open
        closeOnBackdrop={false}
        onClose={disabledClose}
        label="禁用遮罩关闭"
        overlayTestId="backdrop"
      >
        <button type="button">内部按钮</button>
      </Modal>
    );
    fireEvent.click(screen.getByTestId('backdrop'));
    expect(disabledClose).not.toHaveBeenCalled();
  });

  it('关闭或卸载后把焦点归还给打开者；打开者已移除时不强行聚焦', async () => {
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.textContent = '打开弹窗';
    document.body.appendChild(trigger);
    trigger.focus();

    const { rerender, unmount } = render(
      <Modal open onClose={vi.fn()} label="归还焦点">
        <button type="button">弹窗内按钮</button>
      </Modal>
    );
    expect(screen.getByRole('button', { name: '弹窗内按钮' })).toHaveFocus();

    rerender(
      <Modal open={false} onClose={vi.fn()} label="归还焦点">
        <button type="button">弹窗内按钮</button>
      </Modal>
    );
    await waitFor(() => expect(trigger).toHaveFocus());

    rerender(
      <Modal open onClose={vi.fn()} label="归还焦点">
        <button type="button">弹窗内按钮</button>
      </Modal>
    );
    unmount();
    expect(trigger).toHaveFocus();
    trigger.remove();

    const removedTrigger = document.createElement('button');
    document.body.appendChild(removedTrigger);
    removedTrigger.focus();
    const removedFocusSpy = vi.spyOn(removedTrigger, 'focus');
    const removedView = render(
      <Modal open onClose={vi.fn()} label="打开者已移除">
        <button type="button">弹窗内按钮</button>
      </Modal>
    );
    removedTrigger.remove();
    removedView.unmount();
    expect(removedFocusSpy).not.toHaveBeenCalled();
  });

  it('使用引用计数锁定 body 滚动，支持双层 modal 且只在全部关闭后恢复原始样式', () => {
    document.body.style.overflow = 'auto';
    document.body.style.paddingRight = '7px';

    function StackedModals({ outer, inner }: { outer: boolean; inner: boolean }) {
      return (
        <>
          <Modal open={outer} onClose={vi.fn()} label="外层">
            <button type="button">外层按钮</button>
          </Modal>
          <Modal open={inner} onClose={vi.fn()} label="内层">
            <button type="button">内层按钮</button>
          </Modal>
        </>
      );
    }

    const { rerender } = render(<StackedModals outer inner={false} />);
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.body.style.paddingRight).toBe('7px');

    rerender(<StackedModals outer inner />);
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.body.style.paddingRight).toBe('7px');

    rerender(<StackedModals outer={false} inner />);
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.body.style.paddingRight).toBe('7px');

    rerender(<StackedModals outer={false} inner={false} />);
    expect(document.body.style.overflow).toBe('auto');
    expect(document.body.style.paddingRight).toBe('7px');
  });

  it('嵌套 modal 时仅最上层响应 Escape 与 Tab，关闭后归还到下层打开元素', () => {
    const outerClose = vi.fn();
    const innerClose = vi.fn();

    function NestedModals({ innerOpen }: { innerOpen: boolean }) {
      return (
        <>
          <Modal open onClose={outerClose} label="外层弹窗" testId="outer-modal">
            <button type="button">外层操作</button>
          </Modal>
          <Modal open={innerOpen} onClose={innerClose} label="内层弹窗" testId="inner-modal">
            <button type="button">内层首项</button>
            <button type="button">内层末项</button>
          </Modal>
        </>
      );
    }

    const { rerender } = render(<NestedModals innerOpen={false} />);
    const outerButton = screen.getByRole('button', { name: '外层操作' });
    expect(outerButton).toHaveFocus();

    rerender(<NestedModals innerOpen />);
    const innerFirst = screen.getByRole('button', { name: '内层首项' });
    expect(innerFirst).toHaveFocus();

    outerButton.focus();
    fireEvent.keyDown(outerButton, { key: 'Tab' });
    expect(innerFirst).toHaveFocus();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(innerClose).toHaveBeenCalledTimes(1);
    expect(outerClose).not.toHaveBeenCalled();

    rerender(<NestedModals innerOpen={false} />);
    expect(outerButton).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(outerClose).toHaveBeenCalledTimes(1);
    expect(innerClose).toHaveBeenCalledTimes(1);
  });
});
