import React, { useEffect, useState, useMemo } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  Minus,
  Download,
  Mail,
  Info,
  Calendar as CalendarIcon,
  ChevronDown,
  ChevronUp,
  Trophy,
  Crown,
  Flame,
  Clock,
  BarChart3,
  TrendingUp,
  AlertTriangle,
  ChevronsUpDown,
} from 'lucide-react';
import type {
  EmployeeDetailResponse,
  LeaderboardMetricRank,
  LogVarianceDay,
} from '../../../types/logVariance';
import { logVarianceService } from '../../../services/logVarianceService';
import {
  formatMinutes,
  formatSignedMinutes,
  formatPercentage,
  getCoverageTone,
  getVarianceTone,
  getToneTextClass,
  pktTodayIso,
} from '../../../utils/logVarianceFormat';
import { Badge } from '../../ui/badge';
import { Button } from '../../ui/button';
import { StatusPill } from '../../ui/StatusPill';
import { Callout } from '../../ui/Callout';
import { Avatar } from '../../ui/Avatar';
import { DrawerSkeleton } from '../../ui/Skeletons';
import { ErrorState } from '../../ui/ErrorState';
import { cn } from '../../../lib/utils';
import { getRoleDisplayName } from '../../../lib/roleLabel';
import { useToast } from '../../../context/ToastContext';

export interface EmployeeCompliancePageProps {
  onBack: () => void;
  member: {
    user_id: string;
    full_name?: string;
    name?: string;
    email?: string;
    department?: string | null;
    role?: string;
    avatar?: string | null;
  };
  startDate: string;
  endDate: string;
  rangeLabel?: string;
  onSendReminder?: (
    userId: string,
    channel: 'email' | 'in_app' | 'all',
    customMessage?: string
  ) => Promise<void>;
  isSendingReminder?: boolean;
  canRemind?: boolean;
}

const formatDisplayDate = (isoStr: string): string => {
  if (!isoStr) return '';
  const [y, m, d] = isoStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  return dt.toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
};

const formatChartShortDate = (isoStr: string): { dow: string; dm: string } => {
  if (!isoStr) return { dow: '', dm: '' };
  const [y, m, d] = isoStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const dow = dt.toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short' });
  const dm = dt.toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });
  return { dow, dm };
};

function formatOrdinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  const mod10 = n % 10;
  if (mod10 === 1) return `${n}st`;
  if (mod10 === 2) return `${n}nd`;
  if (mod10 === 3) return `${n}rd`;
  return `${n}th`;
}

function formatHoursDecimalToHm(hours: number | null | undefined): string {
  if (hours == null || Number.isNaN(hours)) return '—';
  return formatMinutes(Math.round(hours * 60));
}

function getRankBadgeClasses(rank: number | null): string {
  if (rank === 1) {
    return 'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-500/20 dark:text-amber-200 dark:border-amber-400/40';
  }
  if (rank === 2) {
    return 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-500/25 dark:text-slate-200 dark:border-slate-400/45';
  }
  if (rank === 3) {
    return 'bg-orange-100 text-amber-900 border-orange-300 dark:bg-orange-500/20 dark:text-orange-200 dark:border-orange-400/40';
  }
  return 'bg-subtle text-fg-2 border-border';
}

function TrendPill({ trend }: { trend: number }) {
  if (trend > 0) {
    return (
      <span className="inline-flex items-center gap-0.5 text-[11px] font-medium font-numeric tabular-nums text-success-fg">
        <ArrowUp size={11} aria-hidden="true" />
        +{trend}
      </span>
    );
  }
  if (trend < 0) {
    return (
      <span className="inline-flex items-center gap-0.5 text-[11px] font-medium font-numeric tabular-nums text-danger-fg">
        <ArrowDown size={11} aria-hidden="true" />
        {trend}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-fg-muted">
      <Minus size={11} aria-hidden="true" />
      0
    </span>
  );
}

interface LeaderboardRankCardProps {
  testId: string;
  label: string;
  subtitle: string;
  metric: LeaderboardMetricRank;
  formattedValue: string;
  overLoggedHours?: number;
}

const LeaderboardRankCard: React.FC<LeaderboardRankCardProps> = ({
  testId,
  label,
  subtitle,
  metric,
  formattedValue,
  overLoggedHours = 0,
}) => {
  const ranked = metric.available && metric.rank != null;
  const isFirst = metric.rank === 1;

  return (
    <div
      data-testid={testId}
      className="p-3.5 rounded-lg bg-canvas border border-border flex flex-col justify-between gap-2 min-w-0"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-fg truncate">{label}</div>
          <div className="text-[11px] text-fg-muted truncate">{subtitle}</div>
        </div>
        {ranked ? (
          <span
            className={cn(
              'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold font-numeric tabular-nums border shrink-0',
              getRankBadgeClasses(metric.rank)
            )}
          >
            {isFirst && <Crown size={11} className="text-amber-600 dark:text-amber-300" aria-hidden="true" />}
            {metric.rank != null && metric.rank <= 3 ? formatOrdinal(metric.rank) : `#${metric.rank}`}
          </span>
        ) : (
          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-subtle text-fg-muted border border-border shrink-0">
            {metric.available ? 'Unranked' : 'Restricted'}
          </span>
        )}
      </div>

      <div className="flex items-baseline justify-between gap-2">
        {overLoggedHours > 0 ? (
          <span className="inline-flex items-center gap-1 text-sm font-semibold font-numeric tabular-nums text-warning-fg">
            <AlertTriangle size={13} aria-hidden="true" />
            Over +{overLoggedHours.toFixed(1)}h
          </span>
        ) : (
          <span className="text-lg font-bold font-numeric tabular-nums text-fg">
            {formattedValue}
          </span>
        )}
        <div className="flex items-center gap-2 text-[11px] text-fg-muted">
          {ranked && metric.total_people > 0 && (
            <span className="font-numeric tabular-nums">of {metric.total_people}</span>
          )}
          {ranked && <TrendPill trend={metric.trend} />}
        </div>
      </div>
    </div>
  );
};

// ──────────────────────────────────────────────────────────────────────────
// Interactive Daily Hours Chart (Worked vs Logged)
// ──────────────────────────────────────────────────────────────────────────

interface DailyHoursChartProps {
  days: LogVarianceDay[];
}

const DailyHoursChart: React.FC<DailyHoursChartProps> = ({ days }) => {
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);

  const maxMinutes = useMemo(() => {
    const peak = Math.max(
      480,
      ...days.map((d) => Math.max(d.worked || 0, d.logged || 0, d.expected || 0))
    );
    const peakHours = Math.ceil(peak / 60 / 2) * 2;
    return Math.max(8, peakHours) * 60;
  }, [days]);

  const yTicksHours = useMemo(() => {
    const maxH = Math.round(maxMinutes / 60);
    const step = maxH > 12 ? 4 : 2;
    const ticks: number[] = [];
    for (let h = maxH; h >= 0; h -= step) {
      ticks.push(h);
    }
    if (ticks[ticks.length - 1] !== 0) ticks.push(0);
    return ticks;
  }, [maxMinutes]);

  const hoveredDay = useMemo(
    () => (hoveredDate ? days.find((d) => d.date === hoveredDate) ?? null : null),
    [days, hoveredDate]
  );

  const avgExpectedMinutes = useMemo(() => {
    const withExp = days.filter((d) => d.expected > 0);
    if (withExp.length === 0) return 0;
    return Math.round(withExp.reduce((s, d) => s + d.expected, 0) / withExp.length);
  }, [days]);

  const targetLinePct = avgExpectedMinutes > 0 ? Math.min(100, (avgExpectedMinutes / maxMinutes) * 100) : 0;

  return (
    <div
      data-testid="daily-hours-chart"
      className="bg-surface border border-border rounded-xl shadow-xs p-4 flex flex-col justify-between min-w-0"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-border">
        <div>
          <div className="flex items-center gap-1.5">
            <BarChart3 size={15} className="text-accent-text" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-fg">Daily worked vs logged</h3>
          </div>
          <p className="text-xs text-fg-muted mt-0.5 min-h-[16px]">
            {hoveredDay ? (
              <span className="text-fg font-medium font-numeric tabular-nums">
                {formatDisplayDate(hoveredDay.date)} · Worked{' '}
                {hoveredDay.compare_ready || hoveredDay.status === 'live'
                  ? formatMinutes(hoveredDay.worked)
                  : '—'}{' '}
                · Logged {formatMinutes(hoveredDay.logged)}
                {hoveredDay.compare_ready && (
                  <>
                    {' '}
                    ·{' '}
                    <span className={getToneTextClass(hoveredDay.tone)}>
                      {formatSignedMinutes(hoveredDay.variance)}
                    </span>
                  </>
                )}
              </span>
            ) : (
              'Hover a day to inspect exact hours worked and logged'
            )}
          </p>
        </div>

        <div className="flex items-center gap-3 text-[11px] text-fg-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-accent/25 border border-accent/50 shrink-0" />
            Worked
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-accent shrink-0" />
            Logged
          </span>
        </div>
      </div>

      {days.length === 0 ? (
        <div className="h-48 flex items-center justify-center text-xs text-fg-muted">
          No daily attendance records in this range.
        </div>
      ) : (
        <div className="pt-4 pb-1 overflow-x-auto custom-scrollbar">
          <div
            className="relative h-52 flex items-end"
            style={{ minWidth: `${Math.max(days.length * 46, 280)}px` }}
          >
            {/* Horizontal gridlines */}
            <div className="absolute inset-0 bottom-10 flex flex-col justify-between pointer-events-none">
              {yTicksHours.map((h) => (
                <div key={h} className="flex items-center w-full">
                  <span className="w-7 text-right pr-2 text-[10px] font-numeric tabular-nums text-fg-muted">
                    {h}h
                  </span>
                  <div className="flex-1 border-b border-border/60 border-dashed" />
                </div>
              ))}
            </div>

            {/* Expected shift reference line */}
            {targetLinePct > 0 && (
              <div
                aria-hidden="true"
                className="absolute left-8 right-0 border-t border-dashed border-accent/40 pointer-events-none z-0"
                style={{ bottom: `calc(40px + ${targetLinePct}% * (100% - 40px) / 100)` }}
              />
            )}

            {/* Bars */}
            <div className="relative z-10 flex-1 flex items-end justify-around pl-8 h-full pb-10 gap-1.5">
              {days.map((day) => {
                const isExcluded = !day.compare_ready && day.status !== 'live';
                const workedPct =
                  day.compare_ready || day.status === 'live'
                    ? Math.min(100, ((day.worked || 0) / maxMinutes) * 100)
                    : 0;
                const loggedPct = Math.min(100, ((day.logged || 0) / maxMinutes) * 100);
                const { dow, dm } = formatChartShortDate(day.date);
                const isHovered = hoveredDate === day.date;

                return (
                  <button
                    key={day.date}
                    type="button"
                    onMouseEnter={() => setHoveredDate(day.date)}
                    onMouseLeave={() => setHoveredDate(null)}
                    onFocus={() => setHoveredDate(day.date)}
                    onBlur={() => setHoveredDate(null)}
                    className={cn(
                      'group relative flex flex-col items-center justify-end h-full flex-1 min-w-[36px] max-w-[60px] rounded-md px-0.5 transition-colors cursor-pointer focus-ring',
                      isHovered && 'bg-hover/60'
                    )}
                    aria-label={`${formatDisplayDate(day.date)}: Worked ${formatMinutes(day.worked)}, Logged ${formatMinutes(day.logged)}`}
                  >
                    <div className="w-full h-full flex items-end justify-center gap-1 px-0.5">
                      {isExcluded && loggedPct === 0 ? (
                        <div className="w-4 h-1.5 rounded-full bg-border" title={day.status_label || day.status} />
                      ) : (
                        <>
                          {/* Worked bar */}
                          <div
                            className={cn(
                              'w-3 sm:w-3.5 rounded-t-xs transition-all duration-200 border',
                              day.status === 'live'
                                ? 'bg-info-bg border-info-bd border-dashed'
                                : 'bg-accent/20 border-accent/40 group-hover:bg-accent/30'
                            )}
                            style={{ height: `${Math.max(workedPct, workedPct > 0 ? 3 : 0)}%` }}
                          />
                          {/* Logged bar */}
                          <div
                            className={cn(
                              'w-3 sm:w-3.5 rounded-t-xs transition-all duration-200',
                              isExcluded
                                ? 'bg-fg-muted/50'
                                : day.logged === 0
                                ? 'bg-danger-dot/70'
                                : 'bg-accent group-hover:bg-accent-hover'
                            )}
                            style={{
                              height: `${
                                day.logged > 0
                                  ? Math.max(loggedPct, 3)
                                  : day.compare_ready
                                  ? 2
                                  : 0
                              }%`,
                            }}
                          />
                        </>
                      )}
                    </div>

                    {/* X-axis label */}
                    <div className="absolute -bottom-9 left-0 right-0 flex flex-col items-center leading-tight">
                      <span
                        className={cn(
                          'text-[10px] font-medium truncate',
                          isExcluded ? 'text-fg-faint' : 'text-fg-2'
                        )}
                      >
                        {dow}
                      </span>
                      <span className="text-[9px] text-fg-muted font-numeric tabular-nums truncate">
                        {dm}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

// ──────────────────────────────────────────────────────────────────────────
// Interactive Daily Coverage % Chart (vs 95% Target)
// ──────────────────────────────────────────────────────────────────────────

interface DailyCoverageChartProps {
  days: LogVarianceDay[];
}

const DailyCoverageChart: React.FC<DailyCoverageChartProps> = ({ days }) => {
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);

  const hoveredDay = useMemo(
    () => (hoveredDate ? days.find((d) => d.date === hoveredDate) ?? null : null),
    [days, hoveredDate]
  );

  const stats = useMemo(() => {
    let onTarget = 0;
    let underTarget = 0;
    let noLog = 0;
    let excluded = 0;
    for (const d of days) {
      if (!d.compare_ready) {
        excluded += 1;
      } else if (d.logged <= 0) {
        noLog += 1;
      } else if ((d.coverage_pct ?? 0) >= 95) {
        onTarget += 1;
      } else {
        underTarget += 1;
      }
    }
    return { onTarget, underTarget, noLog, excluded };
  }, [days]);

  // Chart scale: 0% to 120% so over-logged (>100%) is clearly distinguishable from 95% target
  const maxPct = 120;
  const targetBottomPct = (95 / maxPct) * 100;

  return (
    <div
      data-testid="daily-coverage-chart"
      className="bg-surface border border-border rounded-xl shadow-xs p-4 flex flex-col justify-between min-w-0"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-border">
        <div>
          <div className="flex items-center gap-1.5">
            <TrendingUp size={15} className="text-accent-text" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-fg">Daily coverage %</h3>
          </div>
          <p className="text-xs text-fg-muted mt-0.5 min-h-[16px]">
            {hoveredDay ? (
              <span className="text-fg font-medium font-numeric tabular-nums">
                {formatDisplayDate(hoveredDay.date)} ·{' '}
                {hoveredDay.compare_ready ? (
                  <>
                    Coverage{' '}
                    <span className={getToneTextClass(getCoverageTone(hoveredDay.coverage_pct))}>
                      {formatPercentage(hoveredDay.coverage_pct, 0)}
                    </span>{' '}
                    · {hoveredDay.entries_count}{' '}
                    {hoveredDay.entries_count === 1 ? 'entry' : 'entries'}
                  </>
                ) : (
                  <span>{hoveredDay.status_label || hoveredDay.status} (excluded)</span>
                )}
              </span>
            ) : (
              'Daily logged ÷ worked against the 95% compliance target'
            )}
          </p>
        </div>

        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-success-fg bg-success-bg border border-success-bd px-2 py-0.5 rounded-full">
          Target 95%
        </span>
      </div>

      {days.length === 0 ? (
        <div className="h-48 flex items-center justify-center text-xs text-fg-muted">
          No daily coverage data available.
        </div>
      ) : (
        <>
          <div className="pt-4 pb-1 overflow-x-auto custom-scrollbar">
            <div
              className="relative h-44 flex items-end"
              style={{ minWidth: `${Math.max(days.length * 46, 280)}px` }}
            >
              {/* Y-axis ticks */}
              <div className="absolute inset-0 bottom-10 flex flex-col justify-between pointer-events-none">
                {[120, 80, 40, 0].map((pct) => (
                  <div key={pct} className="flex items-center w-full">
                    <span className="w-8 text-right pr-2 text-[10px] font-numeric tabular-nums text-fg-muted">
                      {pct}%
                    </span>
                    <div className="flex-1 border-b border-border/60 border-dashed" />
                  </div>
                ))}
              </div>

              {/* 95% target line */}
              <div
                aria-hidden="true"
                className="absolute left-9 right-0 border-t-[1.5px] border-dashed border-success-dot/70 pointer-events-none z-0"
                style={{ bottom: `calc(40px + ${targetBottomPct}% * (100% - 40px) / 100)` }}
              />

              {/* Coverage bars */}
              <div className="relative z-10 flex-1 flex items-end justify-around pl-9 h-full pb-10 gap-1.5">
                {days.map((day) => {
                  const isExcluded = !day.compare_ready;
                  const cov = day.compare_ready ? Math.max(0, day.coverage_pct ?? 0) : 0;
                  const clampedPct = Math.min(maxPct, cov);
                  const heightPct = (clampedPct / maxPct) * 100;
                  const isOver = day.compare_ready && day.variance < -30;
                  const barToneClass = isExcluded
                    ? 'bg-border/70'
                    : isOver
                    ? 'bg-info-dot'
                    : cov >= 95
                    ? 'bg-success-dot'
                    : cov >= 80
                    ? 'bg-warning-dot'
                    : 'bg-danger-dot';
                  const { dow, dm } = formatChartShortDate(day.date);
                  const isHovered = hoveredDate === day.date;

                  return (
                    <button
                      key={day.date}
                      type="button"
                      onMouseEnter={() => setHoveredDate(day.date)}
                      onMouseLeave={() => setHoveredDate(null)}
                      onFocus={() => setHoveredDate(day.date)}
                      onBlur={() => setHoveredDate(null)}
                      className={cn(
                        'group relative flex flex-col items-center justify-end h-full flex-1 min-w-[36px] max-w-[56px] rounded-md px-0.5 transition-colors cursor-pointer focus-ring',
                        isHovered && 'bg-hover/60'
                      )}
                      aria-label={`${formatDisplayDate(day.date)}: Coverage ${day.compare_ready ? formatPercentage(day.coverage_pct, 0) : 'excluded'}`}
                    >
                      <div className="w-full h-full flex flex-col items-center justify-end">
                        {day.compare_ready && (
                          <span className="text-[9px] font-semibold font-numeric tabular-nums text-fg-2 mb-0.5">
                            {Math.round(cov)}%
                          </span>
                        )}
                        <div
                          className={cn(
                            'w-5 sm:w-6 rounded-t-xs transition-all duration-200',
                            barToneClass
                          )}
                          style={{
                            height: isExcluded
                              ? '4px'
                              : `${Math.max(heightPct, cov > 0 ? 4 : 2)}%`,
                          }}
                        />
                      </div>

                      <div className="absolute -bottom-9 left-0 right-0 flex flex-col items-center leading-tight">
                        <span
                          className={cn(
                            'text-[10px] font-medium truncate',
                            isExcluded ? 'text-fg-faint' : 'text-fg-2'
                          )}
                        >
                          {dow}
                        </span>
                        <span className="text-[9px] text-fg-muted font-numeric tabular-nums truncate">
                          {dm}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="mt-2 pt-2.5 border-t border-border flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-fg-muted">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-success-dot" />
              On target: <strong className="text-fg font-numeric tabular-nums">{stats.onTarget}</strong>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-warning-dot" />
              Under target: <strong className="text-fg font-numeric tabular-nums">{stats.underTarget}</strong>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-danger-dot" />
              No log: <strong className="text-fg font-numeric tabular-nums">{stats.noLog}</strong>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-border-strong" />
              Excluded: <strong className="text-fg font-numeric tabular-nums">{stats.excluded}</strong>
            </span>
          </div>
        </>
      )}
    </div>
  );
};

// ──────────────────────────────────────────────────────────────────────────
// Full-Screen Employee Compliance Page
// ──────────────────────────────────────────────────────────────────────────

export const EmployeeCompliancePage: React.FC<EmployeeCompliancePageProps> = ({
  onBack,
  member,
  startDate,
  endDate,
  rangeLabel,
  onSendReminder,
  isSendingReminder = false,
  canRemind = true,
}) => {
  const { addToast } = useToast();
  const [data, setData] = useState<EmployeeDetailResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedDays, setExpandedDays] = useState<Record<string, boolean>>({});
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    if (!member?.user_id || !startDate || !endDate) {
      setData(null);
      setError(null);
      setIsLoading(false);
      return;
    }

    let isMounted = true;
    const fetchDetail = async () => {
      setIsLoading(true);
      setError(null);
      setExpandedDays({});
      try {
        const res = await logVarianceService.getEmployeeDetail(member.user_id, startDate, endDate);
        if (isMounted) {
          setData(res);
        }
      } catch (err: any) {
        if (isMounted) {
          setError(err?.message || 'Failed to load employee details');
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    };

    void fetchDetail();
    return () => {
      isMounted = false;
    };
  }, [member?.user_id, startDate, endDate]);

  const toggleDayExpanded = (dStr: string) => {
    setExpandedDays((prev) => ({ ...prev, [dStr]: !prev[dStr] }));
  };

  const todayCutoff = data?.range?.today || pktTodayIso();
  const visibleDays = useMemo(() => {
    return (data?.days || []).filter((d) => d.date <= todayCutoff);
  }, [data?.days, todayCutoff]);

  const expandableDates = useMemo(
    () => visibleDays.filter((d) => d.tasks && d.tasks.length > 0).map((d) => d.date),
    [visibleDays]
  );

  const allExpanded =
    expandableDates.length > 0 && expandableDates.every((d) => Boolean(expandedDays[d]));

  const toggleExpandAll = () => {
    if (allExpanded) {
      setExpandedDays({});
    } else {
      const next: Record<string, boolean> = {};
      expandableDates.forEach((d) => {
        next[d] = true;
      });
      setExpandedDays(next);
    }
  };

  const handleExport = async () => {
    if (!member?.user_id || !startDate || !endDate) return;
    setIsExporting(true);
    try {
      const blob = await logVarianceService.exportEmployeeExcel(
        member.user_id,
        startDate,
        endDate
      );
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName = (data?.user?.name || member.full_name || member.name || 'Employee')
        .replace(/[^a-zA-Z0-9 _-]/g, '')
        .trim();
      a.download = `Log variance - ${safeName || 'Employee'} ${startDate}_${endDate}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      addToast('Export failed', err?.message || 'Could not export employee sheet', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const pendingOtDaysNote = useMemo(() => {
    if (!data?.days) return '';
    return data.days
      .filter((d) => d.pending_ot > 0)
      .map((d) => `${formatDisplayDate(d.date)} ${formatMinutes(d.pending_ot)}`)
      .join(', ');
  }, [data]);

  const summary = data?.summary;
  const user = data?.user;
  const lb = data?.leaderboard_ranks;

  const totalPendingOtMinutes =
    summary?.pending_ot != null
      ? summary.pending_ot
      : (data?.days?.reduce((acc, d) => acc + (d.pending_ot || 0), 0) ?? 0);

  const displayName = user?.name || member.full_name || member.name || 'Employee';
  const displayRole = getRoleDisplayName(user?.role || member.role || 'team_member');
  const displayDept = user?.department || member.department || 'General';
  const displayEmail = user?.email || member.email;

  return (
    <div
      data-testid="employee-compliance-page"
      className="flex flex-1 flex-col h-full w-full min-h-0 min-w-0 bg-canvas text-fg overflow-hidden"
    >
      {/* Top Bar with Back Button & Actions */}
      <div className="shrink-0 bg-surface border-b border-border px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Button
            variant="secondary"
            size="sm"
            icon={ArrowLeft}
            onClick={onBack}
            data-testid="employee-page-back-btn"
          >
            Back
          </Button>
          <div className="h-4 w-px bg-border hidden sm:block" aria-hidden="true" />
          <div className="flex items-center gap-1.5 text-xs text-fg-muted min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="hover:text-fg transition-colors cursor-pointer whitespace-nowrap"
            >
              Log variance
            </button>
            <span>/</span>
            <span className="font-semibold text-fg truncate">{displayName}</span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="hidden md:inline-flex items-center gap-1.5 text-xs font-medium text-fg-2 bg-canvas border border-border rounded-md px-2.5 py-1.5">
            <CalendarIcon className="w-3.5 h-3.5 text-fg-muted" />
            <span>{rangeLabel || `${startDate} – ${endDate}`}</span>
          </div>
          {canRemind && onSendReminder && member?.user_id && !user?.inactive && (
            <Button
              variant="secondary"
              size="sm"
              icon={Mail}
              disabled={isSendingReminder}
              onClick={() => onSendReminder(member.user_id, 'email')}
            >
              Remind
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            icon={Download}
            loading={isExporting}
            onClick={handleExport}
          >
            Export sheet
          </Button>
        </div>
      </div>

      {/* Main Scrollable Content */}
      <div className="flex-1 min-h-0 overflow-y-scroll overflow-x-hidden custom-scrollbar p-6">
        <div className="max-w-7xl mx-auto space-y-5">
          {/* Employee Profile & Leaderboard Standing Card */}
          <div className="bg-surface border border-border rounded-xl p-5 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5 min-w-0">
                <Avatar
                  name={displayName}
                  src={user?.avatar || member.avatar || undefined}
                  size={48}
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h1 className="text-lg font-semibold text-fg truncate">{displayName}</h1>
                    {user?.inactive && (
                      <Badge
                        variant="outline"
                        className="text-[10px] text-danger-fg border-danger-bd bg-danger-bg font-semibold uppercase px-1.5 py-0.5 rounded"
                      >
                        Inactive
                      </Badge>
                    )}
                    {lb && lb.available && lb.streak >= 1 && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium font-numeric tabular-nums bg-warning-bg text-warning-fg border border-warning-bd">
                        <Flame size={11} className="text-amber-500" aria-hidden="true" />
                        {lb.streak}-day streak
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-muted mt-0.5">
                    <span className="font-medium text-fg-2">{displayRole}</span>
                    <span>·</span>
                    <span>{displayDept}</span>
                    {displayEmail && (
                      <>
                        <span>·</span>
                        <span>{displayEmail}</span>
                      </>
                    )}
                    {user?.joining_date && (
                      <>
                        <span>·</span>
                        <span>Joined {user.joining_date}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex md:hidden items-center gap-1.5 text-xs text-fg-muted">
                <CalendarIcon className="w-3.5 h-3.5" />
                <span className="font-medium text-fg">{rangeLabel || `${startDate} – ${endDate}`}</span>
              </div>
            </div>

            {/* Leaderboard Ranks Strip */}
            {!isLoading && !error && (
              <div className="pt-3 border-t border-border">
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-fg">
                    <Trophy size={14} className="text-amber-500" aria-hidden="true" />
                    <span>Leaderboard standing</span>
                  </div>
                  <span className="text-[11px] text-fg-muted">
                    {lb && lb.available
                      ? `Company-wide ranks · ${lb.from_date} to ${lb.to_date}`
                      : lb?.reason || 'Showing days up to today'}
                  </span>
                </div>

                {lb && lb.available ? (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <LeaderboardRankCard
                      testId="lb-rank-shift-logged"
                      label="Shift logged"
                      subtitle="Leaderboard · Shift logged %"
                      metric={lb.shift_logged}
                      formattedValue={
                        lb.shift_logged.value != null
                          ? `${Math.round(lb.shift_logged.value)}%`
                          : '—'
                      }
                    />
                    <LeaderboardRankCard
                      testId="lb-rank-logged-hours"
                      label="Logged hours"
                      subtitle="Leaderboard · Total hours"
                      metric={lb.logged_hours}
                      formattedValue={formatHoursDecimalToHm(lb.logged_hours.value)}
                    />
                    <LeaderboardRankCard
                      testId="lb-rank-log-accuracy"
                      label="Log accuracy"
                      subtitle="Leaderboard · Log variance rank"
                      metric={lb.log_accuracy}
                      formattedValue={
                        lb.log_accuracy.value != null
                          ? `${Math.round(lb.log_accuracy.value)}%`
                          : '—'
                      }
                      overLoggedHours={lb.log_accuracy.over_logged_hours}
                    />
                  </div>
                ) : (
                  <div className="text-xs text-fg-muted bg-canvas border border-border rounded-lg px-3.5 py-2.5">
                    {lb?.reason || 'Leaderboard rankings are not available for this date range.'}
                  </div>
                )}
              </div>
            )}
          </div>

          {isLoading && <DrawerSkeleton />}

          {error && !isLoading && (
            <ErrorState title="Could not load employee details" message={error} />
          )}

          {!isLoading && !error && summary && (
            <>
              {/* 8 KPI Summary Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 bg-surface border border-border rounded-xl shadow-xs flex flex-col justify-between">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-fg-muted font-medium">Worked</span>
                    <Clock size={13} className="text-fg-faint" aria-hidden="true" />
                  </div>
                  <div className="my-1.5">
                    <span className="text-xl font-semibold font-numeric tabular-nums text-fg">
                      {formatMinutes(summary.worked)}
                    </span>
                  </div>
                  <span className="text-[11px] text-fg-muted truncate">
                    {totalPendingOtMinutes > 0
                      ? `incl. ${formatMinutes(totalPendingOtMinutes)} pending OT`
                      : `${summary.days_present} present days`}
                  </span>
                </div>

                <div className="p-3.5 bg-surface border border-border rounded-xl shadow-xs flex flex-col justify-between">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-fg-muted font-medium">Logged</span>
                    <Clock size={13} className="text-fg-faint" aria-hidden="true" />
                  </div>
                  <div className="my-1.5">
                    <span className="text-xl font-semibold font-numeric tabular-nums text-fg">
                      {formatMinutes(summary.logged)}
                    </span>
                  </div>
                  <span className="text-[11px] text-fg-muted truncate">
                    on the same {summary.days_present} present days
                  </span>
                </div>

                <div className="p-3.5 bg-surface border border-border rounded-xl shadow-xs flex flex-col justify-between">
                  <span className="text-xs text-fg-muted font-medium">Variance</span>
                  <div className="my-1.5">
                    <span
                      className={cn(
                        'text-xl font-semibold font-numeric tabular-nums',
                        getToneTextClass(getVarianceTone(summary.variance, summary.days_present))
                      )}
                    >
                      {formatSignedMinutes(summary.variance)}
                    </span>
                  </div>
                  <span className="text-[11px] text-fg-muted truncate">worked − logged</span>
                </div>

                <div className="p-3.5 bg-surface border border-border rounded-xl shadow-xs flex flex-col justify-between">
                  <span className="text-xs text-fg-muted font-medium">Coverage</span>
                  <div className="my-1.5">
                    <span
                      className={cn(
                        'text-xl font-semibold font-numeric tabular-nums',
                        getToneTextClass(getCoverageTone(summary.coverage_pct))
                      )}
                    >
                      {formatPercentage(summary.coverage_pct, 0)}
                    </span>
                  </div>
                  <span className="text-[11px] text-fg-muted truncate">
                    logged ÷ worked · target 95%
                  </span>
                </div>

                <div className="p-3.5 bg-surface border border-border rounded-xl shadow-xs flex flex-col justify-between">
                  <span className="text-xs text-fg-muted font-medium">Avg logged / day</span>
                  <div className="my-1.5">
                    <span className="text-xl font-semibold font-numeric tabular-nums text-fg">
                      {formatMinutes(summary.avg_logged_per_day)}
                    </span>
                  </div>
                  <span className="text-[11px] text-fg-muted truncate">
                    {summary.days_present > 0
                      ? `${formatMinutes(summary.logged)} ÷ ${summary.days_present} present days`
                      : '—'}
                  </span>
                </div>

                <div className="p-3.5 bg-surface border border-border rounded-xl shadow-xs flex flex-col justify-between">
                  <span className="text-xs text-fg-muted font-medium">Avg worked / day</span>
                  <div className="my-1.5">
                    <span className="text-xl font-semibold font-numeric tabular-nums text-fg">
                      {formatMinutes(summary.avg_worked_per_day)}
                    </span>
                  </div>
                  <span className="text-[11px] text-fg-muted truncate">
                    {summary.days_present > 0
                      ? `${formatMinutes(summary.worked)} ÷ ${summary.days_present} present days`
                      : '—'}
                  </span>
                </div>

                <div className="p-3.5 bg-surface border border-border rounded-xl shadow-xs flex flex-col justify-between">
                  <span className="text-xs text-fg-muted font-medium">Submission</span>
                  <div className="my-1.5">
                    <span className="text-xl font-semibold font-numeric tabular-nums text-fg">
                      {formatPercentage(summary.submission_pct, 0)}
                    </span>
                  </div>
                  <span className="text-[11px] text-fg-muted truncate">
                    {summary.days_logged} of {summary.days_present} present days
                  </span>
                </div>

                <div className="p-3.5 bg-surface border border-border rounded-xl shadow-xs flex flex-col justify-between">
                  <span className="text-xs text-fg-muted font-medium">Excluded logs</span>
                  <div className="my-1.5">
                    <span className="text-xl font-semibold font-numeric tabular-nums text-fg">
                      {formatMinutes(summary.logged_outside)}
                    </span>
                  </div>
                  <span className="text-[11px] text-fg-muted truncate">
                    on leave/off days, not in totals
                  </span>
                </div>
              </div>

              {/* Graphs Section */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <DailyHoursChart days={visibleDays} />
                <DailyCoverageChart days={visibleDays} />
              </div>

              {/* Day-by-Day Table */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-fg">Day by day</h2>
                    <p className="text-xs text-fg-muted">
                      Click any logged hours badge to inspect itemized tasks. Greyed days are excluded from totals.
                    </p>
                  </div>
                  {expandableDates.length > 0 && (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={ChevronsUpDown}
                      onClick={toggleExpandAll}
                    >
                      {allExpanded ? 'Collapse all tasks' : 'Expand all tasks'}
                    </Button>
                  )}
                </div>

                <div className="border border-border rounded-xl overflow-hidden bg-surface shadow-xs">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-subtle/70 border-b border-border text-fg-muted font-medium">
                        <tr>
                          <th className="py-2.5 px-3.5">Date</th>
                          <th className="py-2.5 px-3">Status</th>
                          <th className="py-2.5 px-3">In</th>
                          <th className="py-2.5 px-3">Out</th>
                          <th className="py-2.5 px-3 text-right">Worked</th>
                          <th className="py-2.5 px-3 text-right">Pending OT</th>
                          <th className="py-2.5 px-3 text-right">Logged</th>
                          <th className="py-2.5 px-3 text-right">Variance</th>
                          <th className="py-2.5 px-3 text-right">Coverage</th>
                          <th className="py-2.5 px-3.5">Flags</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {visibleDays.map((day) => {
                          const isGreyed = !day.compare_ready && day.status !== 'live';
                          const isExpanded = Boolean(expandedDays[day.date]);
                          const hasTasks = Boolean(day.tasks && day.tasks.length > 0);

                          return (
                            <React.Fragment key={day.date}>
                              <tr
                                className={cn(
                                  'hover:bg-hover/70 transition-colors',
                                  isGreyed && 'opacity-65 bg-canvas/50'
                                )}
                              >
                                <td className="py-2.5 px-3.5 font-medium text-fg whitespace-nowrap">
                                  {formatDisplayDate(day.date)}
                                </td>
                                <td className="py-2.5 px-3 whitespace-nowrap">
                                  {renderStatusPill(day)}
                                </td>
                                <td className="py-2.5 px-3 font-numeric tabular-nums text-fg-muted whitespace-nowrap">
                                  {day.check_in || '—'}
                                </td>
                                <td className="py-2.5 px-3 font-numeric tabular-nums text-fg-muted whitespace-nowrap">
                                  {day.check_out || '—'}
                                </td>
                                <td className="py-2.5 px-3 text-right font-medium font-numeric tabular-nums text-fg whitespace-nowrap">
                                  {day.status === 'live'
                                    ? `${formatMinutes(day.worked)} so far`
                                    : day.compare_ready
                                    ? formatMinutes(day.worked)
                                    : '—'}
                                </td>
                                <td className="py-2.5 px-3 text-right font-numeric tabular-nums text-fg-muted whitespace-nowrap">
                                  {day.pending_ot > 0 ? formatMinutes(day.pending_ot) : '—'}
                                </td>
                                <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                  {day.logged > 0 ? (
                                    hasTasks ? (
                                      <button
                                        type="button"
                                        data-testid={`logged-entry-${day.date}`}
                                        onClick={() => toggleDayExpanded(day.date)}
                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-semibold font-numeric tabular-nums text-accent-text bg-accent-soft hover:bg-accent-soft-2 border border-accent-200 cursor-pointer transition-colors"
                                      >
                                        <span>{formatMinutes(day.logged)}</span>
                                        {isExpanded ? (
                                          <ChevronUp size={12} aria-hidden="true" />
                                        ) : (
                                          <ChevronDown size={12} aria-hidden="true" />
                                        )}
                                      </button>
                                    ) : (
                                      <span
                                        data-testid={`logged-entry-${day.date}`}
                                        className="font-semibold font-numeric tabular-nums text-fg"
                                      >
                                        {formatMinutes(day.logged)}
                                      </span>
                                    )
                                  ) : day.compare_ready ? (
                                    <span className="font-numeric tabular-nums text-fg-muted">0m</span>
                                  ) : (
                                    <span className="text-fg-muted">—</span>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-right font-medium font-numeric tabular-nums whitespace-nowrap">
                                  {day.compare_ready ? (
                                    <span className={getToneTextClass(day.tone)}>
                                      {formatSignedMinutes(day.variance)}
                                    </span>
                                  ) : (
                                    <span className="text-fg-muted">—</span>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-right font-medium font-numeric tabular-nums whitespace-nowrap">
                                  {day.compare_ready && day.coverage_pct != null ? (
                                    <span className={getToneTextClass(getCoverageTone(day.coverage_pct))}>
                                      {formatPercentage(day.coverage_pct, 0)}
                                    </span>
                                  ) : (
                                    <span className="text-fg-muted">—</span>
                                  )}
                                </td>
                                <td className="py-2.5 px-3.5">
                                  <div className="flex flex-wrap items-center gap-1">
                                    {renderDayFlags(day)}
                                  </div>
                                </td>
                              </tr>

                              {/* Expanded Tasks Row */}
                              {isExpanded && hasTasks && (
                                <tr className="bg-canvas/80 border-b border-border">
                                  <td colSpan={10} className="p-3.5">
                                    <div className="space-y-2">
                                      <div className="flex items-center justify-between">
                                        <span className="text-xs font-semibold text-fg">
                                          Tasks logged on {formatDisplayDate(day.date)} ({day.tasks.length})
                                        </span>
                                        <span className="text-xs font-semibold font-numeric tabular-nums text-accent-text">
                                          Total: {formatMinutes(day.logged)}
                                        </span>
                                      </div>
                                      <div className="divide-y divide-border border border-border rounded-lg bg-surface text-xs overflow-hidden">
                                        {day.tasks.map((task, tIdx) => (
                                          <div
                                            key={task.id || tIdx}
                                            className="p-2.5 flex items-start justify-between gap-4"
                                          >
                                            <div className="flex-1 min-w-0">
                                              <p className="font-medium text-fg leading-snug">
                                                {task.task_description}
                                              </p>
                                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-fg-muted mt-1">
                                                {task.client_project && (
                                                  <span className="px-1.5 py-0.5 rounded bg-subtle text-fg-2 font-medium">
                                                    {task.client_project}
                                                  </span>
                                                )}
                                                {task.task_type && <span>{task.task_type}</span>}
                                                {task.task_status && (
                                                  <>
                                                    <span>·</span>
                                                    <span className="capitalize">
                                                      {task.task_status.replace(/_/g, ' ')}
                                                    </span>
                                                  </>
                                                )}
                                                {task.progress_percentage != null && (
                                                  <>
                                                    <span>·</span>
                                                    <span className="font-numeric tabular-nums">
                                                      {task.progress_percentage}% done
                                                    </span>
                                                  </>
                                                )}
                                              </div>
                                              {task.blockers && (
                                                <p className="text-[11px] text-warning-fg mt-1">
                                                  Blocker: {task.blockers}
                                                </p>
                                              )}
                                            </div>
                                            <span className="font-semibold font-numeric tabular-nums text-fg whitespace-nowrap shrink-0">
                                              {task.hours_utilized}h
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                      <tfoot className="bg-subtle/70 border-t-2 border-border font-semibold text-fg">
                        <tr>
                          <td className="py-2.5 px-3.5">
                            Total · {summary.days_present} present days
                          </td>
                          <td colSpan={3} />
                          <td className="py-2.5 px-3 text-right font-numeric tabular-nums">
                            {formatMinutes(summary.worked)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-numeric tabular-nums">
                            {totalPendingOtMinutes > 0 ? formatMinutes(totalPendingOtMinutes) : '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-numeric tabular-nums">
                            {formatMinutes(summary.logged)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-numeric tabular-nums">
                            <span
                              className={getToneTextClass(
                                getVarianceTone(summary.variance, summary.days_present)
                              )}
                            >
                              {formatSignedMinutes(summary.variance)}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right font-numeric tabular-nums">
                            <span className={getToneTextClass(getCoverageTone(summary.coverage_pct))}>
                              {formatPercentage(summary.coverage_pct, 0)}
                            </span>
                          </td>
                          <td />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              </div>

              {/* Explanatory Callout */}
              <Callout variant="info" icon={Info} className="text-xs text-fg-muted">
                Worked includes{' '}
                <strong className="text-fg font-semibold">
                  {formatMinutes(totalPendingOtMinutes)} pending overtime
                </strong>{' '}
                {pendingOtDaysNote ? `(${pendingOtDaysNote}) ` : ''}so it matches what{' '}
                {displayName} sees on their own Daily Log. If a lead rejects it, it drops out of
                Worked. Off days, leave, and incomplete live shifts are shown for context only.
              </Callout>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

function renderStatusPill(day: LogVarianceDay) {
  switch (day.status) {
    case 'present':
      return <StatusPill variant="success">{day.status_label || 'Present'}</StatusPill>;
    case 'live':
      return <StatusPill variant="info">{day.status_label || 'Live'}</StatusPill>;
    case 'half_day':
      return <StatusPill variant="warning">{day.status_label || 'Half day'}</StatusPill>;
    case 'wfh':
      return <StatusPill variant="info">{day.status_label || 'WFH'}</StatusPill>;
    case 'missing_checkout':
      return <StatusPill variant="danger">Missing checkout</StatusPill>;
    case 'absent':
      return <StatusPill variant="danger">Absent</StatusPill>;
    case 'leave':
      return <StatusPill variant="neutral">{day.status_label || 'Leave'}</StatusPill>;
    case 'off':
    case 'holiday':
      return <span className="text-xs text-fg-muted">{day.status_label || 'Off'}</span>;
    case 'not_employed':
      return <span className="text-xs text-fg-muted">Not employed</span>;
    default:
      return <span className="text-xs text-fg-muted">{day.status_label || day.status}</span>;
  }
}

function renderDayFlags(day: LogVarianceDay) {
  if (day.flags.includes('EXCLUDED FROM AVERAGE')) {
    return (
      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-subtle text-fg-muted border border-border">
        EXCLUDED FROM AVERAGE
      </span>
    );
  }
  if (day.flags.includes('NOT IN TOTALS YET')) {
    return (
      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-info-bg text-info-fg border border-info-bd">
        NOT IN TOTALS YET
      </span>
    );
  }

  return day.flags.map((flag, idx) => {
    if (flag === 'large_variance') {
      return (
        <span
          key={idx}
          className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-warning-bg text-warning-fg border border-warning-bd"
        >
          Large variance
        </span>
      );
    }
    if (flag === 'missing_checkout') {
      return (
        <span
          key={idx}
          className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-danger-bg text-danger-fg border border-danger-bd"
        >
          Missing checkout
        </span>
      );
    }
    if (flag === 'over_logged') {
      return (
        <span
          key={idx}
          className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-info-bg text-info-fg border border-info-bd"
        >
          Logged &gt; worked
        </span>
      );
    }
    if (flag === 'no_log') {
      return (
        <span
          key={idx}
          className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-danger-bg text-danger-fg border border-danger-bd"
        >
          No log
        </span>
      );
    }
    return null;
  });
}
