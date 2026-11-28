import React, { useEffect, useState } from 'react';
import { Crown, Flame, ArrowUp, ArrowDown, Minus, AlertTriangle } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/badge';
import { getRoleDisplayName } from '@/lib/roleLabel';
import { cn } from '@/lib/utils';
import { ConfettiCanvas } from './ConfettiCanvas';
import type { LeaderboardMetric, LeaderboardRow } from '@/types/leaderboard';

interface LeaderboardPodiumProps {
  rows: LeaderboardRow[];
  metric: LeaderboardMetric;
  animationKey: string;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function formatDepartmentLabel(dept?: string | null): string {
  const clean = (dept || '').trim();
  if (!clean || clean.toLowerCase() === 'all' || clean.toLowerCase() === 'unassigned') {
    return '—';
  }
  return clean;
}

export function isOverLogged(row: LeaderboardRow): boolean {
  return row.time_at_work > 0 && row.logged_hours > row.time_at_work;
}

export function formatMetricValue(row: LeaderboardRow, metric: LeaderboardMetric, overrideVal?: number): string {
  if (metric === 'accuracy') {
    if (isOverLogged(row)) {
      const over = row.logged_hours - row.time_at_work;
      return `Over-logged +${over.toFixed(1)}h`;
    }
    const v = overrideVal !== undefined ? overrideVal : row.accuracy_pct;
    return `${v.toFixed(1)}%`;
  }
  const raw = metric === 'time_at_work' ? row.time_at_work : row.logged_hours;
  const v = overrideVal !== undefined ? overrideVal : raw;
  return `${v.toFixed(1)}h`;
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

export const LeaderboardPodium: React.FC<LeaderboardPodiumProps> = ({
  rows,
  metric,
  animationKey,
}) => {
  const topThree = rows.slice(0, 3);
  const firstRow = topThree[0];

  const reduced = prefersReducedMotion();
  const [entered, setEntered] = useState<boolean>(reduced);
  const [showConfetti, setShowConfetti] = useState<boolean>(false);
  const [firstCountVal, setFirstCountVal] = useState<number>(() => {
    if (!firstRow) return 0;
    return metric === 'accuracy'
      ? firstRow.accuracy_pct
      : metric === 'time_at_work'
      ? firstRow.time_at_work
      : firstRow.logged_hours;
  });

  // Trigger staggered podium rise, confetti burst, and 1st-place count-up on mount & period/metric change.
  useEffect(() => {
    if (!firstRow) return;
    const isReduced = prefersReducedMotion();
    const targetVal =
      metric === 'accuracy'
        ? firstRow.accuracy_pct
        : metric === 'time_at_work'
        ? firstRow.time_at_work
        : firstRow.logged_hours;

    if (isReduced) {
      setEntered(true);
      setShowConfetti(false);
      setFirstCountVal(targetVal);
      return;
    }

    setEntered(false);
    setShowConfetti(true);
    setFirstCountVal(0);

    let rafEnter = 0;
    let rafCount = 0;
    let countTimer = 0;

    rafEnter = window.requestAnimationFrame(() => {
      rafEnter = window.requestAnimationFrame(() => {
        setEntered(true);
      });
    });

    // Count up 1st place value over 600ms starting once 1st card begins rising.
    countTimer = window.setTimeout(() => {
      const duration = 600;
      const start = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        setFirstCountVal(targetVal * eased);
        if (t < 1) {
          rafCount = window.requestAnimationFrame(step);
        } else {
          setFirstCountVal(targetVal);
        }
      };
      rafCount = window.requestAnimationFrame(step);
    }, 200);

    return () => {
      window.cancelAnimationFrame(rafEnter);
      window.cancelAnimationFrame(rafCount);
      window.clearTimeout(countTimer);
    };
  }, [animationKey, firstRow?.user_id, firstRow?.logged_hours, firstRow?.time_at_work, firstRow?.accuracy_pct, metric]);

  if (topThree.length === 0) return null;

  // Visual podium order: 2nd, 1st, 3rd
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
      className="h-full bg-surface border border-border rounded-lg p-4 shadow-xs flex flex-col justify-end"
    >
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end flex-1">
        {orderedSlots.map(({ row, slot }) => {
          const isFirst = slot === 1;
          const isSecond = slot === 2;

          // Staggered rise: 3rd (0ms) -> 2nd (110ms) -> 1st (220ms)
          const delayMs = slot === 3 ? 0 : slot === 2 ? 110 : 220;
          const risePx = slot === 1 ? 24 : slot === 2 ? 18 : 14;

          const cardBorderClass = isFirst
            ? 'border-amber-400/70 dark:border-amber-400/45 shadow-[0_0_24px_-8px_rgba(245,158,11,0.38)] dark:shadow-[0_0_28px_-8px_rgba(251,191,36,0.26)]'
            : isSecond
            ? 'border-slate-300/90 dark:border-slate-600/70'
            : 'border-orange-300/90 dark:border-orange-700/60';

          const stepStyleClass = isFirst
            ? 'h-12 bg-gradient-to-b from-amber-400/30 to-amber-500/15 dark:from-amber-400/25 dark:to-amber-500/10 border-amber-400/60 dark:border-amber-400/40 text-amber-700 dark:text-amber-300'
            : isSecond
            ? 'h-9 bg-gradient-to-b from-slate-300/45 to-slate-400/15 dark:from-slate-500/30 dark:to-slate-600/10 border-slate-300/80 dark:border-slate-600/60 text-slate-600 dark:text-slate-300'
            : 'h-6 bg-gradient-to-b from-orange-400/30 to-orange-500/15 dark:from-orange-500/25 dark:to-orange-600/10 border-orange-300/80 dark:border-orange-700/50 text-orange-700 dark:text-orange-300';

          const overLogged = metric === 'accuracy' && isOverLogged(row);
          const displayMetric = isFirst
            ? formatMetricValue(row, metric, overLogged ? undefined : firstCountVal)
            : formatMetricValue(row, metric);

          return (
            <div
              key={row.user_id}
              data-testid={`podium-slot-${slot}`}
              data-user-id={row.user_id}
              style={{
                transform: entered ? 'translate3d(0, 0, 0)' : `translate3d(0, ${risePx}px, 0)`,
                opacity: entered ? 1 : 0,
                transition: reduced
                  ? 'none'
                  : `transform 400ms cubic-bezier(0.2, 0, 0, 1) ${delayMs}ms, opacity 400ms cubic-bezier(0.2, 0, 0, 1) ${delayMs}ms`,
              }}
              className="relative flex flex-col justify-end h-full motion-reduce:transform-none motion-reduce:opacity-100 motion-reduce:transition-none"
            >
              {/* Confetti burst behind 1st place card only; removed from DOM once done */}
              {isFirst && showConfetti && !reduced && (
                <ConfettiCanvas
                  key={animationKey}
                  onDone={() => setShowConfetti(false)}
                />
              )}

              {/* Card */}
              <div
                className={cn(
                  'relative z-10 bg-surface border rounded-t-lg p-4 flex flex-col items-center text-center justify-between',
                  cardBorderClass,
                  row.is_current_user && 'ring-2 ring-accent/40',
                )}
              >
                {/* "You" badge top-right if current user */}
                {row.is_current_user && (
                  <div className="absolute top-2.5 right-2.5">
                    <Badge variant="default" className="text-[10px] px-1.5 py-0">
                      You
                    </Badge>
                  </div>
                )}

                {/* Crown above 1st place avatar */}
                <div className="flex flex-col items-center">
                  {isFirst ? (
                    <Crown
                      size={20}
                      aria-hidden="true"
                      className="text-amber-500 dark:text-amber-400 mb-1 drop-shadow-xs"
                    />
                  ) : (
                    <div className="h-3" aria-hidden="true" />
                  )}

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
                      size={isFirst ? 60 : 44}
                      className="bg-surface"
                    />
                  </div>

                  <div className="mt-2.5 text-ui font-semibold text-fg leading-snug line-clamp-2 break-words">
                    {row.name}
                  </div>
                  <div className="mt-0.5 text-caption text-fg-muted leading-snug line-clamp-2 break-words">
                    {getRoleDisplayName(row.role)} · {formatDepartmentLabel(row.department)}
                  </div>
                </div>

                {/* Primary metric */}
                <div className="mt-3 flex items-center justify-center gap-1.5">
                  <span
                    className={cn(
                      'font-semibold font-numeric tabular-nums tracking-tight',
                      overLogged
                        ? 'text-small text-warning-fg'
                        : isFirst
                        ? 'text-[26px] leading-8 text-fg'
                        : 'text-[22px] leading-7 text-fg',
                    )}
                  >
                    {displayMetric}
                  </span>
                  {metric === 'time_at_work' && row.missing_checkout_days > 0 && (
                    <span
                      data-testid={`podium-missing-checkout-${row.user_id}`}
                      title={`Includes ${row.missing_checkout_days} day(s) without checkout`}
                      className="text-warning-fg shrink-0"
                    >
                      <AlertTriangle size={14} aria-label="Missing checkout warning" />
                    </span>
                  )}
                </div>

                {/* Chips: streak (only when >= 1) + trend */}
                <div className="mt-3 flex items-center justify-center gap-1.5 flex-wrap">
                  {row.streak >= 1 && (
                    <span
                      data-testid={`podium-streak-${row.user_id}`}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium font-numeric tabular-nums bg-subtle text-fg-2 border border-border"
                    >
                      <Flame size={11} className="text-amber-500" aria-hidden="true" />
                      {row.streak}d
                    </span>
                  )}
                  <TrendChip trend={row.trend} />
                </div>
              </div>

              {/* Real podium step underneath the card */}
              <div
                data-testid={`podium-step-${slot}`}
                className={cn(
                  'relative z-10 border border-t-0 rounded-b-lg flex items-center justify-center font-bold font-numeric tabular-nums text-base select-none',
                  stepStyleClass,
                )}
              >
                {row.rank}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
