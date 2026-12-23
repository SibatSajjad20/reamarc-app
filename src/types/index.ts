export type ViewType = 'dashboard' | 'admin' | 'marketing' | 'daily-log' | 'leaderboard' | 'attendance' | 'evaluations' | 'profile' | 'exceptions' | 'active-clients' | 'crm' | 'won-deal-approvals' | 'content-calendar' | 'website-pipeline' | 'tasks' | 'portal' | 'settings' | 'owner' | 'finance';

export type CompanyModulesPayload = string[] | null;

export * from './attendance';
export * from './websiteProject';

export type ThemeMode = 'dark' | 'light';
export type ThemePreference = 'light' | 'dark' | 'system';

export type MarketingPlatform = 'Meta' | 'Google' | 'TikTok' | 'WhatsApp' | 'Other';
export type MarketingStatus = 'Active' | 'Paused' | 'Error' | 'Stopped';

export interface Workspace {
  id: string;
  name: string;
  brandColor: string;
  initials: string;
  logo_url?: string | null;
  status?: 'active' | 'inactive';
  proposal_url?: string;
  proposal_name?: string;
  proposal_size?: number;
  project_cycle?: 'Retainer' | 'One-Time Project';
  priority?: 'High' | 'Medium' | 'Low';
  contract_start_date?: string;
  contract_end_date?: string;
  services?: string[];
  health?: 'Excellent' | 'Good' | 'Moderate' | 'Emergency';
  poc_name?: string;
  poc_email?: string;
  poc_phone?: string;
  billing_name?: string;
  billing_email?: string;
  billing_phone?: string;
  tagline?: string;
  description?: string;
  industry?: string;
  isDefault?: boolean;
  updated_at?: string;
  content_expectations?: ContentExpectations | null;
}

export interface ContentExpectationLine {
  creative_type: string;
  expected?: number | null;
  expected_max?: number | null;
  included?: boolean;
  layout?: string | null;
  skip_months?: string[] | null;
}

export interface ContentExpectations {
  period?: 'month' | string;
  lines: ContentExpectationLine[];
}

import type { AdAccount } from './admin';
export type { AdAccount };

export interface ToastMessage {
  id: string;
  title: string;
  description?: string;
  type: 'success' | 'info' | 'error' | 'warning';
}

export interface MarketingMatrixRow {
  campaign_id: string;
  workspace_id: string;
  workspace_name: string;
  campaign_name: string;
  platform: MarketingPlatform;
  objective: string;
  industry: string;
  budget_set: number;
  status: MarketingStatus;
  metric_id: string;
  date: string;
  ad_spend: number;
  cpl_cpa: number;
  leads_conversions: number;
  impressions: number;
  clicks: number;
  reach: number;
  avg_frequency: number;
  remarks: string;
}
