import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyTheme,
  getSystemPrefersDark,
  initTheme,
  loadThemePreference,
  nextThemePreference,
  normalizeThemePreference,
  resolveTheme,
  saveThemePreference,
  subscribeSystemTheme,
  THEME_COLORS,
  THEME_STORAGE_KEY,
  themePreferenceLabel
} from './theme';

const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)';

function installMatchMedia(matches: boolean, legacy = false) {
  const addEventListener = vi.fn();
  const removeEventListener = vi.fn();
  const addListener = vi.fn();
  const removeListener = vi.fn();
  const mediaQueryList = {
    matches,
    media: SYSTEM_DARK_QUERY,
    onchange: null,
    addEventListener: legacy ? undefined : addEventListener,
    removeEventListener: legacy ? undefined : removeEventListener,
    addListener,
    removeListener,
    dispatchEvent: vi.fn(() => true)
  };
  const matchMedia = vi.fn(() => mediaQueryList as unknown as MediaQueryList);
  vi.stubGlobal('matchMedia', matchMedia);
  return {
    matchMedia,
    mediaQueryList,
    addEventListener,
    removeEventListener,
    addListener,
    removeListener
  };
}

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('style');
  document.head.innerHTML = '<meta name="theme-color" content="" />';
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('theme preference helpers', () => {
  it('normalizes invalid, empty and non-string values to system', () => {
    expect(normalizeThemePreference(undefined)).toBe('system');
    expect(normalizeThemePreference(null)).toBe('system');
    expect(normalizeThemePreference('')).toBe('system');
    expect(normalizeThemePreference('   ')).toBe('system');
    expect(normalizeThemePreference('sepia')).toBe('system');
    expect(normalizeThemePreference('day')).toBe('system');
  });

  it('normalizes valid values regardless of case and surrounding whitespace', () => {
    expect(normalizeThemePreference(' LIGHT ')).toBe('light');
    expect(normalizeThemePreference('Dark')).toBe('dark');
    expect(normalizeThemePreference('\tSYSTEM\n')).toBe('system');
  });

  it('cycles system to light to dark and back to system', () => {
    expect(nextThemePreference('system')).toBe('light');
    expect(nextThemePreference('light')).toBe('dark');
    expect(nextThemePreference('dark')).toBe('system');
  });

  it('resolves system from the OS and lets explicit modes override it', () => {
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('returns stable Chinese labels for each preference', () => {
    expect(themePreferenceLabel('system')).toBe('跟随系统');
    expect(themePreferenceLabel('light')).toBe('浅色');
    expect(themePreferenceLabel('dark')).toBe('深色');
  });

  it('reads and normalizes the persisted preference', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, ' DARK ');
    expect(loadThemePreference()).toBe('dark');

    window.localStorage.setItem(THEME_STORAGE_KEY, 'sepia');
    expect(loadThemePreference()).toBe('system');
  });

  it('falls back to system when localStorage access throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });

    expect(loadThemePreference()).toBe('system');
  });

  it('saves normalized preferences and ignores storage write failures', () => {
    saveThemePreference(' LIGHT ' as never);
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    expect(() => saveThemePreference('dark')).not.toThrow();
  });
});

describe('applyTheme', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', undefined);
  });

  it('keeps explicit light even when the system is dark', () => {
    installMatchMedia(true);

    expect(applyTheme('light')).toBe('light');
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute(
      'content',
      THEME_COLORS.light
    );
  });

  it('keeps explicit dark even when the system is light', () => {
    installMatchMedia(false);

    expect(applyTheme('dark')).toBe('dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute(
      'content',
      THEME_COLORS.dark
    );
  });

  it('removes data-theme for system mode and resolves dark from matchMedia', () => {
    installMatchMedia(true);
    document.documentElement.setAttribute('data-theme', 'dark');

    expect(applyTheme('system')).toBe('dark');
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(document.documentElement.style.colorScheme).toBe('light dark');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute(
      'content',
      THEME_COLORS.dark
    );
  });

  it('resolves system mode to light without matchMedia and skips a missing theme-color meta', () => {
    document.head.innerHTML = '';

    expect(applyTheme('system')).toBe('light');
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(document.documentElement.style.colorScheme).toBe('light dark');
  });

  it('supports injected environments without a document', () => {
    expect(applyTheme('dark', { document: null, matchMedia: null })).toBe('dark');
  });
});

describe('system theme subscription and init', () => {
  it('subscribes with addEventListener and removes the same listener on cleanup', () => {
    const media = installMatchMedia(false);
    const callback = vi.fn();

    const unsubscribe = subscribeSystemTheme(callback);
    expect(media.addEventListener).toHaveBeenCalledWith('change', expect.any(Function));
    const listener = media.addEventListener.mock.calls[0][1] as (
      event: MediaQueryListEvent
    ) => void;

    listener({ matches: true, media: SYSTEM_DARK_QUERY } as MediaQueryListEvent);
    expect(callback).toHaveBeenCalledWith(true);

    unsubscribe();
    expect(media.removeEventListener).toHaveBeenCalledWith('change', listener);
  });

  it('falls back to legacy addListener and removeListener', () => {
    const media = installMatchMedia(false, true);
    const callback = vi.fn();

    const unsubscribe = subscribeSystemTheme(callback);
    expect(media.addListener).toHaveBeenCalledWith(expect.any(Function));
    const listener = media.addListener.mock.calls[0][0] as (event: MediaQueryListEvent) => void;

    listener({ matches: true, media: SYSTEM_DARK_QUERY } as MediaQueryListEvent);
    expect(callback).toHaveBeenCalledWith(true);

    unsubscribe();
    expect(media.removeListener).toHaveBeenCalledWith(listener);
  });

  it('returns a safe noop cleanup when matchMedia is unavailable', () => {
    vi.stubGlobal('matchMedia', undefined);
    const callback = vi.fn();
    const unsubscribe = subscribeSystemTheme(callback);

    expect(typeof unsubscribe).toBe('function');
    expect(() => unsubscribe()).not.toThrow();
    expect(callback).not.toHaveBeenCalled();
  });

  it('reads the system preference and tolerates a throwing matchMedia', () => {
    installMatchMedia(true);
    expect(getSystemPrefersDark()).toBe(true);
    expect(getSystemPrefersDark({ systemPrefersDark: false })).toBe(false);

    vi.stubGlobal('matchMedia', () => {
      throw new Error('media query blocked');
    });
    expect(getSystemPrefersDark()).toBe(false);
  });

  it('initializes from storage and applies the saved preference before rendering', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    installMatchMedia(false);

    expect(initTheme()).toBe('dark');
    expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute(
      'content',
      THEME_COLORS.dark
    );
  });

  it('initializes system mode from the OS without setting an explicit data-theme', () => {
    installMatchMedia(true);

    expect(initTheme()).toBe('system');
    expect(document.documentElement).not.toHaveAttribute('data-theme');
    expect(document.documentElement.style.colorScheme).toBe('light dark');
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute(
      'content',
      THEME_COLORS.dark
    );
  });
});
