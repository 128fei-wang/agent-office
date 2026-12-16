import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyTheme,
  getSystemPrefersDark,
  loadThemePreference,
  nextThemePreference,
  normalizeThemePreference,
  resolveTheme,
  saveThemePreference,
  subscribeSystemTheme,
  THEME_STORAGE_KEY,
  type ResolvedTheme,
  type ThemePreference
} from '../../utils/theme';

export interface ThemeController {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  cycleTheme: () => void;
}

export function useThemeController(): ThemeController {
  const [preference, setPreference] = useState<ThemePreference>(() => loadThemePreference());
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => getSystemPrefersDark());
  const preferenceRef = useRef(preference);
  const resolvedTheme = resolveTheme(preference, systemPrefersDark);

  useEffect(() => {
    preferenceRef.current = preference;
  }, [preference]);

  useEffect(() => {
    applyTheme(preference, { systemPrefersDark });
  }, [preference, systemPrefersDark]);

  useEffect(() => {
    if (preference !== 'system') return;
    return subscribeSystemTheme((prefersDark) => {
      setSystemPrefersDark(prefersDark);
      applyTheme('system', { systemPrefersDark: prefersDark });
    });
  }, [preference]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== THEME_STORAGE_KEY) return;
      const next = normalizeThemePreference(event.newValue);
      const systemDark = getSystemPrefersDark();
      preferenceRef.current = next;
      setSystemPrefersDark(systemDark);
      setPreference(next);
      applyTheme(next, { systemPrefersDark: systemDark });
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const cycleTheme = useCallback(() => {
    const next = nextThemePreference(preferenceRef.current);
    const systemDark = getSystemPrefersDark();
    preferenceRef.current = next;
    setSystemPrefersDark(systemDark);
    setPreference(next);
    applyTheme(next, { systemPrefersDark: systemDark });
    saveThemePreference(next);
  }, []);

  return { preference, resolvedTheme, cycleTheme };
}
