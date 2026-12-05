// ─── Parking Level-of-Detail (LOD) thresholds ─────────────────────────────────
// Single source of truth for how much parking-zone detail the map renders at a
// given zoom. Three levels keep the map light when the user is looking at a
// large area and progressively reveal geometry as they zoom in:
//
//   low    — markers/clusters only, NO zone geometry (large visible area)
//   medium — SIMPLIFIED zone outlines only (no markers/clusters)
//   high   — FULL zone outlines only (no markers/clusters)
//
// Thresholds live here (not scattered across components) so the map, the
// geometry-fetch effect and the rendering layer all agree on one definition.

export type ParkingLod = 'low' | 'medium' | 'high';

/**
 * Explicit rendering contract for every LOD. Keeping this pure and centralised
 * prevents markers and zone geometry from accidentally being mounted together.
 */
export interface ParkingLodPresentation {
  showMarkers: boolean;
  showZones: boolean;
  simplifyZones: boolean;
}

export const PARKING_LOD_PRESENTATION: Record<ParkingLod, ParkingLodPresentation> = {
  low: {
    showMarkers: true,
    showZones: false,
    simplifyZones: false,
  },
  medium: {
    showMarkers: false,
    showZones: true,
    simplifyZones: true,
  },
  high: {
    showMarkers: false,
    showZones: true,
    simplifyZones: false,
  },
};

/** What ParkingLayer draws for the user's display choice at a given LOD. */
export interface ParkingLayerPresentation extends ParkingLodPresentation {
  /** Individual parkings without a drawable shape: "P" badge or small dot. */
  pointStyle: 'badge' | 'dot';
  /** Highlight the selected parking's own zone. */
  showSelectedZone: boolean;
  /** "area": filled zones + thick kerb lines; "line": outlines + thin lines. */
  shapeStyle: 'area' | 'line';
}

/**
 * "markers": "P" badges (and clusters) at every zoom; the selected parking's
 * zone is still highlighted once zoomed in. "zones" / "lines": shapes from
 * street zoom, clusters further out; parkings without a shape are dots, never
 * "P" badges. "lines" draws the same shapes as neat thin outlines.
 */
export function parkingLayerPresentation(
  display: 'zones' | 'lines' | 'markers',
  lod: ParkingLod,
): ParkingLayerPresentation {
  if (display === 'markers') {
    return {
      showMarkers: true, showZones: false, simplifyZones: false,
      pointStyle: 'badge', showSelectedZone: lod !== 'low', shapeStyle: 'area',
    };
  }
  const base = PARKING_LOD_PRESENTATION[lod];
  return {
    ...base,
    pointStyle: 'dot',
    showSelectedZone: base.showZones,
    shapeStyle: display === 'lines' ? 'line' : 'area',
  };
}

// Approximate Web-Mercator zoom from a MapView latitudeDelta. Fractional (unlike
// utils/geo.deltaToZoom, which rounds) so the hysteresis band below is smooth.
export const zoomFromDelta = (latitudeDelta: number): number => {
  if (!(latitudeDelta > 0)) return 14; // guard against 0 / NaN during animations
  return Math.log2(360 / latitudeDelta);
};

// Zoom at/above which each level begins. Chosen so the default city view
// (~zoom 12) is "low" (clean clustered markers) and street-level browsing
// reveals medium → full outlines as the user zooms in.
export const LOD_MEDIUM_MIN_ZOOM = 14; // >= → at least medium (simplified outlines)
export const LOD_HIGH_MIN_ZOOM   = 16; // >= → full geometry

// Hysteresis margin (in zoom units). A zoom hovering exactly on a boundary must
// not flip the level every settle, so crossing UP a level requires threshold+H
// and dropping DOWN requires threshold−H — a small dead-band that kills flicker.
export const LOD_HYSTERESIS = 0.4;

/**
 * Resolve the LOD for a viewport, honouring the previous level so a zoom sitting
 * on a threshold doesn't oscillate. Pure — safe to unit-test.
 */
export const getParkingLod = (
  latitudeDelta: number,
  previous: ParkingLod = 'low',
): ParkingLod => {
  const z = zoomFromDelta(latitudeDelta);
  const H = LOD_HYSTERESIS;
  const medUp   = LOD_MEDIUM_MIN_ZOOM + H;
  const medDown = LOD_MEDIUM_MIN_ZOOM - H;
  const hiUp    = LOD_HIGH_MIN_ZOOM + H;
  const hiDown  = LOD_HIGH_MIN_ZOOM - H;

  switch (previous) {
    case 'high':
      if (z < hiDown) return z < medDown ? 'low' : 'medium';
      return 'high';
    case 'medium':
      if (z >= hiUp)   return 'high';
      if (z <  medDown) return 'low';
      return 'medium';
    case 'low':
    default:
      if (z >= hiUp)  return 'high';
      if (z >= medUp) return 'medium';
      return 'low';
  }
};

// Tolerance (metres) for medium-zoom outline simplification — see
// utils/parkingGeometry.simplifiedZoneGeometry. Coarse enough to cut vertex
// counts hard, fine enough that a bay outline still reads correctly.
export const ZONE_SIMPLIFY_TOLERANCE_M = 6;

// ─── Render budgets (how many native map objects ParkingLayer may mount) ──────
// Sized from the bundled Málaga snapshot (densest area: the Centro). With the
// app's zoom (zoomFromDelta) on an iPhone portrait screen, Centro holds about
// 370 parkings strictly in view at zoom 14 and ~650 with the zone margin below;
// medium LOD stays on down to zoom 13.6 (hysteresis), where the strict view
// holds ~650–700. Almost all of them carry a shape, averaging ~7 vertices after
// medium simplification — so the native OVERLAY COUNT is the cost that matters,
// not vertices. Apple Maps / Google Maps draw ~1000 simple overlays without
// pan/zoom jank; the budgets keep below that. If a budget still bites, the
// layer prefers parkings inside the strict viewport (nearest the centre first)
// and reports how many in-view parkings it had to skip (onTruncated), so the
// screen can say "Zoom in to see all parkings" instead of failing silently.

/**
 * Margin (fraction of the viewport span, each side) within which zone shapes
 * stay mounted, so shapes near the edge don't vanish mid-gesture (the viewport
 * only updates once a pan settles). Tighter than the clustering margin because
 * a shape is heavier than a marker icon.
 */
export const ZONE_VIEWPORT_PAD_RATIO = 0.15;

/**
 * Margin (fraction of the viewport span, each side) of the clustering query
 * box: Supercluster only returns points inside it, so markers on the visible
 * edge would otherwise blink out during a pan/zoom.
 */
export const CLUSTER_VIEWPORT_PAD_RATIO = 0.3;

/**
 * Native overlays ZoneOutline mounts per drawn line: an invisible wide
 * touch line + the visible stroke. A kerb with parking on both sides is two
 * lines (4 overlays); an area drawn as a zone is one polygon.
 */
export const OVERLAYS_PER_LINE = 2;

/**
 * Max native zone OVERLAYS (polygons + polylines — the real cost, see
 * utils/parkingRenderBudget.zoneOverlayCost) at medium LOD. "Lines" draws
 * every parking as lines (2 overlays per side), so it reaches this first.
 */
export const MAX_ZONE_OVERLAYS_MEDIUM = 1_000;
/**
 * Max zone overlays at high LOD — full-resolution rings, but the view is ~4×
 * smaller (Centro at zoom 16 holds well under 100 parkings), so this never
 * bites in practice; it only bounds a pathological dataset.
 */
export const MAX_ZONE_OVERLAYS_HIGH = 1_000;

/**
 * Max custom-view point markers ("P" badges, status dots, clusters) mounted at
 * once. Each is a native view rasterised via the tracksViewChanges warm-up —
 * far heavier than an overlay — so the budget is lower. Clustering adapts to
 * stay inside it (see CLUSTER_INDEX_MAX_ZOOM) instead of dropping markers.
 */
export const MAX_POINT_MARKERS = 200;

/** Supercluster pixel grouping radius (in Supercluster's 256 px tile space). */
export const CLUSTER_RADIUS_PX = 60;
/**
 * Normal behaviour: clusters only up to this zoom; above it every parking is
 * its own marker (neighbourhood / street views never group "P" icons).
 */
export const CLUSTER_MAX_ZOOM = 13;
/**
 * The spatial index is built up to this (finer) zoom so that, ONLY when a
 * dense view above CLUSTER_MAX_ZOOM would exceed MAX_POINT_MARKERS, the
 * finest clustering that fits the budget is used — overlapping markers merge
 * into a counted cluster instead of being silently dropped.
 */
export const CLUSTER_INDEX_MAX_ZOOM = 16;

/** Shape / dot budgets for the zones & lines displays at a given LOD. */
export interface ZoneRenderBudget {
  /** Native overlays for parkings with a shape. */
  overlays: number;
  /** Markers for parkings without a shape. */
  dots:     number;
}

export function zoneRenderBudget(lod: ParkingLod): ZoneRenderBudget {
  return {
    overlays: lod === 'high' ? MAX_ZONE_OVERLAYS_HIGH : MAX_ZONE_OVERLAYS_MEDIUM,
    dots:     MAX_POINT_MARKERS,
  };
}
