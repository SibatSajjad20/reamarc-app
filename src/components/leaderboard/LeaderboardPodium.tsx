import React from 'react';
import { Crown, Flame, ArrowUp, ArrowDown, Minus, AlertTriangle } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/badge';
import { getRoleDisplayName } from '@/lib/roleLabel';
import { cn } from '@/lib/utils';
import type { LeaderboardMetric, LeaderboardRow } from '@/types/leaderboard';

interface LeaderboardPodiumProps {
  rows: LeaderboardRow[];
  metric: LeaderboardMetric;
}

export function formatMetricValue(row: LeaderboardRow, metric: LeaderboardMetric): string {
  if (metric === 'accuracy') {
    return `${row.accuracy_pct.toFixed(1)}%`;
  }
  const val = metric === 'time_at_work' ? row.time_at_work : row.logged_hours;
  return `${val.toFixed(1)}h`;
}

function TrendChip({ trend }: { trend: number }) {
  if (trend > 0) {
    return (
      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[11px] font-medium font-numeric tabular-nums bg-success-bg text-success-fg border border-success-bd">
        <ArrowUp size={11} aria-hidden="true" />
        +{trend}
      </span>
    );
  }
  if (trend < 0) {
    return (
      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[11px] font-medium font-numeric tabular-nums bg-danger-bg text-danger-fg border border-danger-bd">
        <ArrowDown size={11} aria-hidden="true" />
        {trend}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[11px] font-medium font-numeric tabular-nums bg-neutral-bg text-neutral-fg border border-neutral-bd">
      <Minus size={11} aria-hidden="true" />
      0
    </span>
  );
}

const CONFETTI_PIECES = [
  { left: '12%', top: '14%', color: 'bg-amber-400', rotate: 'rotate-12', size: 'w-1.5 h-1.5 rounded-full' },
  { left: '84%', top: '16%', color: 'bg-accent', rotate: '-rotate-12', size: 'w-1.5 h-1.5 rounded-full' },
  { left: '22%', top: '26%', color: 'bg-emerald-400', rotate: 'rotate-45', size: 'w-2 h-1 rounded-[1px]' },
  { left: '76%', top: '28%', color: 'bg-amber-300', rotate: '-rotate-45', size: 'w-2 h-1 rounded-[1px]' },
  { left: '9%', top: '42%', color: 'bg-sky-400', rotate: 'rotate-12', size: 'w-1 h-1 rounded-full' },
  { left: '90%', top: '38%', color: 'bg-rose-400', rotate: '-rotate-12', size: 'w-1 h-1 rounded-full' },
];

export const LeaderboardPodium: React.FC<LeaderboardPodiumProps> = ({ rows, metric }) => {
  const topThree = rows.slice(0, 3);
  if (topThree.length === 0) return null;

  // Visual podium order: 2nd, 1st, 3rd (when at least 2 entries exist).
  const orderedSlots: Array<{ row: LeaderboardRow; slot: 1 | 2 | 3 }> =
    topThree.length >= 3
      ? [
          { row: topThree[1], slot: 2 },
          { row: topThree[0], slot: 1 },
          { row: topThree[2], slot: 3 },
        ]
      : topThree.length === 2
      ? [
          { row: topThree[1], slot: 2 },
          { row: topThree[0], slot: 1 },
        ]
      : [{ row: topThree[0], slot: 1 }];

  return (
    <div
      data-testid="leaderboard-podium"
      className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end"
    >
      {orderedSlots.map(({ row, slot }) => {
        const isFirst = slot === 1;
        const isSecond = slot === 2;

        const medalLabel = `#${row.rank}`;
        const medalBadgeClass = isFirst
          ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300 border-amber-400/40'
          : isSecond
          ? 'bg-slate-400/15 text-slate-600 dark:text-slate-300 border-slate-400/40'
          : 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-400/40';

        const cardBorderClass = isFirst
          ? 'border-amber-400/60 dark:border-amber-400/40 shadow-[0_0_28px_-8px_rgba(245,158,11,0.38)] dark:shadow-[0_0_32px_-8px_rgba(251,191,36,0.28)]'
          : isSecond
          ? 'border-slate-300/80 dark:border-slate-600/60'
          : 'border-orange-300/80 dark:border-orange-700/50';

        const heightClass = isFirst
          ? 'md:min-h-[268px]'
          : isSecond
          ? 'md:min-h-[234px]'
          : 'md:min-h-[218px]';

        return (
          <div
            key={row.user_id}
            data-testid={`podium-slot-${slot}`}
            data-user-id={row.user_id}
            className={cn(
              'relative overflow-hidden bg-surface border rounded-xl p-4 flex flex-col items-center text-center justify-between transition-colors',
              cardBorderClass,
              heightClass,
              row.is_current_user && 'ring-2 ring-accent/40',
            )}
          >
            {/* Subtle confetti accents for 1st only; hidden/static when prefers-reduced-motion */}
            {isFirst && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 overflow-hidden motion-reduce:hidden"
              >
                {CONFETTI_PIECES.map((piece, idx) => (
                  <span
                    key={idx}
                    style={{ left: piece.left, top: piece.top }}
                    className={cn(
                      'absolute opacity-60 dark:opacity-50 animate-pulse',
                      piece.color,
                      piece.rotate,
                      piece.size,
                    )}
                  />
                ))}
              </div>
            )}

            {/* Top bar: rank pill & crown */}
            <div className="relative z-10 w-full flex items-center justify-between gap-2">
              <span
                className={cn(
                  'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold font-numeric tabular-nums border',
                  medalBadgeClass,
                )}
              >
                {isFirst && <Crown size={12} aria-hidden="true" />}
                {medalLabel}
              </span>
              {row.is_current_user && (
                <Badge variant="default" className="text-[10px] px-1.5 py-0">
                  You
                </Badge>
              )}
            </div>

            {/* Avatar + identity */}
            <div className="relative z-10 flex flex-col items-center mt-2">
              <div
                className={cn(
                  'rounded-lg p-0.5',
                  isFirst
                    ? 'bg-gradient-to-tr from-amber-500 via-yellow-300 to-amber-500'
                    : isSecond
                    ? 'bg-gradient-to-tr from-slate-400 via-slate-200 to-slate-400'
                    : 'bg-gradient-to-tr from-orange-500 via-amber-300 to-orange-500',
                )}
              >
                <Avatar
                  name={row.name}
                  src={row.avatar_url}
                  size={isFirst ? 52 : 44}
                  className="bg-surface"
                />
              </div>
              <div className="mt-2.5 text-ui font-semibold text-fg truncate max-w-[180px]" title={row.name}>
                {row.name}
              </div>
              <div className="text-caption text-fg-muted truncate max-w-[190px]">
                {getRoleDisplayName(row.role)} · {row.department}
              </div>
            </div>

            {/* Primary metric */}
            <div className="relative z-10 mt-3 flex items-center justify-center gap-1.5">
              <span
                className={cn(
                  'font-semibold text-fg font-numeric tabular-nums tracking-tight',
                  isFirst ? 'text-[26px] leading-8' : 'text-[22px] leading-7',
                )}
              >
                {formatMetricValue(row, metric)}
              </span>
              {row.missing_checkout_days > 0 && (
                <span
                  title={`${row.missing_checkout_days} day(s) missing checkout counted as 0h`}
                  className="text-warning-fg"
                >
                  <AlertTriangle size={14} />
                </span>
              )}
            </div>

            {/* Chips: streak + trend */}
            <div className="relative z-10 mt-3 flex items-center justify-center gap-1.5 flex-wrap">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium font-numeric tabular-nums bg-subtle text-fg-2 border border-border">
                <Flame size={11} className="text-amber-500" aria-hidden="true" />
                {row.streak}d streak
              </span>
              <TrendChip trend={row.trend} />
            </div>
          </div>
        );
      })}
    </div>
  );
};
