import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  RotateCcw,
  LayoutGrid,
  Inbox,
  Table,
  Search,
  RefreshCw,
  Image as ImageIcon,
  Play,
  ExternalLink,
  Eye,
  Link2,
  Film,
} from 'lucide-react';
import { contentCalendarService } from '../../services/contentCalendarService';
import type { ContentCalendarItem, CreativeAsset } from '../../types/contentCalendar';
import { PIPELINE_STAGES } from '../../types/contentCalendar';
import { useToast } from '../../context/ToastContext';
import { useAuth } from '../../context/AuthContext';
import { useBreadcrumb } from '../layout/BreadcrumbContext';
import { safeHttpUrl } from '../../utils/safeHttpUrl';
import { getBackendFileUrl, getThumbUrl, getVideoStillUrl, isRealThumbnailUrl } from '../../utils/fileUrl';
import { PageHeader } from '../ui/PageHeader';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import { StatusPill } from '../ui/StatusPill';
import { EmptyState } from '../ui/EmptyState';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '../ui/dialog';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs';
import { SegmentedControl } from '../ui/SegmentedControl';
import { InstagramIcon, FacebookIcon, GoogleIcon, TikTokIcon, LinkedInIcon, MetaIcon } from '../ui/brand-icons';
// Only needed after a tap (pipeline toggle, detail dialog, specs drawer). Loading them
// up front put ~250 KB in front of the first thumbnails on a phone.
const ContentCalendarPipelineView = lazy(() =>
  import('./ContentCalendarPipelineView').then((m) => ({ default: m.ContentCalendarPipelineView })),
);
const ContentCalendarTableView = lazy(() =>
  import('./ContentCalendarTableView').then((m) => ({ default: m.ContentCalendarTableView })),
);
const ContentCalendarDrawer = lazy(() =>
  import('./ContentCalendarDrawer').then((m) => ({ default: m.ContentCalendarDrawer })),
);
const CreativeAssetGallery = lazy(() =>
  import('./CreativeAssetGallery').then((m) => ({ default: m.CreativeAssetGallery })),
);
import type { StageAction } from '../../utils/contentCalendarWorkflow';
import { cn } from '../../lib/utils';
import { isConstrainedNetwork } from '../../routes/lazyViews';
import { GenerateReportButton } from './report/GenerateReportButton';

type ViewMode = 'approvals' | 'pipeline' | 'sheet';
type ReviewFilter = 'pending' | 'approved' | 'revision';

function pickPreviewAsset(attachments?: CreativeAsset[]): CreativeAsset | null {
  if (!attachments || attachments.length === 0) return null;
  return (
    attachments.find((a) => a.kind === 'image') ||
    attachments.find((a) => a.kind === 'video') ||
    attachments.find((a) => a.kind === 'link') ||
    attachments[0] ||
    null
  );
}

/**
 * Card previews use the same 400px WebP the staff pipeline and review links use,
 * so the server and browser caches are already warm (800px was a separate, cold
 * cache entry and ~3x the bytes on a phone).
 */
export const CARD_THUMB_WIDTH = 400;
/** Cards above the fold on a phone load at once; the rest load as they scroll in. */
export const EAGER_CARD_COUNT = 2;

export function resolveAssetSrc(asset: CreativeAsset | null | undefined): string {
  if (!asset) return '';
  const thumb = isRealThumbnailUrl(asset.thumbnail_url) ? asset.thumbnail_url : null;
  if (!thumb && asset.kind === 'video') {
    // Never put a video file in an <img>; use a server-made still frame.
    return getVideoStillUrl(asset.url, CARD_THUMB_WIDTH);
  }
  const candidates = [thumb, asset.url, asset.google_drive_url].filter(
    (value): value is string => Boolean(value && value.trim()),
  );
  for (const candidate of candidates) {
    // Cards show a small cached WebP preview, not the original upload.
    const backend = getThumbUrl(candidate, CARD_THUMB_WIDTH) || getBackendFileUrl(candidate);
    if (backend) return backend;
  }
  return candidates[0] || '';
}

function cardImageLoading(index: number) {
  const eager = index < EAGER_CARD_COUNT;
  return {
    loading: eager ? ('eager' as const) : ('lazy' as const),
    decoding: 'async' as const,
    fetchPriority: eager ? ('high' as const) : ('auto' as const),
  };
}

export function renderChannelIcons(channels?: string[]) {
  if (!channels || channels.length === 0) {
    return null;
  }
  const activeChannels = channels.filter((ch) => typeof ch === 'string' && ch.trim().length > 0);
  if (activeChannels.length === 0) {
    return null;
  }
  return (
    <div className="flex items-center gap-1.5">
      {activeChannels.map((ch) => {
        const lower = ch.trim().toLowerCase();
        if (lower === 'instagram') return <InstagramIcon key={ch} size={14} variant="brand" />;
        if (lower === 'facebook') return <FacebookIcon key={ch} size={14} variant="brand" />;
        if (lower === 'tiktok') return <TikTokIcon key={ch} size={14} variant="brand" />;
        if (lower === 'linkedin') return <LinkedInIcon key={ch} size={14} variant="brand" />;
        if (lower === 'meta') return <MetaIcon key={ch} size={14} variant="brand" />;
        if (lower === 'google') return <GoogleIcon key={ch} size={14} variant="brand" />;
        return <span key={ch} className="text-micro text-fg-muted uppercase font-mono">{ch}</span>;
      })}
    </div>
  );
}

export const ContentCalendarClientReviews: React.FC = () => {
  const { addToast } = useToast();
  const { user } = useAuth();
  const { setTrail } = useBreadcrumb();

  const [viewMode, setViewMode] = useState<ViewMode>('approvals');
  const [activeFilter, setActiveFilter] = useState<ReviewFilter>('pending');
  const [items, setItems] = useState<ContentCalendarItem[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [failedPreviewIds, setFailedPreviewIds] = useState<Record<string, boolean>>({});

  // Detail Dialog state (880px)
  const [detailItem, setDetailItem] = useState<ContentCalendarItem | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [dialogNote, setDialogNote] = useState('');
  const [isRevisionMode, setIsRevisionMode] = useState(false);
  const revisionFieldRef = useRef<HTMLTextAreaElement>(null);

  // Fallback drawer
  const [drawerItem, setDrawerItem] = useState<ContentCalendarItem | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  useEffect(() => {
    setTrail([
      { label: user?.name || 'Client portal' },
      { label: 'Approvals' },
    ]);
    return () => setTrail(null);
  }, [setTrail, user?.name]);

  const loadData = useCallback(async (options?: { silent?: boolean }) => {
    try {
      if (!options?.silent) {
        setIsLoading(true);
      }
      // Always fresh: a client may have just approved or requested changes from a review link.
      const res = await contentCalendarService.getItems(undefined, { fresh: true });
      setItems(res.items || []);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Could not load campaigns');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Once the list is on screen, warm the detail viewer in the background so the
  // first tap opens instantly (skipped on Save-Data / 2G / 3G).
  useEffect(() => {
    if (isLoading || items.length === 0 || isConstrainedNetwork()) return;
    const t = window.setTimeout(() => {
      void import('./CreativeAssetGallery');
    }, 2500);
    return () => window.clearTimeout(t);
  }, [isLoading, items.length]);

  // Coming back to this tab (e.g. after using the WhatsApp review link) refreshes the tabs.
  useEffect(() => {
    let last = Date.now();
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - last < 5_000) return;
      last = Date.now();
      void loadData({ silent: true });
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [loadData]);

  // Categorize items
  const pendingItems = useMemo(() => {
    return items.filter(
      (item) => item.stage === 'Content Client Review' || item.stage === 'Creative Client Review',
    );
  }, [items]);

  const approvedItems = useMemo(() => {
    return items.filter((item) =>
      ['Creative Production', 'Creative Internal Review', 'Ready to Post', 'Posted'].includes(item.stage),
    );
  }, [items]);

  const revisionItems = useMemo(() => {
    return items.filter(
      (item) => item.stage === 'Content Revision' || item.stage === 'Creative Revision',
    );
  }, [items]);

  // Items to display based on active filter
  const currentTabItems = useMemo(() => {
    if (activeFilter === 'approved') return approvedItems;
    if (activeFilter === 'revision') return revisionItems;
    return pendingItems;
  }, [activeFilter, pendingItems, approvedItems, revisionItems]);

  // Filtered by search
  const filteredItems = useMemo(() => {
    if (!search.trim()) return currentTabItems;
    const q = search.trim().toLowerCase();
    return currentTabItems.filter(
      (item) =>
        item.serial?.toLowerCase().includes(q) ||
        item.content_concept?.toLowerCase().includes(q) ||
        item.primary_text?.toLowerCase().includes(q) ||
        item.headlines_hooks?.toLowerCase().includes(q) ||
        item.offer?.toLowerCase().includes(q) ||
        item.campaign_type?.toLowerCase().includes(q) ||
        item.content_pillar?.toLowerCase().includes(q),
    );
  }, [currentTabItems, search]);

  // Recently reviewed items for the table (approved or revision requested)
  const recentlyReviewed = useMemo(() => {
    const list = [...approvedItems, ...revisionItems];
    return list.slice(0, 5);
  }, [approvedItems, revisionItems]);

  const handleAction = async (
    item: ContentCalendarItem,
    action: 'approve' | 'request_revision',
    noteText?: string,
  ) => {
    const note = (noteText || '').trim();
    if (action === 'request_revision' && !note) {
      addToast('Revision note required', 'Please describe what changes the team should make.', 'error');
      return;
    }
    setBusyId(item.id);

    const nextStage =
      action === 'approve'
        ? item.stage === 'Content Client Review'
          ? 'Creative Production'
          : 'Ready to Post'
        : item.stage === 'Content Client Review'
        ? 'Content Revision'
        : 'Creative Revision';

    const previousItems = items;
    setItems((curr) =>
      curr.map((i) =>
        i.id === item.id
          ? {
              ...i,
              stage: nextStage,
              revision_note: action === 'request_revision' ? note : i.revision_note,
            }
          : i,
      ),
    );

    try {
      await contentCalendarService.transition(item.id, {
        action,
        note: action === 'request_revision' ? note : undefined,
      });

      addToast(
        action === 'approve' ? 'Approved' : 'Revision requested',
        action === 'approve'
          ? item.stage === 'Creative Client Review'
            ? 'Creative approved and ready for publishing.'
            : 'Content approved and passed to creative production.'
          : 'Revision instructions delivered to the team.',
        'success',
      );

      if (detailItem?.id === item.id) {
        setIsDetailOpen(false);
        setDetailItem(null);
        setDialogNote('');
        setIsRevisionMode(false);
      }

      await loadData({ silent: true });
    } catch (err: any) {
      setItems(previousItems);
      addToast('Could not process review', err?.message || 'Please try again', 'error');
      // The item may already have been decided elsewhere; show its real state.
      if (detailItem?.id === item.id) {
        setIsDetailOpen(false);
        setDetailItem(null);
        setIsRevisionMode(false);
      }
      void loadData({ silent: true });
    } finally {
      setBusyId(null);
    }
  };

  const handlePipelineTransition = async (
    id: string,
    action: StageAction,
    extra?: { note?: string; assignee_id?: string; assignee_name?: string; target_stage?: string },
  ) => {
    try {
      await contentCalendarService.transition(id, {
        action,
        note: extra?.note,
        assignee_id: extra?.assignee_id,
        assignee_name: extra?.assignee_name,
        target_stage: extra?.target_stage,
      });
      addToast('Stage updated', 'Moved successfully.', 'success');
      await loadData({ silent: true });
    } catch (err: any) {
      addToast('Action not allowed', err?.message || 'Could not move item.', 'error');
      throw err;
    }
  };

  // Revision mode: bring the feedback box into view and focus it (on phones it sits below the creative).
  useEffect(() => {
    if (!isDetailOpen || !isRevisionMode) return;
    const t = window.setTimeout(() => {
      const el = revisionFieldRef.current;
      if (!el) return;
      el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      el.focus({ preventScroll: true });
    }, 250);
    return () => window.clearTimeout(t);
  }, [isDetailOpen, isRevisionMode]);

  const openDetail = (item: ContentCalendarItem, revision = false) => {
    setDetailItem(item);
    setIsRevisionMode(revision);
    // New feedback starts empty; earlier feedback is shown above as history.
    setDialogNote('');
    setIsDetailOpen(true);
  };

  return (
    <div className="flex-1 flex flex-col h-full min-w-0 overflow-hidden bg-canvas">
      {/* Page Header */}
      <div className="px-4 md:px-6 py-3 md:py-4 border-b border-border bg-surface shrink-0">
        <PageHeader
          className="mb-0"
          title="Content approvals"
          description={<span className="hidden sm:inline">Review posts from Reamarc before they go live.</span>}
          actions={
            <div className="flex items-center gap-2 flex-wrap">
              <GenerateReportButton mode="client" variant="outline" />
              <SegmentedControl
                size="sm"
                aria-label="Client portal view mode"
                value={viewMode}
                onValueChange={(val) => setViewMode(val as ViewMode)}
                options={[
                  { value: 'approvals', label: 'Approvals', icon: Inbox },
                  { value: 'pipeline', label: 'Pipeline', icon: LayoutGrid },
                  { value: 'sheet', label: 'Sheet', icon: Table },
                ]}
              />
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => void loadData()}
                disabled={isLoading}
                title="Refresh campaigns"
              >
                <RefreshCw className={cn('w-4 h-4', isLoading && 'animate-spin text-accent')} />
              </Button>
            </div>
          }
        />
      </div>

      {/* Main View Area */}
      <main className={cn('flex-1 min-h-0 flex flex-col', viewMode === 'approvals' ? 'overflow-y-auto' : 'overflow-hidden')}>
        {error && (
          <div className="px-4 md:px-6 pt-4">
            <div className="p-3.5 rounded-lg bg-danger-bg border border-danger-bd text-danger-fg text-xs flex items-center gap-2">
              <span>{error}</span>
            </div>
          </div>
        )}

        {viewMode === 'approvals' ? (
          <div className="w-full px-4 md:px-6 py-4 md:py-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] space-y-5 md:space-y-6">
            {/* Filter Bar with Tabs and Search */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 pb-2 border-b border-border">
              <Tabs
                value={activeFilter}
                onValueChange={(val) => setActiveFilter(val as ReviewFilter)}
                className="min-w-0"
              >
                <TabsList className="mb-0 border-b-0 justify-start overflow-x-auto overflow-y-hidden w-max max-w-full">
                  <TabsTrigger value="pending" count={pendingItems.length}>
                    Pending
                  </TabsTrigger>
                  <TabsTrigger value="approved" count={approvedItems.length}>
                    Approved
                  </TabsTrigger>
                  <TabsTrigger value="revision" count={revisionItems.length}>
                    Revision requested
                  </TabsTrigger>
                </TabsList>
              </Tabs>

              <div className="w-full sm:w-72 sm:ml-auto shrink-0">
                <Input
                  inputSize="sm"
                  icon={Search}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search reviews..."
                  clearable
                  onClear={() => setSearch('')}
                />
              </div>
            </div>

            {/* Loading State */}
            {isLoading && (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
                {[1, 2].map((n) => (
                  <div
                    key={n}
                    className="rounded-xl border border-border bg-surface overflow-hidden animate-pulse grid grid-cols-1 md:grid-cols-[minmax(240px,40%)_1fr]"
                  >
                    <div className="aspect-[16/10] md:aspect-auto md:min-h-[220px] bg-subtle" />
                    <div className="p-5 space-y-3">
                      <div className="h-4 bg-subtle rounded-sm w-1/3" />
                      <div className="h-5 bg-subtle rounded-sm w-3/4" />
                      <div className="h-3 bg-subtle rounded-sm w-1/2" />
                      <div className="h-8 bg-subtle rounded-md mt-6" />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Empty State */}
            {!isLoading && filteredItems.length === 0 && (
              <EmptyState
                icon={Inbox}
                title={
                  activeFilter === 'pending'
                    ? 'All caught up! No reviews pending'
                    : `No ${activeFilter} campaigns found`
                }
                description={
                  activeFilter === 'pending'
                    ? 'There are currently no campaigns waiting for your approval. When content copy or creative drafts are ready, they will appear here.'
                    : 'No campaigns match this status filter or search query.'
                }
                action={
                  activeFilter === 'pending' ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setViewMode('pipeline')}
                      icon={LayoutGrid}
                    >
                      View campaign pipeline
                    </Button>
                  ) : undefined
                }
              />
            )}

            {/* Review Cards Grid (3 columns matching mock 13) */}
            {!isLoading && filteredItems.length > 0 && (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
                {filteredItems.map((item, index) => {
                  const previewAsset = pickPreviewAsset(item.attachments);
                  const previewSrc = resolveAssetSrc(previewAsset);
                  const previewFailed = Boolean(previewAsset && failedPreviewIds[previewAsset.id]);
                  const showMedia =
                    Boolean(previewAsset) &&
                    !previewFailed &&
                    (previewAsset?.kind === 'image' ||
                      previewAsset?.kind === 'video' ||
                      (previewAsset?.kind === 'link' && Boolean(previewSrc)));
                  const isPending =
                    item.stage === 'Content Client Review' || item.stage === 'Creative Client Review';
                  const isItemBusy = busyId === item.id;
                  const extraAssets = Math.max(0, (item.attachments?.length || 0) - 1);

                  return (
                    <article
                      key={item.id}
                      className="rounded-xl border border-border bg-surface shadow-xs hover:border-border-strong hover:shadow-sm transition-all overflow-hidden grid grid-cols-1 md:grid-cols-[minmax(260px,42%)_1fr]"
                    >
                      <div
                        className="relative bg-subtle flex items-center justify-center overflow-hidden cursor-pointer group select-none aspect-[16/10] md:aspect-auto md:min-h-[240px] md:border-r border-b md:border-b-0 border-border"
                        onClick={() => openDetail(item)}
                      >
                        {showMedia && previewAsset?.kind === 'video' ? (
                          <div className="relative w-full h-full min-h-[200px]">
                            {previewSrc && !previewFailed ? (
                              <img
                                data-testid="video-card-still"
                                src={previewSrc}
                                {...cardImageLoading(index)}
                                alt={item.content_concept || 'Campaign asset'}
                                className="w-full h-full object-cover"
                                onError={() =>
                                  setFailedPreviewIds((prev) => ({ ...prev, [previewAsset.id]: true }))
                                }
                              />
                            ) : (
                              // No still: icon only. A card <video> downloads the file's header and more.
                              <div data-testid="video-placeholder" className="w-full h-full min-h-[200px] bg-black flex items-center justify-center" />
                            )}
                            <div className="absolute inset-0 bg-black/20 flex items-center justify-center group-hover:bg-black/35 transition-colors">
                              <div className="w-11 h-11 rounded-full bg-black/70 text-white flex items-center justify-center">
                                <Play className="w-5 h-5 fill-white ml-0.5" />
                              </div>
                            </div>
                            <span className="absolute bottom-2 left-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-black/75 text-white text-xs font-medium">
                              <Film className="w-3 h-3" />
                              Video
                            </span>
                          </div>
                        ) : showMedia && previewSrc ? (
                          <img
                            data-testid="card-thumb"
                            src={previewSrc}
                            {...cardImageLoading(index)}
                            alt={item.content_concept || 'Campaign asset'}
                            className="w-full h-full min-h-[200px] object-cover group-hover:scale-[1.02] transition-transform duration-200"
                            onError={() =>
                              previewAsset
                                ? setFailedPreviewIds((prev) => ({ ...prev, [previewAsset.id]: true }))
                                : undefined
                            }
                          />
                        ) : previewAsset?.kind === 'link' || item.draft_preview_link || item.final_asset_link ? (
                          <div className="flex flex-col items-center justify-center text-fg-muted p-6 text-center gap-2">
                            <Link2 className="w-8 h-8 text-accent" />
                            <span className="text-xs font-medium">Preview available</span>
                            <span className="text-[11px] text-fg-faint max-w-[220px] truncate">
                              {previewAsset?.filename || 'Open in review to inspect'}
                            </span>
                          </div>
                        ) : (
                          <div className="flex flex-col items-center justify-center text-fg-faint p-6 text-center">
                            <ImageIcon className="w-10 h-10 stroke-[1.25] text-fg-muted/50 mb-2" />
                            <span className="text-xs text-fg-muted font-medium">Awaiting visual asset</span>
                          </div>
                        )}
                        {extraAssets > 0 && (
                          <span className="absolute bottom-2 right-2 px-1.5 py-0.5 rounded-md bg-black/75 text-white text-xs font-medium">
                            +{extraAssets} more
                          </span>
                        )}
                        <span className="absolute top-2.5 right-2.5 opacity-0 group-hover:opacity-100 transition-opacity px-2 py-0.5 rounded text-xs font-medium bg-black/80 text-white">
                          Inspect
                        </span>
                      </div>

                      <div className="p-4 md:p-5 flex-1 flex flex-col justify-between space-y-3 min-w-0">
                        <div>
                          {/* Top Meta Line: Serial + Stage Status */}
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-numeric font-medium text-fg-muted">
                              {item.serial}
                            </span>
                            <span
                              className={cn(
                                'inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium leading-tight',
                                item.stage === 'Creative Client Review'
                                  ? 'bg-accent-soft text-accent-text border border-accent/20'
                                  : item.stage === 'Content Client Review'
                                  ? 'bg-warning-bg text-warning-fg border border-warning-bd'
                                  : 'bg-subtle text-fg-muted border border-border'
                              )}
                            >
                              <span
                                className={cn(
                                  'w-1.5 h-1.5 rounded-full shrink-0',
                                  item.stage === 'Creative Client Review'
                                    ? 'bg-accent'
                                    : item.stage === 'Content Client Review'
                                    ? 'bg-warning-dot'
                                    : 'bg-fg-muted'
                                )}
                              />
                              {item.stage === 'Creative Client Review'
                                ? 'Creative review'
                                : item.stage === 'Content Client Review'
                                ? 'Content review'
                                : item.stage}
                            </span>
                          </div>

                          {/* Title */}
                          <h3
                            className="text-sm font-semibold text-fg mt-2 line-clamp-2 leading-snug cursor-pointer hover:text-accent transition-colors"
                            onClick={() => openDetail(item)}
                          >
                            {item.content_concept || item.headlines_hooks || item.serial}
                          </h3>

                          {/* Subtitle / Format & Publish date */}
                          <p className="text-xs text-fg-muted mt-1 line-clamp-1">
                            {[
                              item.creative_type || item.campaign_type || 'Post',
                              item.publish_date ? `Publishing ${item.publish_date}` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </p>

                          {/* Key-Value Details */}
                          <dl className="mt-3.5 space-y-1.5 text-xs border-t border-border/60 pt-3">
                            <div className="flex items-start justify-between gap-2">
                              <dt className="text-fg-muted text-xs shrink-0">Offer</dt>
                              <dd className="font-medium text-fg text-right truncate">
                                {item.offer || '—'}
                              </dd>
                            </div>
                            <div className="flex items-start justify-between gap-2">
                              <dt className="text-fg-muted text-xs shrink-0">CTA</dt>
                              <dd className="font-medium text-fg text-right truncate">
                                {item.cta || '—'}
                              </dd>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <dt className="text-fg-muted text-xs shrink-0">Channels</dt>
                              <dd className="flex items-center gap-1.5 text-fg-muted">
                                {renderChannelIcons(item.channels)}
                              </dd>
                            </div>
                          </dl>
                        </div>

                        {/* Card Actions Footer */}
                        {isPending && (
                          <div className="pt-3 border-t border-border flex items-center gap-2">
                            <Button
                              variant="secondary"
                              size="sm"
                              block
                              disabled={isItemBusy}
                              onClick={() => openDetail(item, true)}
                            >
                              Request revision
                            </Button>
                            <Button
                              variant="primary"
                              size="sm"
                              block
                              disabled={isItemBusy}
                              loading={isItemBusy}
                              onClick={() => void handleAction(item, 'approve')}
                            >
                              Approve
                            </Button>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* Recently Reviewed Section (matching mock 13) */}
            {activeFilter === 'pending' && recentlyReviewed.length > 0 && (
              <section className="pt-6 border-t border-border space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-fg">Recently reviewed</h3>
                  <button
                    type="button"
                    onClick={() => setActiveFilter('approved')}
                    className="text-xs text-accent-text hover:underline font-medium cursor-pointer"
                  >
                    View all
                  </button>
                </div>

                {/* Phones: one tappable row per item (the 5-column table does not fit). */}
                <ul data-testid="recently-reviewed-list" className="sm:hidden rounded-lg border border-border bg-surface divide-y divide-border overflow-hidden shadow-xs">
                  {recentlyReviewed.map((item) => {
                    const isApproved = [
                      'Creative Production',
                      'Creative Internal Review',
                      'Ready to Post',
                      'Posted',
                    ].includes(item.stage);
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => openDetail(item)}
                          className="w-full text-left px-4 py-3 flex flex-col gap-1.5 active:bg-subtle cursor-pointer"
                        >
                          <span className="flex items-center justify-between gap-2 text-xs text-fg-muted font-numeric">
                            <span className="font-medium">{item.serial}</span>
                            <span>{item.publish_date || '—'}</span>
                          </span>
                          <span className="text-sm font-medium text-fg line-clamp-2">
                            {item.content_concept || item.headlines_hooks || item.serial}
                          </span>
                          <span className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
                            <StatusPill
                              variant={isApproved ? 'success' : 'warning'}
                              dot
                              label={isApproved ? 'Approved' : 'Revision requested'}
                            />
                            <span className="truncate">{item.stage}</span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>

                <div className="hidden sm:block rounded-lg border border-border bg-surface overflow-x-auto shadow-xs">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-border bg-subtle text-fg-muted font-medium">
                        <th className="py-2.5 px-4 font-medium">Serial</th>
                        <th className="py-2.5 px-4 font-medium">Content</th>
                        <th className="py-2.5 px-4 font-medium">Decision</th>
                        <th className="py-2.5 px-4 font-medium">Stage</th>
                        <th className="py-2.5 px-4 font-medium text-right">Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {recentlyReviewed.map((item) => {
                        const isApproved = [
                          'Creative Production',
                          'Creative Internal Review',
                          'Ready to Post',
                          'Posted',
                        ].includes(item.stage);

                        return (
                          <tr
                            key={item.id}
                            className="hover:bg-subtle/50 transition-colors cursor-pointer"
                            onClick={() => openDetail(item)}
                          >
                            <td className="py-2.5 px-4 font-numeric font-medium text-fg-muted">
                              {item.serial}
                            </td>
                            <td className="py-2.5 px-4 font-medium text-fg max-w-xs truncate">
                              {item.content_concept || item.headlines_hooks || item.serial}
                            </td>
                            <td className="py-2.5 px-4">
                              <StatusPill
                                variant={isApproved ? 'success' : 'warning'}
                                dot
                                label={isApproved ? 'Approved' : 'Revision requested'}
                              />
                            </td>
                            <td className="py-2.5 px-4 text-fg-muted">
                              {item.stage}
                            </td>
                            <td className="py-2.5 px-4 text-right text-fg-muted font-numeric">
                              {item.publish_date || '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        ) : viewMode === 'pipeline' ? (
          /* Full Production Pipeline View */
          <div className="flex-1 min-h-0 h-full flex flex-col min-w-0">
            <div className="px-4 md:px-6 py-2 bg-subtle border-b border-border text-xs text-fg-muted flex items-center justify-between shrink-0">
              <span>
                Viewing full campaign production pipeline across all {PIPELINE_STAGES.length} stages.{' '}
                <span className="hidden md:inline">Click</span>
                <span className="md:hidden">Tap</span> any card to inspect specs.
              </span>
            </div>

            <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
              <Suspense fallback={<div className="flex-1 p-6"><div className="h-40 rounded-xl bg-subtle animate-pulse" /></div>}>
                <ContentCalendarPipelineView
                  items={items}
                  stages={[...PIPELINE_STAGES]}
                  actor={user}
                  isLoading={isLoading}
                  onSelectItem={(item) => {
                    setDrawerItem(item);
                    setIsDrawerOpen(true);
                  }}
                  onTransition={handlePipelineTransition}
                />
              </Suspense>
            </div>
          </div>
        ) : (
          /* Read-Only Sheet View */
          <div className="flex-1 min-h-0 h-full flex flex-col min-w-0">
            <div className="px-4 md:px-6 py-2 bg-subtle border-b border-border text-xs text-fg-muted flex items-center justify-between shrink-0">
              <span>
                Viewing read-only campaign sheet.{' '}
                <span className="hidden md:inline">Click</span>
                <span className="md:hidden">Tap</span> any row serial or asset to inspect specs.
              </span>
            </div>

            <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
              <Suspense fallback={<div className="flex-1 p-6"><div className="h-40 rounded-xl bg-subtle animate-pulse" /></div>}>
                <ContentCalendarTableView
                  items={items}
                  isLoading={isLoading}
                  error={error}
                  readOnly
                  onSelectItem={(item) => {
                    setDrawerItem(item);
                    setIsDrawerOpen(true);
                  }}
                />
              </Suspense>
            </div>
          </div>
        )}
      </main>

      {/* Detail Review Dialog (880px / maxWidth="xl" per §13.17) */}
      <Dialog open={isDetailOpen} onOpenChange={setIsDetailOpen}>
        <DialogContent
          maxWidth="xl"
          fullScreenOnMobile
          className="p-0 overflow-hidden"
          // Focus the dialog itself, not its first field: on phones a focused textarea opens the keyboard
          // over the creative. Revision mode focuses the feedback box on purpose (effect above).
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement | null)?.focus({ preventScroll: true });
          }}
        >
          {detailItem && (
            <div className="flex flex-col flex-1 min-h-0" data-testid="client-review-detail">
              <DialogHeader className="p-4 md:p-5 border-b border-border shrink-0">
                <div className="flex items-center justify-between gap-3 pr-6">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-numeric font-medium text-fg-muted">
                        {detailItem.serial}
                      </span>
                      <StatusPill status={detailItem.stage} />
                    </div>
                    <DialogTitle className="mt-1 text-base">
                      {detailItem.content_concept}
                    </DialogTitle>
                    <DialogDescription className="text-xs mt-0.5">
                      {[
                        detailItem.creative_type || detailItem.campaign_type || 'Campaign Post',
                        detailItem.publish_date ? `Target Publish: ${detailItem.publish_date}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </DialogDescription>
                  </div>
                </div>
              </DialogHeader>

              {/* Two-Column Detail Body */}
              <div className="flex-1 min-h-0 p-4 md:p-6 grid grid-cols-1 md:grid-cols-12 gap-5 md:gap-6 md:max-h-[calc(80vh-140px)] overflow-y-auto overscroll-contain">
                {/* Left Column: Media Deliverables Preview */}
                <div className="md:col-span-6 space-y-4">
                  <div className="space-y-2">
                    <span className="text-xs font-semibold text-fg-muted block">
                      Creative Deliverables
                    </span>
                    {detailItem.attachments && detailItem.attachments.length > 0 ? (
                      <Suspense fallback={<div className="aspect-[4/5] w-full rounded-lg bg-subtle animate-pulse" />}>
                        <CreativeAssetGallery
                          itemId={detailItem.id}
                          attachments={detailItem.attachments}
                          readOnly={true}
                          compact={false}
                        />
                      </Suspense>
                    ) : (
                      <div className="aspect-video w-full rounded-lg bg-subtle border border-border flex flex-col items-center justify-center text-fg-muted p-6 text-center">
                        <ImageIcon className="w-10 h-10 text-fg-faint mb-2" />
                        <span className="text-xs">Visual asset pending from creative team</span>
                      </div>
                    )}
                  </div>

                  {/* External Asset Links */}
                  {(detailItem.draft_preview_link || detailItem.final_asset_link) && (
                    <div className="flex flex-wrap gap-2 pt-2 border-t border-border">
                      {detailItem.draft_preview_link && safeHttpUrl(detailItem.draft_preview_link) && (
                        <a
                          href={safeHttpUrl(detailItem.draft_preview_link) || undefined}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-subtle hover:bg-hover border border-border text-fg transition-colors"
                        >
                          <span>Draft preview link</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                      {detailItem.final_asset_link && safeHttpUrl(detailItem.final_asset_link) && (
                        <a
                          href={safeHttpUrl(detailItem.final_asset_link) || undefined}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-accent-soft hover:bg-accent-soft-2 border border-accent/20 text-accent-text transition-colors"
                        >
                          <span>Final asset file</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </div>
                  )}

                  {/* On-Graphic Text */}
                  {detailItem.content_on_creative && (
                    <div className="space-y-1 pt-2">
                      <span className="text-xs font-semibold text-fg-muted block">
                        Copy on Graphic / Video
                      </span>
                      <p className="p-3 rounded-md bg-subtle border border-border text-xs leading-relaxed text-fg whitespace-pre-wrap">
                        {detailItem.content_on_creative}
                      </p>
                    </div>
                  )}
                </div>

                {/* Right Column: Copy, Strategy Details & Feedback Form */}
                <div className="md:col-span-6 space-y-4">
                  {/* Ad Copy */}
                  {detailItem.primary_text && (
                    <div className="space-y-1">
                      <span className="text-xs font-semibold text-fg-muted block">
                        Ad Copy / Caption
                      </span>
                      <p className="p-3.5 rounded-md bg-subtle border border-border text-xs leading-relaxed text-fg whitespace-pre-wrap max-h-48 overflow-y-auto">
                        {detailItem.primary_text}
                      </p>
                    </div>
                  )}

                  {/* Headlines & Hooks */}
                  {detailItem.headlines_hooks && (
                    <div className="space-y-1">
                      <span className="text-xs font-semibold text-fg-muted block">
                        Headlines & Hooks
                      </span>
                      <p className="p-3 rounded-md bg-subtle border border-border text-xs leading-relaxed text-fg whitespace-pre-wrap font-mono">
                        {detailItem.headlines_hooks}
                      </p>
                    </div>
                  )}

                  {/* Strategy Info Grid */}
                  <dl className="grid grid-cols-2 gap-3 p-3 rounded-md bg-subtle border border-border text-xs">
                    <div>
                      <dt className="text-fg-muted text-xs">Campaign Type</dt>
                      <dd className="font-semibold text-fg mt-0.5">{detailItem.campaign_type || '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-fg-muted text-xs">Content Pillar</dt>
                      <dd className="font-semibold text-fg mt-0.5">{detailItem.content_pillar || '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-fg-muted text-xs">Offer</dt>
                      <dd className="font-semibold text-fg mt-0.5">{detailItem.offer || '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-fg-muted text-xs">Call to Action</dt>
                      <dd className="font-semibold text-fg mt-0.5">{detailItem.cta || '—'}</dd>
                    </div>
                  </dl>

                  {/* Revision Feedback Form */}
                  <div className="space-y-2 pt-2 border-t border-border">
                    <label
                      htmlFor="dialog-revision-feedback"
                      className="text-xs font-medium text-fg flex items-center justify-between"
                    >
                      <span>Revision Feedback</span>
                      {isRevisionMode && (
                        <span className="text-xs text-danger-fg font-medium">Required for revision</span>
                      )}
                    </label>
                    {detailItem.revision_note && (
                      <div
                        data-testid="previous-feedback"
                        className="rounded-md border border-border bg-subtle px-3 py-2 text-xs text-fg-muted whitespace-pre-wrap"
                      >
                        <span className="block font-medium text-fg mb-0.5">Previous feedback</span>
                        {detailItem.revision_note}
                      </div>
                    )}
                    <Textarea
                      ref={revisionFieldRef}
                      id="dialog-revision-feedback"
                      rows={3}
                      value={dialogNote}
                      onChange={(e) => setDialogNote(e.target.value)}
                      placeholder="Specify requested changes or adjustments to the copy or creative..."
                    />
                  </div>
                </div>
              </div>

              {/* Dialog Footer Actions */}
              <div
                data-testid="client-review-actions"
                className="shrink-0 px-4 md:px-6 pt-3 md:py-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t border-border bg-surface md:bg-subtle/50 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-3"
              >
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setDrawerItem(detailItem);
                    setIsDrawerOpen(true);
                  }}
                  icon={Eye}
                >
                  Inspect all specs
                </Button>

                <div className="grid grid-cols-2 sm:flex sm:items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busyId === detailItem.id}
                    onClick={() => {
                      if (!isRevisionMode) {
                        setIsRevisionMode(true);
                      } else {
                        void handleAction(detailItem, 'request_revision', dialogNote);
                      }
                    }}
                    icon={RotateCcw}
                  >
                    Request revision
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={busyId === detailItem.id}
                    loading={busyId === detailItem.id}
                    onClick={() => void handleAction(detailItem, 'approve', dialogNote)}
                    icon={Check}
                  >
                    {detailItem.stage === 'Creative Client Review' ? 'Approve creative' : 'Approve content'}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Campaign Details Drawer (Specs inspection): loaded on first open */}
      {drawerItem && (
        <Suspense fallback={null}>
          <ContentCalendarDrawer
            item={drawerItem}
            isOpen={isDrawerOpen}
            onClose={() => setIsDrawerOpen(false)}
            actor={user}
            onTransition={handlePipelineTransition}
            onItemUpdated={(updated) => {
              setDrawerItem(updated);
              setItems((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
            }}
          />
        </Suspense>
      )}
    </div>
  );
};
