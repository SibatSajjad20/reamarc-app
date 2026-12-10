export type TaskStatus = 'todo' | 'in_progress' | 'review' | 'completed';
export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent';

export const TASK_STAGES: { value: TaskStatus; label: string }[] = [
  { value: 'todo', label: 'To Do' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'review', label: 'In Review' },
  { value: 'completed', label: 'Completed' },
];

export const TASK_PRIORITY_OPTIONS: { value: TaskPriority; label: string }[] = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'urgent', label: 'Urgent' },
];

export type TaskComment = {
  id: string;
  user_id: string;
  user_name: string;
  text: string;
  created_at: string;
};

export interface TaskAssignmentPeer {
  id: string;
  serial: string;
  assignee_id: string;
  assignee_name: string;
  status: TaskStatus;
}

export interface TaskAssignmentGroup {
  id: string;
  rollup_status: TaskStatus;
  done_count: number;
  total_count: number;
  peers: TaskAssignmentPeer[];
}

export type TaskChecklistItem = {
  id: string;
  text: string;
  done: boolean;
};

export type TaskAttachment = {
  id: string;
  task_id?: string;
  kind: 'upload' | 'drive' | 'link';
  name: string;
  url?: string | null;
};

export type Task = {
  id: string;
  serial?: string;
  title: string;
  description?: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  blocked?: boolean;
  blocked_reason?: string | null;
  creator_id?: string | null;
  assignee_id?: string | null;
  assignee_name?: string | null;
  assignee_role?: string | null;
  assigner_id?: string | null;
  assigner_name?: string | null;
  assigner_role?: string | null;
  department?: string | null;
  involved_ids?: string[] | null;
  assignment_group_id?: string | null;
  assignment_group?: TaskAssignmentGroup | null;
  start_date?: string | null;
  due_date?: string | null;
  due_time?: string | null;
  estimate_hours?: number | null;
  logged_hours?: number | null;
  client_id?: string | null;
  client_name?: string | null;
  related?: { workspace_id?: string | null; client_name?: string | null } | null;
  checklist?: TaskChecklistItem[];
  attachments_count?: number;
  creator_name?: string;
  comments?: TaskComment[];
  comments_count?: number;
  view_only?: boolean;
  /** Collective tasks: sub-tasks link to their main task; the main task's assignee is the lead owner. */
  parent_id?: string | null;
  lead_owner_id?: string | null;
  parent?: { id: string; serial?: string; title?: string; assignee_name?: string } | null;
  subtasks?: Task[];
  subtasks_count?: number;
  subtasks_done?: number;
  subtask_progress?: number | null;
  own_logged_hours?: number | null;
  subtasks_logged_hours?: number | null;
};

export type CollectiveSubtaskDraft = { key: string; title: string; assignee_id: string };

export const MAX_COLLECTIVE_SUBTASKS = 15;

export function newSubtaskDraft(seed?: Partial<CollectiveSubtaskDraft>): CollectiveSubtaskDraft {
  return {
    key: `sub_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    title: seed?.title || '',
    assignee_id: seed?.assignee_id || '',
  };
}

export type TaskActorLike = {
  id?: string | null;
  role?: string | null;
  department?: string | null;
  primary_department?: string | null;
  departments?: string[] | null;
};

export type TaskListResponse = {
  items: Task[];
  total: number;
  page: number;
  limit: number;
  stage_counts?: Partial<Record<TaskStatus, number>>;
};

export type TaskPerson = {
  id: string;
  name: string;
  full_name?: string;
  department?: string;
  role?: string;
};

export type TaskClientOption = {
  id: string;
  name: string;
};

function asList(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    const obj = raw as { items?: unknown; results?: unknown; data?: unknown };
    if (Array.isArray(obj.items)) return obj.items;
    if (Array.isArray(obj.results)) return obj.results;
    if (Array.isArray(obj.data)) return obj.data;
  }
  return [];
}

export function normalizePeople(raw: unknown): TaskPerson[] {
  const seen = new Set<string>();
  const out: TaskPerson[] = [];
  for (const row of asList(raw)) {
    const id = String(row?.id || row?.user_id || row?._id || '').trim();
    const role = String(row?.role || '').toLowerCase();
    if (!id || seen.has(id) || role === 'client') continue;
    if (row?.is_active === false) continue;
    seen.add(id);
    const name = String(row?.full_name || row?.name || row?.email || 'User');
    out.push({
      id,
      name,
      full_name: name,
      department: row?.department || row?.primary_department || '',
      role: row?.role || 'team_member',
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return out;
}

export function normalizeClients(raw: unknown): TaskClientOption[] {
  const seen = new Set<string>();
  const out: TaskClientOption[] = [];
  for (const row of asList(raw)) {
    const id = String(row?.id || row?._id || '').trim();
    const name = String(row?.name || '').trim();
    const status = String(row?.status || 'active').toLowerCase();
    if (!id || !name || seen.has(id) || status === 'inactive') continue;
    seen.add(id);
    out.push({ id, name });
  }
  out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return out;
}

export type TaskWritePayload = {
  title: string;
  description?: string | null;
  status?: TaskStatus;
  priority?: TaskPriority;
  assignee_id?: string | null;
  assignee_ids?: string[] | null;
  start_date?: string | null;
  due_date?: string | null;
  due_time?: string | null;
  estimate_hours?: number | null;
  logged_hours?: number | null;
  client_id?: string | null;
};

export function stageLabel(status?: string): string {
  return TASK_STAGES.find((s) => s.value === status)?.label || String(status || '—');
}

export function stageTone(
  status?: string,
  theme?: {
    isDark?: boolean;
    text?: string;
    textMuted?: string;
    emerald?: string;
    emeraldBg?: string;
    amber?: string;
    amberBg?: string;
    primary?: string;
    indigoBg?: string;
    rose?: string;
    roseBg?: string;
    neutralBg?: string;
  },
): { bg: string; color: string } {
  const s = String(status || '').toLowerCase();
  if (s === 'completed') {
    return {
      bg: theme?.emeraldBg || (theme?.isDark ? 'rgba(16, 185, 129, 0.14)' : '#ECFDF5'),
      color: theme?.emerald || (theme?.isDark ? '#34D399' : '#059669'),
    };
  }
  if (s === 'review' || s === 'in_review') {
    return {
      bg: theme?.amberBg || (theme?.isDark ? 'rgba(245, 158, 11, 0.14)' : '#FEF3C7'),
      color: theme?.amber || (theme?.isDark ? '#FBBF24' : '#B45309'),
    };
  }
  if (s === 'in_progress') {
    return {
      bg: theme?.indigoBg || (theme?.isDark ? 'rgba(99, 102, 241, 0.15)' : '#EEF2FF'),
      color: theme?.primary || (theme?.isDark ? '#93A3FF' : '#4338CA'),
    };
  }
  if (s === 'cancelled') {
    return {
      bg: theme?.roseBg || (theme?.isDark ? 'rgba(244, 63, 94, 0.14)' : '#FFF1F2'),
      color: theme?.rose || (theme?.isDark ? '#FB7185' : '#E11D48'),
    };
  }
  return {
    bg: theme?.neutralBg || (theme?.isDark ? '#1E2433' : '#F1F5F9'),
    color: theme?.textMuted || '#6B7280',
  };
}

function normalizeStatus(raw: string | undefined): TaskStatus {
  const value = String(raw || 'todo').toLowerCase();
  if (value === 'in_review') return 'review';
  if (value === 'todo' || value === 'in_progress' || value === 'review' || value === 'completed') {
    return value;
  }
  return 'todo';
}

export function asCommentList(raw: unknown): TaskComment[] {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.comments)) return asCommentList(obj.comments);
    if (typeof obj.text === 'string' && !obj.items) return asCommentList([obj]);
  }
  return asList(raw)
    .filter((row) => row && typeof row === 'object')
    .map((row) => ({
      id: String(row.id || row._id || `tc_${Math.random().toString(36).slice(2, 10)}`),
      user_id: String(row.user_id || ''),
      user_name: String(row.user_name || row.full_name || 'User'),
      text: String(row.text || row.body || ''),
      created_at: String(row.created_at || ''),
    }));
}

export function validateWorkTaskForm(input: { title?: string; estimate?: string }): {
  title?: string;
  estimate?: string;
} {
  const errors: { title?: string; estimate?: string } = {};
  if (!String(input.title || '').trim()) {
    errors.title = 'Task title cannot be empty';
  }
  const estimate = String(input.estimate || '').trim();
  if (estimate) {
    const hours = Number(estimate);
    if (!Number.isFinite(hours) || hours < 0) {
      errors.estimate = 'Estimated hours must be a positive number.';
    }
  }
  return errors;
}

export function normalizeTask(row: any): Task {
  const comments = asCommentList(row?.comments);
  return {
    ...row,
    id: String(row?.id || row?._id || ''),
    title: String(row?.title || row?.name || 'Untitled'),
    status: normalizeStatus(row?.status),
    priority: (row?.priority || 'medium') as TaskPriority,
    estimate_hours: row?.estimate_hours != null ? Number(row.estimate_hours) : null,
    logged_hours: row?.logged_hours != null ? Number(row.logged_hours) : 0,
    assignment_group_id: row?.assignment_group_id || null,
    assignment_group: row?.assignment_group || null,
    comments,
    comments_count: Number(row?.comments_count ?? comments.length),
    subtasks_count: Number(row?.subtasks_count || 0),
    subtasks_done: Number(row?.subtasks_done || 0),
    subtask_progress: row?.subtask_progress != null ? Number(row.subtask_progress) : null,
    subtasks: Array.isArray(row?.subtasks) ? row.subtasks.map(normalizeTask) : undefined,
  };
}

/** Main task with sub-tasks: "1/3 sub-tasks · 33%". Null for ordinary tasks. */
export function subtaskProgressLabel(task?: Task | null): string | null {
  const total = Number(task?.subtasks_count || 0);
  if (!task || total <= 0) return null;
  const done = Number(task.subtasks_done || 0);
  const pct = task.subtask_progress != null ? task.subtask_progress : Math.round((100 * done) / total);
  return `${done}/${total} sub-tasks · ${pct}%`;
}

/** Main task with open sub-tasks cannot go to review or completion (server enforces too). */
export function subtasksBlockClose(task: Task, to: TaskStatus): boolean {
  if (to !== 'review' && to !== 'completed') return false;
  if (task.parent_id) return false;
  const total = Number(task.subtasks_count || 0);
  return total > 0 && Number(task.subtasks_done || 0) < total;
}

export function canLogTimeOn(user: TaskActorLike | null | undefined, task: Task): boolean {
  if (!user || !task) return false;
  return roleOf(user.role) === 'admin' || uidOf(user) === task.assignee_id;
}

export function canCreateCollective(user?: TaskActorLike | null): boolean {
  const role = roleOf(user?.role);
  return role === 'admin' || role === 'team_lead';
}

export function isLeadOwnerCandidate(person: { role?: string | null }): boolean {
  const role = roleOf(person?.role);
  return role === 'admin' || role === 'team_lead';
}

export function collectiveRowsError(rows: CollectiveSubtaskDraft[]): string | null {
  if (!rows.length) return 'Add at least one sub-task';
  if (rows.length > MAX_COLLECTIVE_SUBTASKS) return `At most ${MAX_COLLECTIVE_SUBTASKS} sub-tasks`;
  for (let i = 0; i < rows.length; i += 1) {
    const title = rows[i].title.trim();
    if (!title) return `Sub-task ${i + 1} needs a title`;
    if (title.length > 200) return `Sub-task ${i + 1} title must be 1–200 characters`;
    if (!rows[i].assignee_id) return `Sub-task ${i + 1} needs an assignee`;
  }
  return null;
}

export function assignmentPeers(task?: Task | null): TaskAssignmentPeer[] {
  return task?.assignment_group?.peers || [];
}

export function isGroupedAssignment(task?: Task | null): boolean {
  return assignmentPeers(task).length > 1;
}

export function nextStage(status: TaskStatus): TaskStatus | null {
  const order: TaskStatus[] = ['todo', 'in_progress', 'review', 'completed'];
  const idx = order.indexOf(status);
  if (idx < 0 || idx >= order.length - 1) return null;
  return order[idx + 1];
}

function uidOf(user?: TaskActorLike | null): string {
  return String(user?.id || '').trim();
}

function roleOf(role?: string | null): string {
  const raw = String(role || '')
    .toLowerCase()
    .replace(/[-\s]/g, '_');
  if (raw === 'lead') return 'team_lead';
  if (raw === 'member') return 'team_member';
  if (raw === 'super_admin') return 'admin';
  return raw || 'team_member';
}

function deptSet(user?: TaskActorLike | null): Set<string> {
  const out = new Set<string>();
  const push = (v?: string | null) => {
    const n = String(v || '').trim();
    if (n) out.add(n);
  };
  push(user?.primary_department);
  push(user?.department);
  (user?.departments || []).forEach(push);
  return out;
}

function isSelfAssigned(task: Task): boolean {
  return Boolean(task.assignee_id) && task.assignee_id === task.assigner_id;
}

export function isTaskApprover(user: TaskActorLike | null | undefined, task: Task): boolean {
  if (!user || !task) return false;
  const id = uidOf(user);
  if (!id) return false;
  const role = roleOf(user.role);
  if (role === 'team_lead' && id === task.assignee_id && (isSelfAssigned(task) || roleOf(task.assigner_role) === 'admin')) {
    return true;
  }
  if (id === task.assignee_id) return false;
  if (task.parent_id && task.lead_owner_id && id === task.lead_owner_id) return true;
  if (roleOf(task.assignee_role) === 'team_lead' && !isSelfAssigned(task) && roleOf(task.assigner_role) !== 'admin') {
    return id === task.assigner_id || role === 'admin';
  }
  if (role === 'admin') return true;
  if (role === 'team_lead' && Boolean(task.department && deptSet(user).has(task.department))) return true;
  return false;
}

export function canAdvanceTo(
  user: TaskActorLike | null | undefined,
  task: Task,
  to: TaskStatus,
): boolean {
  if (!user || !task) return false;
  const dest = to;
  const current = task.status;
  if (dest === current) return true;
  if (subtasksBlockClose(task, dest)) return false;
  const role = roleOf(user.role);
  const admin = role === 'admin';
  const id = uidOf(user);
  const assigner = id === task.assigner_id;
  const assignee = id === task.assignee_id;
  const creator = id === task.creator_id;
  if (current === 'completed') {
    return dest === 'in_progress' && (admin || assigner || creator);
  }
  if (dest === 'in_progress') {
    return admin || assigner || assignee;
  }
  if (dest === 'review') {
    if (admin || assigner) return true;
    return Boolean(assignee && !isSelfAssigned(task));
  }
  if (dest === 'completed') {
    if (assignee && !isTaskApprover(user, task)) return false;
    return isTaskApprover(user, task);
  }
  return false;
}

/** One-step advance the current user is allowed to take. Matches web Task Manager. */
export function nextAllowedStage(
  user: TaskActorLike | null | undefined,
  task: Task,
): TaskStatus | null {
  if (!user || !task || task.view_only) return null;
  const next = nextStage(task.status);
  if (!next) return null;
  if ((task.status === 'todo' || task.status === 'in_progress') && uidOf(user) !== task.assignee_id) {
    return null;
  }
  return canAdvanceTo(user, task, next) ? next : null;
}

export function toApiTaskStatus(status: TaskStatus): string {
  return status === 'review' ? 'in_review' : status;
}

export function allowedTaskStages(
  user: TaskActorLike | null | undefined,
  task: Task,
): { value: TaskStatus; label: string }[] {
  return TASK_STAGES.filter((s) => s.value === task.status || canAdvanceTo(user, task, s.value));
}

export type HomeTaskCounts = {
  todo: number;
  progress: number;
  review: number;
  done: number;
};

export function countHomeTasks(items: Task[]): HomeTaskCounts {
  const next: HomeTaskCounts = { todo: 0, progress: 0, review: 0, done: 0 };
  for (const task of items) {
    const status = normalizeStatus(task.status);
    if (status === 'todo') next.todo += 1;
    else if (status === 'in_progress') next.progress += 1;
    else if (status === 'review') next.review += 1;
    else if (status === 'completed') next.done += 1;
  }
  return next;
}

/** Home tiles from the server's `stage_counts` (same scope and cancelled rule as the list). */
export function homeCountsFromStageCounts(
  stageCounts: Partial<Record<string, number>> | null | undefined,
): HomeTaskCounts {
  const sc = stageCounts || {};
  return {
    todo: Number(sc.todo || 0),
    progress: Number(sc.in_progress || 0),
    review: Number(sc.in_review || 0) + Number(sc.review || 0),
    done: Number(sc.completed || 0),
  };
}

/** Pages still needed after page 1, so the rest can load in parallel instead of one by one. */
export function remainingTaskPages(total: number, firstPageCount: number, pageSize: number, cap: number): number[] {
  const wanted = Math.min(Math.max(0, Number(total) || 0), cap);
  if (firstPageCount <= 0 || firstPageCount < pageSize || firstPageCount >= wanted) return [];
  const pages: number[] = [];
  for (let page = 2; (page - 1) * pageSize < wanted; page += 1) pages.push(page);
  return pages;
}

export function filterTaskList(
  items: Task[],
  opts: { filter: string; search?: string; userId?: string | null },
): Task[] {
  const q = (opts.search || '').trim().toLowerCase();
  return items.filter((task) => {
    if (opts.filter === 'mine' && opts.userId && task.assignee_id !== opts.userId) return false;
    if (opts.filter && opts.filter !== 'all' && opts.filter !== 'mine') {
      if (normalizeStatus(task.status) !== opts.filter) return false;
    }
    if (!q) return true;
    return (
      (task.title || '').toLowerCase().includes(q) ||
      (task.serial || '').toLowerCase().includes(q) ||
      (task.assignee_name || '').toLowerCase().includes(q) ||
      (task.client_name || '').toLowerCase().includes(q)
    );
  });
}
