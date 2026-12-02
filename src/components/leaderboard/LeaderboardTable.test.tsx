import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { LeaderboardTable } from './LeaderboardTable';
import type { LeaderboardRow } from '@/types/leaderboard';

const rows: LeaderboardRow[] = [
  {
    user_id: 'u1',
    rank: 4,
    name: 'Member Four',
    role: 'team_member',
    department: 'Engineering',
    logged_hours: 16.0,
    time_at_work: 16.0,
    expected_hours: 16.0,
    shift_completion_pct: 33.3,
    accuracy_pct: 75.0,
    over_logged_hours: 2.0,
    under_logged_hours: 2.0,
    streak: 3,
    trend: 1,
    missing_checkout_days: 1,
    settled_days: 2,
    counted_days: 3,
    pending_days: 1,
    missed_days: 1,
    is_current_user: false,
  },
];

describe('LeaderboardTable', () => {
  it('places the active metric column first and highlights it for every tab', () => {
    const tabs: Array<{ metric: 'shift_completion' | 'logged_hours' | 'accuracy'; label: string }> = [
      { metric: 'shift_completion', label: 'Shift logged %' },
      { metric: 'logged_hours', label: 'Logged hours' },
      { metric: 'accuracy', label: 'Log accuracy %' },
    ];

    for (const tab of tabs) {
      const { unmount } = render(<LeaderboardTable rows={rows} metric={tab.metric} showRawHours />);
      const headers = Array.from(document.querySelectorAll('th[data-metric-header]'));
      expect(headers[0].getAttribute('data-metric-header')).toBe(tab.metric);
      expect(headers[0].getAttribute('data-active-metric')).toBe('true');
      expect(headers[0].textContent).toBe(tab.label);

      const activeCells = document.querySelectorAll(`td[data-metric-col="${tab.metric}"][data-active-metric="true"]`);
      expect(activeCells.length).toBe(rows.length);
      unmount();
    }
  });

  it('displays one-decimal percentages, formatHoursHm, accuracy number with over/under chips, and Days column', () => {
    render(<LeaderboardTable rows={rows} metric="accuracy" showRawHours />);

    const rowEl = screen.getByTestId('leaderboard-row-u1');
    expect(rowEl.textContent).toContain('33.3%');
    expect(rowEl.textContent).not.toMatch(/\b33%/);
    expect(rowEl.textContent).toContain('16h 00m');
    expect(rowEl.textContent).toContain('75.0%');
    expect(screen.getByTestId('over-logged-u1').textContent).toBe('Over-logged +2.0h');
    expect(screen.getByTestId('under-logged-u1').textContent).toBe('Under 2.0h');

    const daysCell = screen.getByTestId('days-u1');
    expect(daysCell.textContent).toContain('2 counted · 1 pending');
    expect(daysCell.getAttribute('title')).toContain('pending');
    expect(daysCell.getAttribute('title')).toContain('1 missed');
    expect(screen.getByTestId('missing-checkout-u1').getAttribute('title')).toBe(
      'Includes 1 day(s) without checkout',
    );
  });

  it('renders "Under 4.0h" without a double negative sign while preserving Over-logged copy', () => {
    const underRows: LeaderboardRow[] = [
      {
        ...rows[0],
        user_id: 'u_under',
        over_logged_hours: 2.0,
        under_logged_hours: 4.0,
      },
    ];
    render(<LeaderboardTable rows={underRows} metric="accuracy" showRawHours />);

    const underChip = screen.getByTestId('under-logged-u_under');
    expect(underChip.textContent).toBe('Under 4.0h');
    expect(underChip.textContent).not.toContain('Under -');
    expect(screen.getByTestId('over-logged-u_under').textContent).toBe('Over-logged +2.0h');
  });
});
