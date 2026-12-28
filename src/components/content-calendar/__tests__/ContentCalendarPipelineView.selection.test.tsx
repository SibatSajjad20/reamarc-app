import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ContentCalendarItem, PipelineStage } from '../../../types/contentCalendar';
import { ContentCalendarPipelineView } from '../ContentCalendarPipelineView';

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 140,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        start: index * 140,
        size: 140,
        key: index,
      })),
    measureElement: () => undefined,
  }),
}));

vi.mock('../../../context/ToastContext', () => ({
  useToast: () => ({ addToast: () => undefined }),
}));
vi.mock('../../ui/ConfirmProvider', () => ({
  usePrompt: () => async () => null,
}));
vi.mock('../../../hooks/useClientLookup', () => ({
  useResolvedClient: () => () => null,
}));
vi.mock('../../../hooks/useMemberAvatars', () => ({
  useMemberAvatars: () => ({ getAvatarUrl: () => undefined }),
}));

function makeItem(
  overrides: Partial<ContentCalendarItem> & Pick<ContentCalendarItem, 'id' | 'serial' | 'stage'>,
): ContentCalendarItem {
  return {
    client_name: 'Apex Transfers LLC',
    campaign_type: 'SMM',
    creative_type: 'Static',
    content_type: 'Scheduled',
    creative_category: 'Organic Creative',
    content_pillar: 'Brand',
    content_concept: `Concept ${overrides.serial}`,
    offer: 'None',
    cta: 'Learn More',
    approval_status: 'Content Draft',
    setup_status: 'Not Started',
    created_at: '2026-10-01T10:00:00Z',
    updated_at: '2026-10-01T10:00:00Z',
    ...overrides,
  };
}

const STAGES: PipelineStage[] = ['Content', 'Content Internal Review', 'Posted'];

describe('ContentCalendarPipelineView selection checkboxes', () => {
  it('toggles card selection without opening the item drawer', () => {
    const onSelectItem = vi.fn();
    const onSelectionMetaChange = vi.fn();
    const items = [
      makeItem({ id: 'id-1', serial: 'CAT-001', stage: 'Content' }),
      makeItem({ id: 'id-2', serial: 'CAT-002', stage: 'Content' }),
    ];

    render(
      <ContentCalendarPipelineView
        items={items}
        stages={STAGES}
        actor={{ id: 'u1', role: 'admin', is_active: true }}
        onSelectItem={onSelectItem}
        onTransition={async () => undefined}
        onSelectionMetaChange={onSelectionMetaChange}
      />,
    );

    const cb = screen.getByRole('checkbox', { name: 'Select CAT-001' });
    fireEvent.click(cb);

    expect(onSelectItem).not.toHaveBeenCalled();
    expect(onSelectionMetaChange).toHaveBeenLastCalledWith({
      selectedIds: ['id-1'],
      visibleIds: ['id-1', 'id-2'],
    });
  });

  it('selects and deselects all cards in a stage via the column header checkbox', () => {
    const onSelectionMetaChange = vi.fn();
    const items = [
      makeItem({ id: 'id-1', serial: 'CAT-001', stage: 'Content' }),
      makeItem({ id: 'id-2', serial: 'CAT-002', stage: 'Content' }),
      makeItem({ id: 'id-3', serial: 'CAT-003', stage: 'Posted' }),
    ];

    render(
      <ContentCalendarPipelineView
        items={items}
        stages={STAGES}
        actor={{ id: 'u1', role: 'admin', is_active: true }}
        onSelectItem={() => undefined}
        onTransition={async () => undefined}
        onSelectionMetaChange={onSelectionMetaChange}
      />,
    );

    const stageCb = screen.getByRole('checkbox', { name: 'Select all in Content' });
    fireEvent.click(stageCb);
    expect(onSelectionMetaChange).toHaveBeenLastCalledWith({
      selectedIds: ['id-1', 'id-2'],
      visibleIds: ['id-1', 'id-2', 'id-3'],
    });

    fireEvent.click(stageCb);
    expect(onSelectionMetaChange).toHaveBeenLastCalledWith({
      selectedIds: [],
      visibleIds: ['id-1', 'id-2', 'id-3'],
    });
  });

  it('clears selection when clearSelectionKey increments and hides checkboxes for view_only', () => {
    const onSelectionMetaChange = vi.fn();
    const items = [makeItem({ id: 'id-1', serial: 'CAT-001', stage: 'Content' })];

    const { rerender } = render(
      <ContentCalendarPipelineView
        items={items}
        stages={STAGES}
        actor={{ id: 'u1', role: 'admin', is_active: true }}
        onSelectItem={() => undefined}
        onTransition={async () => undefined}
        onSelectionMetaChange={onSelectionMetaChange}
        clearSelectionKey={0}
      />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select CAT-001' }));
    expect(onSelectionMetaChange).toHaveBeenLastCalledWith({
      selectedIds: ['id-1'],
      visibleIds: ['id-1'],
    });

    rerender(
      <ContentCalendarPipelineView
        items={items}
        stages={STAGES}
        actor={{ id: 'u1', role: 'admin', is_active: true }}
        onSelectItem={() => undefined}
        onTransition={async () => undefined}
        onSelectionMetaChange={onSelectionMetaChange}
        clearSelectionKey={1}
      />,
    );

    expect(onSelectionMetaChange).toHaveBeenLastCalledWith({
      selectedIds: [],
      visibleIds: ['id-1'],
    });

    rerender(
      <ContentCalendarPipelineView
        items={items}
        stages={STAGES}
        actor={{ id: 'u2', role: 'operations', is_active: true }}
        onSelectItem={() => undefined}
        onTransition={async () => undefined}
      />,
    );

    expect(screen.queryByRole('checkbox', { name: 'Select CAT-001' })).toBeNull();
  });

  it('toggles card selection when clicking anywhere on the card in isSelectMode', () => {
    const onSelectItem = vi.fn();
    const onSelectionMetaChange = vi.fn();
    const items = [makeItem({ id: 'id-1', serial: 'CAT-001', stage: 'Content' })];

    render(
      <ContentCalendarPipelineView
        items={items}
        stages={STAGES}
        actor={{ id: 'u1', role: 'admin', is_active: true }}
        onSelectItem={onSelectItem}
        onTransition={async () => undefined}
        onSelectionMetaChange={onSelectionMetaChange}
        isSelectMode
      />,
    );

    fireEvent.click(screen.getByText('Concept CAT-001'));
    expect(onSelectItem).not.toHaveBeenCalled();
    expect(onSelectionMetaChange).toHaveBeenLastCalledWith({
      selectedIds: ['id-1'],
      visibleIds: ['id-1'],
    });
  });

  it('drags all selected cards together when dropping a selected card onto a stage column', () => {
    const onTransition = vi.fn(async () => undefined);
    const onBulkStageMove = vi.fn(async () => undefined);
    const items = [
      makeItem({ id: 'id-1', serial: 'CAT-001', stage: 'Content' }),
      makeItem({ id: 'id-2', serial: 'CAT-002', stage: 'Content' }),
    ];

    render(
      <ContentCalendarPipelineView
        items={items}
        stages={STAGES}
        actor={{ id: 'u1', role: 'admin', is_active: true }}
        onSelectItem={() => undefined}
        onTransition={onTransition}
        onBulkStageMove={onBulkStageMove}
      />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select CAT-001' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select CAT-002' }));

    const cardEl = screen.getByText('Concept CAT-001').closest('[draggable="true"]')!;
    const dataTransfer = {
      setData: vi.fn(),
      effectAllowed: 'move',
      dropEffect: 'move',
    };
    fireEvent.dragStart(cardEl, { dataTransfer });

    const targetHeader = screen.getByText('Content Internal Review');
    const targetColumn = targetHeader.closest('.w-\\[280px\\]')!;
    fireEvent.drop(targetColumn, { dataTransfer });

    expect(onBulkStageMove).toHaveBeenCalledWith('Content Internal Review', ['id-1', 'id-2']);
    expect(onTransition).not.toHaveBeenCalled();
  });
});
