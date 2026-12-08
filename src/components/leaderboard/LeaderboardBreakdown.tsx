import React, { useMemo } from 'react';
import { cn } from '@/lib/utils';
import {
  formatHoursHm,
  getOverLoggedHours,
} from './LeaderboardPodium';
import type { LeaderboardRow } from '@/types/leaderboard';

function fmtHours(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  if (Math.round(value * 60) <= 0) return '—';
  return formatHoursHm(value);
}

function meanHours(values: Array<number | null | undefined>): number | null {
  const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (nums.length === 0) return null;
  return nums.reduce((sum, v) => sum + v, 0) / nums.length;
}

export function accuracyPillTone(pct: number): 'success' | 'warning' | 'danger' {
  if (pct >= 90) return 'success';
  if (pct >= 75) return 'warning';
  return 'danger';
}

export function LeaderboardBreakdown({
  row,
  showRawHours,
}: {
  row: LeaderboardRow;
  showRawHours: boolean;
}) {
  const days = row.days ?? [];
  const showHours = showRawHours || row.logged_hours != null || row.time_at_work != null;
  const countedDays = useMemo(
    () => days.filter((d) => d.counts_toward_shift),
    [days],
  );
  const averages = useMemo(() => {
    if (countedDays.length === 0) return null;
    return {
      count: countedDays.length,
      expected: meanHours(countedDays.map((d) => d.expected_hours)),
      logged: meanHours(countedDays.map((d) => d.logged_hours)),
      atWork: meanHours(countedDays.map((d) => d.at_work_hours)),
    };
  }, [countedDays]);
  const overHours = getOverLoggedHours(row);
  const pillTone = accuracyPillTone(row.accuracy_pct);

  return (
    <div
      data-testid={`leaderboard-breakdown-${row.user_id}`}
      className="px-4 sm:px-5 py-4 bg-subtle/40 border-t border-border space-y-3"
    >
          <div
            data-testid={`breakdown-strip-${row.user_id}`}
            className="flex flex-wrap items-center gap-x-4 gap-y-2 text-caption font-numeric tabular-nums text-fg-2"
          >
            <span>
              Logged{' '}
              <span className="font-semibold text-fg">{fmtHours(row.logged_hours)}</span>
            </span>
            <span>
              Time at work{' '}
              <span className="font-semibold text-fg">{fmtHours(row.time_at_work)}</span>
            </span>
            <span>
              Expected{' '}
              <span className="font-semibold text-fg">{fmtHours(row.expected_hours)}</span>
            </span>
            <span
              data-testid={`accuracy-pill-${row.user_id}`}
              title="Log accuracy vs time at work — not the same as Shift logged %"
              className={cn(
                'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold font-numeric tabular-nums',
                pillTone === 'success' && 'bg-success-bg text-success-fg border-success-bd',
                pillTone === 'warning' && 'bg-warning-bg text-warning-fg border-warning-bd',
                pillTone === 'danger' && 'bg-danger-bg text-danger-fg border-danger-bd',
              )}
            >
              Accuracy {row.accuracy_pct.toFixed(1)}%
            </span>
            {overHours >= 0.1 && (
              <span
                data-testid={`over-logged-${row.user_id}`}
                className="inline-flex items-center text-[11px] font-medium font-numeric tabular-nums text-warning-fg"
              >
                +{overHours.toFixed(1)}h
              </span>
            )}
          </div>

      {days.length === 0 ? (
        <p className="text-caption text-fg-muted">No days in this range yet.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border bg-surface">
          <table className="w-full text-left text-caption">
            <thead>
              <tr className="border-b border-border text-fg-muted">
                <th className="py-2 pl-3 pr-2 font-medium">Date</th>
                <th className="py-2 px-2 font-medium">What counted</th>
                {showHours && (
                  <>
                    <th className="py-2 px-2 font-medium text-right">Expected</th>
                    <th className="py-2 px-2 font-medium text-right">Logged</th>
                    <th className="py-2 px-2 font-medium text-right">At work</th>
                  </>
                )}
                <th className="py-2 pl-2 pr-3 font-medium text-right">In shift %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {days.map((d) => (
                <tr key={d.date} data-testid={`breakdown-day-${row.user_id}-${d.date}`}>
                  <td className="py-2 pl-3 pr-2 font-numeric tabular-nums text-fg whitespace-nowrap">
                    {d.date}
                  </td>
                  <td className="py-2 px-2 text-fg-2">{d.label}</td>
                  {showHours && (
                    <>
                      <td className="py-2 px-2 text-right font-numeric tabular-nums">
                        {fmtHours(d.expected_hours)}
                      </td>
                      <td className="py-2 px-2 text-right font-numeric tabular-nums">
                        {fmtHours(d.logged_hours)}
                      </td>
                      <td className="py-2 px-2 text-right font-numeric tabular-nums">
                        {fmtHours(d.at_work_hours)}
                      </td>
                    </>
                  )}
                  <td className="py-2 pl-2 pr-3 text-right text-fg-2">
                    {d.counts_toward_shift ? 'Yes' : 'No'}
                  </td>
                </tr>
              ))}
            </tbody>
            {averages && (
              <tfoot>
                <tr
                  data-testid={`breakdown-avg-row-${row.user_id}`}
                  className="border-t border-border bg-subtle/60 font-medium"
                >
                  <td className="py-2 pl-3 pr-2 text-fg">Average</td>
                  <td className="py-2 px-2 text-fg-2">
                    {averages.count} counted {averages.count === 1 ? 'day' : 'days'}
                  </td>
                  {showHours && (
                    <>
                      <td className="py-2 px-2 text-right font-numeric tabular-nums">
                        {fmtHours(averages.expected)}
                      </td>
                      <td className="py-2 px-2 text-right font-numeric tabular-nums">
                        {fmtHours(averages.logged)}
                      </td>
                      <td className="py-2 px-2 text-right font-numeric tabular-nums">
                        {fmtHours(averages.atWork)}
                      </td>
                    </>
                  )}
                  <td className="py-2 pl-2 pr-3 text-right text-fg-muted">—</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
    </div>
  );
}
