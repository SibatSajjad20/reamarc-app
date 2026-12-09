import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableWithoutFeedback,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { api } from '../../src/lib/api';
import { peekModuleCache, setModuleCache } from '../../src/lib/moduleCache';
import { isAdmin as roleIsAdmin, canReviewTeamLeaveRequests, isAttendanceTracked } from '../../src/lib/roles';
import { useAuth } from '../../src/context/AuthContext';
import { MenuButton } from '../../src/components/MenuButton';
import { type ThemeTokens, useTheme, useThemedStyles } from '../../src/theme';
import { DateField, TimeField } from '../../src/ui/DateTimeField';
import { KeyboardAwareScrollView } from '../../src/ui/KeyboardAware';
import { StatusBadge } from '../../src/ui/StatusBadge';
import { TaskListSkeleton } from '../../src/ui/Skeleton';
import { formatDisplayDate, formatHours } from '../../src/ui/format';

type RequestType = 'leave' | 'wfh' | 'short_leave' | 'regularization';
type LeaveCategory = 'annual' | 'sick';
type CorrectionTarget = 'both' | 'time_in' | 'time_out';
type ScreenMode = 'apply' | 'mine' | 'review';

const MINE_CACHE = 'requests:mine';
const PENDING_CACHE = 'requests:pending';

type LeaveBalance = {
  year: number;
  annual_remaining: number;
  sick_remaining: number;
  annual_entitled?: number;
  sick_entitled?: number;
};

type LeadApprovalRecord = {
  lead_id: string;
  lead_name: string;
  departments?: string[];
  status: 'pending' | 'approved' | 'rejected' | string;
  decided_at?: string | null;
  comments?: string | null;
};

type AttendanceRequest = {
  id: string;
  user_id: string;
  user_name?: string;
  user_role?: string;
  department?: string;
  applicant_departments?: string[] | null;
  request_type?: string;
  leave_type?: string;
  leave_category?: string;
  start_date: string;
  end_date: string;
  reason: string;
  status: string;
  approval_stage?: 'team_lead' | 'hr' | 'completed' | string | null;
  required_lead_ids?: string[] | null;
  approved_lead_ids?: string[] | null;
  lead_approvals?: LeadApprovalRecord[] | null;
  lead_approval_completed_at?: string | null;
  rejected_at_stage?: string | null;
  short_leave_hours?: number;
  short_leave_duration_hours?: number;
  short_leave_start_time?: string;
  short_leave_end_time?: string;
  correction_target?: CorrectionTarget;
  regularization_check_in?: string;
  regularization_check_out?: string;
  regularization_punch_in?: string;
  regularization_punch_out?: string;
  original_check_in?: string;
  original_check_out?: string;
  original_punch_in?: string;
  original_punch_out?: string;
  shift_end?: string;
  check_out?: string;
  overtime_minutes?: number;
  reviewer_name?: string;
  review_comments?: string;
  rejection_reason?: string;
  clarification_prompt?: string;
  clarification_response?: string;
  clarification_requested_at?: string;
  clarification_submitted_at?: string;
  created_at?: string;
  updated_at?: string;
  has_appealed?: boolean;
  appeal_reason?: string;
  appealed_at?: string;
  status_history?: {
    from_status: string;
    to_status: string;
    changed_by_name: string;
    changed_by_role?: string;
    changed_at?: string;
    reason?: string;
  }[];
};

const REVIEW_ROLES = new Set(['hr', 'admin', 'operations']);
const STAFF_ROLES = new Set(['team_member', 'member', 'team_lead']);

function getApprovalStage(req: AttendanceRequest): 'team_lead' | 'hr' | 'completed' {
  const raw = String(req.approval_stage || '').trim().toLowerCase();
  if (raw === 'team_lead' || raw === 'hr' || raw === 'completed') return raw;
  const st = String(req.status || 'pending').trim().toLowerCase();
  if (st === 'approved' || st === 'rejected' || st === 'cancelled') return 'completed';
  return 'hr';
}

function wasRejectedByTeamLead(req: AttendanceRequest): boolean {
  if (String(req.rejected_at_stage || '').trim().toLowerCase() === 'team_lead') return true;
  if (Array.isArray(req.lead_approvals) && !req.lead_approval_completed_at) {
    return req.lead_approvals.some((entry) => String(entry.status || '').toLowerCase() === 'rejected');
  }
  return false;
}

function getLeadApprovalSummary(req: AttendanceRequest) {
  if (Array.isArray(req.lead_approvals) && req.lead_approvals.length > 0) {
    const total = req.lead_approvals.length;
    const approved = req.lead_approvals.filter((a) => String(a.status || '').toLowerCase() === 'approved').length;
    const rejected = req.lead_approvals.filter((a) => String(a.status || '').toLowerCase() === 'rejected').length;
    return { total, approved, rejected, pending: Math.max(0, total - approved - rejected) };
  }
  const required = req.required_lead_ids || [];
  const approvedSet = new Set((req.approved_lead_ids || []).map(String));
  const approved = required.filter((id) => approvedSet.has(String(id))).length;
  return { total: required.length, approved, rejected: 0, pending: Math.max(0, required.length - approved) };
}

function formatLeadTimestamp(iso?: string | null): string {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Karachi',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(d);
  } catch {
    return '';
  }
}

function canMobileActorReviewRequest(
  actorId: string | undefined,
  actorRole: string,
  req: AttendanceRequest,
): boolean {
  if (actorId && req.user_id && String(actorId) === String(req.user_id)) return false;
  const role = actorRole.toLowerCase();
  const stage = getApprovalStage(req);

  if (role === 'team_lead' || role === 'lead') {
    if (stage !== 'team_lead') return false;
    if (req.status !== 'pending' && req.status !== 'appealed') return false;
    const reqIds = (req.required_lead_ids || []).map(String);
    if (!actorId || !reqIds.includes(String(actorId))) return false;
    const approvedIds = new Set((req.approved_lead_ids || []).map(String));
    return !approvedIds.has(String(actorId));
  }

  // HR, Operations, Admin cannot act or override during Team Lead stage or Team-Lead-rejected requests
  if (stage === 'team_lead' || wasRejectedByTeamLead(req)) return false;

  const applicantRole = String(req.user_role || 'team_member').toLowerCase();
  if (role === 'admin' || role === 'super_admin') return true;
  if (role === 'hr' || role === 'operations') return STAFF_ROLES.has(applicantRole);
  return false;
}

function canMobileActorEditDecision(
  actorId: string | undefined,
  actorRole: string,
  req: AttendanceRequest,
): boolean {
  const role = actorRole.toLowerCase();
  if (role === 'team_lead' || role === 'lead') return false;
  if (getApprovalStage(req) === 'team_lead' || wasRejectedByTeamLead(req)) return false;
  return canMobileActorReviewRequest(actorId, role, req);
}

function isClarifiedPending(req: AttendanceRequest): boolean {
  return req.status === 'pending' && Boolean(req.clarification_response?.trim());
}

function requestReasonPreview(req: AttendanceRequest): string {
  if (isClarifiedPending(req) && req.clarification_response) {
    return req.clarification_response.trim();
  }
  return req.reason || '';
}

function requestActivityAt(req: AttendanceRequest): string {
  return req.clarification_submitted_at || req.updated_at || req.created_at || '';
}

const TYPE_CHIPS: { id: RequestType; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { id: 'leave', label: 'Full Leave', icon: 'sunny-outline' },
  { id: 'wfh', label: 'Work From Home', icon: 'home-outline' },
  { id: 'short_leave', label: 'Short Leave', icon: 'timer-outline' },
  { id: 'regularization', label: 'Correction', icon: 'create-outline' },
];

const SHORT_LEAVE_DURATIONS = [1, 1.5, 2, 2.5, 3, 4] as const;

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getCurrentTimePkt() {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date());
}

function parseTimeToMinutes(hhmm?: string | null): number | null {
  if (!hhmm) return null;
  const match = /^([01]?\d|2[0-3]):([0-5]\d)/.exec(String(hhmm).trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function minutesToHhmm(total: number) {
  const mins = ((Math.round(total) % (24 * 60)) + 24 * 60) % (24 * 60);
  return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
}

function inclusiveDayCount(start: string, end: string) {
  const a = new Date(`${start}T00:00:00`);
  const b = new Date(`${(end || start)}T00:00:00`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 1;
  const diff = Math.round((b.getTime() - a.getTime()) / 86400000);
  return Math.max(1, diff + 1);
}

function typeLabel(r: AttendanceRequest) {
  const lt = String(r.leave_type || r.leave_category || '').toLowerCase();
  if (r.request_type === 'leave' || ['annual', 'sick', 'casual', 'unpaid'].includes(lt)) {
    if (lt === 'sick') return 'Sick Leave';
    if (lt === 'annual' || lt === 'casual') return 'Annual Leave';
    if (lt === 'unpaid') return 'Unpaid Leave';
    return 'Full Leave';
  }
  const found = TYPE_CHIPS.find((t) => t.id === r.request_type || t.id === r.leave_type);
  if (found) return found.label;
  if (r.leave_type === 'missed_punch_regularization' || r.request_type === 'regularization') {
    return 'Correction';
  }
  if (r.leave_type === 'overtime' || r.request_type === 'overtime') {
    return 'Overtime';
  }
  return (r.request_type || r.leave_type || 'Request').replace(/_/g, ' ');
}

function formatShortLeaveLine(r: AttendanceRequest) {
  const hours = Number(r.short_leave_hours ?? r.short_leave_duration_hours) || 0;
  const start = r.short_leave_start_time || '—';
  const end = r.short_leave_end_time;
  if (end) return `${start} → ${end} (${formatHours(hours)})`;
  return `${formatHours(hours)} starting at ${start}`;
}

function formatCorrectionLine(r: AttendanceRequest): string {
  const origIn = (r.original_punch_in || r.original_check_in || '').substring(0, 5) || 'None';
  const origOut = (r.original_punch_out || r.original_check_out || '').substring(0, 5) || 'None';
  const nextIn = (r.regularization_punch_in || r.regularization_check_in || '').substring(0, 5) || '—';
  const nextOut = (r.regularization_punch_out || r.regularization_check_out || '').substring(0, 5) || '—';

  if (r.correction_target === 'time_in') {
    return `Time In: ${origIn} → ${nextIn}`;
  }
  if (r.correction_target === 'time_out') {
    return `Time Out: ${origOut} → ${nextOut}`;
  }
  return `In: ${origIn} → ${nextIn} · Out: ${origOut} → ${nextOut}`;
}

function formatOvertimeLine(r: AttendanceRequest): string {
  const mins = typeof r.overtime_minutes === 'number' ? r.overtime_minutes : 0;
  let durationStr = '';
  if (mins > 0) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    durationStr = h > 0 ? (m > 0 ? `+${h}h ${m}m Overtime` : `+${h}h Overtime`) : `+${m}m Overtime`;
  }
  const span = r.shift_end && r.check_out ? `${r.shift_end} → ${r.check_out}` : '';
  if (durationStr && span) {
    return `${durationStr} (${span})`;
  }
  return durationStr || (span ? `Overtime: ${span}` : 'Overtime Claim');
}

export default function RequestsScreen() {
  const { user } = useAuth();
  const userRole = String(user?.role || '').toLowerCase();
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  const params = useLocalSearchParams<{ form?: string }>();
  const canReview = canReviewTeamLeaveRequests(user);
  const isAdmin = roleIsAdmin(userRole);
  const isTeamLead = userRole === 'team_lead' || userRole === 'lead';
  const canAskInfo = !isTeamLead && (isAdmin || userRole === 'hr' || userRole === 'operations');

  const [mode, setMode] = useState<ScreenMode>(canReview ? 'review' : 'apply');
  const [tab, setTab] = useState<RequestType>('leave');
  const [leaveCategory, setLeaveCategory] = useState<LeaveCategory>('annual');
  const [isLeavingEarly, setIsLeavingEarly] = useState(true);
  const [leaveBalance, setLeaveBalance] = useState<LeaveBalance | null>(null);
  const [shiftEndTime, setShiftEndTime] = useState('18:30');
  const [correctionTarget, setCorrectionTarget] = useState<CorrectionTarget>('both');
  const [reasonOpen, setReasonOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [initialLoading, setInitialLoading] = useState(() => !peekModuleCache<AttendanceRequest[]>(MINE_CACHE));
  const [start, setStart] = useState(todayIso());
  const [end, setEnd] = useState(todayIso());
  const [shortLeaveDuration, setShortLeaveDuration] = useState(2);
  const [startTime, setStartTime] = useState(getCurrentTimePkt());
  const [corrIn, setCorrIn] = useState('09:30');
  const [corrOut, setCorrOut] = useState('18:30');
  const [busy, setBusy] = useState(false);
  const [actingId, setActingId] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [mine, setMine] = useState<AttendanceRequest[]>(
    () => peekModuleCache<AttendanceRequest[]>(MINE_CACHE) || [],
  );
  const [pending, setPending] = useState<AttendanceRequest[]>(
    () => peekModuleCache<AttendanceRequest[]>(PENDING_CACHE) || [],
  );
  const [filter, setFilter] = useState('all');

  // Expanded Cards Map
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});

  // Review Action Modal State
  const [reviewModalOpen, setReviewModalOpen] = useState(false);
  const [selectedReviewReq, setSelectedReviewReq] = useState<AttendanceRequest | null>(null);
  const [reviewAction, setReviewAction] = useState<'approved' | 'rejected' | 'needs_info'>('approved');
  const [reviewPromptText, setReviewPromptText] = useState('');

  // Clarify Response Modal State (for employee)
  const [clarifyModalOpen, setClarifyModalOpen] = useState(false);
  const [selectedClarifyReq, setSelectedClarifyReq] = useState<AttendanceRequest | null>(null);
  const [clarifyResponseText, setClarifyResponseText] = useState('');

  // Appeal Modal State (for employee)
  const [appealModalOpen, setAppealModalOpen] = useState(false);
  const [selectedAppealReq, setSelectedAppealReq] = useState<AttendanceRequest | null>(null);
  const [appealReasonText, setAppealReasonText] = useState('');

  // Edit Status Modal State (for reviewer on resolved requests)
  const [editStatusModalOpen, setEditStatusModalOpen] = useState(false);
  const [selectedEditReq, setSelectedEditReq] = useState<AttendanceRequest | null>(null);
  const [editNewStatus, setEditNewStatus] = useState<'approved' | 'rejected' | 'cancelled'>('approved');
  const [editReasonText, setEditReasonText] = useState('');

  const toggleExpand = (id: string) => {
    setExpandedCards((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  useFocusEffect(
    useCallback(() => {
      if (params.form === 'regularization' && isAttendanceTracked(user)) {
        setMode('apply');
        setTab('regularization');
      }
    }, [params.form, user]),
  );

  useEffect(() => {
    if (tab === 'regularization' && !isAttendanceTracked(user)) {
      setTab('leave');
    }
  }, [tab, user]);

  const loadMine = useCallback(async (force = true) => {
    if (!force) {
      const cached = peekModuleCache<AttendanceRequest[]>(MINE_CACHE);
      if (cached) {
        setMine(cached);
        return;
      }
    }
    try {
      const list = await api<AttendanceRequest[]>('/leaves/my-requests');
      const next = list || [];
      setModuleCache(MINE_CACHE, next);
      setMine(next);
    } catch {
      /* ignore */
    }
  }, []);

  const loadFormMeta = useCallback(async () => {
    try {
      const [balance, today] = await Promise.all([
        api<LeaveBalance>('/leaves/balances/me').catch(() => null),
        api<{ shift?: { end_time?: string } }>('/attendance/today').catch(() => null),
      ]);
      if (balance) setLeaveBalance(balance);
      const endHhmm = today?.shift?.end_time?.substring(0, 5);
      if (endHhmm) setShiftEndTime(endHhmm);
    } catch {
      /* ignore */
    }
  }, []);

  const loadPending = useCallback(async (force = true) => {
    if (!canReview) {
      setPending([]);
      return;
    }
    if (!force) {
      const cached = peekModuleCache<AttendanceRequest[]>(PENDING_CACHE);
      if (cached) {
        setPending(cached);
        return;
      }
    }
    try {
      const endpoint = isTeamLead
        ? '/leaves/requests?scope=team'
        : isAdmin
        ? '/leaves/requests'
        : '/leaves/pending';
      const list = await api<AttendanceRequest[]>(endpoint);
      const next = (list || []).filter((r) => r.user_id !== user?.id);
      setModuleCache(PENDING_CACHE, next);
      setPending(next);
    } catch (err: any) {
      setMessage(err?.message || 'Could not load pending requests');
    }
  }, [canReview, isTeamLead, isAdmin, user?.id]);

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      (async () => {
        try {
          await Promise.all([loadMine(false), loadPending(false), loadFormMeta()]);
        } finally {
          if (alive) setInitialLoading(false);
        }
      })();
      return () => {
        alive = false;
      };
    }, [loadMine, loadPending, loadFormMeta]),
  );

  const departureMinutes = parseTimeToMinutes(startTime);
  const shiftEndMinutes = parseTimeToMinutes(shiftEndTime) ?? 18 * 60 + 30;
  const earlyDepartureDiffMinutes =
    departureMinutes !== null ? Math.max(0, shiftEndMinutes - departureMinutes) : 0;
  const autoCalculatedHours = Math.round((earlyDepartureDiffMinutes / 60) * 100) / 100;
  const midShiftReturnTime = minutesToHhmm(
    (departureMinutes ?? 14 * 60) + Math.round(Number(shortLeaveDuration) * 60),
  );
  const finalShortLeaveHours = isLeavingEarly ? autoCalculatedHours : Number(shortLeaveDuration);
  const finalShortLeaveEndTime = isLeavingEarly ? shiftEndTime : midShiftReturnTime;
  const leaveDayCount = inclusiveDayCount(start, end);

  const openReviewModal = (req: AttendanceRequest, action: 'approved' | 'rejected' | 'needs_info') => {
    setSelectedReviewReq(req);
    setReviewAction(action);
    setReviewPromptText('');
    setReviewModalOpen(true);
  };

  const submitReviewModal = async () => {
    if (!selectedReviewReq) return;
    if (reviewAction !== 'approved' && !reviewPromptText.trim()) {
      setMessage(reviewAction === 'rejected' ? 'Rejection reason is required.' : 'Clarification prompt is required.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      await api(`/leaves/requests/${selectedReviewReq.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: reviewAction,
          review_comments: reviewAction === 'approved' ? reviewPromptText.trim() || undefined : undefined,
          rejection_reason: reviewAction === 'rejected' ? reviewPromptText.trim() : undefined,
          clarification_prompt: reviewAction === 'needs_info' ? reviewPromptText.trim() : undefined,
        }),
      });
      setReviewModalOpen(false);
      setSelectedReviewReq(null);
      setMessage(
        reviewAction === 'approved'
          ? 'Approved.'
          : reviewAction === 'needs_info'
          ? 'Clarification requested from employee.'
          : 'Rejected.'
      );
      await loadPending();
      await loadMine();
    } catch (err: any) {
      setMessage(err?.message || 'Could not process review');
    } finally {
      setBusy(false);
    }
  };

  const submitClarifyModal = async () => {
    if (!selectedClarifyReq || !clarifyResponseText.trim()) return;
    setBusy(true);
    setMessage('');
    try {
      await api(`/leaves/requests/${selectedClarifyReq.id}/clarify`, {
        method: 'POST',
        body: JSON.stringify({
          clarification_response: clarifyResponseText.trim(),
        }),
      });
      setClarifyModalOpen(false);
      setSelectedClarifyReq(null);
      setMessage('Clarification submitted for review.');
      await loadMine();
      await loadPending();
    } catch (err: any) {
      setMessage(err?.message || 'Could not submit clarification');
    } finally {
      setBusy(false);
    }
  };

  const submitAppealModal = async () => {
    if (!selectedAppealReq || !appealReasonText.trim()) return;
    setBusy(true);
    setMessage('');
    try {
      await api(`/leaves/requests/${selectedAppealReq.id}/appeal`, {
        method: 'POST',
        body: JSON.stringify({
          appeal_reason: appealReasonText.trim(),
        }),
      });
      setAppealModalOpen(false);
      setSelectedAppealReq(null);
      setMessage('Appeal submitted. Request reopened for review.');
      await loadMine();
      await loadPending();
    } catch (err: any) {
      setMessage(err?.message || 'Could not submit appeal');
    } finally {
      setBusy(false);
    }
  };

  const submitEditStatusModal = async () => {
    if (!selectedEditReq || !editReasonText.trim()) return;
    setBusy(true);
    setMessage('');
    try {
      await api(`/leaves/requests/${selectedEditReq.id}/edit-status`, {
        method: 'POST',
        body: JSON.stringify({
          new_status: editNewStatus,
          reason: editReasonText.trim(),
        }),
      });
      setEditStatusModalOpen(false);
      setSelectedEditReq(null);
      setMessage(`Status updated to ${editNewStatus}. Timesheet synced.`);
      await loadMine();
      await loadPending();
    } catch (err: any) {
      setMessage(err?.message || 'Could not update status');
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    setMessage('');
    if (!reason.trim()) {
      return;
    }
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        request_type: tab,
        leave_type:
          tab === 'leave'
            ? leaveCategory
            : tab === 'regularization'
            ? 'missed_punch_regularization'
            : tab,
        start_date: start,
        end_date: tab === 'leave' || tab === 'wfh' ? end : start,
        reason: reason.trim(),
      };
      if (tab === 'leave') payload.leave_category = leaveCategory;
      if (tab === 'short_leave') {
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) {
          setMessage('Departure time must be HH:MM (24-hour).');
          setBusy(false);
          return;
        }
        if (finalShortLeaveHours < 0.5) {
          setMessage(
            isLeavingEarly
              ? `Departure time must be at least 30 minutes before shift end (${shiftEndTime}).`
              : 'Short leave duration must be at least 30 minutes (0.5h).',
          );
          setBusy(false);
          return;
        }
        if (finalShortLeaveHours > 4) {
          setMessage('Short leave cannot exceed 4 hours. Please apply for Full Leave.');
          setBusy(false);
          return;
        }
        payload.short_leave_hours = finalShortLeaveHours;
        payload.short_leave_duration_hours = finalShortLeaveHours;
        payload.short_leave_start_time = startTime;
        payload.short_leave_end_time = finalShortLeaveEndTime;
      }
      if (tab === 'regularization') {
        payload.regularization_date = start;
        payload.correction_target = correctionTarget;
        if (correctionTarget === 'time_in' || correctionTarget === 'both') {
          payload.regularization_check_in = corrIn;
          payload.regularization_punch_in = corrIn;
        }
        if (correctionTarget === 'time_out' || correctionTarget === 'both') {
          payload.regularization_check_out = corrOut;
          payload.regularization_punch_out = corrOut;
        }
      }
      await api('/leaves/requests', { method: 'POST', body: JSON.stringify(payload) });
      setReason('');
      setReasonOpen(false);
      setMessage('Request submitted successfully.');
      setMode('mine');
      await Promise.all([loadMine(), loadPending(), loadFormMeta()]);
    } catch (err: any) {
      setMessage(err.message || 'Could not submit request');
    } finally {
      setBusy(false);
    }
  };

  const openReasonModal = () => {
    setMessage('');
    if (tab === 'short_leave') {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) {
        setMessage('Departure time must be HH:MM (24-hour).');
        return;
      }
      if (finalShortLeaveHours < 0.5) {
        setMessage(
          isLeavingEarly
            ? `Departure time must be at least 30 minutes before shift end (${shiftEndTime}).`
            : 'Short leave duration must be at least 30 minutes (0.5h).',
        );
        return;
      }
      if (finalShortLeaveHours > 4) {
        setMessage('Short leave cannot exceed 4 hours. Please apply for Full Leave.');
        return;
      }
    }
    if (tab === 'leave' && leaveCategory === 'sick' && leaveBalance && leaveBalance.sick_remaining < leaveDayCount) {
      setMessage(
        `Not enough sick leave remaining (${leaveBalance.sick_remaining} left, ${leaveDayCount} day(s) requested).`,
      );
      return;
    }
    setReasonOpen(true);
  };

  const actionablePendingCount = useMemo(() => {
    if (isTeamLead) {
      return pending.filter((r) => canMobileActorReviewRequest(user?.id, userRole, r)).length;
    }
    return pending.filter((r) => r.status === 'pending' || r.status === 'appealed').length;
  }, [pending, isTeamLead, user?.id, userRole]);

  const filteredPending = useMemo(() => {
    let list: AttendanceRequest[];
    if (filter === 'all') list = pending;
    else if (filter === 'pending') list = pending.filter((r) => r.status === 'pending');
    else if (filter === 'appealed') list = pending.filter((r) => r.status === 'appealed');
    else if (filter === 'needs_info') list = pending.filter((r) => r.status === 'needs_info');
    else if (filter === 'rejected') list = pending.filter((r) => r.status === 'rejected');
    else if (filter === 'leave') {
      list = pending.filter(
        (r) =>
          r.request_type === 'leave' ||
          r.leave_type === 'leave' ||
          r.leave_type === 'casual' ||
          r.leave_type === 'annual' ||
          r.leave_type === 'sick' ||
          r.leave_type === 'unpaid',
      );
    } else if (filter === 'wfh') {
      list = pending.filter((r) => r.request_type === 'wfh' || r.leave_type === 'wfh');
    } else if (filter === 'short_leave') {
      list = pending.filter((r) => r.request_type === 'short_leave' || r.leave_type === 'short_leave');
    } else if (filter === 'correction') {
      list = pending.filter(
        (r) => r.request_type === 'regularization' || r.leave_type === 'missed_punch_regularization',
      );
    } else if (filter === 'overtime') {
      list = pending.filter((r) => r.request_type === 'overtime' || r.leave_type === 'overtime');
    } else {
      list = pending;
    }

    return [...list].sort((a, b) => requestActivityAt(b).localeCompare(requestActivityAt(a)));
  }, [pending, filter]);

  if (initialLoading) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: theme.bg }]}>
        <TaskListSkeleton rows={7} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.bg }]}>
      <KeyboardAvoidingView
        behavior="padding"
        keyboardVerticalOffset={Platform.OS === 'ios' ? 88 : 0}
        style={{ flex: 1 }}
      >
        <KeyboardAwareScrollView
          contentContainerStyle={styles.scroll}
          showsVerticalScrollIndicator={false}
        >
          {/* Header Row: Title & Action Pill */}
          <View style={styles.headerRow}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 }}>
              <MenuButton />
              <Text style={styles.title} numberOfLines={1} adjustsFontSizeToFit>
                {isAdmin ? 'Team Approvals' : 'Requests'}
              </Text>
            </View>
            {isAdmin ? (
              <View style={styles.adminPendingBadge}>
                <Text style={styles.adminPendingBadgeText}>{actionablePendingCount} Pending</Text>
              </View>
            ) : canReview ? (
              <Pressable
                onPress={() => setMode('mine')}
                style={[styles.myRequestsPill, mode === 'mine' && styles.myRequestsPillActive]}
              >
                <Ionicons
                  name="document-text-outline"
                  size={14}
                  color={mode === 'mine' ? theme.onPrimary : theme.primary}
                />
                <Text style={[styles.myRequestsPillText, mode === 'mine' && { color: theme.onPrimary }]}>
                  My Requests ({mine.length})
                </Text>
              </Pressable>
            ) : null}
          </View>

          {/* Top Navigation Tabs (For HR / Operations & Employees only, hidden for Admin) */}
          {!isAdmin && (
            <View style={styles.modeRow}>
              {canReview ? (
                <>
                  <Pressable
                    onPress={() => setMode('review')}
                    style={[styles.modeChip, mode === 'review' && styles.modeOn]}
                  >
                    <Ionicons
                      name="shield-checkmark-outline"
                      size={15}
                      color={mode === 'review' ? theme.onPrimary : theme.slate}
                    />
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      style={[styles.modeText, mode === 'review' && { color: theme.onPrimary }]}
                    >
                      To Review ({actionablePendingCount})
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setMode('apply')}
                    style={[styles.modeChip, mode === 'apply' && styles.modeOn]}
                  >
                    <Ionicons
                      name="add-circle-outline"
                      size={15}
                      color={mode === 'apply' ? theme.onPrimary : theme.slate}
                    />
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      style={[styles.modeText, mode === 'apply' && { color: theme.onPrimary }]}
                    >
                      Apply Request
                    </Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Pressable
                    onPress={() => setMode('apply')}
                    style={[styles.modeChip, mode === 'apply' && styles.modeOn]}
                  >
                    <Ionicons
                      name="add-circle-outline"
                      size={15}
                      color={mode === 'apply' ? theme.onPrimary : theme.slate}
                    />
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      style={[styles.modeText, mode === 'apply' && { color: theme.onPrimary }]}
                    >
                      Apply Request
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setMode('mine')}
                    style={[styles.modeChip, mode === 'mine' && styles.modeOn]}
                  >
                    <Ionicons
                      name="document-text-outline"
                      size={15}
                      color={mode === 'mine' ? theme.onPrimary : theme.slate}
                    />
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      style={[styles.modeText, mode === 'mine' && { color: theme.onPrimary }]}
                    >
                      My Requests ({mine.length})
                    </Text>
                  </Pressable>
                </>
              )}
            </View>
          )}

          {/* MODE: TO REVIEW (HR / ADMIN / OPERATIONS) */}
          {(isAdmin || (mode === 'review' && canReview)) ? (
            <>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterChipRow}>
                {[
                  { id: 'all', label: `All (${pending.length})` },
                  { id: 'pending', label: 'Pending' },
                  { id: 'appealed', label: 'Appealed' },
                  { id: 'rejected', label: 'Rejected' },
                  { id: 'needs_info', label: 'Needs Info' },
                  { id: 'leave', label: 'Leaves' },
                  { id: 'wfh', label: 'WFH' },
                  { id: 'short_leave', label: 'Short Leave' },
                  { id: 'correction', label: 'Corrections' },
                  { id: 'overtime', label: 'Overtime' },
                ].map((c) => (
                  <Pressable
                    key={c.id}
                    onPress={() => {
                      if (filter === c.id) return;
                      setFilter(c.id);
                    }}
                    style={[styles.filterChip, filter === c.id && styles.filterChipActive]}
                  >
                    <Text style={[styles.filterChipText, filter === c.id && styles.filterChipTextActive]}>
                      {c.label}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>

              <Text style={styles.section}>{isAdmin ? 'Pending Approval Queue' : 'Team Requests Review'}</Text>
              {filteredPending.length === 0 ? (
                <EmptyState
                  icon="checkmark-done-outline"
                  title="All caught up"
                  body={isAdmin ? "There are no requests matching this filter." : "When team members submit requests, they will appear here."}
                />
              ) : (
                filteredPending.map((r: AttendanceRequest) => {
                  const isExpanded = Boolean(expandedCards[r.id]);
                  const isPendingOrAppealed = r.status === 'pending' || r.status === 'appealed';
                  const isResolved = r.status === 'approved' || r.status === 'rejected' || r.status === 'cancelled';

                  const stage = getApprovalStage(r);
                  const leadSummary = getLeadApprovalSummary(r);
                  const leadApprovals = Array.isArray(r.lead_approvals) ? r.lead_approvals : [];
                  const rejectedAtLead = wasRejectedByTeamLead(r);
                  const canActOnThis = canMobileActorReviewRequest(user?.id, userRole, r);
                  const canEditOnThis = canMobileActorEditDecision(user?.id, userRole, r);
                  const alreadyApprovedByMe =
                    isTeamLead &&
                    Boolean(user?.id) &&
                    (r.approved_lead_ids || []).map(String).includes(String(user?.id));

                  return (
                    <View key={r.id} style={styles.card}>
                      {/* Card Header */}
                      <View style={styles.cardHead}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.cardTitle}>{r.user_name || r.user_id}</Text>
                          <Text style={styles.muted}>
                            {r.department ? `${r.department} · ` : ''}
                            <Text style={{ textTransform: 'capitalize' }}>{r.user_role || 'Staff'}</Text>
                          </Text>
                          <Text style={[styles.muted, { fontSize: 11 }]}>
                            {typeLabel(r)} · {formatDisplayDate(r.start_date)}
                            {r.end_date && r.end_date !== r.start_date ? ` → ${formatDisplayDate(r.end_date)}` : ''}
                          </Text>
                        </View>
                        <StatusBadge status={r.status} clarified={isClarifiedPending(r)} />
                      </View>

                      {/* Detail Chips for Special Types */}
                      {(r.request_type === 'regularization' || r.leave_type === 'missed_punch_regularization') && (
                        <View style={styles.detailBox}>
                          <Text style={styles.detailBoxText}>{formatCorrectionLine(r)}</Text>
                        </View>
                      )}

                      {(r.request_type === 'overtime' || r.leave_type === 'overtime') && (
                        <View style={styles.detailBox}>
                          <Ionicons name="time-outline" size={13} color={theme.emerald} />
                          <Text style={[styles.detailBoxText, { color: theme.emerald, fontWeight: '700' }]}>
                            {formatOvertimeLine(r)}
                          </Text>
                        </View>
                      )}

                      {(r.request_type === 'short_leave' || r.leave_type === 'short_leave') && (
                        <View style={styles.detailBox}>
                          <Text style={styles.detailBoxText}>{formatShortLeaveLine(r)}</Text>
                        </View>
                      )}

                      {/* Reason text */}
                      <View style={styles.reasonContainer}>
                        <Text style={styles.reasonLabel}>Reason / Work Details:</Text>
                        <Text
                          style={styles.body}
                          numberOfLines={isExpanded ? undefined : 3}
                        >
                          {requestReasonPreview(r)}
                        </Text>
                        {requestReasonPreview(r).length > 90 && (
                          <Pressable onPress={() => toggleExpand(r.id)} style={{ marginTop: 4 }}>
                            <Text style={styles.expandLink}>
                              {isExpanded ? 'Show less ▲' : 'Show full thread & details ▼'}
                            </Text>
                          </Pressable>
                        )}
                      </View>

                      {/* Clarification Box */}
                      {(r.clarification_prompt || r.clarification_response) && (
                        <View style={styles.clarifyBox}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 2 }}>
                            <Ionicons name="help-circle-outline" size={14} color={theme.info} />
                            <Text style={styles.clarifyBoxTitle}>Clarification Conversation</Text>
                          </View>
                          {r.clarification_prompt && (
                            <Text style={styles.clarifyPromptText}>
                              <Text style={{ fontWeight: '700' }}>Reviewer asked:</Text> "{r.clarification_prompt}"
                            </Text>
                          )}
                          {r.clarification_response && (
                            <Text style={styles.clarifyResponseText}>
                              <Text style={{ fontWeight: '700', color: theme.emerald }}>Employee replied:</Text> "{r.clarification_response}"
                            </Text>
                          )}
                        </View>
                      )}

                      {/* Appeal Box */}
                      {(r.appeal_reason || r.has_appealed) && (
                        <View style={styles.appealBox}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 2 }}>
                            <Ionicons name="arrow-undo-outline" size={14} color={theme.violet} />
                            <Text style={styles.appealBoxTitle}>Appeal Submitted</Text>
                          </View>
                          {r.rejection_reason && (
                            <Text style={styles.appealSubText}>
                              <Text style={{ fontWeight: '700', color: theme.rose }}>Original Rejection:</Text> "{r.rejection_reason}"
                            </Text>
                          )}
                          {r.appeal_reason && (
                            <Text style={styles.appealSubText}>
                              <Text style={{ fontWeight: '700', color: theme.violet }}>Appeal Rationale:</Text> "{r.appeal_reason}"
                            </Text>
                          )}
                        </View>
                      )}

                      {/* Rejection / Reviewer note */}
                      {!!r.review_comments && !r.clarification_prompt && (
                        <View style={styles.reviewCommentBox}>
                          <Text style={styles.reviewCommentText}>
                            Note: "{r.review_comments}"
                          </Text>
                        </View>
                      )}

                      {/* Team Lead Multi-Stage Tracker */}
                      {leadApprovals.length > 0 && (
                        <View style={styles.leadTrackerBox}>
                          <View style={styles.leadTrackerHeader}>
                            <Text style={styles.leadTrackerTitle}>Team Lead Approvals</Text>
                            <Text style={styles.leadTrackerCount}>
                              {rejectedAtLead
                                ? `Rejected (${leadSummary.approved}/${leadSummary.total} approved)`
                                : stage === 'hr' || stage === 'completed'
                                ? `All ${leadSummary.total} approved`
                                : `${leadSummary.approved}/${leadSummary.total} approved · ${leadSummary.pending} pending`}
                            </Text>
                          </View>
                          {isAdmin && stage === 'team_lead' && isPendingOrAppealed && (
                            <Text style={styles.leadReadOnlyBanner}>
                              Read-only for Admin while awaiting Team Lead approvals (cannot override).
                            </Text>
                          )}
                          {alreadyApprovedByMe && stage === 'team_lead' && isPendingOrAppealed && (
                            <Text style={styles.leadReadOnlyBanner}>
                              You approved · Waiting on {leadSummary.pending} other Team Lead(s).
                            </Text>
                          )}
                          {leadApprovals.map((entry) => {
                            const st = String(entry.status || 'pending').toLowerCase();
                            const ts = formatLeadTimestamp(entry.decided_at);
                            return (
                              <View key={entry.lead_id} style={styles.leadRow}>
                                <View style={{ flex: 1 }}>
                                  <Text style={styles.leadName}>
                                    {entry.lead_name}
                                    {entry.departments && entry.departments.length > 0
                                      ? ` (${entry.departments.join(', ')})`
                                      : ''}
                                  </Text>
                                  {!!ts && (
                                    <Text style={styles.leadMeta}>
                                      {st === 'rejected' ? 'Rejected' : 'Approved'} · {ts}
                                    </Text>
                                  )}
                                  {!!entry.comments && (
                                    <Text style={styles.leadComment}>
                                      {st === 'rejected' ? `Reason: "${entry.comments}"` : `Note: "${entry.comments}"`}
                                    </Text>
                                  )}
                                </View>
                                <Text
                                  style={[
                                    styles.leadStatusPill,
                                    st === 'approved'
                                      ? styles.leadStatusApproved
                                      : st === 'rejected'
                                      ? styles.leadStatusRejected
                                      : styles.leadStatusPending,
                                  ]}
                                >
                                  {st === 'approved' ? 'Approved' : st === 'rejected' ? 'Rejected' : 'Pending'}
                                </Text>
                              </View>
                            );
                          })}
                        </View>
                      )}

                      {/* Expandable Status History Audit */}
                      {(isExpanded || (isAdmin && leadApprovals.length > 0)) && r.status_history && r.status_history.length > 0 && (
                        <View style={styles.historyBox}>
                          <Text style={styles.historyBoxTitle}>Status Audit Log:</Text>
                          {r.status_history.map((h, idx) => (
                            <View key={idx} style={styles.historyItem}>
                              <Text style={styles.historyItemHead}>
                                {h.to_status === 'lead_approved'
                                  ? `Team Lead Approved by ${h.changed_by_name}`
                                  : h.to_status === 'forwarded_to_hr'
                                  ? `Forwarded to HR (${h.changed_by_name})`
                                  : `${h.from_status} → ${h.to_status} by ${h.changed_by_name}`}
                                {h.changed_at ? ` · ${formatLeadTimestamp(h.changed_at)}` : ''}
                              </Text>
                              {h.reason && <Text style={styles.historyItemReason}>"{h.reason}"</Text>}
                            </View>
                          ))}
                        </View>
                      )}

                      {/* Action Buttons for Reviewer */}
                      {canActOnThis && isPendingOrAppealed && (
                        <View style={styles.actions}>
                          <Pressable
                            style={[styles.actionBtn, styles.approve]}
                            onPress={() => openReviewModal(r, 'approved')}
                          >
                            <Text style={styles.actionText}>Approve</Text>
                          </Pressable>
                          {canAskInfo && (
                            <Pressable
                              style={[styles.actionBtn, styles.askInfo]}
                              onPress={() => openReviewModal(r, 'needs_info')}
                            >
                              <Text style={styles.actionText}>Ask Info</Text>
                            </Pressable>
                          )}
                          <Pressable
                            style={[styles.actionBtn, styles.reject]}
                            onPress={() => openReviewModal(r, 'rejected')}
                          >
                            <Text style={styles.actionText}>Reject</Text>
                          </Pressable>
                        </View>
                      )}

                      {/* Status Edit for Resolved Requests */}
                      {canEditOnThis && isResolved && (
                        <View style={{ marginTop: 10, flexDirection: 'row', justifyContent: 'flex-end' }}>
                          <Pressable
                            style={styles.editStatusBtn}
                            onPress={() => {
                              setSelectedEditReq(r);
                              setEditNewStatus(r.status === 'approved' ? 'rejected' : 'approved');
                              setEditReasonText('');
                              setEditStatusModalOpen(true);
                            }}
                          >
                            <Ionicons name="create-outline" size={13} color={theme.primary} />
                            <Text style={styles.editStatusBtnText}>Edit Decision / Undo</Text>
                          </Pressable>
                        </View>
                      )}
                    </View>
                  );
                })
              )}
              {!!message && <Text style={styles.msg}>{message}</Text>}
            </>
          ) : null}

          {/* MODE: APPLY FOR NEW REQUEST */}
          {mode === 'apply' ? (
            <>
              <Text style={styles.section}>Select Request Type</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                {TYPE_CHIPS.filter((t) => t.id !== 'regularization' || isAttendanceTracked(user)).map((t) => (
                  <Pressable
                    key={t.id}
                    onPress={() => setTab(t.id)}
                    style={[styles.chip, tab === t.id && styles.chipOn]}
                  >
                    <Ionicons name={t.icon} size={15} color={tab === t.id ? theme.onPrimary : theme.primary} />
                    <Text style={[styles.chipText, tab === t.id && { color: theme.onPrimary }]}>{t.label}</Text>
                  </Pressable>
                ))}
              </ScrollView>

              {tab === 'leave' ? (
                <View style={styles.infoBanner}>
                  {leaveBalance ? (
                    <Text style={styles.infoBannerText}>
                      Remaining {leaveBalance.year}: <Text style={styles.infoBannerStrong}>{leaveBalance.annual_remaining}</Text> annual /{' '}
                      <Text style={styles.infoBannerStrong}>{leaveBalance.sick_remaining}</Text> sick
                    </Text>
                  ) : (
                    <Text style={styles.infoBannerText}>
                      Annual leave (14/year) or sick leave (8/year). Rest days & holidays are not deducted.
                    </Text>
                  )}
                  <Text style={styles.fieldLabel}>Leave Category</Text>
                  <View style={styles.targetRow}>
                    <Pressable
                      onPress={() => setLeaveCategory('annual')}
                      style={[styles.targetChip, leaveCategory === 'annual' && styles.targetChipOn]}
                    >
                      <Text style={[styles.targetText, leaveCategory === 'annual' && styles.targetTextOn]}>
                        Annual
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setLeaveCategory('sick')}
                      style={[styles.targetChip, leaveCategory === 'sick' && styles.targetChipOn]}
                    >
                      <Text style={[styles.targetText, leaveCategory === 'sick' && styles.targetTextOn]}>
                        Sick
                      </Text>
                    </Pressable>
                  </View>
                  {leaveCategory === 'annual' &&
                    leaveBalance &&
                    leaveBalance.annual_remaining < leaveDayCount && (
                      <View style={styles.quotaWarnBox}>
                        <Text style={styles.quotaWarnText}>
                          This request needs {leaveDayCount} day(s) and exceeds your remaining{' '}
                          {leaveBalance.annual_remaining} annual days. Balance can go negative and is settled at
                          year-end.
                        </Text>
                      </View>
                    )}
                </View>
              ) : null}

              {tab === 'short_leave' ? (
                <View style={styles.infoBanner}>
                  <Text style={styles.infoBannerText}>
                    Short leaves are approved for up to 4 hours. Hours not worked count as undertime. Every 8 hours of
                    undertime deducts 1 annual leave day.
                  </Text>
                  <View style={styles.modeToggleRow}>
                    <Pressable
                      onPress={() => setIsLeavingEarly(true)}
                      style={[styles.modeToggleChip, isLeavingEarly && styles.modeToggleChipOn]}
                    >
                      <Ionicons
                        name="exit-outline"
                        size={14}
                        color={isLeavingEarly ? theme.primary : theme.slate}
                      />
                      <Text style={[styles.modeToggleText, isLeavingEarly && styles.modeToggleTextOn]}>
                        Leaving Early
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setIsLeavingEarly(false)}
                      style={[styles.modeToggleChip, !isLeavingEarly && styles.modeToggleChipOn]}
                    >
                      <Ionicons
                        name="walk-outline"
                        size={14}
                        color={!isLeavingEarly ? theme.primary : theme.slate}
                      />
                      <Text style={[styles.modeToggleText, !isLeavingEarly && styles.modeToggleTextOn]}>
                        Mid-Shift
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}

              <DateField
                label={tab === 'leave' || tab === 'wfh' ? 'Start Date' : 'Target Date'}
                value={start}
                onChange={setStart}
              />
              {tab === 'leave' || tab === 'wfh' ? (
                <DateField label="End Date" value={end} onChange={setEnd} />
              ) : null}

              {tab === 'leave' || tab === 'wfh' ? (
                <Text style={styles.helperMeta}>
                  Requested span: <Text style={styles.infoBannerStrong}>{leaveDayCount} day(s)</Text>
                  {tab === 'wfh' ? ' (WFH)' : ''}
                </Text>
              ) : null}

              {tab === 'short_leave' ? (
                <>
                  <TimeField label="Departure Time" value={startTime} onChange={setStartTime} />
                  {start === todayIso() ? (
                    <Pressable
                      onPress={() => setStartTime(getCurrentTimePkt())}
                      style={styles.leaveNowBtn}
                    >
                      <Ionicons name="time-outline" size={13} color={theme.primary} />
                      <Text style={styles.leaveNowText}>Leave Now ({getCurrentTimePkt()})</Text>
                    </Pressable>
                  ) : null}

                  {isLeavingEarly ? (
                    <View style={styles.undertimeCard}>
                      <Text style={styles.undertimeLabel}>
                        Undertime until shift end ({shiftEndTime})
                      </Text>
                      <Text style={styles.undertimeValue}>
                        {earlyDepartureDiffMinutes > 0 ? formatHours(autoCalculatedHours) : '0h'}
                      </Text>
                      <Text style={styles.undertimeHint}>
                        Short leave authorizes departure. The shortfall counts as undertime toward the 8h = 1 annual
                        day threshold.
                      </Text>
                      {departureMinutes !== null && departureMinutes >= shiftEndMinutes ? (
                        <Text style={styles.undertimeWarn}>
                          Departure time ({startTime}) is at or after shift end ({shiftEndTime}).
                        </Text>
                      ) : null}
                      {autoCalculatedHours > 4 ? (
                        <Text style={styles.undertimeWarn}>
                          Short leave cannot exceed 4h. For longer absences, submit a Full Leave.
                        </Text>
                      ) : null}
                    </View>
                  ) : (
                    <>
                      <Text style={styles.fieldLabel}>Duration</Text>
                      <View style={styles.durationRow}>
                        {SHORT_LEAVE_DURATIONS.map((d) => (
                          <Pressable
                            key={d}
                            onPress={() => setShortLeaveDuration(d)}
                            style={[
                              styles.durationChip,
                              shortLeaveDuration === d && styles.durationChipOn,
                            ]}
                          >
                            <Text
                              style={[
                                styles.durationChipText,
                                shortLeaveDuration === d && styles.durationChipTextOn,
                              ]}
                            >
                              {d === 4 ? '4h (half)' : `${d}h`}
                            </Text>
                          </Pressable>
                        ))}
                      </View>
                      <View style={styles.detailBox}>
                        <Text style={styles.detailBoxText}>
                          Expected return: {midShiftReturnTime} · adds {formatHours(Number(shortLeaveDuration))}{' '}
                          undertime if not made up
                        </Text>
                      </View>
                    </>
                  )}
                </>
              ) : null}

              {tab === 'regularization' ? (
                <>
                  <Text style={styles.fieldLabel}>What needs correction?</Text>
                  <View style={styles.targetRow}>
                    <Pressable
                      onPress={() => setCorrectionTarget('both')}
                      style={[styles.targetChip, correctionTarget === 'both' && styles.targetChipOn]}
                    >
                      <Text style={[styles.targetText, correctionTarget === 'both' && styles.targetTextOn]}>
                        Both In & Out
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setCorrectionTarget('time_in')}
                      style={[styles.targetChip, correctionTarget === 'time_in' && styles.targetChipOn]}
                    >
                      <Text style={[styles.targetText, correctionTarget === 'time_in' && styles.targetTextOn]}>
                        Time In Only
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setCorrectionTarget('time_out')}
                      style={[styles.targetChip, correctionTarget === 'time_out' && styles.targetChipOn]}
                    >
                      <Text style={[styles.targetText, correctionTarget === 'time_out' && styles.targetTextOn]}>
                        Time Out Only
                      </Text>
                    </Pressable>
                  </View>

                  {(correctionTarget === 'both' || correctionTarget === 'time_in') && (
                    <TimeField label="Corrected Time In" value={corrIn} onChange={setCorrIn} />
                  )}
                  {(correctionTarget === 'both' || correctionTarget === 'time_out') && (
                    <TimeField label="Corrected Time Out" value={corrOut} onChange={setCorrOut} />
                  )}
                </>
              ) : null}

              <Pressable
                style={[styles.btn, { marginTop: 14 }]}
                onPress={openReasonModal}
              >
                <Text style={styles.btnText}>Submit Request</Text>
              </Pressable>
              {!!message && <Text style={styles.msg}>{message}</Text>}
            </>
          ) : null}

          {/* MODE: MY SUBMITTED REQUESTS */}
          {mode === 'mine' ? (
            <>
              <Text style={styles.section}>My Submitted Requests</Text>
              {mine.length === 0 ? (
                <EmptyState
                  icon="document-text-outline"
                  title="No requests yet"
                  body="Submit leave, WFH, or attendance corrections and track their approval status here."
                />
              ) : (
                mine.map((r) => {
                  const isExpanded = Boolean(expandedCards[r.id]);
                  const isNeedsInfo = r.status === 'needs_info';
                  const isRejected = r.status === 'rejected';

                  return (
                    <View key={r.id} style={styles.card}>
                      <View style={styles.cardHead}>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.cardTitle}>{typeLabel(r)}</Text>
                          <Text style={styles.muted}>
                            {formatDisplayDate(r.start_date)}
                            {r.end_date && r.end_date !== r.start_date ? ` → ${formatDisplayDate(r.end_date)}` : ''}
                          </Text>
                        </View>
                        <StatusBadge status={r.status} clarified={isClarifiedPending(r)} />
                      </View>

                      {(r.request_type === 'regularization' || r.leave_type === 'missed_punch_regularization') && (
                        <View style={styles.detailBox}>
                          <Text style={styles.detailBoxText}>{formatCorrectionLine(r)}</Text>
                        </View>
                      )}

                      {(r.request_type === 'overtime' || r.leave_type === 'overtime') && (
                        <View style={styles.detailBox}>
                          <Ionicons name="time-outline" size={13} color={theme.emerald} />
                          <Text style={[styles.detailBoxText, { color: theme.emerald, fontWeight: '700' }]}>
                            {formatOvertimeLine(r)}
                          </Text>
                        </View>
                      )}

                      {(r.request_type === 'short_leave' || r.leave_type === 'short_leave') && (
                        <View style={styles.detailBox}>
                          <Text style={styles.detailBoxText}>{formatShortLeaveLine(r)}</Text>
                        </View>
                      )}

                      {/* Reason */}
                      <View style={styles.reasonContainer}>
                        <Text style={styles.reasonLabel}>My Submitted Reason:</Text>
                        <Text
                          style={styles.body}
                          numberOfLines={isExpanded ? undefined : 3}
                        >
                          {requestReasonPreview(r)}
                        </Text>
                        {requestReasonPreview(r).length > 90 && (
                          <Pressable onPress={() => toggleExpand(r.id)} style={{ marginTop: 4 }}>
                            <Text style={styles.expandLink}>
                              {isExpanded ? 'Show less ▲' : 'Show full reason & thread ▼'}
                            </Text>
                          </Pressable>
                        )}
                      </View>

                      {/* Clarification prompt & action for applicant */}
                      {isNeedsInfo && (
                        <View style={styles.actionHighlightBox}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 2 }}>
                            <Ionicons name="help-circle" size={15} color={theme.info} />
                            <Text style={[styles.clarifyBoxTitle, { color: theme.infoText }]}>Clarification Requested</Text>
                          </View>
                          <Text style={{ fontSize: 12, color: theme.infoText, marginVertical: 4 }}>
                            {r.clarification_prompt || 'HR has requested additional information for this request.'}
                          </Text>
                          <Pressable
                            style={styles.replyClarifyBtn}
                            onPress={() => {
                              setSelectedClarifyReq(r);
                              setClarifyResponseText('');
                              setClarifyModalOpen(true);
                            }}
                          >
                            <Text style={styles.replyClarifyBtnText}>Reply to Clarification</Text>
                          </Pressable>
                        </View>
                      )}

                      {/* Clarification Response rendered if exists */}
                      {!isNeedsInfo && (r.clarification_prompt || r.clarification_response) && (
                        <View style={styles.clarifyBox}>
                          <Text style={styles.clarifyPromptText}>
                            <Text style={{ fontWeight: '700' }}>HR asked:</Text> "{r.clarification_prompt}"
                          </Text>
                          {r.clarification_response && (
                            <Text style={styles.clarifyResponseText}>
                              <Text style={{ fontWeight: '700', color: theme.emerald }}>You replied:</Text> "{r.clarification_response}"
                            </Text>
                          )}
                        </View>
                      )}

                      {/* Rejection notice & Appeal action for applicant */}
                      {isRejected && !r.has_appealed && (
                        <View style={styles.rejectAppealBox}>
                          <Text style={{ fontSize: 12, color: theme.rose, fontWeight: '700' }}>
                            Request Rejected
                          </Text>
                          {r.rejection_reason && (
                            <Text style={{ fontSize: 12, color: theme.roseText, marginTop: 2, fontStyle: 'italic' }}>
                              "{r.rejection_reason}"
                            </Text>
                          )}
                          <Pressable
                            style={styles.appealActionBtn}
                            onPress={() => {
                              setSelectedAppealReq(r);
                              setAppealReasonText('');
                              setAppealModalOpen(true);
                            }}
                          >
                            <Ionicons name="arrow-undo-outline" size={13} color={theme.onPrimary} />
                            <Text style={styles.appealActionBtnText}>Appeal Decision (Single-Use)</Text>
                          </Pressable>
                        </View>
                      )}

                      {/* Rendered Appeal Rationale */}
                      {r.has_appealed && r.appeal_reason && (
                        <View style={styles.appealBox}>
                          <Text style={styles.appealSubText}>
                            <Text style={{ fontWeight: '700', color: theme.violet }}>Your Appeal:</Text> "{r.appeal_reason}"
                          </Text>
                        </View>
                      )}

                      {/* Team Lead Approval Progress on Applicant's Own Card */}
                      {Array.isArray(r.lead_approvals) && r.lead_approvals.length > 0 && (() => {
                        const myStage = getApprovalStage(r);
                        const mySummary = getLeadApprovalSummary(r);
                        const myLeadRejected = wasRejectedByTeamLead(r);
                        return (
                          <View style={styles.leadTrackerBox}>
                            <View style={styles.leadTrackerHeader}>
                              <Text style={styles.leadTrackerTitle}>Team Lead Approvals</Text>
                              <Text style={styles.leadTrackerCount}>
                                {myLeadRejected
                                  ? `Rejected (${mySummary.approved}/${mySummary.total} approved)`
                                  : myStage === 'hr'
                                  ? `All ${mySummary.total} approved · At HR`
                                  : myStage === 'completed'
                                  ? `All ${mySummary.total} approved`
                                  : `${mySummary.approved}/${mySummary.total} approved · ${mySummary.pending} pending`}
                              </Text>
                            </View>
                            {r.lead_approvals.map((entry) => {
                              const st = String(entry.status || 'pending').toLowerCase();
                              const ts = formatLeadTimestamp(entry.decided_at);
                              return (
                                <View key={entry.lead_id} style={styles.leadRow}>
                                  <View style={{ flex: 1 }}>
                                    <Text style={styles.leadName}>
                                      {entry.lead_name}
                                      {entry.departments && entry.departments.length > 0
                                        ? ` (${entry.departments.join(', ')})`
                                        : ''}
                                    </Text>
                                    {!!ts && (
                                      <Text style={styles.leadMeta}>
                                        {st === 'rejected' ? 'Rejected' : 'Approved'} · {ts}
                                      </Text>
                                    )}
                                    {!!entry.comments && (
                                      <Text style={styles.leadComment}>
                                        {st === 'rejected' ? `Reason: "${entry.comments}"` : `Note: "${entry.comments}"`}
                                      </Text>
                                    )}
                                  </View>
                                  <Text
                                    style={[
                                      styles.leadStatusPill,
                                      st === 'approved'
                                        ? styles.leadStatusApproved
                                        : st === 'rejected'
                                        ? styles.leadStatusRejected
                                        : styles.leadStatusPending,
                                    ]}
                                  >
                                    {st === 'approved' ? 'Approved' : st === 'rejected' ? 'Rejected' : 'Pending'}
                                  </Text>
                                </View>
                              );
                            })}
                          </View>
                        );
                      })()}

                      {/* General Review comments */}
                      {!!r.review_comments && !isNeedsInfo && !isRejected && (
                        <View style={styles.reviewCommentBox}>
                          <Text style={styles.reviewCommentText}>
                            Note from {r.reviewer_name || 'HR'}: "{r.review_comments}"
                          </Text>
                        </View>
                      )}
                    </View>
                  );
                })
              )}
            </>
          ) : null}
        </KeyboardAwareScrollView>
      </KeyboardAvoidingView>

      {/* ────────────────────────────────────────────────────────── */}
      {/* 1. APPLY REASON FORM MODAL */}
      {/* ────────────────────────────────────────────────────────── */}
      <Modal
        visible={reasonOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          Keyboard.dismiss();
          setReasonOpen(false);
        }}
      >
        <KeyboardAvoidingView
          behavior="padding"
          style={styles.centerModalWrapper}
        >
          <Pressable style={styles.backdropPressable} onPress={Keyboard.dismiss} />
          <View style={styles.centerCard}>
            <View style={styles.modalHeaderRow}>
              <Text style={styles.modalTitle} numberOfLines={1}>
                {tab === 'leave'
                  ? `${leaveCategory === 'sick' ? 'Sick' : 'Annual'} Leave Reason`
                  : tab === 'wfh'
                  ? 'Work From Home Reason'
                  : tab === 'short_leave'
                  ? 'Short Leave Reason'
                  : 'Correction Reason'}
              </Text>
              <Pressable
                onPress={() => {
                  Keyboard.dismiss();
                  setReasonOpen(false);
                }}
                hitSlop={12}
                style={styles.modalCloseBtn}
              >
                <Ionicons name="close" size={18} color={theme.slate} />
              </Pressable>
            </View>
            <Text style={styles.modalSubtitle}>
              {tab === 'leave' || tab === 'wfh'
                ? `${formatDisplayDate(start)}${start !== end ? ` to ${formatDisplayDate(end)}` : ''}`
                : tab === 'short_leave'
                ? `${startTime} → ${finalShortLeaveEndTime} (${formatHours(finalShortLeaveHours)})`
                : `${formatDisplayDate(start)} · ${
                    correctionTarget === 'both'
                      ? 'Both In & Out'
                      : correctionTarget === 'time_in'
                      ? `Time In (${corrIn})`
                      : `Time Out (${corrOut})`
                  }`}
            </Text>

            <View style={styles.inputWrap}>
              <TextInput
                style={styles.centerInput}
                placeholder="Provide context or explanation for approval..."
                placeholderTextColor={theme.textMuted}
                keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                value={reason}
                onChangeText={(t) => setReason(t.slice(0, 300))}
                multiline
                blurOnSubmit={true}
                returnKeyType="done"
                autoFocus
              />
              <Text style={styles.counter}>{reason.length}/300</Text>
            </View>

            <Pressable
              style={[
                styles.modalSubmitBtn,
                { backgroundColor: theme.primarySolid, opacity: !reason.trim() || busy ? 0.45 : 1 },
              ]}
              onPress={submit}
              disabled={!reason.trim() || busy}
            >
              {busy ? (
                <ActivityIndicator color={theme.onPrimary} />
              ) : (
                <Text style={styles.modalSubmitBtnText}>Submit Request</Text>
              )}
            </Pressable>

            {!!message && <Text style={[styles.msg, { marginTop: 8 }]}>{message}</Text>}

            <Pressable
              onPress={() => {
                Keyboard.dismiss();
                setReasonOpen(false);
              }}
              style={{ marginTop: 10, paddingVertical: 6 }}
            >
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ────────────────────────────────────────────────────────── */}
      {/* 2. REVIEW ACTION MODAL (Approve, Ask Info, Reject) */}
      {/* ────────────────────────────────────────────────────────── */}
      <Modal
        visible={reviewModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          Keyboard.dismiss();
          setReviewModalOpen(false);
        }}
      >
        <KeyboardAvoidingView
          behavior="padding"
          style={styles.centerModalWrapper}
        >
          <Pressable style={styles.backdropPressable} onPress={Keyboard.dismiss} />
          <View style={styles.centerCard}>
            <View style={styles.modalHeaderRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>
                  {reviewAction === 'approved'
                    ? 'Approve Request'
                    : reviewAction === 'needs_info'
                    ? 'Request Clarification'
                    : 'Reject Request'}
                </Text>
                <Text style={styles.modalSubtitle}>
                  {selectedReviewReq?.user_name} · {typeLabel(selectedReviewReq || ({} as any))}
                </Text>
              </View>
              <Pressable
                onPress={() => {
                  Keyboard.dismiss();
                  setReviewModalOpen(false);
                }}
                hitSlop={12}
                style={styles.modalCloseBtn}
              >
                <Ionicons name="close" size={20} color={theme.slate} />
              </Pressable>
            </View>

            <View style={styles.inputWrap}>
              <Text style={styles.fieldLabel}>
                {reviewAction === 'approved'
                  ? 'Approver Comment (Optional)'
                  : reviewAction === 'needs_info'
                  ? 'Clarification Question / Proof Needed (Mandatory)'
                  : 'Rejection Reason (Mandatory)'}
              </Text>
              <TextInput
                style={styles.centerInput}
                placeholder={
                  reviewAction === 'approved'
                    ? 'Optional comment for applicant...'
                    : reviewAction === 'needs_info'
                    ? 'Explain what additional breakdown or proof is required...'
                    : 'State reasons for declining...'
                }
                placeholderTextColor={theme.textMuted}
                keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                value={reviewPromptText}
                onChangeText={setReviewPromptText}
                multiline
                blurOnSubmit={true}
                returnKeyType="done"
                autoFocus
              />
            </View>

            <Pressable
              style={[
                styles.modalSubmitBtn,
                {
                  backgroundColor:
                    reviewAction === 'approved'
                      ? theme.emeraldSolid
                      : reviewAction === 'needs_info'
                      ? theme.infoSolid
                      : theme.roseSolid,
                  opacity:
                    busy || (reviewAction !== 'approved' && !reviewPromptText.trim()) ? 0.45 : 1,
                },
              ]}
              onPress={submitReviewModal}
              disabled={busy || (reviewAction !== 'approved' && !reviewPromptText.trim())}
            >
              {busy ? (
                <ActivityIndicator color={theme.onPrimary} />
              ) : (
                <Text style={styles.modalSubmitBtnText}>
                  {reviewAction === 'approved'
                    ? 'Confirm Approval'
                    : reviewAction === 'needs_info'
                    ? 'Send Request for Info'
                    : 'Confirm Rejection'}
                </Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                Keyboard.dismiss();
                setReviewModalOpen(false);
              }}
              style={{ marginTop: 10, paddingVertical: 6 }}
            >
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ────────────────────────────────────────────────────────── */}
      {/* 3. CLARIFY REPLY MODAL (For Employee) */}
      {/* ────────────────────────────────────────────────────────── */}
      <Modal
        visible={clarifyModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          Keyboard.dismiss();
          setClarifyModalOpen(false);
        }}
      >
        <KeyboardAvoidingView
          behavior="padding"
          style={styles.centerModalWrapper}
        >
          <Pressable style={styles.backdropPressable} onPress={Keyboard.dismiss} />
          <View style={styles.centerCard}>
            <View style={styles.modalHeaderRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>Provide Clarification</Text>
                <Text style={styles.modalSubtitle}>
                  {selectedClarifyReq?.clarification_prompt || 'Respond to reviewer questions'}
                </Text>
              </View>
              <Pressable
                onPress={() => {
                  Keyboard.dismiss();
                  setClarifyModalOpen(false);
                }}
                hitSlop={12}
                style={styles.modalCloseBtn}
              >
                <Ionicons name="close" size={20} color={theme.slate} />
              </Pressable>
            </View>

            <View style={styles.inputWrap}>
              <Text style={styles.fieldLabel}>Your Detailed Response</Text>
              <TextInput
                style={styles.centerInput}
                placeholder="Provide task breakdown, ticket links, or context..."
                placeholderTextColor={theme.textMuted}
                keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                value={clarifyResponseText}
                onChangeText={setClarifyResponseText}
                multiline
                blurOnSubmit={true}
                returnKeyType="done"
                autoFocus
              />
            </View>

            <Pressable
              style={[
                styles.modalSubmitBtn,
                { backgroundColor: theme.infoSolid, opacity: busy || !clarifyResponseText.trim() ? 0.45 : 1 },
              ]}
              onPress={submitClarifyModal}
              disabled={busy || !clarifyResponseText.trim()}
            >
              {busy ? (
                <ActivityIndicator color={theme.onPrimary} />
              ) : (
                <Text style={styles.modalSubmitBtnText}>Submit Clarification</Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                Keyboard.dismiss();
                setClarifyModalOpen(false);
              }}
              style={{ marginTop: 10, paddingVertical: 6 }}
            >
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ────────────────────────────────────────────────────────── */}
      {/* 4. APPEAL MODAL (For Employee, Single-Use) */}
      {/* ────────────────────────────────────────────────────────── */}
      <Modal
        visible={appealModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          Keyboard.dismiss();
          setAppealModalOpen(false);
        }}
      >
        <KeyboardAvoidingView
          behavior="padding"
          style={styles.centerModalWrapper}
        >
          <Pressable style={styles.backdropPressable} onPress={Keyboard.dismiss} />
          <View style={styles.centerCard}>
            <View style={styles.modalHeaderRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>Appeal Decision</Text>
                <Text style={[styles.modalSubtitle, { color: theme.violet, fontWeight: '700' }]}>
                  Single-use appeal for this request
                </Text>
              </View>
              <Pressable
                onPress={() => {
                  Keyboard.dismiss();
                  setAppealModalOpen(false);
                }}
                hitSlop={12}
                style={styles.modalCloseBtn}
              >
                <Ionicons name="close" size={20} color={theme.slate} />
              </Pressable>
            </View>

            {selectedAppealReq?.rejection_reason && (
              <View style={{ backgroundColor: theme.roseBg, borderWidth: 1, borderColor: theme.roseBorder, borderRadius: 10, padding: 8, marginVertical: 6 }}>
                <Text style={{ fontSize: 11, color: theme.rose, fontWeight: '700' }}>Rejection Reason:</Text>
                <Text style={{ fontSize: 11, color: theme.roseText }}>{selectedAppealReq.rejection_reason}</Text>
              </View>
            )}

            <View style={styles.inputWrap}>
              <Text style={styles.fieldLabel}>Appeal Rationale</Text>
              <TextInput
                style={styles.centerInput}
                placeholder="Explain why this decision should be reconsidered..."
                placeholderTextColor={theme.textMuted}
                keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                value={appealReasonText}
                onChangeText={setAppealReasonText}
                multiline
                blurOnSubmit={true}
                returnKeyType="done"
                autoFocus
              />
            </View>

            <Pressable
              style={[
                styles.modalSubmitBtn,
                { backgroundColor: theme.violetSolid, opacity: busy || !appealReasonText.trim() ? 0.45 : 1 },
              ]}
              onPress={submitAppealModal}
              disabled={busy || !appealReasonText.trim()}
            >
              {busy ? (
                <ActivityIndicator color={theme.onPrimary} />
              ) : (
                <Text style={styles.modalSubmitBtnText}>Submit Appeal</Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                Keyboard.dismiss();
                setAppealModalOpen(false);
              }}
              style={{ marginTop: 10, paddingVertical: 6 }}
            >
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ────────────────────────────────────────────────────────── */}
      {/* 5. EDIT STATUS MODAL (For Reviewers on Resolved Requests) */}
      {/* ────────────────────────────────────────────────────────── */}
      <Modal
        visible={editStatusModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          Keyboard.dismiss();
          setEditStatusModalOpen(false);
        }}
      >
        <KeyboardAvoidingView
          behavior="padding"
          style={styles.centerModalWrapper}
        >
          <Pressable style={styles.backdropPressable} onPress={Keyboard.dismiss} />
          <View style={styles.centerCard}>
            <View style={styles.modalHeaderRow}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>Edit Request Status</Text>
                <Text style={styles.modalSubtitle}>
                  {selectedEditReq?.user_name} · Current: {selectedEditReq?.status}
                </Text>
              </View>
              <Pressable
                onPress={() => {
                  Keyboard.dismiss();
                  setEditStatusModalOpen(false);
                }}
                hitSlop={12}
                style={styles.modalCloseBtn}
              >
                <Ionicons name="close" size={20} color={theme.slate} />
              </Pressable>
            </View>

            <Text style={styles.fieldLabel}>New Status</Text>
            <View style={styles.targetRow}>
              <Pressable
                onPress={() => setEditNewStatus('approved')}
                style={[styles.targetChip, editNewStatus === 'approved' && { backgroundColor: theme.emeraldBg, borderColor: theme.emerald }]}
              >
                <Text style={[styles.targetText, editNewStatus === 'approved' && { color: theme.emerald, fontWeight: '800' }]}>
                  Approve
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setEditNewStatus('rejected')}
                style={[styles.targetChip, editNewStatus === 'rejected' && { backgroundColor: theme.roseBg, borderColor: theme.rose }]}
              >
                <Text style={[styles.targetText, editNewStatus === 'rejected' && { color: theme.rose, fontWeight: '800' }]}>
                  Reject
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setEditNewStatus('cancelled')}
                style={[styles.targetChip, editNewStatus === 'cancelled' && { backgroundColor: theme.neutralBg, borderColor: theme.textMuted }]}
              >
                <Text style={[styles.targetText, editNewStatus === 'cancelled' && { color: theme.textMuted, fontWeight: '800' }]}>
                  Cancel
                </Text>
              </Pressable>
            </View>

            <View style={styles.inputWrap}>
              <Text style={styles.fieldLabel}>Audit Trail Reason (Mandatory)</Text>
              <TextInput
                style={styles.centerInput}
                placeholder="Explain why decision is modified..."
                placeholderTextColor={theme.textMuted}
                keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                value={editReasonText}
                onChangeText={setEditReasonText}
                multiline
                blurOnSubmit={true}
                returnKeyType="done"
                autoFocus
              />
            </View>

            <Pressable
              style={[
                styles.modalSubmitBtn,
                { backgroundColor: theme.primarySolid, opacity: busy || !editReasonText.trim() ? 0.45 : 1 },
              ]}
              onPress={submitEditStatusModal}
              disabled={busy || !editReasonText.trim()}
            >
              {busy ? (
                <ActivityIndicator color={theme.onPrimary} />
              ) : (
                <Text style={styles.modalSubmitBtnText}>Update Decision</Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                Keyboard.dismiss();
                setEditStatusModalOpen(false);
              }}
              style={{ marginTop: 10, paddingVertical: 6 }}
            >
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

function EmptyState({ icon, title, body }: { icon: keyof typeof Ionicons.glyphMap; title: string; body: string }) {
  const theme = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.empty}>
      <Ionicons name={icon} size={36} color={theme.primary} />
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyBody}>{body}</Text>
    </View>
  );
}

const createStyles = (t: ThemeTokens) => ({
  safe: { flex: 1, backgroundColor: t.bg },
  centerScreen: { justifyContent: 'center' as const, alignItems: 'center' as const },
  loadingBox: { alignItems: 'center' as const, justifyContent: 'center' as const, padding: 32 },
  loadingTitle: { marginTop: 18, fontSize: 18, fontWeight: '800' as const, color: t.text },
  loadingSubtitle: { marginTop: 6, fontSize: 13, color: t.textMuted, textAlign: 'center' as const },
  scroll: { padding: 20, paddingBottom: 220 },
  headerRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    gap: 10,
    marginBottom: 14,
  },
  title: { fontSize: 24, fontWeight: '800' as const, color: t.text, flexShrink: 1 },
  myRequestsPill: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 6,
    backgroundColor: t.indigoBg,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: t.indigoBorder,
    flexShrink: 0,
  },
  myRequestsPillActive: {
    backgroundColor: t.primarySolid,
    borderColor: t.primarySolid,
  },
  myRequestsPillText: {
    fontSize: 12,
    fontWeight: '800' as const,
    color: t.primary,
  },
  adminPendingBadge: {
    backgroundColor: t.indigoBg,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: t.indigoBorder,
    flexShrink: 0,
  },
  adminPendingBadgeText: {
    color: t.primary,
    fontWeight: '800' as const,
    fontSize: 12,
  },
  filterChipRow: {
    gap: 6,
    paddingBottom: 12,
    marginBottom: 8,
  },
  filterChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
  },
  filterChipActive: {
    backgroundColor: t.primarySolid,
    borderColor: t.primarySolid,
  },
  filterChipText: {
    fontSize: 11.5,
    fontWeight: '700' as const,
    color: t.slate,
  },
  filterChipTextActive: {
    color: t.onPrimary,
    fontWeight: '800' as const,
  },
  modeRow: {
    flexDirection: 'row' as const,
    backgroundColor: t.surfaceSunken,
    borderWidth: 1,
    borderColor: t.border,
    borderRadius: 14,
    padding: 4,
    gap: 6,
    marginBottom: 18,
  },
  modeChip: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 6,
    paddingVertical: 11,
    paddingHorizontal: 6,
    borderRadius: 10,
  },
  modeOn: {
    backgroundColor: t.primarySolid,
    shadowColor: t.shadowColor,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: t.isDark ? 0.35 : 0.18,
    shadowRadius: 4,
    elevation: 2,
  },
  modeText: { fontSize: 12.5, fontWeight: '800' as const, color: t.slate, textAlign: 'center' as const },
  section: { fontSize: 16, fontWeight: '800' as const, color: t.text, marginTop: 10, marginBottom: 12 },
  muted: { color: t.textMuted, fontSize: 12, marginTop: 2 },
  chipRow: { gap: 8, paddingBottom: 14 },
  chip: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
  },
  chipOn: { backgroundColor: t.primarySolid, borderColor: t.primarySolid },
  chipText: { fontSize: 12, fontWeight: '800' as const, color: t.text },
  targetRow: { flexDirection: 'row' as const, gap: 8, marginBottom: 14 },
  targetChip: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
    alignItems: 'center' as const,
  },
  targetChipOn: { backgroundColor: t.indigoBg, borderColor: t.primary },
  targetText: { fontSize: 12, fontWeight: '700' as const, color: t.slate },
  targetTextOn: { color: t.primary, fontWeight: '800' as const },
  fieldLabel: { fontSize: 12, fontWeight: '700' as const, color: t.slate, marginBottom: 6, marginTop: 4 },
  infoBanner: {
    backgroundColor: t.infoBg,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: t.infoBorder,
    padding: 12,
    marginBottom: 10,
  },
  infoBannerText: { fontSize: 12, color: t.infoText, lineHeight: 17 },
  infoBannerStrong: { fontWeight: '800' as const, color: t.text },
  helperMeta: { fontSize: 11.5, color: t.textMuted, marginBottom: 8, fontWeight: '600' as const },
  quotaWarnBox: {
    marginTop: 8,
    backgroundColor: t.amberBg,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: t.amberBorder,
    padding: 10,
  },
  quotaWarnText: { fontSize: 11.5, color: t.amberText, lineHeight: 16 },
  modeToggleRow: {
    flexDirection: 'row' as const,
    gap: 8,
    marginTop: 10,
    backgroundColor: t.surfaceSunken,
    borderWidth: 1,
    borderColor: t.border,
    borderRadius: 12,
    padding: 4,
  },
  modeToggleChip: {
    flex: 1,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    gap: 5,
    paddingVertical: 9,
    borderRadius: 9,
  },
  modeToggleChipOn: { backgroundColor: t.card },
  modeToggleText: { fontSize: 11.5, fontWeight: '700' as const, color: t.slate },
  modeToggleTextOn: { color: t.primary, fontWeight: '800' as const },
  leaveNowBtn: {
    alignSelf: 'flex-start' as const,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
    marginBottom: 8,
    marginTop: -2,
  },
  leaveNowText: { color: t.primary, fontWeight: '800' as const, fontSize: 12 },
  undertimeCard: {
    backgroundColor: t.amberBg,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: t.amberBorder,
    padding: 12,
    marginBottom: 8,
  },
  undertimeLabel: { fontSize: 11, fontWeight: '700' as const, color: t.textMuted },
  undertimeValue: { fontSize: 22, fontWeight: '800' as const, color: t.amber, marginTop: 2 },
  undertimeHint: { fontSize: 11.5, color: t.slate, marginTop: 6, lineHeight: 16 },
  undertimeWarn: { fontSize: 11.5, color: t.rose, fontWeight: '700' as const, marginTop: 6 },
  durationRow: { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 8, marginBottom: 10 },
  durationChip: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: t.card,
    borderWidth: 1,
    borderColor: t.border,
  },
  durationChipOn: { backgroundColor: t.indigoBg, borderColor: t.primary },
  durationChipText: { fontSize: 12, fontWeight: '700' as const, color: t.slate },
  durationChipTextOn: { color: t.primary, fontWeight: '800' as const },
  note: {
    backgroundColor: t.inputBg,
    borderWidth: 1,
    borderColor: t.borderStrong,
    borderRadius: 12,
    padding: 12,
    marginBottom: 10,
    color: t.text,
  },
  btn: {
    backgroundColor: t.primarySolid,
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center' as const,
    shadowColor: t.shadowColor,
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: t.isDark ? 0.35 : 0.2,
    shadowRadius: 6,
    elevation: 3,
  },
  btnText: { color: t.onPrimary, fontWeight: '800' as const, fontSize: 15 },
  msg: { marginTop: 10, textAlign: 'center' as const, color: t.primary, fontWeight: '700' as const },
  card: {
    backgroundColor: t.card,
    borderRadius: 14,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: t.border,
  },
  cardHead: { flexDirection: 'row' as const, justifyContent: 'space-between' as const, alignItems: 'flex-start' as const, marginBottom: 6 },
  cardTitle: { fontWeight: '800' as const, fontSize: 15, color: t.text },
  detailBox: {
    backgroundColor: t.surfaceSunken,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginTop: 4,
    marginBottom: 4,
    borderWidth: 1,
    borderColor: t.border,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 5,
  },
  detailBoxText: { color: t.slate, fontSize: 12, fontWeight: '700' as const },
  reasonContainer: { marginTop: 6, paddingVertical: 4 },
  reasonLabel: { fontSize: 11, fontWeight: '700' as const, color: t.textMuted, marginBottom: 2 },
  body: { color: t.text, lineHeight: 19, fontSize: 13 },
  expandLink: { color: t.primary, fontWeight: '700' as const, fontSize: 11.5 },
  clarifyBox: {
    backgroundColor: t.infoBg,
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
    borderWidth: 1,
    borderColor: t.infoBorder,
  },
  clarifyBoxTitle: { fontSize: 11.5, fontWeight: '800' as const, color: t.info },
  clarifyPromptText: { fontSize: 11.5, color: t.infoText, marginTop: 2 },
  clarifyResponseText: { fontSize: 11.5, color: t.emeraldText, marginTop: 4 },
  appealBox: {
    backgroundColor: t.violetBg,
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
    borderWidth: 1,
    borderColor: t.violetBorder,
  },
  appealBoxTitle: { fontSize: 11.5, fontWeight: '800' as const, color: t.violet },
  appealSubText: { fontSize: 11.5, color: t.violetText, marginTop: 2 },
  actionHighlightBox: {
    backgroundColor: t.infoBg,
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
    borderWidth: 1,
    borderColor: t.infoBorder,
  },
  replyClarifyBtn: {
    backgroundColor: t.infoSolid,
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 8,
    alignSelf: 'flex-start' as const,
    marginTop: 4,
  },
  replyClarifyBtnText: { color: t.onPrimary, fontWeight: '800' as const, fontSize: 12 },
  rejectAppealBox: {
    backgroundColor: t.roseBg,
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
    borderWidth: 1,
    borderColor: t.roseBorder,
  },
  appealActionBtn: {
    backgroundColor: t.violetSolid,
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 8,
    alignSelf: 'flex-start' as const,
    marginTop: 6,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
  },
  appealActionBtnText: { color: t.onPrimary, fontWeight: '800' as const, fontSize: 12 },
  reviewCommentBox: {
    backgroundColor: t.surfaceSunken,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginTop: 6,
  },
  reviewCommentText: { color: t.slate, fontSize: 11, fontStyle: 'italic' as const },
  historyBox: {
    backgroundColor: t.surfaceSunken,
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
    borderWidth: 1,
    borderColor: t.border,
  },
  historyBoxTitle: { fontSize: 11, fontWeight: '800' as const, color: t.slate, marginBottom: 4 },
  historyItem: { paddingVertical: 2, borderBottomWidth: 0.5, borderBottomColor: t.border },
  historyItemHead: { fontSize: 11, fontWeight: '700' as const, color: t.text },
  historyItemReason: { fontSize: 10.5, color: t.textMuted, fontStyle: 'italic' as const },
  leadTrackerBox: {
    backgroundColor: t.surfaceSunken,
    borderRadius: 10,
    padding: 10,
    marginTop: 8,
    borderWidth: 1,
    borderColor: t.border,
    gap: 6,
  },
  leadTrackerHeader: {
    flexDirection: 'row' as const,
    justifyContent: 'space-between' as const,
    alignItems: 'center' as const,
    gap: 8,
  },
  leadTrackerTitle: { fontSize: 11.5, fontWeight: '800' as const, color: t.slate },
  leadTrackerCount: { fontSize: 11, fontWeight: '700' as const, color: t.primary },
  leadReadOnlyBanner: {
    fontSize: 11,
    color: t.amberText,
    backgroundColor: t.amberBg,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 6,
    overflow: 'hidden' as const,
  },
  leadRow: {
    flexDirection: 'row' as const,
    alignItems: 'flex-start' as const,
    justifyContent: 'space-between' as const,
    gap: 8,
    paddingTop: 5,
    borderTopWidth: 0.5,
    borderTopColor: t.border,
  },
  leadName: { fontSize: 11.5, fontWeight: '700' as const, color: t.text },
  leadMeta: { fontSize: 10.5, color: t.textMuted, marginTop: 1 },
  leadComment: { fontSize: 11, color: t.text, marginTop: 2, fontStyle: 'italic' as const },
  leadStatusPill: {
    fontSize: 10.5,
    fontWeight: '700' as const,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden' as const,
  },
  leadStatusApproved: { backgroundColor: t.emeraldBg, color: t.emerald },
  leadStatusRejected: { backgroundColor: t.roseBg, color: t.rose },
  leadStatusPending: { backgroundColor: t.amberBg, color: t.amber },
  actions: { flexDirection: 'row' as const, gap: 6, marginTop: 12 },
  actionBtn: { flex: 1, paddingVertical: 9, borderRadius: 8, alignItems: 'center' as const },
  approve: { backgroundColor: t.emeraldSolid },
  askInfo: { backgroundColor: t.infoSolid },
  reject: { backgroundColor: t.roseSolid },
  actionText: { color: t.onPrimary, fontWeight: '800' as const, fontSize: 12.5 },
  editStatusBtn: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
    backgroundColor: t.indigoBg,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: t.indigoBorder,
  },
  editStatusBtnText: { color: t.primary, fontWeight: '800' as const, fontSize: 11.5 },
  empty: {
    alignItems: 'center' as const,
    paddingVertical: 36,
    paddingHorizontal: 20,
    backgroundColor: t.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: t.border,
  },
  emptyTitle: { fontWeight: '800' as const, color: t.text, marginTop: 10, textAlign: 'center' as const },
  emptyBody: { color: t.textMuted, marginTop: 6, textAlign: 'center' as const, lineHeight: 19 },
  centerModalWrapper: {
    flex: 1,
    backgroundColor: t.overlay,
    justifyContent: 'center' as const,
    alignItems: 'center' as const,
    paddingHorizontal: 20,
  },
  backdropPressable: { ...StyleSheet.absoluteFill },
  centerCard: {
    width: '100%' as const,
    maxWidth: 400,
    backgroundColor: t.surfaceElevated,
    borderRadius: 22,
    borderWidth: t.isDark ? 1 : 0,
    borderColor: t.borderStrong,
    padding: 20,
    shadowColor: t.shadowColor,
    shadowOpacity: t.isDark ? 0.5 : 0.25,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 12,
  },
  modalHeaderRow: {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    gap: 12,
  },
  modalTitle: {
    flex: 1,
    fontWeight: '600' as const,
    fontSize: 16,
    color: t.text,
  },
  modalSubtitle: {
    color: t.textMuted,
    marginTop: 4,
    fontSize: 13,
  },
  modalCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: t.neutralBg,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  },
  inputWrap: {
    marginVertical: 10,
  },
  centerInput: {
    minHeight: 85,
    maxHeight: 130,
    borderWidth: 1,
    borderColor: t.borderStrong,
    borderRadius: 14,
    padding: 12,
    color: t.text,
    backgroundColor: t.inputBg,
    fontSize: 14,
    textAlignVertical: 'top' as const,
  },
  counter: {
    alignSelf: 'flex-end' as const,
    color: t.textMuted,
    fontSize: 11,
    marginTop: 4,
  },
  modalSubmitBtn: {
    minHeight: 48,
    paddingHorizontal: 16,
    borderRadius: 14,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    marginTop: 4,
  },
  modalSubmitBtnText: {
    color: t.onPrimary,
    fontSize: 15,
    fontWeight: '600' as const,
    textAlign: 'center' as const,
  },
  cancelText: {
    color: t.textMuted,
    textAlign: 'center' as const,
    fontWeight: '700' as const,
    fontSize: 13,
  },
});
