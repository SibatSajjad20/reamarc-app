export const COMPANY_MODULE_KEYS = [
  'dashboard',
  'sales',
  'active_clients',
  'content_calendar',
  'website',
  'ads',
  'attendance',
  'daily_log',
  'leaderboard',
  'finance',
  'tasks',
  'evaluations',
] as const;

export type CompanyModuleKey = (typeof COMPANY_MODULE_KEYS)[number];

export const COMPANY_MODULE_LABELS: Record<CompanyModuleKey, string> = {
  dashboard: 'Dashboard',
  sales: 'Sales pipeline',
  active_clients: 'Active clients',
  content_calendar: 'Content calendar',
  website: 'Website pipeline',
  ads: 'Performance marketing',
  attendance: 'Attendance',
  daily_log: 'Daily log',
  leaderboard: 'Leaderboard',
  finance: 'Accounts',
  tasks: 'Tasks',
  evaluations: 'Evaluations',
};

export const DEFAULT_OFF_MODULES: ReadonlySet<string> = new Set(['leaderboard']);

export const DEFAULT_ENABLED_MODULE_KEYS: readonly CompanyModuleKey[] = COMPANY_MODULE_KEYS.filter(
  (k) => !DEFAULT_OFF_MODULES.has(k),
);

type ModuleUser = {
  company_modules?: string[] | null;
} | null | undefined;

export function isCompanyModuleEnabled(user: ModuleUser, key: CompanyModuleKey | string): boolean {
  const mods = user?.company_modules;
  if (mods == null) return !DEFAULT_OFF_MODULES.has(key);
  return mods.includes(key);
}

export function showWonDealClientWorkspaceCta(user: ModuleUser): boolean {
  return isCompanyModuleEnabled(user, 'sales') && isCompanyModuleEnabled(user, 'active_clients');
}

export function canLoadCompanyWorkspaces(user: ModuleUser): boolean {
  return (
    isCompanyModuleEnabled(user, 'active_clients') ||
    isCompanyModuleEnabled(user, 'content_calendar') ||
    isCompanyModuleEnabled(user, 'website') ||
    isCompanyModuleEnabled(user, 'ads')
  );
}
