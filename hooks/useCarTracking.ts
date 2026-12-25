import { useEffect, useMemo, useRef, useState } from 'react';
import { Animated } from 'react-native';
import { AnimatedRegion } from 'react-native-maps';
import { LatLng } from '../types/parking';
import { MatchedLocation, NavigationLocation } from '../types/navigation';
import { haversineDistance } from '../utils/geo';
import {
  CAR_ANIMATION_CONFIG,
  CAR_TRACKING_CONFIG,
  NAVIGATION_CAMERA_CONFIG,
  WRONG_WAY_CONFIG,
} from '../constants/navigation';
import {
  buildRouteIndex,
  PrevMatch,
  RouteIndex,
} from '../navigation/services/routeMatcher';
import { nextRotationTarget, normalizeBearing, shortestBearingDelta } from '../navigation/services/bearing';
import { computeAnimationDurationMs, isLargeJump } from '../navigation/services/carAnimation';
import { isValidCoordinate } from '../navigation/services/routeValidator';
import {
  glideStartProgress,
  nextRouteCutProgress,
  resolveCarDisplay,
} from '../navigation/services/carDisplay';

// ─── useCarTracking ───────────────────────────────────────────────────────────
// Turns raw GPS samples into a smoothly moving, route-snapped, correctly-rotated
// car. Position animates via an AnimatedRegion (no per-frame React state);
// rotation animates a single Animated.Value bound to the marker's native
// `rotation`. Matched location / car position / bearing are exposed as ~1 Hz
// state for the camera and UI. All animation internals live in refs.

export interface UseCarTrackingResult {
  animatedCoordinate: AnimatedRegion;
  rotation:           Animated.Value;
  matchedLocation:    MatchedLocation | null;
  carPosition:        LatLng | null;
  carBearing:         number;
}

export function useCarTracking(
  /** From useNavigation: carries the single wrong-way verdict (`routeHeading`). */
  rawLocation: NavigationLocation | null,
  routeCoordinates: LatLng[],
  navigationActive: boolean,
): UseCarTrackingResult {
  const routeIndex: RouteIndex | null = useMemo(
    () => (routeCoordinates.length >= 2 ? buildRouteIndex(routeCoordinates) : null),
    [routeCoordinates],
  );

  const animatedCoordinate = useRef(
    new AnimatedRegion({ latitude: 0, longitude: 0, latitudeDelta: 0, longitudeDelta: 0 }),
  ).current;
  const rotation = useRef(new Animated.Value(0)).current;

  const prevMatchRef       = useRef<PrevMatch | null>(null);
  const prevMatchedPosRef  = useRef<LatLng | null>(null);
  const displayedPosRef    = useRef<LatLng | null>(null);
  const displayedBearingRef = useRef(0);
  // The value `rotation` is heading for, NOT wrapped to [0, 360): the next turn
  // starts from it, so an animation interrupted while crossing north (350° →
  // 370°) continues to 375° instead of spinning back to 15°.
  const rotationTargetRef  = useRef(0);
  const lastTsRef          = useRef<number | null>(null);
  const initializedRef     = useRef(false);
  const moveAnimRef        = useRef<Animated.CompositeAnimation | null>(null);
  const routeIndexOwnerRef = useRef<RouteIndex | null>(null);
  // Where the drawn route is cut (monotonic, at the arrow's glide start).
  const routeCutRef        = useRef<number | null>(null);

  const [matchedLocation, setMatchedLocation] = useState<MatchedLocation | null>(null);
  const [carPosition, setCarPosition]         = useState<LatLng | null>(null);
  const [carBearing, setCarBearing]           = useState(0);

  // ── Per-sample update ──────────────────────────────────────────────────────
  useEffect(() => {
    if (routeIndexOwnerRef.current !== routeIndex) {
      // Route effects run after render in declaration order. Reset here,
      // synchronously before matching the first sample of a new route, so a
      // segment index from a longer previous route can never address past the
      // end of the new one.
      moveAnimRef.current?.stop();
      prevMatchRef.current = null;
      prevMatchedPosRef.current = null;
      routeCutRef.current = null;
      routeIndexOwnerRef.current = routeIndex;
    }
    if (!navigationActive || !rawLocation || !routeIndex) return;

    const raw = rawLocation.position;
    // Ignore invalid GPS (NaN/Infinity/out-of-range) — never move the arrow to a
    // bad coordinate. The last valid displayed position is kept, so a corrupt or
    // momentarily-lost fix can't make the arrow disappear or jump off the map.
    if (!isValidCoordinate(raw)) return;

    const ts  = rawLocation.timestampMs;

    // Match + wrong-way decision (pure, see navigation/services/carDisplay.ts).
    // Driving against the route (U-turn) → the arrow follows the REAL position
    // and heading instead of sliding backwards along the route facing forward.
    const { match, target, bearing, wrongWay } = resolveCarDisplay({
      routeIndex,
      sample:        rawLocation,
      verdict:       rawLocation.routeHeading ?? null,
      prevMatch:     prevMatchRef.current,
      prevMatched:   prevMatchedPosRef.current,
      lastStableBearing: displayedBearingRef.current,
      tracking:      CAR_TRACKING_CONFIG,
      wrongWayConfig: WRONG_WAY_CONFIG,
    });

    // ── Smooth movement (retarget latest; teleport on large gaps) ─────────────
    const from = displayedPosRef.current;
    const dist = from ? haversineDistance(from, target) : Infinity;
    const dt   = lastTsRef.current != null ? ts - lastTsRef.current : 0;

    const teleport = !initializedRef.current || isLargeJump(dist, CAR_ANIMATION_CONFIG);
    if (teleport) {
      moveAnimRef.current?.stop();
      animatedCoordinate.setValue({
        latitude: target.latitude, longitude: target.longitude,
        latitudeDelta: 0, longitudeDelta: 0,
      });
      initializedRef.current = true;
    } else {
      moveAnimRef.current?.stop(); // cancel the previous, retarget to the newest
      const duration = computeAnimationDurationMs(dist, dt, CAR_ANIMATION_CONFIG);
      // AnimatedRegion.timing animates the region fields (lat/lng); its RN Maps
      // type spuriously requires `toValue` — cast to bypass that library gap.
      const anim = animatedCoordinate.timing({
        latitude: target.latitude,
        longitude: target.longitude,
        latitudeDelta: 0,
        longitudeDelta: 0,
        duration,
        useNativeDriver: false,
      } as unknown as Parameters<AnimatedRegion['timing']>[0]);
      moveAnimRef.current = anim;
      anim.start(({ finished }) => {
        // The arrow has caught up: cut the line right at it. Otherwise the last
        // metres stayed drawn behind a car that had stopped.
        if (!finished || routeIndexOwnerRef.current !== routeIndex) return;
        const cut = nextRouteCutProgress({
          previousCut:   routeCutRef.current,
          glideStart:    null,
          target:        match.routeProgressMeters,
          teleported:    false,
          allowBackward: wrongWay,
        });
        if (cut === routeCutRef.current) return;
        routeCutRef.current = cut;
        setMatchedLocation((prev) => (prev ? { ...prev, displayProgressMeters: cut } : prev));
      });
    }

    // ── Smooth rotation along the shortest angular path ───────────────────────
    const cur = displayedBearingRef.current;
    const delta = shortestBearingDelta(cur, bearing);
    if (Math.abs(delta) >= NAVIGATION_CAMERA_CONFIG.minimumBearingUpdateDegrees) {
      const nextUnwrapped = nextRotationTarget(rotationTargetRef.current, bearing);
      rotationTargetRef.current = nextUnwrapped;
      Animated.timing(rotation, {
        toValue: nextUnwrapped,
        duration: 300,
        useNativeDriver: false,
      }).start(({ finished }) => {
        // Re-wrap to [0,360) once settled so the value can't grow unbounded.
        if (!finished) return;
        rotationTargetRef.current = normalizeBearing(nextUnwrapped);
        rotation.setValue(rotationTargetRef.current);
      });
      displayedBearingRef.current = normalizeBearing(nextUnwrapped);
      setCarBearing(displayedBearingRef.current);
    }

    // ── Route cut: where the glide starts, never backwards (unless wrong-way) ──
    routeCutRef.current = nextRouteCutProgress({
      previousCut:   routeCutRef.current,
      glideStart:    glideStartProgress(routeIndex, prevMatchRef.current, from, CAR_TRACKING_CONFIG),
      target:        match.routeProgressMeters,
      teleported:    teleport,
      allowBackward: wrongWay,
    });

    // ── Commit refs + throttled state ─────────────────────────────────────────
    prevMatchRef.current      = { progressMeters: match.routeProgressMeters, segmentIndex: match.routeSegmentIndex };
    prevMatchedPosRef.current = target;
    displayedPosRef.current   = target;
    lastTsRef.current         = ts;

    setMatchedLocation({ ...match, displayProgressMeters: routeCutRef.current });
    setCarPosition((prev) =>
      !prev || haversineDistance(prev, target) >= NAVIGATION_CAMERA_CONFIG.minimumPositionUpdateMeters
        ? target
        : prev,
    );
  }, [rawLocation, navigationActive, routeIndex, animatedCoordinate, rotation]);

  // ── Reset when navigation stops ────────────────────────────────────────────
  useEffect(() => {
    if (navigationActive) return;
    moveAnimRef.current?.stop();
    rotation.stopAnimation();
    prevMatchRef.current = null;
    prevMatchedPosRef.current = null;
    routeCutRef.current = null;
    displayedPosRef.current = null;
    displayedBearingRef.current = 0;
    rotationTargetRef.current = 0;
    rotation.setValue(0);
    lastTsRef.current = null;
    initializedRef.current = false;
    routeIndexOwnerRef.current = null;
    setMatchedLocation(null);
    setCarPosition(null);
    setCarBearing(0);
  }, [navigationActive, rotation]);

  // ── Cleanup on unmount (no leaks / no post-unmount updates) ────────────────
  useEffect(() => () => {
    moveAnimRef.current?.stop();
    rotation.stopAnimation();
  }, [rotation]);

  const currentMatchedLocation = routeIndexOwnerRef.current === routeIndex
    ? matchedLocation
    : null;

  return {
    animatedCoordinate,
    rotation,
    matchedLocation: currentMatchedLocation,
    carPosition,
    carBearing,
  };
}
