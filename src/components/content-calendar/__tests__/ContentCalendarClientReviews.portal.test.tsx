import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ContentCalendarItem } from '../../../types/contentCalendar';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

vi.mock('@tanstack/react-virtual', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-virtual')>();
  return {
    ...actual,
    useVirtualizer: ({ count, estimateSize }: { count: number; estimateSize: (i: number) => number }) => ({
      getVirtualItems: () =>
        Array.from({ length: count }, (_, index) => ({
          index,
          key: index,
          start: index * estimateSize(index),
          end: (index + 1) * estimateSize(index),
          size: estimateSize(index),
          lane: 0,
        })),
      getTotalSize: () => count * estimateSize(0),
      measureElement: () => {},
      measure: () => {},
    }),
  };
});

const getItems = vi.fn();
const transition = vi.fn();
vi.mock('../../../services/contentCalendarService', () => ({
  contentCalendarService: {
    getItems: (...a: unknown[]) => getItems(...a),
    transition: (...a: unknown[]) => transition(...a),
    deleteAsset: vi.fn(),
    getDrivePickerConfig: vi.fn(),
  },
}));
vi.mock('../../../context/ToastContext', () => ({ useToast: () => ({ addToast: vi.fn() }) }));
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'c1', name: 'SP Builders', role: 'client', workspace_ids: ['ws1'] } }),
}));
vi.mock('../../layout/BreadcrumbContext', () => ({ useBreadcrumb: () => ({ setTrail: vi.fn() }) }));
vi.mock('../ContentCalendarPipelineView', () => ({ ContentCalendarPipelineView: () => null }));
vi.mock('../ContentCalendarDrawer', () => ({ ContentCalendarDrawer: () => null }));

import { ContentCalendarClientReviews } from '../ContentCalendarClientReviews';
import { ContentCalendarTableView } from '../ContentCalendarTableView';

function item(over: Partial<ContentCalendarItem>): ContentCalendarItem {
  return {
    id: 'i6',
    serial: 'CSB-006',
    client_name: 'SP Builders',
    content_concept: 'Carousel',
    stage: 'Creative Client Review',
    workspace_id: 'ws1',
    attachments: [],
    ...over,
  } as unknown as ContentCalendarItem;
}

const reel = item({
  id: 'i5',
  serial: 'CSB-005',
  content_concept: 'Reel',
  attachments: [
    {
      id: 'ast_v',
      kind: 'video',
      content_type: 'video/mp4',
      filename: 'Reel.mp4',
      url: '/uploads/gdrive/DRIVEVID/Reel.mp4',
      thumbnail_url: null,
      role: 'primary',
      order: 0,
      size_bytes: 1,
      uploaded_at: '2026-10-23T00:00:00Z',
    },
  ] as unknown as ContentCalendarItem['attachments'],
});

beforeEach(() => {
  getItems.mockReset();
  transition.mockReset();
});
afterEach(() => vi.useRealTimers());

describe('client portal approvals', () => {
  it('video-only card shows a server still frame, not a black box', async () => {
    getItems.mockResolvedValue({ items: [reel], total: 1, stages_count: {} });
    render(<ContentCalendarClientReviews />);
    const img = (await screen.findByTestId('video-card-still')) as HTMLImageElement;
    expect(img.getAttribute('src')).toMatch(/\/thumbs\/gdrive\/DRIVEVID\/Reel\.mp4\?w=400$/);
    expect(screen.queryByTestId('video-placeholder')).toBeNull();
  });

  it('cards use the shared 400px cached thumb; first cards load eagerly, the rest lazily', async () => {
    const pics = [0, 1, 2, 3].map((n) =>
      item({
        id: `img${n}`,
        serial: `CSB-01${n}`,
        attachments: [
          {
            id: `ast_${n}`,
            kind: 'image',
            content_type: 'image/jpeg',
            filename: `p${n}.jpg`,
            url: `/uploads/content_calendar/img${n}/p${n}.jpg`,
            thumbnail_url: null,
            role: 'primary',
            order: 0,
            size_bytes: 4_000_000,
            uploaded_at: '2026-10-23T00:00:00Z',
          },
        ] as unknown as ContentCalendarItem['attachments'],
      }),
    );
    getItems.mockResolvedValue({ items: pics, total: 4, stages_count: {} });
    render(<ContentCalendarClientReviews />);
    const imgs = (await screen.findAllByTestId('card-thumb')) as HTMLImageElement[];
    expect(imgs).toHaveLength(4);
    for (const img of imgs) {
      expect(img.getAttribute('src')).toMatch(/\/thumbs\/content_calendar\/img\d\/p\d\.jpg\?w=400$/);
      // Never the original upload in a card.
      expect(img.getAttribute('src')).not.toMatch(/\/uploads\//);
    }
    expect(imgs.map((i) => i.getAttribute('loading'))).toEqual(['eager', 'eager', 'lazy', 'lazy']);
    expect(imgs[0].getAttribute('fetchpriority')).toBe('high');
  });

  it('always loads fresh data and refreshes when the client comes back to the tab', async () => {
    getItems.mockResolvedValueOnce({ items: [item({})], total: 1, stages_count: {} });
    render(<ContentCalendarClientReviews />);
    await screen.findByText(/CSB-006/);
    expect(getItems.mock.calls[0][1]).toEqual({ fresh: true });

    // Client requests changes from the WhatsApp review link, then returns to the portal.
    getItems.mockResolvedValue({
      items: [item({ stage: 'Creative Revision', approval_status: 'Changes Requested', revision_note: '[Client]: fix slide 2' })],
      total: 1,
      stages_count: {},
    });
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 10_000);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(getItems).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Approve$/ })).toBeNull());
    vi.restoreAllMocks();
  });

  it('request revision starts empty and shows earlier feedback as history', async () => {
    getItems.mockResolvedValue({
      items: [item({ revision_note: '[Client]: image 1 and 2 - approved' })],
      total: 1,
      stages_count: {},
    });
    render(<ContentCalendarClientReviews />);
    const btn = await screen.findByRole('button', { name: /Request revision/ });
    fireEvent.click(btn);
    const box = (await screen.findByLabelText(/Revision Feedback/)) as HTMLTextAreaElement;
    expect(box.value).toBe('');
    expect(screen.getByTestId('previous-feedback').textContent).toContain('image 1 and 2 - approved');
  });

  it('switches to read-only sheet view on the client portal', async () => {
    getItems.mockResolvedValue({
      items: [item({ content_concept: 'Portal Sheet Row', offer: 'Free Audit' })],
      total: 1,
      stages_count: {},
    });
    render(<ContentCalendarClientReviews />);
    await screen.findByText(/CSB-006/);

    const sheetTab = screen.getByRole('radio', { name: /Sheet/i });
    fireEvent.click(sheetTab);

    expect(await screen.findByText(/Viewing read-only campaign sheet/i)).toBeTruthy();
    expect(await screen.findByText('Portal Sheet Row')).toBeTruthy();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByTitle('Click to edit field')).toBeNull();
  });
});

describe('ContentCalendarTableView readOnly dual-condition', () => {
  const sampleItem = item({
    offer: 'Spring Promo',
    primary_text: 'Hello world ad copy',
  });

  it('disables selection checkboxes, inline editing, and modal save when readOnly=true', () => {
    const onSelectItem = vi.fn();
    render(
      <ContentCalendarTableView
        items={[sampleItem]}
        isLoading={false}
        onSelectItem={onSelectItem}
        readOnly
      />,
    );

    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByTitle('Click to edit field')).toBeNull();

    // Double-clicking a regular cell inspects the item instead of opening an inline editor
    const offerCell = screen.getByText('Spring Promo').closest('td')!;
    fireEvent.doubleClick(offerCell);
    expect(onSelectItem).toHaveBeenCalledWith(sampleItem);
    expect(offerCell.querySelector('input')).toBeNull();

    // Opening long-text modal shows read-only textarea with Close button only
    fireEvent.click(screen.getByText('Hello world ad copy'));
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  });

  it('preserves selection checkboxes, inline editing, and modal save when readOnly=false', () => {
    const onSelectItem = vi.fn();
    render(
      <ContentCalendarTableView
        items={[sampleItem]}
        isLoading={false}
        onSelectItem={onSelectItem}
      />,
    );

    expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(0);
    expect(screen.getAllByTitle('Click to edit field').length).toBeGreaterThan(0);

    // Double-clicking a regular cell opens inline editor instead of inspecting
    const offerCell = screen.getByText('Spring Promo').closest('td')!;
    fireEvent.doubleClick(offerCell);
    expect(onSelectItem).not.toHaveBeenCalled();
    expect(offerCell.querySelector('input')).not.toBeNull();

    // Opening long-text modal shows Save changes button
    fireEvent.click(screen.getByText('Hello world ad copy'));
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeTruthy();
  });
});
