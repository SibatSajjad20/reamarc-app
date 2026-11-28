import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Download,
  Clock,
  Users,
  Award,
  Calendar,
  Trophy,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { PageHeader } from '@/components/ui/PageHeader';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { CustomSelect } from '@/components/ui/CustomSelect';
import { KpiCard } from '@/components/ui/KpiCard';
import { Avatar } from '@/components/ui/Avatar';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorState } from '@/components/ui/ErrorState';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { DateRangeCalendarPicker } from '@/components/daily-log/DateRangeCalendarPicker';
import { LeaderboardPodium, formatDepartmentLabel } from '@/components/leaderboard/LeaderboardPodium';
import { LeaderboardTable } from '@/components/leaderboard/LeaderboardTable';
import { YourRankBar } from '@/components/leaderboard/YourRankBar';
import { getRoleDisplayName } from '@/lib/roleLabel';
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

export function buildLeaderboardCsv(rows: LeaderboardRow[]): string {
  const header = [
    'Rank',
    'Name',
    'Role',
    'Department',
    'Logged hours',
    'Time at work',
    'Accuracy %',
    'Trend',
    'Streak (days)',
  ];
  const lines = [header.map(escapeCsvCell).join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.rank,
        r.name,
        r.role,
        formatDepartmentLabel(r.department),
        r.logged_hours.toFixed(2),
        r.time_at_work.toFixed(2),
        r.accuracy_pct.toFixed(1),
        r.trend > 0 ? `+${r.trend}` : String(r.trend),
        r.streak,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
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
  const [metric, setMetric] = useState<LeaderboardMetric>('logged_hours');
  const [showNoActivity, setShowNoActivity] = useState<boolean>(false);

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

  const handleExportCsv = () => {
    if (!data || data.rows.length === 0) return;
    const csv = buildLeaderboardCsv(data.rows);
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

  const tableRows = useMemo(() => (data?.rows ?? []).slice(3), [data?.rows]);
  const noActivityRows = data?.no_activity ?? [];
  const totalDelta = formatDeltaHours(data?.summary.team_total_hours_delta ?? 0);
  const avgDelta = formatDeltaHours(data?.summary.avg_hours_per_person_delta ?? 0);
  const animationKey = `${period}:${customRange.startDate}:${customRange.endDate}:${metric}:${department}`;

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
                value={metric}
                onValueChange={(val) => setMetric(val as LeaderboardMetric)}
                options={[
                  { value: 'logged_hours', label: 'Logged hours' },
                  { value: 'time_at_work', label: 'Time at work' },
                  { value: 'accuracy', label: 'Log accuracy %' },
                ]}
              />
            </div>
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
          ) : !data || (data.rows.length === 0 && noActivityRows.length === 0) ? (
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
          ) : (
            <div className="space-y-6">
              {/* Top Section: Podium (left) + Stat Cards (right) sharing one equal-height row */}
              {data.rows.length > 0 ? (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
                  <div className="lg:col-span-8">
                    <LeaderboardPodium
                      rows={data.rows}
                      metric={metric}
                      animationKey={animationKey}
                    />
                  </div>

                  <div className="lg:col-span-4 flex flex-col gap-4">
                    <KpiCard
                      className="flex-1"
                      label="Team total hours"
                      value={`${data.summary.team_total_hours.toFixed(1)}h`}
                      icon={Clock}
                      delta={totalDelta.text}
                      deltaType={totalDelta.type}
                      deltaContext="vs previous period"
                    />
                    <KpiCard
                      className="flex-1"
                      label="Average per person"
                      value={`${data.summary.avg_hours_per_person.toFixed(1)}h`}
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
                          ? `${data.summary.top_department.hours.toFixed(1)}h`
                          : undefined
                      }
                      deltaType="neutral"
                      deltaContext={data.summary.top_department ? 'logged in period' : undefined}
                    />
                  </div>
                </div>
              ) : (
                <div className="bg-surface border border-border rounded-lg shadow-xs">
                  <EmptyState
                    icon={Trophy}
                    title="No activity logged yet"
                    description="Team members with 0 logged hours and 0 hours at work are listed below."
                  />
                </div>
              )}

              {/* Ranks 4+ table */}
              {tableRows.length > 0 && <LeaderboardTable rows={tableRows} />}

              {/* Collapsed "No activity this period (N)" section */}
              {noActivityRows.length > 0 && (
                <div
                  data-testid="no-activity-section"
                  className="bg-surface border border-border rounded-lg shadow-xs overflow-hidden"
                >
                  <button
                    type="button"
                    aria-expanded={showNoActivity}
                    onClick={() => setShowNoActivity((prev) => !prev)}
                    className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-hover/60 transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2 text-ui font-medium text-fg-2">
                      {showNoActivity ? (
                        <ChevronDown size={16} className="text-fg-muted" aria-hidden="true" />
                      ) : (
                        <ChevronRight size={16} className="text-fg-muted" aria-hidden="true" />
                      )}
                      <span>No activity this period ({noActivityRows.length})</span>
                    </span>
                    <span className="text-caption text-fg-muted">Not ranked</span>
                  </button>

                  {showNoActivity && (
                    <div
                      data-testid="no-activity-list"
                      className="border-t border-border divide-y divide-border"
                    >
                      {noActivityRows.map((member) => (
                        <div
                          key={member.user_id}
                          className="px-4 py-3 flex items-center justify-between gap-3 text-ui"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Avatar name={member.name} src={member.avatar_url} size={30} />
                            <div className="min-w-0">
                              <div className="font-medium text-fg truncate">{member.name}</div>
                              <div className="text-caption text-fg-muted truncate">
                                {getRoleDisplayName(member.role)}
                              </div>
                            </div>
                          </div>
                          <span className="text-small text-fg-muted shrink-0">
                            {formatDepartmentLabel(member.department)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Sticky "Your rank" bar (hidden when caller is excluded or unranked) */}
      {!loading && !error && data?.me && (
        <YourRankBar
          me={data.me}
          metric={metric}
          onViewMyLogs={onNavigateToDailyLog}
        />
      )}
    </div>
  );
};
