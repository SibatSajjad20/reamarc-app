import { apiClient } from './apiClient';
import type { GetLeaderboardParams, LeaderboardResponse } from '../types/leaderboard';

export const leaderboardService = {
  async getLeaderboard(
    params: GetLeaderboardParams,
    options?: { signal?: AbortSignal },
  ): Promise<LeaderboardResponse> {
    const qs = new URLSearchParams();
    qs.set('period', params.period);
    qs.set('metric', params.metric);
    if (params.period === 'custom') {
      if (params.from) qs.set('from', params.from);
      if (params.to) qs.set('to', params.to);
    }
    if (params.department && params.department !== 'All') {
      qs.set('department', params.department);
    }
    return apiClient.get<LeaderboardResponse>(`/leaderboard?${qs.toString()}`, options);
  },
};
