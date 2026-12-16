import {
  nextThemePreference,
  themePreferenceLabel,
  type ResolvedTheme,
  type ThemePreference
} from '../../utils/theme';

export interface ThemeToggleProps {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  onCycleTheme: () => void;
}

function ThemeIcon({ preference }: { preference: ThemePreference }) {
  if (preference === 'light') {
    return (
      <svg
        className="ao-theme-toggle-icon"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        aria-hidden="true"
        focusable="false"
      >
        <circle cx="8" cy="8" r="2.75" />
        <path d="M8 1.5v1.4M8 13.1v1.4M1.5 8h1.4M13.1 8h1.4M3.4 3.4l1 1M11.6 11.6l1 1M12.6 3.4l-1 1M4.4 11.6l-1 1" />
      </svg>
    );
  }

  if (preference === 'dark') {
    return (
      <svg
        className="ao-theme-toggle-icon"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d="M13 9.4A5.5 5.5 0 0 1 6.6 3 5.8 5.8 0 1 0 13 9.4Z" />
      </svg>
    );
  }

  return (
    <svg
      className="ao-theme-toggle-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="8" cy="8" r="5.25" />
      <path d="M8 2.75a5.25 5.25 0 0 1 0 10.5Z" fill="currentColor" stroke="none" />
    </svg>
  );
}

function themeToggleLabel(preference: ThemePreference, resolvedTheme: ResolvedTheme): string {
  const nextLabel = themePreferenceLabel(nextThemePreference(preference));
  if (preference === 'system') {
    return `外观：跟随系统，当前${themePreferenceLabel(resolvedTheme)}（点击切换至${nextLabel}）`;
  }
  return `外观：${themePreferenceLabel(preference)}（点击切换至${nextLabel}）`;
}

export function ThemeToggle({ preference, resolvedTheme, onCycleTheme }: ThemeToggleProps) {
  const label = themeToggleLabel(preference, resolvedTheme);

  return (
    <button
      className="ao-theme-toggle"
      type="button"
      data-testid="theme-toggle"
      data-theme-preference={preference}
      data-resolved-theme={resolvedTheme}
      aria-label={label}
      title={label}
      onClick={onCycleTheme}
    >
      <ThemeIcon preference={preference} />
      <span className="ao-theme-toggle-label">{themePreferenceLabel(preference)}</span>
    </button>
  );
}
