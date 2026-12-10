import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Task, TaskAttachment } from './taskForm.ts';
import {
  buildMobileTaskFullBriefText,
  buildMobileTaskQuickPingText,
  buildMobileTaskShareUrl,
  buildMobileTaskWhatsAppText,
  buildMobileWhatsAppShareUrls,
  htmlToMobileStructuredText,
} from './taskShare.ts';

const FIXED_NOW = new Date('2026-12-15T12:00:00').getTime();

function sampleTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-42',
    serial: 'TSK-042',
    title: 'Redesign Checkout Header',
    description:
      '<p>Update hero CTA &amp; spacing:</p><ul><li>Align primary button</li><li>Keep <strong>sticky bar</strong> under 56px</li></ul><ol><li>Audit Figma</li><li>Ship PR</li></ol>',
    status: 'in_progress',
    priority: 'high',
    blocked: false,
    assignee_id: 'u-ali',
    assignee_name: 'Ali Khan',
    assigner_name: 'Sara Lead',
    creator_name: 'Sara Lead',
    department: 'Design',
    start_date: '2026-12-10',
    due_date: '2026-12-14',
    due_time: '17:00',
    estimate_hours: 4,
    logged_hours: 1.5,
    client_name: 'Apex Transfers LLC',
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
    ],
    ...overrides,
  };
}

describe('htmlToMobileStructuredText', () => {
  it('converts HTML descriptions to WhatsApp bold, bullets, numbered lists, and entities', () => {
    const wa = htmlToMobileStructuredText(sampleTask().description, { whatsappBold: true });
    assert.ok(wa.includes('Update hero CTA & spacing:'));
    assert.ok(wa.includes('• Align primary button'));
    assert.ok(wa.includes('• Keep *sticky bar* under 56px'));
    assert.ok(wa.includes('1. Audit Figma'));
    assert.ok(wa.includes('2. Ship PR'));

    const plain = htmlToMobileStructuredText(sampleTask().description, { whatsappBold: false });
    assert.ok(plain.includes('• Keep sticky bar under 56px'));
    assert.ok(!plain.includes('*sticky bar*'));
  });

  it('returns empty string for blank inputs', () => {
    assert.equal(htmlToMobileStructuredText(''), '');
    assert.equal(htmlToMobileStructuredText('<p>  </p>'), '');
  });
});

describe('buildMobileTaskShareUrl', () => {
  it('uses company subdomain when a valid company slug is provided', () => {
    assert.equal(
      buildMobileTaskShareUrl('task-42', 'Reamarc'),
      'https://reamarc.oneworklane.com/tasks?task=task-42',
    );
  });

  it('falls back to apex oneworklane.com for missing or reserved slugs', () => {
    assert.equal(
      buildMobileTaskShareUrl('task-42', null),
      'https://oneworklane.com/tasks?task=task-42',
    );
    assert.equal(
      buildMobileTaskShareUrl('task-42', 'api'),
      'https://oneworklane.com/tasks?task=task-42',
    );
  });
});

describe('mobile task share formatters', () => {
  it('formats full WhatsApp message with overdue tag, checklist, subtasks, and attachments', () => {
    const attachments: TaskAttachment[] = [
      { id: 'a1', kind: 'link', name: 'Figma Spec', url: 'https://figma.com/file/abc' },
      { id: 'a2', kind: 'upload', name: 'mockup.png' },
    ];
    const out = buildMobileTaskWhatsAppText(
      sampleTask({ blocked: true, blocked_reason: 'Waiting on approval' }),
      { companySlug: 'reamarc', attachments, now: FIXED_NOW },
    );

    assert.ok(out.includes('*TSK-042 — Redesign Checkout Header*'));
    assert.ok(out.includes('*Status:* In Progress | *Priority:* High'));
    assert.ok(out.includes('*Blocked:* Waiting on approval'));
    assert.ok(out.includes('*Assigned to:* Ali Khan (Design)'));
    assert.ok(out.includes('*Due:* 14 Dec 2026, 5:00 PM _(Overdue)_'));
    assert.ok(out.includes('*Client:* Apex Transfers LLC'));
    assert.ok(out.includes('*Task Link:* https://reamarc.oneworklane.com/tasks?task=task-42'));
    assert.ok(out.includes('*Checklist (1/2):*'));
    assert.ok(out.includes('☑ Audit contrast ratios'));
    assert.ok(out.includes('☐ Verify on Safari iOS'));
    assert.ok(out.includes('• TSK-043 — Mobile CSS fix (Sara — Completed)'));
    assert.ok(out.includes('1. Figma Spec: https://figma.com/file/abc'));
    assert.ok(out.includes('2. mockup.png _(open task link to view)_'));
  });

  it('builds compact Quick ping and structured Full brief', () => {
    const quick = buildMobileTaskQuickPingText(sampleTask(), {
      companySlug: 'reamarc',
      now: FIXED_NOW,
    });
    assert.equal(quick.split('\n').length, 4);
    assert.ok(quick.includes('https://reamarc.oneworklane.com/tasks?task=task-42'));

    const full = buildMobileTaskFullBriefText(sampleTask(), {
      companySlug: 'reamarc',
      now: FIXED_NOW,
    });
    assert.ok(full.includes('TASK BRIEF: [TSK-042] Redesign Checkout Header'));
    assert.ok(full.includes('HOURS: 1.5h logged / 4h estimated'));
    assert.ok(full.includes('[x] Audit contrast ratios'));
  });

  it('builds native and web WhatsApp URLs and caps oversized messages while preserving task link', () => {
    const taskUrl = 'https://reamarc.oneworklane.com/tasks?task=task-42';
    const shortRes = buildMobileWhatsAppShareUrls('Hello team', taskUrl, 500);
    assert.equal(shortRes.truncated, false);
    assert.equal(shortRes.nativeUrl, `whatsapp://send?text=${encodeURIComponent('Hello team')}`);
    assert.equal(shortRes.webUrl, `https://api.whatsapp.com/send?text=${encodeURIComponent('Hello team')}`);

    const longText = `Header\n${'Detailed line of context.\n'.repeat(200)}`;
    const longRes = buildMobileWhatsAppShareUrls(longText, taskUrl, 600);
    assert.equal(longRes.truncated, true);
    const encoded = longRes.webUrl.replace('https://api.whatsapp.com/send?text=', '');
    assert.ok(encoded.length <= 600);
    assert.ok(decodeURIComponent(encoded).includes(taskUrl));
  });
});
