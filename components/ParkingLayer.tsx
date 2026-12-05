import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, Platform } from 'react-native';
import { Marker, Polygon, Polyline } from 'react-native-maps';
import { OsmParking, LatLng, BBox } from '../types/parking';
import { useClustering, ClusterItem } from '../hooks/useClustering';
import { parkingTone } from '../utils/parkingFee';
import { ParkingTone, TONE_STYLES } from '../constants/feeTheme';
import {
  CLUSTER_VIEWPORT_PAD_RATIO,
  MAX_POINT_MARKERS,
  ParkingLod,
  ZONE_SIMPLIFY_TOLERANCE_M,
  ZONE_VIEWPORT_PAD_RATIO,
  parkingLayerPresentation,
  zoneRenderBudget,
} from '../constants/parkingLod';
import { pointExtent, selectParkingsForViewport, zoneOverlayCost } from '../utils/parkingRenderBudget';
import { MapDisplay } from '../constants/mapDisplay';
import { asLineGeometry, parkingRenderGeometry, simplifyRenderGeometry } from '../utils/parkingGeometry';
import { ParkingMarker, PARKING_ACCENT_DEEP } from './ParkingMarker';
import {
  SELECTED_STRIPE_CASING_WIDTH, SELECTED_STRIPE_WIDTH, STREET_LINE_WIDTH, selectedZoneStyle, zoneStyle,
} from '../constants/parkingZoneTheme';

// ─── Geometry styles ──────────────────────────────────────────────────────────
// Parking-zone boundaries are drawn as CONTINUOUS SOLID lines (no dashes) so a
// bay outline reads as one shape instead of broken segments. Everything
// parking-related — badge, zone outline, filled selected zone, clusters — shares
// one accent family (blue = free, orange = paid) so the whole layer reads as a
// single visual language rather than a patchwork of one-off colours.
//
// Every zone is drawn as an AREA: a translucent fill in its fee-status colour
// plus a solid outline, so parking zones read as zones at a glance (an outline
// alone vanished against the basemap). Colours: constants/feeTheme, styles:
// constants/parkingZoneTheme (pure, unit-tested).
// Kerb lines of the SELECTED street parking.
const SELECTED_LINE_WIDTH = 7;

// A visible street segment is too narrow to hit accurately with a thumb. This
// almost-transparent underlay creates a forgiving touch target without adding
// visual weight. A tiny alpha is intentional because fully transparent map
// overlays are not reliably tappable on Android.
const LINE_TOUCH_COLOR = 'rgba(15,23,42,0.01)';
const LINE_TOUCH_WIDTH = 20;

// ─── SelectedGeometryLayer ────────────────────────────────────────────────────
// Isolated into its own memo'd component so that polygon load / unload events
// (which change `polygon` / `polyline` frequently) never trigger a reconcile
// of the markers loop below.  The two subtrees are now fully decoupled.

interface GeometryLayerProps {
  parking:            OsmParking;
  polygon:           LatLng[] | null;
  polyline:          LatLng[] | null;
  visible:           boolean;
  tone:              ParkingTone;
  /** "line": the selected parking is a thick stripe, never an area. */
  shape:             'area' | 'line';
}

const hasPolygonGeometry = (geometry: LatLng[] | null): geometry is LatLng[] =>
  Boolean(geometry && geometry.length >= 4);

const hasPolylineGeometry = (geometry: LatLng[] | null): geometry is LatLng[] =>
  Boolean(geometry && geometry.length >= 2);

const SelectedGeometryLayer = memo(({
  parking,
  polygon,
  polyline,
  visible,
  tone,
  shape,
}: GeometryLayerProps) => {
  const zone = selectedZoneStyle(tone);
  const asStripe = shape === 'line';
  const line = { color: TONE_STYLES[tone].deep, width: asStripe ? SELECTED_STRIPE_WIDTH : SELECTED_LINE_WIDTH };
  const baseGeometry = parkingRenderGeometry(parking.tags, polygon, polyline);
  const renderGeometry = asStripe ? asLineGeometry(baseGeometry) : baseGeometry;
  const hasPolygon = hasPolygonGeometry(renderGeometry.polygon);
  return (
    <>
      {visible && asStripe && renderGeometry.lines.map(renderLine => (
        <Polyline
          key={`casing-selected-${parking.id}-${renderLine.side}`}
          coordinates={renderLine.coordinates}
          strokeColor="#FFFFFF"
          strokeWidth={SELECTED_STRIPE_CASING_WIDTH}
          lineCap="round"
          lineJoin="round"
          zIndex={2}
        />
      ))}
      {visible && hasPolygon && (
        <Polygon
          key={`zone-selected-${parking.id}`}
          coordinates={renderGeometry.polygon!}
          fillColor={zone.fill}
          strokeColor={zone.stroke}
          strokeWidth={zone.width}
          lineJoin="round"
          lineCap="round"
          zIndex={2}
        />
      )}
      {visible && !hasPolygon && renderGeometry.lines.map(renderLine => (
        <Polyline
          key={`line-selected-${parking.id}-${renderLine.side}`}
          coordinates={renderLine.coordinates}
          strokeColor={line.color}
          strokeWidth={line.width}
          lineCap="round"
          lineJoin="round"
          zIndex={2}
        />
      ))}
    </>
  );
});
SelectedGeometryLayer.displayName = 'SelectedGeometryLayer';

// ─── Cluster marker ───────────────────────────────────────────────────────────

function clusterDim(count: number): { size: number; fontSize: number } {
  if (count < 10)  return { size: 32, fontSize: 12 };
  if (count < 50)  return { size: 40, fontSize: 13 };
  return                  { size: 48, fontSize: 14 };
}

const ClusterMarker = memo(({ item, onPress }: {
  item:    ClusterItem;
  onPress: (position: LatLng) => void;
}) => {
  const { size, fontSize } = clusterDim(item.count);
  return (
    <Marker
      coordinate={item.position}
      tracksViewChanges={false}
      anchor={{ x: 0.5, y: 0.5 }}
      onPress={() => onPress(item.position)}
    >
      <View
        style={[styles.cluster, { width: size, height: size, borderRadius: size / 2 }]}
        renderToHardwareTextureAndroid={Platform.OS === 'android'}
        // @ts-ignore
        shouldRasterizeIOS={Platform.OS === 'ios'}
        collapsable={false}
      >
        <Text style={[styles.clusterText, { fontSize }]}>{item.count}</Text>
      </View>
    </Marker>
  );
}, (prev, next) =>
  // Only re-render when the cluster itself changes (position or count).
  // `onPress` is now stable (stable callback in MapScreen), so we don't need
  // to check it here — but even if it changed, the visual output would be
  // identical, so skipping it saves O(clusters) native marker updates per pan.
  prev.item.id    === next.item.id &&
  prev.item.count === next.item.count &&
  prev.item.position.latitude === next.item.position.latitude &&
  prev.item.position.longitude === next.item.position.longitude);
ClusterMarker.displayName = 'ClusterMarker';

// ─── Zone outline (LOD: medium = simplified, high = full) ─────────────────────
// Renders an individual (non-clustered) park area's boundary as a SOLID line —
// a fill-less Polygon for a valid closed ring, a Polyline for open geometry.
// At medium zoom the geometry is simplified (cached RDP — see
// simplifiedZoneGeometry) to cut vertex counts; at high zoom the full ring is
// drawn. The line stays tappable so a long, thin bay can be selected without
// aiming for the tiny badge at its centre. The SELECTED zone is drawn separately
// (SelectedGeometryLayer) and is excluded from this loop via zoneParkings.

const ZoneOutline = memo(({ parking, simplified, shape, onPress }: {
  parking:    OsmParking;
  simplified: boolean;
  /** "area": filled zone / thick kerb line; "line": outline / thin line. */
  shape:      'area' | 'line';
  onPress:    (parking: OsmParking) => void;
}) => {
  const style = zoneStyle(parkingTone(parking), shape);
  const streetWidth = shape === 'line' ? style.width : STREET_LINE_WIDTH;
  // Build render geometry (polygon ring / left-right street offsets) from the
  // FULL-resolution OSM geometry first, THEN simplify the result — never the
  // other way around. See simplifyRenderGeometry for why simplifying the
  // centerline before offsetting broke zone shapes at medium zoom.
  // "Lines": a car park area becomes the line along its length (computed
  // from the full ring), so only stripes are drawn — never outlines.
  const baseGeometry = parkingRenderGeometry(parking.tags, parking.polygon, parking.polyline);
  const fullGeometry = shape === 'line' ? asLineGeometry(baseGeometry) : baseGeometry;
  const renderGeometry = simplified
    ? simplifyRenderGeometry(fullGeometry, ZONE_SIMPLIFY_TOLERANCE_M)
    : fullGeometry;

  if (renderGeometry.polygon) {
    return (
      <Polygon
        coordinates={renderGeometry.polygon}
        strokeColor={style.stroke}
        strokeWidth={style.width}
        fillColor={style.fill}
        lineJoin="round"
        lineCap="round"
        tappable
        onPress={() => onPress(parking)}
        zIndex={1}
      />
    );
  }
  if (renderGeometry.lines.length > 0) {
    return (
      <>
        {renderGeometry.lines.map(renderLine => (
          <React.Fragment key={`${parking.id}-${renderLine.side}`}>
            <Polyline
              coordinates={renderLine.coordinates}
              strokeColor={LINE_TOUCH_COLOR}
              strokeWidth={LINE_TOUCH_WIDTH}
              lineCap="round"
              lineJoin="round"
              tappable
              onPress={() => onPress(parking)}
              zIndex={1}
            />
            <Polyline
              coordinates={renderLine.coordinates}
              strokeColor={style.stroke}
              strokeWidth={streetWidth}
              lineCap="round"
              lineJoin="round"
              tappable
              onPress={() => onPress(parking)}
              zIndex={2}
            />
          </React.Fragment>
        ))}
      </>
    );
  }
  // Too small to draw as a shape (or a line): still visible and tappable.
  return <ParkingDot parking={parking} onPress={onPress} />;
}, (prev, next) =>
  // Visual output depends only on identity, geometry reference and the
  // simplified flag — NOT onPress (excluded so a new handler ref never forces an
  // O(zones) native reconcile; the handler reads live state via refs upstream).
  prev.parking.id       === next.parking.id &&
  prev.parking.polygon  === next.parking.polygon &&
  prev.parking.polyline === next.parking.polyline &&
  prev.parking.tags.__parking_geometry === next.parking.tags.__parking_geometry &&
  prev.parking.tags.__parking_sides === next.parking.tags.__parking_sides &&
  prev.parking.tags.parking === next.parking.tags.parking &&
  parkingTone(prev.parking) === parkingTone(next.parking) &&
  prev.simplified       === next.simplified &&
  prev.shape            === next.shape);
ZoneOutline.displayName = 'ZoneOutline';

// Zone mode: a parking with no drawable shape (a point in OSM, or a shape that
// has not loaded yet) is a small dot in its status colour — visibly a point,
// secondary to the zones, never a "P" badge. The transparent wrap gives it a
// thumb-sized touch target.
const ParkingDot = memo(({ parking, selected = false, onPress }: {
  parking:   OsmParking;
  selected?: boolean;
  onPress:   (parking: OsmParking) => void;
}) => {
  const tone = parkingTone(parking);
  // tracksViewChanges warm-up (see ParkingMarker).
  const [tracksViews, setTracksViews] = useState(true);
  useEffect(() => {
    setTracksViews(true);
    const timer = setTimeout(() => setTracksViews(false), 150);
    return () => clearTimeout(timer);
  }, [parking.id, tone, selected]);
  return (
    <Marker
      coordinate={parking.position}
      tracksViewChanges={tracksViews}
      anchor={{ x: 0.5, y: 0.5 }}
      centerOffset={{ x: 0, y: 0 }}
      zIndex={selected ? 10 : 1}
      onPress={() => onPress(parking)}
    >
      <View style={styles.dotWrap} collapsable={false}>
        {selected && <View style={[styles.dotHalo, { backgroundColor: TONE_STYLES[tone].fill }]} />}
        <View
          style={[
            styles.dot,
            selected && styles.dotSelected,
            { backgroundColor: selected ? TONE_STYLES[tone].deep : TONE_STYLES[tone].accent },
          ]}
        />
      </View>
    </Marker>
  );
}, (prev, next) =>
  prev.parking.id === next.parking.id &&
  prev.selected === next.selected &&
  prev.parking.position.latitude === next.parking.position.latitude &&
  prev.parking.position.longitude === next.parking.position.longitude &&
  parkingTone(prev.parking) === parkingTone(next.parking));
ParkingDot.displayName = 'ParkingDot';

// ─── ParkingLayer ─────────────────────────────────────────────────────────────

// Render budgets (zone shapes, dots, markers) and the zone margin live in
// constants/parkingLod — sized so a dense city view draws every parking in
// view; see the comment there. Selection is utils/parkingRenderBudget (pure).

interface ZoneSelection {
  shapes:       OsmParking[];
  dots:         OsmParking[];
  hiddenInView: number;
}

const EMPTY_ZONE_SELECTION: ZoneSelection = { shapes: [], dots: [], hiddenInView: 0 };

interface MarkerSelection {
  clusters:     ClusterItem[];
  parkings:     OsmParking[];
  hiddenInView: number;
}

const EMPTY_MARKER_SELECTION: MarkerSelection = { clusters: [], parkings: [], hiddenInView: 0 };

interface Props {
  parkings:          OsmParking[];
  /** Persistent snapshot of the selected parking (Bug 2) — rendered from this,
   *  independent of clustering/viewport, so a small camera move can't hide it. */
  selectedParking:   OsmParking | null;
  latitudeDelta:     number;
  viewportBounds:    BBox;
  onPressMarker:     (parking: OsmParking) => void;
  onPressCluster:    (position: LatLng) => void;
  selectedPolygon:   LatLng[] | null;
  selectedPolyline:  LatLng[] | null;
  /**
   * Level of Detail for zone geometry (centralised in constants/parkingLod):
   *   'low'    → markers/clusters only, no zone outlines
   *   'medium' → simplified, solid zone outlines
   *   'high'   → full-resolution solid zone outlines
   * Marker and zone modes are mutually exclusive to keep the map readable.
   */
  lod: ParkingLod;
  /** The user's choice: zones or "P" markers (constants/mapDisplay). */
  display: MapDisplay;
  /**
   * Optional: called with the number of parkings INSIDE the viewport that the
   * render budget could not draw (0 once everything in view fits again). Only
   * called when that number changes. Lets the screen show "Zoom in to see all
   * parkings" instead of hiding parkings silently.
   */
  onTruncated?: (hiddenCount: number) => void;
}

export const ParkingLayer = memo(({
  parkings,
  selectedParking,
  latitudeDelta,
  viewportBounds,
  onPressMarker,
  onPressCluster,
  selectedPolygon,
  selectedPolyline,
  lod,
  display,
  onTruncated,
}: Props) => {

  const selectedParkingId = selectedParking?.id ?? null;
  const presentation = parkingLayerPresentation(display, lod);

  // Clustering is fed the FULL, stable `parkings` array — NOT a copy with the
  // selected parking filtered out. That filtered array used to be the input
  // to useClustering's spatial index, and since its signature (ids+positions,
  // see parkingClusterSignature) is different every time a DIFFERENT parking
  // is excluded, Supercluster rebuilt its whole index from scratch — an
  // O(n log n) synchronous scan — on every single tap between zones (the
  // "micro lag switching zones"). The selected parking's own marker is
  // unconditionally rendered separately below regardless of what clustering
  // does with it, so excluding it from the index was never required to keep
  // it visible — only to avoid rendering it a second time as a plain marker,
  // which the render loop below now handles directly (a cheap per-item id
  // check, not an index rebuild). Trade-off: in the rare case where the
  // selected point is still within clustering range (zoom < 13) — e.g.
  // selected via the "nearby parking" card while zoomed out — a cluster near
  // it may count it once more in its bubble; its own pin is unaffected.
  const clusterItems = useClustering(parkings, latitudeDelta, viewportBounds);

  // Zone mode must not reuse Supercluster's output: even at street zoom two
  // adjacent parking segments may still be represented by one cluster item,
  // which would make both geometries disappear while cluster bubbles are
  // hidden. This is a plain O(n) scan (no spatial index to rebuild), so
  // excluding the selected parking here — to avoid drawing its zone twice,
  // once here and once via SelectedGeometryLayer below — costs nothing on
  // selection change.
  //
  // Padded (ZONE_VIEWPORT_PAD_RATIO): `viewportBounds` only updates once a
  // pan/zoom gesture SETTLES (onRegionChangeComplete), so a strict bounds check
  // made zones near the edge vanish mid-gesture. A shape is tested by its full
  // extent, so a long kerb line crossing the screen is drawn even when its
  // centre point is off-screen. Shapes and shape-less dots have their own
  // budgets (constants/parkingLod); over budget, the strict viewport wins and
  // the in-view remainder is reported via onTruncated.
  const zoneSelection = useMemo((): ZoneSelection => {
    if (!presentation.showZones) return EMPTY_ZONE_SELECTION;
    const withShape: OsmParking[] = [];
    const withoutShape: OsmParking[] = [];
    for (const p of parkings) {
      if (p.id === selectedParkingId) continue;
      if (hasPolygonGeometry(p.polygon) || hasPolylineGeometry(p.polyline)) withShape.push(p);
      else withoutShape.push(p);
    }
    const budget = zoneRenderBudget(lod);
    // Budgeted in native overlays: "Lines" costs 2 per line side.
    const shapeStyle = presentation.shapeStyle;
    const shapes = selectParkingsForViewport(withShape, viewportBounds, {
      padRatio: ZONE_VIEWPORT_PAD_RATIO,
      budget:   budget.overlays,
      costOf:   (parking) => zoneOverlayCost(parking, shapeStyle),
    });
    const dots = selectParkingsForViewport(withoutShape, viewportBounds, {
      padRatio: ZONE_VIEWPORT_PAD_RATIO, budget: budget.dots, extentOf: pointExtent,
    });
    return {
      shapes:       shapes.items,
      dots:         dots.items,
      hiddenInView: shapes.hiddenInView + dots.hiddenInView,
    };
  }, [parkings, selectedParkingId, viewportBounds, lod, presentation.showZones, presentation.shapeStyle]);

  // Supercluster deliberately ignores tag/geometry-only changes. Resolve each
  // individual marker from the canonical array so a refreshed fee or position
  // is visible without rebuilding the whole spatial index.
  const parkingMap = useMemo(
    () => new Map(parkings.map(parking => [parking.id, parking])),
    [parkings],
  );

  // Markers: every cluster is drawn; single parkings go through the same
  // budgeted selection (strict viewport first) as a safety net. useClustering
  // already keeps the total within MAX_POINT_MARKERS by clustering finer, so in
  // practice nothing is trimmed here.
  const markerSelection = useMemo((): MarkerSelection => {
    if (!presentation.showMarkers) return EMPTY_MARKER_SELECTION;
    const clusters: ClusterItem[] = [];
    const singles: OsmParking[] = [];
    for (const item of clusterItems) {
      if (item.type === 'cluster') { clusters.push(item); continue; }
      // The selected parking is not excluded from clustering's INPUT (see the
      // comment above clusterItems) — skip it here so it isn't drawn twice;
      // its own (larger) marker renders below.
      if (item.data.id === selectedParkingId) continue;
      singles.push(parkingMap.get(item.data.id) ?? item.data);
    }
    const picked = selectParkingsForViewport(singles, viewportBounds, {
      padRatio: CLUSTER_VIEWPORT_PAD_RATIO,
      budget: Math.max(0, MAX_POINT_MARKERS - clusters.length),
      extentOf: pointExtent,
    });
    return { clusters, parkings: picked.items, hiddenInView: picked.hiddenInView };
  }, [presentation.showMarkers, clusterItems, selectedParkingId, parkingMap, viewportBounds]);

  // Report in-view parkings the budgets could not draw — only on change, and
  // through a ref so an inline callback from the screen never re-fires it.
  const hiddenInView = zoneSelection.hiddenInView + markerSelection.hiddenInView;
  const onTruncatedRef = useRef(onTruncated);
  useEffect(() => { onTruncatedRef.current = onTruncated; });
  const reportedHiddenRef = useRef(0);
  useEffect(() => {
    if (reportedHiddenRef.current === hiddenInView) return;
    reportedHiddenRef.current = hiddenInView;
    onTruncatedRef.current?.(hiddenInView);
  }, [hiddenInView]);

  const selectedTone: ParkingTone = selectedParking ? parkingTone(selectedParking) : 'unknown';
  const selectedBaseGeometry = selectedParking
    ? parkingRenderGeometry(selectedParking.tags, selectedPolygon, selectedPolyline)
    : null;
  const selectedRenderGeometry = selectedBaseGeometry && presentation.shapeStyle === 'line'
    ? asLineGeometry(selectedBaseGeometry)
    : selectedBaseGeometry;
  const selectedHasGeometry = Boolean(
    selectedRenderGeometry?.polygon || selectedRenderGeometry?.lines.length,
  );

  return (
    <>
      {/* ── Zone outlines — individual (non-clustered) areas, medium/high LOD ──
       * Solid boundaries (no dashes). Simplified at medium zoom, full at high;
       * skipped entirely at low zoom (markers only). Uses canonical viewport
       * objects instead of cluster output, so nearby street segments cannot
       * disappear merely because their centre points were grouped. The selected
       * zone is drawn separately below. Budgeted per LOD (see zoneSelection).
       */}
      {zoneSelection.shapes.map(p => (
        <ZoneOutline
          key={`zone-${p.id}`}
          parking={p}
          simplified={presentation.simplifyZones}
          shape={presentation.shapeStyle}
          onPress={onPressMarker}
        />
      ))}
      {zoneSelection.dots.map(p => (
        <ParkingDot key={`zone-dot-${p.id}`} parking={p} onPress={onPressMarker} />
      ))}

      {/* ── Markers / clusters (selected parking excluded — rendered below) ────
       * Clusters are always rendered. Single markers are budgeted (a native
       * custom-view marker per parking is expensive); useClustering clusters
       * finer rather than exceed the budget, so nothing is dropped silently.
       */}
      {markerSelection.clusters.map(item => (
        <ClusterMarker
          key={`${item.id}-${item.count}`}
          item={item}
          onPress={onPressCluster}
        />
      ))}
      {markerSelection.parkings.map(parking => {
        if (presentation.pointStyle === 'dot') {
          return <ParkingDot key={`dot-${parking.id}`} parking={parking} onPress={onPressMarker} />;
        }
        return (
          <ParkingMarker
            key={`${parking.id}-${parkingTone(parking)}`}
            parking={parking}
            isSelected={false}
            onPress={onPressMarker}
          />
        );
      })}

      {/* ── Selected parking — persistent overlay (Bug 2) ─────────────────────
       * Rendered from the snapshot above the active layer. The selected zone is
       * highlighted in medium/high; at low zoom only its selected P is shown.
       * The selection persists through pan, zoom, rotate and tilt.
       */}
      {selectedParking && presentation.showSelectedZone && (
        <SelectedGeometryLayer
          // Key by the selected id so switching selection REMOUNTS the whole
          // geometry subtree — this forces the old native Polygon/Polyline to
          // unmount (react-native-maps/Google can otherwise leave a removed
          // polygon on screen), fixing "the old zone doesn't always disappear".
          key={`sel-geom-${selectedParking.id}`}
          parking={selectedParking}
          polygon={selectedPolygon}
          polyline={selectedPolyline}
          visible
          tone={selectedTone}
          shape={presentation.shapeStyle}
        />
      )}
      {/* Zones / lines: a selected parking without a highlighted shape is a
          larger ringed dot — the map never switches to "P" badges. */}
      {selectedParking && presentation.pointStyle === 'dot'
        && (!selectedHasGeometry || !presentation.showSelectedZone) && (
        <ParkingDot key="selected-dot" parking={selectedParking} selected onPress={onPressMarker} />
      )}
      {/* P markers: the selected parking also gets its (larger) badge. */}
      {selectedParking && presentation.pointStyle === 'badge' && (
        <ParkingMarker
          // Stable key — deliberately NOT including selectedParking.id.
          // Keying by id used to remount this marker (unmount+mount native
          // views) on EVERY switch between zones, which was a real chunk of
          // the "micro lag between zones": ParkingMarker's own custom memo
          // comparator already re-renders correctly when the underlying
          // parking/id changes, and its tracksViewChanges effect now re-warms
          // on that same change so the native raster still catches the
          // resulting size/colour update. Unlike SelectedGeometryLayer below,
          // a Marker's content/coordinate updating in place is well-supported
          // by react-native-maps — there's no equivalent "stale native view"
          // bug here to work around.
          key="selected-parking"
          parking={selectedParking}
          isSelected
          onPress={onPressMarker}
        />
      )}
    </>
  );
});
ParkingLayer.displayName = 'ParkingLayer';

const styles = StyleSheet.create({
  cluster: {
    backgroundColor: PARKING_ACCENT_DEEP,
    borderWidth:     2.5,
    borderColor:     '#ffffff',
    justifyContent:  'center',
    alignItems:      'center',
    // No shadow/elevation — on Android elevation drew a gray square behind the
    // circular bubble at some zoom levels. The white border keeps it legible.
  },
  clusterText: { color: '#ffffff', fontWeight: '800' },
  dotWrap: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  dot: { width: 14, height: 14, borderRadius: 7, borderWidth: 2.5, borderColor: '#ffffff' },
  dotSelected: { width: 20, height: 20, borderRadius: 10, borderWidth: 3 },
  dotHalo: { position: 'absolute', width: 28, height: 28, borderRadius: 14 },
});
