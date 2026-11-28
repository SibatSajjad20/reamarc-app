import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { LeaderboardRankBadge } from './LeaderboardRankBadge';

describe('LeaderboardRankBadge', () => {
  it('renders gold/silver/bronze/standard medals and triggers onClick', () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <LeaderboardRankBadge rank={1} totalPeople={12} shiftLoggedPct={94.2} onClick={onClick} />,
    );

    const badge1 = screen.getByTestId('dashboard-leaderboard-rank-badge');
    expect(badge1.textContent).toContain('🥇');
    expect(badge1.textContent).toContain('#1');
    expect(badge1.textContent).toContain('/ 12');
    fireEvent.click(badge1);
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(<LeaderboardRankBadge rank={2} totalPeople={12} />);
    expect(screen.getByTestId('dashboard-leaderboard-rank-badge').textContent).toContain('🥈');

    rerender(<LeaderboardRankBadge rank={3} totalPeople={12} />);
    expect(screen.getByTestId('dashboard-leaderboard-rank-badge').textContent).toContain('🥉');

    rerender(<LeaderboardRankBadge rank={5} totalPeople={12} />);
    const badge5 = screen.getByTestId('dashboard-leaderboard-rank-badge');
    expect(badge5.textContent).toContain('🏅');
    expect(badge5.textContent).toContain('#5');
  });
});
