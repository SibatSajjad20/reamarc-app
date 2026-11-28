export type LeaderboardMetric = 'shift_completion' | 'logged_hours' | 'time_at_work' | 'accuracy';
export type LeaderboardPeriod = 'week' | 'month' | 'custom';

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
  streak: number;
  trend: number;
  missing_checkout_days: number;
  is_current_user: boolean;
}

export interface LeaderboardNoActivityMember {
  user_id: string;
  name: string;
  avatar_url?: string | null;
  role: string;
  department: string;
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
  no_activity?: LeaderboardNoActivityMember[];
  summary: LeaderboardSummary;
  me: LeaderboardMyRank | null;
  show_raw_hours?: boolean;
}

export interface GetLeaderboardParams {
  period: LeaderboardPeriod;
  from?: string;
  to?: string;
  department?: string;
  metric: LeaderboardMetric;
}
