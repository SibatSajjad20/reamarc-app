export interface KeyboardScrollInput {
  /** Current vertical scroll offset of the ScrollView */
  scrollY: number;
  /** Focused TextInput top Y in window coordinates */
  inputY: number;
  /** Focused TextInput height */
  inputHeight: number;
  /** ScrollView viewport top Y in window coordinates */
  scrollViewY: number;
  /** ScrollView viewport height */
  scrollViewHeight: number;
  /** Top Y of the software keyboard in window coordinates (0 if unknown) */
  keyboardTopY: number;
  /** Extra breathing room above the keyboard / viewport bottom (default 28) */
  extraOffset?: number;
}

/**
 * Pure scroll target calculation for keeping a focused TextInput visible inside
 * a ScrollView when the software keyboard is open (or when switching focus
 * between inputs while the keyboard is already open).
 *
 * Returns the new scrollY to scroll to, or `null` if the input is already
 * comfortably visible.
 */
export function computeKeyboardScrollTarget(params: KeyboardScrollInput): number | null {
  const {
    scrollY,
    inputY,
    inputHeight,
    scrollViewY,
    scrollViewHeight,
    keyboardTopY,
    extraOffset = 28,
  } = params;

  if (scrollViewHeight <= 0 || inputHeight <= 0) {
    return null;
  }

  const svBottom = scrollViewY + scrollViewHeight;
  const effectiveBottom = keyboardTopY > 0 ? Math.min(svBottom, keyboardTopY) : svBottom;
  const visibleBottom = effectiveBottom - extraOffset;
  const inputBottom = inputY + inputHeight;

  // Case 1: Input extends below the visible area above the keyboard / footer
  if (inputBottom > visibleBottom) {
    const neededDelta = inputBottom - visibleBottom;
    // Prevent scrolling a tall multiline input's top edge above the top of the ScrollView
    const topRoom = inputY - (scrollViewY + 12);
    const delta = topRoom > 0 ? Math.min(neededDelta, topRoom) : neededDelta;
    if (delta <= 1) return null;
    return Math.max(0, Math.round(scrollY + delta));
  }

  // Case 2: Input is scrolled above the visible top of the ScrollView
  if (inputY < scrollViewY + 8) {
    const deltaUp = scrollViewY + 16 - inputY;
    if (deltaUp <= 1) return null;
    return Math.max(0, Math.round(scrollY - deltaUp));
  }

  // Already comfortably visible
  return null;
}

/**
 * Compute keyboardVerticalOffset for RN KeyboardAvoidingView across platforms.
 * iOS `presentationStyle="pageSheet"` modals sit ~56pt below the top of the
 * screen; without compensating for that gap, KeyboardAvoidingView under-pads
 * and the keyboard overlaps bottom fields and action buttons.
 */
export function resolveKeyboardVerticalOffset(opts: {
  platform: 'ios' | 'android' | string;
  pageSheet?: boolean;
  offset?: number;
}): number {
  if (typeof opts.offset === 'number') {
    return opts.offset;
  }
  if (opts.platform === 'ios' && opts.pageSheet) {
    return 56;
  }
  return 0;
}
