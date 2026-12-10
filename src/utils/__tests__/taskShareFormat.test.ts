import { describe, expect, it } from 'vitest';
import type { Task, TaskAttachment } from '@/types/task';
import { htmlToStructuredText } from '../taskDescriptionHtml';
import {
  buildTaskFullBriefText,
  buildTaskQuickPingText,
  buildTaskShareUrl,
  buildTaskWhatsAppText,
  buildWhatsAppSendUrl,
  resolvePostLoginDestination,
} from '../taskShareFormat';
import { listQuickActions } from '../taskAccess';

const FIXED_NOW = new Date('2026-12-15T12:00:00').getTime();

function sampleTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-42',
    serial: 'TSK-042',
    title: 'Redesign Checkout Header',
    description:
      '<p>Update hero CTA contrast and spacing:</p><ul><li>Align primary button on mobile</li><li>Keep <strong>sticky bar</strong> under 56px</li></ul><ol><li>Audit Figma</li><li>Ship PR</li></ol>',
    status: 'in_progress',
    priority: 'high',
    blocked: false,
    assignee_id: 'u-ali',
    assignee_name: 'Ali Khan',
    assigner_id: 'u-lead',
    assigner_name: 'Sara Lead',
    creator_id: 'u-lead',
    creator_name: 'Sara Lead',
    department: 'Design',
    start_date: '2026-12-10',
    due_date: '2026-12-14',
    due_time: '17:00',
    estimate_hours: 4,
    logged_hours: 1.5,
    related: { workspace_id: 'ws-1', client_name: 'Apex Transfers LLC' },
    checklist: [
      { id: 'c1', text: 'Audit contrast ratios', done: true },
      { id: 'c2', text: 'Verify on Safari iOS', done: false },
    ],
    subtasks: [
      {
        id: 'sub-1',
        serial: 'TSK-043',
        title: 'Mobile CSS fix',
        status: 'completed',
        priority: 'medium',
        assignee_name: 'Sara',
      },
      {
        id: 'sub-2',
        serial: 'TSK-044',
        title: 'QA pass',
        status: 'todo',
        priority: 'medium',
        assignee_name: 'Bilal',
      },
    ],
    ...overrides,
  };
}

describe('htmlToStructuredText', () => {
  it('preserves paragraphs, line breaks, lists, and WhatsApp bold markers', () => {
    const html =
      '<p>Intro <b>bold note</b><br/>Second line</p><ul><li>Item A</li><li>Item <strong>B</strong></li></ul><ol><li>First</li><li>Second</li></ol>';
    const wa = htmlToStructuredText(html, { whatsappBold: true });
    expect(wa).toContain('Intro *bold note*');
    expect(wa).toContain('Second line');
    expect(wa).toContain('• Item A');
    expect(wa).toContain('• Item *B*');
    expect(wa).toContain('1. First');
    expect(wa).toContain('2. Second');

    const plain = htmlToStructuredText(html, { whatsappBold: false });
    expect(plain).toContain('Intro bold note');
    expect(plain).not.toContain('*bold note*');
    expect(plain).toContain('• Item B');
  });

  it('returns empty string for blank HTML', () => {
    expect(htmlToStructuredText('')).toBe('');
    expect(htmlToStructuredText('<p>   </p>')).toBe('');
  });
});

describe('taskShareFormat', () => {
  it('builds a clean task deep-link URL', () => {
    expect(buildTaskShareUrl('task-42', 'https://reamarc.oneworklane.com/')).toBe(
      'https://reamarc.oneworklane.com/tasks?task=task-42',
    );
  });

  it('formats a rich WhatsApp message with metadata, description, checklist, subtasks, and attachments', () => {
    const attachments: TaskAttachment[] = [
      {
        id: 'a1',
        task_id: 'task-42',
        kind: 'link',
        name: 'Figma Spec',
        url: 'https://figma.com/file/abc',
        created_at: '2026-12-10T00:00:00Z',
      },
      {
        id: 'a2',
        task_id: 'task-42',
        kind: 'upload',
        name: 'screenshot.png',
        created_at: '2026-12-10T00:00:00Z',
      },
    ];

    const out = buildTaskWhatsAppText(
      sampleTask({ blocked: true, blocked_reason: 'Waiting on brand sign-off' }),
      { origin: 'https://reamarc.oneworklane.com', attachments, now: FIXED_NOW },
    );

    expect(out).toContain('*TSK-042 — Redesign Checkout Header*');
    expect(out).toContain('*Status:* In Progress | *Priority:* High');
    expect(out).toContain('*Blocked:* Waiting on brand sign-off');
    expect(out).toContain('*Assigned to:* Ali Khan (Design)');
    expect(out).toContain('*Due:* 14 Dec 2026, 5:00 PM _(Overdue)_');
    expect(out).toContain('*Client:* Apex Transfers LLC');
    expect(out).toContain('*Task Link:* https://reamarc.oneworklane.com/tasks?task=task-42');
    expect(out).toContain('• Keep *sticky bar* under 56px');
    expect(out).toContain('*Checklist (1/2):*');
    expect(out).toContain('☑ Audit contrast ratios');
    expect(out).toContain('☐ Verify on Safari iOS');
    expect(out).toContain('*Sub-tasks (1/2 done):*');
    expect(out).toContain('• TSK-043 — Mobile CSS fix (Sara — Completed)');
    expect(out).toContain('1. Figma Spec: https://figma.com/file/abc');
    expect(out).toContain('2. screenshot.png _(open task link to view)_');
  });

  it('summarizes grouped assignees and lightweight attachment/subtask counts', () => {
    const out = buildTaskWhatsAppText(
      sampleTask({
        subtasks: undefined,
        subtasks_count: 3,
        subtasks_done: 2,
        attachments_count: 2,
        assignment_group: {
          id: 'grp-1',
          rollup_status: 'in_progress',
          done_count: 1,
          total_count: 2,
          peers: [
            { id: 't1', serial: 'TSK-042', assignee_name: 'Ali', status: 'completed' },
            { id: 't2', serial: 'TSK-045', assignee_name: 'Bilal', status: 'in_progress' },
          ],
        },
      }),
      { origin: 'https://reamarc.oneworklane.com', now: FIXED_NOW },
    );

    expect(out).toContain('*Assigned to:* Ali, Bilal (1/2 done)');
    expect(out).toContain('*Sub-tasks:* 2/3 done');
    expect(out).toContain('*Attachments:* 2 files _(open task link to view)_');
  });

  it('builds a compact Quick ping and a detailed Full brief', () => {
    const task = sampleTask();
    const quick = buildTaskQuickPingText(task, {
      origin: 'https://reamarc.oneworklane.com',
      now: FIXED_NOW,
    });
    expect(quick.split('\n').length).toBe(4);
    expect(quick).toContain('*TSK-042 — Redesign Checkout Header*');
    expect(quick).toContain('https://reamarc.oneworklane.com/tasks?task=task-42');

    const full = buildTaskFullBriefText(task, {
      origin: 'https://reamarc.oneworklane.com',
      now: FIXED_NOW,
    });
    expect(full).toContain('TASK BRIEF: [TSK-042] Redesign Checkout Header');
    expect(full).toContain('ASSIGNED BY: Sara Lead');
    expect(full).toContain('HOURS: 1.5h logged / 4h estimated');
    expect(full).toContain('[x] Audit contrast ratios');
    expect(full).toContain('[ ] Verify on Safari iOS');
  });

  it('caps WhatsApp URL length cleanly while keeping the task link intact', () => {
    const taskUrl = 'https://reamarc.oneworklane.com/tasks?task=task-42';
    const shortRes = buildWhatsAppSendUrl('Short message', taskUrl, 500);
    expect(shortRes.truncated).toBe(false);
    expect(shortRes.url).toBe(`https://api.whatsapp.com/send?text=${encodeURIComponent('Short message')}`);

    const longText = `Header\n${'Very detailed task context line.\n'.repeat(200)}`;
    const longRes = buildWhatsAppSendUrl(longText, taskUrl, 600);
    expect(longRes.truncated).toBe(true);
    const encodedPart = longRes.url.replace('https://api.whatsapp.com/send?text=', '');
    expect(encodedPart.length).toBeLessThanOrEqual(600);
    expect(decodeURIComponent(encodedPart)).toContain(taskUrl);
  });
});

describe('resolvePostLoginDestination', () => {
  it('preserves /tasks?task=<id> for internal team roles', () => {
    expect(resolvePostLoginDestination('/tasks', '?task=abc-123', 'team_member')).toEqual({
      activeView: 'tasks',
      fallbackPath: '/tasks',
      preserveCurrentUrl: true,
    });
    expect(resolvePostLoginDestination('/tasks/mine', '?task=abc-123', 'admin')).toEqual({
      activeView: 'tasks',
      fallbackPath: '/tasks',
      preserveCurrentUrl: true,
    });
  });

  it('does not redirect clients to /tasks even when ?task= is in the URL', () => {
    expect(resolvePostLoginDestination('/tasks', '?task=abc-123', 'client')).toEqual({
      activeView: 'marketing',
      fallbackPath: '/marketing',
      preserveCurrentUrl: false,
    });
  });

  it('keeps default dashboard routing when no task deep link is present', () => {
    expect(resolvePostLoginDestination('/', '', 'team_member')).toEqual({
      activeView: 'dashboard',
      fallbackPath: '/dashboard',
      preserveCurrentUrl: false,
    });
    expect(resolvePostLoginDestination('/tasks', '', 'team_member')).toEqual({
      activeView: 'dashboard',
      fallbackPath: '/dashboard',
      preserveCurrentUrl: false,
    });
  });
});

describe('listQuickActions share & copy coverage', () => {
  it('exposes Share and Copy link for both open and completed tasks', () => {
    const actor = { id: 'u-ali', role: 'team_member', primary_department: 'Design' };
    const openActions = listQuickActions(actor, sampleTask({ status: 'in_progress' })).map((a) => a.action);
    const doneActions = listQuickActions(actor, sampleTask({ status: 'completed' })).map((a) => a.action);
    expect(openActions).toContain('share');
    expect(openActions).toContain('copy');
    expect(doneActions).toContain('share');
    expect(doneActions).toContain('copy');
  });
});
