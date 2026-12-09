import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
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
    can_expand: true,
  },
];

describe('LeaderboardTable', () => {
  it('shows a single Shift logged coverage bar on the collapsed row', () => {
    render(<LeaderboardTable rows={rows} showRawHours />);
    const headers = Array.from(document.querySelectorAll('th[data-metric-header]'));
    expect(headers.map((h) => h.getAttribute('data-metric-header'))).toEqual(['shift_completion']);
    expect(screen.getByTestId('coverage-bar-u1')).toBeTruthy();
    expect(screen.getByTestId('coverage-fill-u1').getAttribute('style')).toContain('33.3');
    expect(screen.getByTestId('coverage-uncovered-u1')).toBeTruthy();
    expect(screen.getByTestId('coverage-tick-u1')).toBeTruthy();
    expect(screen.getByTestId('coverage-tick-u1').getAttribute('title')).toMatch(
      /Punch-out \/ time at work/,
    );
    expect(screen.getByTestId('coverage-tick-u1').getAttribute('title')).toMatch(
      /not uncovered shift/,
    );
    expect(screen.getByTestId('coverage-uncovered-u1').getAttribute('title')).toBe(
      'Uncovered shift',
    );
    expect(screen.getByTestId('coverage-fill-u1').getAttribute('title')).toBe(
      'Logged toward shift',
    );
    expect(screen.getByTestId('leaderboard-row-u1').textContent).toContain('33.3%');
    expect(screen.getByTestId('leaderboard-row-u1').textContent).not.toContain('16h 00m');
    expect(screen.queryByTestId('over-logged-u1')).toBeNull();

    const daysCell = screen.getByTestId('days-u1');
    expect(daysCell.textContent).toContain('2 counted · 1 pending');
    expect(daysCell.getAttribute('title')).toContain('pending');
    expect(daysCell.getAttribute('title')).toContain('1 missed');
    expect(screen.getByTestId('missing-checkout-u1').getAttribute('title')).toBe(
      'Includes 1 day(s) without checkout',
    );
  });

  it('shows logged, at work, expected, red accuracy pill, and over-logged delta on expand', () => {
    render(<LeaderboardTable rows={rows} showRawHours />);
    fireEvent.click(screen.getByTestId('leaderboard-row-u1'));
    const strip = screen.getByTestId('breakdown-strip-u1');
    expect(strip.textContent).toContain('Logged');
    expect(strip.textContent).toContain('16h 00m');
    expect(strip.textContent).toContain('Time at work');
    expect(strip.textContent).toContain('Expected');
    const pill = screen.getByTestId('accuracy-pill-u1');
    expect(pill.textContent).toBe('Accuracy 75.0%');
    expect(pill.className).toMatch(/warning/);
    expect(screen.getByTestId('over-logged-u1').textContent).toBe('+2.0h');
  });

  it('colors the accuracy pill green, amber, or red by accuracy tier', () => {
    const bad: LeaderboardRow[] = [
      { ...rows[0], user_id: 'u_bad', accuracy_pct: 60, over_logged_hours: 0, under_logged_hours: 0 },
    ];
    const { unmount } = render(<LeaderboardTable rows={bad} showRawHours />);
    fireEvent.click(screen.getByTestId('leaderboard-row-u_bad'));
    expect(screen.getByTestId('accuracy-pill-u_bad').className).toMatch(/danger/);
    unmount();
  });

  it('colors the accuracy pill green when log vs punches is inside the match band', () => {
    const inBand: LeaderboardRow[] = [
      {
        ...rows[0],
        user_id: 'u_ok',
        logged_hours: 8,
        time_at_work: 8,
        expected_hours: 8,
        shift_completion_pct: 100,
        accuracy_pct: 100,
        over_logged_hours: 0,
        under_logged_hours: 0,
      },
    ];
    render(<LeaderboardTable rows={inBand} showRawHours />);
    fireEvent.click(screen.getByTestId('leaderboard-row-u_ok'));
    const pill = screen.getByTestId('accuracy-pill-u_ok');
    expect(pill.textContent).toBe('Accuracy 100.0%');
    expect(pill.className).toMatch(/success/);
    expect(screen.queryByTestId('over-logged-u_ok')).toBeNull();
  });

  it('expands a person row to show day-by-day calculation', () => {
    const detailRows: LeaderboardRow[] = [
      {
        ...rows[0],
        days: [
          {
            date: '2026-11-29',
            state: 'SKIPPED',
            label: 'Sunday',
            expected_hours: 0,
            logged_hours: 0,
            at_work_hours: 0,
            counts_toward_shift: false,
            counts_toward_accuracy: false,
          },
          {
            date: '2026-11-30',
            state: 'SETTLED',
            label: 'Finished day',
            expected_hours: 8,
            logged_hours: 8,
            at_work_hours: 8,
            counts_toward_shift: true,
            counts_toward_accuracy: true,
          },
        ],
      },
    ];
    render(<LeaderboardTable rows={detailRows} metric="shift_completion" showRawHours />);
    expect(screen.queryByTestId('leaderboard-breakdown-u1')).toBeNull();
    fireEvent.click(screen.getByTestId('leaderboard-row-u1'));
    expect(screen.getByTestId('breakdown-strip-u1').textContent).toContain('Logged');
    expect(screen.getByTestId('leaderboard-breakdown-u1').textContent).toContain('Finished day');
    expect(screen.getByTestId('breakdown-day-u1-2026-11-29').textContent).toContain('Sunday');
    expect(screen.getByTestId('breakdown-day-u1-2026-11-29').textContent).not.toContain('0h 00m');
    expect(screen.getByTestId('breakdown-day-u1-2026-11-29').textContent).toContain('—');
    expect(screen.getByTestId('breakdown-day-u1-2026-11-30').textContent).toContain('8h 00m');
    expect(screen.getByTestId('breakdown-avg-row-u1').textContent).toContain('Average');
    expect(screen.getByTestId('breakdown-avg-row-u1').textContent).toContain('8h 00m');
  });

  it('does not expand a row the viewer is not allowed to open', () => {
    const locked: LeaderboardRow[] = [
      {
        ...rows[0],
        user_id: 'u_locked',
        can_expand: false,
        days: [
          {
            date: '2026-11-30',
            state: 'SETTLED',
            label: 'Finished day',
            expected_hours: 8,
            logged_hours: 8,
            at_work_hours: 8,
            counts_toward_shift: true,
          },
        ],
      },
      { ...rows[0], user_id: 'u_open', can_expand: true },
    ];
    render(<LeaderboardTable rows={locked} showRawHours />);

    const lockedRow = screen.getByTestId('leaderboard-row-u_locked');
    expect(lockedRow.getAttribute('data-expandable')).toBe('false');
    expect(lockedRow.className).not.toContain('cursor-pointer');
    fireEvent.click(lockedRow);
    expect(screen.queryByTestId('leaderboard-breakdown-u_locked')).toBeNull();
    expect(screen.queryByTestId('leaderboard-row-detail-u_locked')).toBeNull();

    fireEvent.click(screen.getByTestId('leaderboard-row-u_open'));
    expect(screen.getByTestId('leaderboard-breakdown-u_open')).toBeTruthy();
  });
});
