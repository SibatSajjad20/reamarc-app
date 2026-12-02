import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Download,
  Clock,
  Users,
  Award,
  Calendar,
  Trophy,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { KpiCard } from '@/components/ui/KpiCard';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { DateRangeCalendarPicker } from '@/components/daily-log/DateRangeCalendarPicker';
import {
  LeaderboardPodium,
  formatDepartmentLabel,
  formatHoursHm,
  groupPodium,
} from '@/components/leaderboard/LeaderboardPodium';
import { LeaderboardTable, getMetricLabel } from '@/components/leaderboard/LeaderboardTable';
import { YourRankBar } from '@/components/leaderboard/YourRankBar';
import { leaderboardService } from '@/services/leaderboardService';
import type {
  LeaderboardMetric,
  LeaderboardPeriod,
  LeaderboardResponse,
  LeaderboardRow,
} from '@/types/leaderboard';

export interface LeaderboardViewProps {
  onNavigateToDailyLog: () => void;
}

function formatDateRangeLabel(fromDate: string, toDate: string): string {
  const fmt = (iso: string) => {
    const parts = iso.split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return iso;
    const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
  };
  if (fromDate === toDate) return fmt(fromDate);
  return `${fmt(fromDate)} – ${fmt(toDate)}`;
}

function formatDeltaHours(delta: number): { text: string; type: 'success' | 'danger' | 'neutral' } {
  if (delta > 0) return { text: `+${delta.toFixed(1)}h`, type: 'success' };
  if (delta < 0) return { text: `${delta.toFixed(1)}h`, type: 'danger' };
  return { text: '0.0h', type: 'neutral' };
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildLeaderboardCsv(rows: LeaderboardRow[], showRawHours = true): string {
  const includeHours =
    showRawHours || rows.some((r) => r.logged_hours != null || r.time_at_work != null);
  const header = includeHours
    ? [
        'Rank',
        'Name',
        'Role',
        'Department',
        'Shift logged %',
        'Logged hours',
        'Time at work',
        'Accuracy %',
        'Days counted',
        'Trend',
        'Streak (days)',
      ]
    : [
        'Rank',
        'Name',
        'Role',
        'Department',
        'Shift logged %',
        'Accuracy %',
        'Days counted',
        'Trend',
        'Streak (days)',
      ];
  const lines = [header.map(escapeCsvCell).join(',')];
  for (const r of rows) {
    const cells = includeHours
      ? [
          r.rank,
          r.name,
          r.role,
          formatDepartmentLabel(r.department),
          (r.shift_completion_pct ?? 0).toFixed(1),
          r.logged_hours != null ? r.logged_hours.toFixed(2) : '',
          r.time_at_work != null ? r.time_at_work.toFixed(2) : '',
          r.accuracy_pct.toFixed(1),
          r.settled_days ?? 0,
          r.trend > 0 ? `+${r.trend}` : String(r.trend),
          r.streak,
        ]
      : [
          r.rank,
          r.name,
          r.role,
          formatDepartmentLabel(r.department),
          (r.shift_completion_pct ?? 0).toFixed(1),
          r.accuracy_pct.toFixed(1),
          r.settled_days ?? 0,
          r.trend > 0 ? `+${r.trend}` : String(r.trend),
          r.streak,
        ];
    lines.push(cells.map(escapeCsvCell).join(','));
  }
  return lines.join('\r\n');
}

function todayIsoLocal(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function daysAgoIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const LeaderboardView: React.FC<LeaderboardViewProps> = ({ onNavigateToDailyLog }) => {
  const [period, setPeriod] = useState<LeaderboardPeriod>('week');
  const [customRange, setCustomRange] = useState<{ startDate: string; endDate: string }>(() => ({
    startDate: daysAgoIso(13),
    endDate: todayIsoLocal(),
  }));
  const [isRangePickerOpen, setIsRangePickerOpen] = useState(false);
  const [department, setDepartment] = useState<string>('All');
  const [metric, setMetric] = useState<LeaderboardMetric>('shift_completion');

  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const loadLeaderboard = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await leaderboardService.getLeaderboard(
          {
            period,
            from: period === 'custom' ? customRange.startDate : undefined,
            to: period === 'custom' ? customRange.endDate : undefined,
            department: department === 'All' ? undefined : department,
            metric,
          },
          { signal },
        );
        setData(res);
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        const msg =
          err instanceof Error ? err.message : 'Unable to load the leaderboard right now.';
        setError(msg);
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [period, customRange.startDate, customRange.endDate, department, metric],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadLeaderboard(controller.signal);
    return () => controller.abort();
  }, [loadLeaderboard]);

  const departmentOptions = useMemo(() => {
    const list = (data?.departments ?? []).filter(
      (d) => d && d.toLowerCase() !== 'all' && d !== '—',
    );
    return [
      { value: 'All', label: 'All departments' },
      ...list.map((d) => ({ value: d, label: d })),
    ];
  }, [data?.departments]);

  const showRawHours = data?.show_raw_hours !== false;

  const handleExportCsv = () => {
    if (!data || data.rows.length === 0) return;
    const csv = buildLeaderboardCsv(data.rows, showRawHours);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `leaderboard-${data.from_date}_to_${data.to_date}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const subtitle = data
    ? `See how the team stacks up · ${formatDateRangeLabel(data.from_date, data.to_date)} · ${data.summary.total_people} ${data.summary.total_people === 1 ? 'person' : 'people'}`
    : 'See how the team stacks up';

  const { tableRows } = useMemo(() => groupPodium(data?.rows ?? []), [data?.rows]);
  const notEnoughDays = data?.not_enough_days ?? [];
  const noActivity = data?.no_activity ?? [];
  const hasAnyUnranked = notEnoughDays.length > 0 || noActivity.length > 0;
  const effectiveMetric: LeaderboardMetric = showRawHours
    ? metric
    : metric === 'logged_hours' || metric === 'time_at_work'
    ? 'shift_completion'
    : metric;
  const isMyRankJoint = useMemo(() => {
    if (!data?.me) return false;
    return data.rows.filter((r) => r.rank === data.me!.row.rank).length > 1;
  }, [data]);
  const totalDelta = formatDeltaHours(data?.summary.team_total_hours_delta ?? 0);
  const avgDelta = formatDeltaHours(data?.summary.avg_hours_per_person_delta ?? 0);
  const animationKey = `${period}:${customRange.startDate}:${customRange.endDate}:${effectiveMetric}:${department}`;

  const renderUnrankedSections = () => (
    <>
      {notEnoughDays.length > 0 && (
        <section
          data-testid="not-enough-days-section"
          className="bg-surface border border-border rounded-lg p-4 shadow-xs space-y-2.5"
        >
          <h3 className="text-small font-semibold text-fg">
            Not enough days yet (need{' '}
            {data?.min_settled_days || notEnoughDays[0]?.min_settled_days || 1})
          </h3>
          <ul className="divide-y divide-border text-small">
            {notEnoughDays.map((m) => (
              <li
                key={m.user_id}
                className="py-2 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-medium text-fg">{m.name}</span>
                  <span className="text-caption text-fg-muted">
                    {formatDepartmentLabel(m.department)}
                  </span>
                </div>
                <span className="text-caption font-numeric tabular-nums text-fg-2">
                  {m.settled_days} of {m.min_settled_days} days counted
                  {m.pending_days > 0 ? ` · ${m.pending_days} pending` : ''}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {noActivity.length > 0 && (
        <section
          data-testid="no-activity-section"
          className="bg-surface border border-border rounded-lg p-4 shadow-xs space-y-2.5"
        >
          <h3 className="text-small font-semibold text-fg">No finished days this period</h3>
          <ul className="divide-y divide-border text-small">
            {noActivity.map((m) => (
              <li
                key={m.user_id}
                className="py-2 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-medium text-fg">{m.name}</span>
                  <span className="text-caption text-fg-muted">
                    {formatDepartmentLabel(m.department)}
                  </span>
                </div>
                {(m.pending_days ?? 0) > 0 && (
                  <span className="text-caption font-numeric tabular-nums text-fg-2">
                    {m.pending_days} day(s) pending
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden bg-canvas">
      {/* Right & bottom breathing room so floating chat button never covers table or controls */}
      <div className="flex-1 overflow-y-auto pl-4 sm:pl-6 pr-4 sm:pr-6 lg:pr-16 pt-5 pb-24">
        <div className="max-w-7xl mx-auto space-y-6">
          <PageHeader
            className="mb-0"
            title="Leaderboard"
            description={subtitle}
            actions={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={Download}
                disabled={loading || !data || data.rows.length === 0}
                onClick={handleExportCsv}
              >
                Export CSV
              </Button>
            }
          >
            {/* Filter bar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <SegmentedControl
                  aria-label="Period"
                  value={period}
                  onValueChange={(val) => {
                    const next = val as LeaderboardPeriod;
                    setPeriod(next);
                    if (next === 'custom') {
                      setIsRangePickerOpen(true);
                    }
                  }}
                  options={[
                    { value: 'week', label: 'This week' },
                    { value: 'month', label: 'This month' },
                    { value: 'custom', label: 'Custom range' },
                  ]}
                />

                {period === 'custom' && (
                  <Popover open={isRangePickerOpen} onOpenChange={setIsRangePickerOpen}>
                    <PopoverTrigger asChild>
                      <Button type="button" variant="secondary" size="sm" icon={Calendar}>
                        {formatDateRangeLabel(customRange.startDate, customRange.endDate)}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-auto p-0">
                      <DateRangeCalendarPicker
                        initialStartDate={customRange.startDate}
                        initialEndDate={customRange.endDate}
                        onApply={(range) => {
                          setCustomRange({
                            startDate: range.startDate,
                            endDate: range.endDate,
                          });
                          setIsRangePickerOpen(false);
                        }}
                        onCancel={() => setIsRangePickerOpen(false)}
                      />
                    </PopoverContent>
                  </Popover>
                )}

                <div className="w-48">
                  <CustomSelect
                    value={department}
                    onChange={setDepartment}
                    options={departmentOptions}
                    placeholder="All departments"
                  />
                </div>
              </div>

              <SegmentedControl
                aria-label="Ranking metric"
                value={effectiveMetric}
                onValueChange={(val) => setMetric(val as LeaderboardMetric)}
                options={
                  showRawHours
                    ? [
                        { value: 'shift_completion', label: 'Shift logged %' },
                        { value: 'logged_hours', label: 'Logged hours' },
                        { value: 'accuracy', label: 'Log accuracy %' },
                      ]
                    : [
                        { value: 'shift_completion', label: 'Shift logged %' },
                        { value: 'accuracy', label: 'Log accuracy %' },
                      ]
                }
              />
            </div>

            {!loading && !error && data?.provisional && (
              <div className="mt-2.5 flex items-center">
                <span
                  data-testid="provisional-chip"
                  className="inline-flex items-center px-2.5 py-0.5 rounded-full text-caption font-medium bg-warning-bg text-warning-fg border border-warning-bd"
                >
                  Provisional: only {data.min_settled_days ?? 1} working{' '}
                  {(data.min_settled_days ?? 1) === 1 ? 'day' : 'days'} so far
                </span>
              </div>
            )}
          </PageHeader>

          {loading ? (
            <div data-testid="leaderboard-loading" className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
                <div className="lg:col-span-8 grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
                  <Skeleton className="h-[260px] rounded-lg" />
                  <Skeleton className="h-[296px] rounded-lg" />
                  <Skeleton className="h-[244px] rounded-lg" />
                </div>
                <div className="lg:col-span-4 flex flex-col gap-4">
                  <Skeleton className="flex-1 min-h-[88px] rounded-lg" />
                  <Skeleton className="flex-1 min-h-[88px] rounded-lg" />
                  <Skeleton className="flex-1 min-h-[88px] rounded-lg" />
                </div>
              </div>
              <Skeleton className="h-[240px] rounded-lg" />
            </div>
          ) : error ? (
            <ErrorState
              title="Couldn't load leaderboard"
              message={error}
              onRetry={() => void loadLeaderboard()}
            />
          ) : !data || (data.rows.length === 0 && !hasAnyUnranked) ? (
            <div className="bg-surface border border-border rounded-lg shadow-xs">
              <EmptyState
                icon={Trophy}
                title="No leaderboard data yet"
                description={
                  department !== 'All'
                    ? `No active members found in ${department} for this period.`
                    : 'Once team members log hours for this period, rankings will appear here.'
                }
                isFiltered={department !== 'All'}
                onClearFilters={department !== 'All' ? () => setDepartment('All') : undefined}
              />
            </div>
          ) : data.rows.length === 0 ? (
            <div className="space-y-6">
              <div className="bg-surface border border-border rounded-lg shadow-xs">
                <EmptyState
                  icon={Trophy}
                  title="No one is ranked yet"
                  description={
                    data.min_settled_days
                      ? `Members need at least ${data.min_settled_days} finished day(s) in this period to appear on the leaderboard.`
                      : 'Rankings will appear once team members finish a working day in this period.'
                  }
                />
              </div>
              {renderUnrankedSections()}
            </div>
          ) : (
            <div className="space-y-6">
              {/* Top Section: Podium (left) + Stat Cards (right) sharing one equal-height row */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
                <div className="lg:col-span-8">
                  <LeaderboardPodium
                    rows={data.rows}
                    metric={effectiveMetric}
                    period={period}
                    animationKey={animationKey}
                  />
                </div>

                <div className="lg:col-span-4 flex flex-col gap-4">
                  <KpiCard
                    className="flex-1"
                    label="Team total hours"
                    value={formatHoursHm(data.summary.team_total_hours)}
                    icon={Clock}
                    delta={totalDelta.text}
                    deltaType={totalDelta.type}
                    deltaContext="vs previous period"
                  />
                  <KpiCard
                    className="flex-1"
                    label="Average per person"
                    value={formatHoursHm(data.summary.avg_hours_per_person)}
                    icon={Users}
                    delta={avgDelta.text}
                    deltaType={avgDelta.type}
                    deltaContext="vs previous period"
                  />
                  <KpiCard
                    className="flex-1"
                    label="Top department"
                    value={data.summary.top_department?.name ?? '—'}
                    icon={Award}
                    delta={
                      data.summary.top_department
                        ? formatHoursHm(data.summary.top_department.hours)
                        : undefined
                    }
                    deltaType="neutral"
                    deltaContext={data.summary.top_department ? 'logged in period' : undefined}
                  />
                </div>
              </div>

              {/* Table (ranks beyond podium + podium overflow) */}
              {tableRows.length > 0 && (
                <div className="space-y-2">
                  <div
                    data-testid="ranked-by-label"
                    className="text-caption font-medium text-fg-muted"
                  >
                    Ranked by: <span className="text-fg">{getMetricLabel(effectiveMetric)}</span>
                  </div>
                  <LeaderboardTable
                    rows={tableRows}
                    metric={effectiveMetric}
                    showRawHours={showRawHours}
                  />
                </div>
              )}

              {renderUnrankedSections()}
            </div>
          )}
        </div>
      </div>

      {/* Sticky "Your rank" bar (ranked or info variant; hidden for excluded) */}
      {!loading &&
        !error &&
        data &&
        (data.me ||
          data.my_status?.state === 'not_enough_days' ||
          data.my_status?.state === 'no_activity') && (
          <YourRankBar
            me={data.me}
            status={data.my_status}
            metric={effectiveMetric}
            isJoint={isMyRankJoint}
            onViewMyLogs={onNavigateToDailyLog}
          />
        )}
    </div>
  );
};
