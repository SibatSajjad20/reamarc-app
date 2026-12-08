import React, { useEffect, useState } from 'react';
import { Crown, Flame, ArrowUp, ArrowDown, AlertTriangle } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/badge';
import { getRoleDisplayName } from '@/lib/roleLabel';
import { cn } from '@/lib/utils';
import { ConfettiCanvas } from './ConfettiCanvas';
import type { LeaderboardMetric, LeaderboardPeriod, LeaderboardRow } from '@/types/leaderboard';

interface LeaderboardPodiumProps {
  rows: LeaderboardRow[];
  metric: LeaderboardMetric;
  period?: LeaderboardPeriod;
  animationKey: string;
  onSelectPerson?: (userId: string) => void;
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

export const MAX_PODIUM_PEOPLE_PER_STEP = 3;

export interface PodiumGroup {
  rank: number;
  people: LeaderboardRow[];
  totalInGroup: number;
}

export function groupPodium(rows: LeaderboardRow[]): {
  groups: PodiumGroup[];
  tableRows: LeaderboardRow[];
} {
  const groups: PodiumGroup[] = [];
  const shownIds = new Set<string>();

  for (const rank of [1, 2, 3]) {
    const matching = rows.filter((r) => r.rank === rank);
    if (matching.length === 0) continue;
    const people = matching.slice(0, MAX_PODIUM_PEOPLE_PER_STEP);
    for (const p of people) {
      shownIds.add(p.user_id);
    }
    groups.push({
      rank,
      people,
      totalInGroup: matching.length,
    });
  }

  const tableRows = rows.filter((r) => !shownIds.has(r.user_id));
  return { groups, tableRows };
}

export function getOverLoggedHours(row: LeaderboardRow): number {
  if (typeof row.over_logged_hours === 'number' && row.over_logged_hours > 0) {
    return row.over_logged_hours;
  }
  if (
    row.over_logged_hours === undefined &&
    row.time_at_work != null &&
    row.logged_hours != null &&
    row.time_at_work > 0 &&
    row.logged_hours > row.time_at_work
  ) {
    return row.logged_hours - row.time_at_work;
  }
  return 0;
}

export function isOverLogged(row: LeaderboardRow): boolean {
  const over = getOverLoggedHours(row);
  return Math.round(over * 10) / 10 >= 0.1;
}

export function getUnderLoggedHours(row: LeaderboardRow): number {
  if (row.under_logged_hours === null) {
    return 0;
  }
  if (typeof row.under_logged_hours === 'number' && row.under_logged_hours > 0) {
    return row.under_logged_hours;
  }
  if (
    row.under_logged_hours === undefined &&
    row.time_at_work != null &&
    row.logged_hours != null &&
    row.time_at_work > row.logged_hours
  ) {
    return row.time_at_work - row.logged_hours;
  }
  return 0;
}

export function isUnderLogged(row: LeaderboardRow): boolean {
  const under = getUnderLoggedHours(row);
  return Math.round(under * 10) / 10 >= 0.1;
}

export function formatHoursHm(hours: number): string {
  const totalMins = Math.max(0, Math.round((Number(hours) || 0) * 60));
  const h = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

export function formatOrdinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  const mod10 = n % 10;
  if (mod10 === 1) return `${n}st`;
  if (mod10 === 2) return `${n}nd`;
  if (mod10 === 3) return `${n}rd`;
  return `${n}th`;
}

export function formatMetricValue(
  row: LeaderboardRow,
  metric: LeaderboardMetric,
  overrideVal?: number,
): string {
  if (metric === 'shift_completion') {
    const v = overrideVal !== undefined ? overrideVal : (row.shift_completion_pct ?? 0);
    return `${v.toFixed(1)}%`;
  }
  if (metric === 'accuracy') {
    const v = overrideVal !== undefined ? overrideVal : row.accuracy_pct;
    return `${v.toFixed(1)}%`;
  }
  const raw = metric === 'time_at_work' ? (row.time_at_work ?? 0) : (row.logged_hours ?? 0);
  const v = overrideVal !== undefined ? overrideVal : raw;
  return formatHoursHm(v);
}

function metricCaption(metric: LeaderboardMetric, period?: LeaderboardPeriod): string {
  const scope = period === 'month' ? 'this month' : period === 'custom' ? 'in range' : 'this week';
  if (metric === 'shift_completion') return `of shift logged ${scope}`;
  if (metric === 'time_at_work') return `at work ${scope}`;
  if (metric === 'accuracy') return `accuracy ${scope}`;
  return `logged ${scope}`;
}

function TrendChip({ trend }: { trend: number | null }) {
  if (trend == null) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-subtle text-fg-muted border border-border">
        New
      </span>
    );
  }
  if (trend > 0) {
    return (
      <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-medium font-numeric tabular-nums bg-success-bg text-success-fg border border-success-bd">
        <ArrowUp size={11} aria-hidden="true" />
        {trend}
      </span>
    );
  }
  if (trend < 0) {
    return (
      <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-medium font-numeric tabular-nums bg-danger-bg text-danger-fg border border-danger-bd">
        <ArrowDown size={11} aria-hidden="true" />
        {Math.abs(trend)}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-subtle text-fg-muted border border-border">
      Same place
    </span>
  );
}

export const LeaderboardPodium: React.FC<LeaderboardPodiumProps> = ({
  rows,
  metric,
  period = 'week',
  animationKey,
  onSelectPerson,
}) => {
  const { groups } = groupPodium(rows);
  const firstGroup = groups.find((g) => g.rank === 1) ?? groups[0];
  const firstRow = firstGroup?.people[0];

  const reduced = prefersReducedMotion();
  const [entered, setEntered] = useState<boolean>(reduced);
  const [showConfetti, setShowConfetti] = useState<boolean>(false);
  const [firstCountVal, setFirstCountVal] = useState<number>(() => {
    if (!firstRow) return 0;
    return metric === 'shift_completion'
      ? (firstRow.shift_completion_pct ?? 0)
      : metric === 'accuracy'
      ? firstRow.accuracy_pct
      : metric === 'time_at_work'
      ? (firstRow.time_at_work ?? 0)
      : (firstRow.logged_hours ?? 0);
  });

  // Trigger staggered podium rise, confetti burst, and 1st-place count-up on mount & period/metric change.
  useEffect(() => {
    if (!firstRow) return;
    const isReduced = prefersReducedMotion();
    const targetVal =
      metric === 'shift_completion'
        ? (firstRow.shift_completion_pct ?? 0)
        : metric === 'accuracy'
        ? firstRow.accuracy_pct
        : metric === 'time_at_work'
        ? (firstRow.time_at_work ?? 0)
        : (firstRow.logged_hours ?? 0);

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

    // Count up 1st place value over 600ms starting once 1st slot begins rising.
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
  }, [
    animationKey,
    firstGroup?.rank,
    firstRow?.user_id,
    firstRow?.shift_completion_pct,
    firstRow?.logged_hours,
    firstRow?.time_at_work,
    firstRow?.accuracy_pct,
    metric,
  ]);

  if (groups.length === 0) return null;

  // Visual podium order: 2nd, 1st, 3rd (2 groups: 2nd then 1st; 1 group: just 1st)
  const orderedGroups: PodiumGroup[] =
    groups.length >= 3
      ? [groups[1], groups[0], groups[2]]
      : groups.length === 2
      ? [groups[1], groups[0]]
      : [groups[0]];

  return (
    <div
      data-testid="leaderboard-podium"
      className="relative h-full bg-surface border border-border rounded-xl shadow-xs overflow-hidden flex flex-col justify-end px-4 sm:px-6 pt-5 pb-0"
    >
      {/* Soft warm gold radial glow behind 1st place (matches reference stage) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_360px_230px_at_50%_18%,rgba(251,191,36,0.20),transparent_72%)] dark:bg-[radial-gradient(ellipse_360px_230px_at_50%_18%,rgba(251,191,36,0.12),transparent_72%)]"
      />

      <div className="relative z-10 grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-5 items-end flex-1">
        {orderedGroups.map((group) => {
          const slot = group.rank;
          const isFirst = slot === 1;
          const isSecond = slot === 2;
          const isJoint = group.totalInGroup > 1;
          const leadPerson = group.people[0];

          // Staggered rise: 3rd (0ms) -> 2nd (110ms) -> 1st (220ms)
          const delayMs = slot === 3 ? 0 : slot === 2 ? 110 : 220;
          const risePx = slot === 1 ? 26 : slot === 2 ? 18 : 14;

          const avatarRingClass = isFirst
            ? 'ring-[3px] ring-amber-400/90 dark:ring-amber-400/75 shadow-[0_0_28px_rgba(245,158,11,0.35)] dark:shadow-[0_0_28px_rgba(251,191,36,0.25)]'
            : isSecond
            ? 'ring-[2.5px] ring-slate-400/80 dark:ring-slate-400/60 shadow-xs'
            : 'ring-[2.5px] ring-amber-700/55 dark:ring-orange-400/55 shadow-xs';

          const avatarToneClass = isFirst
            ? 'bg-amber-100/90 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200'
            : isSecond
            ? 'bg-slate-100 text-slate-700 dark:bg-slate-700/40 dark:text-slate-200'
            : 'bg-orange-100/80 text-amber-900 dark:bg-orange-500/20 dark:text-orange-200';

          const stepStyleClass = isFirst
            ? 'h-[76px] bg-gradient-to-b from-amber-100/90 to-amber-200/50 dark:from-amber-400/22 dark:to-amber-500/10 border-amber-300/80 dark:border-amber-400/40 text-amber-900 dark:text-amber-200'
            : isSecond
            ? 'h-[56px] bg-gradient-to-b from-slate-100/95 to-slate-200/50 dark:from-slate-500/25 dark:to-slate-600/10 border-slate-300/80 dark:border-slate-500/45 text-slate-700 dark:text-slate-200'
            : 'h-[44px] bg-gradient-to-b from-orange-100/85 to-orange-200/45 dark:from-orange-500/22 dark:to-orange-600/10 border-orange-300/75 dark:border-orange-500/40 text-amber-900 dark:text-orange-200';

          const stepLabel = isJoint
            ? `Joint ${formatOrdinal(group.rank)}`
            : formatOrdinal(group.rank);

          const displayMetric = isFirst
            ? formatMetricValue(leadPerson, metric, firstCountVal)
            : formatMetricValue(leadPerson, metric);

          return (
            <div
              key={group.rank}
              data-testid={`podium-slot-${slot}`}
              data-user-id={leadPerson.user_id}
              style={{
                transform: entered ? 'translate3d(0, 0, 0)' : `translate3d(0, ${risePx}px, 0)`,
                opacity: entered ? 1 : 0,
                transition: reduced
                  ? 'none'
                  : `transform 400ms cubic-bezier(0.2, 0, 0, 1) ${delayMs}ms, opacity 400ms cubic-bezier(0.2, 0, 0, 1) ${delayMs}ms`,
              }}
              className="relative flex flex-col items-center justify-end h-full motion-reduce:transform-none motion-reduce:opacity-100 motion-reduce:transition-none"
            >
              {/* Confetti burst behind 1st place only; removed from DOM once done */}
              {isFirst && showConfetti && !reduced && (
                <ConfettiCanvas
                  key={animationKey}
                  onDone={() => setShowConfetti(false)}
                />
              )}

              {/* Open stage person block (supports 1 to MAX_PODIUM_PEOPLE_PER_STEP tied people) */}
              <div className="relative z-10 w-full flex flex-col items-center text-center px-2 pb-3.5">
                {isFirst ? (
                  <Crown
                    size={22}
                    strokeWidth={2}
                    aria-hidden="true"
                    className="text-amber-500 dark:text-amber-400 mb-1.5 drop-shadow-[0_2px_6px_rgba(245,158,11,0.45)]"
                  />
                ) : (
                  <div className="h-4" aria-hidden="true" />
                )}

                {group.people.length === 1 ? (
                  (() => {
                    const row = leadPerson;
                    const overHours = getOverLoggedHours(row);
                    const overLogged = metric === 'accuracy' && isOverLogged(row);
                    return (
                      <div
                        data-testid={`podium-person-${row.user_id}`}
                        className={cn(
                          'w-full flex flex-col items-center',
                          onSelectPerson && 'cursor-pointer rounded-lg hover:bg-hover/40',
                        )}
                        onClick={() => onSelectPerson?.(row.user_id)}
                      >
                        <div className={cn('rounded-full p-[3px] bg-surface', avatarRingClass)}>
                          <Avatar
                            name={row.name}
                            src={row.avatar_url}
                            size={isFirst ? 72 : 56}
                            className={cn(
                              'rounded-full [&_img]:rounded-full font-semibold',
                              avatarToneClass,
                            )}
                          />
                        </div>

                        <div className="mt-3 flex items-center justify-center gap-1.5 flex-wrap">
                          <span className="text-[15px] font-semibold text-fg leading-snug line-clamp-2 break-words">
                            {row.name}
                          </span>
                          {row.is_current_user && (
                            <Badge variant="default" className="text-[10px] px-1.5 py-0">
                              You
                            </Badge>
                          )}
                        </div>

                        <div className="mt-0.5 text-caption text-fg-muted leading-snug line-clamp-2 break-words max-w-[210px]">
                          {getRoleDisplayName(row.role)} · {formatDepartmentLabel(row.department)}
                        </div>

                        <div className="mt-2.5 flex items-center justify-center gap-1.5">
                          <span
                            className={cn(
                              'font-bold font-numeric tabular-nums tracking-tight text-fg',
                              isFirst ? 'text-[26px] leading-8' : 'text-[22px] leading-7',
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

                        {overLogged && (
                          <span
                            data-testid={`podium-over-logged-${row.user_id}`}
                            className="mt-1 inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium font-numeric tabular-nums bg-warning-bg text-warning-fg border border-warning-bd"
                          >
                            Over-logged +{overHours.toFixed(1)}h
                          </span>
                        )}

                        <div className="text-[11px] text-fg-muted mt-0.5">
                          {metricCaption(metric, period)}
                        </div>

                        <div className="mt-2.5 flex items-center justify-center gap-1.5 flex-wrap">
                          {row.streak >= 1 && (
                            <span
                              data-testid={`podium-streak-${row.user_id}`}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium font-numeric tabular-nums bg-warning-bg text-warning-fg border border-warning-bd"
                            >
                              <Flame size={11} className="text-amber-500" aria-hidden="true" />
                              {row.streak}-day streak
                            </span>
                          )}
                          <TrendChip trend={row.trend} />
                        </div>
                      </div>
                    );
                  })()
                ) : (
                  <div className="w-full flex flex-col items-center">
                    {/* Shared metric headline for tied group */}
                    <div className="flex items-center justify-center -space-x-2">
                      {group.people.map((person) => (
                        <div
                          key={person.user_id}
                          className={cn('rounded-full p-[2px] bg-surface', avatarRingClass)}
                        >
                          <Avatar
                            name={person.name}
                            src={person.avatar_url}
                            size={isFirst ? 50 : 42}
                            className={cn(
                              'rounded-full [&_img]:rounded-full font-semibold',
                              avatarToneClass,
                            )}
                          />
                        </div>
                      ))}
                    </div>

                    <div className="mt-2.5 w-full space-y-1.5">
                      {group.people.map((person) => {
                        const overHours = getOverLoggedHours(person);
                        const overLogged = metric === 'accuracy' && isOverLogged(person);
                        return (
                          <div
                            key={person.user_id}
                            data-testid={`podium-person-${person.user_id}`}
                            className="flex flex-col items-center"
                          >
                            <div className="flex items-center justify-center gap-1 flex-wrap">
                              <span className="text-small font-semibold text-fg leading-snug">
                                {person.name}
                              </span>
                              {person.is_current_user && (
                                <Badge variant="default" className="text-[10px] px-1.5 py-0">
                                  You
                                </Badge>
                              )}
                            </div>
                            <div className="text-[11px] text-fg-muted">
                              {formatDepartmentLabel(person.department)}
                            </div>
                            <div className="mt-0.5 flex items-center justify-center gap-1 flex-wrap">
                              {overLogged && (
                                <span
                                  data-testid={`podium-over-logged-${person.user_id}`}
                                  className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-medium font-numeric tabular-nums bg-warning-bg text-warning-fg border border-warning-bd"
                                >
                                  Over-logged +{overHours.toFixed(1)}h
                                </span>
                              )}
                              {person.streak >= 1 && (
                                <span
                                  data-testid={`podium-streak-${person.user_id}`}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium font-numeric tabular-nums bg-warning-bg text-warning-fg border border-warning-bd"
                                >
                                  <Flame size={10} className="text-amber-500" aria-hidden="true" />
                                  {person.streak}-day streak
                                </span>
                              )}
                              <TrendChip trend={person.trend} />
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {group.totalInGroup > group.people.length && (
                      <div className="mt-1 text-[11px] text-fg-muted">
                        +{group.totalInGroup - group.people.length} more in table
                      </div>
                    )}

                    <div className="mt-2 flex items-center justify-center gap-1.5">
                      <span
                        className={cn(
                          'font-bold font-numeric tabular-nums tracking-tight text-fg',
                          isFirst ? 'text-[24px] leading-7' : 'text-[20px] leading-6',
                        )}
                      >
                        {displayMetric}
                      </span>
                    </div>
                    <div className="text-[11px] text-fg-muted mt-0.5">
                      {metricCaption(metric, period)}
                    </div>
                  </div>
                )}
              </div>

              {/* Wide pedestal step flush to bottom with 1st / Joint 1st / 2nd / 3rd label */}
              <div
                data-testid={`podium-step-${slot}`}
                className={cn(
                  'leaderboard-step-shine relative z-10 w-full overflow-hidden border border-b-0 rounded-t-xl flex items-center justify-center font-bold font-numeric tabular-nums text-[17px] tracking-tight select-none',
                  stepStyleClass,
                )}
              >
                <span className="relative z-10">{stepLabel}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
