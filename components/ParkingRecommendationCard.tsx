import React, { useEffect } from 'react';
import { ActivityIndicator, LayoutChangeEvent, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { TONE_STYLES, toneForStatus } from '../constants/feeTheme';
import { formatDistance } from '../navigation/format';
import { TripParkingView, RecommendationTier } from '../hooks/useTripParking';
import { useOverlayFrame } from '../hooks/useOverlayFrame';
import { TextKey, t } from '../i18n';
import { AppIcon, AppIconName } from './AppIcon';
import { ButtonLabel } from './ButtonLabel';
import { requestedTierText } from '../utils/tierLabel';
import { FeeStatus } from '../shared/parking/model';
import {
  ACTION_BUTTON_FONT_SIZE, ACTION_BUTTON_HEIGHT, ACTION_BUTTON_ICON_SIZE, ACTION_BUTTON_RADIUS,
  MAX_FONT_SCALE_BODY, MIN_TAP_TARGET,
} from '../constants/ui';

interface ParkingRecommendationCardProps {
  trip:   TripParkingView;
  bottom: number;
  /** Save the car's position after arriving ("where did I park?"). */
  onRememberCar?: () => void;
  /** Suggestions off: open the list of parkings around the car (on demand). */
  onShowNearby?:  () => void;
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

const TIER_LABEL: Record<RecommendationTier, { text: TextKey; icon: AppIconName; color: string }> = {
  verified_free:   { text: 'Free · verified', icon: 'shield-checkmark', color: TONE_STYLES.free.deep },
  unverified_free: { text: 'Free · not verified — check the signs', icon: 'alert-circle-outline', color: TONE_STYLES.likely.deep },
  paid_fallback:   { text: 'Paid — no free option found', icon: 'cash-outline', color: '#C2410C' },
  requested:       { text: 'Matches your filter', icon: 'funnel-outline', color: '#475569' },
};

// Side by side, the main action gets twice the width of the other one.
const PRIMARY_FLEX = 2;
const SECONDARY_FLEX = 1;

interface ButtonProps {
  label:     string;
  onPress:   () => void;
  icon?:     AppIconName;
  kind?:     'primary' | 'secondary';
  /** Share of the row (default: 2 for primary, 1 for secondary). */
  flex?:     number;
}

const Button: React.FC<ButtonProps> = ({ label, onPress, icon, kind = 'secondary', flex }) => (
  <TouchableOpacity
    style={[
      styles.button,
      kind === 'primary' ? styles.primary : styles.secondary,
      { flex: flex ?? (kind === 'primary' ? PRIMARY_FLEX : SECONDARY_FLEX) },
    ]}
    onPress={onPress}
    accessibilityRole="button"
    accessibilityLabel={label}
  >
    {icon && <AppIcon name={icon} size={ACTION_BUTTON_ICON_SIZE} color={kind === 'primary' ? '#FFFFFF' : '#0F172A'} />}
    <ButtonLabel style={kind === 'primary' ? styles.primaryText : styles.secondaryText} fit>{label}</ButtonLabel>
  </TouchableOpacity>
);

/** One-tap alternatives ("didn't find a space there?"). */
interface OtherParkingsProps {
  trip: TripParkingView;
}

const OtherParkings: React.FC<OtherParkingsProps> = ({ trip }) => {
  if (trip.options.length === 0) return null;
  return (
    <View style={styles.optionsBlock}>
      <Text style={styles.optionsLabel} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{t('Other parkings nearby')}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.optionsRow}>
        {trip.options.map(({ candidate }) => {
          const tone = TONE_STYLES[toneForStatus(candidate.status)];
          return (
            <TouchableOpacity
              key={candidate.id}
              style={styles.option}
              onPress={() => { void trip.chooseParking(candidate); }}
              accessibilityRole="button"
              accessibilityLabel={t('Drive to {place}', { place: candidate.name })}
            >
              <View style={[styles.optionDot, { backgroundColor: tone.accent }]} />
              <ButtonLabel style={styles.optionText}>
                {candidate.name} · {t('{distance} walk', { distance: formatDistance(candidate.walkMetersToDestination) })}
              </ButtonLabel>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );
};

/** After arriving: remember where the car is. */
interface RememberCarProps {
  onPress?: () => void;
  saved?:   boolean;
}

const RememberCar: React.FC<RememberCarProps> = ({ onPress, saved }) => {
  if (!onPress) return null;
  return (
    <TouchableOpacity
      style={styles.rememberRow}
      onPress={onPress}
      disabled={saved}
      accessibilityRole="button"
      accessibilityLabel={t(saved ? 'Car location saved' : 'Remember where I parked')}
    >
      <AppIcon name={saved ? 'checkmark-circle' : 'car-outline'} size={18} color={saved ? TONE_STYLES.free.deep : '#0A67D8'} />
      <Text
        style={[styles.rememberText, saved && { color: TONE_STYLES.free.deep }]}
        numberOfLines={2}
        maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}
      >
        {t(saved ? 'Car location saved — find it later on the map' : 'Remember where I parked')}
      </Text>
    </TouchableOpacity>
  );
};

export const ParkingRecommendationCard: React.FC<ParkingRecommendationCardProps> = ({
  trip, bottom, onRememberCar, onShowNearby, carSaved, onHeightChange,
}) => {
  const frame = useOverlayFrame();
  // Nothing drawn (or unmounted) → no height to keep clear.
  // A trip straight to a parking needs no card on the way (suggestions off).
  const quiet = !trip.suggestions && trip.error === null
    && (trip.status === 'driving' || (trip.status === 'to_parking' && trip.destinationIsParking));
  const drawn = trip.status !== 'off' && !quiet
    && (trip.status !== 'ready' || (trip.recommendation !== null && trip.tier !== null))
    && (trip.status !== 'to_parking' || trip.targetParking !== null)
    && (trip.status !== 'arrived_parking' || trip.targetParking !== null);
  useEffect(() => {
    if (!drawn) onHeightChange?.(0);
  }, [drawn, onHeightChange]);
  useEffect(() => () => onHeightChange?.(0), [onHeightChange]);
  if (trip.status === 'off' || quiet) return null;
  const run = (action: () => Promise<void> | void) => () => { void action(); };
  const onLayout = onHeightChange
    ? (event: LayoutChangeEvent) => onHeightChange(event.nativeEvent.layout.height)
    : undefined;

  // ── suggestions off: only a failed re-route is worth a line ──────────────
  if (trip.status === 'driving') {
    return (
      <View style={[styles.pill, { left: frame.left, bottom }]} onLayout={onLayout} accessibilityLiveRegion="polite">
        <AppIcon name="information-circle-outline" size={18} color="#B45309" />
        <Text style={styles.pillText} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{trip.error}</Text>
      </View>
    );
  }

  // ── driving, search not started yet: one quiet line ──────────────────────
  if (trip.status === 'waiting') {
    return (
      <View style={[styles.pill, { left: frame.left, bottom }]} onLayout={onLayout} accessibilityLiveRegion="polite">
        <AppIcon name="car-outline" size={18} color="#0A67D8" />
        <Text style={styles.pillText} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
          {trip.searchStartsInMeters
            ? t('Parking assistant · starts in {distance}', { distance: formatDistance(trip.searchStartsInMeters) })
            : t('Parking assistant on')}
        </Text>
      </View>
    );
  }

  // ── first search running ──────────────────────────────────────────────────
  if (trip.status === 'searching') {
    return (
      <View style={[styles.pill, { left: frame.left, bottom }]} onLayout={onLayout} accessibilityLiveRegion="polite">
        <ActivityIndicator size="small" color="#0A67D8" />
        <Text style={styles.pillText} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
          {t('Looking for parking nearby…')}
        </Text>
      </View>
    );
  }

  // ── nothing suitable: one line + retry ────────────────────────────────────
  if (trip.status === 'none') {
    return (
      <View style={[styles.pill, { left: frame.left, bottom }]} onLayout={onLayout} accessibilityLiveRegion="polite">
        <AppIcon name="information-circle-outline" size={18} color="#B45309" />
        <Text style={styles.pillText} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
          {t(trip.error ? 'Parking data unavailable right now' : 'No free parking found nearby')}
        </Text>
        <TouchableOpacity onPress={trip.searchNow} hitSlop={10} accessibilityRole="button" accessibilityLabel={t('Search again')}>
          <ButtonLabel style={styles.pillAction}>{t('Retry')}</ButtonLabel>
        </TouchableOpacity>
      </View>
    );
  }

  // ── driving to a chosen parking: compact ──────────────────────────────────
  if (trip.status === 'to_parking' && trip.targetParking) {
    const walk = trip.targetWalkMeters;
    return (
      <View style={[styles.card, frame, { bottom }]} onLayout={onLayout}>
        <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
          {t('To {place}', { place: trip.targetParking.name })}
        </Text>
        <Text style={styles.subtitle} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
          {walk && !trip.destinationIsParking
            ? t('{distance} walk to {place}', { distance: formatDistance(walk), place: trip.destinationLabel })
            : t('Check the signs when you arrive')}
        </Text>
        {trip.error && (
          <Text style={styles.warning} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{trip.error}</Text>
        )}
        {(trip.suggestions || !trip.destinationIsParking) && (
          <View style={styles.actions}>
            {/* Two equally long labels: equal widths. */}
            {trip.suggestions && (
              <Button label={t('Next parking')} icon="play-skip-forward" onPress={run(trip.nextParking)} kind="primary" flex={1} />
            )}
            {!trip.destinationIsParking && (
              <Button label={t('Back to destination')} icon="flag" onPress={run(trip.backToDestination)} flex={1} />
            )}
          </View>
        )}
      </View>
    );
  }

  // ── arrived ───────────────────────────────────────────────────────────────
  if (trip.status === 'arrived_parking' && trip.targetParking) {
    const walk = trip.targetWalkMeters;
    return (
      <View style={[styles.card, frame, { bottom }]} onLayout={onLayout} accessibilityLiveRegion="polite">
        <Text style={styles.title} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
          {t('You’ve arrived at {place}', { place: trip.targetParking.name })}
        </Text>
        <Text style={styles.body} numberOfLines={3} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
          {walk
            ? `${t('{distance} walk to {place}', { distance: formatDistance(walk), place: trip.destinationLabel })}. `
            : ''}
          {t('Check the signs before you leave the car.')}
        </Text>
        <OtherParkings trip={trip} />
        <RememberCar onPress={onRememberCar} saved={carSaved} />
        <View style={styles.actions}>
          <Button
            label={t('End trip')} icon="checkmark" onPress={trip.endTrip} kind="primary"
            flex={trip.suggestions ? undefined : 1}
          />
          {trip.suggestions
            ? <Button label={t('Next parking')} icon="play-skip-forward" onPress={run(trip.nextParking)} />
            : onShowNearby && <Button label={t('Other parkings')} onPress={onShowNearby} flex={1} />}
        </View>
      </View>
    );
  }

  if (trip.status === 'arrived_destination' && !trip.suggestions) {
    return (
      <View style={[styles.card, frame, { bottom }]} onLayout={onLayout} accessibilityLiveRegion="polite">
        <Text style={styles.title} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
          {t('You’ve arrived at {place}', { place: trip.destinationLabel })}
        </Text>
        {trip.error && (
          <Text style={styles.warning} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{trip.error}</Text>
        )}
        <RememberCar onPress={onRememberCar} saved={carSaved} />
        <View style={styles.actions}>
          <Button label={t('End trip')} icon="checkmark" onPress={trip.endTrip} kind="primary" flex={1} />
          {onShowNearby && <Button label={t('Show parkings')} onPress={onShowNearby} flex={1} />}
        </View>
      </View>
    );
  }

  if (trip.status === 'arrived_destination') {
    const ranked = trip.recommendation;
    return (
      <View style={[styles.card, frame, { bottom }]} onLayout={onLayout} accessibilityLiveRegion="polite">
        <Text style={styles.title} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
          {t('You’ve arrived at {place}', { place: trip.destinationLabel })}
        </Text>
        {ranked ? (
          <>
            <Text style={styles.body} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
              {t('Parking nearby: {place} · {distance} walk', {
                place: ranked.candidate.name, distance: formatDistance(ranked.candidate.walkMetersToDestination),
              })}
            </Text>
            {trip.tier && <TierLine tier={trip.tier} status={ranked.candidate.status} />}
          </>
        ) : trip.refreshing ? (
          <View style={styles.statusRow}>
            <ActivityIndicator size="small" color="#0A67D8" />
            <Text style={styles.statusText} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
              {t('Looking for parking nearby…')}
            </Text>
          </View>
        ) : (
          <Text style={styles.body} numberOfLines={3} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
            {trip.error ?? trip.notice ?? t('No parking with known free rules was found right here.')}
          </Text>
        )}
        <OtherParkings trip={trip} />
        <RememberCar onPress={onRememberCar} saved={carSaved} />
        <View style={styles.actions}>
          {ranked ? (
            <>
              <Button label={t('Drive here')} icon="navigate" onPress={run(trip.goToRecommended)} kind="primary" />
              <Button label={t('End trip')} onPress={trip.endTrip} />
            </>
          ) : (
            <>
              <Button label={t('End trip')} icon="checkmark" onPress={trip.endTrip} kind="primary" />
              {!trip.refreshing && <Button label={t('Search again')} icon="refresh" onPress={trip.searchNow} />}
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
    <View style={[styles.card, frame, { bottom }]} onLayout={onLayout} accessibilityLiveRegion="polite">
      <View style={styles.headerRow}>
        <View style={[styles.badge, { backgroundColor: tone.accent }]}>
          <Text style={styles.badgeGlyph} allowFontScaling={false}>{tone.glyph}</Text>
        </View>
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{candidate.name}</Text>
          <Text style={styles.subtitle} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
            {t('≈ {minutes} min drive · {distance} walk', {
              minutes: Math.max(1, Math.round(ranked.driveSeconds / 60)),
              distance: formatDistance(candidate.walkMetersToDestination),
            })}
          </Text>
        </View>
      </View>
      {/* Read while driving: the tier only (no confidence percentage). */}
      <TierLine tier={trip.tier} status={candidate.status} />
      {/* One short "why" line at most — this is read while driving. */}
      {whyLines(trip).slice(0, 1).map((line) => (
        <Text key={line} style={styles.why} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{line}</Text>
      ))}
      <View style={styles.actions}>
        <Button label={t('Drive here')} icon="navigate" onPress={run(trip.goToRecommended)} kind="primary" />
        <Button
          label={trip.alternatives > 0 ? t('Next ({count})', { count: trip.alternatives }) : t('Skip')}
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

interface TierLineProps {
  tier:   RecommendationTier;
  /** Fee status of the parking (the `requested` tier names it). */
  status: FeeStatus;
}

// Two lines allowed: "check the signs" must never be cut off.
const TierLine: React.FC<TierLineProps> = ({ tier, status }) => {
  const label = TIER_LABEL[tier];
  const text = tier === 'requested' ? requestedTierText(status) : t(label.text);
  return (
    <View style={styles.tierRow}>
      <AppIcon name={label.icon} size={14} color={label.color} />
      <Text style={[styles.tierText, { color: label.color }]} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
        {text}
      </Text>
    </View>
  );
};

const PILL_MIN_HEIGHT = 36;

const styles = StyleSheet.create({
  card: {
    position: 'absolute',
    backgroundColor: '#FFFFFF', borderRadius: 18,
    paddingHorizontal: 16, paddingVertical: 12,
    zIndex: 9_999,
    shadowColor: '#0F172A', shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.18, shadowRadius: 10, elevation: 11,
  },
  // One-line status while driving: small, left-aligned, never in the way.
  pill: {
    position: 'absolute', maxWidth: '78%',
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: '#FFFFFF', borderRadius: 18, paddingHorizontal: 12, paddingVertical: 6, minHeight: PILL_MIN_HEIGHT,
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
  rememberRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, minHeight: MIN_TAP_TARGET },
  rememberText: { flex: 1, fontSize: 14, fontWeight: '700', color: '#0A67D8' },
  optionsLabel: { fontSize: 11, fontWeight: '800', color: '#64748B', marginBottom: 4 },
  optionsRow: { gap: 8 },
  option: {
    flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 220,
    backgroundColor: '#F1F5F9', borderRadius: 12, paddingHorizontal: 10, minHeight: MIN_TAP_TARGET,
  },
  optionDot: { width: 10, height: 10, borderRadius: 5 },
  optionText: { flexShrink: 1, fontSize: 13, fontWeight: '700', color: '#0F172A' },
  // ≥ 48 pt targets: usable at a glance, at a stop.
  button: {
    minWidth: 0, minHeight: ACTION_BUTTON_HEIGHT, borderRadius: ACTION_BUTTON_RADIUS, paddingHorizontal: 8,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
  },
  primary: { backgroundColor: '#007AFF' },
  primaryText: { color: '#FFFFFF', fontSize: ACTION_BUTTON_FONT_SIZE, fontWeight: '800' },
  secondary: { backgroundColor: '#F1F5F9' },
  secondaryText: { color: '#0F172A', fontSize: ACTION_BUTTON_FONT_SIZE, fontWeight: '700' },
});
