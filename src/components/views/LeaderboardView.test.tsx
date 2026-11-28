import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { LeaderboardView } from './LeaderboardView';
import type { LeaderboardResponse } from '@/types/leaderboard';

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const getLeaderboardMock = vi.fn();

vi.mock('@/services/leaderboardService', () => ({
  leaderboardService: {
    getLeaderboard: (...args: unknown[]) => getLeaderboardMock(...args),
  },
}));

const sampleResponse: LeaderboardResponse = {
  period: 'week',
  metric: 'logged_hours',
  from_date: '2026-11-23',
  to_date: '2026-11-25',
  prev_from_date: '2026-11-20',
  prev_to_date: '2026-11-22',
  department: null,
  departments: ['Creative', 'Engineering'],
  rows: [
    {
      user_id: 'u1',
      rank: 1,
      name: 'Alice Khan',
      role: 'team_lead',
      department: 'Creative',
      logged_hours: 32.0,
      time_at_work: 32.0,
      accuracy_pct: 100.0,
      streak: 5,
      trend: 2,
      missing_checkout_days: 0,
      is_current_user: false,
    },
    {
      user_id: 'u2',
      rank: 2,
      name: 'Bob Raza',
      role: 'team_member',
      department: 'Engineering',
      logged_hours: 28.0,
      time_at_work: 34.0,
      accuracy_pct: 82.4,
      streak: 3,
      trend: -1,
      missing_checkout_days: 0,
      is_current_user: false,
    },
    {
      user_id: 'u3',
      rank: 3,
      name: 'Carol Malik',
      role: 'team_member',
      department: 'Creative',
      logged_hours: 25.0,
      time_at_work: 26.0,
      accuracy_pct: 96.2,
      streak: 4,
      trend: 0,
      missing_checkout_days: 0,
      is_current_user: false,
    },
    {
      user_id: 'u4',
      rank: 4,
      name: 'Danish Ali',
      role: 'team_member',
      department: 'Engineering',
      logged_hours: 22.5,
      time_at_work: 24.0,
      accuracy_pct: 93.8,
      streak: 2,
      trend: 1,
      missing_checkout_days: 0,
      is_current_user: true,
    },
    {
      user_id: 'u5',
      rank: 5,
      name: 'Esha Noor',
      role: 'team_member',
      department: 'Creative',
      logged_hours: 18.0,
      time_at_work: 20.0,
      accuracy_pct: 90.0,
      streak: 1,
      trend: -2,
      missing_checkout_days: 1,
      is_current_user: false,
    },
  ],
  summary: {
    team_total_hours: 125.5,
    team_total_hours_delta: 12.0,
    avg_hours_per_person: 25.1,
    avg_hours_per_person_delta: 2.4,
    top_department: { name: 'Creative', hours: 75.0 },
    total_people: 5,
  },
  me: {
    row: {
      user_id: 'u4',
      rank: 4,
      name: 'Danish Ali',
      role: 'team_member',
      department: 'Engineering',
      logged_hours: 22.5,
      time_at_work: 24.0,
      accuracy_pct: 93.8,
      streak: 2,
      trend: 1,
      missing_checkout_days: 0,
      is_current_user: true,
    },
    total_people: 5,
    next_rank: 3,
    next_rank_name: 'Carol Malik',
    gap_hours: 2.5,
    gap_value: 2.5,
    progress_pct: 90.0,
  },
};

describe('LeaderboardView', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getLeaderboardMock.mockResolvedValue(sampleResponse);
  });

  it('renders podium in 2-1-3 order, highlights current user row, and shows sticky Your rank bar', async () => {
    const onNavigate = vi.fn();
    render(<LeaderboardView onNavigateToDailyLog={onNavigate} />);

    await waitFor(() => {
      expect(screen.getByTestId('leaderboard-podium')).toBeTruthy();
    });

    // Verify podium DOM order: 2nd (Bob), 1st (Alice), 3rd (Carol)
    const podium = screen.getByTestId('leaderboard-podium');
    const slots = Array.from(podium.querySelectorAll('[data-testid^="podium-slot-"]'));
    expect(slots.map((el) => el.getAttribute('data-testid'))).toEqual([
      'podium-slot-2',
      'podium-slot-1',
      'podium-slot-3',
    ]);
    expect(slots[0].textContent).toContain('Bob Raza');
    expect(slots[1].textContent).toContain('Alice Khan');
    expect(slots[2].textContent).toContain('Carol Malik');

    // Current user highlighted in ranks 4+ table with "You" badge
    const myRow = screen.getByTestId('leaderboard-row-u4');
    expect(myRow.getAttribute('data-current-user')).toBe('true');
    expect(myRow.textContent).toContain('You');

    // Sticky Your rank bar gap text + navigation CTA
    const bar = screen.getByTestId('your-rank-bar');
    expect(bar.textContent).toContain('#4 of 5');
    expect(bar.textContent).toContain('2.5h behind #3 Carol Malik');

    fireEvent.click(screen.getByRole('button', { name: /View my logs/i }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it('switches ranking when metric toggle changes', async () => {
    const workSorted: LeaderboardResponse = {
      ...sampleResponse,
      metric: 'time_at_work',
      rows: [
        { ...sampleResponse.rows[1], rank: 1 },
        { ...sampleResponse.rows[0], rank: 2 },
        { ...sampleResponse.rows[2], rank: 3 },
      ],
    };
    getLeaderboardMock.mockResolvedValueOnce(sampleResponse).mockResolvedValueOnce(workSorted);

    render(<LeaderboardView onNavigateToDailyLog={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('leaderboard-podium')).toBeTruthy());

    fireEvent.click(screen.getByRole('radio', { name: 'Time at work' }));

    await waitFor(() => {
      expect(getLeaderboardMock).toHaveBeenCalledWith(
        expect.objectContaining({ metric: 'time_at_work' }),
        expect.anything(),
      );
    });
    await waitFor(() => {
      const slot1 = screen.getByTestId('podium-slot-1');
      expect(slot1.textContent).toContain('Bob Raza');
      expect(slot1.textContent).toContain('34.0h');
    });
  });

  it('renders empty state when no rows returned', async () => {
    getLeaderboardMock.mockResolvedValue({
      ...sampleResponse,
      rows: [],
      summary: { ...sampleResponse.summary, total_people: 0, top_department: null },
      me: null,
    });

    render(<LeaderboardView onNavigateToDailyLog={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText('No leaderboard data yet')).toBeTruthy();
    });
  });

  it('renders error state and retries on click', async () => {
    getLeaderboardMock.mockRejectedValueOnce(new Error('Network failure')).mockResolvedValueOnce(sampleResponse);

    render(<LeaderboardView onNavigateToDailyLog={vi.fn()} />);
    await waitFor(() => {
      expect(screen.getByText("Couldn't load leaderboard")).toBeTruthy();
      expect(screen.getByText('Network failure')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /Try again/i }));
    await waitFor(() => {
      expect(screen.getByTestId('leaderboard-podium')).toBeTruthy();
    });
  });
});
