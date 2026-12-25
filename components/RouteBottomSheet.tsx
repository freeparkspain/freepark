import React, { useEffect, useState } from 'react';
import {
  Animated, LayoutChangeEvent, ScrollView, StyleSheet,
  Text, TouchableOpacity, View, useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useOverlayFrame } from '../hooks/useOverlayFrame';
import { SelectedDestination, RouteInfo, LatLng } from '../types/parking';
import { formatDistance, formatDuration, haversineDistance } from '../utils/geo';
import { TRIP_PARKING_CONFIG } from '../constants/tripParking';
import { t } from '../i18n';
import { AppIcon, AppIconName } from './AppIcon';
import { ButtonLabel } from './ButtonLabel';
import {
  ACTION_BUTTON_FONT_SIZE, ACTION_BUTTON_HEIGHT, ACTION_BUTTON_ICON_SIZE, ACTION_BUTTON_RADIUS,
  MAX_FONT_SCALE_BODY, MAX_FONT_SCALE_CONTROL, MIN_TAP_TARGET, SHEET_MAX_HEIGHT_RATIO,
} from '../constants/ui';
import {
  DESTINATION_ICON_BG, DESTINATION_ICON_COLOR, DESTINATION_ICON_SIZE, DESTINATION_KIND_ICON,
} from '../constants/destinationKinds';

/** Fee summary for a selected parking (built by MapScreen from shared rules). */
export interface ParkingFeeSummary {
  label:     string;
  badgeBg:   string;
  badgeText: string;
  /** Verdict for now, e.g. "Free now, until 20:00". */
  verdict:   string;
  /** "Source: OpenStreetMap · updated 3 days ago". */
  source:    string;
  /** Show "check the signs" warning. */
  warn:      boolean;
}

interface RouteBottomSheetProps {
  destination:       SelectedDestination | null;
  /** Fee status summary — only for parking destinations. */
  parkingFee?:       ParkingFeeSummary | null;
  onOpenDetails?:    () => void;
  /** Shown under the route stats (e.g. public demo routing). */
  routingNote?:      string | null;
  parkingAccessLabel?: string | null;
  parkingAccessLoading?: boolean;
  previewStatus:     'idle' | 'building' | 'ready' | 'error';
  routeInfo:         RouteInfo | null;
  userLocation:      LatLng | null;
  canNavigate:       boolean;
  routeError:        string | null;
  locationDenied:    boolean;
  onPreviewRoute:    () => void;
  /** Start a prepared (previewed) route as a trip. */
  onStartRoute:      () => void;
  /** One tap: build the route and start the trip with the parking assistant. */
  onStartTrip:       () => void;
  onRequestLocation: () => void;
  onClose:           () => void;
  /** Reports the sheet's measured height (the map keeps its buttons above it). */
  onHeightChange?:   (height: number) => void;
}

// Compact two-stage sheet: show the full route first, then explicitly start
// turn-by-turn guidance without covering much of the map. Its height follows
// its content (Dynamic Type, fee rows) and is measured, never fixed.
// Slide distance used before the first measurement (≈ the idle sheet).
const SHEET_HIDDEN_OFFSET_DEFAULT = 360;
const ACCENT              = '#007AFF';
const WARNING_TEXT        = '#B45309';
const DETAILS_CHEVRON_SIZE = 14;
// Phones without a home indicator still get some room under the last button.
const SHEET_MIN_BOTTOM_PADDING = 16;

export const RouteBottomSheet: React.FC<RouteBottomSheetProps> = ({
  destination, parkingFee, onOpenDetails, routingNote, parkingAccessLabel, parkingAccessLoading = false,
  previewStatus, routeInfo, userLocation, canNavigate, routeError,
  locationDenied, onPreviewRoute, onStartRoute, onStartTrip, onRequestLocation, onClose, onHeightChange,
}) => {
  const frame = useOverlayFrame(0);
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [translateY] = useState(() => new Animated.Value(SHEET_HIDDEN_OFFSET_DEFAULT));
  // Last measured height WITH content — how far the sheet slides to hide.
  const [contentHeight, setContentHeight] = useState(SHEET_HIDDEN_OFFSET_DEFAULT);
  const handleLayout = (event: LayoutChangeEvent) => {
    if (!destination) return;
    const height = Math.ceil(event.nativeEvent.layout.height);
    setContentHeight(height);
    onHeightChange?.(height);
  };

  useEffect(() => {
    Animated.spring(translateY, {
      toValue:         destination ? 0 : contentHeight,
      // Damping ratio ζ = friction / (2·√tension) — the old friction:9 at this
      // tension gives ζ≈0.41 (well under 1, i.e. underdamped), so the sheet
      // visibly overshot and bounced once before settling on every open/close.
      // friction:20 brings ζ≈0.91 (just under critical) — a fast, fluid slide
      // with no visible bounce.
      friction:        20,
      tension:         120,
      useNativeDriver: true,
    }).start();
  }, [destination, translateY, contentHeight]);

  const straightDist = destination && userLocation
    ? haversineDistance(userLocation, destination.position)
    : null;

  // Location is acquired on demand. Parking waits for its final route target so
  // the preview and the navigation session always share the same destination.
  const previewDisabled = !canNavigate || parkingAccessLoading;
  const startLabel = parkingAccessLoading
    ? t('Preparing destination…')
    : !canNavigate
      ? t('No route provider configured')
      : t('Start trip');
  const startIcon: AppIconName = !canNavigate ? 'settings-outline' : 'navigate';
  const assistantHint = !TRIP_PARKING_CONFIG.suggestionsEnabled
    ? t('Keep FreePark open while driving. Tap “Parking” on the way to see parkings around you.')
    : destination?.type === 'parking'
      ? t('Navigates to this parking and keeps alternatives ready. Keep FreePark open while driving.')
      : t('Looks for free parking near your destination as you drive. Keep FreePark open while driving.');

  return (
    <Animated.View
      style={[
        styles.sheet,
        frame,
        { paddingBottom: Math.max(insets.bottom, SHEET_MIN_BOTTOM_PADDING), transform: [{ translateY }] },
      ]}
      pointerEvents={destination ? 'box-none' : 'none'}
      onLayout={handleLayout}
    >
      {destination && (
        // Large text on a small phone: the sheet stops growing and scrolls.
        <ScrollView
          style={[styles.scroll, { maxHeight: windowHeight * SHEET_MAX_HEIGHT_RATIO }]}
          bounces={false}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.handle} />

          <View style={styles.header}>
            <View style={styles.typeIcon}>
              <AppIcon
                name={DESTINATION_KIND_ICON[destination.type]}
                size={DESTINATION_ICON_SIZE}
                color={DESTINATION_ICON_COLOR}
              />
            </View>
            <Text style={styles.title} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
              {destination.title}
            </Text>
            <TouchableOpacity
              onPress={onClose}
              hitSlop={CLOSE_HIT_SLOP}
              accessibilityRole="button"
              accessibilityLabel={t('Close destination details')}
            >
              <AppIcon name="close" size={21} color="#64748B" />
            </TouchableOpacity>
          </View>

          {/* Fee status — resolved by the shared rules (never "free" without a
              source saying so). Colour matches the map marker. */}
          {destination.type === 'parking' && parkingFee && (
            <View style={styles.feeBlock}>
              <View style={styles.feeRow}>
                <View style={[styles.parkingBadge, { backgroundColor: parkingFee.badgeBg }]}>
                  <ButtonLabel style={[styles.parkingBadgeText, { color: parkingFee.badgeText }]} fit numberOfLines={2}>
                    {parkingFee.label}
                  </ButtonLabel>
                </View>
                <Text style={styles.feeVerdict} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                  {parkingFee.verdict}
                </Text>
              </View>
              {/* One row: the honest caveat (never cut) or the source, and the
                  way into the full rules, hours and sources. */}
              <TouchableOpacity
                style={styles.detailsRow}
                onPress={onOpenDetails}
                disabled={!onOpenDetails}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={t('Hours and rules of this parking')}
              >
                {parkingFee.warn ? (
                  <Text style={styles.signWarning} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                    {t('Check the signs on site')}
                  </Text>
                ) : (
                  <Text style={styles.feeSource} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                    {parkingFee.source}
                  </Text>
                )}
                {onOpenDetails && (
                  <View style={styles.detailsLink}>
                    <Text style={styles.detailsLinkText} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE_CONTROL}>
                      {t('Hours & rules')}
                    </Text>
                    <AppIcon name="chevron-forward" size={DETAILS_CHEVRON_SIZE} color={ACCENT} />
                  </View>
                )}
              </TouchableOpacity>
            </View>
          )}

          {destination.type === 'parking' && (parkingAccessLoading || parkingAccessLabel) && (
            <View style={styles.accessRow}>
              <View style={styles.accessDot} />
              <Text style={styles.accessText} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                {parkingAccessLoading ? t('Preparing route destination…') : parkingAccessLabel}
              </Text>
            </View>
          )}

          {previewStatus === 'idle' && (
            <>
              {straightDist !== null ? (
                <Text style={styles.distance} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                  {t('{distance} straight line', { distance: formatDistance(straightDist / 1000) })}
                </Text>
              ) : locationDenied ? (
                <TouchableOpacity
                  onPress={onRequestLocation}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel={t('Location is off. Tap to turn on.')}
                >
                  <View style={styles.locationHint}>
                    <AppIcon name="location-outline" size={17} color="#92400E" />
                    <Text style={styles.locationHintText} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                      {t('Location is off. Tap to turn on.')}
                    </Text>
                  </View>
                </TouchableOpacity>
              ) : (
                <View style={styles.inlineStatus}>
                  <AppIcon name="locate-outline" size={16} color="#64748B" />
                  <Text style={styles.distanceText} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                    {t('Locating you…')}
                  </Text>
                </View>
              )}

              <TouchableOpacity
                style={[styles.routeBtn, { backgroundColor: previewDisabled ? '#9CA3AF' : ACCENT }]}
                onPress={previewDisabled ? undefined : onStartTrip}
                activeOpacity={previewDisabled ? 1 : 0.85}
                disabled={previewDisabled}
                accessibilityRole="button"
              >
                <AppIcon name={startIcon} size={ACTION_BUTTON_ICON_SIZE} color="#FFFFFF" />
                <ButtonLabel style={styles.routeBtnText} fit>{startLabel}</ButtonLabel>
              </TouchableOpacity>
              <Text style={styles.assistantHint} numberOfLines={3} maxFontSizeMultiplier={MAX_FONT_SCALE_CONTROL}>
                {assistantHint}
              </Text>
              <TouchableOpacity
                style={styles.previewLinkButton}
                onPress={previewDisabled ? undefined : onPreviewRoute}
                disabled={previewDisabled}
                accessibilityRole="button"
              >
                <ButtonLabel style={[styles.previewLink, previewDisabled && styles.previewLinkDisabled]}>
                  {t('Preview route first')}
                </ButtonLabel>
              </TouchableOpacity>
            </>
          )}

          {previewStatus === 'building' && (
            <View style={styles.calculating}>
              <AppIcon name="time-outline" size={17} color="#64748B" />
              <Text style={styles.calculatingText} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                {t('Building route…')}
              </Text>
            </View>
          )}

          {previewStatus === 'error' && (
            <>
              <View style={styles.errorBox}>
                <AppIcon name="warning-outline" size={17} color="#92400E" />
                <Text style={styles.errorText} numberOfLines={3} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                  {routeError || t('Route unavailable')}
                </Text>
              </View>
              <TouchableOpacity
                style={styles.routeBtn}
                onPress={onPreviewRoute}
                activeOpacity={0.85}
                accessibilityRole="button"
              >
                <AppIcon name="refresh-outline" size={ACTION_BUTTON_ICON_SIZE} color="#FFFFFF" />
                <ButtonLabel style={styles.routeBtnText} fit>{t('Try again')}</ButtonLabel>
              </TouchableOpacity>
            </>
          )}

          {previewStatus === 'ready' && routeInfo && (
            <>
              <View style={styles.etaRow}>
                <View style={styles.etaCard}>
                  <ButtonLabel style={styles.etaValue} fit>{formatDistance(routeInfo.distance)}</ButtonLabel>
                  <ButtonLabel style={styles.etaLabel} fit>{t('distance')}</ButtonLabel>
                </View>
                <View style={styles.etaSep} />
                <View style={styles.etaCard}>
                  <ButtonLabel style={styles.etaValue} fit>{formatDuration(routeInfo.duration)}</ButtonLabel>
                  <ButtonLabel style={styles.etaLabel} fit>{t('travel time')}</ButtonLabel>
                </View>
              </View>
              {routingNote && (
                <Text style={styles.routingNote} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                  {routingNote}
                </Text>
              )}
              <TouchableOpacity
                style={styles.routeBtn}
                onPress={onStartRoute}
                activeOpacity={0.85}
                accessibilityRole="button"
              >
                <AppIcon name="navigate" size={ACTION_BUTTON_ICON_SIZE} color="#FFFFFF" />
                <ButtonLabel style={styles.routeBtnText} fit>{t('Start trip')}</ButtonLabel>
              </TouchableOpacity>
            </>
          )}
        </ScrollView>
      )}
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  sheet: {
    position:             'absolute',
    bottom: 0,
    backgroundColor:      '#ffffff',
    borderTopLeftRadius:  24,
    borderTopRightRadius: 24,
    paddingHorizontal:    20,
    shadowColor:          '#000',
    shadowOffset:         { width: 0, height: -4 },
    shadowOpacity:        0.10,
    shadowRadius:         12,
    elevation:            20,
    zIndex:               9999,
  },
  scroll: { flexGrow: 0 },
  handle: {
    width: 44, height: 5, borderRadius: 3,
    backgroundColor: '#E5E7EB',
    alignSelf: 'center',
    marginTop: 10, marginBottom: 12,
  },
  header: {
    flexDirection: 'row', alignItems: 'center',
    gap: 8, marginBottom: 6,
  },
  typeIcon:  {
    width: 28, height: 28, borderRadius: 9,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: DESTINATION_ICON_BG,
  },
  title:     { flex: 1, minWidth: 0, fontSize: 15, fontWeight: '700', color: '#111827' },
  distance:  { fontSize: 13, color: '#6B7280', marginBottom: 10 },
  distanceText: { fontSize: 13, color: '#6B7280' },
  inlineStatus: {
    flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 10,
  },
  feeBlock: { marginBottom: 8 },
  feeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  parkingBadge: {
    flexShrink: 0, maxWidth: '45%', borderRadius: 8, paddingVertical: 3, paddingHorizontal: 8,
  },
  parkingBadgeText: { fontSize: 12, fontWeight: '700' },
  feeVerdict: { flex: 1, minWidth: 0, fontSize: 13, fontWeight: '600', color: '#1F2937' },
  detailsRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: MIN_TAP_TARGET,
  },
  signWarning: { flexShrink: 1, flexGrow: 1, fontSize: 12, fontWeight: '700', color: WARNING_TEXT },
  feeSource: { flexShrink: 1, flexGrow: 1, fontSize: 11, color: '#64748B' },
  detailsLink: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: 'auto' },
  detailsLinkText: { fontSize: 13, fontWeight: '700', color: ACCENT },
  routingNote: { fontSize: 11, color: '#92400E', textAlign: 'center', marginBottom: 6 },
  assistantHint: { fontSize: 11, color: '#64748B', textAlign: 'center', marginTop: -2, marginBottom: 2 },
  previewLinkButton: { minHeight: MIN_TAP_TARGET, alignItems: 'center', justifyContent: 'center' },
  previewLink: { fontSize: 13, fontWeight: '700', color: ACCENT, textAlign: 'center' },
  previewLinkDisabled: { color: '#9CA3AF' },
  accessRow: {
    flexDirection: 'row', alignItems: 'center', gap: 7,
    marginTop: -2, marginBottom: 7,
  },
  accessDot: {
    width: 8, height: 8, borderRadius: 4,
    backgroundColor: '#007AFF',
  },
  accessText: { flex: 1, fontSize: 12, fontWeight: '600', color: '#475569' },
  locationHint: {
    flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: 10,
    backgroundColor: '#FEF3C7', borderRadius: 8, paddingVertical: 8, paddingHorizontal: 10,
  },
  locationHintText: { flex: 1, fontSize: 13, color: '#92400E' },
  routeBtn:  {
    backgroundColor: ACCENT,
    borderRadius: ACTION_BUTTON_RADIUS, minHeight: ACTION_BUTTON_HEIGHT, alignItems: 'center', justifyContent: 'center',
    flexDirection: 'row', gap: 8, marginBottom: 8, paddingHorizontal: 12,
  },
  routeBtnText: { color: '#fff', fontSize: ACTION_BUTTON_FONT_SIZE, fontWeight: '700' },
  errorBox: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7,
    backgroundColor: '#FEF9C3', borderRadius: 8, padding: 8, marginBottom: 10,
  },
  errorText: { flexShrink: 1, fontSize: 13, color: '#92400E', textAlign: 'center' },
  etaRow: {
    flexDirection: 'row', justifyContent: 'center',
    alignItems: 'center', marginBottom: 10, marginTop: 2,
  },
  etaCard:      { flex: 1, minWidth: 0, alignItems: 'center', paddingHorizontal: 4 },
  etaSep:       { width: 1, height: 38, backgroundColor: '#E5E7EB' },
  etaValue:     { fontSize: 21, fontWeight: '800', color: '#111827' },
  etaLabel:     { fontSize: 11, color: '#9CA3AF', marginTop: 2 },
  calculating:  {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7,
    marginVertical: 10,
  },
  calculatingText: { flexShrink: 1, fontSize: 14, color: '#64748B' },
});

const CLOSE_HIT_SLOP = { top: 12, bottom: 12, left: 12, right: 12 };
