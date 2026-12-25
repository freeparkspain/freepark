import { useMemo } from 'react';
import { useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MAX_OVERLAY_WIDTH, SCREEN_GUTTER } from '../constants/ui';
import { OverlayFrame, overlayFrame } from '../utils/layout';

/** Side offsets for a card over the map (follows rotation and split view). */
export function useOverlayFrame(gutter = SCREEN_GUTTER, maxWidth = MAX_OVERLAY_WIDTH): OverlayFrame {
  const { width } = useWindowDimensions();
  const { left, right } = useSafeAreaInsets();
  return useMemo(() => overlayFrame(width, { left, right }, gutter, maxWidth), [width, left, right, gutter, maxWidth]);
}
