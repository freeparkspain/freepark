import React, { memo, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Marker } from 'react-native-maps';
import { LatLng } from '../types/parking';
import { t } from '../i18n';
import { AppIcon } from './AppIcon';

interface Props {
  coordinate: LatLng;
  onPress:    () => void;
}

// "Where did I park?" — the car saved after arriving. A dark round badge with a
// car, clearly different from parking colours (it is not a parking status).
export const ParkedCarMarker = memo(({ coordinate, onPress }: Props) => {
  // tracksViewChanges warm-up (see ParkingMarker).
  const [tracksViews, setTracksViews] = useState(true);
  useEffect(() => {
    setTracksViews(true);
    const timer = setTimeout(() => setTracksViews(false), 150);
    return () => clearTimeout(timer);
  }, [coordinate.latitude, coordinate.longitude]);
  return (
    <Marker
      coordinate={coordinate}
      tracksViewChanges={tracksViews}
      anchor={{ x: 0.5, y: 0.5 }}
      zIndex={20}
      onPress={onPress}
      accessibilityLabel={t('Your parked car')}
    >
      <View style={styles.wrap} collapsable={false}>
        <View style={styles.badge}>
          <AppIcon name="car" size={18} color="#FFFFFF" />
        </View>
      </View>
    </Marker>
  );
}, (prev, next) =>
  prev.coordinate.latitude === next.coordinate.latitude &&
  prev.coordinate.longitude === next.coordinate.longitude);
ParkedCarMarker.displayName = 'ParkedCarMarker';

const styles = StyleSheet.create({
  wrap: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  badge: {
    width: 34, height: 34, borderRadius: 17, backgroundColor: '#0F172A',
    borderWidth: 3, borderColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center',
  },
});
