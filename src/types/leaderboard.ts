export type LeaderboardMetric = 'shift_completion' | 'logged_hours' | 'time_at_work' | 'accuracy';
export type LeaderboardPeriod = 'week' | 'month' | 'custom';

export interface LeaderboardDayBreakdown {
  date: string;
  state: string;
  label: string;
  scheduled?: boolean;
  on_leave?: boolean;
  expected_hours?: number | null;
  logged_hours?: number | null;
  at_work_hours?: number | null;
  capped_logged_hours?: number | null;
  gap_hours?: number | null;
  counts_toward_shift?: boolean;
  counts_toward_accuracy?: boolean;
}

export interface LeaderboardRow {
  user_id: string;
  rank: number;
  name: string;
  avatar_url?: string | null;
  role: string;
  department: string;
  logged_hours: number | null;
  time_at_work: number | null;
  expected_hours?: number | null;
  shift_completion_pct?: number;
  accuracy_pct: number;
  over_logged_hours?: number;
  under_logged_hours?: number | null;
  streak: number;
  trend: number | null;
  missing_checkout_days: number;
  settled_days?: number;
  counted_days?: number;
  pending_days?: number;
  missed_days?: number;
  is_current_user: boolean;
  can_expand?: boolean;
  days?: LeaderboardDayBreakdown[];
}

export interface LeaderboardNoActivityMember {
  user_id: string;
  name: string;
  avatar_url?: string | null;
  role: string;
  department: string;
  pending_days?: number;
  missing_checkout_days?: number;
}

export interface LeaderboardNotEnoughDaysMember {
  user_id: string;
  name: string;
  avatar_url?: string | null;
  role: string;
  department: string;
  settled_days: number;
  min_settled_days: number;
  pending_days: number;
  missing_checkout_days: number;
}

export type LeaderboardMyStatusState =
  | 'ranked'
  | 'not_enough_days'
  | 'no_activity'
  | 'excluded';

export interface LeaderboardMyStatus {
  state: LeaderboardMyStatusState;
  settled_days: number;
  min_settled_days: number;
  pending_days: number;
  missing_checkout_days: number;
}

export interface LeaderboardTopDepartment {
  name: string;
  hours: number;
}

export interface LeaderboardSummary {
  team_total_hours: number;
  team_total_hours_delta: number;
  avg_hours_per_person: number;
  avg_hours_per_person_delta: number;
  top_department: LeaderboardTopDepartment | null;
  total_people: number;
}

export interface LeaderboardMyRank {
  row: LeaderboardRow;
  total_people: number;
  next_rank: number | null;
  next_rank_name: string | null;
  gap_hours: number | null;
  gap_value: number | null;
  progress_pct: number;
  tied_on_metric?: boolean;
}

export interface LeaderboardResponse {
  period: LeaderboardPeriod;
  metric: LeaderboardMetric;
  from_date: string;
  to_date: string;
  prev_from_date: string;
  prev_to_date: string;
  department: string | null;
  departments: string[];
  rows: LeaderboardRow[];
  not_enough_days?: LeaderboardNotEnoughDaysMember[];
  no_activity?: LeaderboardNoActivityMember[];
  summary: LeaderboardSummary;
  me: LeaderboardMyRank | null;
  my_status?: LeaderboardMyStatus | null;
  min_settled_days?: number;
  provisional?: boolean;
  show_raw_hours?: boolean;
}

export interface GetLeaderboardParams {
  period: LeaderboardPeriod;
  from?: string;
  to?: string;
  department?: string;
  metric: LeaderboardMetric;
}
