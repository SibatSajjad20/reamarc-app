import React from 'react';
import { ArrowUp, ArrowDown, Minus, Flame, AlertTriangle } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/badge';
import { getRoleDisplayName } from '@/lib/roleLabel';
import { cn } from '@/lib/utils';
import {
  formatDepartmentLabel,
  formatHoursHm,
  getOverLoggedHours,
  getUnderLoggedHours,
  isOverLogged,
  isUnderLogged,
} from './LeaderboardPodium';
import type { LeaderboardMetric, LeaderboardRow } from '@/types/leaderboard';

interface LeaderboardTableProps {
  rows: LeaderboardRow[];
  metric: LeaderboardMetric;
  showRawHours?: boolean;
}

const METRIC_LABELS: Record<LeaderboardMetric, string> = {
  shift_completion: 'Shift logged %',
  logged_hours: 'Logged hours',
  time_at_work: 'Time at work',
  accuracy: 'Log accuracy %',
};

export function getMetricLabel(metric: LeaderboardMetric): string {
  return METRIC_LABELS[metric] ?? 'Shift logged %';
}

export function getOrderedMetricColumns(
  metric: LeaderboardMetric,
  showHoursColumns: boolean,
): LeaderboardMetric[] {
  const base: LeaderboardMetric[] = showHoursColumns
    ? ['shift_completion', 'logged_hours', 'time_at_work', 'accuracy']
    : ['shift_completion', 'accuracy'];
  const active: LeaderboardMetric = base.includes(metric) ? metric : 'shift_completion';
  return [active, ...base.filter((m) => m !== active)];
}

function buildDaysTooltip(row: LeaderboardRow): string {
  const settled = row.settled_days ?? 0;
  const pending = row.pending_days ?? 0;
  const missed = row.missed_days ?? 0;
  const parts = [`${settled} finished day(s) counted`];
  if (pending > 0) {
    parts.push(`${pending} pending (today or waiting for checkout)`);
  }
  if (missed > 0) {
    parts.push(`${missed} missed`);
  }
  return parts.join('; ');
}

export const LeaderboardTable: React.FC<LeaderboardTableProps> = ({
  rows,
  metric,
  showRawHours = true,
}) => {
  if (rows.length === 0) return null;
  const showHoursColumns =
    showRawHours || rows.some((r) => r.logged_hours != null || r.time_at_work != null);
  const metricColumns = getOrderedMetricColumns(metric, showHoursColumns);
  const activeMetric = metricColumns[0];

  const renderMetricCell = (row: LeaderboardRow, col: LeaderboardMetric) => {
    const isActive = col === activeMetric;
    const activeCellClass = isActive ? 'bg-accent-soft/20' : undefined;

    if (col === 'shift_completion') {
      return (
        <td
          key={col}
          data-metric-col={col}
          data-active-metric={isActive ? 'true' : undefined}
          className={cn(
            'py-3 px-3 text-right font-semibold font-numeric tabular-nums text-fg',
            activeCellClass,
          )}
        >
          {(row.shift_completion_pct ?? 0).toFixed(1)}%
        </td>
      );
    }

    if (col === 'logged_hours') {
      return (
        <td
          key={col}
          data-metric-col={col}
          data-active-metric={isActive ? 'true' : undefined}
          className={cn(
            'py-3 px-3 text-right font-medium font-numeric tabular-nums',
            row.logged_hours != null ? 'text-fg' : 'text-fg-muted',
            activeCellClass,
          )}
          title={
            row.logged_hours == null
              ? 'Raw hours are hidden for other departments'
              : undefined
          }
        >
          {row.logged_hours != null ? formatHoursHm(row.logged_hours) : '—'}
        </td>
      );
    }

    if (col === 'time_at_work') {
      return (
        <td
          key={col}
          data-metric-col={col}
          data-active-metric={isActive ? 'true' : undefined}
          className={cn(
            'py-3 px-3 text-right font-numeric tabular-nums',
            row.time_at_work != null ? 'text-fg-2' : 'text-fg-muted',
            activeCellClass,
          )}
          title={
            row.time_at_work == null
              ? 'Raw hours are hidden for other departments'
              : undefined
          }
        >
          {row.time_at_work != null ? formatHoursHm(row.time_at_work) : '—'}
        </td>
      );
    }

    // accuracy
    const overHours = getOverLoggedHours(row);
    const overLogged = isOverLogged(row);
    const underHours = getUnderLoggedHours(row);
    const underLogged = isUnderLogged(row);
    const accClamped = Math.max(0, Math.min(100, row.accuracy_pct));
    const accBarColor =
      accClamped >= 90
        ? 'bg-success-dot'
        : accClamped >= 70
        ? 'bg-warning-dot'
        : 'bg-danger-dot';

    return (
      <td
        key={col}
        data-metric-col={col}
        data-active-metric={isActive ? 'true' : undefined}
        className={cn('py-3 px-3', activeCellClass)}
      >
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <div className="w-20 shrink-0 h-1.5 rounded-full bg-subtle overflow-hidden">
              <div
                className={cn('h-full rounded-full transition-all', accBarColor)}
                style={{ width: `${accClamped}%` }}
              />
            </div>
            <span className="text-small font-medium font-numeric tabular-nums text-fg-2 w-12 text-right">
              {row.accuracy_pct.toFixed(1)}%
            </span>
          </div>
          {(overLogged || underLogged) && (
            <div className="flex items-center gap-1.5 flex-wrap">
              {overLogged && (
                <span
                  data-testid={`over-logged-${row.user_id}`}
                  className="inline-flex items-center text-[11px] font-medium font-numeric tabular-nums text-warning-fg"
                >
                  Over-logged +{overHours.toFixed(1)}h
                </span>
              )}
              {underLogged && (
                <span
                  data-testid={`under-logged-${row.user_id}`}
                  className="inline-flex items-center text-[11px] font-medium font-numeric tabular-nums text-fg-muted"
                >
                  Under {underHours.toFixed(1)}h
                </span>
              )}
            </div>
          )}
        </div>
      </td>
    );
  };

  return (
    <div className="bg-surface border border-border rounded-lg overflow-hidden shadow-xs">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-border bg-subtle/60 text-caption font-medium text-fg-muted">
              <th className="py-3 pl-4 pr-3 w-16">Rank</th>
              <th className="py-3 px-3">Name</th>
              <th className="py-3 px-3">Department</th>
              {metricColumns.map((col) => {
                const isActive = col === activeMetric;
                const isAccuracy = col === 'accuracy';
                return (
                  <th
                    key={col}
                    data-metric-header={col}
                    data-active-metric={isActive ? 'true' : undefined}
                    className={cn(
                      'py-3 px-3',
                      isAccuracy ? 'w-52' : 'text-right',
                      isActive && 'bg-accent-soft/50 text-accent-text font-semibold',
                    )}
                  >
                    {METRIC_LABELS[col]}
                  </th>
                );
              })}
              <th className="py-3 px-3 text-right">Days</th>
              <th className="py-3 px-3 text-right w-24">Trend</th>
              <th className="py-3 pl-3 pr-4 text-right w-24">Streak</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border text-ui">
            {rows.map((row) => {
              const settled = row.settled_days ?? 0;
              const pending = row.pending_days ?? 0;

              return (
                <tr
                  key={row.user_id}
                  data-testid={`leaderboard-row-${row.user_id}`}
                  data-current-user={row.is_current_user ? 'true' : undefined}
                  className={cn(
                    'transition-colors hover:bg-hover/60',
                    row.is_current_user && 'bg-accent-soft/70 hover:bg-accent-soft',
                  )}
                >
                  <td
                    className={cn(
                      'py-3 pl-4 pr-3 font-semibold font-numeric tabular-nums text-fg-2',
                      row.is_current_user && 'border-l-2 border-l-accent text-accent-text',
                    )}
                  >
                    #{row.rank}
                  </td>
                  <td className="py-3 px-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar name={row.name} src={row.avatar_url} size={32} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-medium text-fg">{row.name}</span>
                          {row.is_current_user && (
                            <Badge variant="default" className="text-[10px] px-1.5 py-0">
                              You
                            </Badge>
                          )}
                        </div>
                        <div className="text-caption text-fg-muted leading-snug line-clamp-2">
                          {getRoleDisplayName(row.role)}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-3 text-fg-2">
                    {formatDepartmentLabel(row.department)}
                  </td>
                  {metricColumns.map((col) => renderMetricCell(row, col))}
                  <td
                    data-testid={`days-${row.user_id}`}
                    title={buildDaysTooltip(row)}
                    className="py-3 px-3 text-right text-small font-numeric tabular-nums text-fg-2 whitespace-nowrap"
                  >
                    <span className="inline-flex items-center justify-end gap-1">
                      <span>
                        {settled} counted
                        {pending > 0 ? ` · ${pending} pending` : ''}
                      </span>
                      {row.missing_checkout_days > 0 && (
                        <span
                          data-testid={`missing-checkout-${row.user_id}`}
                          title={`Includes ${row.missing_checkout_days} day(s) without checkout`}
                          className="text-warning-fg shrink-0"
                        >
                          <AlertTriangle size={13} aria-label="Missing checkout warning" />
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="py-3 px-3 text-right">
                    {row.trend > 0 ? (
                      <span className="inline-flex items-center justify-end gap-0.5 text-small font-medium font-numeric tabular-nums text-success-fg">
                        <ArrowUp size={13} aria-hidden="true" />
                        +{row.trend}
                      </span>
                    ) : row.trend < 0 ? (
                      <span className="inline-flex items-center justify-end gap-0.5 text-small font-medium font-numeric tabular-nums text-danger-fg">
                        <ArrowDown size={13} aria-hidden="true" />
                        {row.trend}
                      </span>
                    ) : (
                      <span className="inline-flex items-center justify-end gap-0.5 text-small font-numeric tabular-nums text-fg-muted">
                        <Minus size={13} aria-hidden="true" />
                        0
                      </span>
                    )}
                  </td>
                  <td className="py-3 pl-3 pr-4 text-right">
                    {row.streak >= 1 ? (
                      <span
                        data-testid={`streak-${row.user_id}`}
                        className="inline-flex items-center justify-end gap-1 text-small font-medium font-numeric tabular-nums text-fg-2"
                      >
                        <Flame size={13} className="text-amber-500" aria-hidden="true" />
                        {row.streak}d
                      </span>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
