import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Task, TaskAttachment } from '@/types/task';
import { taskService } from '@/services/taskService';
import { TaskShareModal } from '../TaskShareModal';
import { TaskDialog } from '../TaskDialog';

const { mockAddToast, mockPrompt, mockConfirm } = vi.hoisted(() => ({
  mockAddToast: vi.fn(),
  mockPrompt: vi.fn(),
  mockConfirm: vi.fn(),
}));

class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(globalThis as any).ResizeObserver = MockResizeObserver;

vi.mock('@/hooks/useMemberAvatars', () => ({
  useMemberAvatars: () => ({ getAvatarUrl: () => null }),
}));
vi.mock('@/hooks/useWorkspaces', () => ({
  useWorkspaces: () => ({ workspaces: [] }),
}));
vi.mock('@/context/ToastContext', () => ({
  useToast: () => ({ addToast: mockAddToast }),
}));
vi.mock('@/components/ui/ConfirmProvider', () => ({
  useConfirm: () => mockConfirm,
  usePrompt: () => mockPrompt,
}));
vi.mock('@/hooks/useUnsavedChangesGuard', () => ({
  useUnsavedChangesGuard: () => ({ confirmDiscard: async () => true }),
}));
vi.mock('@/services/taskService', () => ({
  taskService: {
    getComments: vi.fn().mockResolvedValue({ items: [] }),
    getAttachments: vi.fn().mockResolvedValue({ items: [] }),
    getActivity: vi.fn().mockResolvedValue({ items: [] }),
    getTask: vi.fn().mockResolvedValue(null),
    getAssignable: vi.fn().mockResolvedValue({ items: [] }),
    getMentionable: vi.fn().mockResolvedValue({ items: [] }),
    getTaskLogs: vi.fn().mockResolvedValue([]),
  },
}));

const BASE_TASK: Task = {
  id: 'task-99',
  serial: 'TSK-099',
  title: 'Launch Q4 Campaign Brief',
  description: '<p>Finalize <b>copy</b> and creative assets.</p>',
  status: 'in_progress',
  priority: 'high',
  assignee_id: 'u-1',
  assignee_name: 'Hina',
  assigner_name: 'Omar',
  department: 'Content',
  due_date: '2026-12-20',
  checklist: [{ id: 'c1', text: 'Proofread headlines', done: true }],
};

describe('TaskShareModal', () => {
  const writeText = vi.fn();
  const windowOpen = vi.fn();

  beforeEach(() => {
    writeText.mockResolvedValue(undefined);
    windowOpen.mockReturnValue(null);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    Object.defineProperty(navigator, 'share', {
      value: undefined,
      configurable: true,
    });
    vi.spyOn(window, 'open').mockImplementation(windowOpen);
  });

  afterEach(() => {
    cleanup();
    writeText.mockReset();
    windowOpen.mockReset();
    mockAddToast.mockReset();
    vi.mocked(taskService.getTask).mockReset().mockResolvedValue(null as any);
    vi.mocked(taskService.getAttachments).mockReset().mockResolvedValue({ items: [] });
    vi.restoreAllMocks();
  });

  it('renders link bar, copies link & formatted text, switches tabs, and opens WhatsApp', async () => {
    const attachments: TaskAttachment[] = [
      {
        id: 'att-1',
        task_id: 'task-99',
        kind: 'link',
        name: 'Deck',
        url: 'https://docs.example.com/deck',
        created_at: '2026-12-10T00:00:00Z',
      },
    ];

    render(
      <TaskShareModal
        task={BASE_TASK}
        attachments={attachments}
        isOpen
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId('task-share-url').textContent).toContain('/tasks?task=task-99');
    expect(screen.getByTestId('task-share-preview').textContent).toContain(
      '*TSK-099 — Launch Q4 Campaign Brief*',
    );
    expect(screen.getByTestId('task-share-preview').textContent).toContain(
      '1. Deck: https://docs.example.com/deck',
    );

    // Copy direct link
    fireEvent.click(screen.getByTestId('task-share-copy-link'));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('/tasks?task=task-99'));
    });

    // Open in WhatsApp
    fireEvent.click(screen.getByTestId('task-share-open-whatsapp'));
    expect(windowOpen).toHaveBeenCalledWith(
      expect.stringMatching(/^https:\/\/api\.whatsapp\.com\/send\?text=/),
      '_blank',
      'noopener,noreferrer',
    );

    // Switch to Quick ping
    fireEvent.click(screen.getByTestId('task-share-tab-quick'));
    expect(screen.getByTestId('task-share-preview').textContent).not.toContain('*Description:*');
    expect(screen.getByTestId('task-share-open-whatsapp')).toBeTruthy();

    // Switch to Full brief (WhatsApp button hidden)
    fireEvent.click(screen.getByTestId('task-share-tab-full'));
    expect(screen.getByTestId('task-share-preview').textContent).toContain(
      'TASK BRIEF: [TSK-099] Launch Q4 Campaign Brief',
    );
    expect(screen.queryByTestId('task-share-open-whatsapp')).toBeNull();

    // Copy all text
    fireEvent.click(screen.getByTestId('task-share-copy-text'));
    await waitFor(() => {
      expect(writeText).toHaveBeenLastCalledWith(
        expect.stringContaining('TASK BRIEF: [TSK-099] Launch Q4 Campaign Brief'),
      );
    });
  });

  it('hydrates attachments when opened from a lightweight list task', async () => {
    vi.mocked(taskService.getAttachments).mockResolvedValue({
      items: [
        {
          id: 'att-2',
          task_id: 'task-99',
          kind: 'drive',
          name: 'Brief Doc',
          url: 'https://drive.google.com/file/d/xyz',
          created_at: '2026-12-10T00:00:00Z',
        },
      ],
    });

    render(
      <TaskShareModal
        task={{ ...BASE_TASK, attachments_count: 1 }}
        isOpen
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(taskService.getAttachments).toHaveBeenCalledWith('task-99');
      expect(screen.getByTestId('task-share-preview').textContent).toContain(
        '1. Brief Doc: https://drive.google.com/file/d/xyz',
      );
    });
  });

  it('wires Copy link and Share buttons in TaskDialog header for existing tasks only', async () => {
    const { rerender } = render(
      <TaskDialog
        open
        task={null}
        actor={{ id: 'u-1', role: 'team_lead', primary_department: 'Content' }}
        assignable={[{ id: 'u-1', name: 'Hina', department: 'Content', role: 'team_member' }]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    // Create mode: no Share / Copy link buttons
    expect(screen.queryByTestId('task-dialog-share')).toBeNull();
    expect(screen.queryByTestId('task-dialog-copy-link')).toBeNull();

    // Existing task: both buttons present, Share opens TaskShareModal
    rerender(
      <TaskDialog
        open
        task={BASE_TASK}
        actor={{ id: 'u-1', role: 'team_lead', primary_department: 'Content' }}
        assignable={[{ id: 'u-1', name: 'Hina', department: 'Content', role: 'team_member' }]}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('task-dialog-copy-link'));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('/tasks?task=task-99'));
    });

    fireEvent.click(screen.getByTestId('task-dialog-share'));
    expect(await screen.findByTestId('task-share-modal')).toBeTruthy();
  });
});
