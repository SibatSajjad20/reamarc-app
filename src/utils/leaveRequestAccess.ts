import type { UserRole } from '../types/auth';
import type { ApprovalStage, AttendanceRequest } from '../types/attendance';

const STAFF_ROLES = new Set(['team_member', 'member', 'team_lead']);
const MANAGEMENT_PLUS = new Set([...STAFF_ROLES, 'hr', 'operations', 'admin', 'client']);

const REVIEWABLE_BY_ROLE: Record<string, Set<string>> = {
  hr: MANAGEMENT_PLUS,
  operations: new Set(STAFF_ROLES),
  admin: MANAGEMENT_PLUS,
};

type StageAwareRequest = Pick<
  AttendanceRequest,
  | 'user_id'
  | 'user_role'
  | 'status'
  | 'approval_stage'
  | 'required_lead_ids'
  | 'approved_lead_ids'
  | 'lead_approvals'
  | 'lead_approval_completed_at'
  | 'rejected_at_stage'
>;

function normalizeRole(role?: string | null): string {
  const value = (role || 'team_member').trim().toLowerCase();
  if (value === 'member') return 'team_member';
  if (value === 'lead') return 'team_lead';
  return value || 'team_member';
}

export function getApprovalStage(
  request: Partial<Pick<AttendanceRequest, 'status' | 'approval_stage'>>,
): ApprovalStage {
  const raw = (request.approval_stage || '').toString().trim().toLowerCase();
  if (raw === 'team_lead' || raw === 'hr' || raw === 'completed') {
    return raw;
  }
  const st = (request.status || 'pending').toString().trim().toLowerCase();
  if (st === 'approved' || st === 'rejected' || st === 'cancelled') {
    return 'completed';
  }
  return 'hr';
}

export function wasRejectedByTeamLead(
  request: Partial<Pick<AttendanceRequest, 'rejected_at_stage' | 'lead_approvals' | 'lead_approval_completed_at'>>,
): boolean {
  if ((request.rejected_at_stage || '').toString().trim().toLowerCase() === 'team_lead') {
    return true;
  }
  if (Array.isArray(request.lead_approvals) && !request.lead_approval_completed_at) {
    return request.lead_approvals.some((entry) => (entry.status || '').toLowerCase() === 'rejected');
  }
  return false;
}

export function getLeadApprovalSummary(
  request: Partial<Pick<AttendanceRequest, 'required_lead_ids' | 'approved_lead_ids' | 'lead_approvals'>>,
): { total: number; approved: number; rejected: number; pending: number } {
  if (Array.isArray(request.lead_approvals) && request.lead_approvals.length > 0) {
    const total = request.lead_approvals.length;
    const approved = request.lead_approvals.filter((a) => (a.status || '').toLowerCase() === 'approved').length;
    const rejected = request.lead_approvals.filter((a) => (a.status || '').toLowerCase() === 'rejected').length;
    return { total, approved, rejected, pending: Math.max(0, total - approved - rejected) };
  }
  const required = request.required_lead_ids || [];
  const approvedIds = new Set((request.approved_lead_ids || []).map(String));
  const approved = required.filter((id) => approvedIds.has(String(id))).length;
  return {
    total: required.length,
    approved,
    rejected: 0,
    pending: Math.max(0, required.length - approved),
  };
}

export function canAskInfoOnLeaveRequest(reviewerRole: UserRole | string | undefined): boolean {
  const role = normalizeRole(reviewerRole);
  return role === 'hr' || role === 'operations' || role === 'admin';
}

export function canReviewLeaveRequest(
  reviewerId: string | undefined,
  reviewerRole: UserRole | string | undefined,
  request: Partial<StageAwareRequest> & Pick<AttendanceRequest, 'user_id' | 'user_role'>,
): boolean {
  if (reviewerId && request.user_id && String(reviewerId) === String(request.user_id)) return false;

  const role = normalizeRole(reviewerRole);
  const stage = getApprovalStage(request);

  if (role === 'team_lead') {
    if (stage !== 'team_lead') return false;
    if (request.status && !['pending', 'appealed'].includes(request.status)) return false;
    const reqLeads = (request.required_lead_ids || []).map(String);
    if (!reviewerId || !reqLeads.includes(String(reviewerId))) return false;
    const approvedLeads = new Set((request.approved_lead_ids || []).map(String));
    return !approvedLeads.has(String(reviewerId));
  }

  // HR, Operations, Admin cannot act or override while awaiting Team Leads or if rejected at Team Lead stage
  if (stage === 'team_lead' || wasRejectedByTeamLead(request)) {
    return false;
  }

  const allowed = REVIEWABLE_BY_ROLE[role];
  if (!allowed) return false;
  return allowed.has(normalizeRole(request.user_role));
}

export function canEditLeaveStatus(
  actorId: string | undefined,
  actorRole: UserRole | string | undefined,
  request: Partial<StageAwareRequest> & Pick<AttendanceRequest, 'user_id' | 'user_role'>,
): boolean {
  const role = normalizeRole(actorRole);
  if (role === 'team_lead') return false;
  if (getApprovalStage(request) === 'team_lead' || wasRejectedByTeamLead(request)) {
    return false;
  }
  return canReviewLeaveRequest(actorId, actorRole, request);
}

export function canDeleteLeaveRequest(
  actorId: string | undefined,
  actorRole: UserRole | string | undefined,
  request: Partial<Pick<AttendanceRequest, 'approval_stage'>> & Pick<AttendanceRequest, 'user_id' | 'status'>,
): boolean {
  const role = normalizeRole(actorRole);
  const isApplicant = Boolean(actorId && request.user_id && String(actorId) === String(request.user_id));
  const isInFlight = ['pending', 'needs_info', 'appealed'].includes(request.status);
  if (isInFlight) {
    if (isApplicant) return true;
    // Admin is strictly read-only on requests awaiting Team Lead approval
    if (getApprovalStage(request) === 'team_lead') return false;
    return role === 'admin';
  }
  return role === 'admin' || role === 'hr' || role === 'operations' || isApplicant;
}

export function reviewScopeHint(
  reviewerId: string | undefined,
  reviewerRole: UserRole | string | undefined,
  request: Partial<StageAwareRequest> & Pick<AttendanceRequest, 'user_id' | 'user_role'>,
): string | null {
  const role = normalizeRole(reviewerRole);
  const stage = getApprovalStage(request);
  const summary = getLeadApprovalSummary(request);

  if (stage === 'team_lead') {
    if (
      role === 'team_lead' &&
      reviewerId &&
      (request.approved_lead_ids || []).map(String).includes(String(reviewerId))
    ) {
      return `You approved · Waiting on ${summary.pending} other lead${summary.pending === 1 ? '' : 's'} (${summary.approved}/${summary.total})`;
    }
    if (role === 'admin') {
      return `Awaiting Team Lead (${summary.approved}/${summary.total}) · Read-only`;
    }
    if (summary.total > 0) {
      return `Awaiting Team Lead approval (${summary.approved}/${summary.total})`;
    }
    return 'Awaiting Team Lead approval';
  }

  if (wasRejectedByTeamLead(request) && request.status === 'rejected') {
    return 'Rejected at Team Lead stage';
  }

  if (stage === 'hr' && summary.total > 0 && (!request.status || ['pending', 'appealed'].includes(request.status))) {
    if (role === 'team_lead') {
      return `All ${summary.total} Team Lead${summary.total === 1 ? '' : 's'} approved · Forwarded to HR`;
    }
  }

  if (reviewerId && request.user_id && String(reviewerId) === String(request.user_id)) {
    return 'Your request — awaiting Admin / Reviewer';
  }
  const applicant = normalizeRole(request.user_role);
  if (role === 'operations' && (applicant === 'hr' || applicant === 'operations' || applicant === 'admin')) {
    return 'Needs Admin review';
  }
  return null;
}
