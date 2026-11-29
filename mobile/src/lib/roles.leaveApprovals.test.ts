import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canReviewRequests, canReviewTeamLeaveRequests } from './roles.ts';

describe('mobile canReviewTeamLeaveRequests', () => {
  it('allows Team Leads with attendance access while preserving canReviewRequests for HR/Admin/Ops', () => {
    const creativeLead = {
      role: 'team_lead',
      department: 'Creative',
      permissions: { modules: { attendance: true } },
    };
    assert.equal(canReviewRequests(creativeLead), false);
    assert.equal(canReviewTeamLeaveRequests(creativeLead), true);
  });

  it('denies Team Leads when attendance module is disabled for the company or user', () => {
    const salesLead = {
      role: 'team_lead',
      department: 'Sales',
      permissions: { modules: { attendance: false } },
    };
    assert.equal(canReviewTeamLeaveRequests(salesLead), false);

    const companyNoAtt = {
      role: 'team_lead',
      company_modules: ['sales', 'active_clients'],
      permissions: { modules: { attendance: true } },
    };
    assert.equal(canReviewTeamLeaveRequests(companyNoAtt), false);
  });

  it('denies regular team members and clients', () => {
    assert.equal(canReviewTeamLeaveRequests({ role: 'team_member' }), false);
    assert.equal(canReviewTeamLeaveRequests({ role: 'client' }), false);
  });

  it('allows HR, Admin, Operations when attendance module is enabled', () => {
    assert.equal(canReviewTeamLeaveRequests({ role: 'hr' }), true);
    assert.equal(canReviewTeamLeaveRequests({ role: 'admin' }), true);
    assert.equal(canReviewTeamLeaveRequests({ role: 'operations' }), true);
  });
});
