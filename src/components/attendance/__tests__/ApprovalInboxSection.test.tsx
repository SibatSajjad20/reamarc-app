import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ApprovalInboxSection } from '../ApprovalInboxSection';
import type { AttendanceRequest } from '../../../types/attendance';

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

if (typeof window !== 'undefined') {
  (window as any).ResizeObserver = MockResizeObserver;
  if (!window.PointerEvent) {
    (window as any).PointerEvent = class extends MouseEvent {};
  }
}

vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({
    user: {
      id: 'hr_1',
      email: 'hr@acme.com',
      name: 'HR Admin',
      role: 'hr',
    },
    role: 'hr',
    isAuthenticated: true,
  }),
}));

vi.mock('../../../context/ToastContext', () => ({
  useToast: () => ({
    addToast: vi.fn(),
    removeToast: vi.fn(),
  }),
}));

vi.mock('../../../hooks/useMemberAvatars', () => ({
  useMemberAvatars: () => ({
    getAvatarUrl: () => null,
    members: [],
  }),
}));

const makeRequest = (overrides: Partial<AttendanceRequest> & { id: string }): AttendanceRequest => ({
  user_id: 'u_1',
  user_name: 'Alice Khan',
  department: 'Engineering',
  request_type: 'leave',
  leave_category: 'casual',
  start_date: '2026-12-10',
  end_date: '2026-12-10',
  reason: 'Family appointment',
  status: 'pending',
  created_at: '2026-12-10T09:00:00+00:00',
  ...overrides,
});

describe('ApprovalInboxSection search & filtering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not crash when searching across requests with null user_name, department, or reason', () => {
    const requests: AttendanceRequest[] = [
      makeRequest({
        id: 'req_1',
        user_name: 'Zainab Ali',
        department: 'Design',
        reason: 'Medical checkup',
      }),
      // Backend LeaveResponse allows Optional[str] = None for user_name, department, and reason
      makeRequest({
        id: 'req_2',
        user_name: null as unknown as string,
        department: null as unknown as string,
        reason: null as unknown as string,
        request_type: 'overtime',
      }),
      makeRequest({
        id: 'req_3',
        user_name: 'Bilal Ahmed',
        department: null as unknown as string,
        reason: null as unknown as string,
        request_type: 'wfh',
      }),
    ];

    render(
      <ApprovalInboxSection
        requests={requests}
        onRefresh={vi.fn()}
        canReview={true}
      />,
    );

    const searchInput = screen.getByPlaceholderText('Search applicant / reason...');
    expect(screen.getByText('3 requests displayed')).toBeTruthy();

    // Searching a name that doesn't match the null-field rows must evaluate every field without throwing
    fireEvent.change(searchInput, { target: { value: 'Zainab' } });
    expect(screen.getByText('1 requests displayed')).toBeTruthy();
    expect(screen.getByText('Zainab Ali')).toBeTruthy();
    expect(screen.queryByText('Bilal Ahmed')).toBeNull();

    // Searching an applicant whose own department and reason are null still matches by name
    fireEvent.change(searchInput, { target: { value: 'bilal' } });
    expect(screen.getByText('1 requests displayed')).toBeTruthy();
    expect(screen.getByText('Bilal Ahmed')).toBeTruthy();

    // Searching a non-matching term cleanly renders the empty state instead of throwing
    fireEvent.change(searchInput, { target: { value: 'nonexistent' } });
    expect(screen.getByText('0 requests displayed')).toBeTruthy();
    expect(screen.getByText('No requests found')).toBeTruthy();
  });

  it('matches by department, reason, and clarification fields and handles null status safely', () => {
    const requests: AttendanceRequest[] = [
      makeRequest({
        id: 'req_a',
        user_name: 'Sara Malik',
        department: 'Finance',
        reason: 'Audit prep',
        status: 'approved',
      }),
      makeRequest({
        id: 'req_b',
        user_name: 'Omar Farooq',
        department: 'Operations',
        reason: null as unknown as string,
        clarification_prompt: 'Please share ticket ID',
        status: null as unknown as AttendanceRequest['status'],
      }),
    ];

    render(
      <ApprovalInboxSection
        requests={requests}
        onRefresh={vi.fn()}
        canReview={true}
      />,
    );

    const searchInput = screen.getByPlaceholderText('Search applicant / reason...');

    // Match by department
    fireEvent.change(searchInput, { target: { value: 'finance' } });
    expect(screen.getByText('1 requests displayed')).toBeTruthy();
    expect(screen.getByText('Sara Malik')).toBeTruthy();

    // Match by clarification_prompt on a record with null reason & null status
    fireEvent.change(searchInput, { target: { value: 'ticket id' } });
    expect(screen.getByText('1 requests displayed')).toBeTruthy();
    expect(screen.getByText('Omar Farooq')).toBeTruthy();

    // Clear search and filter by status when a row has null status
    fireEvent.change(searchInput, { target: { value: '' } });
    fireEvent.click(screen.getByRole('radio', { name: /Approved/i }));
    expect(screen.getByText('1 requests displayed')).toBeTruthy();
    expect(screen.getByText('Sara Malik')).toBeTruthy();
  });
});
