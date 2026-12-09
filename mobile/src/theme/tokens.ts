/** Raw color palette */
export const palette = {
  black: '#000000',
  white: '#FFFFFF',
  zinc: {
    50: '#FAFAFA',
    100: '#F4F4F5',
    200: '#E4E4E7',
    300: '#D4D4D8',
    400: '#A1A1AA',
    500: '#71717A',
    600: '#52525B',
    700: '#3F3F46',
    800: '#27272A',
    900: '#18181B',
    950: '#09090B',
  },
  brand: {
    50: '#EEF2FF',
    100: '#E0E7FF',
    200: '#C7D2FE',
    300: '#A5B4FC',
    400: '#818CF8',
    500: '#6366F1',
    600: '#4F46E5',
    700: '#4338CA',
    800: '#3730A3',
    900: '#312E81',
  },
  emerald: {
    50: '#ECFDF5',
    100: '#D1FAE5',
    400: '#34D399',
    500: '#10B981',
    600: '#059669',
    700: '#047857',
  },
  amber: {
    50: '#FFFBEB',
    100: '#FEF3C7',
    400: '#FBBF24',
    500: '#F59E0B',
    600: '#D97706',
    700: '#B45309',
  },
  rose: {
    50: '#FFF1F2',
    100: '#FFE4E6',
    400: '#FB7185',
    500: '#F43F5E',
    600: '#E11D48',
    700: '#BE123C',
  },
  blue: {
    50: '#EFF6FF',
    100: '#DBEAFE',
    400: '#60A5FA',
    500: '#3B82F6',
    600: '#2563EB',
    700: '#1D4ED8',
  },
  violet: {
    50: '#F5F3FF',
    100: '#EDE9FE',
    400: '#A78BFA',
    500: '#8B5CF6',
    600: '#7C3AED',
    700: '#6D28D9',
  },
};

/** Consistent Light Theme Tokens */
export const lightTokens = {
  isDark: false,
  // 4-tier surface elevation ladder
  bg: '#F4F5FB',
  bgSubtle: '#EEF0F7',
  surfaceSunken: '#EEF0F7',
  surface: '#FFFFFF',
  card: '#FFFFFF',
  surfaceElevated: '#FFFFFF',
  cardHover: '#F4F5F9',
  inputBg: '#FFFFFF',
  // Borders
  border: '#E6E8F0',
  borderSubtle: '#F0F1F7',
  borderStrong: '#D4D8E5',
  // Typography
  text: '#111827',
  textMuted: '#64748B',
  textSubtle: '#94A3B8',
  slate: '#3F3F46',
  // Brand & interactive accents
  primary: '#4F46E5',
  primarySolid: '#4F46E5',
  primaryLight: '#EEF2FF',
  primaryDark: '#3730A3',
  onPrimary: '#FFFFFF',
  indigoBg: '#EEF2FF',
  indigoBorder: '#C7D2FE',
  indigoText: '#3730A3',
  // Hero attendance card
  heroBg: '#5B5CE6',
  heroBorder: 'rgba(255, 255, 255, 0.14)',
  heroTrack: 'rgba(255, 255, 255, 0.24)',
  heroFill: '#FFFFFF',
  heroText: '#FFFFFF',
  heroMuted: 'rgba(255, 255, 255, 0.80)',
  // Semantic: Emerald (success)
  emerald: '#059669',
  emeraldSolid: '#059669',
  emeraldLight: '#ECFDF5',
  emeraldBg: '#ECFDF5',
  emeraldBorder: '#A7F3D0',
  emeraldText: '#065F46',
  // Semantic: Amber (warning)
  amber: '#D97706',
  amberSolid: '#D97706',
  amberLight: '#FFFBEB',
  amberBg: '#FFFBEB',
  amberBorder: '#FDE68A',
  amberText: '#92400E',
  // Semantic: Rose (danger)
  rose: '#E11D48',
  roseSolid: '#E11D48',
  roseLight: '#FFF1F2',
  roseBg: '#FFF1F2',
  roseBorder: '#FECDD3',
  roseText: '#9F1239',
  // Semantic: Info (blue)
  info: '#2563EB',
  infoSolid: '#2563EB',
  infoBg: '#EFF6FF',
  infoBorder: '#BFDBFE',
  infoText: '#1E40AF',
  // Semantic: Violet (purple)
  violet: '#7C3AED',
  violetSolid: '#7C3AED',
  violetBg: '#F5F3FF',
  violetBorder: '#DDD6FE',
  violetText: '#5B21B6',
  // Neutral pills / wells
  neutralBg: '#F4F4F5',
  neutralBorder: '#E4E4E7',
  // Chrome & feedback
  skeleton: '#E4E4E7',
  overlay: 'rgba(15, 23, 42, 0.48)',
  ripple: 'rgba(0, 0, 0, 0.05)',
  tabBarBg: '#FFFFFF',
  tabBarBorder: '#E6E8F0',
  shadowColor: '#0F172A',
};

/** Premium OLED-friendly Dark Theme Tokens */
export const darkTokens: typeof lightTokens = {
  isDark: true,
  // 4-tier surface elevation ladder (obsidian-slate prevents pure-black halation)
  bg: '#090B10',
  bgSubtle: '#10131C',
  surfaceSunken: '#10131C',
  surface: '#151924',
  card: '#151924',
  surfaceElevated: '#1C2130',
  cardHover: '#23293B',
  inputBg: '#10131C',
  // Translucent hairline borders for crisp OLED layering
  border: 'rgba(255, 255, 255, 0.08)',
  borderSubtle: 'rgba(255, 255, 255, 0.05)',
  borderStrong: 'rgba(255, 255, 255, 0.14)',
  // High-readability typography
  text: '#F4F6FB',
  textMuted: '#98A2B8',
  textSubtle: '#667085',
  slate: '#CBD5E1',
  // Brand accents: luminous text/icon accent vs WCAG AA filled CTA (>=4.6:1 with #FFF)
  primary: '#93A3FF',
  primarySolid: '#5B5CE6',
  primaryLight: 'rgba(99, 102, 241, 0.16)',
  primaryDark: '#4F46E5',
  onPrimary: '#FFFFFF',
  indigoBg: 'rgba(99, 102, 241, 0.15)',
  indigoBorder: 'rgba(129, 140, 248, 0.30)',
  indigoText: '#C7D2FE',
  // Hero attendance card (deep luminous indigo instead of glaring neon purple)
  heroBg: '#1D2047',
  heroBorder: 'rgba(129, 140, 248, 0.30)',
  heroTrack: 'rgba(148, 163, 184, 0.22)',
  heroFill: '#818CF8',
  heroText: '#F8FAFC',
  heroMuted: 'rgba(226, 232, 240, 0.78)',
  // Semantic: Emerald (success)
  emerald: '#34D399',
  emeraldSolid: '#059669',
  emeraldLight: 'rgba(16, 185, 129, 0.15)',
  emeraldBg: 'rgba(16, 185, 129, 0.14)',
  emeraldBorder: 'rgba(52, 211, 153, 0.28)',
  emeraldText: '#6EE7B7',
  // Semantic: Amber (warning)
  amber: '#FBBF24',
  amberSolid: '#D97706',
  amberLight: 'rgba(245, 158, 11, 0.15)',
  amberBg: 'rgba(245, 158, 11, 0.14)',
  amberBorder: 'rgba(251, 191, 36, 0.28)',
  amberText: '#FCD34D',
  // Semantic: Rose (danger)
  rose: '#FB7185',
  roseSolid: '#E11D48',
  roseLight: 'rgba(244, 63, 94, 0.15)',
  roseBg: 'rgba(244, 63, 94, 0.14)',
  roseBorder: 'rgba(251, 113, 133, 0.28)',
  roseText: '#FDA4AF',
  // Semantic: Info (blue)
  info: '#60A5FA',
  infoSolid: '#2563EB',
  infoBg: 'rgba(59, 130, 246, 0.15)',
  infoBorder: 'rgba(96, 165, 250, 0.28)',
  infoText: '#93C5FD',
  // Semantic: Violet (purple)
  violet: '#A78BFA',
  violetSolid: '#7C3AED',
  violetBg: 'rgba(139, 92, 246, 0.16)',
  violetBorder: 'rgba(167, 139, 250, 0.30)',
  violetText: '#C4B5FD',
  // Neutral pills / wells
  neutralBg: '#1E2433',
  neutralBorder: 'rgba(255, 255, 255, 0.10)',
  // Chrome & feedback
  skeleton: '#1F2536',
  overlay: 'rgba(0, 0, 0, 0.72)',
  ripple: 'rgba(255, 255, 255, 0.08)',
  tabBarBg: '#141824',
  tabBarBorder: 'rgba(255, 255, 255, 0.10)',
  shadowColor: '#000000',
};

export type ThemeTokens = typeof lightTokens;

/** Radii tokens matching modern design standards */
export const radii = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  '2xl': 24,
  full: 9999,
};

/** Spacing scale */
export const spacing = {
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  8: 32,
  10: 40,
  12: 48,
};

export type ThemeMode = 'light' | 'dark' | 'system';
