import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { YourRankBar } from './YourRankBar';
import type { LeaderboardMyRank } from '@/types/leaderboard';

const sampleMe: LeaderboardMyRank = {
  row: {
    user_id: 'u4',
    rank: 2,
    name: 'Current Member',
    role: 'team_member',
    department: 'Engineering',
    logged_hours: 12.5,
    time_at_work: 12.5,
    expected_hours: 15.0,
    shift_completion_pct: 83.3,
    accuracy_pct: 96.4,
    over_logged_hours: 0,
    under_logged_hours: 0,
    streak: 2,
    trend: 1,
    missing_checkout_days: 0,
    settled_days: 2,
    counted_days: 2,
    pending_days: 1,
    missed_days: 0,
    is_current_user: true,
  },
  total_people: 8,
  next_rank: 1,
  next_rank_name: 'Top Leader',
  gap_hours: null,
  gap_value: 16.7,
  progress_pct: 83.3,
};

describe('YourRankBar', () => {
  it('renders ranked variant with Shift logged %, formatHoursHm, Accuracy %, Days, and Joint prefix when tied', () => {
    const onView = vi.fn();
    render(
      <YourRankBar
        me={sampleMe}
        metric="shift_completion"
        isJoint
        onViewMyLogs={onView}
      />,
    );

    const bar = screen.getByTestId('your-rank-bar');
    expect(bar.textContent).toContain('Joint #2 of 8');
    expect(bar.textContent).toContain('83.3%');
    expect(bar.textContent).toContain('12h 30m');
    expect(bar.textContent).toContain('96.4%');
    expect(bar.textContent).toContain('2 counted · 1 pending');
    expect(bar.textContent).toContain('16.7% behind #1 Top Leader');

    fireEvent.click(screen.getByRole('button', { name: /View my logs/i }));
    expect(onView).toHaveBeenCalledTimes(1);
  });

  it('shows "Tied, ranked by tie-break" without "behind" when tied_on_metric is true, and keeps behind copy when false', () => {
    const tiedMe: LeaderboardMyRank = {
      ...sampleMe,
      next_rank: 1,
      next_rank_name: 'Top Leader',
      gap_hours: 0,
      gap_value: 0,
      progress_pct: 100,
      tied_on_metric: true,
    };

    const { rerender } = render(
      <YourRankBar me={tiedMe} metric="shift_completion" onViewMyLogs={vi.fn()} />,
    );
    const bar = screen.getByTestId('your-rank-bar');
    expect(bar.textContent).toContain('Tied, ranked by tie-break');
    expect(bar.textContent).not.toContain('behind');

    rerender(<YourRankBar me={tiedMe} metric="logged_hours" onViewMyLogs={vi.fn()} />);
    expect(bar.textContent).toContain('Tied, ranked by tie-break');
    expect(bar.textContent).not.toContain('behind');

    rerender(
      <YourRankBar
        me={{ ...sampleMe, tied_on_metric: false }}
        metric="shift_completion"
        onViewMyLogs={vi.fn()}
      />,
    );
    expect(bar.textContent).toContain('16.7% behind #1 Top Leader');
    expect(bar.textContent).not.toContain('Tied, ranked by tie-break');
  });

  it('renders info variant for not_enough_days without gap bar', () => {
    render(
      <YourRankBar
        me={null}
        metric="shift_completion"
        status={{
          state: 'not_enough_days',
          settled_days: 1,
          min_settled_days: 2,
          pending_days: 1,
          missing_checkout_days: 0,
        }}
        onViewMyLogs={vi.fn()}
      />,
    );
    const bar = screen.getByTestId('your-rank-bar');
    expect(bar.textContent).toContain('You need 1 more finished day(s) to be ranked (1 of 2 counted');
    expect(bar.textContent).toContain('1 pending');
    expect(bar.textContent).not.toContain('behind #');
  });

  it('renders info variant for no_activity without gap bar', () => {
    render(
      <YourRankBar
        me={null}
        metric="shift_completion"
        status={{
          state: 'no_activity',
          settled_days: 0,
          min_settled_days: 2,
          pending_days: 1,
          missing_checkout_days: 0,
        }}
        onViewMyLogs={vi.fn()}
      />,
    );
    const bar = screen.getByTestId('your-rank-bar');
    expect(bar.textContent).toContain('No finished days yet this period (1 pending)');
    expect(bar.textContent).not.toContain('behind #');
  });

  it('returns null (hidden) for excluded callers', () => {
    const { container } = render(
      <YourRankBar
        me={null}
        metric="shift_completion"
        status={{
          state: 'excluded',
          settled_days: 0,
          min_settled_days: 2,
          pending_days: 0,
          missing_checkout_days: 0,
        }}
        onViewMyLogs={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });
});
