import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContentCalendarItem } from '../../../types/contentCalendar';
import { ContentCalendarBulkUpdateModal } from '../ContentCalendarBulkUpdateModal';

const bulkUpdate = vi.fn();

vi.mock('../../../services/contentCalendarService', () => ({
  contentCalendarService: {
    bulkUpdate: (...args: unknown[]) => bulkUpdate(...args),
  },
}));

const addToast = vi.fn();
vi.mock('../../../context/ToastContext', () => ({
  useToast: () => ({ addToast }),
}));
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'admin', role: 'admin', is_active: true } }),
}));

(globalThis as any).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const item = {
  id: 'cc_1',
  serial: 'CTST-001',
  client_name: 'Example Co',
  campaign_type: 'Launch',
  creative_type: 'Video',
  content_type: 'Scheduled',
  creative_category: 'Organic Creative',
  content_pillar: 'Product',
  content_concept: 'Concept 1',
  offer: 'Sample Pack',
  cta: 'Learn More',
  approval_status: 'Content Draft',
  setup_status: 'Not Started',
  stage: 'Content',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
} as ContentCalendarItem;

describe('ContentCalendarBulkUpdateModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    bulkUpdate.mockResolvedValue({
      updated_count: 1,
      updated_ids: ['cc_1'],
      skipped: [],
      job_id: 'job_1',
      can_revert: true,
      fields: ['offer'],
    });
  });

  it('does not send unchecked fields', async () => {
    render(
      <ContentCalendarBulkUpdateModal
        isOpen
        onClose={() => undefined}
        onSuccess={() => undefined}
        selectedItems={[item]}
        constants={{
          campaign_types: [],
          creative_types: [],
          content_pillars: [],
          offers: ['Sample Pack', 'Refer & Earn'],
          ctas: [],
          approval_statuses: [],
          setup_statuses: ['Not Started', 'In Setup'],
          pipeline_stages: [],
        }}
        activeClients={[{ id: 'ws1', name: 'Example Co' }]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Apply to 1/i }));
    expect(bulkUpdate).not.toHaveBeenCalled();
    expect(addToast).toHaveBeenCalled();
  });

  it('sends only ticked fields', async () => {
    render(
      <ContentCalendarBulkUpdateModal
        isOpen
        onClose={() => undefined}
        onSuccess={() => undefined}
        selectedItems={[item]}
        constants={{
          campaign_types: [],
          creative_types: [],
          content_pillars: [],
          offers: ['Sample Pack', 'Refer & Earn'],
          ctas: [],
          approval_statuses: [],
          setup_statuses: ['Not Started', 'In Setup'],
          pipeline_stages: [],
        }}
        activeClients={[{ id: 'ws1', name: 'Example Co' }]}
      />,
    );

    fireEvent.click(screen.getByLabelText('Notes'));
    fireEvent.change(screen.getByPlaceholderText('New notes'), { target: { value: 'Team update' } });
    fireEvent.click(screen.getByRole('button', { name: /Apply to 1/i }));

    await waitFor(() => expect(bulkUpdate).toHaveBeenCalled());
    expect(bulkUpdate.mock.calls[0][0]).toMatchObject({
      ids: ['cc_1'],
      changes: { notes: 'Team update' },
      notes_mode: 'replace',
      merge_policy: 'overwrite',
    });
  });
});
