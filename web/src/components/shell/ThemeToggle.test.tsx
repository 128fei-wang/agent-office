import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THEME_COLORS, THEME_STORAGE_KEY } from '../../utils/theme';
import { ThemeToggle } from './ThemeToggle';
import { useThemeController } from './useThemeController';

const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)';

function ThemeHarness() {
  const { preference, resolvedTheme, cycleTheme } = useThemeController();
  return (
    <ThemeToggle preference={preference} resolvedTheme={resolvedTheme} onCycleTheme={cycleTheme} />
  );
}

function installMatchMedia(initialMatches: boolean) {
  const listeners = new Set<EventListener>();
  const addEventListener = vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
    if (type === 'change' && typeof listener === 'function') listeners.add(listener);
  });
  const removeEventListener = vi.fn(
    (type: string, listener: EventListenerOrEventListenerObject) => {
      if (type === 'change' && typeof listener === 'function') listeners.delete(listener);
    }
  );
  const mediaQueryList = {
    matches: initialMatches,
    media: SYSTEM_DARK_QUERY,
    onchange: null,
    addEventListener,
    removeEventListener,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true)
  };
  const matchMedia = vi.fn(() => mediaQueryList as unknown as MediaQueryList);
  vi.stubGlobal('matchMedia', matchMedia);

  return {
    matchMedia,
    addEventListener,
    removeEventListener,
    emit(matches: boolean) {
      mediaQueryList.matches = matches;
      act(() => {
        for (const listener of [...listeners]) {
          listener({ matches, media: SYSTEM_DARK_QUERY } as unknown as Event);
        }
      });
    }
  };
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('style');
  document.head.innerHTML = '<meta name="theme-color" content="" />';
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ThemeToggle', () => {
  it('starts in system mode with a descriptive accessible name', () => {
    installMatchMedia(false);
    render(<ThemeHarness />);

    const button = screen.getByTestId('theme-toggle');
    const label = '外观：跟随系统，当前浅色（点击切换至浅色）';
    expect(button.tagName).toBe('BUTTON');
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('aria-label', label);
    expect(button).toHaveAttribute('title', label);
    expect(button).toHaveAttribute('data-theme-preference', 'system');
    expect(button).toHaveAttribute('data-resolved-theme', 'light');
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(document.documentElement.style.colorScheme).toBe('light dark');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute(
      'content',
      THEME_COLORS.light
    );
  });

  it('cycles system to light to dark to system, updating DOM, storage and labels immediately', () => {
    installMatchMedia(false);
    render(<ThemeHarness />);
    const button = screen.getByTestId('theme-toggle');

    fireEvent.click(button);
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(button).toHaveAttribute('aria-label', '外观：浅色（点击切换至深色）');
    expect(button).toHaveAttribute('title', '外观：浅色（点击切换至深色）');

    fireEvent.click(button);
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(button).toHaveAttribute('aria-label', '外观：深色（点击切换至跟随系统）');

    fireEvent.click(button);
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(document.documentElement.style.colorScheme).toBe('light dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
    expect(button).toHaveAttribute('aria-label', '外观：跟随系统，当前浅色（点击切换至浅色）');
  });

  it('loads a previously saved explicit preference on mount', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    installMatchMedia(false);
    render(<ThemeHarness />);

    const button = screen.getByTestId('theme-toggle');
    expect(button).toHaveAttribute('aria-label', '外观：深色（点击切换至跟随系统）');
    expect(button).toHaveAttribute('data-theme-preference', 'dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute(
      'content',
      THEME_COLORS.dark
    );
  });

  it('re-resolves and updates the label when the OS theme changes in system mode', () => {
    const media = installMatchMedia(false);
    render(<ThemeHarness />);
    const button = screen.getByTestId('theme-toggle');

    media.emit(true);

    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(document.documentElement.style.colorScheme).toBe('light dark');
    expect(button).toHaveAttribute('data-resolved-theme', 'dark');
    expect(button).toHaveAttribute('aria-label', '外观：跟随系统，当前深色（点击切换至浅色）');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute(
      'content',
      THEME_COLORS.dark
    );
  });

  it('unsubscribes from system changes when unmounted', () => {
    const media = installMatchMedia(false);
    const { unmount } = render(<ThemeHarness />);

    expect(media.addEventListener).toHaveBeenCalledTimes(1);
    const listener = media.addEventListener.mock.calls[0][1];
    unmount();
    expect(media.removeEventListener).toHaveBeenCalledWith('change', listener);
  });

  it('stops following the OS after the user selects an explicit preference', () => {
    const media = installMatchMedia(false);
    render(<ThemeHarness />);
    const button = screen.getByTestId('theme-toggle');

    fireEvent.click(button);
    expect(media.removeEventListener).toHaveBeenCalledTimes(1);

    media.emit(true);
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(button).toHaveAttribute('aria-label', '外观：浅色（点击切换至深色）');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute(
      'content',
      THEME_COLORS.light
    );
  });

  it('synchronizes a persisted preference from another tab', () => {
    installMatchMedia(false);
    render(<ThemeHarness />);
    const button = screen.getByTestId('theme-toggle');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: THEME_STORAGE_KEY,
          newValue: 'dark'
        })
      );
    });

    expect(button).toHaveAttribute('data-theme-preference', 'dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(button).toHaveAttribute('aria-label', '外观：深色（点击切换至跟随系统）');
  });

  it('uses a native button that activates through focus and DOM click', () => {
    installMatchMedia(false);
    render(<ThemeHarness />);
    const button = screen.getByRole('button', { name: /^外观：/ }) as HTMLButtonElement;

    expect(button).toBeEnabled();
    button.focus();
    expect(button).toHaveFocus();
    act(() => button.click());
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });
});
