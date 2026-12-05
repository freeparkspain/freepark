import {
  MapEdgePadding,
  MapViewportLayout,
  NavigationCameraMode,
} from '../../types/navigation';
import { normalizeBearing } from './bearing';

// ─── Navigation camera logic (pure) ───────────────────────────────────────────

export interface RecenterBearingInputs {
  gpsBearing:           number | null;
  speedMps:             number | null;
  matchedSegmentBearing: number | null;
  firstSegmentBearing:  number | null;
  mapBearing:           number | null;
  minReliableSpeedMps:  number;
}

/**
 * Resolve the heading to use when recentering, per the documented fallback
 * chain: reliable GPS heading → matched segment → first route segment → current
 * map bearing → north. Guarantees a sensible orientation even right after the
 * route is built and before the car has moved.
 */
export function resolveRecenterBearing(i: RecenterBearingInputs): number {
  const movingReliably =
    i.speedMps != null && i.speedMps >= i.minReliableSpeedMps && i.gpsBearing != null;
  if (movingReliably) return normalizeBearing(i.gpsBearing!);
  if (i.matchedSegmentBearing != null) return normalizeBearing(i.matchedSegmentBearing);
  if (i.firstSegmentBearing != null) return normalizeBearing(i.firstSegmentBearing);
  if (i.mapBearing != null) return normalizeBearing(i.mapBearing);
  return 0;
}

/**
 * Map edge padding that (a) reserves space for the top instruction card and the
 * bottom trip bar (respecting safe-area insets) and (b) biases the camera target
 * DOWNWARD so the car sits at ~`ratio` of the usable height, leaving more road
 * visible ahead.
 *
 * Google Maps centres the camera target in the region minus padding, so a larger
 * TOP padding pushes the target lower on screen. Derivation:
 *   targetY = padTop + (H - padTop - padBottom)/2  ==  ratio · H
 *   ⇒ padTop − padBottom = (2·ratio − 1)·H
 * padTop is clamped so it never collapses the viewport or ignores the top card.
 */
export function computeMapPadding(layout: MapViewportLayout, ratio: number): MapEdgePadding {
  const { height, topOverlayHeight, bottomOverlayHeight, safeAreaTop, safeAreaBottom } = layout;
  const padBottom = safeAreaBottom + bottomOverlayHeight;
  const minTop = safeAreaTop + topOverlayHeight;

  const desiredTop = (2 * ratio - 1) * height + padBottom;
  // Never collapse the visible strip (but always clear the top card).
  const maxTop = Math.max(minTop, height * 0.6);
  const padTop = Math.min(maxTop, Math.max(minTop, desiredTop));

  return { top: padTop, bottom: padBottom, left: 0, right: 0 };
}

/**
 * Comfortable driving zoom, adapted to speed so the driver always sees enough
 * road ahead: city speed keeps the base zoom; faster travel zooms out so more
 * of the route ahead is visible (like professional nav apps).
 */
/** Within this distance of the destination the camera zooms in gradually. */
export const DESTINATION_ZOOM_START_METERS = 600;
/** Extra zoom applied at the destination itself. */
export const DESTINATION_ZOOM_BOOST = 0.8;

export function drivingZoom(
  speedMps: number | null,
  baseZoom: number,
  distanceToNextManeuverMeters: number | null = null,
  remainingDistanceMeters: number | null = null,
): number {
  const speed = Math.max(0, speedMps ?? 0);
  let zoomOut = 0;
  if (speed > 16) {
    zoomOut = 1.2 + Math.min(0.8, ((speed - 16) / 14) * 0.8);
  } else if (speed > 9) {
    zoomOut = 0.5 + ((speed - 9) / 7) * 0.7;
  } else if (speed > 4) {
    zoomOut = ((speed - 4) / 5) * 0.5;
  }

  const maneuverDistance = distanceToNextManeuverMeters ?? Number.POSITIVE_INFINITY;
  const approachZoom = maneuverDistance < 150
    ? 0.5 * (1 - Math.max(0, maneuverDistance) / 150)
    : 0;
  // Approaching the destination: ease in so nearby streets/parkings are legible.
  const remaining = remainingDistanceMeters ?? Number.POSITIVE_INFINITY;
  const destinationZoom = remaining < DESTINATION_ZOOM_START_METERS
    ? DESTINATION_ZOOM_BOOST * (1 - Math.max(0, remaining) / DESTINATION_ZOOM_START_METERS)
    : 0;
  return Math.min(baseZoom + 0.5 + destinationZoom, baseZoom - zoomOut + approachZoom + destinationZoom);
}

/** Default padding for normal (non-following) map use. */
export function defaultMapPadding(layout: MapViewportLayout): MapEdgePadding {
  return {
    top:    layout.safeAreaTop + layout.topOverlayHeight,
    bottom: layout.safeAreaBottom + layout.bottomOverlayHeight,
    left:   0,
    right:  0,
  };
}

/**
 * Whether a camera region change should flip us into free mode: only when we're
 * following and Google Maps explicitly reports a user gesture.
 */
export function shouldEnterFreeMode(
  isGesture: boolean | undefined,
  mode: NavigationCameraMode,
): boolean {
  return mode === 'following' && isGesture === true;
}

/** One start-focus per explicit navigation session, once route and car exist. */
export function shouldFocusNavigationSession(
  navigationActive: boolean,
  routePointCount: number,
  hasCarPosition: boolean,
  sessionRevision: number,
  focusedSessionRevision: number | null,
): boolean {
  return navigationActive &&
    routePointCount >= 2 &&
    hasCarPosition &&
    focusedSessionRevision !== sessionRevision;
}

// ─── Apple Maps camera (Expo Go on iOS) ──────────────────────────────────────
// Apple Maps ignores a camera `zoom`; it is driven by `altitude` (metres). The
// app thinks in Google zoom levels, so a zoom is converted to the altitude that
// shows the same ground height on screen. The altitude-per-visible-metre ratio
// depends on MapKit's field of view; it is calibrated at runtime from the
// browsing map (getCamera altitude vs region span) — this is only the start
// value until the first calibration.
export const DEFAULT_APPLE_ALTITUDE_PER_VISIBLE_METER = 1;
const METERS_PER_DEGREE_LATITUDE = 111_320;
const WEB_MERCATOR_METERS_PER_POINT_Z0 = 156_543.03392;

/** Ground metres covered by one screen point at a Google zoom level. */
export function metersPerPointAtZoom(zoom: number, latitude: number): number {
  return (WEB_MERCATOR_METERS_PER_POINT_Z0 * Math.cos((latitude * Math.PI) / 180)) / 2 ** zoom;
}

/**
 * Apple Maps camera altitude that matches a Google zoom on a map this tall.
 * A tilted camera looks at the centre along a slanted line, so the same
 * on-screen scale needs a LOWER altitude: distance × cos(pitch). Without this
 * a 45° driving view sat ~1.4× too far away (Google keeps the target's scale).
 */
export function appleAltitudeForZoom(
  zoom: number,
  latitude: number,
  mapHeightPoints: number,
  altitudePerVisibleMeter: number = DEFAULT_APPLE_ALTITUDE_PER_VISIBLE_METER,
  pitchDegrees = 0,
): number {
  const distance = altitudePerVisibleMeter * mapHeightPoints * metersPerPointAtZoom(zoom, latitude);
  return distance * Math.cos((Math.max(0, Math.min(80, pitchDegrees)) * Math.PI) / 180);
}

/**
 * Calibration from a flat (pitch 0) Apple Maps view: camera altitude divided
 * by the ground height the view shows. Null when the inputs are unusable.
 */
export function appleAltitudeCalibration(
  altitude: number,
  pitch: number,
  latitudeDelta: number,
  heading = 0,
): number | null {
  // Only a flat, north-up view has a latitude span equal to its screen height.
  const northUp = Math.min(Math.abs(heading % 360), 360 - Math.abs(heading % 360)) <= 1;
  if (!(altitude > 0) || !(latitudeDelta > 0) || Math.abs(pitch) > 1 || !northUp) return null;
  const ratio = altitude / (latitudeDelta * METERS_PER_DEGREE_LATITUDE);
  // MapKit's field of view puts this near 1–2; anything far off is a bad read.
  return ratio > 0.5 && ratio < 3 ? ratio : null;
}

/** Room kept between the car arrow and the cards / bar under it (points). */
export const CAR_OVERLAY_CLEARANCE_PT = 70;

/**
 * Where the car sits vertically (fraction of the map height): the preferred
 * spot (low, road ahead visible) unless the cards at the bottom would cover
 * it — then just above them.
 */
export function carVerticalRatio(layout: MapViewportLayout, preferred: number): number {
  const overlaysTop = layout.height - layout.safeAreaBottom - layout.bottomOverlayHeight;
  const maxY = overlaysTop - CAR_OVERLAY_CLEARANCE_PT;
  const minY = layout.safeAreaTop + layout.topOverlayHeight + CAR_OVERLAY_CLEARANCE_PT;
  const y = Math.max(minY, Math.min(preferred * layout.height, maxY));
  return y / layout.height;
}
