import React, { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, View, useWindowDimensions } from 'react-native';

interface Props {
  visible: boolean;
  /** Distance from the top of the screen (below the status bar). */
  top?:    number;
}

// The sliding segment takes this share of the screen width.
const BAR_WIDTH_RATIO = 0.45;

export const GeometryLoadingBar: React.FC<Props> = ({ visible, top = 0 }) => {
  const { width: screenWidth } = useWindowDimensions(); // follows rotation and split view
  const barWidth    = Math.round(screenWidth * BAR_WIDTH_RATIO);
  const [translateX] = useState(() => new Animated.Value(-barWidth));
  const animLoopRef = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    if (!visible) {
      animLoopRef.current?.stop();
      translateX.setValue(-barWidth);
      return;
    }

    // Always start from the left edge so the bar appears immediately
    translateX.setValue(-barWidth);

    animLoopRef.current = Animated.loop(
      Animated.timing(translateX, {
        toValue:         screenWidth + barWidth,
        duration:        1_200,
        useNativeDriver: true,
      }),
    );
    animLoopRef.current.start();

    return () => animLoopRef.current?.stop();
  }, [visible, translateX, screenWidth, barWidth]);

  if (!visible) return null;

  return (
    // pointerEvents="none" so the bar never intercepts map touches
    <View style={[styles.track, { top }]} pointerEvents="none">
      <Animated.View
        style={[styles.bar, { width: barWidth, transform: [{ translateX }] }]}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  track: {
    position:        'absolute',
    top:             0,
    left:            0,
    right:           0,
    height:          3,
    overflow:        'hidden',
    backgroundColor: 'rgba(0,122,255,0.12)',
    zIndex:          9999,
  },
  bar: {
    position:        'absolute',
    left:            0,
    top:             0,
    height:          3,
    backgroundColor: '#007AFF',
    borderRadius:    1.5,
  },
});
