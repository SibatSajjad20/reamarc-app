import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  Dimensions,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  View,
  type KeyboardAvoidingViewProps,
  type KeyboardEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewProps,
} from 'react-native';
import { computeKeyboardScrollTarget, resolveKeyboardVerticalOffset } from '../lib/keyboardMath';

export interface MeasurableInput {
  measureInWindow?: (cb: (x: number, y: number, width: number, height: number) => void) => void;
}

interface KeyboardScrollContextValue {
  notifyInputFocus: (input: MeasurableInput | null) => void;
}

const KeyboardScrollContext = createContext<KeyboardScrollContextValue | null>(null);

export function useKeyboardScrollContext(): KeyboardScrollContextValue | null {
  return useContext(KeyboardScrollContext);
}

export interface KeyboardAvoidingContainerProps extends Omit<KeyboardAvoidingViewProps, 'behavior'> {
  /** Override RN KeyboardAvoidingView behavior (defaults to 'padding' on BOTH iOS and Android). */
  behavior?: KeyboardAvoidingViewProps['behavior'];
  /** Set true inside iOS Modal presentationStyle="pageSheet" to compensate for top sheet inset. */
  pageSheet?: boolean;
  /** Optional explicit keyboardVerticalOffset override. */
  offset?: number;
}

/**
 * Cross-platform KeyboardAvoidingView wrapper.
 * Uses behavior="padding" on both iOS and Android (fixing Android behavior={undefined} no-ops)
 * and compensates for iOS pageSheet top inset when `pageSheet` is true.
 */
export const KeyboardAvoidingContainer: React.FC<KeyboardAvoidingContainerProps> = ({
  behavior = 'padding',
  pageSheet = false,
  offset,
  keyboardVerticalOffset,
  ...rest
}) => {
  const computedOffset =
    keyboardVerticalOffset ??
    resolveKeyboardVerticalOffset({
      platform: Platform.OS,
      pageSheet,
      offset,
    });

  return (
    <KeyboardAvoidingView
      behavior={behavior}
      keyboardVerticalOffset={computedOffset}
      {...rest}
    />
  );
};

export interface KeyboardAwareScrollViewProps extends ScrollViewProps {
  /** Extra breathing room (px) kept below the focused TextInput (default 32). */
  extraScrollHeight?: number;
  /** Extra bottom padding added to contentContainerStyle while keyboard is visible (default 24). */
  extraBottomPadding?: number;
}

/**
 * Pure-JS KeyboardAwareScrollView (OTA-compatible, zero native modules).
 *
 * Works in tandem with `AppTextInput` (automatically applied app-wide via
 * `plugins/rewrite-rn-text.js`): whenever any TextInput inside this ScrollView
 * receives focus or the keyboard opens, we measure both the ScrollView and the
 * focused TextInput in window coordinates and smoothly scroll the input above
 * the keyboard and any fixed modal footer.
 */
type ScrollViewRef = React.ComponentRef<typeof ScrollView>;

export const KeyboardAwareScrollView = React.forwardRef<ScrollViewRef, KeyboardAwareScrollViewProps>(
  function KeyboardAwareScrollView(
    {
      children,
      contentContainerStyle,
      extraScrollHeight = 32,
      extraBottomPadding = 24,
      keyboardShouldPersistTaps = 'handled',
      keyboardDismissMode = Platform.OS === 'ios' ? 'interactive' : 'on-drag',
      onScroll,
      scrollEventThrottle = 16,
      ...rest
    },
    forwardedRef,
  ) {
    const innerRef = useRef<ScrollViewRef | null>(null);
    const scrollYRef = useRef(0);
    const focusedInputRef = useRef<MeasurableInput | null>(null);
    const keyboardTopYRef = useRef(0);
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [keyboardOpen, setKeyboardOpen] = useState(false);

    const setRefs = useCallback(
      (node: ScrollViewRef | null) => {
        innerRef.current = node;
        if (typeof forwardedRef === 'function') {
          forwardedRef(node);
        } else if (forwardedRef) {
          forwardedRef.current = node;
        }
      },
      [forwardedRef],
    );

    const scrollFocusedIntoView = useCallback(
      (delayMs = 0) => {
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        const run = () => {
          const sv = innerRef.current as (ScrollViewRef & MeasurableInput) | null;
          const input = focusedInputRef.current;
          if (!sv?.measureInWindow || !input?.measureInWindow) return;

          try {
            sv.measureInWindow((_sx, svY, _sw, svH) => {
              if (!svH || svH <= 0) return;
              try {
                input.measureInWindow?.((_ix, inputY, _iw, inputH) => {
                  const targetY = computeKeyboardScrollTarget({
                    scrollY: scrollYRef.current,
                    inputY,
                    inputHeight: inputH,
                    scrollViewY: svY,
                    scrollViewHeight: svH,
                    keyboardTopY: keyboardTopYRef.current,
                    extraOffset: extraScrollHeight,
                  });
                  if (targetY !== null) {
                    innerRef.current?.scrollTo({ y: targetY, animated: true });
                  }
                });
              } catch {
                // Input may have unmounted mid-measurement
              }
            });
          } catch {
            // ScrollView may have unmounted mid-measurement
          }
        };

        if (delayMs > 0) {
          timerRef.current = setTimeout(run, delayMs);
        } else {
          run();
        }
      },
      [extraScrollHeight],
    );

    useEffect(() => {
      const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
      const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

      const onShow = (e: KeyboardEvent) => {
        const winH = Dimensions.get('window').height;
        const topY =
          e.endCoordinates?.screenY && e.endCoordinates.screenY > 0
            ? e.endCoordinates.screenY
            : Math.max(0, winH - (e.endCoordinates?.height || 0));
        keyboardTopYRef.current = topY;
        setKeyboardOpen(true);
        // Wait briefly for KeyboardAvoidingView / Android layout pass to settle
        scrollFocusedIntoView(Platform.OS === 'ios' ? 90 : 120);
      };

      const onHide = () => {
        keyboardTopYRef.current = 0;
        setKeyboardOpen(false);
      };

      const subShow = Keyboard.addListener(showEvent, onShow);
      const subHide = Keyboard.addListener(hideEvent, onHide);
      return () => {
        subShow.remove();
        subHide.remove();
        if (timerRef.current) clearTimeout(timerRef.current);
      };
    }, [scrollFocusedIntoView]);

    const notifyInputFocus = useCallback(
      (input: MeasurableInput | null) => {
        focusedInputRef.current = input;
        if (input) {
          // If keyboard is already open, scroll promptly; otherwise keyboardShow will also fire
          scrollFocusedIntoView(keyboardTopYRef.current > 0 ? 60 : 180);
        }
      },
      [scrollFocusedIntoView],
    );

    const ctxValue = useMemo<KeyboardScrollContextValue>(
      () => ({ notifyInputFocus }),
      [notifyInputFocus],
    );

    const handleScroll = useCallback(
      (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        scrollYRef.current = e.nativeEvent.contentOffset.y;
        onScroll?.(e);
      },
      [onScroll],
    );

    return (
      <KeyboardScrollContext.Provider value={ctxValue}>
        <ScrollView
          ref={setRefs}
          keyboardShouldPersistTaps={keyboardShouldPersistTaps}
          keyboardDismissMode={keyboardDismissMode}
          scrollEventThrottle={scrollEventThrottle}
          onScroll={handleScroll}
          contentContainerStyle={contentContainerStyle}
          {...rest}
        >
          {children}
          {keyboardOpen && extraBottomPadding > 0 ? <View style={{ height: extraBottomPadding }} /> : null}
        </ScrollView>
      </KeyboardScrollContext.Provider>
    );
  },
);
