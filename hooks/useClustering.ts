import { useMemo } from 'react';
import Supercluster from 'supercluster';
import { OsmParking, LatLng, BBox } from '../types/parking';
import { deltaToZoom } from '../utils/geo';
import { parkingClusterSignature, queryClustersWithinBudget } from '../utils/parkingCluster';
import {
  CLUSTER_INDEX_MAX_ZOOM,
  CLUSTER_MAX_ZOOM,
  CLUSTER_RADIUS_PX,
  CLUSTER_VIEWPORT_PAD_RATIO,
  MAX_POINT_MARKERS,
} from '../constants/parkingLod';

// ─── Public types (unchanged — ParkingLayer depends on these) ─────────────────

export interface ClusterItem {
  type:     'cluster';
  id:       string;
  position: LatLng;
  count:    number;
}

export interface ParkingItem {
  type: 'parking';
  data: OsmParking;
}

export type LayerItem = ClusterItem | ParkingItem;

// ─── Internal supercluster point shape ───────────────────────────────────────

type PointProps = { parking: OsmParking };
type ClusterProps = PointProps | Supercluster.ClusterProperties;

function isClusterProps(props: ClusterProps): props is Supercluster.ClusterProperties {
  return (props as Supercluster.ClusterProperties).cluster === true;
}

// Supercluster only returns points INSIDE the bbox, so the query box is padded
// by CLUSTER_VIEWPORT_PAD_RATIO (constants/parkingLod) on each side — markers
// on the visible edge then stay rendered through a pan/zoom.

// ─── Hook ─────────────────────────────────────────────────────────────────────
//
// Two-level memoisation:
//   1. index  — rebuilt only when `parkings` changes (O(n log n), rare)
//   2. items  — recomputed on every pan/zoom (O(log n), instant)
//
// Both run synchronously in the render cycle which is fine because:
//   • index build:  ~2–5 ms for 300 items, ~10 ms for 1 000
//   • getClusters:  < 1 ms regardless of dataset size
//
// The viewport bbox is required so supercluster can skip all tiles outside
// the screen — this is exactly what makes it faster than the old grid approach.

// Marker budget: above CLUSTER_MAX_ZOOM parkings are normally returned one by
// one. In a dense view (Málaga Centro at zoom 14 holds ~950 parkings inside the
// padded query box) that used to exceed ParkingLayer's marker cap, which then
// dropped markers arbitrarily. Now the finest clustering that fits
// `maxMarkers` is used instead (see queryClustersWithinBudget) — nothing
// disappears; dense spots show a counted cluster that zooms in on tap.

export const useClustering = (
  parkings:       OsmParking[],
  latitudeDelta:  number,
  viewportBounds: BBox,
  maxMarkers:     number = MAX_POINT_MARKERS,
): LayerItem[] => {

  // Memoised on the array identity: the signature is an O(n) string build and
  // `parkings` only changes after a load, not on every pan/zoom re-render.
  const indexSignature = useMemo(() => parkingClusterSignature(parkings), [parkings]);

  // ── Level 1: build spatial index ──────────────────────────────────────────
  // Rebuild only when IDs or positions change. Geometry/tag-only updates keep
  // the same signature, while replacing the selected parking with a different
  // object of equal array length still rebuilds and cannot leave a duplicate in
  // the native marker layer.
  const index = useMemo(() => {
    const sc = new Supercluster<PointProps>({
      radius:  CLUSTER_RADIUS_PX, // pixel grouping radius at each zoom level
      // Normally clusters ONLY at far zoom (<= CLUSTER_MAX_ZOOM): above it the
      // query asks for raw points, so "P" icons are never grouped when the user
      // looks at a neighbourhood/street. The index is still built up to
      // CLUSTER_INDEX_MAX_ZOOM so a view too dense for the marker budget can
      // fall back to a fine clustering instead of dropping markers.
      maxZoom: CLUSTER_INDEX_MAX_ZOOM,
      minZoom: 1,
    });
    // Only feed finite, in-range coordinates to Supercluster — a NaN/Infinity
    // point makes getClusters() throw and crashes the whole map.
    sc.load(
      parkings
        .filter(p =>
          Number.isFinite(p.position.latitude) &&
          Number.isFinite(p.position.longitude) &&
          Math.abs(p.position.latitude)  <= 90 &&
          Math.abs(p.position.longitude) <= 180,
        )
        .map(p => ({
          type:       'Feature' as const,
          geometry:   {
            type:        'Point' as const,
            coordinates: [p.position.longitude, p.position.latitude],
          },
          properties: { parking: p },
        })),
    );
    return sc;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indexSignature]);

  // ── Level 2: query clusters for current viewport ──────────────────────────
  // Clamping zoom to [0, 20] guards against extreme latitudeDelta values.
  return useMemo(() => {
    // Guard against NaN/Infinity zoom (a transient bad latitudeDelta during a
    // camera animation) — getClusters(bbox, NaN) crashes Supercluster.
    const rawZoom = deltaToZoom(latitudeDelta);
    const zoom = Number.isFinite(rawZoom)
      ? Math.min(20, Math.max(0, Math.round(rawZoom)))
      : 14;

    const { west, south, east, north } = viewportBounds;
    // A non-finite bbox (bad region mid-animation) would also crash getClusters;
    // skip this frame safely — the next valid region re-queries.
    if (![west, south, east, north].every(Number.isFinite)) return [];

    // Pad the query bbox so markers on the visible edge stay rendered through a
    // pan/zoom (see CLUSTER_VIEWPORT_PAD_RATIO). Clamp to valid lat/lon so an extreme
    // viewport can't hand Supercluster an out-of-range bbox.
    const padLon = (east - west) * CLUSTER_VIEWPORT_PAD_RATIO;
    const padLat = (north - south) * CLUSTER_VIEWPORT_PAD_RATIO;
    const bbox: [number, number, number, number] = [
      Math.max(-180, west  - padLon),
      Math.max(-90,  south - padLat),
      Math.min(180,  east  + padLon),
      Math.min(90,   north + padLat),
    ];

    const { items } = queryClustersWithinBudget(
      zoom,
      (queryZoom) => index.getClusters(bbox, queryZoom),
      { clusterMaxZoom: CLUSTER_MAX_ZOOM, indexMaxZoom: CLUSTER_INDEX_MAX_ZOOM, budget: maxMarkers },
    );

    return items.map((feature): LayerItem => {
      const [lon, lat] = feature.geometry.coordinates;
      const position: LatLng = { latitude: lat, longitude: lon };
      const props: ClusterProps = feature.properties;

      // Supercluster sets cluster:true on aggregated features
      if (isClusterProps(props)) {
        return {
          type:     'cluster',
          id:       `c_${props.cluster_id}`,
          position,
          count:    props.point_count,
        };
      }

      return {
        type: 'parking',
        data: props.parking,
      };
    });
  }, [index, latitudeDelta, viewportBounds, maxMarkers]);
};
