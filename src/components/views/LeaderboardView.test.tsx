import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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

function setReducedMotion(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? matches : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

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
      streak: 0,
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
      logged_hours: 26.0,
      time_at_work: 24.0,
      accuracy_pct: 100.0,
      streak: 0,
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
      streak: 2,
      trend: -2,
      missing_checkout_days: 2,
      is_current_user: false,
    },
  ],
  no_activity: [
    {
      user_id: 'u6',
      name: 'Farhan Idle',
      role: 'team_member',
      department: 'SEO',
    },
  ],
  summary: {
    team_total_hours: 129.0,
    team_total_hours_delta: 12.0,
    avg_hours_per_person: 25.8,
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
      logged_hours: 26.0,
      time_at_work: 24.0,
      accuracy_pct: 100.0,
      streak: 0,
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
    setReducedMotion(false);
    getLeaderboardMock.mockResolvedValue(sampleResponse);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders podium in 2-1-3 order with steps, highlights current user row, and shows sticky Your rank bar', async () => {
    const onNavigate = vi.fn();
    render(<LeaderboardView onNavigateToDailyLog={onNavigate} />);

    await waitFor(() => {
      expect(screen.getByTestId('leaderboard-podium')).toBeTruthy();
    });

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
    expect(screen.getByTestId('podium-step-1').textContent).toBe('1');
    expect(screen.getByTestId('podium-step-2').textContent).toBe('2');
    expect(screen.getByTestId('podium-step-3').textContent).toBe('3');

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

  it('shows over-logged label, hides streak at 0, shows warning only for missing checkout, and collapses no-activity members', async () => {
    render(<LeaderboardView onNavigateToDailyLog={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('leaderboard-podium')).toBeTruthy());

    // Over-logged label for u4 (26h logged vs 24h at work -> Over-logged +2.0h)
    expect(screen.getByTestId('over-logged-u4').textContent).toContain('Over-logged +2.0h');

    // Streak hidden at 0 (u2 on podium, u4 in table); shown when >= 1 (u1, u5)
    expect(screen.queryByTestId('podium-streak-u2')).toBeNull();
    expect(screen.getByTestId('podium-streak-u1').textContent).toContain('5d');
    expect(screen.queryByTestId('streak-u4')).toBeNull();
    expect(screen.getByTestId('streak-u5').textContent).toContain('2d');

    // Warning icon ONLY for missing_checkout_days > 0 with exact tooltip
    expect(screen.queryByTestId('missing-checkout-u4')).toBeNull();
    const warn = screen.getByTestId('missing-checkout-u5');
    expect(warn.getAttribute('title')).toBe('Includes 2 day(s) without checkout');

    // No-activity section collapsed by default, expands on click
    const section = screen.getByTestId('no-activity-section');
    expect(section.textContent).toContain('No activity this period (1)');
    expect(screen.queryByTestId('no-activity-list')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /No activity this period \(1\)/i }));
    expect(screen.getByTestId('no-activity-list').textContent).toContain('Farhan Idle');
  });

  it('disables confetti when prefers-reduced-motion is enabled and removes confetti node after animation otherwise', async () => {
    // 1. Reduced motion ON -> no confetti node rendered
    setReducedMotion(true);
    const { unmount } = render(<LeaderboardView onNavigateToDailyLog={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('leaderboard-podium')).toBeTruthy());
    expect(screen.queryByTestId('leaderboard-confetti')).toBeNull();
    unmount();

    // 2. Reduced motion OFF -> confetti mounts and is removed after animation completes
    setReducedMotion(false);
    render(<LeaderboardView onNavigateToDailyLog={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('leaderboard-confetti')).toBeTruthy());
    await waitFor(
      () => {
        expect(screen.queryByTestId('leaderboard-confetti')).toBeNull();
      },
      { timeout: 2000 },
    );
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
    });
  });

  it('renders empty state when no rows and no no_activity returned', async () => {
    getLeaderboardMock.mockResolvedValue({
      ...sampleResponse,
      rows: [],
      no_activity: [],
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
