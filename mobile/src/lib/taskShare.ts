import type { Task, TaskAttachment } from './taskForm.ts';

export type MobileTaskShareFormatMode = 'whatsapp' | 'quick' | 'full';

export interface MobileTaskShareOptions {
  companySlug?: string | null;
  attachments?: TaskAttachment[];
  now?: number;
}

const RESERVED_SLUGS = new Set([
  'www',
  'api',
  'app',
  'mail',
  'ftp',
  'cdn',
  'static',
  'admin',
  'status',
  'docs',
  'support',
  'help',
  'blog',
  'shop',
]);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const STATUS_LABELS: Record<string, string> = {
  todo: 'To Do',
  in_progress: 'In Progress',
  review: 'In Review',
  in_review: 'In Review',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

const PRIORITY_LABELS: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  urgent: 'Urgent',
};

function decodeEntities(raw: string): string {
  return raw
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function wrapWhatsAppBold(inner: string): string {
  const lead = inner.match(/^\s*/)?.[0] || '';
  const trail = inner.match(/\s*$/)?.[0] || '';
  const core = inner.trim();
  if (!core) return inner;
  const wrapped = core
    .split('\n')
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return '';
      if (trimmed.startsWith('*') && trimmed.endsWith('*') && trimmed.length > 2) return trimmed;
      return `*${trimmed}*`;
    })
    .join('\n');
  return `${lead}${wrapped}${trail}`;
}

/**
 * Pure-JS HTML-to-text converter (no DOM dependency) preserving paragraphs,
 * line breaks, bullet/numbered lists, and optional WhatsApp *bold* syntax.
 */
export function htmlToMobileStructuredText(
  html: string | null | undefined,
  opts?: { whatsappBold?: boolean },
): string {
  const raw = String(html || '');
  if (!raw.trim()) return '';
  const whatsappBold = Boolean(opts?.whatsappBold);

  let text = raw.replace(/\r\n?/g, '\n');

  // Convert ordered lists to numbered lines
  text = text.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_m, inner: string) => {
    let idx = 0;
    const replaced = inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_li, body: string) => {
      idx += 1;
      const clean = body.replace(/\n+/g, ' ').trim();
      return clean ? `\n${idx}. ${clean}` : '';
    });
    return `\n${replaced}\n`;
  });

  // Convert unordered lists to bullet lines
  text = text.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi, (_m, inner: string) => {
    const replaced = inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_li, body: string) => {
      const clean = body.replace(/\n+/g, ' ').trim();
      return clean ? `\n• ${clean}` : '';
    });
    return `\n${replaced}\n`;
  });

  // Fallback for stray <li> outside ul/ol
  text = text.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, body: string) => {
    const clean = body.replace(/\n+/g, ' ').trim();
    return clean ? `\n• ${clean}\n` : '';
  });

  // Convert bold tags
  text = text.replace(/<(b|strong)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _tag: string, body: string) => {
    const stripped = body.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
    return whatsappBold ? wrapWhatsAppBold(stripped) : stripped;
  });

  // Line & paragraph breaks
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div)>/gi, '\n')
    .replace(/<(p|div)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  text = decodeEntities(text);

  return text
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function buildMobileTaskShareUrl(taskId: string, companySlug?: string | null): string {
  const slug = String(companySlug || '')
    .trim()
    .toLowerCase();
  const validSlug =
    slug &&
    !RESERVED_SLUGS.has(slug) &&
    /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(slug);
  const host = validSlug ? `${slug}.oneworklane.com` : 'oneworklane.com';
  return `https://${host}/tasks?task=${encodeURIComponent(taskId)}`;
}

function formatStatusLabel(status?: string | null): string {
  if (!status) return 'To Do';
  return STATUS_LABELS[String(status).toLowerCase()] || String(status);
}

function formatPriorityLabel(priority?: string | null): string {
  if (!priority) return 'Medium';
  return PRIORITY_LABELS[String(priority).toLowerCase()] || String(priority);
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

function parseTaskDueTime(task: Task): Date | null {
  const day = String(task.due_date || '').trim();
  if (!day) return null;
  const time = String(task.due_time || '').trim();
  const iso = time ? `${day}T${time.length === 5 ? `${time}:00` : time}` : `${day}T23:59:59`;
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatDueWithUrgency(task: Task, now = Date.now(), whatsappItalic = false): string {
  const base = formatDueDateParts(task.due_date, task.due_time);
  if (!base) return '';
  const openStatuses = new Set(['todo', 'in_progress', 'review', 'in_review']);
  if (!openStatuses.has(String(task.status || '').toLowerCase())) return base;
  const due = parseTaskDueTime(task);
  if (!due) return base;
  const nowDate = new Date(now);
  const endOfToday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
    23,
    59,
    59,
    999,
  ).getTime();
  if (due.getTime() < now) {
    return whatsappItalic ? `${base} _(Overdue)_` : `${base} (Overdue)`;
  }
  if (due.getTime() <= endOfToday) {
    return whatsappItalic ? `${base} _(Due today)_` : `${base} (Due today)`;
  }
  return base;
}

function formatAssigneeSummary(task: Task): string {
  const peers = task.assignment_group?.peers;
  if (peers && peers.length > 1) {
    const names = peers.map((p) => p.assignee_name || 'Unassigned').filter(Boolean);
    const done =
      task.assignment_group?.done_count ?? peers.filter((p) => p.status === 'completed').length;
    const total = task.assignment_group?.total_count ?? peers.length;
    return `${names.join(', ')} (${done}/${total} done)`;
  }
  const name = task.assignee_name?.trim() || 'Unassigned';
  const dept = task.department?.trim();
  return dept ? `${name} (${dept})` : name;
}

function resolveClientName(task: Task): string {
  return String(task.client_name || task.related?.client_name || '').trim();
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

export function buildMobileTaskWhatsAppText(task: Task, opts?: MobileTaskShareOptions): string {
  const taskUrl = buildMobileTaskShareUrl(task.id, opts?.companySlug);
  const statusLabel = formatStatusLabel(task.status);
  const priorityLabel = formatPriorityLabel(task.priority);
  const dueLabel = formatDueWithUrgency(task, opts?.now, true);
  const clientName = resolveClientName(task);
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
  if (clientName) {
    text += `*Client:* ${clientName}\n`;
  }
  if (parentLabel) {
    text += `*Part of:* ${parentLabel}\n`;
  }
  text += `*Task Link:* ${taskUrl}\n\n`;

  const description = htmlToMobileStructuredText(task.description, { whatsappBold: true });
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
      text += `• ${prefix}${sub.title} (${who} — ${formatStatusLabel(sub.status)})\n`;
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

export function buildMobileTaskQuickPingText(task: Task, opts?: MobileTaskShareOptions): string {
  const taskUrl = buildMobileTaskShareUrl(task.id, opts?.companySlug);
  const statusLabel = formatStatusLabel(task.status);
  const priorityLabel = formatPriorityLabel(task.priority);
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

export function buildMobileTaskFullBriefText(task: Task, opts?: MobileTaskShareOptions): string {
  const taskUrl = buildMobileTaskShareUrl(task.id, opts?.companySlug);
  const statusLabel = formatStatusLabel(task.status);
  const priorityLabel = formatPriorityLabel(task.priority);
  const startLabel = formatDueDateParts(task.start_date);
  const dueLabel = formatDueWithUrgency(task, opts?.now, false);
  const clientName = resolveClientName(task);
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
  if (clientName) {
    text += `CLIENT: ${clientName}\n`;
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

  const description = htmlToMobileStructuredText(task.description, { whatsappBold: false });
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
      text += `${idx + 1}. ${prefix}${sub.title} — ${who} (${formatStatusLabel(sub.status)})\n`;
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

export function buildMobileTaskShareText(
  mode: MobileTaskShareFormatMode,
  task: Task,
  opts?: MobileTaskShareOptions,
): string {
  if (mode === 'quick') return buildMobileTaskQuickPingText(task, opts);
  if (mode === 'full') return buildMobileTaskFullBriefText(task, opts);
  return buildMobileTaskWhatsAppText(task, opts);
}

/**
 * Build native (`whatsapp://send?text=...`) and HTTPS fallback
 * (`https://api.whatsapp.com/send?text=...`) URLs with a safe length cap.
 */
export function buildMobileWhatsAppShareUrls(
  text: string,
  taskUrl: string,
  maxEncodedLength = 3500,
): { nativeUrl: string; webUrl: string; truncated: boolean } {
  const fullEncoded = encodeURIComponent(text);
  if (fullEncoded.length <= maxEncodedLength) {
    return {
      nativeUrl: `whatsapp://send?text=${fullEncoded}`,
      webUrl: `https://api.whatsapp.com/send?text=${fullEncoded}`,
      truncated: false,
    };
  }

  const suffix = `\n\n… (open task link for full details)\n${taskUrl}`;
  const suffixEncodedLen = encodeURIComponent(suffix).length;
  const budget = Math.max(120, maxEncodedLength - suffixEncodedLen);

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
  const encoded = encodeURIComponent(`${sliced}${suffix}`);
  return {
    nativeUrl: `whatsapp://send?text=${encoded}`,
    webUrl: `https://api.whatsapp.com/send?text=${encoded}`,
    truncated: true,
  };
}
