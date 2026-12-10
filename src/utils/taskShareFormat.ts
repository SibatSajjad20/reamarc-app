import type { Task, TaskAttachment, TaskPriority, TaskStatus } from '@/types/task';
import { htmlToStructuredText } from './taskDescriptionHtml';
import { isDueToday, isOverdue } from './taskFollowUp';

export type TaskShareFormatMode = 'whatsapp' | 'quick' | 'full';

export interface TaskShareOptions {
  origin?: string;
  attachments?: TaskAttachment[];
  now?: number;
}

const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: 'To Do',
  in_progress: 'In Progress',
  in_review: 'In Review',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  urgent: 'Urgent',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatTaskStatusLabel(status?: TaskStatus | string | null): string {
  if (!status) return 'To Do';
  return STATUS_LABELS[status as TaskStatus] || String(status);
}

export function formatTaskPriorityLabel(priority?: TaskPriority | string | null): string {
  if (!priority) return 'Medium';
  return PRIORITY_LABELS[priority as TaskPriority] || String(priority);
}

export function buildTaskShareUrl(taskId: string, origin?: string): string {
  const resolvedOrigin =
    origin !== undefined
      ? origin.replace(/\/+$/, '')
      : typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin.replace(/\/+$/, '')
        : '';
  const query = `/tasks?task=${encodeURIComponent(taskId)}`;
  return resolvedOrigin ? `${resolvedOrigin}${query}` : query;
}

function formatDueDateParts(dueDate?: string | null, dueTime?: string | null): string {
  const day = String(dueDate || '').trim();
  if (!day) return '';
  let dateLabel = day;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (match) {
    const year = Number(match[1]);
    const monthIdx = Number(match[2]) - 1;
    const dayNum = Number(match[3]);
    if (monthIdx >= 0 && monthIdx < 12 && dayNum >= 1 && dayNum <= 31) {
      dateLabel = `${dayNum} ${MONTHS[monthIdx]} ${year}`;
    }
  }
  const time = String(dueTime || '').trim();
  if (!time) return dateLabel;
  const timeMatch = /^(\d{1,2}):(\d{2})/.exec(time);
  if (!timeMatch) return `${dateLabel}, ${time}`;
  const rawHour = Number(timeMatch[1]);
  const minute = timeMatch[2];
  if (Number.isNaN(rawHour) || rawHour < 0 || rawHour > 23) return `${dateLabel}, ${time}`;
  const period = rawHour >= 12 ? 'PM' : 'AM';
  const hour12 = rawHour % 12 || 12;
  return `${dateLabel}, ${hour12}:${minute} ${period}`;
}

function formatDueWithUrgency(task: Task, now?: number, whatsappItalic = false): string {
  const base = formatDueDateParts(task.due_date, task.due_time);
  if (!base) return '';
  if (isOverdue(task, now)) {
    return whatsappItalic ? `${base} _(Overdue)_` : `${base} (Overdue)`;
  }
  if (isDueToday(task, now)) {
    return whatsappItalic ? `${base} _(Due today)_` : `${base} (Due today)`;
  }
  return base;
}

function formatAssigneeSummary(task: Task): string {
  const peers = task.assignment_group?.peers;
  if (peers && peers.length > 1) {
    const names = peers.map((p) => p.assignee_name || 'Unassigned').filter(Boolean);
    const done = task.assignment_group?.done_count ?? peers.filter((p) => p.status === 'completed').length;
    const total = task.assignment_group?.total_count ?? peers.length;
    return `${names.join(', ')} (${done}/${total} done)`;
  }
  const name = task.assignee_name?.trim() || 'Unassigned';
  const dept = task.department?.trim();
  return dept ? `${name} (${dept})` : name;
}

function formatParentLabel(task: Task): string {
  if (!task.parent) return '';
  return [task.parent.serial, task.parent.title].filter(Boolean).join(' — ');
}

function formatHours(value?: number | null): string {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  const rounded = Math.round(Number(value) * 100) / 100;
  return `${rounded}h`;
}

export function buildTaskWhatsAppText(task: Task, opts?: TaskShareOptions): string {
  const taskUrl = buildTaskShareUrl(task.id, opts?.origin);
  const statusLabel = formatTaskStatusLabel(task.status);
  const priorityLabel = formatTaskPriorityLabel(task.priority);
  const dueLabel = formatDueWithUrgency(task, opts?.now, true);
  const parentLabel = formatParentLabel(task);

  let text = `*${task.serial || 'TASK'} — ${task.title}*\n`;
  text += `*Status:* ${statusLabel} | *Priority:* ${priorityLabel}\n`;
  if (task.blocked) {
    text += `*Blocked:* ${task.blocked_reason?.trim() || 'Yes'}\n`;
  }
  text += `*Assigned to:* ${formatAssigneeSummary(task)}\n`;
  if (dueLabel) {
    text += `*Due:* ${dueLabel}\n`;
  }
  if (task.related?.client_name?.trim()) {
    text += `*Client:* ${task.related.client_name.trim()}\n`;
  }
  if (parentLabel) {
    text += `*Part of:* ${parentLabel}\n`;
  }
  text += `*Task Link:* ${taskUrl}\n\n`;

  const description = htmlToStructuredText(task.description || '', { whatsappBold: true });
  if (description) {
    text += `*Description:*\n${description}\n\n`;
  }

  const checklist = task.checklist || [];
  if (checklist.length > 0) {
    const doneCount = checklist.filter((item) => item.done).length;
    text += `*Checklist (${doneCount}/${checklist.length}):*\n`;
    checklist.forEach((item) => {
      text += `${item.done ? '☑' : '☐'} ${item.text.trim()}\n`;
    });
    text += '\n';
  }

  const subtasks = task.subtasks || [];
  if (subtasks.length > 0) {
    const doneSubs = subtasks.filter((sub) => sub.status === 'completed').length;
    text += `*Sub-tasks (${doneSubs}/${subtasks.length} done):*\n`;
    subtasks.forEach((sub) => {
      const prefix = sub.serial ? `${sub.serial} — ` : '';
      const who = sub.assignee_name?.trim() || 'Unassigned';
      text += `• ${prefix}${sub.title} (${who} — ${formatTaskStatusLabel(sub.status)})\n`;
    });
    text += '\n';
  } else if ((task.subtasks_count || 0) > 0) {
    text += `*Sub-tasks:* ${task.subtasks_done || 0}/${task.subtasks_count} done\n\n`;
  }

  const attachments = opts?.attachments || [];
  if (attachments.length > 0) {
    text += `*Links & Files (${attachments.length}):*\n`;
    attachments.forEach((att, idx) => {
      const name = att.name?.trim() || 'Attachment';
      if ((att.kind === 'link' || att.kind === 'drive') && att.url?.trim()) {
        text += `${idx + 1}. ${name}: ${att.url.trim()}\n`;
      } else {
        text += `${idx + 1}. ${name} _(open task link to view)_\n`;
      }
    });
  } else if ((task.attachments_count || 0) > 0) {
    const count = task.attachments_count || 0;
    text += `*Attachments:* ${count} ${count === 1 ? 'file' : 'files'} _(open task link to view)_\n`;
  }

  return text.trim();
}

export function buildTaskQuickPingText(task: Task, opts?: TaskShareOptions): string {
  const taskUrl = buildTaskShareUrl(task.id, opts?.origin);
  const statusLabel = formatTaskStatusLabel(task.status);
  const priorityLabel = formatTaskPriorityLabel(task.priority);
  const dueLabel = formatDueWithUrgency(task, opts?.now, true);

  const lines: string[] = [
    `*${task.serial || 'TASK'} — ${task.title}*`,
    `Status: ${statusLabel} | Priority: ${priorityLabel}${dueLabel ? ` | Due: ${dueLabel}` : ''}`,
  ];
  if (task.blocked) {
    lines.push(`Blocked: ${task.blocked_reason?.trim() || 'Yes'}`);
  }
  lines.push(`Assignee: ${formatAssigneeSummary(task)}`);
  lines.push(taskUrl);
  return lines.join('\n');
}

export function buildTaskFullBriefText(task: Task, opts?: TaskShareOptions): string {
  const taskUrl = buildTaskShareUrl(task.id, opts?.origin);
  const statusLabel = formatTaskStatusLabel(task.status);
  const priorityLabel = formatTaskPriorityLabel(task.priority);
  const startLabel = formatDueDateParts(task.start_date);
  const dueLabel = formatDueWithUrgency(task, opts?.now, false);
  const parentLabel = formatParentLabel(task);

  let text = `========================================================\n`;
  text += `TASK BRIEF: [${task.serial || 'TASK'}] ${task.title}\n`;
  text += `========================================================\n\n`;
  text += `STATUS: ${statusLabel}\n`;
  text += `PRIORITY: ${priorityLabel}\n`;
  if (task.blocked) {
    text += `BLOCKED: ${task.blocked_reason?.trim() || 'Yes'}\n`;
  }
  text += `ASSIGNED TO: ${formatAssigneeSummary(task)}\n`;
  if (task.assigner_name?.trim()) {
    text += `ASSIGNED BY: ${task.assigner_name.trim()}\n`;
  }
  if (task.creator_name?.trim()) {
    text += `CREATED BY: ${task.creator_name.trim()}\n`;
  }
  if (task.department?.trim()) {
    text += `DEPARTMENT: ${task.department.trim()}\n`;
  }
  if (task.related?.client_name?.trim()) {
    text += `CLIENT: ${task.related.client_name.trim()}\n`;
  }
  if (parentLabel) {
    text += `PARENT TASK: ${parentLabel}\n`;
  }
  if (startLabel) {
    text += `START DATE: ${startLabel}\n`;
  }
  text += `DUE DATE: ${dueLabel || 'No due date'}\n`;
  if (task.estimate_hours || task.logged_hours) {
    text += `HOURS: ${formatHours(task.logged_hours || 0)} logged / ${formatHours(task.estimate_hours)} estimated\n`;
  }
  text += `TASK LINK: ${taskUrl}\n\n`;

  const description = htmlToStructuredText(task.description || '', { whatsappBold: false });
  if (description) {
    text += `--- DESCRIPTION ---\n${description}\n\n`;
  }

  const checklist = task.checklist || [];
  if (checklist.length > 0) {
    const doneCount = checklist.filter((item) => item.done).length;
    text += `--- CHECKLIST (${doneCount}/${checklist.length}) ---\n`;
    checklist.forEach((item) => {
      text += `[${item.done ? 'x' : ' '}] ${item.text.trim()}\n`;
    });
    text += '\n';
  }

  const subtasks = task.subtasks || [];
  if (subtasks.length > 0) {
    const doneSubs = subtasks.filter((sub) => sub.status === 'completed').length;
    text += `--- SUB-TASKS (${doneSubs}/${subtasks.length} done) ---\n`;
    subtasks.forEach((sub, idx) => {
      const prefix = sub.serial ? `[${sub.serial}] ` : '';
      const who = sub.assignee_name?.trim() || 'Unassigned';
      text += `${idx + 1}. ${prefix}${sub.title} — ${who} (${formatTaskStatusLabel(sub.status)})\n`;
    });
    text += '\n';
  }

  const attachments = opts?.attachments || [];
  if (attachments.length > 0) {
    text += `--- ATTACHMENTS (${attachments.length}) ---\n`;
    attachments.forEach((att, idx) => {
      const name = att.name?.trim() || 'Attachment';
      if ((att.kind === 'link' || att.kind === 'drive') && att.url?.trim()) {
        text += `${idx + 1}. [${att.kind}] ${name}: ${att.url.trim()}\n`;
      } else {
        text += `${idx + 1}. [file] ${name} (open task link to view)\n`;
      }
    });
    text += '\n';
  } else if ((task.attachments_count || 0) > 0) {
    const count = task.attachments_count || 0;
    text += `--- ATTACHMENTS ---\n${count} ${count === 1 ? 'file' : 'files'} attached (open task link to view)\n\n`;
  }

  text += `========================================================`;
  return text.trim();
}

export function buildTaskShareText(
  mode: TaskShareFormatMode,
  task: Task,
  opts?: TaskShareOptions,
): string {
  if (mode === 'quick') return buildTaskQuickPingText(task, opts);
  if (mode === 'full') return buildTaskFullBriefText(task, opts);
  return buildTaskWhatsAppText(task, opts);
}

/**
 * Build a WhatsApp Web/App send URL with a safe encoded-length cap so long
 * task descriptions don't overflow browser/OS URL limits and silently fail.
 */
export function buildWhatsAppSendUrl(
  text: string,
  taskUrl: string,
  maxEncodedLength = 3500,
): { url: string; truncated: boolean } {
  const base = 'https://api.whatsapp.com/send?text=';
  const fullEncoded = encodeURIComponent(text);
  if (fullEncoded.length <= maxEncodedLength) {
    return { url: `${base}${fullEncoded}`, truncated: false };
  }

  const suffix = `\n\n… (open task link for full details)\n${taskUrl}`;
  const suffixEncodedLen = encodeURIComponent(suffix).length;
  const budget = Math.max(120, maxEncodedLength - suffixEncodedLen);

  // Binary search the longest prefix of `text` whose URI-encoded form fits `budget`.
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (encodeURIComponent(text.slice(0, mid)).length <= budget) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  let sliced = text.slice(0, lo).trimEnd();
  const lastNewline = sliced.lastIndexOf('\n');
  if (lastNewline > sliced.length * 0.6) {
    sliced = sliced.slice(0, lastNewline).trimEnd();
  }
  return {
    url: `${base}${encodeURIComponent(`${sliced}${suffix}`)}`,
    truncated: true,
  };
}

export interface PostLoginDestination {
  activeView: 'marketing' | 'dashboard' | 'tasks';
  fallbackPath: '/marketing' | '/dashboard' | '/tasks';
  preserveCurrentUrl: boolean;
}

/**
 * Decide where to send a user right after sign-in.
 * Preserves deep links to `/tasks?task=<id>` for non-client users so teammates
 * clicking a shared task link while signed out land directly on that task.
 */
export function resolvePostLoginDestination(
  pathname: string | null | undefined,
  search: string | null | undefined,
  role?: string | null,
): PostLoginDestination {
  if (role === 'client') {
    return {
      activeView: 'marketing',
      fallbackPath: '/marketing',
      preserveCurrentUrl: false,
    };
  }
  const normalizedPath = String(pathname || '')
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, '');
  const isTasksRoute = normalizedPath === 'tasks' || normalizedPath.startsWith('tasks/');
  const taskId = new URLSearchParams(String(search || '')).get('task')?.trim() || '';
  if (isTasksRoute && taskId) {
    return {
      activeView: 'tasks',
      fallbackPath: '/tasks',
      preserveCurrentUrl: true,
    };
  }
  return {
    activeView: 'dashboard',
    fallbackPath: '/dashboard',
    preserveCurrentUrl: false,
  };
}
