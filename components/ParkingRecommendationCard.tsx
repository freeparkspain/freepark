import React, { useEffect } from 'react';
import { ActivityIndicator, LayoutChangeEvent, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { TONE_STYLES, toneForStatus } from '../constants/feeTheme';
import { formatDistanceEn } from '../navigation/format';
import { TripParkingView, RecommendationTier } from '../hooks/useTripParking';
import { AppIcon, AppIconName } from './AppIcon';
import {
  ACTION_BUTTON_FONT_SIZE, ACTION_BUTTON_HEIGHT, ACTION_BUTTON_ICON_SIZE, ACTION_BUTTON_RADIUS, SCREEN_GUTTER,
} from '../constants/ui';

interface Props {
  trip:   TripParkingView;
  bottom: number;
  /** Save the car's position after arriving ("where did I park?"). */
  onRememberCar?: () => void;
  /** The car's position for this stop is already saved. */
  carSaved?:      boolean;
  /** Reports the card's height (the map keeps the car and buttons above it). */
  onHeightChange?: (height: number) => void;
}

// ─── Trip assistant card ──────────────────────────────────────────────────────
// Above the trip bar during a trip. While DRIVING it stays out of the way: a
// one-line pill when there is nothing to decide (waiting / searching / none),
// a compact card with ONE primary button when there is (a recommendation, the
// parking you are heading to). The full card (alternatives, "remember where I
// parked") comes after arrival, when the car has stopped. Real-time space
// availability is never claimed: it names a parking AREA and how reliable its
// fee information is.

const TIER_LABEL: Record<RecommendationTier, { text: string; icon: AppIconName; color: string }> = {
  verified_free:   { text: 'Free · verified', icon: 'shield-checkmark', color: TONE_STYLES.free.deep },
  unverified_free: { text: 'Free · not verified — check the signs', icon: 'alert-circle-outline', color: TONE_STYLES.likely.deep },
  paid_fallback:   { text: 'Paid — no free option found', icon: 'cash-outline', color: '#C2410C' },
  requested:       { text: 'Matches your filter', icon: 'funnel-outline', color: '#475569' },
};

interface ButtonProps {
  label:     string;
  onPress:   () => void;
  icon?:     AppIconName;
  kind?:     'primary' | 'secondary';
}

const Button: React.FC<ButtonProps> = ({ label, onPress, icon, kind = 'secondary' }) => (
  <TouchableOpacity
    style={[styles.button, kind === 'primary' ? styles.primary : styles.secondary]}
    onPress={onPress}
    accessibilityRole="button"
    accessibilityLabel={label}
  >
    {icon && <AppIcon name={icon} size={ACTION_BUTTON_ICON_SIZE} color={kind === 'primary' ? '#FFFFFF' : '#0F172A'} />}
    <Text style={kind === 'primary' ? styles.primaryText : styles.secondaryText} numberOfLines={1}>{label}</Text>
  </TouchableOpacity>
);

/** One-tap alternatives ("didn't find a space there?"). */
const OtherParkings: React.FC<{ trip: TripParkingView }> = ({ trip }) => {
  if (trip.options.length === 0) return null;
  return (
    <View style={styles.optionsBlock}>
      <Text style={styles.optionsLabel}>Other parkings nearby</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.optionsRow}>
        {trip.options.map(({ candidate }) => {
          const tone = TONE_STYLES[toneForStatus(candidate.status)];
          return (
            <TouchableOpacity
              key={candidate.id}
              style={styles.option}
              onPress={() => { void trip.chooseParking(candidate); }}
              accessibilityRole="button"
              accessibilityLabel={`Drive to ${candidate.name}`}
            >
              <View style={[styles.optionDot, { backgroundColor: tone.accent }]} />
              <Text style={styles.optionText} numberOfLines={1}>
                {candidate.name} · {formatDistanceEn(candidate.walkMetersToDestination)} walk
              </Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );
};

/** After arriving: remember where the car is. */
const RememberCar: React.FC<{ onPress?: () => void; saved?: boolean }> = ({ onPress, saved }) => {
  if (!onPress) return null;
  return (
    <TouchableOpacity
      style={styles.rememberRow}
      onPress={onPress}
      disabled={saved}
      accessibilityRole="button"
      accessibilityLabel={saved ? 'Car location saved' : 'Remember where I parked'}
    >
      <AppIcon name={saved ? 'checkmark-circle' : 'car-outline'} size={18} color={saved ? TONE_STYLES.free.deep : '#0A67D8'} />
      <Text style={[styles.rememberText, saved && { color: TONE_STYLES.free.deep }]}>
        {saved ? 'Car location saved — find it later on the map' : 'Remember where I parked'}
      </Text>
    </TouchableOpacity>
  );
};

export const ParkingRecommendationCard: React.FC<Props> = ({
  trip, bottom, onRememberCar, carSaved, onHeightChange,
}) => {
  // Nothing drawn (or unmounted) → no height to keep clear.
  const drawn = trip.status !== 'off'
    && (trip.status !== 'ready' || (trip.recommendation !== null && trip.tier !== null))
    && (trip.status !== 'to_parking' || trip.targetParking !== null)
    && (trip.status !== 'arrived_parking' || trip.targetParking !== null);
  useEffect(() => {
    if (!drawn) onHeightChange?.(0);
  }, [drawn, onHeightChange]);
  useEffect(() => () => onHeightChange?.(0), [onHeightChange]);
  if (trip.status === 'off') return null;
  const run = (action: () => Promise<void> | void) => () => { void action(); };
  const onLayout = onHeightChange
    ? (event: LayoutChangeEvent) => onHeightChange(event.nativeEvent.layout.height)
    : undefined;

  // ── driving, search not started yet: one quiet line ──────────────────────
  if (trip.status === 'waiting') {
    return (
      <View style={[styles.pill, { bottom }]} onLayout={onLayout} accessibilityLiveRegion="polite">
        <AppIcon name="car-outline" size={18} color="#0A67D8" />
        <Text style={styles.pillText} numberOfLines={1}>
          {trip.searchStartsInMeters
            ? `Parking assistant · starts in ${formatDistanceEn(trip.searchStartsInMeters)}`
            : 'Parking assistant on'}
        </Text>
      </View>
    );
  }

  // ── first search running ──────────────────────────────────────────────────
  if (trip.status === 'searching') {
    return (
      <View style={[styles.pill, { bottom }]} onLayout={onLayout} accessibilityLiveRegion="polite">
        <ActivityIndicator size="small" color="#0A67D8" />
        <Text style={styles.pillText} numberOfLines={1}>Looking for parking near your destination…</Text>
      </View>
    );
  }

  // ── nothing suitable: one line + retry ────────────────────────────────────
  if (trip.status === 'none') {
    return (
      <View style={[styles.pill, { bottom }]} onLayout={onLayout} accessibilityLiveRegion="polite">
        <AppIcon name="information-circle-outline" size={18} color="#B45309" />
        <Text style={styles.pillText} numberOfLines={1}>
          {trip.error ? 'Parking data unavailable right now' : 'No free parking known near your destination'}
        </Text>
        <TouchableOpacity onPress={trip.searchNow} hitSlop={10} accessibilityRole="button" accessibilityLabel="Search again">
          <Text style={styles.pillAction}>Retry</Text>
        </TouchableOpacity>
      </View>
    );
  }

  // ── driving to a chosen parking: compact ──────────────────────────────────
  if (trip.status === 'to_parking' && trip.targetParking) {
    const walk = trip.targetWalkMeters;
    return (
      <View style={[styles.card, { bottom }]} onLayout={onLayout}>
        <Text style={styles.title} numberOfLines={1}>To {trip.targetParking.name}</Text>
        <Text style={styles.subtitle} numberOfLines={1}>
          {walk && !trip.destinationIsParking
            ? `${formatDistanceEn(walk)} walk to ${trip.destinationLabel}`
            : 'Check the signs when you arrive'}
        </Text>
        {trip.error && <Text style={styles.warning} numberOfLines={1}>{trip.error}</Text>}
        <View style={styles.actions}>
          <Button label="Next parking" icon="play-skip-forward" onPress={run(trip.nextParking)} kind="primary" />
          {!trip.destinationIsParking && (
            <Button label="Back to destination" icon="flag" onPress={run(trip.backToDestination)} />
          )}
        </View>
      </View>
    );
  }

  // ── arrived ───────────────────────────────────────────────────────────────
  if (trip.status === 'arrived_parking' && trip.targetParking) {
    const walk = trip.targetWalkMeters;
    return (
      <View style={[styles.card, { bottom }]} onLayout={onLayout} accessibilityLiveRegion="polite">
        <Text style={styles.title} numberOfLines={1}>You’ve arrived at {trip.targetParking.name}</Text>
        <Text style={styles.body} numberOfLines={2}>
          {walk ? `${formatDistanceEn(walk)} walk to ${trip.destinationLabel}. ` : ''}Check the signs before you leave the car.
        </Text>
        <OtherParkings trip={trip} />
        <RememberCar onPress={onRememberCar} saved={carSaved} />
        <View style={styles.actions}>
          <Button label="End trip" icon="checkmark" onPress={trip.endTrip} kind="primary" />
          <Button label="Full? Next parking" icon="play-skip-forward" onPress={run(trip.nextParking)} />
        </View>
      </View>
    );
  }

  if (trip.status === 'arrived_destination') {
    const ranked = trip.recommendation;
    return (
      <View style={[styles.card, { bottom }]} onLayout={onLayout} accessibilityLiveRegion="polite">
        <Text style={styles.title} numberOfLines={1}>You’ve arrived at {trip.destinationLabel}</Text>
        {ranked ? (
          <>
            <Text style={styles.body} numberOfLines={2}>
              Parking nearby: {ranked.candidate.name} · {formatDistanceEn(ranked.candidate.walkMetersToDestination)} walk
            </Text>
            {trip.tier && <TierLine tier={trip.tier} />}
          </>
        ) : trip.refreshing ? (
          <View style={styles.statusRow}>
            <ActivityIndicator size="small" color="#0A67D8" />
            <Text style={styles.statusText}>Looking for parking nearby…</Text>
          </View>
        ) : (
          <Text style={styles.body} numberOfLines={3}>
            {trip.error ?? trip.notice ?? 'No parking with known free rules was found right here.'}
          </Text>
        )}
        <OtherParkings trip={trip} />
        <RememberCar onPress={onRememberCar} saved={carSaved} />
        <View style={styles.actions}>
          {ranked ? (
            <>
              <Button label="Drive to this parking" icon="navigate" onPress={run(trip.goToRecommended)} kind="primary" />
              <Button label="End trip" onPress={trip.endTrip} />
            </>
          ) : (
            <>
              <Button label="End trip" icon="checkmark" onPress={trip.endTrip} kind="primary" />
              {!trip.refreshing && <Button label="Search again" icon="refresh" onPress={trip.searchNow} />}
            </>
          )}
        </View>
      </View>
    );
  }

  // ── a recommendation is ready ─────────────────────────────────────────────
  const ranked = trip.recommendation;
  if (!ranked || !trip.tier) return null;
  const { candidate } = ranked;
  const tone = TONE_STYLES[toneForStatus(candidate.status)];

  return (
    <View style={[styles.card, { bottom }]} onLayout={onLayout} accessibilityLiveRegion="polite">
      <View style={styles.headerRow}>
        <View style={[styles.badge, { backgroundColor: tone.accent }]}>
          <Text style={styles.badgeGlyph}>{tone.glyph}</Text>
        </View>
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={1}>{candidate.name}</Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            ≈ {Math.max(1, Math.round(ranked.driveSeconds / 60))} min drive · {formatDistanceEn(candidate.walkMetersToDestination)} walk
          </Text>
        </View>
      </View>
      <TierLine tier={trip.tier} confidence={candidate.confidence} />
      {/* One short "why" line at most — this is read while driving. */}
      {whyLines(trip).slice(0, 1).map((line) => (
        <Text key={line} style={styles.why} numberOfLines={1}>{line}</Text>
      ))}
      <View style={styles.actions}>
        <Button label="Drive to this parking" icon="navigate" onPress={run(trip.goToRecommended)} kind="primary" />
        <Button
          label={trip.alternatives > 0 ? `Next (${trip.alternatives})` : 'Skip'}
          icon="play-skip-forward"
          onPress={run(trip.nextParking)}
        />
      </View>
    </View>
  );
};

/**
 * Explanation lines under the title: the honest caveat for unverified / paid
 * options first, then detour and rule details (drive/walk is already shown).
 */
function whyLines(trip: TripParkingView): string[] {
  const [tierSentence, , ...details] = trip.why;
  const lines = trip.tier !== 'verified_free' && tierSentence ? [tierSentence, ...details] : details;
  return lines.slice(0, 2);
}

const TierLine: React.FC<{ tier: RecommendationTier; confidence?: number }> = ({ tier, confidence }) => {
  const label = TIER_LABEL[tier];
  return (
    <View style={styles.tierRow}>
      <AppIcon name={label.icon} size={14} color={label.color} />
      <Text style={[styles.tierText, { color: label.color }]} numberOfLines={1}>
        {label.text}{confidence !== undefined ? ` · data confidence ${Math.round(confidence * 100)}%` : ''}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    position: 'absolute', left: SCREEN_GUTTER, right: SCREEN_GUTTER,
    backgroundColor: '#FFFFFF', borderRadius: 18,
    paddingHorizontal: 16, paddingVertical: 12,
    zIndex: 9_999,
    shadowColor: '#0F172A', shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.18, shadowRadius: 10, elevation: 11,
  },
  // One-line status while driving: small, left-aligned, never in the way.
  pill: {
    position: 'absolute', left: SCREEN_GUTTER, maxWidth: '78%',
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: '#FFFFFF', borderRadius: 18, paddingHorizontal: 12, height: 36,
    zIndex: 9_999,
    shadowColor: '#0F172A', shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.16, shadowRadius: 6, elevation: 8,
  },
  pillText: { flexShrink: 1, fontSize: 13, fontWeight: '700', color: '#0F172A' },
  pillAction: { fontSize: 13, fontWeight: '800', color: '#0A67D8' },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statusText: { flex: 1, fontSize: 14, fontWeight: '600', color: '#0F172A' },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headerText: { flex: 1 },
  badge: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  badgeGlyph: { color: '#FFFFFF', fontSize: 15, fontWeight: '800' },
  title: { fontSize: 16, fontWeight: '800', color: '#0F172A' },
  subtitle: { fontSize: 13, fontWeight: '600', color: '#475569', marginTop: 1 },
  body: { fontSize: 13, color: '#334155', marginTop: 3 },
  tierRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 6 },
  tierText: { flex: 1, fontSize: 12, fontWeight: '700' },
  why: { fontSize: 12, color: '#475569', marginTop: 2 },
  warning: { fontSize: 12, fontWeight: '600', color: '#B45309', marginTop: 4 },
  notice: { fontSize: 11, color: '#92400E', marginTop: 4 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 10 },
  optionsBlock: { marginTop: 8 },
  rememberRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, minHeight: 36 },
  rememberText: { flex: 1, fontSize: 14, fontWeight: '700', color: '#0A67D8' },
  optionsLabel: { fontSize: 11, fontWeight: '800', color: '#64748B', marginBottom: 4 },
  optionsRow: { gap: 8 },
  option: {
    flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 220,
    backgroundColor: '#F1F5F9', borderRadius: 12, paddingHorizontal: 10, minHeight: 40,
  },
  optionDot: { width: 10, height: 10, borderRadius: 5 },
  optionText: { flexShrink: 1, fontSize: 13, fontWeight: '700', color: '#0F172A' },
  // ≥ 48 pt targets: usable at a glance, at a stop.
  button: {
    flex: 1, minHeight: ACTION_BUTTON_HEIGHT, borderRadius: ACTION_BUTTON_RADIUS, paddingHorizontal: 8,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
  },
  primary: { backgroundColor: '#007AFF' },
  primaryText: { color: '#FFFFFF', fontSize: ACTION_BUTTON_FONT_SIZE, fontWeight: '800' },
  secondary: { backgroundColor: '#F1F5F9' },
  secondaryText: { color: '#0F172A', fontSize: ACTION_BUTTON_FONT_SIZE, fontWeight: '700' },
});
