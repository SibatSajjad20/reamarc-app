export interface CompetencyItem {
  key: string;
  label: string;
  criteria?: string;
}

export const SELF_KEYS: CompetencyItem[] = [
  { key: 'quality_of_work', label: 'Quality of work' },
  { key: 'productivity_deadlines', label: 'Productivity and meeting deadlines' },
  { key: 'job_knowledge', label: 'Job knowledge and technical skills' },
  { key: 'communication', label: 'Communication' },
  { key: 'teamwork', label: 'Teamwork and collaboration' },
  { key: 'initiative', label: 'Initiative and problem solving' },
  { key: 'accountability', label: 'Accountability and reliability' },
  { key: 'adaptability', label: 'Adaptability and learning' },
  { key: 'attendance_punctuality', label: 'Attendance and punctuality' },
  { key: 'onsite_remote_coordination', label: 'Onsite / remote coordination' },
];

export const TEAM_KEYS: CompetencyItem[] = [
  { key: 'quality_of_work', label: 'Quality of work', criteria: 'Accuracy, thoroughness, attention to detail, low rework' },
  { key: 'productivity_targets', label: 'Productivity and meeting targets', criteria: 'Output, deadlines, meeting KPIs and targets' },
  { key: 'job_knowledge', label: 'Job knowledge and skills', criteria: 'Technical and role expertise, application of knowledge' },
  { key: 'communication', label: 'Communication', criteria: 'Clarity, responsiveness, reporting, client and internal communication' },
  { key: 'teamwork', label: 'Teamwork and cooperation', criteria: 'Collaboration, support to colleagues, respect for others' },
  { key: 'initiative', label: 'Initiative and problem solving', criteria: 'Ownership, creativity, finding solutions without prompting' },
  { key: 'attendance_punctuality', label: 'Attendance and punctuality', criteria: 'Regularity, timeliness, availability (including remote and hybrid days)' },
  { key: 'professionalism', label: 'Professionalism and conduct', criteria: 'Integrity, behaviour, accountability, adherence to Code of Conduct' },
  { key: 'adaptability', label: 'Adaptability and learning', criteria: 'Openness to feedback, learning new skills and tools, handling change' },
  { key: 'policy_security', label: 'Policy and data security compliance', criteria: 'Compliance with HR, IT security and client confidentiality rules' },
];

export const REVIEW_TYPES = ['Probation', 'Quarterly', 'Mid-year', 'Annual', 'Monthly', 'Weekly'];
export const WORK_LOCATIONS = ['Onsite', 'Remote', 'Hybrid'];
export const GOAL_STATUSES = ['Met', 'Partly met', 'Not met'];
export const EMPLOYMENT_STATUSES = ['Probation', 'Confirmed', 'Contract'];
export const OVERALL_RATINGS = [
  'Outstanding (4.5–5.0)',
  'Exceeds Expectations (3.5–4.4)',
  'Meets Expectations (2.5–3.4)',
  'Needs Improvement (1.5–2.4)',
  'Unsatisfactory (below 1.5)',
];

export const RATING_LABELS: Record<number, string> = {
  1: 'Unsatisfactory',
  2: 'Needs improvement',
  3: 'Meets expectations',
  4: 'Exceeds expectations',
  5: 'Outstanding',
};

export const RATING_SCALE_DETAILS = [
  { score: 5, label: 'Outstanding', desc: 'Consistently exceeds all expectations; a role model whose results have a clear, significant impact.' },
  { score: 4, label: 'Exceeds Expectations', desc: 'Frequently goes beyond requirements and delivers high-quality results with little supervision.' },
  { score: 3, label: 'Meets Expectations', desc: 'Fully meets job requirements and targets in a reliable, consistent way.' },
  { score: 2, label: 'Needs Improvement', desc: 'Meets some requirements only; performance gaps need a development plan and closer follow-up.' },
  { score: 1, label: 'Unsatisfactory', desc: 'Does not meet the basic requirements; immediate and sustained improvement is required.' },
];

export function normalizeGoalStatus(status: unknown): string {
  const raw = String(status || '').trim();
  const s = raw.toLowerCase().replace(/[_-]+/g, ' ');
  if (s === 'met') return 'Met';
  if (s === 'partly met' || s === 'in progress' || s === 'partial') return 'Partly met';
  if (s === 'not met') return 'Not met';
  return GOAL_STATUSES.includes(raw) ? raw : '';
}

export function computeAverageRating(ratings: Record<string, unknown> | undefined, keys: CompetencyItem[]): number | null {
  if (!ratings) return null;
  const nums: number[] = [];
  for (const k of keys) {
    const v = Number(ratings[k.key]);
    if (Number.isFinite(v) && v >= 1 && v <= 5) {
      nums.push(v);
    }
  }
  if (nums.length === 0) return null;
  const avg = nums.reduce((a, b) => a + b, 0) / nums.length;
  return Math.round(avg * 10) / 10;
}

export function overallRatingFromScore(score: number | null): string {
  if (score === null || !Number.isFinite(score)) return '';
  if (score >= 4.5) return OVERALL_RATINGS[0];
  if (score >= 3.5) return OVERALL_RATINGS[1];
  if (score >= 2.5) return OVERALL_RATINGS[2];
  if (score >= 1.5) return OVERALL_RATINGS[3];
  return OVERALL_RATINGS[4];
}
