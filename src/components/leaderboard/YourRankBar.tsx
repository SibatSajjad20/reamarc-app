import React from 'react';
import { Clock, NotebookPen, Trophy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatHoursHm } from './LeaderboardPodium';
import type {
  LeaderboardMetric,
  LeaderboardMyRank,
  LeaderboardMyStatus,
} from '@/types/leaderboard';

interface YourRankBarProps {
  me: LeaderboardMyRank | null;
  metric: LeaderboardMetric;
  onViewMyLogs: () => void;
  status?: LeaderboardMyStatus | null;
  isJoint?: boolean;
}

export const YourRankBar: React.FC<YourRankBarProps> = ({
  me,
  metric,
  onViewMyLogs,
  status,
  isJoint = false,
}) => {
  if (!me) {
    if (!status || status.state === 'excluded' || status.state === 'ranked') {
      return null;
    }

    const message =
      status.state === 'not_enough_days'
        ? `You need ${Math.max(1, status.min_settled_days - status.settled_days)} more finished day(s) to be ranked (${status.settled_days} of ${status.min_settled_days} counted${status.pending_days > 0 ? ` · ${status.pending_days} pending` : ''})`
        : `No finished days yet this period${status.pending_days > 0 ? ` (${status.pending_days} pending)` : ''}`;

    return (
      <div
        data-testid="your-rank-bar"
        data-status={status.state}
        className="sticky bottom-0 z-10 border-t border-border bg-surface/95 backdrop-blur supports-[backdrop-filter]:bg-surface/85 px-4 sm:px-6 py-3 shadow-md"
      >
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-lg bg-subtle text-fg-muted flex items-center justify-center shrink-0">
              <Clock size={16} aria-hidden="true" />
            </span>
            <div className="text-small text-fg-2 font-medium">{message}</div>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={NotebookPen}
            onClick={onViewMyLogs}
          >
            View my logs
          </Button>
        </div>
      </div>
    );
  }

  const {
    row,
    total_people,
    next_rank,
    next_rank_name,
    gap_hours,
    gap_value,
    progress_pct,
    tied_on_metric = false,
  } = me;
  const clampedProgress = Math.max(0, Math.min(100, progress_pct));
  const settled = row.settled_days;
  const pending = row.pending_days ?? 0;

  const gapLabel = tied_on_metric
    ? 'Tied, ranked by tie-break'
    : next_rank !== null && next_rank_name
    ? metric === 'accuracy' || metric === 'shift_completion'
      ? `${(gap_value ?? 0).toFixed(1)}% behind #${next_rank} ${next_rank_name}`
      : `${formatHoursHm(gap_hours ?? gap_value ?? 0)} behind #${next_rank} ${next_rank_name}`
    : 'Leading the board';

  return (
    <div
      data-testid="your-rank-bar"
      data-status="ranked"
      className="sticky bottom-0 z-10 border-t border-border bg-surface/95 backdrop-blur supports-[backdrop-filter]:bg-surface/85 px-4 sm:px-6 py-3 shadow-md"
    >
      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
        {/* Left: rank + key stats */}
        <div className="flex items-center gap-4 flex-wrap">
          <div className="flex items-center gap-2">
            <span className="w-8 h-8 rounded-lg bg-accent-soft text-accent-text flex items-center justify-center shrink-0">
              <Trophy size={16} aria-hidden="true" />
            </span>
            <div>
              <div className="text-caption text-fg-muted leading-none">Your rank</div>
              <div className="text-ui font-semibold text-fg font-numeric tabular-nums mt-0.5">
                {isJoint ? 'Joint ' : ''}#{row.rank} of {total_people}
              </div>
            </div>
          </div>

          <div className="h-6 w-px bg-border hidden sm:block" aria-hidden="true" />

          <div className="flex items-center gap-4 text-small flex-wrap">
            <div>
              <span className="text-fg-muted">Shift logged: </span>
              <span className="font-semibold text-fg font-numeric tabular-nums">
                {(row.shift_completion_pct ?? 0).toFixed(1)}%
              </span>
            </div>
            {row.logged_hours != null && (
              <div>
                <span className="text-fg-muted">Logged: </span>
                <span className="font-semibold text-fg font-numeric tabular-nums">
                  {formatHoursHm(row.logged_hours)}
                </span>
              </div>
            )}
            <div>
              <span className="text-fg-muted">Accuracy: </span>
              <span className="font-semibold text-fg font-numeric tabular-nums">
                {row.accuracy_pct.toFixed(1)}%
              </span>
            </div>
            {settled != null && (
              <div>
                <span className="text-fg-muted">Days: </span>
                <span className="font-semibold text-fg font-numeric tabular-nums">
                  {settled} counted
                  {pending > 0 ? ` · ${pending} pending` : ''}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Center/Right: gap to next rank + CTA */}
        <div className="flex items-center gap-4 flex-wrap ml-auto">
          <div className="min-w-[180px] max-w-[260px]">
            <div className="text-caption font-medium text-fg-2 truncate" title={gapLabel}>
              {gapLabel}
            </div>
            <div className="mt-1 h-1.5 w-full rounded-full bg-subtle overflow-hidden">
              <div
                className="h-full rounded-full bg-accent transition-all"
                style={{ width: `${clampedProgress}%` }}
              />
            </div>
          </div>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={NotebookPen}
            onClick={onViewMyLogs}
          >
            View my logs
          </Button>
        </div>
      </div>
    </div>
  );
};
