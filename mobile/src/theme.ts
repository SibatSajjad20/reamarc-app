import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  Appearance,
  StyleSheet,
  useColorScheme,
  type ImageStyle,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import * as SecureStore from 'expo-secure-store';
import Constants from 'expo-constants';
import {
  darkTokens,
  lightTokens,
  palette,
  radii,
  spacing,
  type ThemeMode,
  type ThemeTokens,
} from './theme/tokens';

export { darkTokens, lightTokens, palette, radii, spacing, type ThemeMode, type ThemeTokens };

export interface ThemeContextValue {
  theme: ThemeTokens;
  mode: ThemeMode;
  isDark: boolean;
  hydrated: boolean;
  setMode: (mode: ThemeMode) => void;
}

const THEME_STORAGE_KEY = 'oneworklane_theme_mode_v2';

const ThemeContext = createContext<ThemeContextValue>({
  theme: lightTokens,
  mode: 'light',
  isDark: false,
  hydrated: false,
  setMode: () => {},
});

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const systemScheme = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode>('light');
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    let alive = true;
    SecureStore.getItemAsync(THEME_STORAGE_KEY)
      .then((saved) => {
        if (!alive) return;
        if (saved === 'light' || saved === 'dark' || saved === 'system') {
          setModeState(saved as ThemeMode);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setHydrated(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const setMode = useCallback((newMode: ThemeMode) => {
    setModeState(newMode);
    SecureStore.setItemAsync(THEME_STORAGE_KEY, newMode).catch(() => {});
  }, []);

  const isDark = mode === 'dark' ? true : mode === 'light' ? false : systemScheme === 'dark';
  const theme = isDark ? darkTokens : lightTokens;

  // Keep native OS surfaces (alerts, keyboards, DateTimePicker, system chrome) synced immediately
  useEffect(() => {
    if (!hydrated) return;
    try {
      if (typeof Appearance.setColorScheme === 'function') {
        Appearance.setColorScheme(mode === 'system' ? 'unspecified' : mode);
      }
    } catch {
      /* ignore on platforms/runtimes where setColorScheme is unavailable */
    }
  }, [mode, hydrated]);

  const value = useMemo<ThemeContextValue>(
    () => ({ theme, mode, isDark, hydrated, setMode }),
    [theme, mode, isDark, hydrated, setMode],
  );

  return React.createElement(ThemeContext.Provider, { value }, children);
};

export function useTheme(): ThemeTokens {
  const ctx = useContext(ThemeContext);
  return ctx?.theme || lightTokens;
}

export function useThemeMode(): ThemeContextValue {
  return useContext(ThemeContext);
}

export type ThemedNamedStyles<T> = { [P in keyof T]: ViewStyle | TextStyle | ImageStyle };

/**
 * Reactive themed StyleSheet hook.
 * Re-creates styles immediately when switching between Light and Dark mode,
 * with zero app restart required.
 */
export function useThemedStyles<T extends ThemedNamedStyles<T>>(
  factory: (theme: ThemeTokens) => T,
): T {
  const theme = useTheme();
  return useMemo(() => StyleSheet.create(factory(theme)), [theme, factory]);
}

function expoLanHostname(): string | null {
  const candidates = [
    Constants.expoConfig?.hostUri,
    Constants.expoGoConfig?.debuggerHost,
    (Constants.manifest2 as { extra?: { expoGo?: { debuggerHost?: string } } } | null)?.extra?.expoGo
      ?.debuggerHost,
  ];
  for (const c of candidates) {
    if (!c || typeof c !== 'string') continue;
    const host = c
      .replace(/^https?:\/\//i, '')
      .split('/')[0]
      ?.split(':')[0];
    if (host && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) && !host.startsWith('127.')) {
      return host;
    }
  }
  return null;
}

/** Physical phones cannot use localhost; keep the API host in sync with Expo Metro. */
function resolveApiUrl(): string {
  const envUrl = process.env.EXPO_PUBLIC_API_URL?.replace(/\/$/, '');
  const lan = expoLanHostname();

  if (envUrl) {
    let resolved = envUrl;
    if (lan && /localhost|127\.0\.0\.1/i.test(envUrl)) {
      resolved = envUrl.replace(/localhost|127\.0\.0\.1/i, lan);
    }
    return resolved;
  }

  return 'https://api.oneworklane.com/api/v1';
}

export const API_URL = resolveApiUrl();
