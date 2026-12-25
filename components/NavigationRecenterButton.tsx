import React from 'react';
import { TouchableOpacity, View, StyleSheet } from 'react-native';
import { ROUND_BUTTON_SIZE, SCREEN_GUTTER } from '../constants/ui';
import { t } from '../i18n';

interface Props {
  onPress: () => void;
  /** Distance from the bottom of the screen (computed from insets + trip bar). */
  bottom:  number;
}

// A floating "recenter" control shown only in free mode. The glyph is a
// View-drawn upward navigation triangle (a vector asset — not an emoji).
export const NavigationRecenterButton: React.FC<Props> = ({ onPress, bottom }) => (
  <View style={[styles.wrap, { bottom }]} pointerEvents="box-none">
    <TouchableOpacity
      style={styles.button}
      onPress={onPress}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={t('Center navigation view')}
    >
      <View style={styles.glyph} />
    </TouchableOpacity>
  </View>
);

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    right: SCREEN_GUTTER,
    zIndex: 10001,
  },
  button: {
    width: ROUND_BUTTON_SIZE,
    height: ROUND_BUTTON_SIZE,
    borderRadius: ROUND_BUTTON_SIZE / 2,
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 8,
  },
  // Upward-pointing navigation triangle via the border trick.
  glyph: {
    width: 0,
    height: 0,
    borderLeftWidth: 9,
    borderRightWidth: 9,
    borderBottomWidth: 16,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderBottomColor: '#0A5FD6',
  },
});
