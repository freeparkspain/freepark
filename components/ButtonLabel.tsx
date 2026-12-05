import React from 'react';
import { StyleProp, StyleSheet, Text, TextStyle } from 'react-native';
import { MAX_FONT_SCALE_CONTROL, MIN_FIT_SCALE } from '../constants/ui';

interface ButtonLabelProps {
  children: React.ReactNode;
  style?: StyleProp<TextStyle>;
  /** NativeWind classes, forwarded to the Text. */
  className?: string;
  /** Shrink the text (down to MIN_FIT_SCALE) before cutting it with "…". */
  fit?: boolean;
  /** Lines before the label is cut (default 1). */
  numberOfLines?: number;
}

// ─── ButtonLabel ──────────────────────────────────────────────────────────────
// The one label for every button, pill and chip: never wider than its control
// (flexShrink + ellipsis), never scaled past MAX_FONT_SCALE_CONTROL by Dynamic
// Type, optionally shrinking to fit. React 19 ignores Text.defaultProps, so
// these props must be set on each label — this component does it once.
export const ButtonLabel: React.FC<ButtonLabelProps> = ({
  children, style, className, fit = false, numberOfLines = 1,
}) => (
  <Text
    className={className}
    style={[styles.label, style]}
    numberOfLines={numberOfLines}
    ellipsizeMode="tail"
    maxFontSizeMultiplier={MAX_FONT_SCALE_CONTROL}
    adjustsFontSizeToFit={fit}
    minimumFontScale={fit ? MIN_FIT_SCALE : undefined}
  >
    {children}
  </Text>
);

const styles = StyleSheet.create({
  label: { flexShrink: 1 },
});
