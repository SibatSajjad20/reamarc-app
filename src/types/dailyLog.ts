export type TaskTypeOption = 'Scheduled Task' | 'Runtime Task';
export type TaskStatusOption = 'Completed' | 'Incomplete' | 'Blocker';

export interface DailyLogColumn {
  key: string;
  label: string;
  type: 'text' | 'select' | 'date' | 'number';
  options?: string[];
  editable?: boolean;
  width?: string;
}

export interface DailyLogEntry {
  id: string;
  workspace_id: string;
  user_id?: string;
  version: number;
  date: string;
  resource_name: string;
  role: string;
  department?: string;
  client_project: string;
  task_description: string;
  task_type: TaskTypeOption | string;
  task_status: TaskStatusOption | string;
  revisions_done: string;
  deliverables: string;
  hours_utilized: number | string;
  remarks?: string;
  start_time?: string | null;
  end_time?: string | null;
  estimated_hours?: number | null;
  variance_reason?: string | null;
  task_id?: string | null;
  task_serial?: string | null;
  sync_task_status?: string | null;
  month_sheet: string;
  custom_fields?: Record<string, any>;
  created_at?: string;
  updated_at?: string;
}

export interface CreateDailyLogEntryPayload {
  date: string;
  resource_name?: string;
  role?: string;
  department?: string;
  client_project?: string;
  task_description?: string;
  task_type?: string;
  task_status?: string;
  revisions_done?: string;
  deliverables?: string;
  hours_utilized?: number | string;
  remarks?: string;
  start_time?: string | null;
  end_time?: string | null;
  estimated_hours?: number | null;
  variance_reason?: string | null;
  task_id?: string | null;
  task_serial?: string | null;
  sync_task_status?: string | null;
  month_sheet?: string;
  custom_fields?: Record<string, any>;
}

export interface UpdateDailyLogEntryPayload {
  version?: number;
  date?: string;
  resource_name?: string;
  role?: string;
  department?: string;
  client_project?: string;
  task_description?: string;
  task_type?: string;
  task_status?: string;
  revisions_done?: string;
  deliverables?: string;
  hours_utilized?: number | string;
  remarks?: string;
  start_time?: string | null;
  end_time?: string | null;
  estimated_hours?: number | null;
  variance_reason?: string | null;
  task_id?: string | null;
  task_serial?: string | null;
  sync_task_status?: string | null;
  month_sheet?: string;
  custom_fields?: Record<string, any>;
}

export interface GetDailyLogEntriesParams {
  month_sheet?: string;
  start_date?: string;
  end_date?: string;
  department?: string;
  user_id?: string;
  resource_name?: string;
  client_project?: string;
  task_status?: string;
  task_type?: string;
  limit?: number;
  skip?: number;
}

export interface UserLogActivity {
  user_id: string;
  full_name: string;
  last_logged_date?: string | null;
  logged_today: boolean;
  missing_dates: string[];
}

export interface DayTargetFollowUp {
  date: string;
  id?: string;
  action_type?: string;
  action_status?: string;
  action_by_name?: string;
  member_reason?: string;
  logged_hours?: number;
  worked_hours?: number;
  signed_gap_hours?: number;
  is_missing_log?: boolean;
  can_send_reason?: boolean;
  message: string;
}

export interface DayTarget {
  date: string;
  expected_hours: number;
  worked_hours?: number;
  logged_hours: number;
  remaining_hours: number;
  has_checkin?: boolean;
  has_checkout?: boolean;
  compare_ready?: boolean;
  /** HH:MM punch-in when present */
  check_in?: string | null;
  /** HH:MM punch-out when present */
  check_out?: string | null;
  /**
   * Hours already spent at work for the tracker banner.
   * Live net work hours while still checked in (break excluded, early punch clipped);
   * settled work_hours after checkout; expected_hours for WFH with no punch.
   */
  time_at_work_hours?: number;
  pending_overtime_minutes?: number;
  overtime_status?: string;
  shift_name?: string;
  shift_start?: string;
  shift_end?: string;
  break_duration_minutes?: number;
  break_start_time?: string | null;
  break_end_time?: string | null;
  is_night_shift?: boolean;
  count_from_actual_check_in?: boolean;
  is_full_leave: boolean;
  is_wfh: boolean;
  status: 'green' | 'amber' | 'red' | string;
  pending_action?: string | null;
  pending_message?: string | null;
  has_pending_correction?: boolean;
  follow_ups?: DayTargetFollowUp[];
}

export interface LogExceptionItem {
  id: string;
  user_id: string;
  date: string;
  full_name: string;
  department?: string;
  role: string;
  exception_type: string;
  message: string;
  hours: number;
  severity: string;
  required_action: string;
  status: string;
  action_status: string;
  action_type?: string | null;
  action_by_name?: string | null;
  action_by_role?: string | null;
  expected_hours: number;
  logged_hours: number;
  worked_hours?: number;
  gap_hours?: number;
  signed_gap_hours?: number;
  has_checkin?: boolean;
  has_checkout?: boolean;
  task_count?: number;
  is_missing_log: boolean;
  escalated?: boolean;
  employee_notified?: boolean;
  member_reason?: string | null;
  previously_accepted_signed_gap_hours?: number | null;
  reopen_note?: string | null;
  compare_ready?: boolean;
}

export interface SnapshotHighlight {
  label: string;
  value: string;
  user_name?: string | null;
}

export interface SnapshotPerson {
  user_id: string;
  full_name: string;
  department?: string | null;
  role: string;
  logged: boolean;
  worked_hours: number;
  logged_hours: number;
  gap_hours: number;
  signed_gap_hours?: number;
  has_open_request: boolean;
  has_checkin?: boolean;
  has_checkout?: boolean;
  due?: boolean;
  is_full_leave?: boolean;
}

export interface SnapshotDepartment {
  name: string;
  total: number;
  logged: number;
  missing: number;
  worked_hours: number;
  logged_hours: number;
}

export interface OperatingSnapshot {
  date: string;
  range?: string;
  start_date?: string;
  end_date?: string;
  employees_expected: number;
  logs_submitted: number;
  compliance_pct: number;
  expected_hours: number;
  logged_hours: number;
  worked_hours?: number;
  unallocated_hours: number;
  tasks_completed: number;
  estimate_variance_hours: number;
  rework_hours: number;
  exception_count: number;
  summary?: string;
  missed_workdays?: number;
  highlights: SnapshotHighlight[];
  hr_exceptions: LogExceptionItem[];
  top_exceptions: LogExceptionItem[];
  departments?: SnapshotDepartment[];
  people?: SnapshotPerson[];
  open_request_user_ids?: string[];
}

export interface SubmissionWindowResponse {
  is_valid: boolean;
  is_open: boolean;
  is_not_started?: boolean;
  is_expired?: boolean;
  is_off_day?: boolean;
  off_day_label?: string;
  window_start?: string;
  window_end?: string;
  window_end_formatted?: string;
  error?: string | null;
}

export interface DailyTaskItem {
  id?: string;
  task_description: string;
  client_project?: string | null;
  task_type?: string | null;
  task_status?: string | null;
  hours_utilized: number;
  progress_percentage?: number | null;
  blockers?: string | null;
}

export interface DayComplianceDetail {
  date: string;
  day_name: string;
  is_workday: boolean;
  is_off_day: boolean;
  off_day_label?: string | null;
  is_leave: boolean;
  status: 'submitted' | 'missing' | 'in_shift' | 'not_started' | 'on_leave';
  check_in?: string | null;
  check_out?: string | null;
  worked_hours: number;
  logged_hours: number;
  gap_hours: number;
  signed_gap_hours: number;
  due: boolean;
  tasks: DailyTaskItem[];
  member_reason?: string | null;
  action_status?: string | null;
  action_type?: string | null;
  is_live?: boolean;
}

export interface EmployeeComplianceDetailResponse {
  user_id: string;
  full_name: string;
  email?: string | null;
  department?: string | null;
  role: string;
  start_date: string;
  end_date: string;
  total_worked_hours: number;
  total_logged_hours: number;
  total_signed_gap_hours: number;
  days_expected: number;
  days_logged: number;
  days_missing: number;
  days: DayComplianceDetail[];
}

export interface TeamHoursDay {
  date: string;
  logged_hours: number;
  worked_hours: number;
  is_off: boolean;
}

export interface TeamHoursMember {
  user_id: string;
  full_name: string;
  department: string;
  days: TeamHoursDay[];
  logged_total: number;
  worked_total: number;
  gap: number;
}

export interface TeamHoursResponse {
  members: TeamHoursMember[];
}




