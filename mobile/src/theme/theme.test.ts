import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { darkTokens, lightTokens } from './tokens.ts';
import { taskStatusTone } from '../lib/dailyLog.ts';
import { stageTone } from '../lib/taskForm.ts';

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  assert.equal(full.length, 6, `Expected 6-digit hex color, got ${hex}`);
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function walkSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSourceFiles(full));
    } else if ((entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('mobile theme system (light & dark)', () => {
  it('maintains identical token keys across light and dark modes', () => {
    const lightKeys = Object.keys(lightTokens).sort();
    const darkKeys = Object.keys(darkTokens).sort();
    assert.deepEqual(lightKeys, darkKeys);
    assert.equal(lightTokens.isDark, false);
    assert.equal(darkTokens.isDark, true);
  });

  it('maintains a distinct 4-tier OLED surface elevation ladder in dark mode', () => {
    const tiers = [darkTokens.bg, darkTokens.surfaceSunken, darkTokens.card, darkTokens.surfaceElevated];
    assert.equal(new Set(tiers).size, 4, 'Dark surface tiers must be visually distinct');
    const lums = tiers.map(relativeLuminance);
    for (let i = 1; i < lums.length; i += 1) {
      assert.ok(lums[i] > lums[i - 1], `Dark surface tier ${i} must be lighter than tier ${i - 1}`);
    }
  });

  it('meets WCAG AA contrast ratios in both light and dark modes', () => {
    for (const [name, t] of [
      ['light', lightTokens],
      ['dark', darkTokens],
    ] as const) {
      assert.ok(contrastRatio(t.text, t.bg) >= 7, `${name}: text on bg should exceed 7:1`);
      assert.ok(contrastRatio(t.text, t.card) >= 7, `${name}: text on card should exceed 7:1`);
      assert.ok(contrastRatio(t.text, t.surfaceElevated) >= 7, `${name}: text on surfaceElevated should exceed 7:1`);
      assert.ok(contrastRatio(t.textMuted, t.card) >= 4.5, `${name}: textMuted on card must meet AA 4.5:1`);
      assert.ok(contrastRatio(t.onPrimary, t.primarySolid) >= 4.5, `${name}: onPrimary on primarySolid must meet AA 4.5:1`);
      assert.ok(contrastRatio(t.primary, t.card) >= 4.5, `${name}: primary accent on card must meet AA 4.5:1`);
    }

    // Dark-mode semantic accents must pop cleanly on dark cards
    for (const accent of [darkTokens.emerald, darkTokens.amber, darkTokens.rose, darkTokens.info, darkTokens.violet]) {
      assert.ok(contrastRatio(accent, darkTokens.card) >= 4.5, `dark accent ${accent} on card must meet AA 4.5:1`);
    }
  });

  it('adapts stageTone and taskStatusTone for both light and dark themes', () => {
    const lightCompleted = stageTone('completed', lightTokens);
    const darkCompleted = stageTone('completed', darkTokens);
    assert.equal(lightCompleted.bg, lightTokens.emeraldBg);
    assert.equal(darkCompleted.bg, darkTokens.emeraldBg);
    assert.notEqual(lightCompleted.bg, darkCompleted.bg);

    const lightBlocker = taskStatusTone('blocker', lightTokens);
    const darkBlocker = taskStatusTone('blocker', darkTokens);
    assert.equal(lightBlocker.bg, lightTokens.roseBg);
    assert.equal(darkBlocker.bg, darkTokens.roseBg);
    assert.notEqual(lightBlocker.bg, darkBlocker.bg);
  });

  it('prevents regressions: zero static colors singleton references or forced-light pickers across mobile/', () => {
    const mobileRoot = path.resolve(import.meta.dirname, '..', '..');
    const files = [
      ...walkSourceFiles(path.join(mobileRoot, 'app')),
      ...walkSourceFiles(path.join(mobileRoot, 'src')),
    ];
    assert.ok(files.length > 50, 'Expected to scan all mobile app & src files');

    const staticColorsViolations: string[] = [];
    const lightPickerViolations: string[] = [];

    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      if (/\bcolors\./.test(text)) {
        staticColorsViolations.push(path.relative(mobileRoot, file));
      }
      if (/themeVariant\s*=\s*["']light["']/.test(text)) {
        lightPickerViolations.push(path.relative(mobileRoot, file));
      }
    }

    assert.deepEqual(staticColorsViolations, [], 'Static colors.* singleton must not be used');
    assert.deepEqual(lightPickerViolations, [], 'DateTimePicker must not hardcode themeVariant="light"');
  });
});
