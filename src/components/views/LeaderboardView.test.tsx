import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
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
  metric: 'shift_completion',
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
      expected_hours: 32.0,
      shift_completion_pct: 100.0,
      accuracy_pct: 100.0,
      streak: 5,
      trend: 2,
      missing_checkout_days: 0,
      is_current_user: false,
      can_expand: true,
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
      can_expand: true,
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
      can_expand: true,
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
      can_expand: true,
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
      can_expand: true,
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
    expect(screen.getByTestId('podium-step-1').textContent).toBe('1st');
    expect(screen.getByTestId('podium-step-2').textContent).toBe('2nd');
    expect(screen.getByTestId('podium-step-3').textContent).toBe('3rd');

    // Current user highlighted in ranks 4+ table with "You" badge
    const myRow = screen.getByTestId('leaderboard-row-u4');
    expect(myRow.getAttribute('data-current-user')).toBe('true');
    expect(myRow.textContent).toContain('You');

    // Sticky Your rank bar gap text + navigation CTA
    const bar = screen.getByTestId('your-rank-bar');
    expect(bar.textContent).toContain('#4 of 5');
    expect(bar.textContent).toContain('2.5% behind #3 Carol Malik');

    fireEvent.click(screen.getByRole('button', { name: /View my logs/i }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it('shows over-logged delta on the expand strip, hides streak at 0, shows warning for missing checkout, and expands a row', async () => {
    getLeaderboardMock.mockResolvedValue({
      ...sampleResponse,
      rows: sampleResponse.rows.map((r) =>
        r.user_id === 'u4'
          ? {
              ...r,
              days: [
                {
                  date: '2026-11-23',
                  state: 'SETTLED',
                  label: 'Finished day',
                  expected_hours: 8,
                  logged_hours: 8,
                  at_work_hours: 8,
                  counts_toward_shift: true,
                  counts_toward_accuracy: true,
                },
              ],
            }
          : r,
      ),
    });
    render(<LeaderboardView onNavigateToDailyLog={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('leaderboard-podium')).toBeTruthy());

    const u4Row = screen.getByTestId('leaderboard-row-u4');
    expect(screen.queryByTestId('over-logged-u4')).toBeNull();
    expect(screen.getByTestId('coverage-bar-u4')).toBeTruthy();

    expect(screen.queryByTestId('podium-streak-u2')).toBeNull();
    expect(screen.getByTestId('podium-streak-u1').textContent).toContain('5-day streak');
    expect(screen.queryByTestId('streak-u4')).toBeNull();
    expect(screen.getByTestId('streak-u5').textContent).toContain('2d');

    expect(screen.queryByTestId('missing-checkout-u4')).toBeNull();
    const warn = screen.getByTestId('missing-checkout-u5');
    expect(warn.getAttribute('title')).toBe('Includes 2 day(s) without checkout');

    expect(screen.queryByTestId('not-enough-days-section')).toBeNull();
    expect(screen.queryByTestId('no-activity-section')).toBeNull();
    expect(screen.getByTestId('leaderboard-row-u1')).toBeTruthy();

    fireEvent.click(u4Row);
    expect(screen.getByTestId('leaderboard-breakdown-u4').textContent).toContain('Finished day');
    expect(screen.getByTestId('breakdown-strip-u4').textContent).toContain('Logged');
    expect(screen.getByTestId('accuracy-pill-u4').textContent).toBe('Accuracy 100.0%');
    expect(screen.getByTestId('over-logged-u4').textContent).toBe('+2.0h');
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

  it('always ranks by shift logged and does not offer other metric tabs', async () => {
    render(<LeaderboardView onNavigateToDailyLog={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('leaderboard-podium')).toBeTruthy());

    expect(screen.queryByRole('radio', { name: 'Logged hours' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Log accuracy %' })).toBeNull();
    expect(getLeaderboardMock).toHaveBeenCalledWith(
      expect.objectContaining({ metric: 'shift_completion' }),
      expect.anything(),
    );
    expect(screen.getByTestId('ranked-by-label').textContent).toContain('Ranked by: Shift logged %');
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

  it('redacts other-department hours on expand when show_raw_hours is false', async () => {
    getLeaderboardMock.mockResolvedValue({
      ...sampleResponse,
      show_raw_hours: false,
      rows: sampleResponse.rows.map((r) =>
        r.is_current_user
          ? { ...r, can_expand: true }
          : {
              ...r,
              logged_hours: null,
              time_at_work: null,
              expected_hours: null,
              can_expand: false,
              days: [],
            },
      ),
    });

    render(<LeaderboardView onNavigateToDailyLog={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('leaderboard-podium')).toBeTruthy());

    expect(screen.queryByRole('radio', { name: 'Logged hours' })).toBeNull();
    fireEvent.click(screen.getByTestId('leaderboard-row-u4'));
    expect(screen.getByTestId('breakdown-strip-u4').textContent).toContain('26h 00m');
    fireEvent.click(screen.getByTestId('leaderboard-row-u4'));
    const locked = screen.getByTestId('leaderboard-row-u5');
    expect(locked.getAttribute('data-expandable')).toBe('false');
    fireEvent.click(locked);
    expect(screen.queryByTestId('leaderboard-breakdown-u5')).toBeNull();
    expect(screen.getByTestId('your-rank-bar').textContent).toContain('26h 00m');
  });

  it('shows Ranked by Shift logged % as the only metric column', async () => {
    render(<LeaderboardView onNavigateToDailyLog={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId('ranked-by-label')).toBeTruthy());

    expect(screen.getByTestId('ranked-by-label').textContent).toContain('Ranked by: Shift logged %');
    const headers = Array.from(document.querySelectorAll('th[data-metric-header]')).map((el) =>
      el.getAttribute('data-metric-header'),
    );
    expect(headers).toEqual(['shift_completion']);
  });

  it('renders empty state when the API returns no members', async () => {
    getLeaderboardMock.mockResolvedValue({
      ...sampleResponse,
      rows: [],
      summary: { ...sampleResponse.summary, total_people: 0, top_department: null },
      me: null,
    });

    render(<LeaderboardView onNavigateToDailyLog={vi.fn()} />);
    await waitFor(() => expect(screen.getByText('No leaderboard data yet')).toBeTruthy());
    expect(screen.queryByTestId('your-rank-bar')).toBeNull();
  });

  it('hides YourRankBar for excluded callers and never polls on a timer', async () => {
    setReducedMotion(true);
    vi.useFakeTimers();
    getLeaderboardMock.mockResolvedValue({
      ...sampleResponse,
      me: null,
      my_status: {
        state: 'excluded',
        settled_days: 0,
        min_settled_days: 2,
        pending_days: 0,
        missing_checkout_days: 0,
      },
    });

    render(<LeaderboardView onNavigateToDailyLog={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('leaderboard-podium')).toBeTruthy();
    expect(screen.queryByTestId('your-rank-bar')).toBeNull();
    expect(getLeaderboardMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    });
    expect(getLeaderboardMock).toHaveBeenCalledTimes(1);
  });
});
