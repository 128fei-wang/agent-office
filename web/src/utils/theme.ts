export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'agent-office.theme';

// Mirrors --ao-bg in tokens.css for the browser chrome theme-color metadata.
export const THEME_COLORS: Record<ResolvedTheme, string> = {
  light: '#f5f5f7',
  dark: '#16171a'
};

const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)';
const THEME_LABELS: Record<ThemePreference, string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色'
};

export type MatchMedia = (query: string) => MediaQueryList | null;

export interface ThemeEnvironment {
  document?: Document | null;
  matchMedia?: MatchMedia | null;
  systemPrefersDark?: boolean;
}

interface LegacyMediaQueryList {
  addListener?: (listener: (event: MediaQueryListEvent) => void) => void;
  removeListener?: (listener: (event: MediaQueryListEvent) => void) => void;
}

function resolveDocument(options: ThemeEnvironment): Document | null {
  if (Object.prototype.hasOwnProperty.call(options, 'document')) {
    return options.document ?? null;
  }
  return typeof document === 'undefined' ? null : document;
}

function resolveMatchMedia(options: ThemeEnvironment): MatchMedia | null {
  if (Object.prototype.hasOwnProperty.call(options, 'matchMedia')) {
    return options.matchMedia ?? null;
  }
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  return (query) => window.matchMedia(query);
}

function getSystemMediaQuery(options: ThemeEnvironment): MediaQueryList | null {
  try {
    return resolveMatchMedia(options)?.(SYSTEM_DARK_QUERY) ?? null;
  } catch {
    return null;
  }
}

export function normalizeThemePreference(value: unknown): ThemePreference {
  if (typeof value !== 'string') return 'system';
  const normalized = value.trim().toLowerCase();
  if (normalized === 'light' || normalized === 'dark' || normalized === 'system') {
    return normalized;
  }
  return 'system';
}

export function nextThemePreference(current: ThemePreference): ThemePreference {
  const normalized = normalizeThemePreference(current);
  if (normalized === 'system') return 'light';
  if (normalized === 'light') return 'dark';
  return 'system';
}

export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean
): ResolvedTheme {
  const normalized = normalizeThemePreference(preference);
  if (normalized === 'system') return systemPrefersDark ? 'dark' : 'light';
  return normalized;
}

export function themePreferenceLabel(preference: ThemePreference): string {
  return THEME_LABELS[normalizeThemePreference(preference)];
}

export function getSystemPrefersDark(options: ThemeEnvironment = {}): boolean {
  if (typeof options.systemPrefersDark === 'boolean') return options.systemPrefersDark;
  return Boolean(getSystemMediaQuery(options)?.matches);
}

export function applyTheme(
  preference: ThemePreference,
  options: ThemeEnvironment = {}
): ResolvedTheme {
  const normalized = normalizeThemePreference(preference);
  const resolved = resolveTheme(normalized, getSystemPrefersDark(options));
  const doc = resolveDocument(options);
  const root = doc?.documentElement;
  if (!root) return resolved;

  if (normalized === 'system') {
    root.removeAttribute('data-theme');
  } else {
    root.setAttribute('data-theme', normalized);
  }
  root.style.colorScheme = normalized === 'system' ? 'light dark' : resolved;

  const meta = doc?.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLORS[resolved]);

  return resolved;
}

export function loadThemePreference(): ThemePreference {
  try {
    if (typeof window === 'undefined') return 'system';
    return normalizeThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

export function saveThemePreference(preference: ThemePreference): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(THEME_STORAGE_KEY, normalizeThemePreference(preference));
  } catch {
    // Storage can be unavailable in private browsing or restricted frames.
  }
}

export function subscribeSystemTheme(
  callback: (prefersDark: boolean) => void,
  options: ThemeEnvironment = {}
): () => void {
  const mediaQuery = getSystemMediaQuery(options);
  if (!mediaQuery) return () => {};

  const listener = (event: MediaQueryListEvent) => {
    callback(Boolean(event.matches));
  };

  if (typeof mediaQuery.addEventListener === 'function') {
    mediaQuery.addEventListener('change', listener);
    return () => mediaQuery.removeEventListener('change', listener);
  }

  const legacy = mediaQuery as unknown as LegacyMediaQueryList;
  if (typeof legacy.addListener === 'function') {
    legacy.addListener(listener);
    return () => legacy.removeListener?.(listener);
  }

  return () => {};
}

export function initTheme(options: ThemeEnvironment = {}): ThemePreference {
  const preference = loadThemePreference();
  applyTheme(preference, options);
  return preference;
}
