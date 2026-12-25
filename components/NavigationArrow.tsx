import React, { memo, useEffect, useMemo, useState } from 'react';
import { Animated, View, StyleSheet, Platform } from 'react-native';
import { MarkerAnimated as RNMarkerAnimated, AnimatedRegion } from 'react-native-maps';

// react-native-maps' animated marker doesn't type-check as a JSX element under
// React 19's stricter types — isolate that unavoidable library gap here.
const MarkerAnimated = RNMarkerAnimated as unknown as React.ComponentType<any>;

interface Props {
  /** AnimatedRegion driving the arrow's coordinate (smooth movement). */
  coordinate: AnimatedRegion;
  /** Animated.Value of the map-relative bearing in degrees (smooth rotation). */
  rotation:   Animated.Value;
  /**
   * Apple Maps only: the map's current heading in degrees. Its markers ignore
   * `rotation` / `flat` (Google Maps features), so without this the arrow always
   * pointed to the top of the screen — on a north-up or hand-turned map the car
   * looked like it was driving backwards. The glyph itself is turned instead.
   */
  mapHeading?: Animated.Value;
}

const ACCENT = '#2563EB';

// Premium top-down navigation puck drawn from Views (a vector asset — not an
// emoji, not a system pin, no runtime download): a soft glow, a white disc with
// a subtle accent rim, and an accent arrowhead pointing UP at rotation 0
// (0° = north). Heading is expressed ONCE: by the marker's `rotation` on Google
// Maps, by turning the glyph on Apple Maps — never both, so it is not doubled.
const ArrowGlyph = memo(() => (
  <View style={styles.container}>
    <View style={styles.glow} />
    <View style={styles.disc}>
      <View style={styles.arrowHead} />
    </View>
  </View>
));

function NavigationArrowBase({ coordinate, rotation, mapHeading }: Props) {
  // Android warms the raster once and then freezes it for smooth map movement.
  // The single iOS car marker stays live because Google Maps may invalidate a
  // frozen custom-marker snapshot while rebuilding overlays on repeated routes.
  const [androidTracks, setAndroidTracks] = useState(Platform.OS === 'android');
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const t = setTimeout(() => setAndroidTracks(false), 400);
    return () => clearTimeout(t);
  }, []);

  const glyphStyle = useMemo(() => (mapHeading
    ? {
      transform: [{
        rotate: Animated.subtract(rotation, mapHeading).interpolate({
          inputRange:  [-360, 360],
          outputRange: ['-360deg', '360deg'],
        }),
      }],
    }
    : null), [rotation, mapHeading]);

  const tracksViewChanges = Platform.OS === 'ios' || androidTracks;

  return (
    <MarkerAnimated
      coordinate={coordinate as unknown as { latitude: number; longitude: number }}
      anchor={{ x: 0.5, y: 0.5 }}
      flat
      rotation={mapHeading ? undefined : rotation as unknown as number}
      tracksViewChanges={tracksViewChanges}
      zIndex={100}
    >
      <Animated.View style={glyphStyle}>
        <ArrowGlyph />
      </Animated.View>
    </MarkerAnimated>
  );
}

export const NavigationArrow = memo(NavigationArrowBase);

const styles = StyleSheet.create({
  container: {
    width: 36,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    // Soft drop shadow on iOS; Android depth comes from the rounded glow below
    // (elevation on a triangle would draw a gray square).
    ...Platform.select({
      ios: {
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.28,
        shadowRadius: 4,
      },
      default: {},
    }),
  },
  glow: {
    position: 'absolute',
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(37, 99, 235, 0.16)',
    elevation: Platform.OS === 'android' ? 4 : 0,
  },
  // White disc "puck" body with a subtle accent rim.
  disc: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#FFFFFF',
    borderWidth: 2,
    borderColor: 'rgba(37, 99, 235, 0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Accent arrowhead centered in the disc, pointing up.
  arrowHead: {
    width: 0,
    height: 0,
    marginTop: -1,
    borderLeftWidth: 7,
    borderRightWidth: 7,
    borderBottomWidth: 14,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderBottomColor: ACCENT,
  },
});
