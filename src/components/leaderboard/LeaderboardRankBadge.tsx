import React from 'react';
import { cn } from '@/lib/utils';

export interface LeaderboardRankBadgeProps {
  rank: number;
  totalPeople?: number;
  shiftLoggedPct?: number;
  onClick?: () => void;
  className?: string;
}

function getRankVisuals(rank: number): { emoji: string; label: string; toneClass: string } {
  if (rank === 1) {
    return {
      emoji: '🥇',
      label: '#1',
      toneClass:
        'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35 hover:bg-amber-500/20',
    };
  }
  if (rank === 2) {
    return {
      emoji: '🥈',
      label: '#2',
      toneClass:
        'bg-slate-400/15 text-slate-700 dark:text-slate-200 border-slate-400/35 hover:bg-slate-400/20',
    };
  }
  if (rank === 3) {
    return {
      emoji: '🥉',
      label: '#3',
      toneClass:
        'bg-orange-500/15 text-orange-800 dark:text-orange-300 border-orange-500/35 hover:bg-orange-500/20',
    };
  }
  return {
    emoji: '🏅',
    label: `#${rank}`,
    toneClass:
      'bg-accent-soft text-accent-text border-accent/25 hover:bg-accent-soft/80',
  };
}

export const LeaderboardRankBadge: React.FC<LeaderboardRankBadgeProps> = ({
  rank,
  totalPeople,
  shiftLoggedPct,
  onClick,
  className,
}) => {
  if (!Number.isFinite(rank) || rank < 1) return null;

  const { emoji, label, toneClass } = getRankVisuals(rank);
  const rankSummary = totalPeople && totalPeople > 0 ? `#${rank} of ${totalPeople}` : `#${rank}`;
  const pctSummary =
    typeof shiftLoggedPct === 'number' ? ` · ${Math.round(shiftLoggedPct)}% shift logged` : '';
  const tooltip = `Leaderboard rank ${rankSummary} this week${pctSummary} · View Leaderboard`;

  return (
    <button
      type="button"
      data-testid="dashboard-leaderboard-rank-badge"
      onClick={onClick}
      title={tooltip}
      aria-label={tooltip}
      className={cn(
        'inline-flex items-center gap-1 h-7 px-2.5 rounded-full border text-xs font-semibold font-numeric tabular-nums tracking-normal transition-colors cursor-pointer align-middle',
        toneClass,
        className,
      )}
    >
      <span aria-hidden="true" className="leading-none text-[13px]">
        {emoji}
      </span>
      <span>{label}</span>
      {totalPeople && totalPeople > 0 ? (
        <span className="opacity-70 font-medium">/ {totalPeople}</span>
      ) : null}
    </button>
  );
};
