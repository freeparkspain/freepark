import React from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, ActivityIndicator, LayoutChangeEvent, Linking, useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NavigationState } from '../types/navigation';
import { formatDistanceEn, formatDurationEn } from '../navigation/format';
import { useOverlayFrame } from '../hooks/useOverlayFrame';
import { AppIcon, AppIconName } from './AppIcon';
import { ButtonLabel } from './ButtonLabel';
import { MAX_FONT_SCALE_BODY, MAX_FONT_SCALE_CONTROL, MIN_TAP_TARGET } from '../constants/ui';

/** Gap between the status bar and the instruction banner. */
export const NAV_BANNER_TOP = 8;
// The trip bar floats this far above the home indicator and from the sides.
const TRIP_BAR_LIFT = 12;
const TRIP_BAR_GUTTER = 12;
// Below this width the trip bar drops its recenter button (the floating
// recenter button over the map does the same job) so the time stays readable.
const COMPACT_BAR_WIDTH = 380;
// The remaining time may shrink this far before it is cut.
const TRIP_TIME_MIN_SCALE = 0.7;

interface NavigationPanelProps {
  state:        NavigationState;
  onStop:       () => void;
  onToggleMute: () => void;
  onRecenter:   () => void;
  onRetry?:     () => void;
  /** The trip assistant shows its own arrival card (End trip / Next parking). */
  hideArrived?: boolean;
  /** Real height of the instruction banner / the trip bar (font size, long names). */
  onBannerHeight?: (height: number) => void;
  onBarHeight?:    (height: number) => void;
}

interface ManeuverIcon {
  name: AppIconName;
  rotation?: '-45deg' | '45deg';
}

function maneuverIcon(type: string, modifier: string | null): ManeuverIcon {
  if (type === 'arrive') return { name: 'flag' };
  if (type === 'depart') return { name: 'navigate' };
  if (type === 'roundabout' || type === 'rotary' || type === 'roundabout turn') {
    return { name: 'sync' };
  }
  switch (modifier) {
    case 'left':         return { name: 'arrow-back' };
    case 'right':        return { name: 'arrow-forward' };
    case 'slight left':  return { name: 'arrow-up', rotation: '-45deg' };
    case 'slight right': return { name: 'arrow-up', rotation: '45deg' };
    case 'sharp left':   return { name: 'return-up-back' };
    case 'sharp right':  return { name: 'return-up-forward' };
    case 'uturn':        return { name: 'return-up-back' };
    default:             return { name: 'arrow-up' };
  }
}

// 12-hour local clock, e.g. "4:47 PM".
function etaText(epochMs: number): string {
  const d = new Date(epochMs);
  let h = d.getHours();
  const m = d.getMinutes().toString().padStart(2, '0');
  const suffix = h >= 12 ? 'PM' : 'AM';
  h = h % 12; if (h === 0) h = 12;
  return `${h}:${m} ${suffix}`;
}

export const NavigationPanel: React.FC<NavigationPanelProps> = ({
  state, onStop, onToggleMute, onRecenter, onRetry, hideArrived = false, onBannerHeight, onBarHeight,
}) => {
  const bannerFrame = useOverlayFrame();
  const barFrame = useOverlayFrame(TRIP_BAR_GUTTER);
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  if (state.kind === 'idle') return null;

  const topOffset    = insets.top + NAV_BANNER_TOP;
  const bottomOffset = insets.bottom + TRIP_BAR_LIFT;

  // ── Transient / terminal states ────────────────────────────────────────────
  if (state.kind === 'requestingLocation' || state.kind === 'buildingRoute') {
    const label = state.kind === 'requestingLocation'
      ? 'Finding your location…'
      : 'Building route…';
    return (
      <View style={styles.centerWrap} pointerEvents="box-none">
        <View style={styles.statusCard}>
          <ActivityIndicator color="#007AFF" />
          <Text style={styles.statusText} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{label}</Text>
          <TouchableOpacity onPress={onStop} hitSlop={hit} accessibilityRole="button">
            <ButtonLabel style={styles.statusCancel}>Cancel</ButtonLabel>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  if (state.kind === 'error') {
    return (
      <View style={styles.centerWrap} pointerEvents="box-none">
        <View style={[styles.statusCard, styles.errorCard]}>
          <View style={styles.errorMessageRow}>
            <AppIcon name="alert-circle" size={22} color="#DC2626" />
            <Text style={styles.errorText} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>{state.message}</Text>
          </View>
          <View style={styles.errorActions}>
            {(state.reason === 'permission' || state.reason === 'location_off') && (
              <TouchableOpacity
                style={styles.retryBtn}
                onPress={() => { void Linking.openSettings(); }}
                accessibilityRole="button"
              >
                <ButtonLabel style={styles.retryText}>Open Settings</ButtonLabel>
              </TouchableOpacity>
            )}
            {state.recoverable && onRetry && (
              <TouchableOpacity style={styles.retryBtn} onPress={onRetry} accessibilityRole="button">
                <ButtonLabel style={styles.retryText}>Retry</ButtonLabel>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.closeBtn} onPress={onStop} accessibilityRole="button">
              <ButtonLabel style={styles.closeText}>Close</ButtonLabel>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    );
  }

  if (state.kind === 'arrived') {
    if (hideArrived) return null;
    return (
      <View style={styles.centerWrap} pointerEvents="box-none">
        <View style={styles.statusCard}>
          <View style={styles.arrivedRow}>
            <AppIcon name="flag" size={24} color="#0A67D8" />
            <Text style={styles.arrivedText} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>You have arrived</Text>
          </View>
          <TouchableOpacity style={styles.closeBtn} onPress={onStop} accessibilityRole="button">
            <ButtonLabel style={styles.closeText}>Done</ButtonLabel>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  // ── Active navigation ────────────────────────────────────────────────────────
  const maneuver = maneuverIcon(state.maneuverType, state.maneuverModifier);

  return (
    <>
      {/* Top maneuver banner — compact, anchored to the top safe area so it
          reads at a glance without covering much of the map (BUG 7). */}
      <View
        style={[styles.topBanner, bannerFrame, { top: topOffset }]}
        pointerEvents="box-none"
        onLayout={onBannerHeight ? (event: LayoutChangeEvent) => onBannerHeight(event.nativeEvent.layout.height) : undefined}
      >
        <View style={styles.bannerRow}>
          <View style={styles.icon}>
            <AppIcon
              name={maneuver.name}
              size={38}
              color="#FFFFFF"
              style={maneuver.rotation
                ? { transform: [{ rotate: maneuver.rotation }] }
                : undefined}
            />
          </View>
          <View style={styles.bannerTextCol}>
            <Text style={styles.distanceToTurn} numberOfLines={1} maxFontSizeMultiplier={MAX_FONT_SCALE_CONTROL}>
              {formatDistanceEn(state.distanceToNextManeuverMeters)}
            </Text>
            <Text style={styles.instruction} numberOfLines={2} ellipsizeMode="tail" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
              {state.currentInstruction}
            </Text>
            {state.streetName ? (
              <Text style={styles.street} numberOfLines={1} ellipsizeMode="tail" maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                {state.streetName}
              </Text>
            ) : null}
          </View>
        </View>
        {state.isRerouting && (
          <View style={styles.reroutePill}>
            <ActivityIndicator size="small" color="#fff" />
            <Text style={styles.rerouteText} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
              Recalculating route…
            </Text>
          </View>
        )}
        {state.gpsStatus !== 'ok' && (
          <View
            style={[styles.gpsPill, state.gpsStatus === 'lost' && styles.gpsPillLost]}
            accessibilityLiveRegion="polite"
          >
            <AppIcon name="warning-outline" size={15} color="#fff" />
            <Text style={styles.rerouteText} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
              {state.gpsStatus === 'lost'
                ? 'GPS signal lost — position may be out of date'
                : 'Weak GPS signal'}
            </Text>
          </View>
        )}
      </View>

      {/* Bottom trip bar — designed ETA / distance readout */}
      <View
        style={[styles.bottomBar, barFrame, { bottom: bottomOffset }]}
        pointerEvents="box-none"
        onLayout={onBarHeight ? (event: LayoutChangeEvent) => onBarHeight(event.nativeEvent.layout.height + TRIP_BAR_LIFT) : undefined}
      >
        <View style={styles.tripInfo}>
          <Text
            style={styles.tripTime}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={TRIP_TIME_MIN_SCALE}
            maxFontSizeMultiplier={MAX_FONT_SCALE_CONTROL}
          >
            {formatDurationEn(state.remainingDurationSeconds)}
          </Text>
          <View style={styles.tripStatsRow}>
            <View style={styles.tripStat}>
              <ButtonLabel style={styles.tripStatValue} fit>
                {formatDistanceEn(state.remainingDistanceMeters)}
              </ButtonLabel>
              <ButtonLabel style={styles.tripStatLabel}>distance</ButtonLabel>
            </View>
            <View style={styles.tripStatDivider} />
            <View style={styles.tripStat}>
              <ButtonLabel style={styles.tripStatValue} fit>
                {etaText(state.etaEpochMs)}
              </ButtonLabel>
              <ButtonLabel style={styles.tripStatLabel}>arrival</ButtonLabel>
            </View>
          </View>
        </View>

        <View style={styles.controls}>
          {windowWidth >= COMPACT_BAR_WIDTH && (
            <TouchableOpacity
              style={[styles.ctrlBtn, !state.isFollowingUser && styles.ctrlBtnActive]}
              onPress={onRecenter}
              hitSlop={hit}
              accessibilityLabel="Recenter map on your location"
            >
              <AppIcon
                name="locate"
                size={22}
                color={state.isFollowingUser ? '#64748B' : '#0A67D8'}
              />
            </TouchableOpacity>
          )}
          <TouchableOpacity
            style={styles.ctrlBtn}
            onPress={onToggleMute}
            hitSlop={hit}
            accessibilityLabel={state.isMuted ? 'Unmute voice guidance' : 'Mute voice guidance'}
          >
            <AppIcon
              name={state.isMuted ? 'volume-mute' : 'volume-high'}
              size={22}
              color={state.isMuted ? '#64748B' : '#0A67D8'}
            />
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.endBtn}
            onPress={onStop}
            hitSlop={hit}
            accessibilityLabel="End navigation"
          >
            <ButtonLabel style={styles.endText}>End</ButtonLabel>
          </TouchableOpacity>
        </View>
      </View>
    </>
  );
};

const hit = { top: 10, bottom: 10, left: 10, right: 10 };

const styles = StyleSheet.create({
  // Compact top card: ~fixed 16 margin, small padding, ≤2-line instruction.
  topBanner: {
    position: 'absolute',
    backgroundColor: '#0A5FD6',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    zIndex: 10000,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.22,
    shadowRadius: 8,
    elevation: 10,
  },
  bannerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  icon: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  bannerTextCol: { flex: 1 },
  distanceToTurn: { color: '#fff', fontSize: 22, fontWeight: '800' },
  instruction: { color: '#fff', fontSize: 15, fontWeight: '600', marginTop: 1 },
  street: { color: '#CFE0FF', fontSize: 12, marginTop: 1 },
  reroutePill: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    marginTop: 10, alignSelf: 'flex-start',
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderRadius: 12, paddingHorizontal: 10, paddingVertical: 5,
  },
  rerouteText: { flexShrink: 1, color: '#fff', fontSize: 13, fontWeight: '600' },
  gpsPill: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    marginTop: 8, alignSelf: 'flex-start',
    backgroundColor: 'rgba(217,119,6,0.9)',
    borderRadius: 12, paddingHorizontal: 10, paddingVertical: 5,
  },
  gpsPillLost: { backgroundColor: 'rgba(220,38,38,0.92)' },

  bottomBar: {
    position: 'absolute',
    backgroundColor: '#ffffff',
    borderRadius: 20,
    paddingHorizontal: 18,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    zIndex: 10000,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -2 },
    shadowOpacity: 0.12,
    shadowRadius: 10,
    elevation: 12,
  },
  tripInfo: { flex: 1, minWidth: 0, marginRight: 10 },
  // Big prominent remaining time in the accent colour, then a clean stats row.
  tripTime: { fontSize: 24, fontWeight: '800', color: '#2563EB', letterSpacing: -0.3 },
  tripStatsRow: { flexDirection: 'row', alignItems: 'center', marginTop: 3 },
  tripStat: { flexShrink: 1, minWidth: 0, alignItems: 'flex-start' },
  tripStatValue: { fontSize: 15, fontWeight: '700', color: '#111827' },
  tripStatLabel: { fontSize: 10, fontWeight: '600', color: '#9CA3AF', textTransform: 'uppercase', letterSpacing: 0.4 },
  tripStatDivider: { width: 1, height: 26, backgroundColor: '#E5E7EB', marginHorizontal: 10 },
  controls: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  ctrlBtn: {
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: '#F3F4F6', alignItems: 'center', justifyContent: 'center',
  },
  ctrlBtnActive: { backgroundColor: '#DBEAFE' },
  endBtn: {
    backgroundColor: '#FEE2E2', borderRadius: 22,
    paddingHorizontal: 16, minHeight: MIN_TAP_TARGET, alignItems: 'center', justifyContent: 'center',
  },
  endText: { color: '#DC2626', fontSize: 14, fontWeight: '800' },

  centerWrap: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    alignItems: 'center', justifyContent: 'center', zIndex: 10000,
  },
  statusCard: {
    backgroundColor: '#fff', borderRadius: 18, paddingHorizontal: 24, paddingVertical: 20,
    alignItems: 'center', gap: 12, minWidth: 240, maxWidth: '90%',
    shadowColor: '#000', shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2, shadowRadius: 12, elevation: 12,
  },
  statusText: { fontSize: 15, fontWeight: '600', color: '#111827' },
  statusCancel: { fontSize: 14, color: '#6B7280', marginTop: 4 },
  errorCard: { borderWidth: 1, borderColor: '#FCA5A5' },
  errorMessageRow: { flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: 300 },
  errorText: { flexShrink: 1, fontSize: 14, color: '#991B1B', textAlign: 'center', fontWeight: '600' },
  errorActions: {
    flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10, marginTop: 4, maxWidth: 300,
  },
  retryBtn: {
    backgroundColor: '#007AFF', borderRadius: 12, paddingHorizontal: 16, minHeight: MIN_TAP_TARGET,
    alignItems: 'center', justifyContent: 'center',
  },
  retryText: { color: '#fff', fontWeight: '700' },
  closeBtn: {
    backgroundColor: '#F3F4F6', borderRadius: 12, paddingHorizontal: 16, minHeight: MIN_TAP_TARGET,
    alignItems: 'center', justifyContent: 'center',
  },
  closeText: { color: '#374151', fontWeight: '700' },
  arrivedRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  arrivedText: { fontSize: 18, fontWeight: '800', color: '#0A67D8' },
});
