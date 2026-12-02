import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  LeaderboardPodium,
  MAX_PODIUM_PEOPLE_PER_STEP,
  formatMetricValue,
  groupPodium,
} from './LeaderboardPodium';
import type { LeaderboardRow } from '@/types/leaderboard';

function makeRow(overrides: Partial<LeaderboardRow> & { user_id: string; name: string; rank: number }): LeaderboardRow {
  return {
    role: 'team_member',
    department: 'Engineering',
    logged_hours: 16.0,
    time_at_work: 16.0,
    expected_hours: 16.0,
    shift_completion_pct: 100.0,
    accuracy_pct: 100.0,
    over_logged_hours: 0.0,
    under_logged_hours: 0.0,
    streak: 2,
    trend: 0,
    missing_checkout_days: 0,
    settled_days: 2,
    counted_days: 2,
    pending_days: 0,
    missed_days: 0,
    is_current_user: false,
    ...overrides,
  };
}

describe('LeaderboardPodium', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  });

  it('groups ties cleanly (1, 1, 2, 3) with Joint 1st label and no dropped or duplicated people', () => {
    const rows = [
      makeRow({ user_id: 'u1', name: 'Alpha One', rank: 1 }),
      makeRow({ user_id: 'u2', name: 'Beta One', rank: 1 }),
      makeRow({ user_id: 'u3', name: 'Gamma Two', rank: 2, shift_completion_pct: 95.0 }),
      makeRow({ user_id: 'u4', name: 'Delta Three', rank: 3, shift_completion_pct: 88.3 }),
      makeRow({ user_id: 'u5', name: 'Epsilon Four', rank: 4, shift_completion_pct: 75.0 }),
    ];

    const { groups, tableRows } = groupPodium(rows);
    expect(groups.map((g) => ({ rank: g.rank, ids: g.people.map((p) => p.user_id), total: g.totalInGroup }))).toEqual([
      { rank: 1, ids: ['u1', 'u2'], total: 2 },
      { rank: 2, ids: ['u3'], total: 1 },
      { rank: 3, ids: ['u4'], total: 1 },
    ]);
    expect(tableRows.map((r) => r.user_id)).toEqual(['u5']);

    // Partition invariant: union of podium + table equals all rows, zero duplicates
    const podiumIds = groups.flatMap((g) => g.people.map((p) => p.user_id));
    const combined = [...podiumIds, ...tableRows.map((r) => r.user_id)];
    expect(new Set(combined).size).toBe(rows.length);
    expect(combined.length).toBe(rows.length);

    render(
      <LeaderboardPodium rows={rows} metric="shift_completion" period="week" animationKey="k1" />,
    );
    expect(screen.getByTestId('podium-step-1').textContent).toBe('Joint 1st');
    expect(screen.getByTestId('podium-step-2').textContent).toBe('2nd');
    expect(screen.getByTestId('podium-step-3').textContent).toBe('3rd');
    expect(screen.getByTestId('podium-person-u1')).toBeTruthy();
    expect(screen.getByTestId('podium-person-u2')).toBeTruthy();
    expect(screen.getByTestId('podium-person-u3')).toBeTruthy();
    expect(screen.getByTestId('podium-person-u4')).toBeTruthy();
  });

  it('caps podium step at MAX_PODIUM_PEOPLE_PER_STEP and puts overflow in tableRows without duplication', () => {
    expect(MAX_PODIUM_PEOPLE_PER_STEP).toBe(3);
    const rows = [
      makeRow({ user_id: 't1', name: 'Tie A', rank: 1 }),
      makeRow({ user_id: 't2', name: 'Tie B', rank: 1 }),
      makeRow({ user_id: 't3', name: 'Tie C', rank: 1 }),
      makeRow({ user_id: 't4', name: 'Tie D', rank: 1 }),
      makeRow({ user_id: 't5', name: 'Second', rank: 2, shift_completion_pct: 90.0 }),
    ];

    const { groups, tableRows } = groupPodium(rows);
    expect(groups[0].people.map((p) => p.user_id)).toEqual(['t1', 't2', 't3']);
    expect(groups[0].totalInGroup).toBe(4);
    expect(tableRows.map((r) => r.user_id)).toEqual(['t4']);
  });

  it('displays percentages with one decimal (33.3%, never 33%) and shows accuracy number plus chip for over-loggers', () => {
    const overRow = makeRow({
      user_id: 'u1',
      name: 'Over Logger',
      rank: 1,
      shift_completion_pct: 33.3,
      accuracy_pct: 75.0,
      logged_hours: 18.0,
      time_at_work: 16.0,
      over_logged_hours: 2.0,
    });

    expect(formatMetricValue(overRow, 'shift_completion')).toBe('33.3%');
    expect(formatMetricValue(overRow, 'accuracy')).toBe('75.0%');

    render(
      <LeaderboardPodium rows={[overRow]} metric="accuracy" period="week" animationKey="k2" />,
    );
    const slot1 = screen.getByTestId('podium-slot-1');
    expect(slot1.textContent).toContain('75.0%');
    expect(screen.getByTestId('podium-over-logged-u1').textContent).toContain('Over-logged +2.0h');
  });
});
