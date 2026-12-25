import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated } from 'react-native';
import MapView, { Camera, Region } from 'react-native-maps';
import { LatLng } from '../types/parking';
import {
  MapEdgePadding,
  MapViewportLayout,
  NavigationCameraMode,
} from '../types/navigation';
import {
  NAVIGATION_CAMERA_CONFIG, CAR_TRACKING_CONFIG, MAP_HEADING_POLL_MS, NAV_FOCUS_PARKING_ZOOM,
} from '../constants/navigation';
import {
  DEFAULT_APPLE_ALTITUDE_PER_VISIBLE_METER,
  appleAltitudeCalibration,
  appleAltitudeForZoom,
  carVerticalRatio,
  computeMapPadding,
  defaultMapPadding,
  drivingZoom,
  resolveRecenterBearing,
  shouldEnterFreeMode,
  shouldFocusNavigationSession,
} from '../navigation/services/cameraLogic';
import { nextRotationTarget } from '../navigation/services/bearing';
import { firstSegmentBearing } from '../navigation/services/routeMatcher';
import { isValidCoordinate } from '../navigation/services/routeValidator';

// ─── useNavigationCamera ──────────────────────────────────────────────────────
// Owns the navigation camera mode (SINGLE source of truth). In `following` it
// glides the camera to the car (heading = car bearing, navigation zoom/pitch,
// car ~70% down via mapPadding). Any genuine user gesture flips to `free`, where
// the camera stops chasing the car but everything else keeps running.
// Google Maps' native `isGesture` signal prevents animateCamera completions from
// being mistaken for user gestures.
//
// Apple Maps (Expo Go on iOS) ignores a camera `zoom` — every camera move is
// converted to an `altitude` there (see cameraLogic), otherwise the navigator
// would never zoom in to the car.

// Latest Apple Maps calibration (shared by every map instance in the app).
let appleAltitudePerVisibleMeter = DEFAULT_APPLE_ALTITUDE_PER_VISIBLE_METER;

/**
 * Measure MapKit's altitude ↔ visible-ground ratio from a settled, flat
 * browsing map. Cheap; call after the map settles (not per frame).
 */
export async function calibrateAppleMapsCamera(map: MapView | null, region: Region): Promise<void> {
  if (!map) return;
  try {
    const camera = await map.getCamera();
    const ratio = appleAltitudeCalibration(camera.altitude ?? 0, camera.pitch, region.latitudeDelta, camera.heading);
    if (ratio !== null) appleAltitudePerVisibleMeter = ratio;
  } catch {
    /* getCamera unsupported here — keep the previous ratio */
  }
}

export interface UseNavigationCameraParams {
  mapRef:                React.RefObject<MapView | null>;
  layout:                MapViewportLayout;
  carPosition:           LatLng | null;
  carBearing:            number;
  matchedSegmentBearing: number | null;
  routeCoordinates:      LatLng[];
  navigationActive:      boolean;
  /** Increments only when the user starts/restarts navigation to a destination. */
  navigationSessionRevision: number;
  gpsBearing:            number | null;
  speedMps:              number | null;
  distanceToNextManeuverMeters: number | null;
  /** Remaining route distance — the camera eases in near the destination. */
  remainingDistanceMeters?: number | null;
  /** Apple Maps provider (Expo Go on iOS): zoom is sent as altitude. */
  appleMaps?: boolean;
}

export interface UseNavigationCameraResult {
  cameraMode:                 NavigationCameraMode;
  mapPadding:                 MapEdgePadding;
  recenter:                   () => void;
  enterFreeMode:              () => void;
  showOverview:               (remainingCoordinates: LatLng[]) => void;
  /** Free mode, camera on one point at street zoom (a tapped parking). */
  focusOn:                    (point: LatLng, zoom?: number) => void;
  /** Free mode, camera framing several points (car + nearby parkings). */
  showPoints:                 (points: LatLng[], extraBottomPadding?: number) => void;
  handleRegionChangeComplete: (isGesture?: boolean) => void;
  /** Call on every map movement (cheap; only does work on Apple Maps). */
  handleRegionChange:         () => void;
  /** Heading of the map on screen (degrees, unwrapped) — Apple Maps only. */
  mapHeading:                 Animated.Value | undefined;
}

const config = NAVIGATION_CAMERA_CONFIG;
// Street-level, flat view shown when a trip ends.
const AFTER_TRIP_ZOOM = 16.5;

export function useNavigationCamera(params: UseNavigationCameraParams): UseNavigationCameraResult {
  const {
    mapRef, layout, carPosition, carBearing, matchedSegmentBearing,
    routeCoordinates, navigationActive, navigationSessionRevision, gpsBearing, speedMps,
    distanceToNextManeuverMeters,
    remainingDistanceMeters = null,
    appleMaps = false,
  } = params;

  const [cameraMode, setCameraMode] = useState<NavigationCameraMode>('following');
  const focusedSessionRevisionRef = useRef<number | null>(null);
  const skipNextFollowAnimationRef = useRef(false);

  // Latest speed held in a ref so `animateTo` stays a STABLE callback — otherwise
  // it changed every GPS tick and re-fired the follow effect (re-animating the
  // camera to the same spot each tick, churning the map and occasionally
  // dropping the route). Now the camera only moves when the car actually moves.
  const speedRef = useRef(speedMps);
  speedRef.current = speedMps;
  // Latest zoom inputs (next maneuver + remaining route), same stable-callback idea.
  const zoomInputsRef = useRef({ maneuver: distanceToNextManeuverMeters, remaining: remainingDistanceMeters });
  zoomInputsRef.current = { maneuver: distanceToNextManeuverMeters, remaining: remainingDistanceMeters };

  // One camera description for both engines: Google takes `zoom`, Apple Maps
  // the equivalent `altitude`.
  const mapHeight = layout.height;
  const cameraFor = useCallback((center: LatLng, zoom: number, heading: number, pitch: number): Camera => (
    appleMaps
      ? { center, heading, pitch, altitude: appleAltitudeForZoom(zoom, center.latitude, mapHeight, appleAltitudePerVisibleMeter, pitch) }
      : { center, heading, pitch, zoom }
  ), [appleMaps, mapHeight]);

  // ── Map heading (Apple Maps only) ─────────────────────────────────────────
  // Needed to draw the car arrow: Apple's markers cannot rotate with the map.
  // Camera moves made here are followed in step (same duration); moves by hand,
  // or by a native "fit", are read back from the map.
  const [mapHeading] = useState(() => new Animated.Value(0));
  const mapHeadingTargetRef = useRef(0);
  const headingBusyUntilRef = useRef(0);
  const headingPollAtRef = useRef(0);
  const headingReadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const turnHeadingTo = useCallback((heading: number, durationMs: number) => {
    if (!appleMaps) return;
    const target = nextRotationTarget(mapHeadingTargetRef.current, heading);
    mapHeadingTargetRef.current = target;
    if (durationMs <= 0) {
      mapHeading.stopAnimation();
      mapHeading.setValue(target);
      return;
    }
    headingBusyUntilRef.current = Date.now() + durationMs;
    Animated.timing(mapHeading, { toValue: target, duration: durationMs, useNativeDriver: false }).start();
  }, [appleMaps, mapHeading]);

  /** The next move is the map's own (a native "fit"): read its heading again. */
  const releaseHeading = useCallback(() => {
    mapHeading.stopAnimation();
    headingBusyUntilRef.current = 0;
  }, [mapHeading]);

  const readHeading = useCallback(() => {
    const map = mapRef.current;
    if (!appleMaps || !map) return;
    const askedAt = Date.now();
    map.getCamera()
      .then((camera) => {
        // A camera move started meanwhile already knows its own heading.
        if (askedAt < headingBusyUntilRef.current || !Number.isFinite(camera.heading)) return;
        turnHeadingTo(camera.heading, 0);
      })
      .catch(() => undefined);
  }, [appleMaps, mapRef, turnHeadingTo]);

  // The map settled: its heading is final, so this read must not be lost to a
  // camera move that is still being followed — it waits for the end of it.
  const readFinalHeading = useCallback(() => {
    if (headingReadTimerRef.current) clearTimeout(headingReadTimerRef.current);
    headingReadTimerRef.current = null;
    const wait = headingBusyUntilRef.current - Date.now();
    if (wait <= 0) { readHeading(); return; }
    headingReadTimerRef.current = setTimeout(readHeading, wait + 1);
  }, [readHeading]);

  useEffect(() => () => {
    if (headingReadTimerRef.current) clearTimeout(headingReadTimerRef.current);
  }, []);

  const handleRegionChange = useCallback(() => {
    const now = Date.now();
    if (!appleMaps || !navigationActive || now < headingBusyUntilRef.current) return;
    if (now - headingPollAtRef.current < MAP_HEADING_POLL_MS) return;
    headingPollAtRef.current = now;
    readHeading();
  }, [appleMaps, navigationActive, readHeading]);

  const animateTo = useCallback((center: LatLng, heading: number) => {
    turnHeadingTo(heading, config.animationDurationMs);
    mapRef.current?.animateCamera(
      cameraFor(
        center,
        drivingZoom(speedRef.current, config.zoom, zoomInputsRef.current.maneuver, zoomInputsRef.current.remaining),
        heading,
        config.pitch,
      ),
      { duration: config.animationDurationMs },
    );
  }, [mapRef, cameraFor, turnHeadingTo]);

  const enterFreeMode = useCallback(() => setCameraMode('free'), []);

  // Overview: fit the whole remaining route without stopping navigation. Guards
  // against invalid/degenerate bounds (which crash native fit methods). Recenter
  // returns to following.
  const showOverview = useCallback((remainingCoordinates: LatLng[]) => {
    const valid = remainingCoordinates.filter(isValidCoordinate);
    if (valid.length < 2) return;
    setCameraMode('overview');
    releaseHeading();
    mapRef.current?.fitToCoordinates(valid, {
      edgePadding: {
        top:    layout.safeAreaTop + layout.topOverlayHeight + 40,
        bottom: layout.safeAreaBottom + layout.bottomOverlayHeight + 40,
        left:   40,
        right:  40,
      },
      animated: true,
    });
  }, [mapRef, layout, releaseHeading]);

  const focusOn = useCallback((point: LatLng, zoom: number = NAV_FOCUS_PARKING_ZOOM) => {
    if (!isValidCoordinate(point)) return;
    setCameraMode('free');
    // Flat, keep the current driving direction so the map does not spin.
    turnHeadingTo(carBearing, config.animationDurationMs);
    mapRef.current?.animateCamera(cameraFor(point, zoom, carBearing, 0), { duration: config.animationDurationMs });
  }, [mapRef, cameraFor, carBearing, turnHeadingTo]);

  const showPoints = useCallback((points: LatLng[], extraBottomPadding = 0) => {
    const valid = points.filter(isValidCoordinate);
    if (valid.length === 0) return;
    if (valid.length === 1) { focusOn(valid[0]); return; }
    setCameraMode('free');
    releaseHeading();
    mapRef.current?.fitToCoordinates(valid, {
      edgePadding: {
        top:    layout.safeAreaTop + layout.topOverlayHeight + 40,
        bottom: layout.safeAreaBottom + layout.bottomOverlayHeight + extraBottomPadding + 40,
        left:   48,
        right:  48,
      },
      animated: true,
    });
  }, [mapRef, layout, focusOn, releaseHeading]);

  const recenter = useCallback(() => {
    const center = carPosition ?? routeCoordinates[0] ?? null;
    if (!center) return;
    // Bearing works immediately after route creation, before the car moves.
    const heading = resolveRecenterBearing({
      gpsBearing,
      speedMps,
      matchedSegmentBearing,
      firstSegmentBearing: firstSegmentBearing(routeCoordinates),
      mapBearing: null,
      minReliableSpeedMps: CAR_TRACKING_CONFIG.minReliableSpeedMps,
    });
    skipNextFollowAnimationRef.current = true;
    setCameraMode('following');
    animateTo(center, heading);
  }, [carPosition, routeCoordinates, gpsBearing, speedMps, matchedSegmentBearing, animateTo]);

  // Enter following when navigation begins or the user explicitly starts a new
  // destination. Automatic reroutes do not increment the session revision, so
  // they preserve an intentional free/overview camera mode.
  useEffect(() => {
    if (navigationActive) setCameraMode('following');
  }, [navigationActive, navigationSessionRevision]);

  // Guarantee one heading-up driving focus when a new navigation session has
  // both a route and a matched car position. Automatic reroutes keep the current
  // camera mode because they do not change navigationSessionRevision.
  useEffect(() => {
    if (!shouldFocusNavigationSession(
      navigationActive,
      routeCoordinates.length,
      Boolean(carPosition),
      navigationSessionRevision,
      focusedSessionRevisionRef.current,
    ) || !carPosition) return;
    const heading = resolveRecenterBearing({
      gpsBearing,
      speedMps,
      matchedSegmentBearing,
      firstSegmentBearing: firstSegmentBearing(routeCoordinates),
      mapBearing: null,
      minReliableSpeedMps: CAR_TRACKING_CONFIG.minReliableSpeedMps,
    });
    focusedSessionRevisionRef.current = navigationSessionRevision;
    skipNextFollowAnimationRef.current = true;
    setCameraMode('following');
    animateTo(carPosition, heading);
  }, [
    navigationActive,
    navigationSessionRevision,
    routeCoordinates,
    carPosition,
    gpsBearing,
    speedMps,
    matchedSegmentBearing,
    animateTo,
  ]);

  // Follow the car while in following mode. carPosition/carBearing are already
  // throttled by min-update thresholds, so this doesn't fire per frame.
  useEffect(() => {
    if (!navigationActive || cameraMode !== 'following' || !carPosition) return;
    if (skipNextFollowAnimationRef.current) {
      skipNextFollowAnimationRef.current = false;
      return;
    }
    animateTo(carPosition, carBearing);
  }, [navigationActive, cameraMode, carPosition, carBearing, animateTo]);

  // Called from the map's onRegionChangeComplete: flip to free only when the
  // Google Maps native event explicitly identifies a user gesture.
  const handleRegionChangeComplete = useCallback((isGesture?: boolean) => {
    if (!navigationActive) return;
    readFinalHeading();
    if (shouldEnterFreeMode(isGesture, cameraMode)) {
      setCameraMode('free');
    }
  }, [navigationActive, cameraMode, readFinalHeading]);

  useEffect(() => {
    if (!navigationActive) {
      focusedSessionRevisionRef.current = null;
      skipNextFollowAnimationRef.current = false;
    }
  }, [navigationActive]);

  // Leaving navigation: back to a flat, north-up map around the last car
  // position (like Google Maps after a trip) — not a tilted, rotated view.
  const wasNavigatingRef = useRef(navigationActive);
  const lastCarRef = useRef<LatLng | null>(null);
  useEffect(() => {
    if (carPosition) lastCarRef.current = carPosition;
  }, [carPosition]);
  useEffect(() => {
    const wasNavigating = wasNavigatingRef.current;
    wasNavigatingRef.current = navigationActive;
    if (!wasNavigating || navigationActive || !lastCarRef.current) return;
    turnHeadingTo(0, config.animationDurationMs);
    mapRef.current?.animateCamera(
      cameraFor(lastCarRef.current, AFTER_TRIP_ZOOM, 0, 0),
      { duration: config.animationDurationMs },
    );
  }, [navigationActive, mapRef, cameraFor, turnHeadingTo]);

  // Keep a SINGLE padding for the whole navigation session (both following and
  // free) so panning — which flips following→free — doesn't change mapPadding.
  // A mapPadding change forces react-native-maps to re-layout its overlays,
  // which was making the route + parking markers momentarily vanish on pan.
  const mapPadding = useMemo(
    () => navigationActive
      ? computeMapPadding(layout, carVerticalRatio(layout, config.carVerticalPositionRatio))
      : defaultMapPadding(layout),
    [
      navigationActive,
      layout.width,
      layout.height,
      layout.topOverlayHeight,
      layout.bottomOverlayHeight,
      layout.safeAreaTop,
      layout.safeAreaBottom,
    ],
  );

  return {
    cameraMode, mapPadding, recenter, enterFreeMode, showOverview, focusOn, showPoints, handleRegionChangeComplete,
    handleRegionChange, mapHeading: appleMaps ? mapHeading : undefined,
  };
}
