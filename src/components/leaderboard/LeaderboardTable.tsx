import React, { useState } from 'react';
import { ArrowUp, ArrowDown, Minus, Flame, AlertTriangle, ChevronDown } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/badge';
import { getRoleDisplayName } from '@/lib/roleLabel';
import { cn } from '@/lib/utils';
import {
  formatDepartmentLabel,
  formatHoursHm,
} from './LeaderboardPodium';
import { LeaderboardBreakdown } from './LeaderboardBreakdown';
import type { LeaderboardMetric, LeaderboardRow } from '@/types/leaderboard';

interface LeaderboardTableProps {
  rows: LeaderboardRow[];
  metric?: LeaderboardMetric;
  showRawHours?: boolean;
  expandedUserId?: string | null;
  onExpandedUserIdChange?: (userId: string | null) => void;
}

export function getMetricLabel(_metric?: LeaderboardMetric): string {
  return 'Shift logged %';
}

function ShiftCoverageBar({ row }: { row: LeaderboardRow }) {
  const covered = Math.max(0, Math.min(100, row.shift_completion_pct ?? 0));
  const expected = row.expected_hours;
  const atWork = row.time_at_work;
  const showTick = expected != null && expected > 0 && atWork != null;
  const tickPct = showTick ? Math.max(0, Math.min(100, (atWork / expected) * 100)) : null;

  const uncovered = Math.max(0, 100 - covered);

  return (
    <div
      data-testid={`coverage-bar-${row.user_id}`}
      className="flex flex-col items-end gap-1.5 min-w-[160px]"
    >
      <span className="font-semibold font-numeric tabular-nums text-fg">
        {covered.toFixed(1)}%
      </span>
      <div className="relative w-full h-4">
        <div
          className="absolute inset-x-0 top-1/2 flex h-2.5 w-full -translate-y-1/2 overflow-hidden rounded-full border border-border-strong"
          aria-hidden="true"
        >
          <div
            data-testid={`coverage-fill-${row.user_id}`}
            className="h-full shrink-0 bg-success-dot"
            style={{ width: `${covered}%` }}
            title="Logged toward shift"
          />
          {uncovered > 0 && (
            <div
              data-testid={`coverage-uncovered-${row.user_id}`}
              className="h-full min-w-0 flex-1"
              title="Uncovered shift"
              style={{
                backgroundColor: 'var(--color-border-strong)',
                backgroundImage:
                  'repeating-linear-gradient(-45deg, var(--color-fg-muted) 0 2px, var(--color-border-strong) 2px 6px)',
              }}
            />
          )}
        </div>
        {tickPct != null && (
          <span
            data-testid={`coverage-tick-${row.user_id}`}
            title={`Punch-out / time at work ${formatHoursHm(atWork ?? 0)} — not uncovered shift`}
            className="absolute top-1/2 z-[1] h-3 w-3 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] bg-warning-dot ring-2 ring-surface"
            style={{ left: `${tickPct}%` }}
          />
        )}
      </div>
    </div>
  );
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
  showRawHours = true,
  expandedUserId,
  onExpandedUserIdChange,
}) => {
  const [internalExpanded, setInternalExpanded] = useState<string | null>(null);
  const expandedId = expandedUserId !== undefined ? expandedUserId : internalExpanded;
  const setExpanded = (next: string | null) => {
    if (onExpandedUserIdChange) onExpandedUserIdChange(next);
    else setInternalExpanded(next);
  };

  if (rows.length === 0) return null;
  const colCount = 8;

  return (
    <div className="bg-surface border border-border rounded-lg overflow-hidden shadow-xs">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-border bg-subtle/60 text-caption font-medium text-fg-muted">
              <th className="py-3 pl-3 pr-1 w-8" aria-label="Expand" />
              <th className="py-3 pl-1 pr-3 w-16">Rank</th>
              <th className="py-3 px-3">Name</th>
              <th className="py-3 px-3">Department</th>
              <th
                data-metric-header="shift_completion"
                data-active-metric="true"
                className="py-3 px-3 text-right w-44 bg-accent-soft/50 text-accent-text font-semibold"
              >
                Shift logged %
              </th>
              <th className="py-3 px-3 text-right">Days</th>
              <th className="py-3 px-3 text-right w-24">Trend</th>
              <th className="py-3 pl-3 pr-4 text-right w-24">Streak</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border text-ui">
            {rows.map((row) => {
              const settled = row.settled_days ?? 0;
              const pending = row.pending_days ?? 0;
              const canExpand = row.can_expand === true;
              const isExpanded = canExpand && expandedId === row.user_id;

              return (
                <React.Fragment key={row.user_id}>
                <tr
                  data-testid={`leaderboard-row-${row.user_id}`}
                  data-current-user={row.is_current_user ? 'true' : undefined}
                  data-expandable={canExpand ? 'true' : 'false'}
                  data-expanded={isExpanded ? 'true' : undefined}
                  className={cn(
                    'transition-colors hover:bg-hover/60',
                    canExpand && 'cursor-pointer',
                    row.is_current_user && 'bg-accent-soft/70 hover:bg-accent-soft',
                  )}
                  onClick={
                    canExpand
                      ? () => setExpanded(isExpanded ? null : row.user_id)
                      : undefined
                  }
                >
                  <td className="py-3 pl-3 pr-1">
                    {canExpand ? (
                      <ChevronDown
                        size={16}
                        aria-hidden="true"
                        className={cn(
                          'text-fg-muted transition-transform',
                          isExpanded && 'rotate-180',
                        )}
                      />
                    ) : null}
                  </td>
                  <td
                    className={cn(
                      'py-3 pl-1 pr-3 font-semibold font-numeric tabular-nums text-fg-2',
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
                  <td
                    data-metric-col="shift_completion"
                    data-active-metric="true"
                    className="py-3 px-3 bg-accent-soft/20"
                  >
                    <ShiftCoverageBar row={row} />
                  </td>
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
                    {row.trend == null ? (
                      <span className="inline-flex items-center justify-end gap-0.5 text-small font-numeric tabular-nums text-fg-muted">
                        New
                      </span>
                    ) : row.trend > 0 ? (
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
                        Same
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
                {isExpanded && (
                  <tr data-testid={`leaderboard-row-detail-${row.user_id}`}>
                    <td colSpan={colCount} className="p-0">
                      <LeaderboardBreakdown
                        row={row}
                        showRawHours={showRawHours}
                      />
                    </td>
                  </tr>
                )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
