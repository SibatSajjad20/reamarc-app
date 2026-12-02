import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, renderHook, waitFor } from '@testing-library/react';

const authState = vi.hoisted(() => ({
  user: null as any,
}));

const getCalendarMonth = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ events: [], holidays: [], working_saturdays: [] }),
);
const getMyWorkingOverrides = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const getWorkspaces = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const getMembers = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const getAssignees = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: authState.user }),
}));

vi.mock('../../services/attendanceService', () => ({
  attendanceService: {
    getCalendarMonth: (...a: unknown[]) => getCalendarMonth(...a),
    getMyWorkingOverrides: (...a: unknown[]) => getMyWorkingOverrides(...a),
  },
}));

vi.mock('../../services/workspaceService', () => ({
  workspaceService: {
    getWorkspaces: (...a: unknown[]) => getWorkspaces(...a),
    getCachedWorkspaces: () => undefined,
  },
}));

vi.mock('../../services/adminService', () => ({
  adminService: {
    getMembers: (...a: unknown[]) => getMembers(...a),
    getCachedMembers: () => undefined,
    setCachedMembers: vi.fn(),
  },
}));

vi.mock('../../services/crmService', () => ({
  crmService: {
    getAssignees: (...a: unknown[]) => getAssignees(...a),
    getCachedAssignees: () => undefined,
  },
}));

import { useOffDays } from '../useOffDays';
import { useWorkspaces } from '../useWorkspaces';
import { useMemberAvatars } from '../useMemberAvatars';
import { CustomDatePicker } from '../../components/ui/CustomDatePicker';
import { clearAllAppCaches } from '../../utils/cacheBus';

describe('Company module guards (dual-condition)', () => {
  beforeEach(() => {
    clearAllAppCaches();
    getCalendarMonth.mockClear();
    getMyWorkingOverrides.mockClear();
    getWorkspaces.mockClear();
    getMembers.mockClear();
    getAssignees.mockClear();
    authState.user = null;
  });

  describe('useOffDays & CustomDatePicker', () => {
    it('skips /company-calendar and /attendance/my-working-overrides when attendance module is disabled (DataViz)', async () => {
      authState.user = {
        id: 'dv_admin',
        role: 'admin',
        company_id: 'comp_dataviz',
        company_modules: ['sales', 'active_clients', 'content_calendar'],
      };

      const { result } = renderHook(() => useOffDays());
      await waitFor(() => expect(result.current.ready).toBe(true));

      expect(getCalendarMonth).not.toHaveBeenCalled();
      expect(getMyWorkingOverrides).not.toHaveBeenCalled();
    });

    it('fetches calendar and working overrides when attendance module is enabled (Reamarc)', async () => {
      authState.user = {
        id: 'rm_admin',
        role: 'admin',
        company_id: 'comp_reamarc',
        company_modules: null,
      };

      const { result } = renderHook(() => useOffDays());
      await waitFor(() => expect(getCalendarMonth).toHaveBeenCalledTimes(1));
      expect(getMyWorkingOverrides).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(result.current.ready).toBe(true));
    });

    it('CustomDatePicker with default offDayMode="none" does not fetch attendance endpoints', async () => {
      authState.user = {
        id: 'rm_admin',
        role: 'admin',
        company_id: 'comp_reamarc',
        company_modules: null,
      };

      render(<CustomDatePicker value="2026-11-17" onChange={vi.fn()} />);
      await Promise.resolve();
      expect(getCalendarMonth).not.toHaveBeenCalled();
      expect(getMyWorkingOverrides).not.toHaveBeenCalled();
    });

    it('CustomDatePicker with offDayMode="disable" skips attendance fetch on DataViz, fetches on Reamarc', async () => {
      authState.user = {
        id: 'dv_lead',
        role: 'team_lead',
        company_id: 'comp_dataviz',
        company_modules: ['sales', 'active_clients', 'content_calendar'],
      };
      const dv = render(<CustomDatePicker value="2026-11-17" onChange={vi.fn()} offDayMode="disable" />);
      await Promise.resolve();
      expect(getCalendarMonth).not.toHaveBeenCalled();
      dv.unmount();

      authState.user = {
        id: 'rm_lead',
        role: 'team_lead',
        company_id: 'comp_reamarc',
        company_modules: ['attendance', 'daily_log'],
      };
      render(<CustomDatePicker value="2026-11-17" onChange={vi.fn()} offDayMode="disable" />);
      await waitFor(() => expect(getCalendarMonth).toHaveBeenCalledTimes(1));
    });
  });

  describe('useWorkspaces', () => {
    it('skips GET /workspaces when all workspace-backed modules are disabled', async () => {
      authState.user = {
        id: 'only_tasks_admin',
        role: 'admin',
        company_id: 'comp_tasks_only',
        company_modules: ['tasks', 'attendance'],
      };

      renderHook(() => useWorkspaces());
      await Promise.resolve();
      expect(getWorkspaces).not.toHaveBeenCalled();
    });

    it('fetches GET /workspaces when a workspace-backed module (content_calendar) is enabled', async () => {
      authState.user = {
        id: 'dv_admin',
        role: 'admin',
        company_id: 'comp_dataviz',
        company_modules: ['content_calendar'],
      };

      renderHook(() => useWorkspaces());
      await waitFor(() => expect(getWorkspaces).toHaveBeenCalledTimes(1));
    });
  });

  describe('useMemberAvatars', () => {
    it('skips GET /crm/assignees for non-admin when sales module is disabled', async () => {
      authState.user = {
        id: 'lead_no_sales',
        role: 'team_lead',
        company_id: 'comp_cc_only',
        company_modules: ['content_calendar', 'tasks'],
      };

      renderHook(() => useMemberAvatars());
      await Promise.resolve();
      expect(getAssignees).not.toHaveBeenCalled();
    });

    it('fetches GET /crm/assignees for non-admin when sales module is enabled', async () => {
      authState.user = {
        id: 'lead_with_sales',
        role: 'team_lead',
        company_id: 'comp_dataviz',
        company_modules: ['sales', 'content_calendar'],
      };

      renderHook(() => useMemberAvatars());
      await waitFor(() => expect(getAssignees).toHaveBeenCalledTimes(1));
    });
  });
});
