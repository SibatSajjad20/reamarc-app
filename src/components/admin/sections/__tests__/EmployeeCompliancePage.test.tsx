import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { TooltipProvider } from '@radix-ui/react-tooltip';
import { EmployeeCompliancePage } from '../EmployeeCompliancePage';
import { logVarianceService } from '../../../../services/logVarianceService';
import type { EmployeeDetailResponse } from '../../../../types/logVariance';

vi.mock('../../../../context/ToastContext', () => ({
  useToast: () => ({
    addToast: vi.fn(),
    removeToast: vi.fn(),
  }),
}));

vi.mock('../../../../services/logVarianceService', () => ({
  logVarianceService: {
    getEmployeeDetail: vi.fn(),
    exportEmployeeExcel: vi.fn(),
  },
}));

const mockDetail: EmployeeDetailResponse = {
  user: {
    user_id: 'u_1',
    name: 'Alice Cooper',
    avatar: null,
    department: 'Engineering',
    role: 'team_member',
    email: 'alice@acme.com',
    inactive: false,
    joining_date: '2025-01-15',
  },
  summary: {
    days_scheduled: 5,
    days_present: 5,
    days_logged: 5,
    days_missing: 0,
    days_under_target: 1,
    days_absent: 0,
    days_leave: 0,
    days_off: 0,
    days_missing_checkout: 0,
    worked: 2520,
    logged: 2280,
    expected: 2400,
    variance: 240,
    coverage_pct: 90.5,
    avg_logged_per_day: 456,
    avg_worked_per_day: 504,
    avg_logged_per_scheduled_day: 456,
    submission_pct: 100.0,
    attendance_vs_plan_pct: 105.0,
    logged_outside: 0,
    pending_ot: 60,
  },
  range: {
    start: '2026-11-02',
    end: '2026-11-06',
    today_included: false,
    today: '2026-11-10',
  },
  leaderboard_ranks: {
    available: true,
    reason: null,
    from_date: '2026-11-02',
    to_date: '2026-11-06',
    total_people: 14,
    streak: 4,
    shift_logged: {
      rank: 1,
      total_people: 14,
      value: 95.0,
      trend: 2,
      over_logged_hours: 0,
      available: true,
    },
    logged_hours: {
      rank: 2,
      total_people: 14,
      value: 38.0,
      trend: 0,
      over_logged_hours: 0,
      available: true,
    },
    log_accuracy: {
      rank: 3,
      total_people: 14,
      value: 90.5,
      trend: -1,
      over_logged_hours: 0,
      available: true,
    },
  },
  days: [
    {
      date: '2026-11-02',
      status: 'present',
      status_label: 'Present',
      check_in: '09:00',
      check_out: '18:00',
      worked: 540,
      pending_ot: 60,
      expected: 480,
      logged: 480,
      variance: 60,
      coverage_pct: 88.9,
      tone: 'warning',
      flags: ['pending_ot'],
      entries_count: 1,
      compare_ready: true,
      tasks: [
        {
          id: 't_1',
          task_description: 'Backend API redesign',
          client_project: 'Core App',
          task_type: 'feature',
          task_status: 'completed',
          hours_utilized: 8,
          progress_percentage: 100,
        },
      ],
    },
    {
      date: '2026-11-03',
      status: 'wfh',
      status_label: 'WFH',
      check_in: '09:30',
      check_out: '18:30',
      worked: 480,
      pending_ot: 0,
      expected: 480,
      logged: 480,
      variance: 0,
      coverage_pct: 100.0,
      tone: 'success',
      flags: [],
      entries_count: 1,
      compare_ready: true,
      tasks: [
        {
          id: 't_2',
          task_description: 'WFH client deployment',
          client_project: 'Portal',
          task_type: 'deployment',
          task_status: 'completed',
          hours_utilized: 8,
        },
      ],
    },
  ],
};

function renderPage(ui: React.ReactElement) {
  return render(<TooltipProvider>{ui}</TooltipProvider>);
}

describe('EmployeeCompliancePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (logVarianceService.getEmployeeDetail as any).mockResolvedValue(mockDetail);
  });

  it('renders full-screen page with Back button, leaderboard ranks, KPIs, and graphs', async () => {
    const onBack = vi.fn();
    renderPage(
      <EmployeeCompliancePage
        onBack={onBack}
        member={{ user_id: 'u_1', name: 'Alice Cooper', role: 'team_member' }}
        startDate="2026-11-02"
        endDate="2026-11-06"
        rangeLabel="Mon 2 Nov – Fri 6 Nov 2026"
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('employee-compliance-page')).toBeDefined();
      expect(screen.getByTestId('lb-rank-shift-logged')).toBeDefined();
      expect(screen.getByTestId('lb-rank-logged-hours')).toBeDefined();
      expect(screen.getByTestId('lb-rank-log-accuracy')).toBeDefined();
      expect(screen.getByTestId('daily-hours-chart')).toBeDefined();
      expect(screen.getByTestId('daily-coverage-chart')).toBeDefined();
    });

    expect(screen.getByTestId('lb-rank-shift-logged').textContent).toContain('1st');
    expect(screen.getByTestId('lb-rank-shift-logged').textContent).toContain('95%');
    expect(screen.getByTestId('lb-rank-logged-hours').textContent).toContain('2nd');
    expect(screen.getByTestId('lb-rank-logged-hours').textContent).toContain('38h');
    expect(screen.getByTestId('lb-rank-log-accuracy').textContent).toContain('3rd');
    expect(screen.getByTestId('lb-rank-log-accuracy').textContent).toContain('91%');

    // Back button works
    fireEvent.click(screen.getByTestId('employee-page-back-btn'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('renders logged entries with high-contrast text-accent-text (never invisible white text-accent-fg) and expands tasks', async () => {
    renderPage(
      <EmployeeCompliancePage
        onBack={vi.fn()}
        member={{ user_id: 'u_1', name: 'Alice Cooper' }}
        startDate="2026-11-02"
        endDate="2026-11-06"
      />
    );

    await waitFor(() => {
      expect(screen.getByTestId('logged-entry-2026-11-02')).toBeDefined();
      expect(screen.getByTestId('logged-entry-2026-11-03')).toBeDefined();
    });

    const loggedBtn = screen.getByTestId('logged-entry-2026-11-02');
    expect(loggedBtn.className).toContain('text-accent-text');
    expect(loggedBtn.className).not.toContain('text-accent-fg');

    // Expand day tasks
    fireEvent.click(loggedBtn);
    await waitFor(() => {
      expect(screen.getByText('Backend API redesign')).toBeDefined();
      expect(screen.getByText('Core App')).toBeDefined();
    });

    // Expand all tasks also reveals WFH day task
    fireEvent.click(screen.getByText('Expand all tasks'));
    await waitFor(() => {
      expect(screen.getByText('WFH client deployment')).toBeDefined();
    });
  });

  it('exports individual employee Excel report via exportEmployeeExcel', async () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    if (typeof window !== 'undefined' && !window.URL.createObjectURL) {
      window.URL.createObjectURL = vi.fn(() => 'blob:mock');
      window.URL.revokeObjectURL = vi.fn();
    } else if (typeof window !== 'undefined') {
      vi.spyOn(window.URL, 'createObjectURL').mockReturnValue('blob:mock');
      vi.spyOn(window.URL, 'revokeObjectURL').mockImplementation(() => {});
    }
    (logVarianceService.exportEmployeeExcel as any).mockResolvedValue(new Blob());

    renderPage(
      <EmployeeCompliancePage
        onBack={vi.fn()}
        member={{ user_id: 'u_1', name: 'Alice Cooper' }}
        startDate="2026-11-02"
        endDate="2026-11-06"
      />
    );

    await waitFor(() => {
      expect(screen.getByText('Export sheet')).toBeDefined();
    });

    fireEvent.click(screen.getByText('Export sheet'));

    await waitFor(() => {
      expect(logVarianceService.exportEmployeeExcel).toHaveBeenCalledWith(
        'u_1',
        '2026-11-02',
        '2026-11-06'
      );
    });

    clickSpy.mockRestore();
  });
});
