import {
  useEffect,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject
} from 'react';
import { createPortal } from 'react-dom';
import './modal.css';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  'iframe',
  'object',
  'embed',
  'audio[controls]',
  'video[controls]',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])'
].join(',');

const modalStack: symbol[] = [];

let scrollLockCount = 0;
let savedBodyOverflow = '';
let savedBodyPaddingRight = '';
let savedScrollY = 0;

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  labelledBy?: string;
  label?: string;
  describedBy?: string;
  initialFocusRef?: RefObject<HTMLElement>;
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
  busy?: boolean;
  ariaBusy?: boolean;
  returnFocusTo?: HTMLElement | null;
  overlayClassName?: string;
  dialogClassName?: string;
  testId?: string;
  overlayTestId?: string;
  children: ReactNode;
}

function isVisibleFocusable(element: HTMLElement): boolean {
  if (element.matches(':disabled')) return false;

  const explicitTabIndex = element.getAttribute('tabindex');
  if (explicitTabIndex !== null && Number(explicitTabIndex) < 0) return false;

  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (node.hidden || node.hasAttribute('inert')) return false;
    if (node.getAttribute('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }

  const closedDetails = element.closest('details:not([open])');
  if (closedDetails && !element.closest('summary')) return false;
  return true;
}

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    isVisibleFocusable
  );
}

function lockBodyScroll(): void {
  if (scrollLockCount === 0 && typeof document !== 'undefined') {
    savedBodyOverflow = document.body.style.overflow;
    savedBodyPaddingRight = document.body.style.paddingRight;
    savedScrollY = window.scrollY;

    const clientWidth = document.documentElement.clientWidth;
    const scrollbarWidth = clientWidth > 0 ? Math.max(0, window.innerWidth - clientWidth) : 0;
    if (scrollbarWidth > 0) {
      const currentPaddingRight =
        Number.parseFloat(window.getComputedStyle(document.body).paddingRight) || 0;
      document.body.style.paddingRight = `${currentPaddingRight + scrollbarWidth}px`;
    }
    document.body.style.overflow = 'hidden';
  }
  scrollLockCount += 1;
}

function unlockBodyScroll(): void {
  if (scrollLockCount <= 0) return;
  scrollLockCount -= 1;
  if (scrollLockCount === 0 && typeof document !== 'undefined') {
    document.body.style.overflow = savedBodyOverflow;
    document.body.style.paddingRight = savedBodyPaddingRight;
    if (window.scrollY !== savedScrollY && typeof window.scrollTo === 'function') {
      window.scrollTo(window.scrollX, savedScrollY);
    }
  }
}

function joinClasses(...classes: Array<string | undefined>): string {
  return classes.filter(Boolean).join(' ');
}

/**
 * 统一模态框基础设施。通过 aria-modal、焦点陷阱与滚动锁约束交互；
 * 不直接修改 #root 的 inert/aria-hidden，避免嵌套弹窗和测试宿主互相干扰。
 */
export function Modal({
  open,
  onClose,
  labelledBy,
  label,
  describedBy,
  initialFocusRef,
  closeOnBackdrop = true,
  closeOnEscape = true,
  busy = false,
  ariaBusy,
  returnFocusTo,
  overlayClassName,
  dialogClassName,
  testId,
  overlayTestId,
  children
}: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const closeOnBackdropRef = useRef(closeOnBackdrop);
  const closeOnEscapeRef = useRef(closeOnEscape);
  const busyRef = useRef(busy);
  const initialFocusRefRef = useRef(initialFocusRef);
  const returnFocusToRef = useRef(returnFocusTo);

  onCloseRef.current = onClose;
  closeOnBackdropRef.current = closeOnBackdrop;
  closeOnEscapeRef.current = closeOnEscape;
  busyRef.current = busy;
  initialFocusRefRef.current = initialFocusRef;
  returnFocusToRef.current = returnFocusTo;

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;

    const token = Symbol('ao-modal');
    const dialog = dialogRef.current;
    const activeElement =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null;
    const explicitReturnTarget = returnFocusToRef.current;
    const returnFocusTarget =
      explicitReturnTarget && explicitReturnTarget.isConnected
        ? explicitReturnTarget
        : activeElement;

    modalStack.push(token);
    lockBodyScroll();

    if (dialog) {
      const preferred = initialFocusRefRef.current?.current;
      if (preferred && dialog.contains(preferred)) {
        preferred.focus();
      }
      if (!dialog.contains(document.activeElement)) {
        const firstFocusable = getFocusableElements(dialog)[0];
        (firstFocusable || dialog).focus();
      }
    }

    function handleKeyDown(event: globalThis.KeyboardEvent): void {
      if (modalStack[modalStack.length - 1] !== token) return;
      if (event.defaultPrevented) return;

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!busyRef.current && closeOnEscapeRef.current) onCloseRef.current();
        return;
      }

      if (event.key !== 'Tab') return;
      const root = dialogRef.current;
      if (!root) return;

      const focusable = getFocusableElements(root);
      if (!focusable.length) {
        event.preventDefault();
        root.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      const focusOutside = !root.contains(active) || active === root;

      if (event.shiftKey) {
        if (focusOutside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (focusOutside || active === last) {
        event.preventDefault();
        first.focus();
      }
    }

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      const wasTop = modalStack[modalStack.length - 1] === token;
      const index = modalStack.lastIndexOf(token);
      if (index >= 0) modalStack.splice(index, 1);
      unlockBodyScroll();
      if (wasTop && returnFocusTarget?.isConnected) returnFocusTarget.focus();
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  function handleOverlayClick(event: ReactMouseEvent<HTMLDivElement>): void {
    if (!closeOnBackdropRef.current || busyRef.current) return;
    if (event.target === event.currentTarget) onCloseRef.current();
  }

  return createPortal(
    <div
      className={joinClasses('ao-modal-overlay', overlayClassName)}
      data-testid={overlayTestId}
      onClick={handleOverlayClick}
    >
      <div
        ref={dialogRef}
        className={joinClasses('ao-modal-dialog', dialogClassName)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={label}
        aria-describedby={describedBy}
        aria-busy={busy || ariaBusy ? true : undefined}
        tabIndex={-1}
        data-testid={testId}
      >
        {children}
      </div>
    </div>,
    document.body
  );
}
