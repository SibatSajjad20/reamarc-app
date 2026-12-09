import assert from 'node:assert/strict';
import test from 'node:test';
import { computeKeyboardScrollTarget, resolveKeyboardVerticalOffset } from './keyboardMath.ts';

test('scrolls down when input is covered by keyboard', () => {
  // Screen height 844, keyboard height 336 -> keyboardTopY = 508
  // ScrollView starts at y=120, height=380 -> svBottom=500, effectiveBottom=500, visibleBottom=472
  // Input at y=460, height=90 -> inputBottom=550 -> delta=78
  const target = computeKeyboardScrollTarget({
    scrollY: 100,
    inputY: 460,
    inputHeight: 90,
    scrollViewY: 120,
    scrollViewHeight: 380,
    keyboardTopY: 508,
    extraOffset: 28,
  });
  assert.equal(target, 178);
});

test('returns null when input is already comfortably visible above keyboard', () => {
  const target = computeKeyboardScrollTarget({
    scrollY: 50,
    inputY: 200,
    inputHeight: 48,
    scrollViewY: 120,
    scrollViewHeight: 380,
    keyboardTopY: 508,
    extraOffset: 28,
  });
  assert.equal(target, null);
});

test('clamps scroll so tall multiline input top does not scroll past ScrollView top', () => {
  // ScrollView starts at y=120, height=220 (squished sheet like LogWorkModal)
  // effectiveBottom = 340, visibleBottom = 312
  // Tall multiline input starts at y=200, height=180 -> inputBottom=380 -> neededDelta=68
  // topRoom = 200 - 132 = 68 -> fits right at top
  const target = computeKeyboardScrollTarget({
    scrollY: 40,
    inputY: 160,
    inputHeight: 200,
    scrollViewY: 120,
    scrollViewHeight: 220,
    keyboardTopY: 508,
    extraOffset: 28,
  });
  // neededDelta = 360 - 312 = 48, topRoom = 160 - 132 = 28 -> clamped to 28
  assert.equal(target, 68);
});

test('scrolls up when focused input is scrolled above ScrollView top', () => {
  const target = computeKeyboardScrollTarget({
    scrollY: 250,
    inputY: 80,
    inputHeight: 48,
    scrollViewY: 120,
    scrollViewHeight: 380,
    keyboardTopY: 508,
    extraOffset: 28,
  });
  // deltaUp = (120 + 16) - 80 = 56 -> 250 - 56 = 194
  assert.equal(target, 194);
});

test('resolveKeyboardVerticalOffset applies 56pt offset for iOS pageSheet modals', () => {
  assert.equal(resolveKeyboardVerticalOffset({ platform: 'ios', pageSheet: true }), 56);
  assert.equal(resolveKeyboardVerticalOffset({ platform: 'android', pageSheet: true }), 0);
  assert.equal(resolveKeyboardVerticalOffset({ platform: 'ios', pageSheet: false }), 0);
  assert.equal(resolveKeyboardVerticalOffset({ platform: 'ios', pageSheet: true, offset: 88 }), 88);
});
