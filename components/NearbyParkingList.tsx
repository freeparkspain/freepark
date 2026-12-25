import React, { memo } from 'react';
import { ActivityIndicator, FlatList, LayoutChangeEvent, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { OsmParking } from '../types/parking';
import type { NearbyParkingItem } from '../utils/nearbyParkings';
import { ParkingTone, TONE_STYLES } from '../constants/feeTheme';
import { NEARBY_LIST_HEIGHT } from '../constants/mapUx';
import {
  CONTROL_GAP, MAX_FONT_SCALE_BODY, SCREEN_GUTTER, SMALL_BUTTON_HEIGHT, SMALL_BUTTON_RADIUS,
} from '../constants/ui';
import { formatDistance } from '../navigation/format';
import { TextKey, t } from '../i18n';
import { AppIcon } from './AppIcon';
import { ButtonLabel } from './ButtonLabel';

export type { NearbyParkingItem } from '../utils/nearbyParkings';

interface NearbyParkingListProps {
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
  /** Reports the list's real height (it grows with the system font size). */
  onHeightChange?: (height: number) => void;
  /** Shown instead of nothing when there is no parking to list. */
  emptyText?: string;
}

// The cards stay compact while driving, so their text may grow less with
// Dynamic Type than elsewhere.
const CARD_MAX_FONT_SCALE = 1.15;
// Narrower screens show the legend as dots only (+ info icon), no words.
const LEGEND_WORDS_MIN_WIDTH = 400;
const CLOSE_HIT_SLOP = 10;
const LEGEND_HIT_SLOP = 12;

// Mini legend words (free + unverified free share the green family).
const LEGEND_WORDS: Record<ParkingTone, TextKey> = {
  free: 'Free',
  likely: 'Free',
  conditional: 'At times',
  paid: 'Paid',
  unknown: 'Fee unknown',
  review: 'Disputed',
  customers: 'Customers only',
};

// ─── NearbyParkingList ────────────────────────────────────────────────────────
// "Parking near me" while driving (on demand, from the "P Parking" button): the
// closest parkings (free ones first), each one tap away from a look on the map
// ("card") or from driving there ("Drive").

interface CardProps {
  item:     NearbyParkingItem;
  goLabel:  string;
  onSelect: (parking: OsmParking) => void;
  onGo:     (parking: OsmParking) => void;
}

const Card = memo(({ item, goLabel, onSelect, onGo }: CardProps) => {
  const tone = TONE_STYLES[item.tone];
  return (
    <TouchableOpacity
      style={styles.card}
      activeOpacity={0.85}
      onPress={() => onSelect(item.parking)}
      accessibilityRole="button"
      accessibilityLabel={t('{details}. Show on map', {
        details: [item.name, formatDistance(item.distanceMeters), t(tone.label), item.verdict].join(', '),
      })}
    >
      <View style={styles.row}>
        <View style={[styles.badge, { backgroundColor: tone.accent }]}>
          <Text style={styles.badgeGlyph} allowFontScaling={false}>{tone.glyph}</Text>
        </View>
        <View style={styles.textCol}>
          <Text style={styles.name} numberOfLines={1} maxFontSizeMultiplier={CARD_MAX_FONT_SCALE}>{item.name}</Text>
          <ButtonLabel style={styles.meta} fit>
            {/* A parking without a name is called by its type: don't say it twice. */}
            {formatDistance(item.distanceMeters)}{item.kindLabel === item.name ? '' : ` · ${item.kindLabel}`}
          </ButtonLabel>
        </View>
      </View>
      <View style={styles.row}>
        <View style={styles.textCol}>
          {/* Two lines: cutting it could hide "not verified". */}
          <Text style={[styles.status, { color: tone.badgeText }]} numberOfLines={2} maxFontSizeMultiplier={CARD_MAX_FONT_SCALE}>
            {t(tone.label)}
          </Text>
          <Text style={styles.verdict} numberOfLines={2} maxFontSizeMultiplier={CARD_MAX_FONT_SCALE}>{item.verdict}</Text>
        </View>
        <TouchableOpacity
          style={styles.goButton}
          onPress={() => onGo(item.parking)}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={`${goLabel}: ${item.name}`}
        >
          <AppIcon name="navigate" size={15} color="#FFFFFF" />
          <ButtonLabel style={styles.goText}>{goLabel}</ButtonLabel>
        </TouchableOpacity>
      </View>
    </TouchableOpacity>
  );
});
Card.displayName = 'NearbyParkingCard';

export const NearbyParkingList: React.FC<NearbyParkingListProps> = ({
  items, title, loading, bottom, onSelect, onGo, goLabel = t('Drive'), legend, onLegendPress, onClose, onHeightChange, emptyText,
}) => {
  const { width: windowWidth } = useWindowDimensions();
  const showLegendWords = windowWidth >= LEGEND_WORDS_MIN_WIDTH;
  if (items.length === 0) {
    if (!loading && !emptyText) return null;
    return (
      <View
        style={[styles.pill, { bottom, maxWidth: windowWidth - 2 * SCREEN_GUTTER }]}
        pointerEvents={onClose ? 'box-none' : 'none'}
      >
        {loading && <ActivityIndicator size="small" color="#0A67D8" />}
        <Text style={styles.pillText} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
          {loading ? t('Loading parkings…') : emptyText}
        </Text>
        {onClose && (
          <TouchableOpacity onPress={onClose} hitSlop={CLOSE_HIT_SLOP} accessibilityRole="button" accessibilityLabel={t('Close')}>
            <AppIcon name="close" size={18} color="#64748B" />
          </TouchableOpacity>
        )}
      </View>
    );
  }
  return (
    <View
      style={[styles.container, { bottom }]}
      pointerEvents="box-none"
      onLayout={onHeightChange ? (event: LayoutChangeEvent) => onHeightChange(event.nativeEvent.layout.height) : undefined}
    >
      <View style={styles.headerRow} pointerEvents="box-none">
        <Text style={styles.heading} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
          {title} · {items.length}
          {loading ? `  · ${t('updating…')}` : ''}
        </Text>
        {legend && legend.length > 0 && (
          <TouchableOpacity
            style={styles.legend}
            onPress={onLegendPress}
            disabled={!onLegendPress}
            hitSlop={LEGEND_HIT_SLOP}
            accessibilityRole="button"
            accessibilityLabel={t('What the colours mean')}
          >
            {legend.map((tone) => (
              <View key={tone} style={styles.legendItem}>
                <View style={[styles.legendDot, { backgroundColor: TONE_STYLES[tone].accent }]} />
                {showLegendWords && <ButtonLabel style={styles.legendText}>{t(LEGEND_WORDS[tone])}</ButtonLabel>}
              </View>
            ))}
            {onLegendPress && <AppIcon name="information-circle-outline" size={14} color="#64748B" />}
          </TouchableOpacity>
        )}
        {onClose && (
          <TouchableOpacity
            style={styles.close}
            onPress={onClose}
            hitSlop={CLOSE_HIT_SLOP}
            accessibilityRole="button"
            accessibilityLabel={t('Close')}
          >
            <AppIcon name="close" size={18} color="#334155" />
          </TouchableOpacity>
        )}
      </View>
      <FlatList
        horizontal
        style={styles.list}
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
  container: { position: 'absolute', left: 0, right: 0, minHeight: NEARBY_LIST_HEIGHT, zIndex: 60 },
  headerRow: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    marginHorizontal: SCREEN_GUTTER, marginBottom: 6,
  },
  heading: {
    flexShrink: 1, minWidth: 0,
    fontSize: 12, fontWeight: '800', color: '#0F172A',
    backgroundColor: 'rgba(255,255,255,0.92)', borderRadius: 8, paddingHorizontal: 8, paddingVertical: 3, overflow: 'hidden',
  },
  legend: {
    flexShrink: 0, marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 7,
    backgroundColor: 'rgba(255,255,255,0.92)', borderRadius: 8, paddingHorizontal: 7, paddingVertical: 3,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  legendText: { fontSize: 11, fontWeight: '700', color: '#334155' },
  close: {
    width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(255,255,255,0.95)',
    alignItems: 'center', justifyContent: 'center',
  },
  list: { flexGrow: 0 },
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
    backgroundColor: '#007AFF', borderRadius: SMALL_BUTTON_RADIUS, paddingHorizontal: 12, minHeight: SMALL_BUTTON_HEIGHT,
  },
  goText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  pill: {
    position: 'absolute', alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: 'rgba(255,255,255,0.95)', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8,
    elevation: 5, zIndex: 60,
  },
  pillText: { flexShrink: 1, fontSize: 13, fontWeight: '600', color: '#334155' },
});
