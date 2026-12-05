import React, { useEffect } from 'react';
import { LayoutChangeEvent, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { ParkingTone, TONE_STYLES } from '../constants/feeTheme';
import { formatDistanceEn } from '../navigation/format';
import {
  ACTION_BUTTON_FONT_SIZE, ACTION_BUTTON_HEIGHT, ACTION_BUTTON_ICON_SIZE, ACTION_BUTTON_RADIUS, SCREEN_GUTTER,
} from '../constants/ui';
import { AppIcon } from './AppIcon';

interface Props {
  name:              string;
  kindLabel:         string;
  tone:              ParkingTone;
  /** "Free now", "Fee not known — check the signs"… */
  verdict:           string;
  distanceFromCar:   number | null;
  walkToDestination: number | null;
  /** The trip already goes to this parking. */
  isTarget:          boolean;
  bottom:            number;
  onDrive:           () => void;
  onClose:           () => void;
  /** Reports the card's height (the map keeps the car above it). */
  onHeightChange?:   (height: number) => void;
}

// ─── ParkingFocusCard ─────────────────────────────────────────────────────────
// While driving, tapping a parking (on the map or in "Parking near you") moves
// the camera to it — like tapping a place in Google Maps during navigation —
// and shows this card: what it is, how far, and one big "Drive here".
export const ParkingFocusCard: React.FC<Props> = ({
  name, kindLabel, tone, verdict, distanceFromCar, walkToDestination, isTarget, bottom, onDrive, onClose,
  onHeightChange,
}) => {
  useEffect(() => () => onHeightChange?.(0), [onHeightChange]);
  const style = TONE_STYLES[tone];
  const facts = [
    distanceFromCar !== null ? `${formatDistanceEn(distanceFromCar)} from you` : null,
    walkToDestination !== null && walkToDestination > 30 ? `${formatDistanceEn(walkToDestination)} walk to destination` : null,
  ].filter(Boolean).join(' · ');
  return (
    <View
      style={[styles.card, { bottom }]}
      onLayout={onHeightChange ? (event: LayoutChangeEvent) => onHeightChange(event.nativeEvent.layout.height) : undefined}
    >
      <View style={styles.header}>
        <View style={[styles.badge, { backgroundColor: style.accent }]}>
          <Text style={styles.badgeGlyph}>{style.glyph}</Text>
        </View>
        <View style={styles.headerText}>
          <Text style={styles.name} numberOfLines={1}>{name}</Text>
          <Text style={styles.kind} numberOfLines={1}>{kindLabel}</Text>
        </View>
        <TouchableOpacity onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close">
          <AppIcon name="close" size={22} color="#64748B" />
        </TouchableOpacity>
      </View>
      <View style={styles.statusRow}>
        <View style={[styles.statusBadge, { backgroundColor: style.badgeBg }]}>
          <Text style={[styles.statusText, { color: style.badgeText }]}>{style.label}</Text>
        </View>
        <Text style={styles.verdict} numberOfLines={1}>{verdict}</Text>
      </View>
      {facts.length > 0 && <Text style={styles.facts} numberOfLines={1}>{facts}</Text>}
      {isTarget ? (
        <Text style={styles.target}>You are already heading here.</Text>
      ) : (
        <TouchableOpacity style={styles.drive} onPress={onDrive} activeOpacity={0.85} accessibilityRole="button">
          <AppIcon name="navigate" size={ACTION_BUTTON_ICON_SIZE} color="#FFFFFF" />
          <Text style={styles.driveText}>Drive here</Text>
        </TouchableOpacity>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    position: 'absolute', left: SCREEN_GUTTER, right: SCREEN_GUTTER, zIndex: 9_999,
    backgroundColor: '#FFFFFF', borderRadius: 18, paddingHorizontal: 16, paddingVertical: 12, gap: 6,
    shadowColor: '#0F172A', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.18, shadowRadius: 10, elevation: 11,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  badge: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  badgeGlyph: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  headerText: { flex: 1 },
  name: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  kind: { fontSize: 12, fontWeight: '600', color: '#64748B', marginTop: 1 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statusBadge: { borderRadius: 8, paddingVertical: 3, paddingHorizontal: 8 },
  statusText: { fontSize: 12, fontWeight: '800' },
  verdict: { flex: 1, fontSize: 13, fontWeight: '600', color: '#1F2937' },
  facts: { fontSize: 12, color: '#475569' },
  target: { fontSize: 13, fontWeight: '700', color: '#0A67D8', paddingVertical: 6 },
  drive: {
    height: ACTION_BUTTON_HEIGHT, borderRadius: ACTION_BUTTON_RADIUS, backgroundColor: '#007AFF',
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 4,
  },
  driveText: { color: '#FFFFFF', fontSize: ACTION_BUTTON_FONT_SIZE, fontWeight: '800' },
});
