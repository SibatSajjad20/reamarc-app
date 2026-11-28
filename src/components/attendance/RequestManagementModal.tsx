import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  FilePlus,
  Clock,
  Home,
  Calendar,
  AlertTriangle,
  AlertCircle,
  FileEdit,
  ArrowLeftRight,
} from 'lucide-react';
import type {
  RequestType,
  LeaveCategory,
  CreateLeavePayload,
  AttendanceRecord,
  AttendanceRequest,
  ShiftTemplate,
  LeaveBalance,
  ShiftChangePreviewResponse,
} from '../../types/attendance';
import { attendanceService } from '../../services/attendanceService';
import { useToast } from '../../context/ToastContext';
import { CustomSelect } from '../ui/CustomSelect';
import { CustomDatePicker } from '../ui/CustomDatePicker';
import { CustomTimePicker } from '../ui/CustomTimePicker';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Button } from '../ui/button';
import { Callout } from '../ui/Callout';
import { cn } from '../../lib/utils';
import { getAttendanceMinDate, isFuturePktClockTime } from '../../constants/attendance';
import { useOffDays } from '../../hooks/useOffDays';
import { parseTimeToMinutes, formatHours } from '../../utils/logTimeChecks';
import { focusFirstError } from '../../utils/formFocus';
import { FormDialog, FormDialogHeader, FormDialogBody } from '../ui/FormDialogLayout';
import { FormFooter } from '../ui/FormFooter';
import { invalidateShiftChange } from '../../utils/cacheBus';

interface RequestManagementModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  defaultTab?: RequestType;
  initialRecord?: AttendanceRecord | null;
  existingRequests?: AttendanceRequest[];
  editingRequest?: AttendanceRequest | null;
}

export const RequestManagementModal: React.FC<RequestManagementModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  defaultTab = 'leave',
  initialRecord,
  existingRequests = [],
  editingRequest = null,
}) => {
  const { addToast } = useToast();
  const { isOffDay, getOffDay, lastWorkday } = useOffDays();
  const [activeTab, setActiveTab] = useState<RequestType>(defaultTab);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [minDate, setMinDate] = useState(getAttendanceMinDate());
  const [leaveBalance, setLeaveBalance] = useState<LeaveBalance | null>(null);

  // Today and Tomorrow ISO strings
  const getTodayIso = () => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const getTomorrowIso = () => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const getInitialWorkday = useCallback(() => {
    const today = getTodayIso();
    return lastWorkday(today, minDate) || today;
  }, [minDate, lastWorkday]);

  const getInitialUpcomingWorkday = useCallback(() => {
    const tomorrow = getTomorrowIso();
    const d = new Date(`${tomorrow}T00:00:00`);
    for (let i = 0; i < 30; i++) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      const iso = `${y}-${m}-${day}`;
      if (!isOffDay(iso)) {
        return iso;
      }
      d.setDate(d.getDate() + 1);
    }
    return tomorrow;
  }, [isOffDay]);

  // Current PKT time helper
  const getCurrentTimePkt = () => {
    const now = new Date();
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(now);
  };

  // Form State: Full Leave (tomorrow onwards)
  const [leaveCategory, setLeaveCategory] = useState<LeaveCategory>('annual');
  const [leaveStartDate, setLeaveStartDate] = useState(getTomorrowIso());
  const [leaveEndDate, setLeaveEndDate] = useState(getTomorrowIso());
  const [leaveReason, setLeaveReason] = useState('');

  // Form State: Short Leave (today or upcoming)
  const [shortLeaveDate, setShortLeaveDate] = useState(getTodayIso());
  const [shortLeaveStartTime, setShortLeaveStartTime] = useState(getCurrentTimePkt());
  const [shortLeaveDuration, setShortLeaveDuration] = useState(2.0);
  const [shortLeaveReason, setShortLeaveReason] = useState('');
  const [isLeavingEarly, setIsLeavingEarly] = useState(true);
  const [userShift, setUserShift] = useState<ShiftTemplate | null>(null);

  // Form State: WFH (tomorrow onwards)
  const [wfhStartDate, setWfhStartDate] = useState(getTomorrowIso());
  const [wfhEndDate, setWfhEndDate] = useState(getTomorrowIso());
  const [wfhReason, setWfhReason] = useState('');

  // Form State: Missed Punch Regularization
  const [regularizeDate, setRegularizeDate] = useState(getTodayIso());
  const [correctionTarget, setCorrectionTarget] = useState<'time_in' | 'time_out' | 'both'>('time_in');
  const [regularizeIn, setRegularizeIn] = useState('09:30');
  const [regularizeOut, setRegularizeOut] = useState('18:30');
  const [regularizeReason, setRegularizeReason] = useState('');

  // Form State: Shift Change
  const [shiftChangeMode, setShiftChangeMode] = useState<'single' | 'range'>('single');
  const [shiftChangeDate, setShiftChangeDate] = useState(getTomorrowIso());
  const [shiftChangeStartDate, setShiftChangeStartDate] = useState(getTomorrowIso());
  const [shiftChangeEndDate, setShiftChangeEndDate] = useState(getTomorrowIso());
  const [shiftChangeLocation, setShiftChangeLocation] = useState<'office' | 'wfh'>('office');
  const [shiftChangeShiftId, setShiftChangeShiftId] = useState<string>('');
  const [shiftChangeCustomStart, setShiftChangeCustomStart] = useState('10:00');
  const [shiftChangeCustomEnd, setShiftChangeCustomEnd] = useState('18:00');
  const [shiftChangeOvernight, setShiftChangeOvernight] = useState(false);
  const [shiftChangeReason, setShiftChangeReason] = useState('');
  const [availableShifts, setAvailableShifts] = useState<ShiftTemplate[]>([]);
  const [previewData, setPreviewData] = useState<ShiftChangePreviewResponse | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);

  const formRef = useRef<HTMLFormElement>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [activeEditingRequest, setActiveEditingRequest] = useState<AttendanceRequest | null>(null);
  const hasExplicitInRef = useRef(false);
  const hasExplicitOutRef = useRef(false);
  const regularizeInTouchedRef = useRef(false);
  const regularizeOutTouchedRef = useRef(false);

  const resolveExpectedShiftTimes = useCallback(
    (record?: AttendanceRecord | null, shifts: ShiftTemplate[] = availableShifts, fallbackShift: ShiftTemplate | null = userShift) => {
      const reqShift = (record as any)?.shift_change?.requested_shift;
      if (reqShift?.start && reqShift?.end) {
        return {
          start: String(reqShift.start).substring(0, 5),
          end: String(reqShift.end).substring(0, 5),
        };
      }
      const matched =
        (record?.shift_id && shifts.find((s) => s.id === record.shift_id)) ||
        (record?.shift_name && shifts.find((s) => s.name === record.shift_name)) ||
        fallbackShift;
      return {
        start: matched?.start_time ? matched.start_time.substring(0, 5) : '09:30',
        end: matched?.end_time ? matched.end_time.substring(0, 5) : '18:30',
      };
    },
    [availableShifts, userShift]
  );

  const populateFromRegularizationRequest = useCallback(
    (req: AttendanceRequest) => {
      const cachedShift = attendanceService.getCachedTodayStatus()?.data?.shift || userShift;
      const expected = resolveExpectedShiftTimes(initialRecord, availableShifts, cachedShift);
      setActiveEditingRequest(req);
      setActiveTab('regularization');
      setRegularizeDate(req.regularization_date || req.start_date);
      setCorrectionTarget(req.correction_target || 'time_in');
      const initIn =
        req.regularization_punch_in ||
        req.regularization_check_in ||
        req.original_punch_in ||
        req.original_check_in;
      const initOut =
        req.regularization_punch_out ||
        req.regularization_check_out ||
        req.original_punch_out ||
        req.original_check_out;
      hasExplicitInRef.current = Boolean(initIn);
      hasExplicitOutRef.current = Boolean(initOut);
      regularizeInTouchedRef.current = false;
      regularizeOutTouchedRef.current = false;
      setRegularizeIn(initIn ? initIn.substring(0, 5) : expected.start);
      setRegularizeOut(initOut ? initOut.substring(0, 5) : expected.end);
      setRegularizeReason(req.reason || '');
      setFieldErrors({});
      setServerError(null);
    },
    [availableShifts, initialRecord, resolveExpectedShiftTimes, userShift]
  );

  // Sync tab & initial record on open
  useEffect(() => {
    if (!isOpen) return;
    setFieldErrors({});
    setServerError(null);
    const cachedShift = attendanceService.getCachedTodayStatus()?.data?.shift || null;
    if (cachedShift && !userShift) {
      setUserShift(cachedShift);
    }
    const expected = resolveExpectedShiftTimes(initialRecord, availableShifts, cachedShift || userShift);

    if (editingRequest) {
      populateFromRegularizationRequest(editingRequest);
    } else {
      setActiveEditingRequest(null);
      setActiveTab(defaultTab);
      setCorrectionTarget('time_in');
      regularizeInTouchedRef.current = false;
      regularizeOutTouchedRef.current = false;
      const initDate = getInitialWorkday();
      const upcomingDate = getInitialUpcomingWorkday();
      if (initialRecord?.date) {
        setRegularizeDate(initialRecord.date);
        setShortLeaveDate(initialRecord.date >= getTodayIso() ? initialRecord.date : getTodayIso());
        const existingIn = initialRecord.punch_in || initialRecord.check_in;
        const existingOut = initialRecord.punch_out || initialRecord.check_out;
        hasExplicitInRef.current = Boolean(existingIn);
        hasExplicitOutRef.current = Boolean(existingOut);
        setRegularizeIn(existingIn ? existingIn.substring(0, 5) : expected.start);
        setRegularizeOut(existingOut ? existingOut.substring(0, 5) : expected.end);
        if (existingOut) {
          setShortLeaveStartTime(existingOut.substring(0, 5));
        }
        if (existingIn && !existingOut) {
          setCorrectionTarget(
            initialRecord.is_missed_punch || initialRecord.date < getTodayIso()
              ? 'time_out'
              : 'time_in'
          );
        }
      } else {
        hasExplicitInRef.current = false;
        hasExplicitOutRef.current = false;
        setRegularizeIn(expected.start);
        setRegularizeOut(expected.end);
        setLeaveStartDate(upcomingDate);
        setLeaveEndDate(upcomingDate);
        setShortLeaveDate(getTodayIso());
        setWfhStartDate(upcomingDate);
        setWfhEndDate(upcomingDate);
        setRegularizeDate(initDate);
      }
    }
    attendanceService
      .getAttendanceConfig()
      .then((c) => setMinDate(c.effective_start_date))
      .catch(() => setMinDate(getAttendanceMinDate()));
    attendanceService
      .getMyLeaveBalance()
      .then(setLeaveBalance)
      .catch(() => setLeaveBalance(null));
    attendanceService
      .getTodayStatus()
      .then((res) => {
        if (res?.shift) {
          setUserShift(res.shift);
        }
      })
      .catch(() => {});
    attendanceService
      .getShifts()
      .then((shifts) => {
        const active = shifts.filter((s) => s.is_active && !s.hidden);
        setAvailableShifts(active);
        if (active.length > 0) {
          setShiftChangeShiftId((prev) => prev || active[0].id);
        }
      })
      .catch(() => {});
  }, [isOpen, defaultTab, initialRecord, editingRequest, getInitialWorkday, getInitialUpcomingWorkday]);

  // Keep default check-in/out aligned with the user's expected shift once shift data loads
  useEffect(() => {
    if (!isOpen) return;
    const expected = resolveExpectedShiftTimes(initialRecord, availableShifts, userShift);
    if (!hasExplicitInRef.current && !regularizeInTouchedRef.current) {
      setRegularizeIn(expected.start);
    }
    if (!hasExplicitOutRef.current && !regularizeOutTouchedRef.current) {
      setRegularizeOut(expected.end);
    }
  }, [isOpen, userShift, availableShifts, initialRecord, resolveExpectedShiftTimes]);

  const conflictingRegularization = useMemo(() => {
    if (activeEditingRequest || activeTab !== 'regularization' || !regularizeDate) {
      return null;
    }
    return (
      existingRequests.find((r) => {
        const reqType = (r.request_type || (r as any).leave_type || '').toLowerCase();
        if (reqType !== 'regularization' && reqType !== 'missed_punch_regularization') {
          return false;
        }
        if (!['pending', 'needs_info', 'appealed'].includes(r.status)) {
          return false;
        }
        return (r.regularization_date || r.start_date) === regularizeDate;
      }) || null
    );
  }, [activeEditingRequest, activeTab, regularizeDate, existingRequests]);

  // Derived dates list for shift change
  const shiftChangeDatesList = useCallback((): string[] => {
    if (shiftChangeMode === 'single') {
      return shiftChangeDate ? [shiftChangeDate] : [];
    }
    if (!shiftChangeStartDate || !shiftChangeEndDate || shiftChangeEndDate < shiftChangeStartDate) {
      return [];
    }
    const list: string[] = [];
    const cur = new Date(`${shiftChangeStartDate}T00:00:00`);
    const end = new Date(`${shiftChangeEndDate}T00:00:00`);
    let count = 0;
    while (cur <= end && count <= 14) {
      const y = cur.getFullYear();
      const m = String(cur.getMonth() + 1).padStart(2, '0');
      const d = String(cur.getDate()).padStart(2, '0');
      list.push(`${y}-${m}-${d}`);
      cur.setDate(cur.getDate() + 1);
      count++;
    }
    return list;
  }, [shiftChangeMode, shiftChangeDate, shiftChangeStartDate, shiftChangeEndDate]);

  // Custom times calculations for Shift Change (D1)
  const isCustomShift = shiftChangeShiftId === 'custom';
  const customStartM = parseTimeToMinutes(shiftChangeCustomStart) ?? 600;
  const customEndM = parseTimeToMinutes(shiftChangeCustomEnd) ?? 1080;
  const customSpanM = shiftChangeOvernight
    ? (1440 - customStartM + customEndM)
    : Math.max(0, customEndM - customStartM);
  const customSpanHours = Math.round((customSpanM / 60) * 100) / 100;
  const customBreakMinutes = customSpanHours >= 6.0 ? 60 : 0;
  const customExpectedHours = Math.max(0, Math.round(((customSpanM - customBreakMinutes) / 60) * 100) / 100);

  // Live preview fetcher for Shift Change
  useEffect(() => {
    if (activeTab !== 'shift_change') {
      return;
    }
    const dates = shiftChangeDatesList();
    if (dates.length === 0) {
      setPreviewData(null);
      return;
    }
    let cancelled = false;
    setIsLoadingPreview(true);
    attendanceService
      .getShiftChangePreview({
        dates,
        shift_id: isCustomShift ? undefined : shiftChangeShiftId,
        location: shiftChangeLocation,
        custom_start: isCustomShift ? shiftChangeCustomStart : undefined,
        custom_end: isCustomShift ? shiftChangeCustomEnd : undefined,
        overnight: isCustomShift ? shiftChangeOvernight : undefined,
      })
      .then((res) => {
        if (!cancelled) {
          setPreviewData(res);
          setIsLoadingPreview(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPreviewData(null);
          setIsLoadingPreview(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeTab,
    shiftChangeMode,
    shiftChangeDate,
    shiftChangeStartDate,
    shiftChangeEndDate,
    shiftChangeShiftId,
    shiftChangeLocation,
    shiftChangeCustomStart,
    shiftChangeCustomEnd,
    shiftChangeOvernight,
    isCustomShift,
    shiftChangeDatesList,
  ]);

  // Derived shift and duration calculations for Short Leave
  const shiftEndTime = userShift?.end_time?.substring(0, 5) || '18:30';
  const departureMinutes = parseTimeToMinutes(shortLeaveStartTime);
  const shiftEndMinutes = parseTimeToMinutes(shiftEndTime) ?? (18 * 60 + 30);
  const earlyDepartureDiffMinutes =
    departureMinutes !== null && shiftEndMinutes !== null
      ? Math.max(0, shiftEndMinutes - departureMinutes)
      : 0;
  const autoCalculatedHours = Math.round((earlyDepartureDiffMinutes / 60) * 100) / 100;
  const autoDurationFormatted = formatHours(autoCalculatedHours);

  const midShiftStartMinutes = parseTimeToMinutes(shortLeaveStartTime) ?? (14 * 60);
  const midShiftReturnMinutes = (midShiftStartMinutes + Math.round(Number(shortLeaveDuration) * 60)) % (24 * 60);
  const midShiftReturnTime = `${String(Math.floor(midShiftReturnMinutes / 60)).padStart(2, '0')}:${String(
    midShiftReturnMinutes % 60
  ).padStart(2, '0')}`;

  if (!isOpen) return null;

  const countWorkingDays = (start: string, end: string): number => {
    if (!start) return 0;
    const endStr = end || start;
    const a = new Date(`${start}T00:00:00`);
    const b = new Date(`${endStr}T00:00:00`);
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 1;
    let count = 0;
    const cur = new Date(a);
    while (cur <= b) {
      const y = cur.getFullYear();
      const m = String(cur.getMonth() + 1).padStart(2, '0');
      const d = String(cur.getDate()).padStart(2, '0');
      const iso = `${y}-${m}-${d}`;
      if (!isOffDay(iso)) {
        count += 1;
      }
      cur.setDate(cur.getDate() + 1);
    }
    return count;
  };

  const leaveQuotaError = (): string | null => {
    if (activeTab === 'leave') {
      const workdays = countWorkingDays(leaveStartDate, leaveEndDate);
      if (workdays === 0) {
        return 'Selected leave date range contains no working days (all selected days are rest days or public holidays).';
      }
      if (leaveBalance) {
        if (leaveCategory === 'sick') {
          if (leaveBalance.sick_remaining < workdays) {
            return `Not enough sick leave remaining (${leaveBalance.sick_remaining} left, ${workdays} working day${workdays > 1 ? 's' : ''} requested).`;
          }
        }
      }
    } else if (activeTab === 'short_leave') {
      if (isOffDay(shortLeaveDate)) {
        return `Cannot request short leave on a non-working day (${getOffDay(shortLeaveDate).label}).`;
      }
      const dur = isLeavingEarly ? autoCalculatedHours : Number(shortLeaveDuration);
      if (dur < 0.5) {
        return isLeavingEarly
          ? `Departure time must be at least 30 minutes before your shift ends (${shiftEndTime}).`
          : 'Short leave duration must be at least 30 minutes (0.5 hours).';
      }
      if (dur > 4.0) {
        return `Short leave cannot exceed 4 hours (${formatHours(dur)} requested). Please apply for a full leave.`;
      }
    } else if (activeTab === 'wfh') {
      const workdays = countWorkingDays(wfhStartDate, wfhEndDate);
      if (workdays === 0) {
        return 'Selected WFH date range contains no working days.';
      }
    } else if (activeTab === 'regularization') {
      if (isOffDay(regularizeDate)) {
        return `Cannot regularize punch on a non-working day (${getOffDay(regularizeDate).label}).`;
      }
    }
    return null;
  };

  const validate = (): Record<string, string> => {
    const errs: Record<string, string> = {};

    if (activeTab === 'leave') {
      const tomorrow = getTomorrowIso();
      if (!leaveStartDate || leaveStartDate < tomorrow) {
        errs.leaveStartDate = 'Full leave cannot be requested for previous days or today. Only upcoming days can be selected.';
      }
      if (leaveEndDate && leaveEndDate < leaveStartDate) {
        errs.leaveEndDate = 'End date cannot be earlier than start date.';
      }
      if (!leaveReason.trim()) {
        errs.leaveReason = 'Please provide a reason for the leave application.';
      }
      const quotaErr = leaveQuotaError();
      if (quotaErr) {
        errs.leaveReason = quotaErr;
      }
    } else if (activeTab === 'short_leave') {
      const today = getTodayIso();
      if (!shortLeaveDate || shortLeaveDate < today) {
        errs.shortLeaveDate = 'Short leave cannot be requested for previous days. Please select today or an upcoming day.';
      }
      if (!shortLeaveReason.trim()) {
        errs.shortLeaveReason = 'Please provide a reason for short leave.';
      }
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(shortLeaveStartTime)) {
        errs.shortLeaveStartTime = 'Departure / Start time must be HH:MM (24-hour), e.g. 16:00.';
      } else {
        const finalDuration = isLeavingEarly ? autoCalculatedHours : Number(shortLeaveDuration);
        if (finalDuration < 0.5) {
          errs.shortLeaveStartTime = isLeavingEarly
            ? `Departure time must be at least 30 minutes before shift end (${shiftEndTime}).`
            : 'Short leave duration must be at least 30 minutes (0.5h).';
        } else if (finalDuration > 4.0) {
          errs.shortLeaveStartTime = 'Short leave cannot exceed 4.0 hours. Please apply for a full leave.';
        }
      }
      if (isOffDay(shortLeaveDate)) {
        errs.shortLeaveDate = `Cannot request short leave on a non-working day (${getOffDay(shortLeaveDate).label}).`;
      }
    } else if (activeTab === 'wfh') {
      const tomorrow = getTomorrowIso();
      if (!wfhStartDate || wfhStartDate < tomorrow) {
        errs.wfhStartDate = 'Work from home requests cannot be submitted for previous days or today. Only upcoming days can be selected.';
      }
      if (wfhEndDate && wfhEndDate < wfhStartDate) {
        errs.wfhEndDate = 'End date cannot be earlier than start date.';
      }
      if (!wfhReason.trim()) {
        errs.wfhReason = 'Please specify your deliverables and reason for WFH.';
      }
      const workdays = countWorkingDays(wfhStartDate, wfhEndDate);
      if (workdays === 0) {
        errs.wfhReason = 'Selected WFH date range contains no working days.';
      }
    } else if (activeTab === 'regularization') {
      if (conflictingRegularization) {
        errs.regularizeDate = 'A punch correction request is already active for this date. Edit or cancel it instead.';
      }
      if (!regularizeReason.trim()) {
        errs.regularizeReason = 'Please describe why the punch was missed/incorrect.';
      }
      const isTime = (t: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
      if ((correctionTarget === 'time_in' || correctionTarget === 'both') && !isTime(regularizeIn)) {
        errs.regularizeIn = 'Time in must be HH:MM (24-hour), e.g. 09:30.';
      }
      if (correctionTarget === 'time_out' || correctionTarget === 'both') {
        if (!isTime(regularizeOut)) {
          errs.regularizeOut = 'Time out must be HH:MM (24-hour), e.g. 18:30.';
        } else if (isFuturePktClockTime(regularizeDate, regularizeOut)) {
          // Intentional: a future Time Out would close the day before the person actually leaves.
          // Accidental early checkout: ask HR/Admin to clear Time Out on the Daily Matrix so the
          // session reopens; then check out normally when leaving (do not pre-file a future out time).
          errs.regularizeOut =
            'Time Out cannot be in the future. If you checked out by mistake, ask HR to clear Time Out on the Daily Matrix so you can check out again when you leave. Use Time in only to fix check-in while still working.';
        }
      }
      if (isOffDay(regularizeDate)) {
        errs.regularizeDate = `Cannot regularize punch on a non-working day (${getOffDay(regularizeDate).label}).`;
      }
    } else if (activeTab === 'shift_change') {
      const today = getTodayIso();
      const dates = shiftChangeDatesList();

      if (dates.length === 0) {
        errs.shiftChangeDates = 'Please select at least one date.';
      } else if (dates.length > 14) {
        errs.shiftChangeDates = 'Shift change requests cannot exceed 14 consecutive days.';
      } else if (dates.some((d) => d < today)) {
        errs.shiftChangeDates = 'Shift change cannot be requested for past dates.';
      }

      if (shiftChangeMode === 'range' && shiftChangeEndDate < shiftChangeStartDate) {
        errs.shiftChangeEndDate = 'End date cannot be earlier than start date.';
      }

      if (!shiftChangeShiftId) {
        errs.shiftChangeShiftId = 'Please select a shift or choose Custom times.';
      } else if (shiftChangeShiftId === 'custom') {
        const isTime = (t: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
        if (!isTime(shiftChangeCustomStart)) {
          errs.shiftChangeCustomStart = 'Start time must be HH:MM (24-hour).';
        }
        if (!isTime(shiftChangeCustomEnd)) {
          errs.shiftChangeCustomEnd = 'End time must be HH:MM (24-hour).';
        }
        if (!shiftChangeOvernight && shiftChangeCustomEnd <= shiftChangeCustomStart) {
          errs.shiftChangeCustomEnd = 'End time must be after start time, or toggle "Ends next day".';
        }
        if (customSpanHours < 2.0) {
          errs.shiftChangeCustomEnd = 'Shift duration must be at least 2 hours.';
        } else if (customSpanHours > 12.0) {
          errs.shiftChangeCustomEnd = 'Shift duration cannot exceed 12 hours.';
        }
      }
    }

    return errs;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setServerError(null);

    const errs = validate();
    setFieldErrors(errs);

    if (Object.keys(errs).length > 0) {
      setTimeout(() => {
        if (formRef.current) focusFirstError(formRef.current);
      }, 50);
      return;
    }

    try {
      setIsSubmitting(true);

      if (activeEditingRequest) {
        await attendanceService.updateRegularizationRequest(activeEditingRequest.id, {
          correction_target: correctionTarget,
          regularization_check_in:
            correctionTarget === 'time_in' || correctionTarget === 'both' ? regularizeIn : undefined,
          regularization_check_out:
            correctionTarget === 'time_out' || correctionTarget === 'both' ? regularizeOut : undefined,
          reason: regularizeReason.trim(),
        });
        addToast('Request updated', 'Your punch correction request has been updated.', 'success');
        onSuccess();
        onClose();
        return;
      }

      let payload: CreateLeavePayload;

      if (activeTab === 'leave') {
        payload = {
          leave_type: leaveCategory,
          request_type: 'leave',
          leave_category: leaveCategory,
          start_date: leaveStartDate,
          end_date: leaveEndDate,
          reason: leaveReason.trim(),
        };
      } else if (activeTab === 'short_leave') {
        const finalDuration = isLeavingEarly ? autoCalculatedHours : Number(shortLeaveDuration);
        const finalEndTime = isLeavingEarly ? shiftEndTime : midShiftReturnTime;

        payload = {
          leave_type: 'short_leave',
          request_type: 'short_leave',
          start_date: shortLeaveDate,
          end_date: shortLeaveDate,
          short_leave_start_time: shortLeaveStartTime,
          short_leave_end_time: finalEndTime,
          short_leave_hours: finalDuration,
          short_leave_duration_hours: finalDuration,
          reason: shortLeaveReason.trim(),
        };
      } else if (activeTab === 'wfh') {
        payload = {
          leave_type: 'wfh',
          request_type: 'wfh',
          start_date: wfhStartDate,
          end_date: wfhEndDate,
          reason: wfhReason.trim(),
        };
      } else if (activeTab === 'shift_change') {
        const dates = shiftChangeDatesList();
        payload = {
          leave_type: 'shift_change',
          request_type: 'shift_change',
          shift_change_dates: dates,
          shift_change_location: shiftChangeLocation,
          shift_change_shift_id: isCustomShift ? undefined : shiftChangeShiftId,
          shift_change_custom_start: isCustomShift ? shiftChangeCustomStart : undefined,
          shift_change_custom_end: isCustomShift ? shiftChangeCustomEnd : undefined,
          shift_change_overnight: isCustomShift ? shiftChangeOvernight : undefined,
          start_date: dates[0],
          end_date: dates[dates.length - 1],
          reason: shiftChangeReason.trim(),
        };
      } else {
        payload = {
          leave_type: 'missed_punch_regularization',
          request_type: 'regularization',
          start_date: regularizeDate,
          end_date: regularizeDate,
          regularization_date: regularizeDate,
          correction_target: correctionTarget,
          regularization_check_in: (correctionTarget === 'time_in' || correctionTarget === 'both') ? regularizeIn : undefined,
          regularization_check_out: (correctionTarget === 'time_out' || correctionTarget === 'both') ? regularizeOut : undefined,
          regularization_punch_in: (correctionTarget === 'time_in' || correctionTarget === 'both') ? regularizeIn : undefined,
          regularization_punch_out: (correctionTarget === 'time_out' || correctionTarget === 'both') ? regularizeOut : undefined,
          original_check_in: (initialRecord?.punch_in || initialRecord?.check_in || '').substring(0, 5) || undefined,
          original_check_out: (initialRecord?.punch_out || initialRecord?.check_out || '').substring(0, 5) || undefined,
          original_punch_in: (initialRecord?.punch_in || initialRecord?.check_in || '').substring(0, 5) || undefined,
          original_punch_out: (initialRecord?.punch_out || initialRecord?.check_out || '').substring(0, 5) || undefined,
          reason: regularizeReason.trim(),
        };
      }

      await attendanceService.createRequest(payload);
      if (activeTab === 'shift_change') {
        invalidateShiftChange(shiftChangeDatesList());
      }
      addToast('Request sent', 'Your team lead or HR will review it.', 'success');
      onSuccess();
      onClose();
    } catch (err: any) {
      setServerError(err.response?.data?.detail || err.message || 'Could not submit attendance request.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const isEditing = Boolean(activeEditingRequest);
  const isCorrectionMode = isEditing || defaultTab === 'regularization';

  return (
    <FormDialog
      isOpen={isOpen}
      onClose={onClose}
      maxWidth="xl"
      className="max-w-[560px]"
    >
      <FormDialogHeader
        title={
          isEditing
            ? 'Edit punch correction'
            : isCorrectionMode
            ? 'Attendance punch correction'
            : 'Submit request'
        }
        subtitle={
          isEditing
            ? 'Update time in, time out, or reason for your active request'
            : isCorrectionMode
            ? 'Submit time in / time out corrections for review'
            : 'Submit leaves, short leaves, remote work or punch adjustments'
        }
        icon={isCorrectionMode ? <FileEdit className="w-5 h-5 text-warning-fg" /> : <FilePlus className="w-5 h-5 text-accent-text" />}
        onClose={onClose}
      />
      <form ref={formRef} onSubmit={handleSubmit} noValidate className="flex flex-col flex-1 min-h-0">
        <FormDialogBody className="space-y-4 text-xs">
          {/* Request Type Selector (2×2 RadioCards per §13.5) */}
          {!isEditing && (
          <div>
            <label className="block text-label font-medium text-fg mb-1.5">
              Request type
            </label>
            <div className="grid grid-cols-2 gap-2">
              {[
                { id: 'leave', label: 'Full leave', desc: 'Annual or sick leave', icon: Calendar },
                { id: 'short_leave', label: 'Short leave', desc: 'Up to 4h departure or mid-shift', icon: Clock },
                { id: 'wfh', label: 'Work from home', desc: 'Remote work exemption', icon: Home },
                { id: 'regularization', label: 'Punch correction', desc: 'Fix missed check-in or out', icon: FileEdit },
                { id: 'shift_change', label: 'Shift change', desc: 'Adjust shift times or location', icon: ArrowLeftRight },
              ].map((item) => {
                const Icon = item.icon;
                const isSelected = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id as RequestType);
                      setFieldErrors({});
                      setServerError(null);
                    }}
                    className={cn(
                      'p-2.5 rounded-lg border text-left transition-colors cursor-pointer flex flex-col justify-between gap-1',
                      item.id === 'shift_change' ? 'col-span-2' : '',
                      isSelected
                        ? 'border-accent bg-accent-soft-2'
                        : 'border-border bg-surface hover:bg-subtle'
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      <Icon className={cn('w-4 h-4', isSelected ? 'text-accent' : 'text-fg-muted')} />
                      <span className={cn('text-ui font-medium', isSelected ? 'text-accent-text font-semibold' : 'text-fg')}>
                        {item.label}
                      </span>
                    </div>
                    <p className="text-small text-fg-muted leading-tight">
                      {item.desc}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
          )}

          {/* TAB 1: FULL LEAVE */}
          {activeTab === 'leave' && (
            <div className="space-y-4">
              {leaveBalance && (
                <Callout variant="neutral">
                  Remaining {leaveBalance.year}: <strong>{leaveBalance.annual_remaining}</strong> annual / <strong>{leaveBalance.sick_remaining}</strong> sick days. Rest days and public holidays are not deducted.
                </Callout>
              )}
              {leaveCategory === 'annual' && leaveBalance && leaveBalance.annual_remaining < countWorkingDays(leaveStartDate, leaveEndDate) && (
                <Callout variant="warning">
                  <strong>Leave balance notice:</strong> This request requires {countWorkingDays(leaveStartDate, leaveEndDate)} day(s), which exceeds your remaining {leaveBalance.annual_remaining} annual days. Your balance will become negative and settled at year-end.
                </Callout>
              )}
              {leaveCategory === 'sick' && leaveBalance && leaveBalance.sick_remaining < countWorkingDays(leaveStartDate, leaveEndDate) && (
                <Callout variant="warning">
                  <strong>Leave balance notice:</strong> This request requires {countWorkingDays(leaveStartDate, leaveEndDate)} day(s), which exceeds your remaining {leaveBalance.sick_remaining} sick day(s). Sick leave cannot exceed available quota.
                </Callout>
              )}
              <div>
                <label className="block text-label font-medium text-fg mb-1.5">
                  Leave category
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(['annual', 'sick'] as LeaveCategory[]).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setLeaveCategory(cat)}
                      className={cn(
                        'py-2 px-3 rounded-md font-medium text-ui capitalize transition-colors border cursor-pointer',
                        leaveCategory === cat
                          ? 'bg-accent-soft-2 border-accent text-accent-text font-semibold'
                          : 'bg-surface border-border text-fg hover:bg-subtle'
                      )}
                    >
                      {cat === 'annual' ? 'Annual leave (14 quota)' : 'Sick leave (8 quota)'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <CustomDatePicker
                  offDayMode="disable"
                  label="Start date"
                  minDate={getTomorrowIso()}
                  error={fieldErrors.leaveStartDate}
                  value={leaveStartDate}
                  onChange={(v) => {
                    setLeaveStartDate(v);
                    if (fieldErrors.leaveStartDate) setFieldErrors((prev) => { const n = { ...prev }; delete n.leaveStartDate; return n; });
                    if (v && leaveEndDate && leaveEndDate < v) {
                      setLeaveEndDate(v);
                    }
                  }}
                />
                <CustomDatePicker
                  offDayMode="disable"
                  label="End date"
                  minDate={leaveStartDate && leaveStartDate > getTomorrowIso() ? leaveStartDate : getTomorrowIso()}
                  error={fieldErrors.leaveEndDate}
                  value={leaveEndDate}
                  onChange={(v) => {
                    setLeaveEndDate(v);
                    if (fieldErrors.leaveEndDate) setFieldErrors((prev) => { const n = { ...prev }; delete n.leaveEndDate; return n; });
                  }}
                />
              </div>

              <div className="text-small text-fg-muted flex items-center justify-between">
                <span>
                  Requested duration:{' '}
                  <strong className="text-fg font-medium font-numeric">
                    {countWorkingDays(leaveStartDate, leaveEndDate)} working day(s)
                  </strong>
                </span>
                <span className="text-micro text-fg-muted">
                  (Rest days & holidays excluded)
                </span>
              </div>

              <div>
                <label htmlFor="leaveReason" className="block text-label font-medium text-fg mb-1">
                  Reason and handover notes *
                </label>
                <textarea
                  id="leaveReason"
                  rows={3}
                  required
                  aria-invalid={!!fieldErrors.leaveReason}
                  placeholder="Explain reason for leave and any task handovers or coverage..."
                  value={leaveReason}
                  onChange={(e) => {
                    setLeaveReason(e.target.value);
                    if (fieldErrors.leaveReason) setFieldErrors((prev) => { const n = { ...prev }; delete n.leaveReason; return n; });
                  }}
                  className={cn(
                    'w-full px-3 py-2 rounded-md bg-surface border text-fg placeholder:text-fg-faint text-body focus-visible:focus-ring',
                    fieldErrors.leaveReason ? 'border-danger-bd ring-1 ring-danger-bd' : 'border-border-strong'
                  )}
                />
                {fieldErrors.leaveReason && (
                  <p className="mt-1 text-xs text-danger-fg flex items-center gap-1" role="alert">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{fieldErrors.leaveReason}</span>
                  </p>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: SHORT LEAVE */}
          {activeTab === 'short_leave' && (
            <div className="space-y-4">
              <Callout variant="info">
                Short leaves are approved for up to 4 hours. Hours not worked count as undertime. Every 8 hours of cumulative undertime deducts 1 day from your annual leave quota.
              </Callout>

              {/* Mode Selector */}
              <div className="grid grid-cols-2 gap-1 p-1 bg-subtle rounded-md">
                <button
                  type="button"
                  onClick={() => setIsLeavingEarly(true)}
                  className={cn(
                    'py-1.5 px-3 rounded-sm font-medium text-ui transition-colors flex items-center justify-center gap-1.5 cursor-pointer',
                    isLeavingEarly
                      ? 'bg-surface text-fg shadow-xs font-semibold'
                      : 'text-fg-muted hover:text-fg'
                  )}
                >
                  <Clock className="w-3.5 h-3.5" />
                  Leaving early (end of day)
                </button>
                <button
                  type="button"
                  onClick={() => setIsLeavingEarly(false)}
                  className={cn(
                    'py-1.5 px-3 rounded-sm font-medium text-ui transition-colors flex items-center justify-center gap-1.5 cursor-pointer',
                    !isLeavingEarly
                      ? 'bg-surface text-fg shadow-xs font-semibold'
                      : 'text-fg-muted hover:text-fg'
                  )}
                >
                  <Clock className="w-3.5 h-3.5" />
                  Mid-shift (returning)
                </button>
              </div>

              {isLeavingEarly ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <CustomDatePicker
                      offDayMode="disable"
                      label="Date"
                      minDate={getTodayIso()}
                      error={fieldErrors.shortLeaveDate}
                      value={shortLeaveDate}
                      onChange={(v) => {
                        setShortLeaveDate(v);
                        if (fieldErrors.shortLeaveDate) setFieldErrors((prev) => { const n = { ...prev }; delete n.shortLeaveDate; return n; });
                      }}
                    />
                    <div>
                      <div className="flex items-center justify-between mb-1">
                        <label className="text-label font-medium text-fg">
                          Departure time
                        </label>
                        {shortLeaveDate === getTodayIso() && (
                          <button
                            type="button"
                            onClick={() => {
                              setShortLeaveStartTime(getCurrentTimePkt());
                              if (fieldErrors.shortLeaveStartTime) setFieldErrors((prev) => { const n = { ...prev }; delete n.shortLeaveStartTime; return n; });
                            }}
                            className="text-micro font-medium text-accent hover:underline cursor-pointer flex items-center gap-0.5"
                          >
                            <Clock className="w-2.5 h-2.5" />
                            Leave now ({getCurrentTimePkt()})
                          </button>
                        )}
                      </div>
                      <CustomTimePicker
                        required
                        error={fieldErrors.shortLeaveStartTime}
                        value={shortLeaveStartTime}
                        onChange={(v) => {
                          setShortLeaveStartTime(v);
                          if (fieldErrors.shortLeaveStartTime) setFieldErrors((prev) => { const n = { ...prev }; delete n.shortLeaveStartTime; return n; });
                        }}
                      />
                    </div>
                  </div>

                  {/* Calculated Duration Card */}
                  <div className="p-3.5 rounded-lg bg-subtle border border-border">
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="text-small text-fg-muted">
                          Undertime added (until shift end {shiftEndTime})
                        </span>
                        <div className="mt-1">
                          <span className="text-h2 font-semibold font-numeric text-fg">
                            {earlyDepartureDiffMinutes > 0 ? autoDurationFormatted : '0h'}
                          </span>
                        </div>
                      </div>
                      <div className="text-right">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-micro font-medium bg-warning-bg text-warning-fg border border-warning-bd">
                          +{earlyDepartureDiffMinutes > 0 ? autoDurationFormatted : '0m'} undertime
                        </span>
                        <p className="text-micro text-fg-muted mt-1">
                          8h total = 1 leave day
                        </p>
                      </div>
                    </div>

                    {departureMinutes !== null && shiftEndMinutes !== null && departureMinutes >= shiftEndMinutes && (
                      <p className="mt-2 text-small text-warning-fg flex items-center gap-1 font-medium">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Departure time ({shortLeaveStartTime}) is at or after shift end ({shiftEndTime}).
                      </p>
                    )}

                    {autoCalculatedHours > 4.0 && (
                      <p className="mt-2 text-small text-danger-fg flex items-center gap-1 font-medium">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Short leave cannot exceed 4.0h. For absences over 4 hours, please submit a Full Leave request.
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-3 gap-3 items-end">
                    <CustomDatePicker
                      offDayMode="disable"
                      label="Date"
                      minDate={getTodayIso()}
                      error={fieldErrors.shortLeaveDate}
                      value={shortLeaveDate}
                      onChange={(v) => {
                        setShortLeaveDate(v);
                        if (fieldErrors.shortLeaveDate) setFieldErrors((prev) => { const n = { ...prev }; delete n.shortLeaveDate; return n; });
                      }}
                    />
                    <CustomTimePicker
                      label="Departure time"
                      required
                      error={fieldErrors.shortLeaveStartTime}
                      value={shortLeaveStartTime}
                      onChange={(v) => {
                        setShortLeaveStartTime(v);
                        if (fieldErrors.shortLeaveStartTime) setFieldErrors((prev) => { const n = { ...prev }; delete n.shortLeaveStartTime; return n; });
                      }}
                    />
                    <CustomSelect
                      label="Duration"
                      value={String(shortLeaveDuration)}
                      onChange={(e) => setShortLeaveDuration(Number(e))}
                      options={[
                        { value: '1', label: '1.0 hour' },
                        { value: '1.5', label: '1.5 hours' },
                        { value: '2', label: '2.0 hours' },
                        { value: '2.5', label: '2.5 hours' },
                        { value: '3', label: '3.0 hours' },
                        { value: '4', label: '4.0 hours (half day)' },
                      ]}
                    />
                  </div>

                  <div className="p-3 rounded-md bg-subtle border border-border flex items-center justify-between text-xs">
                    <span className="text-fg-muted">
                      Expected return: <strong className="text-fg font-numeric">{midShiftReturnTime}</strong>
                    </span>
                    <span className="text-micro text-fg-muted">
                      Adds {formatHours(Number(shortLeaveDuration) || 0)} to undertime
                    </span>
                  </div>
                </div>
              )}

              <div>
                <label htmlFor="shortLeaveReason" className="block text-label font-medium text-fg mb-1">
                  Reason for short leave *
                </label>
                <textarea
                  id="shortLeaveReason"
                  rows={3}
                  required
                  aria-invalid={!!fieldErrors.shortLeaveReason}
                  placeholder={
                    isLeavingEarly
                      ? 'Reason for leaving early today (e.g. medical appointment, urgent personal matter)...'
                      : 'Reason for temporary absence and return plan...'
                  }
                  value={shortLeaveReason}
                  onChange={(e) => {
                    setShortLeaveReason(e.target.value);
                    if (fieldErrors.shortLeaveReason) setFieldErrors((prev) => { const n = { ...prev }; delete n.shortLeaveReason; return n; });
                  }}
                  className={cn(
                    'w-full px-3 py-2 rounded-md bg-surface border text-fg placeholder:text-fg-faint text-body focus-visible:focus-ring',
                    fieldErrors.shortLeaveReason ? 'border-danger-bd ring-1 ring-danger-bd' : 'border-border-strong'
                  )}
                />
                {fieldErrors.shortLeaveReason && (
                  <p className="mt-1 text-xs text-danger-fg flex items-center gap-1" role="alert">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{fieldErrors.shortLeaveReason}</span>
                  </p>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: WORK FROM HOME (WFH) */}
          {activeTab === 'wfh' && (
            <div className="space-y-4">
              <Callout variant="info">
                Approved WFH automatically grants security exemptions, enabling check-in from non-office IPs and GPS locations.
              </Callout>

              <div className="grid grid-cols-2 gap-3">
                <CustomDatePicker
                  offDayMode="disable"
                  label="Start date"
                  minDate={getTomorrowIso()}
                  error={fieldErrors.wfhStartDate}
                  value={wfhStartDate}
                  onChange={(v) => {
                    setWfhStartDate(v);
                    if (fieldErrors.wfhStartDate) setFieldErrors((prev) => { const n = { ...prev }; delete n.wfhStartDate; return n; });
                    if (v && wfhEndDate && wfhEndDate < v) {
                      setWfhEndDate(v);
                    }
                  }}
                />
                <CustomDatePicker
                  offDayMode="disable"
                  label="End date"
                  minDate={wfhStartDate && wfhStartDate > getTomorrowIso() ? wfhStartDate : getTomorrowIso()}
                  error={fieldErrors.wfhEndDate}
                  value={wfhEndDate}
                  onChange={(v) => {
                    setWfhEndDate(v);
                    if (fieldErrors.wfhEndDate) setFieldErrors((prev) => { const n = { ...prev }; delete n.wfhEndDate; return n; });
                  }}
                />
              </div>

              <div className="text-small text-fg-muted">
                <span>
                  WFH duration:{' '}
                  <strong className="text-fg font-medium font-numeric">
                    {countWorkingDays(wfhStartDate, wfhEndDate)} working day(s)
                  </strong>
                </span>
              </div>

              <div>
                <label htmlFor="wfhReason" className="block text-label font-medium text-fg mb-1">
                  Deliverables and work plan *
                </label>
                <textarea
                  id="wfhReason"
                  rows={3}
                  required
                  aria-invalid={!!fieldErrors.wfhReason}
                  placeholder="Outline key tasks, deliverables, and communication availability for the remote day..."
                  value={wfhReason}
                  onChange={(e) => {
                    setWfhReason(e.target.value);
                    if (fieldErrors.wfhReason) setFieldErrors((prev) => { const n = { ...prev }; delete n.wfhReason; return n; });
                  }}
                  className={cn(
                    'w-full px-3 py-2 rounded-md bg-surface border text-fg placeholder:text-fg-faint text-body focus-visible:focus-ring',
                    fieldErrors.wfhReason ? 'border-danger-bd ring-1 ring-danger-bd' : 'border-border-strong'
                  )}
                />
                {fieldErrors.wfhReason && (
                  <p className="mt-1 text-xs text-danger-fg flex items-center gap-1" role="alert">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{fieldErrors.wfhReason}</span>
                  </p>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: MISSED PUNCH CORRECTION */}
          {activeTab === 'regularization' && (
            <div className="space-y-4">
              <Callout variant="info">
                Punch time corrections recalculate your working hours, undertime, and punctuality record once approved.
              </Callout>

              <CustomDatePicker
                offDayMode="disable"
                disabled={isEditing}
                label="Date of missed / incorrect punch"
                minDate={minDate}
                error={fieldErrors.regularizeDate}
                value={regularizeDate}
                onChange={(v) => {
                  setRegularizeDate(v);
                  if (fieldErrors.regularizeDate) setFieldErrors((prev) => { const n = { ...prev }; delete n.regularizeDate; return n; });
                }}
              />

              {conflictingRegularization && (
                <Callout
                  variant="warning"
                  title="Correction already sent for this date"
                  action={
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => populateFromRegularizationRequest(conflictingRegularization)}
                    >
                      Edit existing
                    </Button>
                  }
                >
                  You already have an active{' '}
                  <strong>
                    {conflictingRegularization.correction_target === 'both'
                      ? 'Time in & out'
                      : conflictingRegularization.correction_target === 'time_out'
                      ? 'Time out only'
                      : 'Time in only'}
                  </strong>{' '}
                  request for this date. Edit it instead of sending a duplicate.
                </Callout>
              )}

              {/* Correction Scope Selector */}
              <div>
                <label className="block text-label font-medium text-fg mb-1.5">
                  Correction scope
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'time_in', label: 'Time in only' },
                    { id: 'time_out', label: 'Time out only' },
                    { id: 'both', label: 'Both in and out' },
                  ].map((scope) => (
                    <button
                      key={scope.id}
                      type="button"
                      onClick={() => setCorrectionTarget(scope.id as any)}
                      className={cn(
                        'py-2 px-2.5 rounded-md font-medium text-ui transition-colors border text-center cursor-pointer',
                        correctionTarget === scope.id
                          ? 'bg-accent-soft-2 border-accent text-accent-text font-semibold'
                          : 'bg-surface border-border text-fg hover:bg-subtle'
                      )}
                    >
                      {scope.label}
                    </button>
                  ))}
                </div>
              </div>

              {(correctionTarget === 'both' || correctionTarget === 'time_out') && (
                <Callout variant="warning">
                  Including time out sets that checkout time (must already have happened). If you are still working, use <strong>Time in only</strong>. If you checked out by mistake, ask HR to clear Time Out on the Daily Matrix so you can check out again.
                </Callout>
              )}

              {/* Dynamic Time Pickers */}
              <div className={cn('grid gap-3', correctionTarget === 'both' ? 'grid-cols-2' : 'grid-cols-1')}>
                {(correctionTarget === 'time_in' || correctionTarget === 'both') && (
                  <CustomTimePicker
                    label="Correct time in (check-in)"
                    required
                    error={fieldErrors.regularizeIn}
                    value={regularizeIn}
                    onChange={(v) => {
                      regularizeInTouchedRef.current = true;
                      setRegularizeIn(v);
                      if (fieldErrors.regularizeIn) setFieldErrors((prev) => { const n = { ...prev }; delete n.regularizeIn; return n; });
                    }}
                  />
                )}
                {(correctionTarget === 'time_out' || correctionTarget === 'both') && (
                  <CustomTimePicker
                    label="Correct time out (check-out)"
                    required
                    error={fieldErrors.regularizeOut}
                    value={regularizeOut}
                    onChange={(v) => {
                      regularizeOutTouchedRef.current = true;
                      setRegularizeOut(v);
                      if (fieldErrors.regularizeOut) setFieldErrors((prev) => { const n = { ...prev }; delete n.regularizeOut; return n; });
                    }}
                  />
                )}
              </div>

              <div>
                <label htmlFor="regularizeReason" className="block text-label font-medium text-fg mb-1">
                  Reason and justification for correction *
                </label>
                <textarea
                  id="regularizeReason"
                  rows={3}
                  required
                  aria-invalid={!!fieldErrors.regularizeReason}
                  placeholder="Explain why punch was missed or needs adjustment (e.g. power outage, client call, field meeting)..."
                  value={regularizeReason}
                  onChange={(e) => {
                    setRegularizeReason(e.target.value);
                    if (fieldErrors.regularizeReason) setFieldErrors((prev) => { const n = { ...prev }; delete n.regularizeReason; return n; });
                  }}
                  className={cn(
                    'w-full px-3 py-2 rounded-md bg-surface border text-fg placeholder:text-fg-faint text-body focus-visible:focus-ring',
                    fieldErrors.regularizeReason ? 'border-danger-bd ring-1 ring-danger-bd' : 'border-border-strong'
                  )}
                />
                {fieldErrors.regularizeReason && (
                  <p className="mt-1 text-xs text-danger-fg flex items-center gap-1" role="alert">
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>{fieldErrors.regularizeReason}</span>
                  </p>
                )}
              </div>
            </div>
          )}

          {/* TAB 5: SHIFT CHANGE */}
          {activeTab === 'shift_change' && (
            <div className="space-y-4">
              <Callout variant="info">
                Request temporary changes to your scheduled shift times or location (Office vs WFH). Requests must be submitted before 23:00 PKT on the day prior. Same-day requests require manager approval before check-in.
              </Callout>

              {/* Single vs Range Mode Selector */}
              <div>
                <label className="block text-label font-medium text-fg mb-1.5">
                  Request duration
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShiftChangeMode('single');
                      if (fieldErrors.shiftChangeDates) {
                        setFieldErrors((prev) => { const n = { ...prev }; delete n.shiftChangeDates; return n; });
                      }
                    }}
                    className={cn(
                      'py-2 px-3 rounded-md font-medium text-ui transition-colors border text-center cursor-pointer',
                      shiftChangeMode === 'single'
                        ? 'bg-accent-soft-2 border-accent text-accent-text font-semibold'
                        : 'bg-surface border-border text-fg hover:bg-subtle'
                    )}
                  >
                    Single day
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShiftChangeMode('range');
                      if (fieldErrors.shiftChangeDates) {
                        setFieldErrors((prev) => { const n = { ...prev }; delete n.shiftChangeDates; return n; });
                      }
                    }}
                    className={cn(
                      'py-2 px-3 rounded-md font-medium text-ui transition-colors border text-center cursor-pointer',
                      shiftChangeMode === 'range'
                        ? 'bg-accent-soft-2 border-accent text-accent-text font-semibold'
                        : 'bg-surface border-border text-fg hover:bg-subtle'
                    )}
                  >
                    Date range (up to 14 days)
                  </button>
                </div>
              </div>

              {/* Date pickers */}
              {shiftChangeMode === 'single' ? (
                <div>
                  <CustomDatePicker
                    label="Date"
                    minDate={getTodayIso()}
                    error={fieldErrors.shiftChangeDates}
                    value={shiftChangeDate}
                    onChange={(v) => {
                      setShiftChangeDate(v);
                      if (fieldErrors.shiftChangeDates) {
                        setFieldErrors((prev) => { const n = { ...prev }; delete n.shiftChangeDates; return n; });
                      }
                    }}
                  />
                  {shiftChangeDate === getTodayIso() && (
                    <p className="mt-1 text-micro text-amber-600 dark:text-amber-400 flex items-center gap-1 font-medium">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      Same-day shift change requires approval before check-in.
                    </p>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <CustomDatePicker
                    label="Start date"
                    minDate={getTodayIso()}
                    error={fieldErrors.shiftChangeDates}
                    value={shiftChangeStartDate}
                    onChange={(v) => {
                      setShiftChangeStartDate(v);
                      if (fieldErrors.shiftChangeDates) {
                        setFieldErrors((prev) => { const n = { ...prev }; delete n.shiftChangeDates; return n; });
                      }
                      if (v && shiftChangeEndDate && shiftChangeEndDate < v) {
                        setShiftChangeEndDate(v);
                      }
                    }}
                  />
                  <CustomDatePicker
                    label="End date"
                    minDate={shiftChangeStartDate || getTodayIso()}
                    error={fieldErrors.shiftChangeEndDate}
                    value={shiftChangeEndDate}
                    onChange={(v) => {
                      setShiftChangeEndDate(v);
                      if (fieldErrors.shiftChangeEndDate) {
                        setFieldErrors((prev) => { const n = { ...prev }; delete n.shiftChangeEndDate; return n; });
                      }
                    }}
                  />
                </div>
              )}

              {/* Location Selector (SegmentedControl) */}
              <div>
                <label className="block text-label font-medium text-fg mb-1.5">
                  Location
                </label>
                <SegmentedControl
                  value={shiftChangeLocation}
                  onValueChange={(v: string) => setShiftChangeLocation(v as 'office' | 'wfh')}
                  options={[
                    { value: 'office', label: 'Office' },
                    { value: 'wfh', label: 'Work from home' },
                  ]}
                />
                <p className="mt-1 text-micro text-fg-muted">
                  {shiftChangeLocation === 'wfh'
                    ? 'Location checks are relaxed once approved. Wi-Fi and GPS rules still apply while pending.'
                    : 'Check-in requires connection to office Wi-Fi and valid GPS within office geofence.'}
                </p>
              </div>

              {/* Shift Selector */}
              <div>
                <CustomSelect
                  label="Requested shift"
                  value={shiftChangeShiftId}
                  onChange={(v) => {
                    setShiftChangeShiftId(v);
                    if (fieldErrors.shiftChangeShiftId) {
                      setFieldErrors((prev) => { const n = { ...prev }; delete n.shiftChangeShiftId; return n; });
                    }
                  }}
                  options={[
                    ...availableShifts.map((s) => ({
                      value: s.id,
                      label: `${s.name} (${s.start_time} – ${s.end_time})`,
                    })),
                    { value: 'custom', label: 'Custom times…' },
                  ]}
                  error={fieldErrors.shiftChangeShiftId}
                />
              </div>

              {/* Custom Times Fields */}
              {isCustomShift && (
                <div className="p-3.5 rounded-lg bg-subtle border border-border space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <CustomTimePicker
                      label="Start time"
                      required
                      error={fieldErrors.shiftChangeCustomStart}
                      value={shiftChangeCustomStart}
                      onChange={(v) => {
                        setShiftChangeCustomStart(v);
                        if (fieldErrors.shiftChangeCustomStart) {
                          setFieldErrors((prev) => { const n = { ...prev }; delete n.shiftChangeCustomStart; return n; });
                        }
                      }}
                    />
                    <CustomTimePicker
                      label="End time"
                      required
                      error={fieldErrors.shiftChangeCustomEnd}
                      value={shiftChangeCustomEnd}
                      onChange={(v) => {
                        setShiftChangeCustomEnd(v);
                        if (fieldErrors.shiftChangeCustomEnd) {
                          setFieldErrors((prev) => { const n = { ...prev }; delete n.shiftChangeCustomEnd; return n; });
                        }
                      }}
                    />
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <label className="flex items-center gap-2 cursor-pointer text-label text-fg select-none">
                      <input
                        type="checkbox"
                        checked={shiftChangeOvernight}
                        onChange={(e) => setShiftChangeOvernight(e.target.checked)}
                        className="rounded border-border text-accent focus:ring-accent"
                      />
                      <span>Ends next day (night shift)</span>
                    </label>
                  </div>

                  {/* Calculated summary card */}
                  <div className="p-2.5 rounded bg-surface border border-border flex items-center justify-between text-xs">
                    <div>
                      <span className="text-fg-muted">Duration:</span>{' '}
                      <span className="font-semibold text-fg font-numeric">{customSpanHours}h</span>
                      {customBreakMinutes > 0 && (
                        <span className="text-fg-muted ml-2">
                          (Break: <span className="font-numeric">{customBreakMinutes}m</span>)
                        </span>
                      )}
                    </div>
                    <div>
                      <span className="text-fg-muted">Expected work:</span>{' '}
                      <span className="font-semibold text-accent font-numeric">{customExpectedHours}h</span>
                    </div>
                  </div>

                  {customSpanHours < 2.0 && (
                    <p className="text-small text-danger-fg flex items-center gap-1 font-medium">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      Shift span must be at least 2 hours.
                    </p>
                  )}
                  {customSpanHours > 12.0 && (
                    <p className="text-small text-danger-fg flex items-center gap-1 font-medium">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      Shift span cannot exceed 12 hours.
                    </p>
                  )}
                </div>
              )}

              {/* Comparison Preview from /preview */}
              {previewData && previewData.items && previewData.items.length > 0 && (
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between text-label font-medium text-fg">
                    <span>Schedule comparison</span>
                    {isLoadingPreview && (
                      <span className="text-micro text-fg-muted">Updating…</span>
                    )}
                  </div>

                  {previewData.warning && (
                    <Callout variant="warning">{previewData.warning}</Callout>
                  )}
                  {previewData.same_day && (
                    <Callout variant="warning">
                      Same-day request needs approval before check-in. Wi-Fi and GPS rules apply until approved.
                    </Callout>
                  )}

                  <div className="rounded-lg border border-border bg-subtle/40 divide-y divide-border overflow-hidden">
                    {previewData.items.map((item) => (
                      <div key={item.date} className="p-2.5 flex items-center justify-between gap-3 text-xs">
                        <div>
                          <div className="font-semibold text-fg font-numeric flex items-center gap-1.5">
                            <span>{item.date}</span>
                            {item.is_rest_day && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] bg-accent-soft text-accent-text font-normal">
                                Rest day → Work
                              </span>
                            )}
                            {item.same_day && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] bg-amber-500/10 text-amber-600 dark:text-amber-400 font-normal">
                                Today
                              </span>
                            )}
                          </div>
                          <div className="text-micro text-fg-muted mt-0.5 font-numeric">
                            Current: {item.current_schedule.shift_name || (item.current_schedule.is_rest_day ? 'Rest day' : 'Standard')} {item.current_schedule.start ? `(${item.current_schedule.start} – ${item.current_schedule.end})` : ''} · {item.current_schedule.auto_wfh ? 'WFH' : 'Office'}
                          </div>
                          {item.conflict && (
                            <p className="text-micro text-danger-fg mt-0.5 font-medium">
                              Conflict: {item.conflict}
                            </p>
                          )}
                        </div>
                        <div className="text-right">
                          <div className="font-semibold text-accent font-numeric">
                            {item.requested.start} – {item.requested.end}
                          </div>
                          <div className="text-micro text-fg-muted mt-0.5">
                            {item.requested.location === 'wfh' ? 'WFH' : 'Office'} · {item.requested.expected_hours}h exp{item.requested.break_duration_minutes > 0 ? ` (${item.requested.break_duration_minutes}m break)` : ''}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Optional Reason */}
              <div>
                <label htmlFor="shiftChangeReason" className="block text-label font-medium text-fg mb-1">
                  Reason (optional)
                </label>
                <textarea
                  id="shiftChangeReason"
                  rows={2}
                  placeholder="Explain why you are requesting this shift or location change..."
                  value={shiftChangeReason}
                  onChange={(e) => setShiftChangeReason(e.target.value)}
                  className="w-full px-3 py-2 rounded-md bg-surface border border-border-strong text-fg placeholder:text-fg-faint text-body focus-visible:focus-ring"
                />
              </div>

              {/* Footer cutoff notice */}
              <p className="text-micro text-fg-muted leading-relaxed">
                Requests for tomorrow must be submitted before 23:00 PKT. Same-day requests are provisional until reviewed by your team lead or HR.
              </p>
            </div>
          )}

        </FormDialogBody>
        <FormFooter
          errorCount={Object.keys(fieldErrors).length}
          onFocusFirst={() => formRef.current && focusFirstError(formRef.current)}
          serverError={serverError}
        >
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={isSubmitting}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={isSubmitting}
            disabled={isSubmitting || Boolean(conflictingRegularization)}
          >
            {isEditing ? 'Save changes' : 'Send request'}
          </Button>
        </FormFooter>
      </form>
    </FormDialog>
  );
};
