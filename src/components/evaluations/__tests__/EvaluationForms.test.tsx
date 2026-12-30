import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TeamEvaluationForm } from '../TeamEvaluationForm';
import { SelfEvaluationForm } from '../SelfEvaluationForm';
import { EvaluationSettingsPanel } from '../EvaluationSettingsPanel';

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

  it('TeamEvaluationForm explains optionality when no team members are assigned', () => {
    render(
      <TeamEvaluationForm
        locked={false}
        answers={{
          supervisor_name: 'Solo Lead',
          period_from: '2026-12-01',
          period_to: '2026-12-31',
          members: [],
        }}
        onChange={() => undefined}
      />
    );

    expect(screen.getByText('No team members assigned')).toBeTruthy();
    expect(screen.getByText(/optional when you have no assigned team members/i)).toBeTruthy();
  });

  it('EvaluationSettingsPanel lets admin add a team lead, assign members, and save an empty-team lead', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onRefresh = vi.fn().mockResolvedValue(undefined);

    render(
      <EvaluationSettingsPanel
        loading={false}
        saving={false}
        onSave={onSave}
        onRefresh={onRefresh}
        settings={{
          configured: false,
          team_leads: [{ lead_user_id: 'u1', member_ids: [] }],
          people: [
            { id: 'u1', full_name: 'Ali Lead', role: 'team_lead', department: 'Engineering' },
            { id: 'u2', full_name: 'Sana Member', role: 'team_member', department: 'Engineering' },
            { id: 'u3', full_name: 'Zara Solo', role: 'team_member', department: 'Design' },
          ],
        }}
      />
    );

    expect(screen.getByText('0 members · Optional')).toBeTruthy();

    // Assign Sana Member under Ali Lead
    fireEvent.click(screen.getByRole('button', { name: /Manage members/i }));
    fireEvent.click(screen.getByRole('button', { name: /Sana Member/i }));

    // Add Zara Solo as a second team lead and also assign Sana Member under Zara (multi-lead)
    const select = screen.getByLabelText('Select employee to add as team lead');
    fireEvent.change(select, { target: { value: 'u3' } });
    fireEvent.click(screen.getByRole('button', { name: /Add team lead/i }));
    const sanaOption = screen.getByRole('button', { name: /Also under: Ali Lead/i });
    expect(sanaOption).toBeTruthy();
    fireEvent.click(sanaOption);

    // Save settings
    fireEvent.click(screen.getByRole('button', { name: /Save settings/i }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith([
        { lead_user_id: 'u1', member_ids: ['u2'] },
        { lead_user_id: 'u3', member_ids: ['u2'] },
      ]);
    });
  });
});
