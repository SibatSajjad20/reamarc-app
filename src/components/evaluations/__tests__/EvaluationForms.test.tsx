import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TeamEvaluationForm } from '../TeamEvaluationForm';
import { SelfEvaluationForm } from '../SelfEvaluationForm';

describe('EvaluationForms', () => {
  it('TeamEvaluationForm updates heading, Team Lead labels, read-only fields, and omits HR Review, Signatures, and Attendance Summary', () => {
    render(
      <TeamEvaluationForm
        locked={false}
        answers={{
          supervisor_name: 'Lina Team Lead',
          supervisor_designation: 'Delivery Lead',
          period_from: '2026-12-01',
          period_to: '2026-12-31',
          members: [
            {
              user_id: 'u1',
              full_name: 'Member One',
              ratings: {},
              comments: {},
              achievements: [''],
              strengths: [''],
              improvements: [{ area: '', action: '' }],
            },
          ],
        }}
        onChange={() => undefined}
      />
    );

    expect(screen.getByText('Team Performance Evaluation Report')).toBeTruthy();
    expect(screen.queryByText('Employee Performance Evaluation Report')).toBeNull();
    expect(screen.queryByText(/supervisor/i)).toBeNull();

    expect(screen.getByText('Form & Team Lead Details')).toBeTruthy();
    expect(screen.getByText('Team Lead Recommendation & Comments')).toBeTruthy();

    const refInput = screen.getByDisplayValue('RDS/PE/2026/12') as HTMLInputElement;
    const nameInput = screen.getByDisplayValue('Lina Team Lead') as HTMLTextAreaElement;
    const desigInput = screen.getByDisplayValue('Delivery Lead') as HTMLTextAreaElement;
    const fromBtn = screen.getByText(/Dec 1, 2026/).closest('button') as HTMLButtonElement;
    const toBtn = screen.getByText(/Dec 31, 2026/).closest('button') as HTMLButtonElement;

    expect(refInput.disabled).toBe(true);
    expect(nameInput.disabled).toBe(true);
    expect(desigInput.disabled).toBe(true);
    expect(fromBtn.disabled).toBe(true);
    expect(toBtn.disabled).toBe(true);

    // No native date inputs or native select elements remain
    expect(document.querySelectorAll('input[type="date"]').length).toBe(0);
    expect(document.querySelectorAll('select').length).toBe(0);

    expect(screen.queryByText(/HR Review/i)).toBeNull();
    expect(screen.queryByText(/Signatures/i)).toBeNull();
    expect(screen.queryByText(/Attendance & Conduct Summary/i)).toBeNull();
    expect(screen.queryByText('Working days')).toBeNull();
    expect(screen.queryByText('Days present')).toBeNull();
    expect(screen.queryByText('Leave taken')).toBeNull();
    expect(screen.queryByText('Late arrivals')).toBeNull();
    expect(screen.queryByText('Unapproved absences')).toBeNull();
    expect(screen.queryByText('Warnings issued')).toBeNull();
  });

  it('SelfEvaluationForm omits Sign-off / Signatures section', () => {
    render(
      <SelfEvaluationForm
        locked={false}
        answers={{
          full_name: 'Emp One',
          period_from: '2026-12-01',
          period_to: '2026-12-31',
        }}
        onChange={() => undefined}
      />
    );

    expect(screen.queryByText(/10\. Sign-off/i)).toBeNull();
    expect(screen.queryByText('Sign-off')).toBeNull();
    expect(screen.queryByText(/Signature/i)).toBeNull();
  });
});
