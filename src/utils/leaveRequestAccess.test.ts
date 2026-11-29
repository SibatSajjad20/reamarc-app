import { describe, expect, it } from 'vitest';
import {
  canAskInfoOnLeaveRequest,
  canDeleteLeaveRequest,
  canEditLeaveStatus,
  canReviewLeaveRequest,
  getApprovalStage,
  getLeadApprovalSummary,
  reviewScopeHint,
} from './leaveRequestAccess';

const makeReq = (overrides: Record<string, any> = {}) => ({
  user_id: 'tm_1',
  user_role: 'team_member',
  status: 'pending' as const,
  approval_stage: 'team_lead' as const,
  required_lead_ids: ['tl_1', 'tl_2', 'tl_3'],
  approved_lead_ids: ['tl_1', 'tl_2'],
  lead_approvals: [
    { lead_id: 'tl_1', lead_name: 'Lead 1', departments: ['Creative'], status: 'approved', decided_at: '2026-11-29T08:00:00Z' },
    { lead_id: 'tl_2', lead_name: 'Lead 2', departments: ['Content'], status: 'approved', decided_at: '2026-11-29T09:00:00Z' },
    { lead_id: 'tl_3', lead_name: 'Lead 3', departments: ['Website'], status: 'pending', decided_at: null },
  ],
  lead_approval_completed_at: null,
  rejected_at_stage: null,
  ...overrides,
});

describe('leaveRequestAccess multi-lead workflow', () => {
  it('allows pending assigned Team Lead to review, blocks already-approved lead and unrelated lead', () => {
    const req = makeReq();
    expect(canReviewLeaveRequest('tl_3', 'team_lead', req)).toBe(true);
    expect(canReviewLeaveRequest('tl_1', 'team_lead', req)).toBe(false);
    expect(canReviewLeaveRequest('tl_seo', 'team_lead', req)).toBe(false);
    expect(canAskInfoOnLeaveRequest('team_lead')).toBe(false);
    expect(canEditLeaveStatus('tl_3', 'team_lead', req)).toBe(false);
  });

  it('keeps Admin strictly read-only during Team Lead stage and blocks HR/Ops', () => {
    const req = makeReq();
    expect(canReviewLeaveRequest('admin_1', 'admin', req)).toBe(false);
    expect(canEditLeaveStatus('admin_1', 'admin', req)).toBe(false);
    expect(canDeleteLeaveRequest('admin_1', 'admin', req)).toBe(false);
    expect(canReviewLeaveRequest('hr_1', 'hr', req)).toBe(false);
    expect(canReviewLeaveRequest('ops_1', 'operations', req)).toBe(false);
    expect(reviewScopeHint('admin_1', 'admin', req)).toContain('2/3');
    expect(reviewScopeHint('admin_1', 'admin', req)).toContain('Read-only');
  });

  it('blocks Admin/HR edit-status override after Team Lead rejection', () => {
    const rejected = makeReq({
      status: 'rejected',
      approval_stage: 'completed',
      rejected_at_stage: 'team_lead',
    });
    expect(canReviewLeaveRequest('admin_1', 'admin', rejected)).toBe(false);
    expect(canEditLeaveStatus('admin_1', 'admin', rejected)).toBe(false);
    expect(canEditLeaveStatus('hr_1', 'hr', rejected)).toBe(false);
    expect(reviewScopeHint('admin_1', 'admin', rejected)).toBe('Rejected at Team Lead stage');
  });

  it('allows HR/Ops/Admin review once promoted to HR stage (and for legacy docs)', () => {
    const hrStage = makeReq({
      approval_stage: 'hr',
      approved_lead_ids: ['tl_1', 'tl_2', 'tl_3'],
      lead_approval_completed_at: '2026-11-29T10:00:00Z',
    });
    expect(canReviewLeaveRequest('hr_1', 'hr', hrStage)).toBe(true);
    expect(canReviewLeaveRequest('admin_1', 'admin', hrStage)).toBe(true);
    expect(canReviewLeaveRequest('tl_3', 'team_lead', hrStage)).toBe(false);
    expect(canAskInfoOnLeaveRequest('hr')).toBe(true);

    const legacy = { user_id: 'tm_1', user_role: 'team_member', status: 'pending' as const };
    expect(getApprovalStage(legacy)).toBe('hr');
    expect(canReviewLeaveRequest('hr_1', 'hr', legacy)).toBe(true);
  });

  it('computes accurate lead approval counts and hints', () => {
    const req = makeReq();
    expect(getLeadApprovalSummary(req)).toEqual({ total: 3, approved: 2, rejected: 0, pending: 1 });
    expect(reviewScopeHint('tl_1', 'team_lead', req)).toContain('You approved');
    expect(reviewScopeHint('tl_1', 'team_lead', req)).toContain('1 other lead');
  });
});
