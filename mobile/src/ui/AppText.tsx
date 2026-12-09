import React, { useCallback, useRef } from 'react';
import {
  Text as RNText,
  TextInput as RNTextInput,
  type TextInputProps,
  type TextProps,
} from 'react-native';
import { appTypeStyle } from '../theme/typography';
import { useKeyboardScrollContext, type MeasurableInput } from './KeyboardAware';

export const Text = React.forwardRef<React.ComponentRef<typeof RNText>, TextProps>(function AppText(
  { style, allowFontScaling = true, ...rest },
  ref,
) {
  return (
    <RNText ref={ref} allowFontScaling={allowFontScaling} {...rest} style={appTypeStyle(style) as TextProps['style']} />
  );
});

export const TextInput = React.forwardRef<React.ComponentRef<typeof RNTextInput>, TextInputProps>(function AppTextInput(
  { style, allowFontScaling = true, onFocus, ...rest },
  ref,
) {
  const keyboardScroll = useKeyboardScrollContext();
  const innerRef = useRef<React.ComponentRef<typeof RNTextInput> | null>(null);

  const setRefs = useCallback(
    (node: React.ComponentRef<typeof RNTextInput> | null) => {
      innerRef.current = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref],
  );

  const handleFocus = useCallback(
    (e: Parameters<NonNullable<TextInputProps['onFocus']>>[0]) => {
      keyboardScroll?.notifyInputFocus(innerRef.current as unknown as MeasurableInput | null);
      onFocus?.(e);
    },
    [keyboardScroll, onFocus],
  );

  return (
    <RNTextInput
      ref={setRefs}
      allowFontScaling={allowFontScaling}
      onFocus={handleFocus}
      {...rest}
      style={appTypeStyle(style) as TextInputProps['style']}
    />
  );
});
