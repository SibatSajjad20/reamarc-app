import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Calendar,
  Table,
  Kanban,
  LayoutDashboard,
  Search,
  X,
  Plus,
  Download,
  Upload,
  ChevronDown,
  FileSpreadsheet,
  Briefcase,
  User,
  Trash2,
  Settings2,
  PencilLine,
  Undo2,
  ArrowRightLeft,
  CheckSquare,
} from 'lucide-react';
import type {
  ContentCalendarItem,
  ContentCalendarConstants,
  ContentCalendarViewMode,
  ContentCalendarFilter,
  ContentCalendarQuickFilter,
  PipelineStage,
} from '../../types/contentCalendar';
import { contentCalendarService } from '../../services/contentCalendarService';
import { useModuleLoadGate } from '../../context/ModuleLoadGate';
import { useToast } from '../../context/ToastContext';
import { ContentCalendarTableView } from '../content-calendar/ContentCalendarTableView';
import { ContentCalendarPipelineView } from '../content-calendar/ContentCalendarPipelineView';
import { ContentCalendarMonthWeekView } from '../content-calendar/ContentCalendarMonthWeekView';
import { ContentCalendarDrawer } from '../content-calendar/ContentCalendarDrawer';
import { ContentCalendarModal } from '../content-calendar/ContentCalendarModal';
import { ContentCalendarImportModal } from '../content-calendar/ContentCalendarImportModal';
import {
  ContentCalendarBulkUpdateModal,
  readLastBulkJob,
  writeLastBulkJob,
} from '../content-calendar/ContentCalendarBulkUpdateModal';
import { ContentCalendarOverviewTab } from '../content-calendar/overview/ContentCalendarOverviewTab';
import { ContentCalendarSettingsTab } from '../content-calendar/settings/ContentCalendarSettingsTab';
import { ClientExpectationsBanner } from '../content-calendar/overview/ClientExpectationsCards';
import {
  calculateClientExpectationSummary,
  findClientForFilter,
} from '../../utils/contentCalendarExpectations';
import { GenerateReportButton } from '../content-calendar/report/GenerateReportButton';
import { itemMatchesDrill, type OverviewDrill } from '../../utils/contentCalendarOverviewMatrix';
import { useWorkspaces } from '../../hooks/useWorkspaces';
import { ClientLookupContext, useClientLookup } from '../../hooks/useClientLookup';
import { CustomSelect } from '../ui/CustomSelect';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Button } from '../ui/button';
import { StatusPill } from '../ui/StatusPill';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '../ui/dropdown-menu';
import { useAuth } from '../../context/AuthContext';
import { useConfirm, usePrompt } from '../ui/ConfirmProvider';
import { useCacheInvalidation } from '../../utils/cacheBus';
import {
  canCreateCampaign,
  visiblePipelineStages,
  getContentCalendarBucket,
  getDropTransition,
} from '../../utils/contentCalendarWorkflow';
import { canBulkUpdateContentCalendar } from '../../utils/contentCalendarAccess';
import type { StageAction } from '../../utils/contentCalendarWorkflow';
import {
  exportFilteredContentCalendarToExcel,
  downloadContentCalendarTemplate,
} from '../../utils/contentCalendarExcel';


const DEFAULT_ROW_HEIGHT = 40;
const DEFAULT_ZOOM = 100;

export const ContentCalendarView: React.FC = () => {
  const { addToast } = useToast();
  const confirm = useConfirm();
  const prompt = usePrompt();
  const { user } = useAuth();
  const isSettingsDirtyRef = React.useRef(false);
  const { workspaces } = useWorkspaces();
  const resolveClient = useClientLookup();
  const stageColumns = React.useMemo(() => visiblePipelineStages(user), [user]);
  const allowCreate = canCreateCampaign(user);
  const allowBulkUpdate = canBulkUpdateContentCalendar(user);

  const activeClients = React.useMemo(() => {
    return workspaces
      .filter((w) => w.status !== 'inactive')
      .map((w) => ({
        id: w.id,
        name: w.name,
        content_expectations: w.content_expectations,
      }));
  }, [workspaces]);

  const initialFilterKey = JSON.stringify({
    search: '',
    stage: 'all',
    creative_type: 'all',
    approval_status: 'all',
  });
  const initialCached = contentCalendarService.getCachedItems(initialFilterKey);
  const hasCached = Boolean(initialCached || contentCalendarService.hasInitialCache());

  const [items, setItems] = useState<ContentCalendarItem[]>(() => {
    return initialCached?.data?.items || [];
  });
  const [stagesCount, setStagesCount] = useState<Record<string, number>>(() => {
    return initialCached?.data?.stages_count || {};
  });
  const [isLoading, setIsLoading] = useState(!hasCached);
  const [error, setError] = useState<string | null>(null);

  // Active View Mode: 'table' | 'pipeline' | 'calendar'
  const [viewMode, setViewMode] = useState<ContentCalendarViewMode>(() => {
    try {
      const saved = localStorage.getItem('reamarc_cc_view_mode') as ContentCalendarViewMode;
      if (saved && ['overview', 'table', 'pipeline', 'calendar', 'settings'].includes(saved)) return saved;
    } catch {}
    return 'table';
  });
  const [settingsClientId, setSettingsClientId] = useState<string | null>(null);

  // Filter State
  const [filter, setFilter] = useState<ContentCalendarFilter>({
    search: '',
    stage: 'all',
    creative_type: 'all',
    approval_status: 'all',
  });
  const [searchInput, setSearchInput] = useState('');

  // Debounce search input to avoid spamming the backend
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilter((prev) => (prev.search === searchInput ? prev : { ...prev, search: searchInput }));
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Quick Filter (Matching Lead CRM: all | overdue | today | scheduled | idle)
  const [quickFilter, setQuickFilter] = useState<ContentCalendarQuickFilter>('all');
  const [clientFilter, setClientFilter] = useState('all');
  const [assigneeFilter, setAssigneeFilter] = useState('all');
  // Set by clicking a cell in the Overview matrix: dimension value + stage bucket + period.
  const [overviewDrill, setOverviewDrill] = useState<OverviewDrill | null>(null);

  const clientOptions = React.useMemo(() => {
    const names = new Set<string>();
    for (const it of items) {
      const n = (it.client_name || '').trim();
      if (n) names.add(n);
    }
    for (const c of activeClients) {
      if (c.name?.trim()) names.add(c.name.trim());
    }
    return [
      { value: 'all', label: 'All clients' },
      ...[...names].sort((a, b) => a.localeCompare(b)).map((name) => ({ value: name, label: name })),
    ];
  }, [items, activeClients]);

  const assigneeOptions = React.useMemo(() => {
    const people = new Map<string, string>();
    let hasUnassigned = false;
    for (const it of items) {
      const id = (it.assignee_id || '').trim();
      const name = (it.assignee_name || '').trim();
      if (id) {
        people.set(id, name || id);
      } else if (name) {
        people.set(`name:${name}`, name);
      } else {
        hasUnassigned = true;
      }
    }
    return [
      { value: 'all', label: 'All assignees' },
      ...(hasUnassigned ? [{ value: 'unassigned', label: 'Unassigned' }] : []),
      ...[...people.entries()]
        .sort((a, b) => a[1].localeCompare(b[1]))
        .map(([value, label]) => ({ value, label })),
    ];
  }, [items]);

  const scopedItems = React.useMemo(() => {
    return items.filter((it) => {
      if (clientFilter !== 'all' && (it.client_name || '').trim() !== clientFilter) {
        return false;
      }
      if (assigneeFilter === 'unassigned') {
        if (it.assignee_id || (it.assignee_name || '').trim()) return false;
      } else if (assigneeFilter !== 'all') {
        if (assigneeFilter.startsWith('name:')) {
          if ((it.assignee_name || '').trim() !== assigneeFilter.slice(5)) return false;
        } else {
          if (it.assignee_id !== assigneeFilter) return false;
        }
      }
      if (overviewDrill && !itemMatchesDrill(it, overviewDrill)) return false;
      return true;
    });
  }, [items, clientFilter, assigneeFilter, overviewDrill]);

  const sheetExpectationSummary = React.useMemo(() => {
    if (viewMode !== 'table') return null;
    const client = findClientForFilter(activeClients, clientFilter);
    if (!client) return null;
    return calculateClientExpectationSummary(items, client);
  }, [viewMode, activeClients, clientFilter, items]);

  const overdueCount = React.useMemo(
    () => scopedItems.filter((it) => getContentCalendarBucket(it) === 'overdue').length,
    [scopedItems]
  );

  const todayCount = React.useMemo(
    () => scopedItems.filter((it) => getContentCalendarBucket(it) === 'today').length,
    [scopedItems]
  );

  const displayItems = React.useMemo(() => {
    if (quickFilter === 'all') return scopedItems;
    return scopedItems.filter((it) => getContentCalendarBucket(it) === quickFilter);
  }, [scopedItems, quickFilter]);

  // Constants
  const [constants, setConstants] = useState<ContentCalendarConstants | null>(() => {
    return contentCalendarService.getCachedConstants()?.data || null;
  });

  // Load constants once on mount
  useEffect(() => {
    let active = true;
    contentCalendarService
      .getConstants()
      .then((consts) => {
        if (!active) return;
        try {
          const localSaved = localStorage.getItem('reamarc_cc_creative_types');
          if (localSaved) {
            const parsed = JSON.parse(localSaved);
            if (Array.isArray(parsed) && parsed.length > 0) {
              consts = { ...consts, creative_types: parsed };
            }
          }
        } catch {}
        contentCalendarService.setCachedConstants(consts);
        setConstants(consts);
      })
      .catch((err) => {
        console.error('Failed to load content calendar constants', err);
      });
    return () => {
      active = false;
    };
  }, []);



  // Drawer & Modal State
  const [selectedItem, setSelectedItem] = useState<ContentCalendarItem | null>(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ContentCalendarItem | null>(null);

  // Zoom & Row Height Display Preferences
  const [zoomLevel, setZoomLevel] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('reamarc_cc_zoom');
      if (saved) {
        const parsed = Number(saved);
        if (!isNaN(parsed) && parsed >= 50 && parsed <= 200) return parsed;
      }
    } catch {}
    return DEFAULT_ZOOM;
  });

  const [defaultRowHeight, setDefaultRowHeight] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('reamarc_cc_row_height');
      if (saved) {
        const parsed = Number(saved);
        if (!isNaN(parsed) && parsed >= 24 && parsed <= 120) return parsed;
      }
    } catch {}
    return DEFAULT_ROW_HEIGHT;
  });

  const [rowHeightsResetKey, setRowHeightsResetKey] = useState<number>(0);

  const handleZoomChange = (nextZoom: number) => {
    const clamped = Math.max(75, Math.min(125, nextZoom));
    setZoomLevel(clamped);
    try {
      localStorage.setItem('reamarc_cc_zoom', String(clamped));
      window.dispatchEvent(new Event('storage'));
    } catch {}
  };

  const handleRowHeightChange = (nextHeight: number) => {
    const clamped = Math.max(28, Math.min(80, nextHeight));
    setDefaultRowHeight(clamped);
    try {
      localStorage.setItem('reamarc_cc_row_height', String(clamped));
      window.dispatchEvent(new Event('storage'));
    } catch {}
  };

  const handleResetRowHeights = () => {
    try {
      localStorage.removeItem('reamarc_cc_row_heights');
      window.dispatchEvent(new Event('storage'));
    } catch {}
    setRowHeightsResetKey((k) => k + 1);
    addToast('Row heights reset', 'Manual row height adjustments cleared.', 'success');
  };

  const handleResetDisplayDefaults = () => {
    handleZoomChange(100);
    handleRowHeightChange(40);
    handleResetRowHeights();
    addToast('Display reset', 'Display options reset to 100% zoom and 40px row height.', 'info');
  };

  // Export / Import State
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [filteredItemsForExport, setFilteredItemsForExport] = useState<ContentCalendarItem[]>([]);
  const [sheetSelectedIds, setSheetSelectedIds] = useState<string[]>([]);
  const [pipelineSelectedIds, setPipelineSelectedIds] = useState<string[]>([]);
  const [pipelineClearKey, setPipelineClearKey] = useState(0);
  const [isPipelineSelectMode, setIsPipelineSelectMode] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [isBulkStageMoving, setIsBulkStageMoving] = useState(false);
  const [isBulkUpdateOpen, setIsBulkUpdateOpen] = useState(false);
  const [isBulkReverting, setIsBulkReverting] = useState(false);
  const [lastBulkJobId, setLastBulkJobId] = useState<string | null>(() => readLastBulkJob()?.jobId ?? null);

  // Rate limiting / Module load gate
  useModuleLoadGate(isLoading);

  // Fetch Items (supports silent background sync without showing skeleton)
  // Only the newest request may update the board: quick stage/filter switches and
  // background reloads after a save must never be overwritten by an older, slower response.
  const loadSeqRef = useRef(0);
  const loadData = useCallback(
    async (opts?: { silent?: boolean }) => {
      const seq = ++loadSeqRef.current;
      const isLatest = () => seq === loadSeqRef.current;
      const filterKey = JSON.stringify(filter);
      const cached = contentCalendarService.getCachedItems(filterKey);
      const isSilent = opts?.silent ?? false;
      const shouldSilent = isSilent || Boolean(cached);

      if (cached && !isSilent) {
        setItems(cached.data.items);
        setStagesCount(cached.data.stages_count);
        setIsLoading(false);
      } else if (!shouldSilent) {
        setIsLoading(true);
      }

      try {
        setError(null);
        const res = await contentCalendarService.getItems(filter);
        contentCalendarService.setCachedItems(filterKey, res);
        if (!isLatest()) return;
        setItems(res.items);
        setStagesCount(res.stages_count);
      } catch (err: any) {
        if (!isLatest()) return;
        if (!cached) {
          setError(err?.message || 'Failed to load content calendar items');
        }
      } finally {
        if (isLatest()) setIsLoading(false);
      }
    },
    [filter],
  );

  useEffect(() => {
    loadData();
  }, [loadData]);

  useCacheInvalidation(['content-calendar'], () => {
    void loadData({ silent: true });
  });

  // Move stage with instant optimistic update
  const handleTransition = async (
    id: string,
    action: StageAction,
    extra?: { note?: string; assignee_id?: string; assignee_name?: string; target_stage?: string },
  ) => {
    try {
      const updated = await contentCalendarService.transition(id, { action, ...extra });

      // 1. Optimistic instant local update in state
      setItems((prev) => prev.map((it) => (it.id === id ? updated : it)));

      // 2. Adjust stage counts locally
      setStagesCount((prev) => {
        const next = { ...prev };
        const prevItem = items.find((it) => it.id === id);
        if (prevItem && prevItem.stage !== updated.stage) {
          if (next[prevItem.stage] !== undefined) {
            next[prevItem.stage] = Math.max(0, next[prevItem.stage] - 1);
          }
          if (next[updated.stage] !== undefined) {
            next[updated.stage] = (next[updated.stage] || 0) + 1;
          }
        }
        return next;
      });

      if (!stageColumns.includes(updated.stage)) {
        setSelectedItem(null);
        setIsDrawerOpen(false);
      } else {
        setSelectedItem(updated);
      }
      addToast('Stage updated', `Moved to ${updated.stage}`, 'info');

      // 3. Silent background refresh (NEVER flashes skeleton screens)
      await loadData({ silent: true });
    } catch (err: any) {
      addToast('Could not move item', err?.message || 'That action is not allowed', 'error');
    }
  };

  // Save (Create or Update)
  const handleSaveItem = async (data: Partial<ContentCalendarItem>) => {
    try {
      if (data.id) {
        const updated = await contentCalendarService.updateItem(data.id, data);
        setItems((prev) => prev.map((it) => (it.id === data.id ? updated : it)));
        if (selectedItem?.id === data.id) setSelectedItem(updated);
        addToast('Saved', `Updated ${updated.serial}`, 'success');
      } else {
        const created = await contentCalendarService.createItem(data);
        setItems((prev) => [created, ...prev]);
        addToast('Created', `Created ${created.serial}`, 'success');
      }
      void loadData({ silent: true });
    } catch (err: any) {
      addToast('Save failed', err?.message || 'Could not save item', 'error');
    }
  };

  // Delete
  const handleDeleteItem = async (id: string) => {
    try {
      await contentCalendarService.deleteItem(id);
      setItems((prev) => prev.filter((it) => it.id !== id));
      if (selectedItem?.id === id) {
        setSelectedItem(null);
        setIsDrawerOpen(false);
      }
      addToast('Deleted', 'Item deleted successfully', 'info');
      void loadData({ silent: true });
    } catch (err: any) {
      addToast('Delete failed', err?.message || 'Could not delete item', 'error');
    }
  };

  const handleSelectionMetaChange = useCallback((meta: { selectedIds: string[] }) => {
    setSheetSelectedIds(meta.selectedIds);
  }, []);

  const handlePipelineSelectionMetaChange = useCallback((meta: { selectedIds: string[] }) => {
    setPipelineSelectedIds(meta.selectedIds);
  }, []);

  const activeSelectedIds = viewMode === 'pipeline' ? pipelineSelectedIds : sheetSelectedIds;

  const selectedBulkItems = React.useMemo(
    () => items.filter((it) => activeSelectedIds.includes(it.id) || activeSelectedIds.includes(it.serial)),
    [items, activeSelectedIds],
  );

  const handleBulkUpdateOpen = () => {
    if (!allowBulkUpdate) {
      addToast('Admins only', 'Only an administrator can bulk-update campaigns.', 'info');
      return;
    }
    if ((viewMode !== 'table' && viewMode !== 'pipeline') || activeSelectedIds.length === 0) {
      addToast('Select items first', 'Tick the campaigns you want to update.', 'info');
      return;
    }
    setIsBulkUpdateOpen(true);
  };

  const handleBulkStageMove = async (targetStage: PipelineStage, overrideIds?: string[]) => {
    const targetItems = overrideIds
      ? items.filter((it) => overrideIds.includes(it.id) || overrideIds.includes(it.serial))
      : selectedBulkItems;

    if (targetItems.length === 0) {
      addToast('Select cards first', 'Tick the cards you want to move.', 'info');
      return;
    }

    if (allowBulkUpdate) {
      setIsBulkStageMoving(true);
      try {
        const res = await contentCalendarService.bulkUpdate({
          ids: targetItems.map((it) => it.id),
          changes: { stage: targetStage },
          clear_fields: [],
          merge_policy: 'overwrite',
          notes_mode: 'replace',
          channels_mode: 'replace',
        });
        if (res.can_revert && res.job_id) {
          writeLastBulkJob(res.job_id);
          setLastBulkJobId(res.job_id);
        }
        setPipelineClearKey((k) => k + 1);
        setPipelineSelectedIds([]);
        setSheetSelectedIds([]);
        setIsPipelineSelectMode(false);
        const skipped = res.skipped?.length ?? 0;
        addToast(
          skipped ? 'Stage update finished with skips' : 'Stages updated',
          `Moved ${res.updated_count} to ${targetStage}${skipped ? `, ${skipped} skipped` : ''}.`,
          skipped ? 'warning' : 'success',
        );
        void loadData({ silent: true });
      } catch (err: any) {
        addToast('Stage update failed', err?.message || 'Could not update stages', 'error');
      } finally {
        setIsBulkStageMoving(false);
      }
      return;
    }

    const allowedMoves: Array<{
      item: ContentCalendarItem;
      transition: ReturnType<typeof getDropTransition>;
    }> = [];
    let firstReason: string | undefined;
    let skippedCount = 0;

    for (const item of targetItems) {
      if (item.stage === targetStage) {
        skippedCount += 1;
        continue;
      }
      const transition = getDropTransition(item, targetStage, user);
      if (transition.allowed && transition.action) {
        allowedMoves.push({ item, transition });
      } else {
        skippedCount += 1;
        if (!firstReason && transition.reason) firstReason = transition.reason;
      }
    }

    if (allowedMoves.length === 0) {
      addToast(
        'Action not allowed',
        firstReason || `None of the selected cards can move to ${targetStage}.`,
        'warning',
      );
      return;
    }

    let note: string | undefined;
    const needsNoteItems = allowedMoves.filter((m) => m.transition.needsNote);
    if (needsNoteItems.length > 0) {
      const input = await prompt({
        title: 'Revision note required',
        label: `Enter a revision note for ${needsNoteItems.length} item${needsNoteItems.length === 1 ? '' : 's'} moving to ${targetStage}:`,
      });
      if (input === null) return;
      if (!input.trim()) {
        addToast('Note required', 'A revision note is required to move these items.', 'warning');
        return;
      }
      note = input.trim();
    }

    setIsBulkStageMoving(true);
    try {
      const results = await Promise.allSettled(
        allowedMoves.map(({ item, transition }) =>
          contentCalendarService.transition(item.id, {
            action: transition.action!,
            note: transition.needsNote ? note : undefined,
            target_stage: transition.target_stage,
          }),
        ),
      );
      const updatedMap = new Map<string, ContentCalendarItem>();
      let failedCount = 0;
      for (const r of results) {
        if (r.status === 'fulfilled') {
          updatedMap.set(r.value.id, r.value);
        } else {
          failedCount += 1;
        }
      }
      if (updatedMap.size > 0) {
        setItems((prev) => prev.map((it) => updatedMap.get(it.id) || it));
      }
      setPipelineClearKey((k) => k + 1);
      setPipelineSelectedIds([]);
      setIsPipelineSelectMode(false);
      const totalSkipped = skippedCount + failedCount;
      addToast(
        totalSkipped ? 'Stage update finished with skips' : 'Stages updated',
        `Moved ${updatedMap.size} to ${targetStage}${totalSkipped ? `, ${totalSkipped} skipped` : ''}.`,
        totalSkipped ? 'warning' : 'success',
      );
      void loadData({ silent: true });
    } catch (err: any) {
      addToast('Stage update failed', err?.message || 'Could not update stages', 'error');
    } finally {
      setIsBulkStageMoving(false);
    }
  };

  const handleBulkRevert = async () => {
    if (!allowBulkUpdate) {
      addToast('Admins only', 'Only an administrator can revert a bulk update.', 'info');
      return;
    }
    if (!lastBulkJobId) {
      addToast('Nothing to revert', 'There is no recent bulk update in this session.', 'info');
      return;
    }
    const ok = await confirm({
      title: 'Revert the last bulk update?',
      description: 'This restores the fields that the last bulk update changed. Rows you can no longer edit will be skipped.',
      confirmLabel: 'Revert',
      tone: 'danger',
    });
    if (!ok) return;
    setIsBulkReverting(true);
    try {
      const res = await contentCalendarService.revertBulkUpdate(lastBulkJobId);
      writeLastBulkJob(null);
      setLastBulkJobId(null);
      const skipped = res.skipped?.length ?? 0;
      addToast(
        skipped ? 'Revert finished with skips' : 'Reverted',
        `${res.restored_count ?? res.updated_count} restored${skipped ? `, ${skipped} skipped` : ''}.`,
        skipped ? 'warning' : 'success',
      );
      void loadData({ silent: true });
    } catch (err: any) {
      addToast('Revert failed', err?.message || 'Could not revert the bulk update', 'error');
    } finally {
      setIsBulkReverting(false);
    }
  };

  const handleBulkDelete = async () => {
    const ids = activeSelectedIds;
    if (ids.length === 0) {
      addToast('Select items first', 'Tick the campaigns you want to delete.', 'info');
      return;
    }
    const ok = await confirm({
      title: `Delete ${ids.length} selected campaign${ids.length === 1 ? '' : 's'}?`,
      description: 'This cannot be undone. Campaigns you are not allowed to delete will be skipped.',
      confirmLabel: 'Delete selected',
      tone: 'danger',
    });
    if (!ok) return;
    setIsBulkDeleting(true);
    try {
      const res = await contentCalendarService.bulkDelete(ids);
      const deletedSet = new Set(res.deleted_ids);
      setItems((prev) => prev.filter((it) => !deletedSet.has(it.id) && !deletedSet.has(it.serial)));
      if (selectedItem && (deletedSet.has(selectedItem.id) || deletedSet.has(selectedItem.serial))) {
        setSelectedItem(null);
        setIsDrawerOpen(false);
      }
      setSheetSelectedIds([]);
      setPipelineSelectedIds([]);
      setPipelineClearKey((k) => k + 1);
      const skipped = res.skipped?.length ?? 0;
      addToast(
        skipped ? 'Delete finished with skips' : 'Deleted',
        `${res.deleted_count} deleted${skipped ? `, ${skipped} skipped` : ''}.`,
        skipped ? 'warning' : 'info',
      );
      void loadData({ silent: true });
    } catch (err: any) {
      addToast('Delete failed', err?.message || 'Could not delete campaigns', 'error');
    } finally {
      setIsBulkDeleting(false);
    }
  };

  // Local optimistic update for inline table editing
  const handleUpdateItemLocal = (id: string, changes: Partial<ContentCalendarItem>) => {
    setItems((prev) =>
      prev.map((it) => (it.id === id ? { ...it, ...changes } : it))
    );
    if (selectedItem?.id === id) {
      setSelectedItem((prev) => (prev ? { ...prev, ...changes } : null));
    }
  };

  // Export visible view to Excel
  const handleExportVisible = async () => {
    const toExport = filteredItemsForExport.length > 0 ? filteredItemsForExport : displayItems;
    if (toExport.length === 0) {
      addToast('No items to export', 'There are no items currently visible in the active filter.', 'info');
      return;
    }
    try {
      await exportFilteredContentCalendarToExcel(toExport, filter.client_name);
    } catch (err) {
      console.error('Content Calendar Excel export failed:', err);
      addToast('Export failed', 'Could not download the Content Calendar Excel file. Please try again.', 'error');
      return;
    }
    addToast(
      'Export complete',
      `Exported ${toExport.length} visible campaign ${toExport.length === 1 ? 'record' : 'records'} to Excel.`,
      'success'
    );
  };

  // Download template
  const handleDownloadTemplate = async () => {
    try {
      await downloadContentCalendarTemplate(constants);
    } catch (err) {
      console.error('Content Calendar Excel template download failed:', err);
      addToast('Download failed', 'Could not download the Content Calendar Excel template. Please try again.', 'error');
      return;
    }
    addToast('Template downloaded', 'Content Calendar blank Excel template saved to downloads.', 'info');
  };


  return (
    <ClientLookupContext.Provider value={resolveClient}>
    <div className="flex-1 flex flex-col h-full min-w-0 bg-surface overflow-hidden select-none">
      {/* Module Header & Universal Toolbar */}
      <div className="relative z-40 bg-surface border-b border-border shadow-2xs shrink-0 select-none overflow-visible">
        {/* Row 1: Title, Status Counters, View Mode Switcher & Add Content */}
        <div className="px-5 py-3 flex items-center justify-between gap-4 border-b border-border flex-wrap">
          {/* Left: Module Title & Status Counters */}
          <div className="flex items-center gap-3">
            <h1 className="text-h1 font-semibold text-fg tracking-tight inline-flex items-center gap-2">
              Content calendar
              {(user?.role === 'operations' || user?.permissions?.view_only) && (
                <span className="inline-flex items-center h-6 px-2 rounded-md text-[11px] font-medium uppercase tracking-wide bg-surface-2 text-fg-muted border border-border">
                  View only
                </span>
              )}
            </h1>
            <div className="flex items-center gap-2">
              {(stagesCount['Ready to Post'] || 0) > 0 && (
                <StatusPill variant="info" label={`${stagesCount['Ready to Post']} ready`} />
              )}
              {(stagesCount['Posted'] || 0) > 0 && (
                <StatusPill variant="success" label={`${stagesCount['Posted']} posted`} />
              )}
            </div>
          </div>

          {/* Right: View Mode Switcher & Primary Action */}
          <div className="flex items-center gap-2.5 flex-wrap">
            <SegmentedControl
              size="sm"
              value={viewMode}
              onValueChange={async (val) => {
                const mode = val as ContentCalendarViewMode;
                if (mode === viewMode) return;
                if (viewMode === 'settings' && isSettingsDirtyRef.current) {
                  const ok = await confirm({
                    title: 'Discard unsaved changes?',
                    description: 'You have unsaved changes to this client plan. If you switch clients, your changes will be lost.',
                    confirmLabel: 'Discard',
                    cancelLabel: 'Keep editing',
                    tone: 'danger',
                  });
                  if (!ok) return;
                }
                setViewMode(mode);
                try {
                  localStorage.setItem('reamarc_cc_view_mode', mode);
                } catch (e) {}
              }}
              options={[
                { value: 'overview', label: 'Overview', icon: LayoutDashboard },
                { value: 'table', label: 'Sheet', icon: Table },
                { value: 'pipeline', label: 'Pipeline', icon: Kanban },
                { value: 'calendar', label: 'Calendar', icon: Calendar },
                { value: 'settings', label: 'Settings', icon: Settings2 },
              ]}
            />

            {viewMode !== 'overview' && viewMode !== 'settings' && (
              <GenerateReportButton
                mode="staff"
                defaultWorkspaceId={
                  activeClients.find((c) => clientFilter !== 'all' && c.name === clientFilter)?.id || null
                }
              />
            )}

            {allowCreate && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => {
                  setEditingItem(null);
                  setIsModalOpen(true);
                }}
              >
                <Plus className="w-3.5 h-3.5 mr-1.5" />
                <span>Add content</span>
              </Button>
            )}
          </div>
        </div>

        {/* Row 2: Search, Filters & Secondary Actions (Sheet/Pipeline/Calendar specific) */}
        {viewMode !== 'overview' && viewMode !== 'settings' && (
          <div className="px-3 sm:px-5 py-2 flex items-center gap-2 min-w-0">
            {/* Left: Search & Filter Controls */}
            <div className="flex items-center gap-2 min-w-0 flex-1 overflow-x-auto overflow-y-visible">
              {/* Search Input */}
              <div className="relative w-52 shrink-0">
                <Search className="w-3.5 h-3.5 text-fg-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  placeholder="Search serial, copy, concept..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  className="w-full pl-8 pr-7 py-1.5 rounded-md bg-subtle border border-border text-xs text-fg placeholder:text-fg-muted focus:border-accent focus:outline-hidden"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => setSearchInput('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-fg-muted hover:text-fg transition cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {overviewDrill && (
                <span
                  data-testid="overview-drill-chip"
                  className="inline-flex items-center gap-1.5 h-7 max-w-full pl-2.5 pr-1 rounded-full bg-accent-soft-2 text-accent-text text-xs font-medium"
                >
                  <span className="truncate">{overviewDrill.label}</span>
                  <button
                    type="button"
                    onClick={() => setOverviewDrill(null)}
                    className="w-5 h-5 inline-flex items-center justify-center rounded-full hover:bg-accent-200 cursor-pointer"
                    aria-label="Clear overview filter"
                    title="Clear overview filter"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              )}

              {/* Client Filter */}
              <div className="w-40 shrink-0">
                <CustomSelect
                  size="sm"
                  icon={Briefcase}
                  value={clientFilter}
                  onChange={setClientFilter}
                  options={clientOptions}
                  placeholder="All clients"
                />
              </div>

              {/* Assignee Filter */}
              <div className="w-40 shrink-0">
                <CustomSelect
                  size="sm"
                  icon={User}
                  value={assigneeFilter}
                  onChange={setAssigneeFilter}
                  options={assigneeOptions}
                  placeholder="All assignees"
                />
              </div>

              {/* Quick Urgency Filter */}
              <div className="shrink-0">
                <SegmentedControl
                  size="sm"
                  value={quickFilter}
                  onValueChange={(val) => setQuickFilter(val as any)}
                  options={[
                    { value: 'all', label: 'All' },
                    { value: 'overdue', label: 'Overdue', count: overdueCount > 0 ? overdueCount : undefined },
                    { value: 'today', label: 'Today', count: todayCount > 0 ? todayCount : undefined },
                    { value: 'scheduled', label: 'Scheduled' },
                    { value: 'idle', label: 'Idle' },
                  ]}
                />
              </div>
            </div>

            {/* Right: Excel + selection actions (pinned so they never overlap filters) */}
            <div className="flex items-center gap-1.5 shrink-0">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    title="Export, download a template, or import from Excel"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 mr-1" />
                    <span>Excel</span>
                    <ChevronDown className="w-3 h-3 ml-1 text-fg-muted" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuItem
                    onClick={handleExportVisible}
                    className="flex items-start gap-2.5 p-2 cursor-pointer"
                  >
                    <Download className="w-4 h-4 text-success-fg shrink-0 mt-0.5" />
                    <div>
                      <div className="text-xs font-semibold text-fg">
                        Export visible view (.xlsx)
                      </div>
                      <div className="text-caption text-fg-muted leading-tight mt-0.5">
                        Exports strictly campaigns matching active filters
                      </div>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={handleDownloadTemplate}
                    className="flex items-start gap-2.5 p-2 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                    <div>
                      <div className="text-xs font-semibold text-fg">
                        Download template (.xlsx)
                      </div>
                      <div className="text-caption text-fg-muted leading-tight mt-0.5">
                        Blank formatted spreadsheet with options reference tab
                      </div>
                    </div>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => setIsImportModalOpen(true)}
                    className="flex items-start gap-2.5 p-2 cursor-pointer"
                  >
                    <Upload className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                    <div>
                      <div className="text-xs font-semibold text-fg">Import from file</div>
                      <div className="text-caption text-fg-muted leading-tight mt-0.5">
                        Add campaign rows from an Excel or CSV spreadsheet
                      </div>
                    </div>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              {viewMode === 'pipeline' && user?.role !== 'operations' && !user?.permissions?.view_only && (
                <Button
                  type="button"
                  variant={isPipelineSelectMode ? 'primary' : 'secondary'}
                  size="sm"
                  onClick={() => setIsPipelineSelectMode((v) => !v)}
                  title={isPipelineSelectMode ? 'Exit selection mode' : 'Click anywhere on cards to select them'}
                >
                  <CheckSquare className="w-3.5 h-3.5 mr-1" />
                  <span>{isPipelineSelectMode ? 'Done' : 'Select'}</span>
                </Button>
              )}

              {viewMode === 'pipeline' && pipelineSelectedIds.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={isBulkStageMoving}
                      title="Move all selected cards to a pipeline stage"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5 mr-1" />
                      <span>{isBulkStageMoving ? 'Moving…' : 'Move to stage'}</span>
                      <ChevronDown className="w-3 h-3 ml-1" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56 max-h-80 overflow-y-auto">
                    {stageColumns.map((stage) => (
                      <DropdownMenuItem
                        key={stage}
                        disabled={isBulkStageMoving}
                        onClick={() => void handleBulkStageMove(stage)}
                        className="flex items-center gap-2 cursor-pointer"
                      >
                        <span className="w-2 h-2 rounded-full bg-accent shrink-0" />
                        <span className="truncate">{stage}</span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}

              {(viewMode === 'table' || viewMode === 'pipeline') && activeSelectedIds.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      title="Actions for selected campaigns"
                    >
                      <span>{activeSelectedIds.length} selected</span>
                      <ChevronDown className="w-3 h-3 ml-1 text-fg-muted" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-56">
                    {allowBulkUpdate && (
                      <DropdownMenuItem
                        onClick={handleBulkUpdateOpen}
                        className="flex items-center gap-2 cursor-pointer"
                      >
                        <PencilLine className="w-4 h-4" />
                        Update fields
                      </DropdownMenuItem>
                    )}
                    {viewMode === 'pipeline' && (
                      <DropdownMenuItem
                        onClick={() => {
                          setPipelineClearKey((k) => k + 1);
                          setPipelineSelectedIds([]);
                        }}
                        className="flex items-center gap-2 cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                        Clear selection
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={isBulkDeleting}
                      onClick={() => void handleBulkDelete()}
                      className="flex items-center gap-2 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                      {isBulkDeleting ? 'Deleting…' : 'Delete selected'}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}

              {allowBulkUpdate && lastBulkJobId && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleBulkRevert()}
                  disabled={isBulkReverting}
                  title="Restore the fields from the last bulk update"
                >
                  <Undo2 className="w-3.5 h-3.5 mr-1" />
                  <span>{isBulkReverting ? 'Reverting…' : 'Revert'}</span>
                </Button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Main View Area */}
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden relative">
        {viewMode === 'overview' && (
          <ContentCalendarOverviewTab
            items={items}
            activeClients={activeClients}
            isLoading={isLoading}
            activeClientFilter={clientFilter}
            onSelectClientFilter={(name) => setClientFilter(name)}
            onSwitchViewMode={(mode) => {
              setViewMode(mode);
              try {
                localStorage.setItem('reamarc_cc_view_mode', mode);
              } catch (e) {}
            }}
            onSelectItem={(it) => {
              setSelectedItem(it);
              setIsDrawerOpen(true);
            }}
            onRefresh={() => void loadData({ silent: false })}
            onDrill={(drill) => {
              setOverviewDrill(drill);
              setQuickFilter('all');
              setViewMode('table');
              try {
                localStorage.setItem('reamarc_cc_view_mode', 'table');
              } catch (e) {}
            }}
            onShowOverdue={() => {
              setOverviewDrill(null);
              setQuickFilter('overdue');
              setViewMode('table');
              try {
                localStorage.setItem('reamarc_cc_view_mode', 'table');
              } catch (e) {}
            }}
            onAddContent={() => {
              setEditingItem(null);
              setIsModalOpen(true);
            }}
            onOpenSettings={(clientId?: string) => {
              setSettingsClientId(clientId ?? null);
              setViewMode('settings');
              try {
                localStorage.setItem('reamarc_cc_view_mode', 'settings');
              } catch {}
            }}
          />
        )}

        {viewMode === 'settings' && (
          <ContentCalendarSettingsTab
            initialClientId={settingsClientId}
            onDirtyChange={(dirty) => {
              isSettingsDirtyRef.current = dirty;
            }}
            onOpenOverview={() => {
              setViewMode('overview');
              try {
                localStorage.setItem('reamarc_cc_view_mode', 'overview');
              } catch {}
            }}
          />
        )}

        {viewMode === 'table' && (
          <div className="flex-1 flex flex-col min-h-0 min-w-0">
            {sheetExpectationSummary ? (
              <ClientExpectationsBanner summary={sheetExpectationSummary} />
            ) : null}
            <ContentCalendarTableView
              items={displayItems}
              isLoading={isLoading}
              error={error}
              onSelectItem={(it) => {
                setSelectedItem(it);
                setIsDrawerOpen(true);
              }}
              zoomLevel={zoomLevel}
              defaultRowHeight={defaultRowHeight}
              rowHeightsResetKey={rowHeightsResetKey}
              onZoomChange={handleZoomChange}
              onRowHeightChange={handleRowHeightChange}
              onResetRowHeights={handleResetRowHeights}
              onResetDefaults={handleResetDisplayDefaults}
              onUpdateItemLocal={handleUpdateItemLocal}
              onFilteredItemsChange={setFilteredItemsForExport}
              onSelectionMetaChange={handleSelectionMetaChange}
              constants={constants}
              activeClients={activeClients}
            />
          </div>
        )}

        {viewMode === 'pipeline' && (
          <ContentCalendarPipelineView
            items={displayItems}
            stages={stageColumns}
            actor={user}
            isLoading={isLoading}
            onSelectItem={(it) => {
              setSelectedItem(it);
              setIsDrawerOpen(true);
            }}
            onTransition={handleTransition}
            onSelectionMetaChange={handlePipelineSelectionMetaChange}
            clearSelectionKey={pipelineClearKey}
            isSelectMode={isPipelineSelectMode}
            onBulkStageMove={handleBulkStageMove}
          />
        )}

        {viewMode === 'calendar' && (
          <ContentCalendarMonthWeekView
            items={displayItems}
            isLoading={isLoading}
            onSelectItem={(it) => {
              setSelectedItem(it);
              setIsDrawerOpen(true);
            }}
            onUpdateItem={async (id, payload) => {
              await handleSaveItem({ id, ...payload });
            }}
          />
        )}
      </div>

      {/* Item Detail Inspector Drawer */}
      <ContentCalendarDrawer
        item={selectedItem}
        isOpen={isDrawerOpen}
        onClose={() => {
          setIsDrawerOpen(false);
          setSelectedItem(null);
        }}
        onEdit={(it) => {
          setEditingItem(it);
          setIsModalOpen(true);
        }}
        onDelete={handleDeleteItem}
        actor={user}
        onTransition={handleTransition}
        onItemUpdated={(updated) => {
          setSelectedItem(updated);
          setItems((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
        }}
      />

      {/* Item Create / Edit Modal */}
      <ContentCalendarModal
        isOpen={isModalOpen}
        onClose={() => {
          setIsModalOpen(false);
          setEditingItem(null);
        }}
        onSave={handleSaveItem}
        item={editingItem}
        constants={constants}
        activeClients={activeClients}
      />

      {/* Excel Sheet Import Modal */}
      <ContentCalendarImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        onSuccess={loadData}
        activeClients={activeClients}
      />

      <ContentCalendarBulkUpdateModal
        isOpen={isBulkUpdateOpen}
        onClose={() => setIsBulkUpdateOpen(false)}
        onSuccess={() => {
          setLastBulkJobId(readLastBulkJob()?.jobId ?? lastBulkJobId);
          if (viewMode === 'pipeline') {
            setPipelineClearKey((k) => k + 1);
            setPipelineSelectedIds([]);
          }
          void loadData({ silent: true });
        }}
        selectedItems={selectedBulkItems}
        constants={constants}
        activeClients={activeClients}
      />

    </div>
    </ClientLookupContext.Provider>
  );
};
