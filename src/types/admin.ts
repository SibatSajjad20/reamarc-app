import type { UserRole } from './auth';

export type EmploymentType = 'probation' | 'contract';

export interface AdminMember {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  phone?: string;
  department?: string;
  departments?: string[];
  primary_department?: string;
  joining_date?: string | null;
  employment_type?: EmploymentType;
  probation_start_date?: string | null;
  probation_end_date?: string | null;
  is_active: boolean;
  deactivation_date?: string | null;
  archived_email?: string | null;
  created_at?: string;
  workspace_ids?: string[];
  avatar_url?: string | null;
  needs_setup?: boolean;
  company_id?: string | null;
  is_super_admin?: boolean;
  login_managed_elsewhere?: boolean;
  can_edit?: boolean;
  can_edit_identity?: boolean;
  can_edit_role?: boolean;
  password_updated?: boolean;
  exclude_from_leaderboard?: boolean;
}

export type AdminUser = AdminMember;

export interface CreateMemberPayload {
  full_name: string;
  email: string;
  role: UserRole;
  phone?: string;
  department?: string;
  departments?: string[];
  primary_department?: string;
  joining_date?: string | null;
  employment_type?: EmploymentType;
  probation_start_date?: string | null;
  probation_end_date?: string | null;
  temporary_password?: string;
  send_invite_email?: boolean;
  is_active?: boolean;
  workspace_ids?: string[];
  reused_email_action?: 'archive_and_create' | 'reactivate';
}

export type AdminCreateUserPayload = CreateMemberPayload;

export interface UpdateMemberPayload {
  full_name?: string;
  email?: string;
  phone?: string;
  password?: string;
  role?: UserRole;
  department?: string;
  departments?: string[];
  primary_department?: string;
  joining_date?: string | null;
  employment_type?: EmploymentType;
  probation_start_date?: string | null;
  probation_end_date?: string | null;
  is_active?: boolean;
  deactivation_date?: string | null;
  workspace_ids?: string[];
  exclude_from_leaderboard?: boolean;
}

export type AdminUpdateUserPayload = UpdateMemberPayload;

export interface MemberActivity {
  user_id: string;
  full_name: string;
  email: string;
  phone?: string;
  department?: string;
  role: string;
  last_logged_date?: string | null;
  logged_today: boolean;
  days_missed: number;
  days_due?: number | null;
  days_on_leave?: number | null;
  missing_dates: string[];
  is_active?: boolean;
  deactivation_date?: string | null;
}

export interface ReminderResponse {
  success: boolean;
  message: string;
  user_id: string;
  channel: string;
  email_sent?: boolean | null;
  in_app_sent?: boolean | null;
}

export interface SendReminderPayload {
  channel: 'email' | 'in_app' | 'all';
  custom_message?: string;
}

export interface AdAccount {
  id: string;
  name: string;
  platform: string;
  account_id: string;
  pixel_id?: string;
  workspace_id?: string;
  workspace_name?: string;
  brandColor?: string;
  initials?: string;
  industry?: string;
  currency?: string;
  status?: 'active' | 'inactive' | 'paused';
  created_at?: string;
  updated_at?: string;
}

export interface CreateAdAccountPayload {
  name: string;
  platform: string;
  account_id: string;
  pixel_id?: string;
  workspace_id?: string;
  currency?: string;
  access_token?: string;
  refresh_token?: string;
  developer_token?: string;
  client_id?: string;
  client_secret?: string;
}

export interface UpdateAdAccountPayload {
  name?: string;
  platform?: string;
  account_id?: string;
  pixel_id?: string;
  workspace_id?: string;
  currency?: string;
  access_token?: string;
  refresh_token?: string;
  developer_token?: string;
  client_id?: string;
  client_secret?: string;
}

export interface CreateWorkspacePayload {
  name: string;
  brand_color?: string;
  status?: 'active' | 'inactive';
  initials?: string;
  proposal_url?: string | null;
  proposal_name?: string | null;
  proposal_size?: number | null;
  project_cycle?: 'Retainer' | 'One-Time Project';
  priority?: 'High' | 'Medium' | 'Low';
  contract_start_date?: string | null;
  contract_end_date?: string | null;
  services?: string[];
  health?: 'Excellent' | 'Good' | 'Moderate' | 'Emergency';
  poc_name?: string | null;
  poc_email?: string | null;
  poc_phone?: string | null;
  billing_name?: string | null;
  billing_email?: string | null;
  billing_phone?: string | null;
  is_default?: boolean;
}

export interface UpdateWorkspacePayload {
  name?: string;
  brand_color?: string;
  status?: 'active' | 'inactive';
  initials?: string;
  proposal_url?: string | null;
  proposal_name?: string | null;
  proposal_size?: number | null;
  project_cycle?: 'Retainer' | 'One-Time Project';
  priority?: 'High' | 'Medium' | 'Low';
  contract_start_date?: string | null;
  contract_end_date?: string | null;
  services?: string[];
  health?: 'Excellent' | 'Good' | 'Moderate' | 'Emergency';
  poc_name?: string | null;
  poc_email?: string | null;
  poc_phone?: string | null;
  billing_name?: string | null;
  billing_email?: string | null;
  billing_phone?: string | null;
  is_default?: boolean;
}

export type AdminCreateWorkspacePayload = CreateWorkspacePayload;
export type AdminUpdateWorkspacePayload = UpdateWorkspacePayload;

export type AdminSectionType = 'directory' | 'compliance' | 'workspaces' | 'companies';
