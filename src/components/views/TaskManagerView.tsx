import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Calendar,
  ChevronDown,
  Download,
  FileSpreadsheet,
  Kanban,
  LayoutDashboard,
  List,
  Mic,
  Plus,
  Rows3,
  Rows4,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { StatusPill } from '@/components/ui/StatusPill';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ErrorState } from '@/components/ui/ErrorState';
import { CalendarSkeleton, CardListSkeleton, FollowUpSkeleton, KanbanSkeleton, KpiRowSkeleton } from '@/components/ui/Skeletons';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useConfirm, usePrompt } from '@/components/ui/ConfirmProvider';
import { taskService } from '@/services/taskService';
import { TaskCompleteConfetti } from '@/components/task-manager/TaskCompleteConfetti';
import { TaskImportModal } from '@/components/task-manager/TaskImportModal';
import { downloadTaskTemplate, exportFilteredTasksToExcel } from '@/utils/taskExcel';
import {
  type Task,
  type TaskActor,
  type TaskAssignableUser,
  type TaskCounts,
  type TaskFilters,
  type TaskOverview,
  type TaskSavedView,
  type TaskScope,
  type TaskStatus,
  type TaskViewMode,
} from '@/types/task';
import { TaskFiltersPopover } from '@/components/task-manager/TaskFiltersPopover';
import { TaskListView } from '@/components/task-manager/TaskListView';
import { TaskKanbanView } from '@/components/task-manager/TaskKanbanView';
import { TaskCalendarView } from '@/components/task-manager/TaskCalendarView';
import { TaskFollowUpView } from '@/components/task-manager/TaskFollowUpView';
import { TaskOverviewTab } from '@/components/task-manager/TaskOverviewTab';
import { TaskDialog } from '@/components/task-manager/TaskDialog';
import { TaskVoiceModal } from '@/components/task-manager/TaskVoiceModal';
import { TaskLogTimeModal } from '@/components/task-manager/TaskLogTimeModal';
import { TaskShareModal } from '@/components/task-manager/TaskShareModal';
import { buildTaskShareUrl } from '@/utils/taskShareFormat';
import { TaskCompanyActivity } from '@/components/task-manager/TaskCompanyActivity';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useWorkspaces } from '@/hooks/useWorkspaces';
import { useTaskCounts } from '@/hooks/useTaskCounts';
import { canTransitionTo, canUseVoiceTask, isAdmin, stageChangeNeedsReason } from '@/utils/taskAccess';
import { collapseAssignmentGroups, isSharedStageCard } from '@/utils/taskAssignmentGroup';
import type { BoardDensity } from '@/components/task-manager/TaskPipelineCard';
import {
  appendUniqueTasks,
  mergePolledTaskPage,
  overlayPendingStages,
  taskListCacheKey,
  taskManagerViewCache,
} from '@/utils/taskManagerViewCache';

const SCOPE_OPTIONS: { value: TaskScope; label: string }[] = [
  { value: 'mine', label: 'My tasks' },
  { value: 'assigned_by_me', label: 'Assigned by me' },
  { value: 'created_by_me', label: 'Created by me' },
  { value: 'watching', label: 'Watching' },
  { value: 'all', label: 'All visible' },
];

const SUMMARY_CHIPS: { key: 'open' | 'overdue' | 'blocked' | 'in_review'; label: string; variant: 'accent' | 'danger' | 'info' }[] = [
  { key: 'open', label: 'open', variant: 'accent' },
  { key: 'overdue', label: 'overdue', variant: 'danger' },
  { key: 'blocked', label: 'blocked', variant: 'danger' },
  { key: 'in_review', label: 'in review', variant: 'info' },
];

function scopeLabel(scope?: TaskScope) {
  return SCOPE_OPTIONS.find((opt) => opt.value === (scope || 'all'))?.label || 'All visible';
}

function TaskSummaryCounts({ counts }: { counts?: TaskCounts | null }) {
  return (
    <div
      className="flex items-center gap-1.5 flex-wrap min-w-0"
      data-testid="task-summary-counts"
      role="group"
      aria-label="Task summary"
    >
      {SUMMARY_CHIPS.map((chip) => (
        <StatusPill
          key={chip.key}
          data-testid={`task-count-${chip.key.replace('_', '-')}`}
          variant={chip.variant}
          label={`${counts?.[chip.key] ?? 0} ${chip.label}`}
          hasDot
          className="font-sans font-numeric tabular-nums"
        />
      ))}
    </div>
  );
}

function actorFromUser(user: any): TaskActor | null {
  if (!user) return null;
  return {
    id: user.id,
    role: user.role,
    full_name: user.full_name || user.name,
    name: user.name,
    departments: user.departments,
    primary_department: user.primary_department,
    department: user.department,
    is_active: user.is_active !== false,
  };
}

function readSection(): { view?: TaskViewMode; stage?: TaskStatus | 'all' } {
  try {
    const raw = sessionStorage.getItem('reamarc_tasks_section') || '';
    if (raw === 'follow-up') return { view: 'follow-up' };
    if (raw === 'overview') return { view: 'overview' };
    if (raw === 'all') return { stage: 'all' };
    if (['todo', 'in_progress', 'in_review', 'completed'].includes(raw)) return { stage: raw as TaskStatus };
  } catch {
    /* ignore */
  }
  return {};
}

/** Quiet board refresh while Tasks stays open (two people watching the same list). */
export const TASKS_LIVE_POLL_MS = 60_000;
const TASKS_LIVE_POLL_BACKOFF_MS = 30_000;

export const TaskManagerView: React.FC = () => {
  const { user } = useAuth();
  const { addToast } = useToast();
  const confirm = useConfirm();
  const prompt = usePrompt();
  const actor = actorFromUser(user);
  const { workspaces } = useWorkspaces();
  const { counts: polledCounts } = useTaskCounts();

  const [viewMode, setViewMode] = useState<TaskViewMode>(() => {
    try {
      const saved = localStorage.getItem('reamarc_tasks_view_mode') as TaskViewMode;
      if (saved && ['list', 'kanban', 'calendar', 'follow-up', 'overview', 'activity'].includes(saved)) return saved;
    } catch {
      /* ignore */
    }
    const section = readSection();
    return section.view || 'list';
  });
  const [filters, setFilters] = useState<TaskFilters>(() => ({
    scope: 'all',
    stage: readSection().stage || 'all',
  }));
  const [searchInput, setSearchInput] = useState('');
  const [tasks, setTasks] = useState<Task[]>([]);
  const [arrivingId, setArrivingId] = useState<string | null>(null);
  const [leavingId, setLeavingId] = useState<string | null>(null);
  const [confetti, setConfetti] = useState<{ x: number; y: number; key: number } | null>(null);
  const [counts, setCounts] = useState<TaskCounts | null>(null);
  const [overview, setOverview] = useState<TaskOverview | null>(null);
  const [followUp, setFollowUp] = useState<Record<string, Task[]> | null>(null);
  const [assignable, setAssignable] = useState<TaskAssignableUser[]>([]);
  const [savedViews, setSavedViews] = useState<TaskSavedView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [activeTask, setActiveTask] = useState<Task | null>(null);
  const [logTimeTask, setLogTimeTask] = useState<Task | null>(null);
  const [shareTask, setShareTask] = useState<Task | null>(null);
  const [defaultDue, setDefaultDue] = useState<string | undefined>();
  const [defaultStage, setDefaultStage] = useState<TaskStatus | undefined>();
  const [boardDensity, setBoardDensity] = useState<BoardDensity>(() => {
    try {
      const saved = localStorage.getItem('reamarc_tasks_board_density');
      if (saved === 'compact' || saved === 'comfortable') return saved;
    } catch {
      /* ignore */
    }
    return 'comfortable';
  });
  const [focusAssignee, setFocusAssignee] = useState(false);
  const [stageCounts, setStageCounts] = useState<Partial<Record<TaskStatus, number>>>({});
  const [truncated, setTruncated] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const loadGen = useRef(0);
  const motionBusy = useRef(false);
  const pendingMoves = useRef(new Map<string, TaskStatus>());
  const tasksRef = useRef<Task[]>([]);
  tasksRef.current = tasks;

  useEffect(() => {
    const timer = setTimeout(() => {
      const q = searchInput.trim() ? searchInput : undefined;
      setFilters((prev) => (prev.q === q ? prev : { ...prev, q }));
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  motionBusy.current = Boolean(leavingId || arrivingId || pendingMoves.current.size);

  const persistList = (key: string, next: { items: Task[]; total: number; truncated: boolean; stage_counts?: Partial<Record<TaskStatus, number>> }) => {
    taskManagerViewCache.setList(key, {
      items: next.items,
      total: next.total,
      page: 1,
      limit: next.items.length,
      truncated: next.truncated,
      stage_counts: next.stage_counts,
    });
  };

  const load = useCallback(async (opts?: { silent?: boolean; append?: boolean }) => {
    const append = Boolean(opts?.append);
    let silent = Boolean(opts?.silent);
    const gen = ++loadGen.current;
    const cacheKey = taskListCacheKey(filters);
    if (!silent && !append) {
      const hit = taskManagerViewCache.getList(cacheKey);
      if (hit?.data) {
        setTasks(hit.data.items || []);
        setStageCounts(hit.data.stage_counts || {});
        setTruncated(Boolean(hit.data.truncated) || (hit.data.total || 0) > (hit.data.items || []).length);
        setLoading(false);
        silent = true;
      } else {
        setTasks([]);
        setLoading(true);
      }
    }
    if (!silent) setError(null);
    try {
      if (silent) {
        const list = await taskService.getAllTasks(filters, { cap: Math.max(tasksRef.current.length, 200) });
        if (motionBusy.current || gen !== loadGen.current) return;
        const merged = overlayPendingStages(
          mergePolledTaskPage(tasksRef.current, list.items || []),
          pendingMoves.current,
        );
        const truncatedNow = Boolean(list.truncated) || (list.total || 0) > merged.length;
        setTasks(merged);
        setStageCounts(list.stage_counts || {});
        setTruncated(truncatedNow);
        persistList(cacheKey, { items: merged, total: list.total, truncated: truncatedNow, stage_counts: list.stage_counts });
        if (viewMode === 'overview') {
          setOverview(await taskService.getOverview());
        }
        if (viewMode === 'follow-up') {
          setFollowUp(await taskService.getFollowUp());
        }
        return;
      }
      if (append) {
        const list = await taskService.getAllTasks(filters, { cap: tasksRef.current.length + 200 });
        if (gen !== loadGen.current) return;
        const merged = appendUniqueTasks(tasksRef.current, list.items || []);
        const truncatedNow = Boolean(list.truncated) || (list.total || 0) > merged.length;
        setTasks(merged);
        setStageCounts(list.stage_counts || {});
        setTruncated(truncatedNow);
        persistList(cacheKey, { items: merged, total: list.total, truncated: truncatedNow, stage_counts: list.stage_counts });
        return;
      }
      const [list, c, a, views] = await Promise.all([
        taskService.getAllTasks(filters),
        taskService.getCounts(),
        taskService.getAssignable(),
        taskService.getSavedViews().catch(() => ({ items: [] as TaskSavedView[] })),
      ]);
      if (gen !== loadGen.current) return;
      const nextItems = list.items || [];
      const truncatedNow = Boolean(list.truncated) || (list.total || 0) > nextItems.length;
      setTasks(nextItems);
      setCounts(c);
      setStageCounts(list.stage_counts || {});
      setTruncated(truncatedNow);
      setAssignable(a.items || []);
      setSavedViews(views.items || []);
      persistList(cacheKey, { items: nextItems, total: list.total, truncated: truncatedNow, stage_counts: list.stage_counts });
      if (viewMode === 'overview') {
        setOverview(await taskService.getOverview());
      }
      if (viewMode === 'follow-up') {
        setFollowUp(await taskService.getFollowUp());
      }
    } catch (err: any) {
      if (!silent && !append) {
        setError(err?.message || 'Failed to load tasks');
        return;
      }
      if (silent) throw err;
    } finally {
      if (!silent && !append && gen === loadGen.current) setLoading(false);
    }
  }, [filters, viewMode]);

  useEffect(() => {
    void load().catch(() => undefined);
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    let delay = TASKS_LIVE_POLL_MS;

    const clearTimer = () => {
      if (timer != null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const schedule = () => {
      clearTimer();
      timer = window.setTimeout(() => {
        void refresh(true);
      }, delay);
    };

    const refresh = async (fromTimer: boolean) => {
      if (cancelled) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        if (fromTimer) schedule();
        return;
      }
      if (motionBusy.current) {
        schedule();
        return;
      }
      try {
        await load({ silent: true });
        delay = TASKS_LIVE_POLL_MS;
      } catch (err: any) {
        delay = err?.status === 429 ? TASKS_LIVE_POLL_BACKOFF_MS : TASKS_LIVE_POLL_MS;
      }
      if (!cancelled) schedule();
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh(false);
    };

    schedule();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  useEffect(() => {
    const onSection = () => {
      const section = readSection();
      if (section.view) {
        setViewMode(section.view);
      }
      if (section.stage) {
        setFilters((f) => ({ ...f, stage: section.stage }));
        setViewMode('list');
      }
    };
    window.addEventListener('reamarc-tasks-section', onSection);
    onSection();
    return () => window.removeEventListener('reamarc-tasks-section', onSection);
  }, []);

  useEffect(() => {
    const openStored = async () => {
      let id: string | null = null;
      try {
        id = sessionStorage.getItem('reamarc_open_task_id');
        if (!id) return;
        sessionStorage.removeItem('reamarc_open_task_id');
      } catch {
        return;
      }
      try {
        const task = await taskService.getTask(id);
        setActiveTask(task);
        setDialogOpen(true);
      } catch (err: any) {
        addToast(
          'Could not open task',
          err?.message || 'This task may not exist or you may not have access to view it.',
          'warning',
        );
      }
    };
    void openStored();
    const onOpen = () => void openStored();
    window.addEventListener('reamarc-open-task', onOpen);
    return () => window.removeEventListener('reamarc-open-task', onOpen);
  }, [addToast]);

  const boardTasks = useMemo(() => collapseAssignmentGroups(tasks, actor?.id), [tasks, actor?.id]);
  const displayedStageCounts = useMemo(() => {
    const next: Partial<Record<TaskStatus, number>> = { todo: 0, in_progress: 0, in_review: 0, completed: 0 };
    for (const task of boardTasks) {
      if (task.status === 'cancelled') continue;
      next[task.status] = (next[task.status] || 0) + 1;
    }
    return next;
  }, [boardTasks]);

  const departments = useMemo(() => {
    const set = new Set<string>();
    for (const t of tasks) if (t.department) set.add(t.department);
    for (const u of assignable) if (u.department) set.add(u.department);
    return [...set].sort();
  }, [tasks, assignable]);

  const openTask = (task: Task, opts?: { focusAssignee?: boolean }) => {
    setActiveTask(task);
    setDefaultDue(undefined);
    setDefaultStage(undefined);
    setFocusAssignee(Boolean(opts?.focusAssignee));
    setDialogOpen(true);
  };

  const openCreate = (due?: string, stage?: TaskStatus) => {
    setActiveTask(null);
    setDefaultDue(due);
    setDefaultStage(stage);
    setFocusAssignee(false);
    setDialogOpen(true);
  };

  const applyStageChange = async (task: Task, to: TaskStatus, origin?: { x: number; y: number }) => {
    if (task.status === to) return;
    if (isSharedStageCard(task) && task.assignee_id !== actor?.id) {
      addToast('Open the task', 'Each person has their own stage. Open a copy to move it.', 'info');
      return;
    }
    const needsReason = stageChangeNeedsReason(task.status, to);
    if (!canTransitionTo(actor, task, to, needsReason ? 'x' : undefined)) {
      addToast('Cannot move task', 'That stage change is not allowed.', 'error');
      return;
    }
    let reason: string | undefined;
    if (needsReason) {
      const entered = await prompt({ title: 'Send back', label: 'Reason' });
      if (!entered?.trim()) return;
      reason = entered.trim();
    }
    loadGen.current += 1;
    pendingMoves.current.set(task.id, to);
    motionBusy.current = true;
    let reduced = false;
    try {
      reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      reduced = false;
    }
    const leavesFilteredStage = Boolean(filters.stage && filters.stage !== 'all' && filters.stage !== to);
    if (leavesFilteredStage && !reduced) {
      setLeavingId(task.id);
      await new Promise((resolve) => window.setTimeout(resolve, 240));
      setLeavingId(null);
    }
    setTasks((cur) => cur.map((t) => (t.id === task.id ? { ...t, status: to } : t)));
    setStageCounts((cur) => {
      const from = task.status;
      const next = { ...cur };
      if (typeof next[from] === 'number') next[from] = Math.max(0, (next[from] || 0) - 1);
      next[to] = (next[to] || 0) + 1;
      return next;
    });
    if (!reduced) {
      setArrivingId(task.id);
      window.setTimeout(() => setArrivingId((current) => (current === task.id ? null : current)), 340);
    }
    if (to === 'completed' && !reduced && origin) {
      setConfetti({ x: origin.x, y: origin.y, key: Date.now() });
    }
    try {
      const updated = await taskService.changeStage(task.id, to, reason);
      pendingMoves.current.delete(task.id);
      motionBusy.current = Boolean(leavingId || arrivingId || pendingMoves.current.size);
      setTasks((cur) => cur.map((t) => (t.id === updated.id ? updated : t)));
    } catch (err) {
      pendingMoves.current.delete(task.id);
      motionBusy.current = Boolean(leavingId || arrivingId || pendingMoves.current.size);
      setTasks((cur) => cur.map((t) => (t.id === task.id ? task : t)));
      setStageCounts((cur) => {
        const next = { ...cur };
        if (typeof next[to] === 'number') next[to] = Math.max(0, (next[to] || 0) - 1);
        next[task.status] = (next[task.status] || 0) + 1;
        return next;
      });
      throw err;
    }
  };

  const handleAction = async (task: Task, action: string, origin?: { x: number; y: number }) => {
    try {
      if (action === 'open') return openTask(task);
      if (action === 'start') {
        await applyStageChange(task, 'in_progress', origin);
        return;
      }
      if (action === 'submit') {
        await applyStageChange(task, 'in_review', origin);
        return;
      }
      if (action === 'approve') {
        await applyStageChange(task, 'completed', origin);
        return;
      }
      if (action === 'reassign') {
        openTask(task, { focusAssignee: true });
        return;
      }
      if (action === 'block') {
        if (task.blocked) {
          const updated = await taskService.setBlocked(task.id, false);
          setTasks((cur) => cur.map((t) => (t.id === updated.id ? updated : t)));
        } else {
          const reason = await prompt({ title: 'Mark blocked', label: 'Reason' });
          if (!reason) return;
          const updated = await taskService.setBlocked(task.id, true, reason);
          setTasks((cur) => cur.map((t) => (t.id === updated.id ? updated : t)));
        }
        return;
      }
      if (action === 'cancel') {
        const reason = await prompt({ title: 'Cancel task', label: 'Reason' });
        if (!reason) return;
        const updated = await taskService.cancel(task.id, reason);
        setTasks((cur) => cur.map((t) => (t.id === updated.id ? updated : t)));
        return;
      }
      if (action === 'share') {
        setShareTask(task);
        return;
      }
      if (action === 'copy') {
        await navigator.clipboard.writeText(buildTaskShareUrl(task.id));
        addToast('Link copied', task.serial, 'success');
      }
    } catch (err: any) {
      addToast('Action failed', err?.message || 'Could not update task', 'error');
    }
  };

  return (
    <div className="flex-1 flex flex-col h-full min-w-0 bg-surface overflow-hidden select-none" data-testid="task-manager-view">
      <div className="relative z-40 bg-surface border-b border-border shadow-2xs shrink-0">
        <div className="px-5 py-3 flex items-center justify-between gap-4 flex-wrap">
          <h1 className="text-h1 font-semibold text-fg tracking-tight">Tasks</h1>
          <div className="flex items-center gap-2.5 flex-wrap">
            <SegmentedControl
              size="sm"
              value={viewMode}
              onValueChange={(val) => {
                const mode = val as TaskViewMode;
                setViewMode(mode);
                try {
                  localStorage.setItem('reamarc_tasks_view_mode', mode);
                } catch {
                  /* ignore */
                }
              }}
              options={[
                { value: 'list', label: 'List', icon: List },
                { value: 'kanban', label: 'Task pipeline', icon: Kanban },
                { value: 'calendar', label: 'Calendar', icon: Calendar },
                { value: 'follow-up', label: 'Follow-up', icon: LayoutDashboard },
                { value: 'overview', label: 'Overview', icon: LayoutDashboard },
                ...(isAdmin(actor) ? [{ value: 'activity', label: 'Activity', icon: Activity }] : []),
              ]}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="secondary" size="sm" title="Export tasks to Excel or download template">
                  <Download className="w-3.5 h-3.5 mr-1" />
                  Export
                  <ChevronDown className="w-3 h-3 ml-1 text-fg-muted" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64 p-1">
                <DropdownMenuItem
                  className="flex items-start gap-2.5 px-2.5 py-2 rounded-md cursor-pointer"
                  onSelect={() => {
                    if (!tasks.length) {
                      addToast('Nothing to export', 'No tasks match the current filters.', 'info');
                      return;
                    }
                    void (async () => {
                      try {
                        await exportFilteredTasksToExcel(tasks);
                        addToast(
                          'Export complete',
                          `Exported ${tasks.length} visible task ${tasks.length === 1 ? 'record' : 'records'} to Excel.`,
                          'success',
                        );
                      } catch (err) {
                        console.error('Tasks Excel export failed:', err);
                        addToast('Export failed', 'Could not download the tasks Excel file. Please try again.', 'error');
                      }
                    })();
                  }}
                >
                  <FileSpreadsheet className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-semibold text-fg">Export visible tasks</div>
                    <div className="text-[11px] text-fg-muted">Current filters and search only</div>
                  </div>
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="flex items-start gap-2.5 px-2.5 py-2 rounded-md cursor-pointer"
                  onSelect={() => {
                    void (async () => {
                      try {
                        await downloadTaskTemplate();
                        addToast('Template downloaded', 'Tasks blank Excel template saved to downloads.', 'info');
                      } catch (err) {
                        console.error('Tasks Excel template download failed:', err);
                        addToast('Download failed', 'Could not download the tasks Excel template. Please try again.', 'error');
                      }
                    })();
                  }}
                >
                  <Download className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                  <div>
                    <div className="text-xs font-semibold text-fg">Download template (.xlsx)</div>
                    <div className="text-[11px] text-fg-muted">Blank sheet with the import columns</div>
                  </div>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button type="button" variant="secondary" size="sm" title="Import task rows from Excel" onClick={() => setImportOpen(true)}>
              <Upload className="w-3.5 h-3.5 mr-1" />
              Import
            </Button>
            {canUseVoiceTask(actor) && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setVoiceOpen(true)}
                title="Assign task by voice command (Admin & Team Leads)"
              >
                <Mic className="w-3.5 h-3.5 mr-1" />
                Voice task
              </Button>
            )}
            <Button type="button" variant="primary" size="sm" onClick={() => openCreate()}>
              <Plus className="w-3.5 h-3.5 mr-1.5" />
              Add task
            </Button>
          </div>
        </div>
        {viewMode !== 'overview' && (
          <div className="px-3 sm:px-5 py-2.5 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-1 min-w-0 flex-wrap">
              <div className="relative w-full sm:w-60">
                <Search className="w-3.5 h-3.5 text-fg-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  placeholder="Search serial or title…"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  className="w-full pl-8 pr-7 py-1.5 rounded-md bg-subtle border border-border text-xs text-fg placeholder:text-fg-muted focus:border-accent focus:outline-hidden"
                />
                {searchInput && (
                  <button type="button" onClick={() => setSearchInput('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-fg-muted hover:text-fg">
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="min-w-[8.5rem] justify-between"
                    aria-label={`Task scope: ${scopeLabel(filters.scope)}`}
                    data-testid="task-scope-select"
                    trailingIcon={ChevronDown}
                  >
                    {scopeLabel(filters.scope)}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuRadioGroup
                    value={filters.scope || 'all'}
                    onValueChange={(val) => setFilters((f) => ({ ...f, scope: val as TaskScope }))}
                  >
                    {SCOPE_OPTIONS.map((opt) => (
                      <DropdownMenuRadioItem
                        key={opt.value}
                        value={opt.value}
                        data-testid={`task-scope-${opt.value}`}
                      >
                        {opt.label}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <TaskFiltersPopover
                filters={filters}
                onChange={setFilters}
                assignees={assignable}
                departments={departments}
                workspaces={workspaces.map((w) => ({ id: w.id, name: w.name }))}
              />
              <TaskSummaryCounts counts={polledCounts || counts} />
              {savedViews.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" size="sm" variant="secondary">Saved views</Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {savedViews.map((v) => (
                      <DropdownMenuItem
                        key={v.id}
                        className="flex items-center justify-between gap-3"
                        onSelect={() => setFilters(v.filters || {})}
                      >
                        <span>{v.name}</span>
                        <button
                          type="button"
                          aria-label={`Delete ${v.name}`}
                          className="p-1 rounded-sm text-fg-muted hover:text-danger-fg"
                          onClick={async (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            const ok = await confirm({
                              title: `Delete saved view “${v.name}”?`,
                              confirmLabel: 'Delete',
                              tone: 'danger',
                            });
                            if (!ok) return;
                            await taskService.deleteSavedView(v.id);
                            await load();
                          }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {viewMode === 'kanban' && (
                <SegmentedControl
                  size="sm"
                  aria-label="Board density"
                  value={boardDensity}
                  onValueChange={(val) => {
                    const next = val === 'compact' ? 'compact' : 'comfortable';
                    setBoardDensity(next);
                    try {
                      localStorage.setItem('reamarc_tasks_board_density', next);
                    } catch {
                      /* ignore */
                    }
                  }}
                  options={[
                    {
                      value: 'compact',
                      icon: (props) => (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="inline-flex" aria-hidden>
                              <Rows4 {...props} />
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>Compact</TooltipContent>
                        </Tooltip>
                      ),
                      label: <span className="md:max-[1439px]:sr-only">Compact</span>,
                    },
                    {
                      value: 'comfortable',
                      icon: (props) => (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="inline-flex" aria-hidden>
                              <Rows3 {...props} />
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>Comfortable</TooltipContent>
                        </Tooltip>
                      ),
                      label: <span className="md:max-[1439px]:sr-only">Comfortable</span>,
                    },
                  ]}
                />
              )}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="whitespace-nowrap"
                onClick={async () => {
                  const name = await prompt({ title: 'Save view', label: 'Name' });
                  if (!name) return;
                  await taskService.createSavedView({ name, view: viewMode, filters });
                  addToast('View saved', name, 'success');
                  await load();
                }}
              >
                Save view
              </Button>
            </div>
          </div>
        )}
      </div>

      {truncated && (
        <div className="px-5 py-1.5 text-xs text-fg-muted border-b border-border bg-subtle flex items-center justify-between gap-3">
          <span>
            Showing {tasks.length} of more matching tasks
          </span>
          <Button type="button" size="sm" variant="secondary" onClick={() => void load({ append: true })}>
            Load more
          </Button>
        </div>
      )}
      {error ? (
        <ErrorState title="Failed to load tasks" message={error} onRetry={() => void load()} />
      ) : loading ? (
        <div className="flex-1 min-h-0 overflow-auto p-4" data-testid="task-module-skeleton">
          {viewMode === 'kanban' ? (
            <KanbanSkeleton columns={4} />
          ) : viewMode === 'calendar' ? (
            <CalendarSkeleton />
          ) : viewMode === 'follow-up' ? (
            <FollowUpSkeleton className="p-0" />
          ) : viewMode === 'overview' ? (
            <div className="space-y-4">
              <KpiRowSkeleton />
              <CardListSkeleton rows={6} />
            </div>
          ) : (
            <CardListSkeleton rows={8} />
          )}
        </div>
      ) : viewMode === 'list' ? (
        <TaskListView
          tasks={boardTasks}
          actor={actor}
          onOpen={openTask}
          onLogTime={(t) => setLogTimeTask(t)}
          onAction={handleAction}
          onViewAll={(stage) => setFilters((f) => ({ ...f, stage }))}
          focusedStage={filters.stage}
          stageCounts={displayedStageCounts}
          arrivingId={arrivingId}
          leavingId={leavingId}
          onDropTask={async (taskId, to) => {
            const task = tasks.find((t) => t.id === taskId);
            if (!task || task.status === to) return;
            try {
              await applyStageChange(task, to);
            } catch (err: any) {
              addToast('Action failed', err?.message || 'Could not update task', 'error');
            }
          }}
        />
      ) : viewMode === 'kanban' ? (
        <TaskKanbanView
          tasks={boardTasks}
          stageCounts={stageCounts}
          actor={actor}
          density={boardDensity}
          onOpen={openTask}
          onLogTime={(t) => setLogTimeTask(t)}
          onStageChange={async (task, to) => {
            await applyStageChange(task, to);
          }}
          onAddToStage={(stage) => openCreate(undefined, stage)}
        />
      ) : viewMode === 'calendar' ? (
        <TaskCalendarView
          tasks={tasks}
          actor={actor}
          onOpen={openTask}
          onCreateForDate={(iso) => openCreate(iso)}
          onReschedule={async (task, iso) => {
            const updated = await taskService.patchTask(task.id, { due_date: iso, if_updated_at: task.updated_at });
            setTasks((cur) => cur.map((t) => (t.id === updated.id ? updated : t)));
          }}
        />
      ) : viewMode === 'follow-up' ? (
        <TaskFollowUpView tasks={tasks} buckets={followUp || undefined} actor={actor} onOpen={openTask} onAction={handleAction} />
      ) : viewMode === 'activity' && isAdmin(actor) ? (
        <TaskCompanyActivity
          actors={assignable}
          onOpenTask={async (id) => {
            try {
              const task = await taskService.getTask(id);
              openTask(task);
            } catch {
              /* ignore */
            }
          }}
        />
      ) : (
        <TaskOverviewTab
          overview={overview}
          onSelectPerson={(id) => {
            setFilters((f) => ({ ...f, assignee_id: id, scope: 'all' }));
            setViewMode('list');
          }}
        />
      )}

      <TaskDialog
        open={dialogOpen}
        task={activeTask}
        actor={actor}
        assignable={assignable}
        defaultDue={defaultDue}
        defaultStage={defaultStage}
        focusAssignee={focusAssignee}
        onOpenTask={(next) => setActiveTask(next)}
        onClose={() => {
          setDialogOpen(false);
          setActiveTask(null);
          setDefaultStage(undefined);
          setFocusAssignee(false);
          try {
            const params = new URLSearchParams(window.location.search);
            if (params.has('task')) {
              params.delete('task');
              const qs = params.toString();
              window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
            }
          } catch {
            /* ignore */
          }
        }}
        onDeleted={(task) => {
          setDialogOpen(false);
          setActiveTask(null);
          setTasks((cur) => cur.filter((t) => t.id !== task.id));
          setStageCounts((cur) => {
            const key = task.status;
            const next = { ...cur };
            if (typeof next[key] === 'number') next[key] = Math.max(0, (next[key] || 0) - 1);
            return next;
          });
          taskManagerViewCache.invalidateLists();
        }}
        onSaved={(task, opts) => {
          setActiveTask((cur) => (cur && cur.id !== task.id ? cur : task));
          setTasks((cur) => {
            const idx = cur.findIndex((t) => t.id === task.id);
            if (idx === -1) return task.parent_id ? cur : [task, ...cur];
            const next = [...cur];
            next[idx] = { ...cur[idx], ...task };
            return next;
          });
          if (opts?.refreshList !== false) {
            taskManagerViewCache.invalidateLists();
            void load();
          }
        }}
      />
      {canUseVoiceTask(actor) && (
        <TaskVoiceModal
          open={voiceOpen}
          onClose={() => setVoiceOpen(false)}
          assignable={assignable}
          actor={actor}
          workspaces={workspaces.map((w) => ({ id: w.id, name: w.name }))}
          onSaved={() => {
            taskManagerViewCache.invalidateLists();
            void load();
          }}
        />
      )}
      <TaskLogTimeModal
        task={logTimeTask}
        isOpen={Boolean(logTimeTask)}
        onClose={() => setLogTimeTask(null)}
        onSuccess={() => {
          taskManagerViewCache.invalidateLists();
          void load();
        }}
      />
      <TaskShareModal
        task={shareTask}
        isOpen={Boolean(shareTask)}
        onClose={() => setShareTask(null)}
      />
      <TaskImportModal
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        onSuccess={() => {
          taskManagerViewCache.invalidateLists();
          void load();
        }}
        people={assignable}
        clients={workspaces.map((w) => ({ id: w.id, name: w.name }))}
      />
      {confetti ? (
        <TaskCompleteConfetti
          key={confetti.key}
          x={confetti.x}
          y={confetti.y}
          onDone={() => setConfetti(null)}
        />
      ) : null}
    </div>
  );
};
