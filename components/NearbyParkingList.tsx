import React, { memo } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { OsmParking } from '../types/parking';
import type { NearbyParkingItem } from '../utils/nearbyParkings';
import { ParkingTone, TONE_STYLES } from '../constants/feeTheme';
import { NEARBY_LIST_HEIGHT } from '../constants/mapUx';
import { CONTROL_GAP, SCREEN_GUTTER, SMALL_BUTTON_HEIGHT, SMALL_BUTTON_RADIUS } from '../constants/ui';
import { formatDistanceEn } from '../navigation/format';
import { AppIcon } from './AppIcon';

export type { NearbyParkingItem } from '../utils/nearbyParkings';

interface Props {
  items:      NearbyParkingItem[];
  /** "Parking near you", "Parking in this area", "Near your destination"… */
  title:      string;
  loading:    boolean;
  bottom:     number;
  onSelect:   (parking: OsmParking) => void;
  onGo:       (parking: OsmParking) => void;
  /** Label of the action button on each card. */
  goLabel?:   string;
  /** Colours present on the map right now (mini legend, tap → explanations). */
  legend?:    ParkingTone[];
  onLegendPress?: () => void;
  /** Shows a close button (used while driving). */
  onClose?:   () => void;
  /** Shown instead of nothing when there is no parking to list. */
  emptyText?: string;
}

// Mini legend words (free + unverified free share the green family).
const LEGEND_WORDS: Record<ParkingTone, string> = {
  free: 'Free',
  likely: 'Free',
  conditional: 'At times',
  paid: 'Paid',
  unknown: 'Fee unknown',
  review: 'Disputed',
};


// ─── NearbyParkingList ────────────────────────────────────────────────────────
// The fastest way to find "another parking": the closest parkings (free ones
// first), each one tap away from its zone on the map ("card") or from a trip
// to it ("Go"). Shown while browsing the map.

const Card = memo(({ item, goLabel, onSelect, onGo }: {
  item:     NearbyParkingItem;
  goLabel:  string;
  onSelect: (parking: OsmParking) => void;
  onGo:     (parking: OsmParking) => void;
}) => {
  const tone = TONE_STYLES[item.tone];
  return (
    <TouchableOpacity
      style={styles.card}
      activeOpacity={0.85}
      onPress={() => onSelect(item.parking)}
      accessibilityRole="button"
      accessibilityLabel={`${item.name}, ${formatDistanceEn(item.distanceMeters)}, ${tone.label}. Show on map`}
    >
      <View style={styles.row}>
        <View style={[styles.badge, { backgroundColor: tone.accent }]}>
          <Text style={styles.badgeGlyph}>{tone.glyph}</Text>
        </View>
        <View style={styles.textCol}>
          <Text style={styles.name} numberOfLines={1}>{item.name}</Text>
          <Text style={styles.meta} numberOfLines={1}>
            {formatDistanceEn(item.distanceMeters)} · {item.kindLabel}
          </Text>
        </View>
      </View>
      <View style={styles.row}>
        <View style={styles.textCol}>
          <Text style={[styles.status, { color: tone.badgeText }]} numberOfLines={1}>{tone.label}</Text>
          <Text style={styles.verdict} numberOfLines={1}>{item.verdict}</Text>
        </View>
        <TouchableOpacity
          style={styles.goButton}
          onPress={() => onGo(item.parking)}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={`${goLabel}: ${item.name}`}
        >
          <AppIcon name="navigate" size={15} color="#FFFFFF" />
          <Text style={styles.goText}>{goLabel}</Text>
        </TouchableOpacity>
      </View>
    </TouchableOpacity>
  );
});
Card.displayName = 'NearbyParkingCard';

export const NearbyParkingList: React.FC<Props> = ({
  items, title, loading, bottom, onSelect, onGo, goLabel = 'Go', legend, onLegendPress, onClose, emptyText,
}) => {
  if (items.length === 0) {
    if (!loading && !emptyText) return null;
    return (
      <View style={[styles.pill, { bottom }]} pointerEvents={onClose ? 'box-none' : 'none'}>
        {loading && <ActivityIndicator size="small" color="#0A67D8" />}
        <Text style={styles.pillText}>{loading ? 'Loading parkings…' : emptyText}</Text>
        {onClose && (
          <TouchableOpacity onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
            <AppIcon name="close" size={18} color="#64748B" />
          </TouchableOpacity>
        )}
      </View>
    );
  }
  return (
    <View style={[styles.container, { bottom }]} pointerEvents="box-none">
      <View style={styles.headerRow} pointerEvents="box-none">
        <Text style={styles.heading} numberOfLines={1}>
          {title} · {items.length}
          {loading ? '  · updating…' : ''}
        </Text>
        {legend && legend.length > 0 && (
          <TouchableOpacity
            style={styles.legend}
            onPress={onLegendPress}
            disabled={!onLegendPress}
            accessibilityRole="button"
            accessibilityLabel="What the colours mean"
          >
            {legend.map((tone) => (
              <View key={tone} style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: TONE_STYLES[tone].accent }]} />
                <Text style={styles.legendText}>{LEGEND_WORDS[tone]}</Text>
              </View>
            ))}
            {onLegendPress && <AppIcon name="information-circle-outline" size={14} color="#64748B" />}
          </TouchableOpacity>
        )}
        {onClose && (
          <TouchableOpacity style={styles.close} onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
            <AppIcon name="close" size={18} color="#334155" />
          </TouchableOpacity>
        )}
      </View>
      <FlatList
        horizontal
        data={items}
        keyExtractor={(item) => item.parking.id}
        renderItem={({ item }) => <Card item={item} goLabel={goLabel} onSelect={onSelect} onGo={onGo} />}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: { position: 'absolute', left: 0, right: 0, height: NEARBY_LIST_HEIGHT, zIndex: 60 },
  headerRow: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    marginHorizontal: SCREEN_GUTTER, marginBottom: 6,
  },
  heading: {
    flexShrink: 1,
    fontSize: 12, fontWeight: '800', color: '#0F172A',
    backgroundColor: 'rgba(255,255,255,0.92)', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3, overflow: 'hidden',
  },
  legend: {
    marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 7,
    backgroundColor: 'rgba(255,255,255,0.92)', borderRadius: 8, paddingHorizontal: 7, paddingVertical: 3,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  legendText: { fontSize: 11, fontWeight: '700', color: '#334155' },
  close: {
    width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.95)',
    alignItems: 'center', justifyContent: 'center',
  },
  listContent: { paddingHorizontal: SCREEN_GUTTER, gap: CONTROL_GAP },
  card: {
    width: 236, backgroundColor: '#FFFFFF', borderRadius: 16,
    paddingHorizontal: 12, paddingVertical: 10, gap: 8,
    shadowColor: '#0F172A', shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.16, shadowRadius: 8, elevation: 6,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  badge: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  badgeGlyph: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  textCol: { flex: 1 },
  name: { fontSize: 14, fontWeight: '800', color: '#0F172A' },
  meta: { fontSize: 12, fontWeight: '600', color: '#64748B', marginTop: 1 },
  status: { fontSize: 12, fontWeight: '800' },
  verdict: { fontSize: 12, color: '#334155', marginTop: 1 },
  goButton: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: '#007AFF', borderRadius: SMALL_BUTTON_RADIUS, paddingHorizontal: 12, height: SMALL_BUTTON_HEIGHT,
  },
  goText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  pill: {
    position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: 'rgba(255,255,255,0.95)', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8,
    elevation: 5, zIndex: 60,
  },
  pillText: { fontSize: 13, fontWeight: '600', color: '#334155' },
});
