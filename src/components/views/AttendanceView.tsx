import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  Grid,
  BarChart3,
  Inbox,
  Download,
  FilePlus,
  RefreshCw,
  Calendar,
  Users,
  HelpCircle,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { brandNameOf } from '../../utils/branding';
import { useModuleLoadGate } from '../../context/ModuleLoadGate';
import { useToast } from '../../context/ToastContext';
import { attendanceService } from '../../services/attendanceService';
import { adminService } from '../../services/adminService';
import { useCacheInvalidation } from '../../utils/cacheBus';
import { getAttendanceMinDate } from '../../constants/attendance';
import { PageHeader } from '../ui/PageHeader';
import { Button } from '../ui/button';
import { Callout } from '../ui/Callout';
import { cn } from '../../lib/utils';

import type {
  PersonalTimesheetResponse,
  DailyMatrixResponse,
  MonthlyPunctualityResponse,
  AttendanceRequest,
  RequestType,
  AttendanceRecord,
  MissedPunchInquiry,
} from '../../types/attendance';
import type { AdminMember } from '../../types/admin';

import { PersonalTimesheetTable } from '../attendance/PersonalTimesheetTable';
import { DailyAttendanceMatrix } from '../attendance/DailyAttendanceMatrix';
import { MonthlyPunctualityCommandCenter } from '../attendance/MonthlyPunctualityCommandCenter';
import { RequestManagementModal } from '../attendance/RequestManagementModal';
import { ApprovalInboxSection } from '../attendance/ApprovalInboxSection';
import { MissedCheckoutResponseModal } from '../attendance/MissedCheckoutResponseModal';
import { RequestDetailsSheet } from '../attendance/RequestDetailsSheet';
import { FormDialog, FormDialogHeader, FormDialogBody } from '../ui/FormDialogLayout';
import { FormFooter } from '../ui/FormFooter';
import { canReviewLeaveRequest } from '../../utils/leaveRequestAccess';
import type { AttendanceSubSection } from '../../types/attendance';

export type AdminAttendanceSubTab =
  | 'daily-matrix'
  | 'punctuality-hub'
  | 'employee-timesheets'
  | 'approvals';

export type EmployeeAttendanceSubTab =
  | 'timesheet'
  | 'requests'
  | 'approvals';

export interface AttendanceViewProps {
  activeSection?: AttendanceSubSection;
  onSectionChange?: (section: AttendanceSubSection) => void;
  onInitialDataReady?: () => void;
}

export const AttendanceView: React.FC<AttendanceViewProps> = ({
  activeSection,
  onSectionChange,
  onInitialDataReady,
}) => {
  const { user } = useAuth();
  attendanceService.setCompanyScope?.(user?.company_id);
  const { addToast } = useToast();

  const isAdmin = user?.role === 'admin';
  const isHR = user?.role === 'hr';
  const isOperations = user?.role === 'operations';
  const isTeamLead = (user?.role || '').toLowerCase() === 'team_lead';

  // Category 1: Admin, HR, Operations have company-wide management suite
  const isManagementRole = isAdmin || isHR || isOperations;

  // Active Sub-Tab for Management
  const [activeTab, setActiveTab] = useState<AdminAttendanceSubTab>(() => {
    if (activeSection && ['daily-matrix', 'punctuality-hub', 'employee-timesheets', 'approvals'].includes(activeSection)) {
      return activeSection as AdminAttendanceSubTab;
    }
    return 'daily-matrix';
  });

  // Active Sub-Tab for Employee (Team Lead, Team Member)
  const [employeeTab, setEmployeeTab] = useState<EmployeeAttendanceSubTab>(() => {
    if (
      activeSection &&
      (['timesheet', 'requests'].includes(activeSection) ||
        (activeSection === 'approvals' && (user?.role || '').toLowerCase() === 'team_lead'))
    ) {
      return activeSection as EmployeeAttendanceSubTab;
    }
    return 'timesheet';
  });

  // Date and Filter State
  const today = useMemo(() => new Date(), []);
  const [selectedYear, setSelectedYear] = useState<number>(today.getFullYear());
  const [selectedMonth, setSelectedMonth] = useState<number>(today.getMonth() + 1);

  const getTodayIso = () => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const [matrixDate, setMatrixDate] = useState<string>(getTodayIso());
  const [attendanceMinDate, setAttendanceMinDate] = useState<string>(getAttendanceMinDate());
  const [selectedDepartment, setSelectedDepartment] = useState<string>('All');

  // Loading States - If already in session cache, do not show full-page blocking loader!
  const [isLoading, setIsLoading] = useState<boolean>(() => {
    if (attendanceService.getCachedBootstrap()) return false;
    if (isManagementRole) {
      return !attendanceService.getCachedDailyMatrix(getTodayIso(), 'All');
    }
    const d = new Date();
    return !attendanceService.getCachedMyTimesheet(d.getFullYear(), d.getMonth() + 1);
  });
  const [isLoadingTimesheet, setIsLoadingTimesheet] = useState<boolean>(false);
  const [isLoadingRequests, setIsLoadingRequests] = useState<boolean>(!attendanceService.getCachedRequests());
  useModuleLoadGate(isLoading);
  const [isExporting, setIsExporting] = useState<boolean>(false);

  // Data States - Initialized immediately from session cache if returning from another module
  const [timesheetData, setTimesheetData] = useState<PersonalTimesheetResponse | null>(() => {
    const d = new Date();
    return attendanceService.getCachedMyTimesheet(d.getFullYear(), d.getMonth() + 1)?.data || null;
  });
  const [matrixData, setMatrixData] = useState<DailyMatrixResponse | null>(() => {
    return attendanceService.getCachedDailyMatrix(getTodayIso(), 'All')?.data || null;
  });
  const [monthlySummaryData, setMonthlySummaryData] = useState<MonthlyPunctualityResponse | null>(() => {
    const d = new Date();
    return attendanceService.getCachedMonthlySummary(d.getFullYear(), d.getMonth() + 1, 'All')?.data || null;
  });
  const [requests, setRequests] = useState<AttendanceRequest[]>(() => {
    return attendanceService.getCachedRequests()?.data || [];
  });
  const [teamRequests, setTeamRequests] = useState<AttendanceRequest[]>([]);
  const [isLoadingTeamRequests, setIsLoadingTeamRequests] = useState<boolean>(false);
  const [directoryMembers, setDirectoryMembers] = useState<AdminMember[]>([]);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string>('');
  const [employeeTimesheet, setEmployeeTimesheet] = useState<PersonalTimesheetResponse | null>(null);
  const timesheetAbortRef = useRef<AbortController | null>(null);
  const timesheetReqIdRef = useRef(0);
  const matrixAbortRef = useRef<AbortController | null>(null);
  const matrixReqIdRef = useRef(0);
  const [isLoadingMatrix, setIsLoadingMatrix] = useState<boolean>(false);
  const monthlySummaryAbortRef = useRef<AbortController | null>(null);
  const monthlySummaryReqIdRef = useRef(0);
  const [isLoadingMonthlySummary, setIsLoadingMonthlySummary] = useState<boolean>(false);

  // Modal States
  const [isRequestModalOpen, setIsRequestModalOpen] = useState(false);
  const [requestDefaultTab, setRequestDefaultTab] = useState<RequestType>('leave');
  const [initialRecordForReq, setInitialRecordForReq] = useState<AttendanceRecord | null>(null);
  const [editingRequestForModal, setEditingRequestForModal] = useState<AttendanceRequest | null>(null);
  const [timesheetDetailRequest, setTimesheetDetailRequest] = useState<AttendanceRequest | null>(null);
  const [cancellingTimesheetReq, setCancellingTimesheetReq] = useState<AttendanceRequest | null>(null);
  const [clarifyingTimesheetReq, setClarifyingTimesheetReq] = useState<AttendanceRequest | null>(null);
  const [clarifyResponseText, setClarifyResponseText] = useState('');
  const [isTimesheetReqActionLoading, setIsTimesheetReqActionLoading] = useState(false);

  // Missed Punch Inquiries State (For Employee)
  const [pendingInquiries, setPendingInquiries] = useState<MissedPunchInquiry[]>([]);
  const [selectedInquiry, setSelectedInquiry] = useState<MissedPunchInquiry | null>(null);
  const [isResponseModalOpen, setIsResponseModalOpen] = useState(false);

  // ==========================================
  // DATA FETCHING & ORCHESTRATION
  // ==========================================

  const loadPendingInquiries = useCallback(async () => {
    try {
      const data = await attendanceService.getMyPendingMissedPunchInquiries();
      setPendingInquiries(data || []);
    } catch {
      setPendingInquiries([]);
    }
  }, []);

  const loadTimesheet = useCallback(async (y: number, m: number, forceRefresh = false) => {
    const cached = attendanceService.getCachedMyTimesheet(y, m);

    if (cached && !forceRefresh) {
      setTimesheetData(cached.data);

      const now = new Date();
      const isCurrentMonth = y === now.getFullYear() && m === now.getMonth() + 1;
      const isExpired = Date.now() - cached.fetchedAt > 120_000;
      if (!isCurrentMonth || !isExpired) {
        return;
      }
    }

    try {
      const data = await attendanceService.getMyTimesheet(y, m);
      if (data) {
        attendanceService.setCachedMyTimesheet(y, m, data);
        setTimesheetData(data);
      }
    } catch (err: any) {
      console.error('Failed to load timesheet:', err);
    }
  }, []);

  const loadMatrix = useCallback(async (date: string, dept?: string, forceRefresh = false) => {
    const cached = attendanceService.getCachedDailyMatrix(date, dept);

    if (cached && !forceRefresh) {
      setMatrixData(cached.data);
      setIsLoadingMatrix(false);

      const todayIso = getTodayIso();
      const isToday = date === todayIso;
      const isExpired = Date.now() - cached.fetchedAt > 120_000;
      if (!isToday || !isExpired) {
        return;
      }
    } else if (!cached) {
      setIsLoadingMatrix(true);
    }

    matrixAbortRef.current?.abort();
    const controller = new AbortController();
    matrixAbortRef.current = controller;
    const reqId = ++matrixReqIdRef.current;

    try {
      const data = await attendanceService.getDailyMatrix(date, dept, { signal: controller.signal });
      if (reqId !== matrixReqIdRef.current) return;
      if (data) {
        attendanceService.setCachedDailyMatrix(date, data, dept);
        setMatrixData(data);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || err?.status === 499) return;
      if (reqId !== matrixReqIdRef.current) return;
      console.error('Failed to load daily attendance matrix:', err);
    } finally {
      if (reqId === matrixReqIdRef.current) {
        setIsLoadingMatrix(false);
      }
    }
  }, []);

  const loadMonthlySummary = useCallback(
    async (y: number, m: number, dept?: string, forceRefresh = false) => {
      const cached = attendanceService.getCachedMonthlySummary(y, m, dept);

      if (cached && !forceRefresh) {
        setMonthlySummaryData(cached.data);
        setIsLoadingMonthlySummary(false);

        // SWR: Only revalidate in background if it's the current month and data is older than 2 minutes
        const now = new Date();
        const isCurrentMonth = y === now.getFullYear() && m === now.getMonth() + 1;
        const isExpired = Date.now() - cached.fetchedAt > 120_000;
        if (!isCurrentMonth || !isExpired) {
          return;
        }
      } else if (!cached) {
        setIsLoadingMonthlySummary(true);
      }

      monthlySummaryAbortRef.current?.abort();
      const controller = new AbortController();
      monthlySummaryAbortRef.current = controller;
      const reqId = ++monthlySummaryReqIdRef.current;

      try {
        const data = await attendanceService.getMonthlySummary(y, m, dept, { signal: controller.signal });
        if (reqId !== monthlySummaryReqIdRef.current) return;
        if (data && data.year === y && data.month === m) {
          attendanceService.setCachedMonthlySummary(y, m, data, dept);
          setMonthlySummaryData(data);
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || err?.status === 499) return;
        if (reqId !== monthlySummaryReqIdRef.current) return;
        console.error('Failed to load monthly punctuality summary:', err);
      } finally {
        if (reqId === monthlySummaryReqIdRef.current) {
          setIsLoadingMonthlySummary(false);
        }
      }
    },
    []
  );

  const loadTeamRequests = useCallback(async () => {
    if (!isTeamLead) {
      setTeamRequests([]);
      return;
    }
    setIsLoadingTeamRequests(true);
    try {
      const data = await attendanceService.getTeamRequests();
      setTeamRequests(data || []);
    } catch (err: any) {
      console.error('Failed to load team leave requests:', err);
    } finally {
      setIsLoadingTeamRequests(false);
    }
  }, [isTeamLead]);

  const loadRequests = useCallback(async (forceRefresh = false) => {
    const cached = attendanceService.getCachedRequests();
    if (cached && !forceRefresh) {
      setRequests(cached.data);
      if (Date.now() - cached.fetchedAt < 60_000) return;
    }
    setIsLoadingRequests(true);
    try {
      const data = await attendanceService.getRequests();
      setRequests(data || []);
    } catch (err: any) {
      console.error('Failed to load attendance requests:', err);
    } finally {
      setIsLoadingRequests(false);
    }
  }, []);

  const loadDirectoryMembers = useCallback(async () => {
    try {
      const cached = adminService.getCachedMembers();
      // Deactivated people stay pickable so their past timesheets can be opened (listed last).
      const members =
        cached && Date.now() - cached.fetchedAt < 60_000
          ? cached.data
          : await adminService.getMembers();
      const internal = (members || [])
        .filter((m) => m.role !== 'client' && m.role !== 'admin')
        .sort((a, b) => Number(a.is_active === false) - Number(b.is_active === false));
      setDirectoryMembers(internal);
      setSelectedEmployeeId((prev) => {
        if (prev && internal.some((m) => m.id === prev)) return prev;
        return internal[0]?.id || '';
      });
    } catch (err: any) {
      console.error('Failed to load team directory:', err);
    }
  }, []);

  const loadEmployeeTimesheet = useCallback(async (userId: string, y: number, m: number, forceRefresh = false) => {
    if (!userId) {
      setEmployeeTimesheet(null);
      setIsLoadingTimesheet(false);
      return;
    }

    const cached = attendanceService.getCachedEmployeeTimesheet(userId, y, m);

    if (cached && !forceRefresh) {
      setEmployeeTimesheet(cached.data);
      setIsLoadingTimesheet(false);

      const now = new Date();
      const isCurrentMonth = y === now.getFullYear() && m === now.getMonth() + 1;
      const isExpired = Date.now() - cached.fetchedAt > 120_000;
      if (!isCurrentMonth || !isExpired) {
        return;
      }
    } else if (!cached) {
      setIsLoadingTimesheet(true);
      setEmployeeTimesheet(null);
    }

    timesheetAbortRef.current?.abort();
    const controller = new AbortController();
    timesheetAbortRef.current = controller;
    const reqId = ++timesheetReqIdRef.current;

    try {
      const data = await attendanceService.getEmployeeTimesheet(userId, y, m, { signal: controller.signal });
      if (reqId !== timesheetReqIdRef.current) return;
      if (data) {
        attendanceService.setCachedEmployeeTimesheet(userId, y, m, data);
        setEmployeeTimesheet(data);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || err?.status === 499) return;
      if (reqId !== timesheetReqIdRef.current) return;
      console.error('Failed to load employee timesheet:', err);
      setEmployeeTimesheet(null);
    } finally {
      if (reqId === timesheetReqIdRef.current) {
        setIsLoadingTimesheet(false);
      }
    }
  }, []);

  // User-initiated manual refresh trigger (clears all caches and forces fresh fetch)
  const handleRefreshAll = useCallback(async () => {
    attendanceService.clearAllCaches();
    setIsLoading(true);
    try {
      if (isManagementRole) {
        if (activeTab === 'punctuality-hub') {
          await loadMonthlySummary(
            selectedYear,
            selectedMonth,
            selectedDepartment !== 'All' ? selectedDepartment : undefined,
            true
          );
        } else if (activeTab === 'employee-timesheets' && selectedEmployeeId) {
          await loadEmployeeTimesheet(selectedEmployeeId, selectedYear, selectedMonth, true);
        } else {
          await loadMatrix(
            matrixDate,
            selectedDepartment !== 'All' ? selectedDepartment : undefined,
            true
          );
        }
        await Promise.allSettled([
          loadRequests(),
          loadDirectoryMembers(),
          loadPendingInquiries(),
        ]);
      } else {
        await Promise.allSettled([
          loadTimesheet(selectedYear, selectedMonth, true),
          loadRequests(),
          loadPendingInquiries(),
        ]);
      }
    } finally {
      setIsLoading(false);
    }
  }, [
    isManagementRole,
    activeTab,
    selectedEmployeeId,
    loadTimesheet,
    loadMatrix,
    loadMonthlySummary,
    loadEmployeeTimesheet,
    loadRequests,
    loadDirectoryMembers,
    loadPendingInquiries,
    selectedYear,
    selectedMonth,
    selectedDepartment,
    matrixDate,
  ]);

  // First paint is config (and employee timesheet). Management matrix loads after paint.
  useEffect(() => {
    const init = async () => {
      try {
        const bootstrap = await attendanceService.getBootstrap();
        setAttendanceMinDate(bootstrap.config.effective_start_date);
        setMatrixDate((prev) =>
          prev < bootstrap.config.effective_start_date
            ? bootstrap.config.effective_start_date
            : prev
        );
        if (bootstrap.timesheet) {
          attendanceService.setCachedMyTimesheet(selectedYear, selectedMonth, bootstrap.timesheet);
          setTimesheetData(bootstrap.timesheet);
        }
      } finally {
        setIsLoading(false);
        onInitialDataReady?.();
      }
      if (isManagementRole) {
        void loadMatrix(matrixDate, selectedDepartment !== 'All' ? selectedDepartment : undefined);
      } else {
        void loadRequests();
        if (isTeamLead) {
          void loadTeamRequests();
        }
      }
      window.setTimeout(() => {
        void loadPendingInquiries();
      }, 1000);
    };

    void init();
  }, [isManagementRole, isTeamLead, user?.company_id]);

  // SWR: Revalidate quietly on domain invalidations without resetting skeletons or unmounting
  useCacheInvalidation(['attendance', 'requests', 'approvals'], (key) => {
    if (key === 'requests' || key === 'approvals') {
      void loadRequests(true);
      if (isTeamLead) {
        void loadTeamRequests();
      }
    }
    if (key === 'attendance' || key === 'approvals') {
      if (isManagementRole) {
        if (activeTab === 'daily-matrix') {
          void loadMatrix(matrixDate, selectedDepartment !== 'All' ? selectedDepartment : undefined);
        } else if (activeTab === 'punctuality-hub') {
          void loadMonthlySummary(
            selectedYear,
            selectedMonth,
            selectedDepartment !== 'All' ? selectedDepartment : undefined,
            true
          );
        }
      }
      void loadTimesheet(selectedYear, selectedMonth, true);
    }
  });

  useEffect(() => {
    if (!isManagementRole || !selectedEmployeeId) return;
    if (activeTab !== 'employee-timesheets') return;

    const cached = attendanceService.getCachedEmployeeTimesheet(selectedEmployeeId, selectedYear, selectedMonth);
    if (cached) {
      setEmployeeTimesheet(cached.data);
      setIsLoadingTimesheet(false);

      const now = new Date();
      const isCurrentMonth = selectedYear === now.getFullYear() && selectedMonth === now.getMonth() + 1;
      const isExpired = Date.now() - cached.fetchedAt > 120_000;
      if (!isCurrentMonth || !isExpired) {
        return;
      }
    } else {
      setIsLoadingTimesheet(true);
      setEmployeeTimesheet(null);
    }

    const timer = window.setTimeout(() => {
      void loadEmployeeTimesheet(selectedEmployeeId, selectedYear, selectedMonth);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [
    isManagementRole,
    activeTab,
    selectedEmployeeId,
    selectedYear,
    selectedMonth,
    loadEmployeeTimesheet,
  ]);

  // Debounced load for Punctuality Command Center
  useEffect(() => {
    if (!isManagementRole) return;
    if (activeTab !== 'punctuality-hub') return;

    const deptMatch =
      selectedDepartment === 'All'
        ? !monthlySummaryData?.department || monthlySummaryData.department === 'All'
        : monthlySummaryData?.department === selectedDepartment;

    if (
      monthlySummaryData &&
      monthlySummaryData.year === selectedYear &&
      monthlySummaryData.month === selectedMonth &&
      deptMatch
    ) {
      return;
    }

    const cached = attendanceService.getCachedMonthlySummary(selectedYear, selectedMonth, selectedDepartment);

    if (cached) {
      setMonthlySummaryData(cached.data);
      setIsLoadingMonthlySummary(false);

      const now = new Date();
      const isCurrentMonth = selectedYear === now.getFullYear() && selectedMonth === now.getMonth() + 1;
      const isExpired = Date.now() - cached.fetchedAt > 120_000;
      if (!isCurrentMonth || !isExpired) {
        return;
      }
    } else {
      setIsLoadingMonthlySummary(true);
    }

    const timer = window.setTimeout(() => {
      void loadMonthlySummary(
        selectedYear,
        selectedMonth,
        selectedDepartment !== 'All' ? selectedDepartment : undefined
      );
    }, cached ? 1000 : 50);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    isManagementRole,
    activeTab,
    selectedYear,
    selectedMonth,
    selectedDepartment,
    loadMonthlySummary,
    monthlySummaryData,
  ]);

  // Load requests when navigating to Approvals / Requests tab
  useEffect(() => {
    if ((isManagementRole && activeTab === 'approvals') || (!isManagementRole && employeeTab === 'requests')) {
      void loadRequests();
    }
    if (isTeamLead && employeeTab === 'approvals') {
      void loadTeamRequests();
    }
  }, [isManagementRole, isTeamLead, activeTab, employeeTab, loadRequests, loadTeamRequests]);

  // Load directory members on mount for management roles so avatar URLs are cached
  useEffect(() => {
    if (isManagementRole) {
      void loadDirectoryMembers();
    }
  }, [isManagementRole, loadDirectoryMembers]);

  // Clean up abort controllers on unmount
  useEffect(() => {
    return () => {
      matrixAbortRef.current?.abort();
      timesheetAbortRef.current?.abort();
      monthlySummaryAbortRef.current?.abort();
    };
  }, []);

  // Year / Month Change Handler
  const handleYearMonthChange = (year: number, month: number) => {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    let nextYear = year;
    let nextMonth = month;
    if (nextYear < 2026 || (nextYear === 2026 && nextMonth < 8)) {
      nextYear = 2026;
      nextMonth = 8;
    }
    if (nextYear > currentYear || (nextYear === currentYear && nextMonth > currentMonth)) {
      nextYear = currentYear;
      nextMonth = currentMonth;
    }
    setSelectedYear(nextYear);
    setSelectedMonth(nextMonth);

    if (isManagementRole && activeTab === 'punctuality-hub') {
      const cached = attendanceService.getCachedMonthlySummary(nextYear, nextMonth, selectedDepartment);
      if (cached) {
        setMonthlySummaryData(cached.data);
        setIsLoadingMonthlySummary(false);
      }
    } else if (isManagementRole && activeTab === 'employee-timesheets' && selectedEmployeeId) {
      const cached = attendanceService.getCachedEmployeeTimesheet(selectedEmployeeId, nextYear, nextMonth);
      if (cached) {
        setEmployeeTimesheet(cached.data);
        setIsLoadingTimesheet(false);
      }
    } else if (!isManagementRole) {
      const cached = attendanceService.getCachedMyTimesheet(nextYear, nextMonth);
      if (cached) {
        setTimesheetData(cached.data);
      }
      loadTimesheet(nextYear, nextMonth);
    }
  };

  // Open Request Modal Helper
  const handleOpenRequestModal = (
    defaultTab: RequestType = 'leave',
    record?: AttendanceRecord | null
  ) => {
    setEditingRequestForModal(null);
    setRequestDefaultTab(defaultTab);
    setInitialRecordForReq(record || null);
    setIsRequestModalOpen(true);
  };

  const handleOpenEditRegularizationModal = (req: AttendanceRequest) => {
    setTimesheetDetailRequest(null);
    setEditingRequestForModal(req);
    setRequestDefaultTab('regularization');
    setInitialRecordForReq(null);
    setIsRequestModalOpen(true);
  };

  const handleConfirmCancelTimesheetRequest = async () => {
    if (!cancellingTimesheetReq) return;
    try {
      setIsTimesheetReqActionLoading(true);
      await attendanceService.deleteRequest(cancellingTimesheetReq.id);
      addToast(
        'Request cancelled',
        `Your punch correction request for ${cancellingTimesheetReq.regularization_date || cancellingTimesheetReq.start_date} has been cancelled.`,
        'info'
      );
      setCancellingTimesheetReq(null);
      setTimesheetDetailRequest(null);
      await Promise.allSettled([loadRequests(true), loadTimesheet(selectedYear, selectedMonth, true)]);
    } catch (err: any) {
      addToast('Cancel Failed', err.response?.data?.detail || err.message || 'Could not cancel request.', 'error');
    } finally {
      setIsTimesheetReqActionLoading(false);
    }
  };

  const handleConfirmClarifyTimesheetRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clarifyingTimesheetReq || !clarifyResponseText.trim()) {
      addToast('Response Required', 'Please provide the requested explanation.', 'warning');
      return;
    }
    try {
      setIsTimesheetReqActionLoading(true);
      await attendanceService.clarifyRequest(clarifyingTimesheetReq.id, {
        clarification_response: clarifyResponseText.trim(),
      });
      addToast('Details sent', 'Your updated details have been submitted for review.', 'success');
      setClarifyingTimesheetReq(null);
      setTimesheetDetailRequest(null);
      await loadRequests(true);
    } catch (err: any) {
      addToast('Submission Failed', err.response?.data?.detail || err.message || 'Could not submit clarification.', 'error');
    } finally {
      setIsTimesheetReqActionLoading(false);
    }
  };

  const handleExportExcel = async () => {
    try {
      setIsExporting(true);
      addToast('Preparing export…', 'Building multi-tab workbook with company summary & employee timesheets...', 'info');

      const blob = await attendanceService.exportAttendanceExcel(
        selectedYear,
        selectedMonth,
        selectedDepartment !== 'All' ? selectedDepartment : undefined
      );

      const compPrefix = (brandNameOf(user?.company) || 'Company').replace(/[^a-zA-Z0-9_-]/g, '_');
      const filename = `${compPrefix}_Attendance_Summary_${selectedYear}_${String(selectedMonth).padStart(2, '0')}.xlsx`;
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', filename);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);

      addToast('Export downloaded', 'Excel workbook downloaded successfully.', 'success');
    } catch (err: any) {
      console.error('Export failed:', err);
      addToast('Export Failed', err.message || 'Could not generate Excel file.', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  const handleSelectManagementTab = useCallback(
    (tab: AdminAttendanceSubTab) => {
      setActiveTab(tab);
      onSectionChange?.(tab);
      if (tab === 'daily-matrix') {
        const cached = attendanceService.getCachedDailyMatrix(
          matrixDate,
          selectedDepartment !== 'All' ? selectedDepartment : undefined
        );
        if (cached) {
          setMatrixData(cached.data);
          setIsLoadingMatrix(false);
        }
      } else if (tab === 'punctuality-hub') {
        const cached = attendanceService.getCachedMonthlySummary(
          selectedYear,
          selectedMonth,
          selectedDepartment !== 'All' ? selectedDepartment : undefined
        );
        if (cached) {
          setMonthlySummaryData(cached.data);
          setIsLoadingMonthlySummary(false);
        }
      } else if (tab === 'employee-timesheets') {
        if (selectedEmployeeId) {
          const cached = attendanceService.getCachedEmployeeTimesheet(
            selectedEmployeeId,
            selectedYear,
            selectedMonth
          );
          if (cached) {
            setEmployeeTimesheet(cached.data);
            setIsLoadingTimesheet(false);
          }
        }
      }
    },
    [matrixDate, selectedDepartment, selectedYear, selectedMonth, selectedEmployeeId, onSectionChange]
  );

  const handleSelectEmployeeTab = useCallback(
    (tab: EmployeeAttendanceSubTab) => {
      setEmployeeTab(tab);
      onSectionChange?.(tab);
    },
    [onSectionChange]
  );

  useEffect(() => {
    if (!activeSection) return;
    if (isManagementRole) {
      if (['daily-matrix', 'punctuality-hub', 'employee-timesheets', 'approvals'].includes(activeSection)) {
        handleSelectManagementTab(activeSection as AdminAttendanceSubTab);
      }
    } else {
      if (
        ['timesheet', 'requests'].includes(activeSection) ||
        (activeSection === 'approvals' && isTeamLead)
      ) {
        handleSelectEmployeeTab(activeSection as EmployeeAttendanceSubTab);
      }
    }
  }, [activeSection, isManagementRole, isTeamLead, handleSelectManagementTab, handleSelectEmployeeTab]);

  // Filter requests for non-admin to show only their own requests
  const myRequests = useMemo(() => {
    if (isManagementRole) return requests;
    return requests.filter((r) => r.user_id === user?.id);
  }, [requests, isManagementRole, user?.id]);

  const pendingRequestsCount = useMemo(() => {
    return requests.filter((r) => r.status === 'pending' || r.status === 'appealed').length;
  }, [requests]);

  const teamPendingCount = useMemo(() => {
    if (!isTeamLead) return 0;
    return teamRequests.filter(
      (r) =>
        (r.status === 'pending' || r.status === 'appealed') &&
        canReviewLeaveRequest(user?.id, user?.role, r)
    ).length;
  }, [isTeamLead, teamRequests, user?.id, user?.role]);

  const sectionDescription = useMemo(() => {
    if (isManagementRole) {
      switch (activeTab) {
        case 'daily-matrix':
          return "Who's in today and how the day is going.";
        case 'punctuality-hub':
          return 'Monthly lateness, absences and hours by person.';
        case 'employee-timesheets':
          return 'Daily punches for any team member.';
        case 'approvals':
          return 'Leave, WFH and adjustment requests.';
        default:
          return 'Company-wide attendance and punctuality records.';
      }
    } else {
      switch (employeeTab) {
        case 'timesheet':
          return 'Your punches and hours this month.';
        case 'requests':
          return 'Leave, WFH and time adjustments.';
        case 'approvals':
          return 'Review leave and WFH requests from members in your department(s).';
        default:
          return 'Your personal attendance records.';
      }
    }
  }, [isManagementRole, activeTab, employeeTab]);

  return (
    <div className="flex-1 flex flex-col h-full min-h-0 min-w-0 bg-canvas attendance-view">
      {/* ── Page Header & Navigation Tabs ───────────────────────────── */}
      <div className="bg-surface border-b border-border shrink-0 px-4 sm:px-6 lg:px-8 pt-5">
        <PageHeader
          title="Attendance"
          description={sectionDescription}
          actions={
            <>
              <Button
                variant="secondary"
                size="md"
                onClick={handleRefreshAll}
                loading={isLoading}
                icon={RefreshCw}
                aria-label="Refresh attendance data"
              >
                Refresh
              </Button>
              {isManagementRole ? (
                <Button
                  variant="secondary"
                  size="md"
                  onClick={handleExportExcel}
                  loading={isExporting}
                  icon={Download}
                  aria-label="Export attendance Excel workbook"
                >
                  Export
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="md"
                  onClick={() => handleOpenRequestModal('leave')}
                  icon={FilePlus}
                  aria-label="Submit new leave or regularization request"
                >
                  New request
                </Button>
              )}
            </>
          }
        >
          {/* Section Tabs */}
          <div className="flex gap-6 overflow-x-auto -mb-px">
            {isManagementRole ? (
              <>
                <button
                  type="button"
                  onClick={() => handleSelectManagementTab('daily-matrix')}
                  className={cn(
                    'h-10 inline-flex items-center gap-2 border-b-2 text-ui transition-colors cursor-pointer',
                    activeTab === 'daily-matrix'
                      ? 'border-accent text-fg font-medium'
                      : 'border-transparent text-fg-muted hover:text-fg font-normal'
                  )}
                >
                  <Grid className="w-4 h-4" />
                  <span>Daily attendance</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectManagementTab('punctuality-hub')}
                  className={cn(
                    'h-10 inline-flex items-center gap-2 border-b-2 text-ui transition-colors cursor-pointer',
                    activeTab === 'punctuality-hub'
                      ? 'border-accent text-fg font-medium'
                      : 'border-transparent text-fg-muted hover:text-fg font-normal'
                  )}
                >
                  <BarChart3 className="w-4 h-4" />
                  <span>Punctuality reports</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectManagementTab('employee-timesheets')}
                  className={cn(
                    'h-10 inline-flex items-center gap-2 border-b-2 text-ui transition-colors cursor-pointer',
                    activeTab === 'employee-timesheets'
                      ? 'border-accent text-fg font-medium'
                      : 'border-transparent text-fg-muted hover:text-fg font-normal'
                  )}
                >
                  <Users className="w-4 h-4" />
                  <span>Timesheets</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectManagementTab('approvals')}
                  className={cn(
                    'h-10 inline-flex items-center gap-2 border-b-2 text-ui transition-colors cursor-pointer',
                    activeTab === 'approvals'
                      ? 'border-accent text-fg font-medium'
                      : 'border-transparent text-fg-muted hover:text-fg font-normal'
                  )}
                >
                  <Inbox className="w-4 h-4" />
                  <span>Approvals</span>
                  {pendingRequestsCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full text-micro font-medium bg-accent-soft-2 text-accent-text font-numeric">
                      {pendingRequestsCount}
                    </span>
                  )}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => handleSelectEmployeeTab('timesheet')}
                  className={cn(
                    'h-10 inline-flex items-center gap-2 border-b-2 text-ui transition-colors cursor-pointer',
                    employeeTab === 'timesheet'
                      ? 'border-accent text-fg font-medium'
                      : 'border-transparent text-fg-muted hover:text-fg font-normal'
                  )}
                >
                  <Calendar className="w-4 h-4" />
                  <span>My timesheet</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectEmployeeTab('requests')}
                  className={cn(
                    'h-10 inline-flex items-center gap-2 border-b-2 text-ui transition-colors cursor-pointer',
                    employeeTab === 'requests'
                      ? 'border-accent text-fg font-medium'
                      : 'border-transparent text-fg-muted hover:text-fg font-normal'
                  )}
                >
                  <Inbox className="w-4 h-4" />
                  <span>My requests</span>
                  {myRequests.filter((r) => r.status === 'pending').length > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full text-micro font-medium bg-accent-soft-2 text-accent-text font-numeric">
                      {myRequests.filter((r) => r.status === 'pending').length}
                    </span>
                  )}
                </button>
                {isTeamLead && (
                  <button
                    type="button"
                    onClick={() => handleSelectEmployeeTab('approvals')}
                    className={cn(
                      'h-10 inline-flex items-center gap-2 border-b-2 text-ui transition-colors cursor-pointer',
                      employeeTab === 'approvals'
                        ? 'border-accent text-fg font-medium'
                        : 'border-transparent text-fg-muted hover:text-fg font-normal'
                    )}
                  >
                    <Users className="w-4 h-4" />
                    <span>Team approvals</span>
                    {teamPendingCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded-full text-micro font-medium bg-accent-soft-2 text-accent-text font-numeric">
                        {teamPendingCount}
                      </span>
                    )}
                  </button>
                )}
              </>
            )}
          </div>
        </PageHeader>
      </div>

      {/* ── Scrollable Body ─────────────────────────────────────────── */}
      <div className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden custom-scrollbar p-4 sm:p-6 lg:p-8 space-y-6">
        {/* Actionable Missed Punch Inquiry Banner */}
        {pendingInquiries.length > 0 && (
          <Callout
            variant="warning"
            title={`Action required: Missed checkout inquiry (${pendingInquiries.length})`}
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setSelectedInquiry(pendingInquiries[0]);
                  setIsResponseModalOpen(true);
                }}
              >
                Submit checkout
              </Button>
            }
          >
            HR requested your check-out time for{' '}
            <strong className="font-numeric font-medium">
              {pendingInquiries.map((i) => i.date).join(', ')}
            </strong>
            . Submit your check-out time and reason to regularize the shift.
          </Callout>
        )}

        {/* VIEW TYPE A: MANAGEMENT ROLE (Admin, HR, Operations) */}
        {isManagementRole ? (
          <>
            {/* SUB-TAB 1: DAILY MATRIX */}
            {activeTab === 'daily-matrix' && (
              <DailyAttendanceMatrix
                matrixData={matrixData}
                selectedDate={matrixDate}
                onDateChange={(d) => {
                  setMatrixDate(d);
                  const cached = attendanceService.getCachedDailyMatrix(d, selectedDepartment);
                  if (cached) {
                    setMatrixData(cached.data);
                    setIsLoadingMatrix(false);
                  }
                  loadMatrix(d, selectedDepartment);
                }}
                selectedDepartment={selectedDepartment}
                onDepartmentChange={(dept) => {
                  setSelectedDepartment(dept);
                  const cached = attendanceService.getCachedDailyMatrix(matrixDate, dept);
                  if (cached) {
                    setMatrixData(cached.data);
                    setIsLoadingMatrix(false);
                  }
                  loadMatrix(matrixDate, dept);
                }}
                isLoading={isLoading || isLoadingMatrix}
                onRefresh={() => loadMatrix(matrixDate, selectedDepartment, true)}
                canEditOverride={isAdmin || isHR}
                minDate={attendanceMinDate}
                onSelectEmployee={(userId) => {
                  setSelectedEmployeeId(userId);
                  const [y, m] = matrixDate.split('-').map(Number);
                  if (y) setSelectedYear(y);
                  if (m) setSelectedMonth(m);
                  const targetYear = y || selectedYear;
                  const targetMonth = m || selectedMonth;
                  const cached = attendanceService.getCachedEmployeeTimesheet(userId, targetYear, targetMonth);
                  if (cached) {
                    setEmployeeTimesheet(cached.data);
                    setIsLoadingTimesheet(false);
                  }
                  setActiveTab('employee-timesheets');
                }}
              />
            )}

            {/* SUB-TAB 2: PUNCTUALITY COMMAND CENTER */}
            {activeTab === 'punctuality-hub' && (
              <MonthlyPunctualityCommandCenter
                summaryData={monthlySummaryData}
                selectedYear={selectedYear}
                selectedMonth={selectedMonth}
                onYearMonthChange={handleYearMonthChange}
                selectedDepartment={selectedDepartment}
                onDepartmentChange={(dept) => {
                  setSelectedDepartment(dept);
                  const cached = attendanceService.getCachedMonthlySummary(selectedYear, selectedMonth, dept);
                  if (cached) {
                    setMonthlySummaryData(cached.data);
                    setIsLoadingMonthlySummary(false);
                  }
                }}
                isLoading={isLoadingMonthlySummary}
                onExportExcel={handleExportExcel}
                isExporting={isExporting}
                onSelectEmployee={(userId) => {
                  setSelectedEmployeeId(userId);
                  const cached = attendanceService.getCachedEmployeeTimesheet(userId, selectedYear, selectedMonth);
                  if (cached) {
                    setEmployeeTimesheet(cached.data);
                    setIsLoadingTimesheet(false);
                  }
                  setActiveTab('employee-timesheets');
                }}
              />
            )}

            {/* SUB-TAB 3: INDIVIDUAL EMPLOYEE TIMESHEETS */}
            {activeTab === 'employee-timesheets' && (
              <div className="space-y-4">
                <div className="p-3 bg-surface rounded-xl border border-border shadow-xs">
                  <div className="overflow-x-auto custom-scrollbar">
                    <div className="flex flex-nowrap items-center gap-1.5 py-0.5">
                      {directoryMembers.length === 0 ? (
                        <p className="text-xs text-fg-muted py-1.5 px-1 whitespace-nowrap">No internal employees found.</p>
                      ) : (
                        directoryMembers.map((m) => {
                          const selected = m.id === selectedEmployeeId;
                          return (
                            <Button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                setSelectedEmployeeId(m.id);
                                const cached = attendanceService.getCachedEmployeeTimesheet(m.id, selectedYear, selectedMonth);
                                if (cached) {
                                  setEmployeeTimesheet(cached.data);
                                  setIsLoadingTimesheet(false);
                                }
                              }}
                              variant={selected ? 'primary' : 'secondary'}
                              size="sm"
                              className="shrink-0"
                              title={
                                (m.department ? `${m.full_name} · ${m.department}` : m.full_name) +
                                (m.is_active === false ? ' · Inactive' : '')
                              }
                              loading={selected && isLoadingTimesheet}
                            >
                              {m.full_name || m.email}
                              {m.is_active === false && (
                                <span className="ml-1 text-[10px] uppercase tracking-wide opacity-70">Inactive</span>
                              )}
                            </Button>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>

                {selectedEmployeeId ? (
                  <PersonalTimesheetTable
                    records={employeeTimesheet?.records || []}
                    summary={employeeTimesheet?.summary || null}
                    selectedYear={selectedYear}
                    selectedMonth={selectedMonth}
                    onYearMonthChange={handleYearMonthChange}
                    isLoading={isLoadingTimesheet}
                    readOnly
                    allowHistoryMonths
                    employeeId={selectedEmployeeId}
                    inactiveFrom={
                      employeeTimesheet?.deactivation_date ??
                      directoryMembers.find((m) => m.id === selectedEmployeeId)?.deactivation_date ??
                      null
                    }
                    joiningDate={
                      directoryMembers.find((m) => m.id === selectedEmployeeId)?.joining_date
                    }
                    canInquireMissedPunch={
                      (isAdmin || isHR) && Boolean(user?.id) && selectedEmployeeId !== user?.id
                    }
                    employeeName={
                      employeeTimesheet?.employee_name ||
                      directoryMembers.find((m) => m.id === selectedEmployeeId)?.full_name
                    }
                  />
                ) : (
                  <div className="py-16 text-center text-fg-muted text-sm">
                    No internal employees found to display.
                  </div>
                )}
              </div>
            )}

            {/* SUB-TAB 4: APPROVALS & REQUESTS */}
            {activeTab === 'approvals' && (
              <ApprovalInboxSection
                requests={requests}
                isLoading={isLoading || isLoadingRequests}
                onRefresh={loadRequests}
                canReview={isAdmin || isHR || isOperations}
              />
            )}
          </>
        ) : (
          /* VIEW TYPE B: EMPLOYEE ROLE (Team Leads & Team Members) */
          <>
            {/* SUB-TAB 1: PERSONAL MONTHLY TIMESHEET */}
            {employeeTab === 'timesheet' && (
              <PersonalTimesheetTable
                records={timesheetData?.records || []}
                summary={timesheetData?.summary || null}
                selectedYear={selectedYear}
                selectedMonth={selectedMonth}
                onYearMonthChange={handleYearMonthChange}
                isLoading={isLoading}
                allowHistoryMonths
                joiningDate={user?.joining_date}
                requests={myRequests}
                onViewRequest={(req) => setTimesheetDetailRequest(req)}
                onOpenRegularizationModal={(record) =>
                  handleOpenRequestModal('regularization', record)
                }
              />
            )}

            {/* SUB-TAB 2: MY SUBMITTED REQUESTS & APPEALS */}
            {employeeTab === 'requests' && (
              <ApprovalInboxSection
                requests={myRequests}
                isLoading={isLoading || isLoadingRequests}
                onRefresh={loadRequests}
                canReview={false}
                onEditRegularization={handleOpenEditRegularizationModal}
              />
            )}

            {/* SUB-TAB 3: TEAM LEAD APPROVALS INBOX */}
            {isTeamLead && employeeTab === 'approvals' && (
              <ApprovalInboxSection
                requests={teamRequests}
                isLoading={isLoading || isLoadingTeamRequests}
                onRefresh={() => {
                  void loadTeamRequests();
                  void loadRequests(true);
                }}
                canReview={true}
              />
            )}
          </>
        )}
      </div>

      {/* Modals */}
      <RequestManagementModal
        isOpen={isRequestModalOpen}
        onClose={() => {
          setIsRequestModalOpen(false);
          setEditingRequestForModal(null);
        }}
        onSuccess={() => {
          loadRequests(true);
          if (!isManagementRole) {
            loadTimesheet(selectedYear, selectedMonth, true);
          }
        }}
        defaultTab={requestDefaultTab}
        initialRecord={initialRecordForReq}
        existingRequests={myRequests}
        editingRequest={editingRequestForModal}
      />

      <RequestDetailsSheet
        isOpen={Boolean(timesheetDetailRequest)}
        onClose={() => setTimesheetDetailRequest(null)}
        request={timesheetDetailRequest}
        currentUser={user}
        onEditRegularization={handleOpenEditRegularizationModal}
        onClarify={(req) => {
          setClarifyingTimesheetReq(req);
          setClarifyResponseText('');
        }}
        onDelete={(req) => setCancellingTimesheetReq(req)}
      />

      {clarifyingTimesheetReq && (
        <FormDialog
          isOpen={Boolean(clarifyingTimesheetReq)}
          onClose={() => setClarifyingTimesheetReq(null)}
          maxWidth="md"
        >
          <FormDialogHeader
            title="Provide Requested Clarification"
            icon={<HelpCircle className="w-4 h-4 text-info-fg" />}
            onClose={() => setClarifyingTimesheetReq(null)}
          />
          <form onSubmit={handleConfirmClarifyTimesheetRequest} className="flex flex-col flex-1 min-h-0">
            <FormDialogBody className="space-y-4 text-xs">
              {clarifyingTimesheetReq.clarification_prompt && (
                <Callout variant="info" title="HR / Reviewer Question:">
                  {clarifyingTimesheetReq.clarification_prompt}
                </Callout>
              )}
              <div>
                <label className="block font-medium text-fg mb-1">
                  Your Explanation / Response
                </label>
                <textarea
                  rows={4}
                  required
                  placeholder="Provide detailed breakdown or answer the reviewer's inquiry..."
                  value={clarifyResponseText}
                  onChange={(e) => setClarifyResponseText(e.target.value)}
                  className="w-full px-3 py-2 rounded-md bg-surface border border-border text-fg placeholder:text-fg-muted focus:outline-none focus:ring-1 focus:ring-ring"
                />
              </div>
            </FormDialogBody>
            <FormFooter>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setClarifyingTimesheetReq(null)}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={isTimesheetReqActionLoading}
              >
                {isTimesheetReqActionLoading ? 'Submitting...' : 'Submit Clarification'}
              </Button>
            </FormFooter>
          </form>
        </FormDialog>
      )}

      {cancellingTimesheetReq && (
        <FormDialog
          isOpen={Boolean(cancellingTimesheetReq)}
          onClose={() => setCancellingTimesheetReq(null)}
          maxWidth="sm"
        >
          <FormDialogHeader
            title="Cancel Request"
            icon={<Trash2 className="w-4 h-4 text-danger-fg" />}
            onClose={() => setCancellingTimesheetReq(null)}
          />
          <FormDialogBody className="text-xs text-fg-2">
            Are you sure you want to cancel and withdraw your{' '}
            <strong className="text-fg">punch correction</strong> request for{' '}
            <strong className="text-fg">
              {cancellingTimesheetReq.regularization_date || cancellingTimesheetReq.start_date}
            </strong>
            ? It will be removed for everyone.
          </FormDialogBody>
          <FormFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setCancellingTimesheetReq(null)}
              disabled={isTimesheetReqActionLoading}
            >
              Keep request
            </Button>
            <Button
              type="button"
              variant="danger"
              size="sm"
              onClick={handleConfirmCancelTimesheetRequest}
              disabled={isTimesheetReqActionLoading}
            >
              {isTimesheetReqActionLoading ? 'Cancelling...' : 'Cancel request'}
            </Button>
          </FormFooter>
        </FormDialog>
      )}

      <MissedCheckoutResponseModal
        isOpen={isResponseModalOpen}
        inquiry={selectedInquiry}
        onClose={() => {
          setIsResponseModalOpen(false);
          setSelectedInquiry(null);
        }}
        onSuccess={() => {
          loadPendingInquiries();
          loadTimesheet(selectedYear, selectedMonth);
        }}
      />
    </div>
  );
};

