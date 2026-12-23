/**
 * Employee Command Center Dashboard View.
 * Role-based dashboard: Admin, Operations, HR, Team Lead, and Team Member.
 */

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { ViewType } from '../../types';
import { useAuth } from '../../context/AuthContext';
import { brandNameOf } from '../../utils/branding';
import { attendanceService } from '../../services/attendanceService';
import { dashboardService } from '../../services/dashboardService';
import { dailyLogService } from '../../services/dailyLogService';
import { logExceptionService } from '../../services/logExceptionService';
import { websiteProjectService } from '../../services/websiteProjectService';
import { contentCalendarService } from '../../services/contentCalendarService';
import { useCacheInvalidation } from '../../utils/cacheBus';
import { getContentCalendarBucket } from '../../utils/contentCalendarWorkflow';
import { usePermissions } from '../../hooks/usePermissions';
import { expectedHoursForStripDay } from '../../utils/logTimeChecks';

import type {
  TodayAttendanceResponse,
  PersonalTimesheetResponse,
  DailyMatrixResponse,
  AttendanceRequest,
} from '../../types/attendance';
import type {
  OperatingSnapshot,
  DayTarget,
  TeamHoursMember,
  UserLogActivity,
} from '../../types/dailyLog';
import type { ContentCalendarItem } from '../../types/contentCalendar';

import { PageHeader } from '../ui/PageHeader';
import { Button } from '../ui/button';
import { RequestManagementModal } from '../attendance/RequestManagementModal';
import { EmployeePunchCard } from '../attendance/EmployeePunchCard';

import { TeamDailyAttendanceCard } from '../dashboard/TeamDailyAttendanceCard';
import { LogComplianceCard } from '../dashboard/LogComplianceCard';
import { StageCountCard, type StageItem } from '../dashboard/StageCountCard';
import { NeedsAttentionCard, type NeedsAttentionItem } from '../dashboard/NeedsAttentionCard';
import {
  LoggedThisWeekCard,
  AtWorkThisWeekCard,
  PresentInMonthCard,
  type DailyStripDay,
  type MonthDot,
} from '../dashboard/StatCards';
import { TeamHoursChart } from '../dashboard/TeamHoursChart';
import { MyHoursChart, type MyHoursDay } from '../dashboard/MyHoursChart';
import { HrAttendanceTodayCard } from '../dashboard/HrAttendanceTodayCard';
import { HrApprovalInboxCard } from '../dashboard/HrApprovalInboxCard';
import { EvaluationDashboardCard } from '../dashboard/EvaluationDashboardCard';

import {
  Clock,
  ShieldCheck,
  CalendarCheck,
  Plus,
  ClipboardList,
  Fingerprint,
  FileWarning,
  FileText,
  Calendar,
  Phone,
  Globe,
  AlertCircle,
  Handshake,
} from 'lucide-react';
import { useOffDays } from '../../hooks/useOffDays';
import { getDashboardCache, setDashboardCache } from '../../utils/dashboardCache';
import { crmApprovalsService } from '../../services/crmApprovalsService';
import { isCompanyModuleEnabled } from '../../utils/companyModules';
import { leaderboardService } from '../../services/leaderboardService';
import { LeaderboardRankBadge } from '../leaderboard/LeaderboardRankBadge';
import type { LeaderboardMyRank } from '../../types/leaderboard';

export type DepartmentCategory = 'sales' | 'website' | 'content' | 'marketing' | 'hr' | 'ai' | 'general';

export function getDepartmentCategory(user?: any): DepartmentCategory {
  if (!user) return 'general';
  const role = (user.role || '').toLowerCase().trim();
  const primaryDept = (user.primary_department || user.permissions?.primary_department || user.department || '').toLowerCase().trim();
  const depts: string[] = Array.isArray(user.departments)
    ? user.departments.map((d: string) => (d || '').toLowerCase().trim())
    : Array.isArray(user.permissions?.departments)
      ? user.permissions.departments.map((d: string) => (d || '').toLowerCase().trim())
      : [];
  const all = [primaryDept, ...depts].filter(Boolean);

  if (role === 'hr' || all.some((d) => d === 'hr')) return 'hr';
  if (primaryDept === 'sales' || all.some((d) => d === 'sales')) return 'sales';
  if (all.some((d) => d === 'ai' || d.includes('ai') || d.includes('artificial'))) return 'ai';
  if (primaryDept.includes('web') || primaryDept.includes('software') || primaryDept.includes('dev') || primaryDept.includes('seo') || all.some((d) => d.includes('web') || d.includes('software') || d.includes('dev') || d.includes('seo'))) return 'website';
  if (primaryDept.includes('content') || primaryDept.includes('creative') || primaryDept.includes('social') || all.some((d) => d.includes('content') || d.includes('creative') || d.includes('social'))) return 'content';
  if (primaryDept.includes('marketing') || all.some((d) => d.includes('marketing'))) return 'marketing';

  if (role === 'admin') return 'sales';
  return 'general';
}

export function getDepartmentCategories(user?: any): DepartmentCategory[] {
  if (!user) return [];
  const role = (user.role || '').toLowerCase().trim();
  if (role === 'admin' || role === 'operations' || role === 'hr') return [];

  const rawDepts: string[] = [];
  if (user.primary_department) rawDepts.push(user.primary_department);
  if (Array.isArray(user.departments)) {
    user.departments.forEach((d: string) => {
      if (d) rawDepts.push(d);
    });
  } else if (Array.isArray(user.permissions?.departments)) {
    user.permissions.departments.forEach((d: string) => {
      if (d) rawDepts.push(d);
    });
  } else if (user.department) {
    rawDepts.push(user.department);
  }

  const cats = new Set<DepartmentCategory>();
  for (const d of rawDepts) {
    const s = d.toLowerCase().trim();
    if (s.includes('sales')) cats.add('sales');
    else if (s.includes('web') || s.includes('software') || s.includes('dev') || s.includes('seo')) cats.add('website');
    else if (s.includes('content') || s.includes('creative') || s.includes('social')) cats.add('content');
    else if (s.includes('marketing')) cats.add('marketing');
  }

  return Array.from(cats).slice(0, 2);
}

interface DashboardViewProps {
  onNavigateView: (view: ViewType, subSection?: string) => void;
  onInitialDataReady?: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({ onNavigateView, onInitialDataReady }) => {
  const { user } = useAuth();
  attendanceService.setCompanyScope?.(user?.company_id);
  const perms = usePermissions();
  const role = (user?.role || '').toLowerCase().trim();
  const isAdmin = role === 'admin';
  const isOps = role === 'operations';
  const isHR = role === 'hr';
  const isLead = role === 'team_lead';
  const isMember = role === 'team_member';
  const isLogger = !isAdmin && !isOps;

  // Date context
  const today = useMemo(() => new Date(), []);
  const todayIso = useMemo(() => {
    const y = today.getFullYear();
    const m = String(today.getMonth() + 1).padStart(2, '0');
    const d = String(today.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }, [today]);


  const currentYear = today.getFullYear();
  const currentMonth = today.getMonth() + 1;
  const monthName = today.toLocaleDateString('en-US', { month: 'long' });

  // Dashboard cache lookup
  const cacheKey = `${user?.company_id || 'no-company'}-${user?.id || 'anon'}-${todayIso}`;
  const initialCache = useMemo(() => getDashboardCache(cacheKey), [cacheKey]);

  // Summary loading state
  const [isLoadingSummary, setIsLoadingSummary] = useState(false);
  const [isLoadingTeamMatrix, setIsLoadingTeamMatrix] = useState(() => !initialCache?.matrixData);

  // General state
  const [todayAttendance, setTodayAttendance] = useState<TodayAttendanceResponse | null>(() => initialCache?.todayAttendance ?? null);
  const [isLoadingAttendance, setIsLoadingAttendance] = useState<boolean>(() => {
    if (user?.company_id && dashboardService.getCachedBootstrap(user.company_id)) return false;
    return !initialCache;
  });
  const [matrixData, setMatrixData] = useState<DailyMatrixResponse | null>(() => initialCache?.matrixData ?? null);
  const [timesheetData, setTimesheetData] = useState<PersonalTimesheetResponse | null>(() => initialCache?.timesheetData ?? null);
  const [dayTarget, setDayTarget] = useState<DayTarget | null>(() => initialCache?.dayTarget ?? null);

  // Admin snapshots & lists
  const [weekSnapshot, setWeekSnapshot] = useState<OperatingSnapshot | null>(() => initialCache?.weekSnapshot ?? null);
  const [pendingRequests, setPendingRequests] = useState<AttendanceRequest[]>(() => initialCache?.pendingRequests ?? []);
  const [missedInquiries, setMissedInquiries] = useState<any[]>(() => initialCache?.missedInquiries ?? []);
  const [yesterdayMissingLogCount, setYesterdayMissingLogCount] = useState<number>(() => initialCache?.yesterdayMissingLogCount ?? 0);
  const [yesterdayMissingSubtext, setYesterdayMissingSubtext] = useState<string>(() => initialCache?.yesterdayMissingSubtext ?? '');

  // Team lead / Member / HR states
  const [teamHoursRange, setTeamHoursRange] = useState<'7D' | '14D' | '30D'>('7D');
  const [teamHoursMembers, setTeamHoursMembers] = useState<TeamHoursMember[]>(() => initialCache?.teamHoursMembers ?? []);
  const [isLoadingTeamHours, setIsLoadingTeamHours] = useState(false);
  const [hasTeamHours404, setHasTeamHours404] = useState(false);

  const [myHoursRange, setMyHoursRange] = useState<'7D' | '14D' | '30D'>('7D');
  const [myHoursDays, setMyHoursDays] = useState<MyHoursDay[]>(() => initialCache?.myHoursDays ?? []);
  const [isLoadingMyHours, setIsLoadingMyHours] = useState(
    () => !initialCache?.myHoursDays?.length
  );

  const [logExceptionsInboxCount, setLogExceptionsInboxCount] = useState(() => initialCache?.logExceptionsInboxCount ?? 0);
  const [myActivity, setMyActivity] = useState<UserLogActivity | null>(() => initialCache?.myActivity ?? null);
  const [myPendingInquiries, setMyPendingInquiries] = useState<any[]>(() => initialCache?.myPendingInquiries ?? []);

  // Pipeline stage cards state
  const [crmStages, setCrmStages] = useState<StageItem[]>(() => initialCache?.crmStages ?? []);
  const [crmStagesError, setCrmStagesError] = useState(false);
  const [contentStages, setContentStages] = useState<StageItem[]>(() => initialCache?.contentStages ?? []);
  const [contentStagesError, setContentStagesError] = useState(false);
  const [websiteStages, setWebsiteStages] = useState<StageItem[]>(() => initialCache?.websiteStages ?? []);
  const [websiteStagesError, setWebsiteStagesError] = useState(false);

  // CRM follow-ups / uncontacted
  const [overdueFollowupsCount, setOverdueFollowupsCount] = useState(() => initialCache?.overdueFollowupsCount ?? 0);
  const [pendingWonDealsCount, setPendingWonDealsCount] = useState(0);
  const [overdueFollowupsSubtext, setOverdueFollowupsSubtext] = useState(() => initialCache?.overdueFollowupsSubtext ?? '');
  const [uncontactedLeadsCount, setUncontactedLeadsCount] = useState(() => initialCache?.uncontactedLeadsCount ?? 0);
  const [uncontactedLeadsSubtext, setUncontactedLeadsSubtext] = useState(() => initialCache?.uncontactedLeadsSubtext ?? '');

  // Calendar overdue items
  const [calendarOverdueCount, setCalendarOverdueCount] = useState(() => initialCache?.calendarOverdueCount ?? 0);
  const [calendarOverdueSubtext, setCalendarOverdueSubtext] = useState(() => initialCache?.calendarOverdueSubtext ?? '');

  // Website tasks overdue
  const [websiteOverdueCount, setWebsiteOverdueCount] = useState(() => initialCache?.websiteOverdueCount ?? 0);

  // Weekly stats
  const [weeklyLoggedHours, setWeeklyLoggedHours] = useState(() => initialCache?.weeklyLoggedHours ?? 0);
  const [weeklyLoggedDays, setWeeklyLoggedDays] = useState<DailyStripDay[]>(() => initialCache?.weeklyLoggedDays ?? []);
  const [pastDaysLoggedCount, setPastDaysLoggedCount] = useState(() => initialCache?.pastDaysLoggedCount ?? 0);

  const [weeklyWorkedHours, setWeeklyWorkedHours] = useState(() => initialCache?.weeklyWorkedHours ?? 0);
  const [weeklyWorkedDays, setWeeklyWorkedDays] = useState<DailyStripDay[]>(() => initialCache?.weeklyWorkedDays ?? []);
  const [pastDaysWorkedCount, setPastDaysWorkedCount] = useState(() => initialCache?.pastDaysWorkedCount ?? 0);

  // Month dots
  const [monthDots, setMonthDots] = useState<MonthDot[]>(() => initialCache?.monthDots ?? []);
  const [workingDaysElapsed, setWorkingDaysElapsed] = useState(() => initialCache?.workingDaysElapsed ?? 0);
  const [lateStrikes, setLateStrikes] = useState(() => initialCache?.lateStrikes ?? 0);

  // Request Management Modal
  const [isRequestModalOpen, setIsRequestModalOpen] = useState(false);
  const [requestModalTab, setRequestModalTab] = useState<'leave' | 'short_leave' | 'wfh' | 'regularization'>('leave');

  // Weekly Leaderboard position badge (non-admin members when Leaderboard module is enabled)
  const attendanceModuleOn = isCompanyModuleEnabled(user, 'attendance');
  const dailyLogModuleOn = isCompanyModuleEnabled(user, 'daily_log');
  const salesModuleOn = isCompanyModuleEnabled(user, 'sales');
  const leaderboardEnabled = isCompanyModuleEnabled(user, 'leaderboard') && !isAdmin;
  const [myLeaderboardRank, setMyLeaderboardRank] = useState<LeaderboardMyRank | null>(null);

  useEffect(() => {
    if (!leaderboardEnabled || !user?.id || user.needs_setup) {
      setMyLeaderboardRank(null);
      return;
    }
    const controller = new AbortController();
    leaderboardService
      .getLeaderboard(
        { period: 'week', metric: 'shift_completion' },
        { signal: controller.signal },
      )
      .then((res) => {
        if (!controller.signal.aborted) {
          setMyLeaderboardRank(res.me ?? null);
        }
      })
      .catch(() => {
        // Non-blocking decorative badge; ignore errors silently
      });
    return () => controller.abort();
  }, [leaderboardEnabled, user?.id, user?.company_id, user?.needs_setup]);

  // Off days hook
  const { isOffDay } = useOffDays(undefined, user?.company_id);
  const isDateOffRef = useRef(isOffDay);
  useEffect(() => {
    isDateOffRef.current = isOffDay;
  }, [isOffDay]);
  const stableIsDateOff = useCallback((iso?: string | null) => isDateOffRef.current(iso), []);

  // Stable weekDates for Monday through Saturday
  const weekDates = useMemo(() => {
    const currentDay = today.getDay(); // 0 = Sun
    const monOffset = (currentDay + 6) % 7;
    const monday = new Date(today);
    monday.setDate(today.getDate() - monOffset);

    const list: { label: string; date: string; isFuture: boolean; isToday: boolean }[] = [];
    const dayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

    for (let i = 0; i < 6; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const isToday = iso === todayIso;
      const isFuture = d > today && !isToday;
      list.push({ label: dayLabels[i], date: iso, isFuture, isToday });
    }
    return list;
  }, [today, todayIso]);

  // Working days elapsed before today in current week
  const pastDaysTotal = useMemo(() => {
    return weekDates.filter((wd) => !wd.isFuture && !wd.isToday && !stableIsDateOff(wd.date)).length;
  }, [weekDates, stableIsDateOff]);

  const teamHoursMembersRef = useRef(teamHoursMembers);
  useEffect(() => {
    teamHoursMembersRef.current = teamHoursMembers;
  }, [teamHoursMembers]);

  const hasTeamHours404Ref = useRef(hasTeamHours404);
  useEffect(() => {
    hasTeamHours404Ref.current = hasTeamHours404;
  }, [hasTeamHours404]);

  const loadBootstrap = useCallback(async (force = false) => {
    if (!user?.id || !user.company_id || user.needs_setup) {
      onInitialDataReady?.();
      return;
    }
    const hasWarmData = Boolean(
      dashboardService.getCachedBootstrap(user.company_id) || getDashboardCache(cacheKey),
    );
    if (!hasWarmData) {
      setIsLoadingAttendance(true);
    }
    try {
      const data = await dashboardService.getBootstrap(user.company_id, force);
      setTodayAttendance(data.todayAttendance);
      setTimesheetData(data.timesheet);
      setDayTarget(data.dayTarget);

      const loggedByDate = new Map((data.weeklyLogs || []).map((row) => [row.date, Number(row.hours) || 0]));
      let loggedTotal = 0;
      let loggedPast = 0;
      const loggedDays = weekDates.map((wd) => {
        const hours = loggedByDate.get(wd.date) || 0;
        loggedTotal += hours;
        if (!wd.isFuture && hours > 0) loggedPast += 1;
        const off = stableIsDateOff(wd.date);
        return {
          label: wd.label,
          date: wd.date,
          hours,
          isFuture: wd.isFuture,
          isToday: wd.isToday,
          expectedHours: expectedHoursForStripDay(off, undefined, data.todayAttendance?.shift?.expected_hours),
          isOffDay: off,
        };
      });
      setWeeklyLoggedHours(loggedTotal);
      setWeeklyLoggedDays(loggedDays);
      setPastDaysLoggedCount(loggedPast);
    } catch {
      // Keep warm data visible; cold failures render the stable empty state.
    } finally {
      setIsLoadingAttendance(false);
      onInitialDataReady?.();
    }
  }, [user?.id, user?.company_id, user?.needs_setup, cacheKey, weekDates, stableIsDateOff, onInitialDataReady]);

  // 1. Load Today Attendance & Timesheet (Non-admin)
  const loadAttendance = useCallback(async () => {
    const effAttendance = isAdmin || (user?.effective_access ? !!user.effective_access.attendance : perms.canAccessAttendance);
    if (isAdmin || !attendanceModuleOn || !effAttendance || !perms.isAttendanceTracked) {
      return;
    }
    setIsLoadingAttendance(true);
    try {
      const [todayRes, timesheetRes] = await Promise.allSettled([
        attendanceService.getTodayStatus(),
        attendanceService.getMyTimesheet(currentYear, currentMonth),
      ]);

      if (todayRes.status === 'fulfilled') {
        setTodayAttendance(todayRes.value);
      }
      if (timesheetRes.status === 'fulfilled') {
        setTimesheetData(timesheetRes.value);
      }
    } catch {
      // silent
    } finally {
      setIsLoadingAttendance(false);
    }
  }, [isAdmin, attendanceModuleOn, perms.canAccessAttendance, perms.isAttendanceTracked, currentYear, currentMonth]);

  // 2. Load Matrix Data (Admin & HR only)
  const loadMatrix = useCallback(async () => {
    if ((!isAdmin && !isHR) || !attendanceModuleOn) {
      setIsLoadingTeamMatrix(false);
      return;
    }
    if (!matrixData) setIsLoadingTeamMatrix(true);
    try {
      const data = await attendanceService.getDailyMatrix(todayIso);
      setMatrixData(data);
    } catch {
      // 403 or failure silent
    } finally {
      setIsLoadingTeamMatrix(false);
    }
  }, [isAdmin, isHR, attendanceModuleOn, todayIso, matrixData]);

  // 3. Load Management Inboxes & Approvals (Admin, Ops, HR)
  const loadManagementData = useCallback(async () => {
    if (!isAdmin && !isOps && !isHR) return;

    try {
      const promises: Promise<any>[] = [
        attendanceModuleOn ? attendanceService.getPendingRequests().catch(() => []) : Promise.resolve([]),
        attendanceModuleOn ? attendanceService.getMissedPunchInquiries({ status: 'pending' }).catch(() => []) : Promise.resolve([]),
      ];
      if (isAdmin && dailyLogModuleOn) {
        promises.push(logExceptionService.getSnapshot(undefined, 'week').catch(() => null));
      }

      const [reqs, inquiries, snap] = await Promise.all(promises);
      setPendingRequests(reqs || []);
      setMissedInquiries(inquiries || []);
      if (isAdmin && snap) {
        setWeekSnapshot(snap);
      }
    } catch {}
  }, [isAdmin, isOps, isHR, attendanceModuleOn, dailyLogModuleOn]);

  // 4. Load Non-Management Needs Attention items
  const loadLoggerNeedsAttention = useCallback(async () => {
    if (isAdmin) return;

    const canSelfTrackAttendance = attendanceModuleOn && perms.canAccessAttendance && perms.isAttendanceTracked;
    const canSelfTrackLogs = dailyLogModuleOn && isLogger && perms.canAccessDailyLog && perms.isDailyLogTracked;

    try {
      const promises: Promise<any>[] = [
        canSelfTrackAttendance
          ? attendanceService.getMyPendingMissedPunchInquiries().catch(() => [])
          : Promise.resolve([]),
        dailyLogModuleOn && (isHR || isLead) ? logExceptionService.getInbox().catch(() => []) : Promise.resolve([]),
        canSelfTrackLogs
          ? Promise.all([
              dailyLogService.getMyLogActivity(7).catch(() => null),
              dailyLogService.getDayTarget(todayIso).catch(() => null),
            ])
          : Promise.resolve([null, null]),
      ];

      const [inquiries, inbox, [act, dt]] = await Promise.all(promises);
      setMyPendingInquiries(inquiries || []);
      if (dailyLogModuleOn && (isHR || isLead)) {
        setLogExceptionsInboxCount(inbox?.length || 0);
      }
      if (canSelfTrackLogs) {
        setMyActivity(act);
        setDayTarget(dt);
      }
    } catch {}
  }, [isAdmin, isHR, isLead, isLogger, attendanceModuleOn, dailyLogModuleOn, perms.canAccessAttendance, perms.isAttendanceTracked, perms.canAccessDailyLog, perms.isDailyLogTracked, todayIso]);

  // 5. Load Weekly Stat Strips (Logged)
  const loadWeeklyStats = useCallback(async () => {
    const effDailyLog = isAdmin || (user?.effective_access ? !!user.effective_access.daily_log : perms.canAccessDailyLog);
    if (isAdmin || !dailyLogModuleOn || !isLogger || !user?.id || !effDailyLog || !perms.isDailyLogTracked) return;

    const startIso = weekDates[0]?.date;
    const endIso = todayIso;
    if (!startIso) return;

    try {
      // One entries fetch for the week. Do NOT call getDayTarget per weekday (was
      // 5–7 extra authenticated round-trips on every dashboard mount). Expected
      // hours come from today's attendance shift + off-day helper.
      const entries = await dailyLogService.getEntries({
        user_id: user.id,
        start_date: startIso,
        end_date: endIso,
        limit: 500,
      });

      const perDayMap: Record<string, number> = {};
      let total = 0;
      let pastLoggedCount = 0;

      (entries || []).forEach((e) => {
        const hrs = typeof e.hours_utilized === 'number' ? e.hours_utilized : parseFloat(String(e.hours_utilized || 0)) || 0;
        perDayMap[e.date] = (perDayMap[e.date] || 0) + hrs;
      });

      const fallbackExp = todayAttendance?.shift?.expected_hours;
      const stripDays: DailyStripDay[] = weekDates.map((wd) => {
        const hrs = perDayMap[wd.date] || 0;
        total += hrs;
        if (!wd.isFuture && hrs > 0) pastLoggedCount++;
        const isOff = stableIsDateOff(wd.date);
        return {
          label: wd.label,
          date: wd.date,
          hours: hrs,
          isFuture: wd.isFuture,
          isToday: wd.isToday,
          expectedHours: expectedHoursForStripDay(isOff, undefined, fallbackExp),
          isOffDay: isOff,
        };
      });

      setWeeklyLoggedHours(total);
      setWeeklyLoggedDays(stripDays);
      setPastDaysLoggedCount(pastLoggedCount);
    } catch {}
  }, [isAdmin, dailyLogModuleOn, isLogger, user?.id, weekDates, todayIso, todayAttendance?.shift?.expected_hours, stableIsDateOff, perms.canAccessDailyLog, perms.isDailyLogTracked]);

  // Operations: derive worked timesheet records from timesheetData
  useEffect(() => {
    if (!isOps) return;
    const records = timesheetData?.records || [];
    const perDayMap: Record<string, number> = {};
    let total = 0;
    let pastWorkedCount = 0;

    records.forEach((r) => {
      const hrs = (r.working_hours_minutes || 0) / 60;
      perDayMap[r.date] = hrs;
    });

    const fallbackExp = todayAttendance?.shift?.expected_hours;
    const stripDays: DailyStripDay[] = weekDates.map((wd) => {
      const hrs = perDayMap[wd.date] || 0;
      total += hrs;
      if (!wd.isFuture && hrs > 0) pastWorkedCount++;
      const isOff = stableIsDateOff(wd.date);
      return {
        label: wd.label,
        date: wd.date,
        hours: hrs,
        isFuture: wd.isFuture,
        isToday: wd.isToday,
        expectedHours: expectedHoursForStripDay(isOff, undefined, fallbackExp),
        isOffDay: isOff,
      };
    });

    setWeeklyWorkedHours(total);
    setWeeklyWorkedDays(stripDays);
    setPastDaysWorkedCount(pastWorkedCount);
  }, [isOps, timesheetData, weekDates, todayAttendance?.shift?.expected_hours, stableIsDateOff]);

  // 6. Calculate Month Dots & Present in Month
  useEffect(() => {
    if (isAdmin) return;

    const daysInMonth = new Date(currentYear, currentMonth, 0).getDate();
    const todayNum = today.getDate();
    const records = timesheetData?.records || [];
    const recMap = new Map<string, any>();
    records.forEach((r) => recMap.set(r.date, r));

    const dots: MonthDot[] = [];
    let elapsedWorking = 0;
    let lateCount = 0;

    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${currentYear}-${String(currentMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const isPastOrToday = day <= todayNum;
      const off = stableIsDateOff(dateStr);

      if (isPastOrToday) {
        if (!off) elapsedWorking++;
        const rec = recMap.get(dateStr);
        if (rec) {
          if (rec.is_late) {
            lateCount++;
            dots.push({ dayNumber: day, status: 'late', dateStr });
          } else if (rec.status === 'present' || rec.status === 'half_day' || rec.status === 'wfh' || rec.check_in) {
            dots.push({ dayNumber: day, status: 'present', dateStr });
          } else {
            dots.push({ dayNumber: day, status: off ? 'off' : 'off', dateStr });
          }
        } else {
          dots.push({ dayNumber: day, status: off ? 'off' : 'upcoming', dateStr });
        }
      } else {
        dots.push({ dayNumber: day, status: off ? 'off' : 'upcoming', dateStr });
      }
    }

    setMonthDots(dots);
    setWorkingDaysElapsed(elapsedWorking);
    setLateStrikes(timesheetData?.summary?.late_count ?? lateCount);
  }, [isAdmin, currentYear, currentMonth, today, timesheetData, stableIsDateOff]);

  // 7. Team Hours (Team lead only, §3b)
  const loadTeamHours = useCallback(async () => {
    if (!isLead || !dailyLogModuleOn) return;
    setIsLoadingTeamHours(true);

    const daysCount = teamHoursRange === '7D' ? 7 : teamHoursRange === '14D' ? 14 : 30;
    const start = new Date(today);
    start.setDate(today.getDate() - (daysCount - 1));
    const startIso = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;

    try {
      const res = await dailyLogService.getTeamHours(startIso, todayIso);
      setTeamHoursMembers(res?.members || []);
      setHasTeamHours404(false);
    } catch (err: any) {
      if (err?.status === 404) {
        setHasTeamHours404(true);
      }
      setTeamHoursMembers([]);
    } finally {
      setIsLoadingTeamHours(false);
    }
  }, [isLead, dailyLogModuleOn, teamHoursRange, today, todayIso]);

  // 8. My Hours Chart (HR, Members, or Leads with no team, §3c)
  const loadMyHours = useCallback(async () => {
    if (isAdmin || isOps) {
      setIsLoadingMyHours(false);
      return;
    }
    if (isLead && !hasTeamHours404Ref.current && teamHoursMembersRef.current.length > 0) {
      setIsLoadingMyHours(false);
      return;
    }

    setIsLoadingMyHours(true);
    const daysCount = myHoursRange === '7D' ? 7 : myHoursRange === '14D' ? 14 : 30;
    const start = new Date(today);
    start.setDate(today.getDate() - (daysCount - 1));
    const startIso = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;

    try {
      const effAttendance = attendanceModuleOn && (isAdmin || (user?.effective_access ? !!user.effective_access.attendance : perms.canAccessAttendance));
      const effDailyLog = dailyLogModuleOn && (isAdmin || (user?.effective_access ? !!user.effective_access.daily_log : perms.canAccessDailyLog));
      if (!effAttendance && !effDailyLog) return;

      // 1. Worked hours from timesheet (query months touched)
      const monthsToFetch = new Set<string>();
      let cur = new Date(start);
      while (cur <= today) {
        monthsToFetch.add(`${cur.getFullYear()}-${cur.getMonth() + 1}`);
        cur.setDate(cur.getDate() + 1);
      }

      const monthFetches = effAttendance ? Array.from(monthsToFetch).map(async (ym) => {
        const [y, m] = ym.split('-').map(Number);
        try {
          return await attendanceService.getMyTimesheet(y, m);
        } catch {
          return null;
        }
      }) : [];

      // 2. Fetch logged entries and timesheets in parallel
      const [entries, timesheetResults] = await Promise.all([
        effDailyLog ? dailyLogService.getEntries({
          user_id: user?.id,
          start_date: startIso,
          end_date: todayIso,
          limit: 1000,
        }).catch(() => []) : Promise.resolve([]),
        Promise.all(monthFetches),
      ]);

      const loggedMap: Record<string, number> = {};
      (entries || []).forEach((e) => {
        const hrs = typeof e.hours_utilized === 'number' ? e.hours_utilized : parseFloat(String(e.hours_utilized || 0)) || 0;
        loggedMap[e.date] = (loggedMap[e.date] || 0) + hrs;
      });

      const workedMap: Record<string, number> = {};
      timesheetResults.forEach((ts) => {
        (ts?.records || []).forEach((r: any) => {
          workedMap[r.date] = (r.working_hours_minutes || 0) / 60;
        });
      });

      // Generate day items
      const daysList: MyHoursDay[] = [];
      let iter = new Date(start);
      while (iter <= today) {
        const iso = `${iter.getFullYear()}-${String(iter.getMonth() + 1).padStart(2, '0')}-${String(iter.getDate()).padStart(2, '0')}`;
        const isOff = stableIsDateOff(iso);
        const dayLabel = iter.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' }) + (isOff ? ' off' : '');

        daysList.push({
          date: iso,
          dayLabel,
          loggedHours: loggedMap[iso] || 0,
          workedHours: workedMap[iso] || 0,
          isOff,
          isToday: iso === todayIso,
        });
        iter.setDate(iter.getDate() + 1);
      }

      setMyHoursDays(daysList);
    } catch {} finally {
      setIsLoadingMyHours(false);
    }
  }, [isAdmin, isOps, isLead, attendanceModuleOn, dailyLogModuleOn, myHoursRange, today, todayIso, user?.id, stableIsDateOff]);

  // 9. Load Pipeline Stage Cards & Pipeline Needs Attention items via /dashboard/summary
  const loadPipelineStageCards = useCallback(async (force = false) => {
    setIsLoadingSummary(true);
    try {
      const summary = await dashboardService.getSummary(force);

      // 1. Sales Pipeline
      if (summary.crm) {
        setCrmStagesError(false);
        const stagesList = [
          { id: 'new', name: 'New' },
          { id: 'contacted', name: 'Contacted' },
          { id: 'qualified', name: 'Qualified' },
          { id: 'session_booked', name: 'Meeting Booked' },
          { id: 'session_done', name: 'Meeting Completed' },
        ];
        const counts: StageItem[] = stagesList.map((st) => ({
          label: st.name,
          count: summary.crm?.stages[st.id] || 0,
        }));
        setCrmStages(counts);

        if (summary.crm.overdueFollowUps !== undefined) {
          setOverdueFollowupsCount(summary.crm.overdueFollowUps);
          if (summary.crm.overdueFollowUps > 0) {
            setOverdueFollowupsSubtext(`${summary.crm.overdueFollowUps} follow-ups need attention`);
          } else {
            setOverdueFollowupsSubtext('');
          }
        }
        if (summary.crm.unassigned !== undefined) {
          setUncontactedLeadsCount(summary.crm.unassigned);
          setUncontactedLeadsSubtext(
            summary.crm.unassigned > 0 ? `${summary.crm.unassigned} awaiting first contact` : ''
          );
        }
      } else if (perms.can('sales', 'own')) {
        setCrmStages([]);
      }

      // 2. Content Calendar
      if (summary.content && perms.can('content_calendar', 'view')) {
        setContentStagesError(false);
        const counts: StageItem[] = [
          { label: 'Content', count: summary.content.stages['Content'] || 0 },
          { label: 'Creative', count: summary.content.stages['Creative'] || 0 },
          { label: 'Client Review', count: summary.content.stages['ClientReview'] || 0 },
          { label: 'Revisions', count: summary.content.stages['Revisions'] || 0 },
          { label: 'Ready to Post', count: summary.content.stages['ReadyToPost'] || 0 },
        ];
        setContentStages(counts);
      } else if (perms.can('content_calendar', 'view')) {
        setContentStages([]);
      }

      // 3. Website Pipeline
      if (summary.website && perms.can('website', 'view')) {
        setWebsiteStagesError(false);
        const allStages: { id: string; name: string }[] = [
          { id: 'strategy', name: 'Strategy' },
          { id: 'content', name: 'Content' },
          { id: 'design', name: 'Design' },
          { id: 'assets', name: 'Creative Assets' },
          { id: 'development', name: 'Development' },
          { id: 'qa', name: 'Internal QA' },
          { id: 'client_review', name: 'Client Review' },
          { id: 'production', name: 'Production' },
        ];
        const counts: StageItem[] = allStages.map((st) => ({
          label: st.name,
          count: summary.website?.stages[st.id] || 0,
        }));
        setWebsiteStages(counts);
      } else if (perms.can('website', 'view')) {
        setWebsiteStages([]);
      }

      // 4. Logs Missing Yesterday
      if (summary.logs?.missingYesterday !== undefined) {
        setYesterdayMissingLogCount(summary.logs.missingYesterday);
        if (summary.logs.missingYesterday > 0) {
          setYesterdayMissingSubtext(`${summary.logs.missingYesterday} unlogged yesterday`);
        } else {
          setYesterdayMissingSubtext('');
        }
      }
    } catch {
      setCrmStagesError(true);
      setContentStagesError(true);
      setWebsiteStagesError(true);
    } finally {
      setIsLoadingSummary(false);
    }
  }, [isAdmin, user, perms]);


  // Deferred overdue badges (never on critical path; limit scans, catch errors).
  const loadOverdueAlerts = useCallback(async () => {
    const promises: Promise<unknown>[] = [];
    if (perms.can('content_calendar', 'view')) {
      promises.push(
        contentCalendarService.getItems().then((calRes) => {
          const items = calRes?.items || [];
          const overdue = items.filter((item: ContentCalendarItem) => getContentCalendarBucket(item) === 'overdue');
          setCalendarOverdueCount(overdue.length);
          if (overdue.length > 0) {
            const first = overdue[0];
            const dateStr = first.publish_date || first.design_due || '';
            setCalendarOverdueSubtext(dateStr ? `Oldest due ${dateStr} · ${first.stage} stage` : `${first.stage} stage`);
          } else {
            setCalendarOverdueSubtext('');
          }
        }).catch(() => {}),
      );
    }
    if (perms.can('website', 'view')) {
      promises.push(
        websiteProjectService.getAllTasks({
          assignee_id: isLead ? undefined : user?.id,
        }).then((tasksRes) => {
          const overdue = (tasksRes || []).filter((t: any) => {
            return t.due_date && t.due_date < todayIso && t.status !== 'completed' && t.status !== 'done';
          });
          setWebsiteOverdueCount(overdue.length);
        }).catch(() => {}),
      );
    }
    await Promise.allSettled(promises);
  }, [user?.id, isLead, todayIso, perms]);

  // Critical path is bootstrap only. Summary, matrix, and inboxes wait until idle.
  useEffect(() => {
    if (!user?.id || user.needs_setup) {
      onInitialDataReady?.();
      return;
    }

    let cancelled = false;
    let idleHandle: number | null = null;
    let timeoutHandle: number | null = null;
    const ric = window.requestIdleCallback?.bind(window);

    async function init() {
      await loadBootstrap();
      if (cancelled) return;
      const loadSecondary = () => {
        if (cancelled) return;
        void Promise.allSettled([
          loadPipelineStageCards(),
          loadMatrix(),
          loadManagementData(),
          loadLoggerNeedsAttention(),
          loadOverdueAlerts(),
          isLead ? loadTeamHours() : Promise.resolve(),
          !isAdmin && !isOps ? loadMyHours() : Promise.resolve(),
        ]);
      };
      if (typeof ric === 'function') {
        idleHandle = ric(loadSecondary, { timeout: 2500 });
      } else {
        timeoutHandle = window.setTimeout(loadSecondary, 1500);
      }
    }

    void init();
    return () => {
      cancelled = true;
      if (idleHandle !== null && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleHandle);
      }
      if (timeoutHandle !== null) {
        window.clearTimeout(timeoutHandle);
      }
    };
  // Only re-run if the active user or role changes, NEVER on internal state updates
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, role]);

  useEffect(() => {
    if (!perms.canApproveWonDeal || !salesModuleOn) {
      setPendingWonDealsCount(0);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      crmApprovalsService
        .listPending()
        .then((rows) => {
          if (!cancelled) setPendingWonDealsCount(rows.length);
        })
        .catch(() => {
          if (!cancelled) setPendingWonDealsCount(0);
        });
    }, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [perms.canApproveWonDeal, salesModuleOn, user?.id]);

  // 2. Range change for Team Hours (§3b)
  const isFirstMountTeamRange = useRef(true);
  useEffect(() => {
    if (isFirstMountTeamRange.current) {
      isFirstMountTeamRange.current = false;
      return;
    }
    if (isLead) {
      void loadTeamHours();
    }
  }, [isLead, teamHoursRange, loadTeamHours]);

  // 3. Range change for My Hours (§3c)
  const isFirstMountMyRange = useRef(true);
  useEffect(() => {
    if (isFirstMountMyRange.current) {
      isFirstMountMyRange.current = false;
      return;
    }
    if (!isAdmin && !isOps && (!isLead || hasTeamHours404 || teamHoursMembers.length === 0)) {
      void loadMyHours();
    }
  }, [isAdmin, isOps, isLead, hasTeamHours404, teamHoursMembers.length, myHoursRange, loadMyHours]);

  // 4. Team Lead fallback to My Hours if team-hours 404s or the lead has no direct reports
  useEffect(() => {
    if (isLead && !isLoadingTeamHours && (hasTeamHours404 || teamHoursMembers.length === 0)) {
      void loadMyHours();
    }
  }, [isLead, hasTeamHours404, isLoadingTeamHours, teamHoursMembers.length, loadMyHours]);

  // 5. Invalidation bus listener: revalidates cards quietly in the background without layout shifts
  useCacheInvalidation(
    [
      'attendance',
      'requests',
      'approvals',
      'daily-log',
      'exceptions',
      'crm',
      'crm.leads',
      'crm.deals',
      'crm.counts',
      'content-calendar',
      'website-pipeline',
      'workspaces',
      'admin.members',
      'dashboard',
    ],
    (key) => {
      if (key === 'attendance' || key === 'dashboard') {
        void loadAttendance();
        void loadMatrix();
      }
      if (key === 'requests' || key === 'approvals' || key === 'exceptions' || key === 'dashboard') {
        void loadManagementData();
        void loadLoggerNeedsAttention();
      }
      if (key === 'daily-log' || key === 'dashboard') {
        void loadWeeklyStats();
        if (isLead) void loadTeamHours();
        if (!isAdmin && !isOps) void loadMyHours();
      }
      if (
        key === 'crm' ||
        key === 'crm.leads' ||
        key === 'crm.deals' ||
        key === 'crm.counts' ||
        key === 'content-calendar' ||
        key === 'website-pipeline' ||
        key === 'dashboard'
      ) {
        void loadPipelineStageCards();
      }
    }
  );

  // 5. Synchronize with dashboard cache on state updates
  useEffect(() => {
    if (!user?.id) return;
    setDashboardCache(cacheKey, {
      todayAttendance,
      matrixData,
      timesheetData,
      dayTarget,
      weekSnapshot,
      pendingRequests,
      missedInquiries,
      yesterdayMissingLogCount,
      yesterdayMissingSubtext,
      teamHoursMembers,
      myHoursDays,
      logExceptionsInboxCount,
      myActivity,
      myPendingInquiries,
      crmStages,
      contentStages,
      websiteStages,
      overdueFollowupsCount,
      overdueFollowupsSubtext,
      uncontactedLeadsCount,
      uncontactedLeadsSubtext,
      calendarOverdueCount,
      calendarOverdueSubtext,
      websiteOverdueCount,
      weeklyLoggedHours,
      weeklyLoggedDays,
      pastDaysLoggedCount,
      weeklyWorkedHours,
      weeklyWorkedDays,
      pastDaysWorkedCount,
      monthDots,
      workingDaysElapsed,
      lateStrikes,
    });
  }, [
    cacheKey,
    user?.id,
    todayAttendance,
    matrixData,
    timesheetData,
    dayTarget,
    weekSnapshot,
    pendingRequests,
    missedInquiries,
    yesterdayMissingLogCount,
    yesterdayMissingSubtext,
    teamHoursMembers,
    myHoursDays,
    logExceptionsInboxCount,
    myActivity,
    myPendingInquiries,
    crmStages,
    contentStages,
    websiteStages,
    overdueFollowupsCount,
    overdueFollowupsSubtext,
    uncontactedLeadsCount,
    uncontactedLeadsSubtext,
    calendarOverdueCount,
    calendarOverdueSubtext,
    websiteOverdueCount,
    weeklyLoggedHours,
    weeklyLoggedDays,
    pastDaysLoggedCount,
    weeklyWorkedHours,
    weeklyWorkedDays,
    pastDaysWorkedCount,
    monthDots,
    workingDaysElapsed,
    lateStrikes,
  ]);

  // Working days left calculation for header
  const { workingDaysLeft, totalWorkingDaysInWeek } = useMemo(() => {
    const currentDay = today.getDay(); // 0 = Sun
    const monOffset = (currentDay + 6) % 7;
    const monday = new Date(today);
    monday.setDate(today.getDate() - monOffset);

    let total = 0;
    let left = 0;

    for (let i = 0; i < 6; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const off = stableIsDateOff(iso);
      if (!off) {
        total++;
        if (d >= today || iso === todayIso) {
          left++;
        }
      }
    }

    return { workingDaysLeft: left, totalWorkingDaysInWeek: total || 6 };
  }, [today, todayIso, stableIsDateOff]);

  // Greeting
  const greeting = useMemo(() => {
    const hr = today.getHours();
    if (hr < 12) return 'Good morning';
    if (hr < 17) return 'Good afternoon';
    return 'Good evening';
  }, [today]);

  const firstName = user?.full_name?.split(' ')[0] || user?.name?.split(' ')[0] || 'User';

  const roleSubtitle = useMemo(() => {
    if (isAdmin) return 'Admin';
    if (isOps) return 'Operations';
    if (isHR) return 'HR';
    if (isLead) {
      const count = teamHoursMembers.length;
      return `${user?.department || 'Department'} team lead${count > 0 ? ` · ${count} people` : ''}`;
    }
    return user?.department || 'Team member';
  }, [isAdmin, isOps, isHR, isLead, user?.department, teamHoursMembers.length]);

  const formattedHeaderDate = today.toLocaleDateString('en-US', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });

  // Date range label for charts
  const chartDateRangeLabel = useMemo(() => {
    const activeRange = isLead && teamHoursMembers.length > 0 ? teamHoursRange : myHoursRange;
    const daysCount = activeRange === '7D' ? 7 : activeRange === '14D' ? 14 : 30;
    const start = new Date(today);
    start.setDate(today.getDate() - (daysCount - 1));

    const startStr = start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const endStr = today.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return `${startStr} – ${endStr}`;
  }, [isLead, teamHoursMembers.length, teamHoursRange, myHoursRange, today]);

  // Construct Needs Attention list (§4)
  const needsAttentionItems = useMemo((): NeedsAttentionItem[] => {
    const list: NeedsAttentionItem[] = [];

    // 1. Requests awaiting approval (Admin, Ops, HR)
    if ((isAdmin || isOps || isHR) && pendingRequests.length > 0) {
      const leaveCount = pendingRequests.filter((r) => r.request_type === 'leave').length;
      const wfhCount = pendingRequests.filter((r) => r.request_type === 'wfh').length;
      const otCount = pendingRequests.filter((r) => r.request_type === 'overtime').length;
      const parts = [];
      if (leaveCount) parts.push(`${leaveCount} leave`);
      if (wfhCount) parts.push(`${wfhCount} WFH`);
      if (otCount) parts.push(`${otCount} overtime`);

      list.push({
        id: 'pending_requests',
        icon: ClipboardList,
        title: `${pendingRequests.length} ${pendingRequests.length === 1 ? 'request' : 'requests'} awaiting approval`,
        subtitle: parts.length > 0 ? parts.join(' · ') : 'Review leave and attendance requests',
        actionLabel: 'Open',
        onAction: () => onNavigateView('attendance', isLead || isHR || isAdmin || isOps ? 'approvals' : 'requests'),
      });
    }

    // 2. Missed punch inquiries to review (Admin, Ops, HR)
    if ((isAdmin || isOps || isHR) && missedInquiries.length > 0) {
      list.push({
        id: 'missed_inquiries_mgmt',
        icon: Fingerprint,
        title: `${missedInquiries.length} missed punch inquiries to review`,
        subtitle: missedInquiries[0]?.created_at ? `Oldest from ${missedInquiries[0].created_at.slice(5, 10)}` : 'Review pending employee inquiries',
        actionLabel: 'Review',
        onAction: () => onNavigateView('attendance', 'daily-matrix'),
      });
    }

    // 3. People missing yesterday's log (Admin only)
    if (isAdmin && yesterdayMissingLogCount > 0) {
      list.push({
        id: 'admin_missing_log_yesterday',
        icon: FileWarning,
        title: `${yesterdayMissingLogCount} people missing yesterday's log`,
        subtitle: yesterdayMissingSubtext || 'Unlogged working hours yesterday',
        actionLabel: 'Review',
        onAction: () => onNavigateView('admin', 'compliance'),
      });
    }

    // 4. Log exceptions inbox (HR, Team lead)
    if ((isHR || isLead) && logExceptionsInboxCount > 0) {
      list.push({
        id: 'log_exceptions_inbox',
        icon: AlertCircle,
        title: `${logExceptionsInboxCount} log exceptions to review`,
        subtitle: "Hours don't match time at work",
        actionLabel: 'Open',
        onAction: () => onNavigateView('exceptions'),
      });
    }

    // 5. My pending missed-punch inquiry (Ops, HR, Lead, Member)
    if (!isAdmin && perms.isAttendanceTracked && myPendingInquiries.length > 0) {
      const inq = myPendingInquiries[0];
      list.push({
        id: 'my_pending_inquiry',
        icon: Clock,
        title: `Your missed punch inquiry for ${inq.date || todayIso}`,
        subtitle: 'Waiting for HR response',
        actionLabel: 'View',
        onAction: () => onNavigateView('attendance', 'timesheet'),
      });
    }

    // 6. Overdue follow-ups & uncontacted leads (Sales)
    if (perms.can('sales', 'own') && overdueFollowupsCount > 0) {
      list.push({
        id: 'overdue_followups',
        icon: Phone,
        title: `${overdueFollowupsCount} follow-ups overdue`,
        subtitle: overdueFollowupsSubtext || 'Overdue CRM client follow-ups',
        actionLabel: 'Open',
        onAction: () => onNavigateView('crm', 'followup'),
      });
    }
    if (perms.canApproveWonDeal && pendingWonDealsCount > 0) {
      list.push({
        id: 'won_deals_awaiting_approval',
        icon: Handshake,
        title: `${pendingWonDealsCount} won deals awaiting approval`,
        subtitle: 'Sales marked these as won',
        actionLabel: 'Review',
        onAction: () =>
          onNavigateView(perms.canSeeWonDealApprovals ? 'won-deal-approvals' : 'crm', perms.canSeeWonDealApprovals ? undefined : 'deals'),
      });
    }
    if (perms.can('sales', 'own') && uncontactedLeadsCount > 0) {
      list.push({
        id: 'uncontacted_leads',
        icon: Phone,
        title: `${uncontactedLeadsCount} uncontacted leads`,
        subtitle: uncontactedLeadsSubtext || 'New incoming leads waiting for touch',
        actionLabel: 'Open',
        onAction: () => onNavigateView('crm', 'board'),
      });
    }

    // 7. Calendar items overdue (Content / Creative / Social)
    if (perms.can('content_calendar', 'view') && calendarOverdueCount > 0) {
      list.push({
        id: 'calendar_overdue',
        icon: Calendar,
        title: `${calendarOverdueCount} calendar items overdue`,
        subtitle: calendarOverdueSubtext || 'Campaign content behind schedule',
        actionLabel: 'Open',
        onAction: () => onNavigateView('content-calendar'),
      });
    }

    // 8. Website tasks overdue (Website / SEO)
    if (perms.can('website', 'view') && websiteOverdueCount > 0) {
      list.push({
        id: 'website_overdue',
        icon: Globe,
        title: `${websiteOverdueCount} website tasks overdue`,
        subtitle: 'Pending project milestones',
        actionLabel: 'Open',
        onAction: () => onNavigateView('website-pipeline', 'tasks'),
      });
    }

    // 9. Missing log for <date> (HR, Lead, Member)
    if (isLogger && perms.isDailyLogTracked && myActivity?.missing_dates && myActivity.missing_dates.length > 0) {
      const missingDate = myActivity.missing_dates[0];
      list.push({
        id: 'my_missing_log',
        icon: FileText,
        title: `Missing log for ${missingDate}`,
        subtitle: 'Working hours recorded, nothing logged',
        actionLabel: 'Log',
        onAction: () => onNavigateView('daily-log'),
      });
    }

    return list;
  }, [
    isAdmin,
    isOps,
    isHR,
    isLead,
    isLogger,
    pendingRequests,
    missedInquiries,
    yesterdayMissingLogCount,
    yesterdayMissingSubtext,
    logExceptionsInboxCount,
    myPendingInquiries,
    overdueFollowupsCount,
    pendingWonDealsCount,
    overdueFollowupsSubtext,
    uncontactedLeadsCount,
    uncontactedLeadsSubtext,
    calendarOverdueCount,
    calendarOverdueSubtext,
    websiteOverdueCount,
    myActivity,
    todayIso,
    onNavigateView,
    perms,
  ]);

  // Department categories for leads & members
  const deptCategories = useMemo(() => getDepartmentCategories(user), [user]);

  if (user?.needs_setup) {
    const compName = brandNameOf(user?.company);
    return (
      <div className="flex-1 flex flex-col h-full min-w-0 bg-canvas overflow-y-auto">
        <div className="max-w-[1400px] w-full mx-auto p-4 sm:p-6 lg:p-8 space-y-6">
          <PageHeader
            title="Dashboard"
            description="Welcome to your workspace."
          />
          <div className="bg-surface border border-border rounded-lg p-6 text-center max-w-md mx-auto my-12 shadow-xs">
            <h3 className="text-base font-semibold text-fg mb-2">Access pending</h3>
            <p className="text-sm text-fg-muted">
              Your admin is setting up your access in {compName}.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto w-full">
      <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Page Header */}
      <PageHeader
        title={
          <span className="inline-flex items-center gap-2.5 flex-wrap">
            <span>{`${greeting}, ${firstName}`}</span>
            {myLeaderboardRank && (
              <LeaderboardRankBadge
                rank={myLeaderboardRank.row.rank}
                totalPeople={myLeaderboardRank.total_people}
                shiftLoggedPct={myLeaderboardRank.row.shift_completion_pct}
                onClick={() => onNavigateView('leaderboard')}
              />
            )}
          </span>
        }
        description={`${formattedHeaderDate} · ${roleSubtitle} · ${workingDaysLeft} of ${totalWorkingDaysInWeek} working days left this week`}
        actions={
          <div className="flex items-center gap-2">
            {isAdmin ? (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onNavigateView('attendance', 'daily-matrix')}
                  icon={Clock}
                >
                  Daily attendance
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onNavigateView('admin', 'compliance')}
                  icon={ShieldCheck}
                >
                  Log compliance
                </Button>
              </>
            ) : isOps ? (
              perms.canAccessAttendance && perms.isAttendanceTracked ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setRequestModalTab('leave');
                    setIsRequestModalOpen(true);
                  }}
                  icon={CalendarCheck}
                >
                  Request leave
                </Button>
              ) : null
            ) : (
              <>
                {perms.canAccessAttendance && perms.isAttendanceTracked && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setRequestModalTab('leave');
                      setIsRequestModalOpen(true);
                    }}
                    icon={CalendarCheck}
                  >
                    Request leave
                  </Button>
                )}
                {perms.canAccessDailyLog && perms.isDailyLogTracked && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => onNavigateView('daily-log')}
                    icon={Plus}
                  >
                    Log work
                  </Button>
                )}
              </>
            )}
          </div>
        }
      />

      <EvaluationDashboardCard onNavigateView={onNavigateView} />

      {/* =========================================================================
          ROLE: ADMIN
          Row 1: Team daily attendance (span 2) · Needs attention + Log compliance (col 3)
          Row 2: Sales pipeline · Content calendar · Website pipeline (3 stage cards)
         ========================================================================= */}
      {isAdmin && (
        <div className="space-y-4">
          {/* Row 1 */}
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_360px] gap-4">
            <TeamDailyAttendanceCard
              matrixData={matrixData}
              isLoading={isLoadingTeamMatrix}
              onNavigateView={onNavigateView}
              className="lg:col-span-2"
            />
            <div className="flex flex-col gap-4">
              <NeedsAttentionCard
                items={needsAttentionItems}
                onNavigateView={onNavigateView}
              />
              <LogComplianceCard
                snapshot={weekSnapshot}
                isLoading={false}
                onNavigateView={onNavigateView}
              />
            </div>
          </div>

          {/* Row 2: Stage cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <StageCountCard
              title="Sales pipeline"
              subtitle="leads by stage"
              linkText="Open board"
              onNavigate={() => onNavigateView('crm', 'board')}
              stages={crmStages}
              isLoading={isLoadingSummary}
              isError={crmStagesError}
            />
            <StageCountCard
              title="Content calendar"
              subtitle="items by stage"
              linkText="Open calendar"
              onNavigate={() => onNavigateView('content-calendar')}
              stages={contentStages}
              isLoading={isLoadingSummary}
              isError={contentStagesError}
            />
            <StageCountCard
              title="Website pipeline"
              subtitle="projects by stage"
              linkText="Open pipeline"
              onNavigate={() => onNavigateView('website-pipeline', 'board')}
              stages={websiteStages}
              isLoading={isLoadingSummary}
              isError={websiteStagesError}
            />
          </div>
        </div>
      )}

      {/* =========================================================================
          ROLE: OPERATIONS
          Row 1: At work this week · Present in <Month> · Your day (no Log work)
          Row 2: Needs attention (span 3 / full width)
         ========================================================================= */}
      {isOps && (
        <div className="space-y-4">
          {/* Row 1 */}
          {perms.canAccessAttendance && perms.isAttendanceTracked && (
            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_360px] gap-4">
              <AtWorkThisWeekCard
                totalHours={weeklyWorkedHours}
                pastDaysAtWork={pastDaysWorkedCount}
                pastDaysTotal={pastDaysTotal}
                todayInProgress={Boolean(todayAttendance?.record?.check_in && !todayAttendance?.record?.check_out)}
                days={weeklyWorkedDays}
                isLoading={isLoadingAttendance}
              />
              <PresentInMonthCard
                monthName={monthName}
                daysPresent={timesheetData?.summary?.days_present ?? 0}
                workingDaysElapsed={workingDaysElapsed}
                lateStrikes={lateStrikes}
                isLateToday={Boolean(todayAttendance?.record?.is_late)}
                dots={monthDots}
                isLoading={isLoadingAttendance}
              />
              <EmployeePunchCard
                variant="your-day"
                todayData={todayAttendance}
                isLoading={isLoadingAttendance}
                onRefresh={loadAttendance}
                onOpenRequestModal={(tab) => {
                  setRequestModalTab(tab || 'leave');
                  setIsRequestModalOpen(true);
                }}
                onNavigateView={onNavigateView}
              />
            </div>
          )}

          {/* Row 2: Full-width Needs attention */}
          <NeedsAttentionCard
            items={needsAttentionItems}
            onNavigateView={onNavigateView}
            className="w-full"
          />
        </div>
      )}

      {/* =========================================================================
          ROLE: HR
          Row 1: Logged this week · Present in <Month> · Your day
          Row 2: My hours (span 2) · Needs attention
          Row 3: Attendance today · Approval inbox (span 2)
         ========================================================================= */}
      {isHR && (
        <div className="space-y-4">
          {/* Row 1 */}
          {(perms.isAttendanceTracked || perms.isDailyLogTracked) && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {perms.canAccessDailyLog && perms.isDailyLogTracked && (
                <LoggedThisWeekCard
                  totalHours={weeklyLoggedHours}
                  pastDaysLogged={pastDaysLoggedCount}
                  pastDaysTotal={pastDaysTotal}
                  days={weeklyLoggedDays}
                  isLoading={isLoadingAttendance}
                />
              )}
              {perms.canAccessAttendance && perms.isAttendanceTracked && (
                <PresentInMonthCard
                  monthName={monthName}
                  daysPresent={timesheetData?.summary?.days_present ?? 0}
                  workingDaysElapsed={workingDaysElapsed}
                  lateStrikes={lateStrikes}
                  isLateToday={Boolean(todayAttendance?.record?.is_late)}
                  dots={monthDots}
                  isLoading={isLoadingAttendance}
                />
              )}
              {perms.canAccessAttendance && perms.isAttendanceTracked && (
                <EmployeePunchCard
                  variant="your-day"
                  todayData={todayAttendance}
                  isLoading={isLoadingAttendance}
                  onRefresh={loadAttendance}
                  loggedHours={dayTarget?.logged_hours}
                  expectedHours={dayTarget?.expected_hours}
                  onOpenRequestModal={(tab) => {
                    setRequestModalTab(tab || 'leave');
                    setIsRequestModalOpen(true);
                  }}
                  onNavigateView={onNavigateView}
                />
              )}
            </div>
          )}

          {/* Row 2 */}
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_360px] gap-4">
            {perms.canAccessDailyLog && perms.isDailyLogTracked && (
              <MyHoursChart
                days={myHoursDays}
                range={myHoursRange}
                onRangeChange={setMyHoursRange}
                dateRangeLabel={chartDateRangeLabel}
                isLoading={isLoadingMyHours}
                className="lg:col-span-2"
              />
            )}
            <NeedsAttentionCard
              items={needsAttentionItems}
              onNavigateView={onNavigateView}
              className={perms.canAccessDailyLog && perms.isDailyLogTracked ? undefined : 'lg:col-span-3'}
            />
          </div>

          {/* Row 3 */}
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_360px] gap-4">
            <HrAttendanceTodayCard
              matrixData={matrixData}
              isLoading={false}
              onNavigateView={onNavigateView}
            />
            <HrApprovalInboxCard
              requests={pendingRequests}
              isLoading={false}
              onNavigateView={onNavigateView}
              onOpenReview={(req) => {
                setRequestModalTab((req.request_type as any) || 'leave');
                setIsRequestModalOpen(true);
              }}
              className="lg:col-span-2"
            />
          </div>
        </div>
      )}

      {/* =========================================================================
          ROLE: TEAM LEAD
          Row 1: Logged · Present · Your day
          Row 2: Team hours (span 2, or My hours if 0 members) · Needs attention
          Row 3: Department stage-count card(s), full width
         ========================================================================= */}
      {isLead && (
        <div className="space-y-4">
          {/* Row 1 */}
          {(perms.isAttendanceTracked || perms.isDailyLogTracked) && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {perms.canAccessDailyLog && perms.isDailyLogTracked && (
                <LoggedThisWeekCard
                  totalHours={weeklyLoggedHours}
                  pastDaysLogged={pastDaysLoggedCount}
                  pastDaysTotal={pastDaysTotal}
                  days={weeklyLoggedDays}
                  isLoading={isLoadingAttendance}
                />
              )}
              {perms.canAccessAttendance && perms.isAttendanceTracked && (
                <PresentInMonthCard
                  monthName={monthName}
                  daysPresent={timesheetData?.summary?.days_present ?? 0}
                  workingDaysElapsed={workingDaysElapsed}
                  lateStrikes={lateStrikes}
                  isLateToday={Boolean(todayAttendance?.record?.is_late)}
                  dots={monthDots}
                  isLoading={isLoadingAttendance}
                />
              )}
              {perms.canAccessAttendance && perms.isAttendanceTracked && (
                <EmployeePunchCard
                  variant="your-day"
                  todayData={todayAttendance}
                  isLoading={isLoadingAttendance}
                  onRefresh={loadAttendance}
                  loggedHours={dayTarget?.logged_hours}
                  expectedHours={dayTarget?.expected_hours}
                  onOpenRequestModal={(tab) => {
                    setRequestModalTab(tab || 'leave');
                    setIsRequestModalOpen(true);
                  }}
                  onNavigateView={onNavigateView}
                />
              )}
            </div>
          )}

          {/* Row 2 */}
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_360px] gap-4">
            {teamHoursMembers.length > 0 && !hasTeamHours404 ? (
              <TeamHoursChart
                members={teamHoursMembers}
                range={teamHoursRange}
                onRangeChange={setTeamHoursRange}
                dateRangeLabel={chartDateRangeLabel}
                onNavigateView={onNavigateView}
                isLoading={isLoadingTeamHours}
                className="lg:col-span-2"
              />
            ) : perms.canAccessDailyLog && perms.isDailyLogTracked ? (
              <MyHoursChart
                days={myHoursDays}
                range={myHoursRange}
                onRangeChange={setMyHoursRange}
                dateRangeLabel={chartDateRangeLabel}
                isLoading={isLoadingMyHours}
                className="lg:col-span-2"
              />
            ) : null}
            <NeedsAttentionCard
              items={needsAttentionItems}
              onNavigateView={onNavigateView}
              className={(!perms.canAccessDailyLog || !perms.isDailyLogTracked) && (teamHoursMembers.length === 0 || hasTeamHours404) ? 'lg:col-span-3' : undefined}
            />
          </div>

          {/* Row 3: Full-width department cards */}
          {deptCategories.includes('content') && perms.can('content_calendar', 'view') && (
            <StageCountCard
              title="Content calendar"
              subtitle="your department's stages"
              linkText="Open calendar"
              onNavigate={() => onNavigateView('content-calendar')}
              stages={contentStages}
              isLoading={isLoadingSummary}
              isError={contentStagesError}
              layout="two-col"
            />
          )}
          {deptCategories.includes('sales') && perms.can('sales', 'own') && (
            <StageCountCard
              title="Sales pipeline"
              subtitle="team leads + unassigned"
              linkText="Open board"
              onNavigate={() => onNavigateView('crm', 'board')}
              stages={crmStages}
              isLoading={isLoadingSummary}
              isError={crmStagesError}
              layout="two-col"
            />
          )}
          {deptCategories.includes('website') && perms.can('website', 'view') && (
            <StageCountCard
              title="Website pipeline"
              subtitle="your department's stages"
              linkText="Open pipeline"
              onNavigate={() => onNavigateView('website-pipeline', 'board')}
              stages={websiteStages}
              isLoading={isLoadingSummary}
              isError={websiteStagesError}
              layout="two-col"
            />
          )}
        </div>
      )}

      {/* =========================================================================
          ROLE: TEAM MEMBER
          Row 1: Logged · Present · Your day
          Row 2: My hours (span 2) · Needs attention
          Row 3: Department stage-count card, full width (own items)
         ========================================================================= */}
      {isMember && (
        <div className="space-y-4">
          {/* Row 1 */}
          {(perms.isAttendanceTracked || perms.isDailyLogTracked) && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {perms.canAccessDailyLog && perms.isDailyLogTracked && (
                <LoggedThisWeekCard
                  totalHours={weeklyLoggedHours}
                  pastDaysLogged={pastDaysLoggedCount}
                  pastDaysTotal={pastDaysTotal}
                  days={weeklyLoggedDays}
                  isLoading={isLoadingAttendance}
                />
              )}
              {perms.canAccessAttendance && perms.isAttendanceTracked && (
                <PresentInMonthCard
                  monthName={monthName}
                  daysPresent={timesheetData?.summary?.days_present ?? 0}
                  workingDaysElapsed={workingDaysElapsed}
                  lateStrikes={lateStrikes}
                  isLateToday={Boolean(todayAttendance?.record?.is_late)}
                  dots={monthDots}
                  isLoading={isLoadingAttendance}
                />
              )}
              {perms.canAccessAttendance && perms.isAttendanceTracked && (
                <EmployeePunchCard
                  variant="your-day"
                  todayData={todayAttendance}
                  isLoading={isLoadingAttendance}
                  onRefresh={loadAttendance}
                  loggedHours={dayTarget?.logged_hours}
                  expectedHours={dayTarget?.expected_hours}
                  onOpenRequestModal={(tab) => {
                    setRequestModalTab(tab || 'leave');
                    setIsRequestModalOpen(true);
                  }}
                  onNavigateView={onNavigateView}
                />
              )}
            </div>
          )}

          {/* Row 2 */}
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_360px] gap-4">
            {perms.canAccessDailyLog && perms.isDailyLogTracked && (
              <MyHoursChart
                days={myHoursDays}
                range={myHoursRange}
                onRangeChange={setMyHoursRange}
                dateRangeLabel={chartDateRangeLabel}
                isLoading={isLoadingMyHours}
                className="lg:col-span-2"
              />
            )}
            <NeedsAttentionCard
              items={needsAttentionItems}
              onNavigateView={onNavigateView}
              className={perms.canAccessDailyLog && perms.isDailyLogTracked ? undefined : 'lg:col-span-3'}
            />
          </div>

          {/* Row 3: Full-width department card (own items) */}
          {deptCategories.includes('sales') && perms.can('sales', 'own') && (
            <StageCountCard
              title="Sales pipeline"
              subtitle="my leads + unassigned"
              linkText="Open board"
              onNavigate={() => onNavigateView('crm', 'board')}
              stages={crmStages}
              isLoading={isLoadingSummary}
              isError={crmStagesError}
              layout="two-col"
            />
          )}
          {deptCategories.includes('content') && perms.can('content_calendar', 'view') && (
            <StageCountCard
              title="Content calendar"
              subtitle="my assigned items"
              linkText="Open calendar"
              onNavigate={() => onNavigateView('content-calendar')}
              stages={contentStages}
              isLoading={isLoadingSummary}
              isError={contentStagesError}
              layout="two-col"
            />
          )}
          {deptCategories.includes('website') && perms.can('website', 'view') && (
            <StageCountCard
              title="Website pipeline"
              subtitle="my projects & tasks"
              linkText="Open pipeline"
              onNavigate={() => onNavigateView('website-pipeline', 'board')}
              stages={websiteStages}
              isLoading={isLoadingSummary}
              isError={websiteStagesError}
              layout="two-col"
            />
          )}
        </div>
      )}

      {/* Leave Request Management Modal */}
      {isRequestModalOpen && (
        <RequestManagementModal
          isOpen={isRequestModalOpen}
          onClose={() => {
            setIsRequestModalOpen(false);
          }}
          defaultTab={requestModalTab}
          onSuccess={() => {
            loadAttendance();
            loadManagementData();
          }}
        />
      )}
      </div>
    </div>
  );
};
