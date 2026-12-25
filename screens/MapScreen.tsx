import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  View,
  TouchableOpacity,
  Text,
  StyleSheet,
  Keyboard,
  Platform,
  useWindowDimensions,
} from "react-native";
import MapView, {
  PROVIDER_GOOGLE,
  Marker,
  Callout,
  MapMarker,
  LongPressEvent,
  Region,
} from "react-native-maps";
import * as Location from "expo-location";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import Constants, { ExecutionEnvironment } from "expo-constants";
import { useNavigation as useStackNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { FilterToggle } from "../components/FilterToggle";
import { SearchBar } from "../components/SearchBar";
import { ParkingLayer } from "../components/ParkingLayer";
import { GeometryLoadingBar } from "../components/GeometryLoadingBar";
import { RouteBottomSheet } from "../components/RouteBottomSheet";
import { NearbyParkingList } from "../components/NearbyParkingList";
import { MapViewSheet } from "../components/MapViewSheet";
import { ParkingFocusCard } from "../components/ParkingFocusCard";
import { ParkedCarMarker } from "../components/ParkedCarMarker";
import { ParkingRecommendationCard } from "../components/ParkingRecommendationCard";
import { VoiceSettingsButton } from "../components/VoiceSettingsButton";
import { NAV_BANNER_TOP, NavigationPanel } from "../components/NavigationPanel";
import { NavigationArrow } from "../components/NavigationArrow";
import { NavigationRoute } from "../components/NavigationRoute";
import { NavigationRecenterButton } from "../components/NavigationRecenterButton";
import { AppIcon } from "../components/AppIcon";
import { ButtonLabel } from "../components/ButtonLabel";
import { getCachedParking, loadAreaIntoCache, useMapParkings } from "../hooks/useMapParkings";
import { useGeometryLoader } from "../hooks/useGeometryLoader";
import { useNavigation } from "../hooks/useNavigation";
import { useOverlayFrame } from "../hooks/useOverlayFrame";
import { useCarTracking } from "../hooks/useCarTracking";
import { useRouteProgress } from "../hooks/useRouteProgress";
import { calibrateAppleMapsCamera, useNavigationCamera } from "../hooks/useNavigationCamera";
import { useTripParking } from "../hooks/useTripParking";
import { useParkingStore } from "../store/useParkingStore";
import { OsmParking, LatLng, BBox, RouteInfo, SelectedDestination, RootStackParamList } from "../types/parking";
import { bboxAround, haversineDistance, deltaToZoom, simplifyCoords } from "../utils/geo";
import { coordinateTitle } from "../utils/recentPlaces";
import { addSearchZone, pointInZones } from "../utils/searchZones";
import type { RecentPlace } from "../types/recentPlaces";
import { RECENT_PARKING_LOOKUP_M } from "../constants/recentPlaces";
import { parkingName, parkingDisplayName, parkingKindGroup, parkingKindLabel } from "../utils/parking";
import { miniLegendTones, rankNearbyParkings } from "../utils/nearbyParkings";
import { formatDistance } from "../navigation/format";
import {
  evaluateParking,
  confirmationExpired,
  needsSignCheck,
  parkingFeeInfo,
  parkingMatchesFilter,
  parkingTone,
  sourceLine,
  verdictLine,
} from "../utils/parkingFee";
import {
  APPLE_CALIBRATION_INTERVAL_MS,
  AUTO_SEARCH_DEBOUNCE_MS,
  AUTO_SEARCH_MIN_ZOOM,
  AUTO_STORED_MIN_ZOOM,
  NAV_PARKING_MAX,
  NAV_PARKING_RADIUS_M,
  NAV_PARKING_SHOW_REMAINING_M,
  MAP_LOGO_CLEARANCE,
  MAX_SEARCH_ZONES,
  NEARBY_LIST_HEIGHT,
  NEAR_ME_FRAME_COUNT,
  NEAR_ME_MAX_ITEMS,
  NEAR_ME_RADIUS_M,
  PARKING_FLY_MS,
  PARKING_FOCUS_DELTA,
  PLACE_FLY_MS,
  PLACE_FOCUS_DELTA,
  TRUNCATED_HINT,
  RECENT_HIDDEN_BY_FILTER_HINT,
  USER_FOCUS_DELTA,
} from "../constants/mapUx";
import { t } from "../i18n";
import { formatClock } from "../i18n/format";
import { localizeSavedLabel } from "../utils/savedLabels";
import { ParkingTone, TONE_STYLES, toneForInfo, toneForStatus, FEE_FILTER_LABELS } from "../constants/feeTheme";
import {
  CONTROL_FONT_SIZE, CONTROL_GAP, CONTROL_HEIGHT, CONTROL_RADIUS, MAX_FONT_SCALE_BODY, MAX_FONT_SCALE_CONTROL,
  ROUND_BUTTON_ICON_SIZE, ROUND_BUTTON_SIZE, SCREEN_GUTTER,
} from "../constants/ui";
import { ROUTING_IS_PUBLIC_DEMO } from "../constants/navigation";
import { rememberParking } from "../services/parking/detailsRegistry";
import type { ParkingFeeSummary } from "../components/RouteBottomSheet";
import {
  ParkingAccessCandidate,
  ParkingAccessSource,
  classifyParkingGeometry,
  resolveParkingRouteTarget,
} from "../utils/parkingAccess";
import {
  ParkingAccessContext,
  fetchParkingAccessContext,
} from "../services/overpassService";
import {
  LOD_MEDIUM_MIN_ZOOM,
  ParkingLod,
  getParkingLod,
  zoomFromDelta,
} from "../constants/parkingLod";
import {
  getVisibleTileIds,
  getParkingDataZoom,
  MAX_TILES_PER_VIEWPORT,
} from "../services/parking/parkingTiles";
import { fetchOsrmRoute } from "../services/navigation/osrmNavigation";
import type { NavigationRoute as NavigationRouteModel } from "../types/navigation";

export const MALAGA_REGION = {
  latitude: 36.7213,
  longitude: -4.4214,
  latitudeDelta: 0.09,
  longitudeDelta: 0.06,
};

const RECENTER_BOTTOM_DEFAULT    = 24;
// Every fee tone (free, likely, conditional, paid, unknown, review).
const LEGEND_MAX_TONES           = 6;
// "Colours" legend pill (bottom-left): small on the map, 44 pt with hitSlop.
const LEGEND_PILL_MIN_HEIGHT     = 32;
const LEGEND_PILL_RADIUS         = 14;
const LEGEND_PILL_HIT_SLOP       = 6;
const LEGEND_PILL_ICON_SIZE      = 15;
const LEGEND_DOT_SIZE            = 10;
// Top of the search row (below the safe area the screen already sits in).
const HEADER_TOP                 = 8;
const RECENTER_LIFT_MARGIN       = 12;
const PARKING_ACCESS_LOOKUP_TIMEOUT_MS = 5_000;
// Below this zoom, parking markers hide entirely (Google-Maps-like) — even
// when display is enabled. Matches the fetch threshold (useMapParkings MIN_ZOOM)
// and the default MALAGA_REGION view (~zoom 12) so a Search Parking press from
// the initial camera actually reveals markers; clustering keeps city-zoom dense
// areas to a handful of bubbles, so this is safe without going higher.
const PARKING_MIN_VISIBLE_ZOOM   = 12;

// Stable empty array so gating parking off doesn't allocate a new reference
// every render (which would thrash the Supercluster index memo downstream).
const EMPTY_PARKINGS: OsmParking[] = [];
// Stable map padding for browsing. A NEW object literal each render made
// react-native-maps re-apply padding on every re-render; on iOS Google Maps
// that repeatedly reconfigures the map and drops the native blue "my location"
// dot (the "disappears after a few Search Parking presses" bug). A constant
// reference means the native map is never reconfigured by unrelated re-renders.
// Below the status bar and the two floating rows (search + buttons).
const BROWSING_MAP_PADDING_TOP = 120;
// Notices under "Search this area" hide by themselves after this long (tap = hide now).
const HINT_VISIBLE_MS = 8_000;
// Reduce built-in POI noise while preserving road/place labels needed for
// orientation. FreePark's own parking layer remains the visual focus.
// Expo Go on iOS ships without the Google Maps SDK — PROVIDER_GOOGLE renders a
// blank white map there. Dev/production builds always use Google.
const IS_EXPO_GO_IOS =
  Platform.OS === "ios" &&
  Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

const CLEAN_MAP_STYLE: NonNullable<React.ComponentProps<typeof MapView>['customMapStyle']> = [
  { featureType: 'poi', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.business', elementType: 'labels.text', stylers: [{ visibility: 'off' }] },
  { featureType: 'transit.station', elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
];
const APPLE_POI_CATEGORIES: NonNullable<React.ComponentProps<typeof MapView>['pointsOfInterestFilter']> = [
  'museum', 'theater', 'university', 'school', 'library', 'hospital', 'pharmacy', 'police',
  'landmark', 'nationalMonument', 'castle', 'fortress', 'park', 'beach', 'marina',
  'publicTransport', 'airport', 'stadium', 'hotel', 'postOffice',
];
// The pin's tip marks the place. Google Maps reads `anchor`; Apple Maps ignores
// it and centres the view on the point, so there the pin is lifted by half its
// height (`centerOffset` is ignored by Google Maps).
const PIN_WIDTH = 30;
const PIN_HEIGHT = 40;
const PIN_ANCHOR = { x: 0.5, y: 1 } as const;
const PIN_CENTER_OFFSET = { x: 0, y: -PIN_HEIGHT / 2 } as const;
// Window (ms) after a marker tap during which a map-press for the SAME physical
// tap (iOS fires both) is ignored — deterministic, unlike frame timing.
const MARKER_TAP_GUARD_MS = 350;
// "Parking near me" loads a little beyond its radius (parkings at the edge).
const NEAR_ME_LOAD_MARGIN_M = 200;
// Below this width "Search this area" becomes "Search area".
const NARROW_SCREEN_WIDTH = 360;
const SEARCH_HINT_GAP = 8;
const SEARCH_FIELD_MIN_WIDTH = 150;
const FILTER_PILL_MAX_WIDTH = "42%";
const CALLOUT_MAX_WIDTH = 240;
// Gap between the search row and its dropdown (Recent places, results).
const DROPDOWN_TOP_GAP = 8;
// Route preview framing: space kept between the route and the sheet's top.
const ROUTE_FIT_SHEET_MARGIN = 32;
// Stable empty route coords for the car-tracking hook when not navigating.
const NO_COORDS: LatLng[] = [];

type RoutePreviewState =
  | { kind: 'idle' }
  | { kind: 'building'; destinationId: string }
  | {
      kind: 'ready';
      revision: number;
      destinationId: string;
      destination: LatLng;
      origin: LatLng;
      route: NavigationRouteModel;
      routeInfo: RouteInfo;
    }
  | { kind: 'error'; destinationId: string; message: string };

const IDLE_ROUTE_PREVIEW: RoutePreviewState = { kind: 'idle' };

// Heights of the navigation overlays until they are measured. The camera keeps
// using NAV_TOP_CARD_HEIGHT for its top padding on purpose: following every
// one-/two-line change of the banner would make the map jump.
const NAV_TOP_CARD_HEIGHT    = 110;
// The arrival card shows "car location saved" for a save this recent and close.
const CAR_SAVED_RECENT_MS    = 30 * 60_000;
const CAR_SAVED_NEAR_M       = 80;
const NAV_BOTTOM_BAR_HEIGHT  = 96;
// Space between the trip bar and the card / list above it.
const NAV_OVERLAY_GAP        = 24;

function regionToBBox(r: Region): BBox {
  return {
    south: r.latitude  - r.latitudeDelta  / 2,
    west:  r.longitude - r.longitudeDelta / 2,
    north: r.latitude  + r.latitudeDelta  / 2,
    east:  r.longitude + r.longitudeDelta / 2,
  };
}

function parkingAccessLabel(source: ParkingAccessSource): string {
  switch (source) {
    case 'polygon-center':
      return t('Route to parking zone center');
    case 'explicit-entrance':
      return t('Route to mapped vehicle entrance');
    case 'service-intersection':
      return t('Route to parking driveway');
    case 'service-nearest':
      return t('Route to nearest driveway access');
    case 'street-endpoint':
      return t('Route to start of parking segment');
    case 'boundary-fallback':
      return t('Route to nearest parking boundary');
    default:
      return t('Route to mapped parking point');
  }
}

/** Globe on the layers button: small, the button itself is the tap target. */
const LANGUAGE_BADGE_ICON_SIZE = 12;

// Where the user was looking when the screen went away. A change of language
// draws the whole app again: the map then opens at the same place. Written as
// the map moves — the new screen reads it before the old one is cleaned up.
let lastSeenRegion: Region | null = null;

export const MapScreen: React.FC = () => {
  const [startRegion] = useState<Region>(() => lastSeenRegion ?? MALAGA_REGION);
  // ── OSM parking zone hooks ───────────────────────────────────────────────────
  const {
    parkings,
    loading,
    zoneGeometryLoading,
    fetchError,
    dataNotice,
    loadForRegion,
    showStoredForRegion,
    loadZoneGeometry,
  } = useMapParkings();
  const { geometry, geometryLoading, loadGeometry, clearGeometry } = useGeometryLoader();

  // ── Turn-by-turn navigation (OSRM + expo-location + expo-speech) ─────────────
  const nav = useNavigation();
  const navActive = nav.isActive;
  const carTrackingActive = nav.state.kind === 'navigating';
  // Live mirror of `nav` so the stable marker-tap handler can read it without
  // taking `nav` as a dependency (which would recreate the handler each render).
  const navRef = useRef(nav);
  navRef.current = nav;

  // The map screen has no stack header at all (app/Navigation.tsx): search
  // row, buttons and the navigation banner sit below the status bar themselves.
  const stackNav = useStackNavigation<NativeStackNavigationProp<RootStackParamList, 'Map'>>();

  // ── Refs ─────────────────────────────────────────────────────────────────────
  const mapRef              = useRef<MapView | null>(null);
  const droppedMarkerRef    = useRef<MapMarker | null>(null);
  const searchMarkerRef     = useRef<MapMarker | null>(null);
  // Guard: Marker.onPress and MapView.onPress both fire for the same physical tap
  // on iOS. We set this flag inside handlePressParkingZone so handleMapPress can bail.
  const markerJustTappedRef = useRef(false);
  // Timestamp of the last marker tap — a deterministic window (MARKER_TAP_GUARD_MS)
  // so the map-press for the same physical tap can't cancel a fresh selection even
  // if it arrives a frame or two late (the old requestAnimationFrame flag raced it).
  const markerTapAtRef      = useRef(0);
  // Prevents multiple rapid taps from queuing simultaneous geometry fetches.
  const isProcessingRef     = useRef(false);
  // True while the user has an active pinch/pan gesture on the map (set on
  // every onRegionChange tick, cleared once onRegionChangeComplete fires).
  // Letting an icon tap through mid-gesture races the native bridge and can
  // crash the app outright on Android. Swallowing taps until the gesture
  // actually settles closes that window.
  const isGesturingRef      = useRef(false);
  // Timer that clears isGesturingRef 100 ms after the gesture ends — this
  // post-settle buffer prevents the iOS crash where onRegionChangeComplete
  // fires while the finger is still lifting (the native layer finishes the
  // animation asynchronously).
  const gestureSettleTimer  = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Mirror of viewportBounds held as a ref so handlePressCluster can read the
  // latest value without having viewportBounds in its deps — keeping the
  // callback reference stable prevents all ClusterMarker components from
  // re-rendering on every pan event.
  const viewportBoundsRef   = useRef<BBox>(regionToBBox(startRegion));
  // Latest camera region — the "Search Parking" button fetches for this on
  // demand (parking is never auto-loaded on pan/zoom anymore).
  const lastRegionRef       = useRef<Region>(startRegion);
  const osrmFetchIdRef      = useRef(0);
  const routePreviewAbortRef = useRef<AbortController | null>(null);
  const parkingAccessRequestRef = useRef(0);
  const parkingAccessAbortRef = useRef<AbortController | null>(null);
  const navigationStartPendingRef = useRef(false);
  const parkingAccessContextRef = useRef<{
    parkingId: string;
    context: ParkingAccessContext;
  } | null>(null);
  const userLocationRef = useRef<LatLng | null>(null);
  const recentLookupRef = useRef(0);
  const recentLookupAbortRef = useRef<AbortController | null>(null);

  // ── Search / long-press pin state ────────────────────────────────────────────
  const [searchPin, setSearchPin] = useState<{
    latitude: number;
    longitude: number;
    address: string;
  } | null>(null);

  const [droppedPin, setDroppedPin] = useState<{
    id: number;
    latitude: number;
    longitude: number;
    address: string;
    loading: boolean;
  } | null>(null);

  // ── OSM parking zone state ────────────────────────────────────────────────────
  const [latDelta,          setLatDelta]          = useState(startRegion.latitudeDelta);
  const [viewportBounds,    setViewportBounds]    = useState<BBox>(() => regionToBBox(startRegion));
  // Parking-zone Level of Detail for the settled camera — updated only on
  // onRegionChangeComplete (not per frame) with hysteresis so a zoom hovering on
  // a threshold doesn't flicker. Drives ParkingLayer's geometry rendering and
  // the on-demand geometry fetch. See constants/parkingLod.
  const [lod,               setLod]               = useState<ParkingLod>('low');
  // Keep the ref in sync so handlePressCluster can read the current bounds
  // without capturing viewportBounds in its deps (which would recreate the
  // callback — and re-render every ClusterMarker — on every pan event).
  viewportBoundsRef.current = viewportBounds;
  // Persistent SNAPSHOT of the selected parking (the full OsmParking object), so
  // the selected marker + zone can be rendered from it even if a small camera
  // move re-clusters it or pushes it out of the viewport result (Bug 2). Single
  // source of truth; the id is derived, never stored separately.
  const [selectedParking, setSelectedParking] = useState<OsmParking | null>(null);
  const selectedParkingId = selectedParking?.id ?? null;
  // Live mirror so the stable marker-tap handler can detect a re-tap on the
  // already-selected parking (toggle-off) without depending on selection state.
  const selectedParkingIdRef = useRef<string | null>(null);
  selectedParkingIdRef.current = selectedParkingId;
  const [routePreview, setRoutePreview] = useState<RoutePreviewState>(IDLE_ROUTE_PREVIEW);
  const [selectedDestination, setSelectedDestination] = useState<SelectedDestination | null>(null);
  const [userLocation,        setUserLocation]        = useState<LatLng | null>(null);
  const [locationDenied,      setLocationDenied]      = useState(false);
  const [selectedParkingAccess, setSelectedParkingAccess] =
    useState<ParkingAccessCandidate | null>(null);
  const [parkingAccessLoading, setParkingAccessLoading] = useState(false);
  userLocationRef.current = nav.location?.position ?? userLocation;

  // Parking is rendered only after "Search Parking" is tapped, and ONLY inside
  // the zones that were searched. `searchZones` ACCUMULATES each searched
  // viewport bbox, so previously found parkings stay on the map when you search
  // a new area (they are not replaced), while results stay scoped to the zones
  // you actually searched instead of the whole city. Panning/zooming never
  // clears them.
  const [searchZones, setSearchZones] = useState<BBox[]>([]);

  // Auto-search + first-run focus on the user (see handleRegionChangeComplete).
  const autoSearchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const userMovedMapRef    = useRef(false);
  const focusedOnUserRef   = useRef(startRegion !== MALAGA_REGION);
  const previewingRouteRef = useRef(false);
  const lastCalibrationRef = useRef(0);

  // ── Keyboard state ─────────────────────────────────────────────────────────────
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  // Transient English hint shown under the Search Parking button (e.g. when the
  // camera is zoomed too far out to search) — BUG 8.
  const [searchHint, setSearchHint] = useState<string | null>(null);
  const [truncatedCount, setTruncatedCount] = useState(0);

  // A failed/rate-limited region fetch previously only logged a console.warn —
  // "Search this area" went quiet with no new markers and no feedback,
  // indistinguishable from "we searched and there's genuinely nothing here".
  // Surface it through the same hint pill so a real failure is visible.
  useEffect(() => {
    if (fetchError) setSearchHint(fetchError);
  }, [fetchError]);

  // ── Car tracking + navigation camera ─────────────────────────────────────────
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const routeCoords = nav.route?.points ?? NO_COORDS;
  const navigationEndpoint = nav.route && nav.route.points.length > 0
    ? nav.route.points[nav.route.points.length - 1]
    : nav.destination;

  const car = useCarTracking(nav.location, routeCoords, carTrackingActive);
  const routeSplit = useRouteProgress(routeCoords, car.matchedLocation);

  // Simplify the full OSRM route for RENDERING only (matching still uses the
  // full-detail routeCoords). Hundreds of overview points make Google drop the
  // polyline at far zoom and during camera animations — a simplified line
  // renders reliably everywhere. `routeKey` changes when the route changes, so a
  // reroute fully remounts the polylines (no leftover old line on native).
  const renderRoute = React.useMemo(
    () => (nav.route ? simplifyCoords(nav.route.points, 5) : NO_COORDS),
    [nav.route],
  );
  const previewRenderRoute = React.useMemo(
    () => routePreview.kind === 'ready'
      ? simplifyCoords(routePreview.route.points, 5)
      : NO_COORDS,
    [routePreview],
  );
  const routeKey = `nav-route-${nav.routeRevision}`;

  // ── Driving overlays above the trip bar (one at a time) ───────────────────
  // "Parking near me" list, a tapped parking's card, or the trip card. Their
  // REAL height (measured) keeps the car arrow and the recenter button above
  // them — nothing is drawn under a card.
  const [nearMeOpen, setNearMeOpen] = useState(false);
  // A parking tapped while driving: the camera shows it with a "Drive here" card.
  const [navFocus, setNavFocus] = useState<OsmParking | null>(null);
  const [tripCardHeight, setTripCardHeight] = useState(0);
  const [focusCardHeight, setFocusCardHeight] = useState(0);
  const [nearListHeight, setNearListHeight] = useState(NEARBY_LIST_HEIGHT);
  // Real heights of the instruction banner and the trip bar: both grow with
  // the system font size and with a long street name.
  const [navBannerHeight, setNavBannerHeight] = useState(NAV_TOP_CARD_HEIGHT);
  const [navBarHeight, setNavBarHeight] = useState(NAV_BOTTOM_BAR_HEIGHT);
  const navOverlayHeight = navFocus ? focusCardHeight : nearMeOpen ? nearListHeight : tripCardHeight;
  const navOverlayBottom = insets.bottom + (nav.state.kind === 'arrived' ? 0 : navBarHeight) + NAV_OVERLAY_GAP;

  const mapLayout = React.useMemo(
    () => ({
      width:               windowWidth,
      height:              windowHeight,
      topOverlayHeight:    NAV_TOP_CARD_HEIGHT,
      bottomOverlayHeight: navBarHeight + (navOverlayHeight > 0 ? NAV_OVERLAY_GAP + navOverlayHeight : 0),
      safeAreaTop:         insets.top,
      safeAreaBottom:      insets.bottom,
    }),
    [windowWidth, windowHeight, insets.top, insets.bottom, navOverlayHeight, navBarHeight],
  );

  const camera = useNavigationCamera({
    mapRef,
    layout:                mapLayout,
    carPosition:           car.carPosition,
    carBearing:            car.carBearing,
    matchedSegmentBearing: car.matchedLocation?.bearing ?? null,
    routeCoordinates:      routeCoords,
    navigationActive:      navActive,
    navigationSessionRevision: nav.sessionRevision,
    gpsBearing:            nav.location?.bearingDegrees ?? null,
    speedMps:              nav.location?.speedMps ?? null,
    distanceToNextManeuverMeters:
      nav.state.kind === 'navigating' ? nav.state.distanceToNextManeuverMeters : null,
    remainingDistanceMeters:
      nav.state.kind === 'navigating' ? nav.state.remainingDistanceMeters : null,
    appleMaps:             IS_EXPO_GO_IOS,
  });

  const handleNavigationPanDrag = useCallback(() => {
    camera.enterFreeMode();
    navRef.current.setFollowing(false);
  }, [camera.enterFreeMode]);

  const handleNavigationRecenter = useCallback(() => {
    camera.recenter();
    navRef.current.recenter();
  }, [camera.recenter]);

  // ── Fee filter ────────────────────────────────────────────────────────────────
  // Drives which markers/clusters render, using the SAME shared rule as the API
  // (shared/parking/eligibility): "Free now" accepts only parkings free at the
  // current time for the chosen stay — never unknown or disputed ones — and,
  // unless opted in, only verified ones. Hidden parkings stay in the cache.
  const feeFilter = useParkingStore((s) => s.feeFilter);
  const includeUnverifiedFree = useParkingStore((s) => s.includeUnverifiedFree);
  const minStayMinutes = useParkingStore((s) => s.minStayMinutes);
  const voiceEnabled = useParkingStore((s) => s.voiceEnabled);
  const parkingVoiceEnabled = useParkingStore((s) => s.parkingVoiceEnabled);
  const mapDisplay = useParkingStore((s) => s.mapDisplay);
  const hiddenKinds = useParkingStore((s) => s.hiddenKinds);
  // "Type" filter: kinds the user switched off never reach the map or lists.
  const kindVisible = useCallback(
    (p: OsmParking) => hiddenKinds.length === 0 || !hiddenKinds.includes(parkingKindGroup(p.tags)),
    [hiddenKinds],
  );
  const feeFilterOptions = React.useMemo(
    () => ({ filter: feeFilter, includeUnverifiedFree }),
    [feeFilter, includeUnverifiedFree],
  );
  // Conditional fees change with the clock: re-evaluate once a minute.
  const [clockMs, setClockMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setClockMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const evaluationOptions = React.useMemo(
    () => ({ arrivalMs: clockMs, minStayMinutes, nowMs: clockMs }),
    [clockMs, minStayMinutes],
  );

  // During a trip the screen must stay on: a locked phone puts the app in the
  // background, where FreePark (foreground-only location) cannot guide.
  useEffect(() => {
    if (!navActive) return;
    const tag = 'freepark-trip';
    activateKeepAwakeAsync(tag).catch(() => undefined);
    return () => { deactivateKeepAwake(tag).catch(() => undefined); };
  }, [navActive]);

  const setNavVoiceEnabled = nav.setVoiceEnabled;
  useEffect(() => {
    setNavVoiceEnabled(voiceEnabled);
  }, [voiceEnabled, setNavVoiceEnabled]);

  // ── Trip parking suggestions (active navigation only) ───────────────────────
  const trip = useTripParking({
    nav,
    filter: feeFilterOptions,
    minStayMinutes,
    voiceEnabled: voiceEnabled && parkingVoiceEnabled,
  });
  // Stable (bound controller method) — safe in the marker-tap handler deps.
  const chooseTripParking = trip.chooseParking;
  const tripArrived = trip.status === 'arrived_parking' || trip.status === 'arrived_destination';

  // ── Driving: which parkings are on the map ──────────────────────────────────
  // Nothing while far from the destination (clean guidance view, no leftovers
  // from browsing). Near the destination (or after arrival): the parkings
  // around the DESTINATION. "Parking near me" (P button): around the CAR.
  const [mapViewOpen, setMapViewOpen] = useState(false);
  const openMapView = useCallback(() => setMapViewOpen(true), []);

  // "Where did I park?" — saved on arrival, shown while browsing.
  const parkedCar = useParkingStore((s) => s.parkedCar);
  const carPositionNow = nav.location?.position ?? null;
  const setParkedCar = useParkingStore((s) => s.setParkedCar);
  // "Saved" on the arrival card = a car saved here within the last minutes.
  const carSavedThisTrip = !!parkedCar && !!carPositionNow
    && clockMs - parkedCar.savedAt < CAR_SAVED_RECENT_MS
    && haversineDistance(carPositionNow, parkedCar) < CAR_SAVED_NEAR_M;
  const rememberCar = useCallback(() => {
    const here = navRef.current.location?.position ?? null;
    if (!here) return;
    setParkedCar({
      latitude: here.latitude,
      longitude: here.longitude,
      label: trip.targetParking?.name ?? trip.destinationLabel,
      savedAt: Date.now(),
    });
  }, [setParkedCar, trip.targetParking, trip.destinationLabel]);

  // Show parking that lies inside ANY searched zone, then apply the free/paid
  // filter. Union of accumulated zones → previously found parkings stay; results
  // stay scoped to searched areas (not the whole city). Source/cache untouched.
  const parkingVisible = searchZones.length > 0;
  const visibleParkings = React.useMemo(() => {
    if (searchZones.length === 0) return EMPTY_PARKINGS;
    const inArea = parkings.filter((p) => kindVisible(p) && pointInZones(p.position, searchZones));
    return feeFilter === 'all'
      ? inArea
      : inArea.filter((p) => parkingMatchesFilter(p, feeFilterOptions, evaluationOptions));
  }, [searchZones, parkings, feeFilter, feeFilterOptions, evaluationOptions, kindVisible]);

  // ── Parking rendered on the map ───────────────────────────────────────────────
  // During ACTIVE NAVIGATION we render NO parking markers/clusters/zones (like
  // Google/Apple Maps hide POIs in turn-by-turn). This keeps the guidance view
  // clean and stops the follow-camera from re-clustering thousands of points on
  // every GPS tick (the old flicker/slippage/jank). Only route + arrow +
  // destination pin render while driving.
  //
  // The same declutter applies once a route PREVIEW is being built/shown: with
  // parking markers/zone outlines left on, the selected zone's own blue outline
  // (and any nearby paid zone's orange outline) visually tangles with the route
  // polyline — that was the "looks very bad" clutter. Good map apps hide POIs
  // the moment a route is requested and show only origin + destination + line.
  const previewingRoute =
    !navActive && (routePreview.kind === 'building' || routePreview.kind === 'ready');
  previewingRouteRef.current = previewingRoute;

  // Recomputed per ~100 m of movement, not per GPS tick.
  const carPosition = nav.location?.position ?? null;
  const nearDestination = navActive && !!navigationEndpoint && (
    tripArrived ||
    (nav.state.kind === 'navigating' && nav.state.remainingDistanceMeters <= NAV_PARKING_SHOW_REMAINING_M));
  const navCenter = nearMeOpen && carPosition ? carPosition : nearDestination ? navigationEndpoint : null;
  const navRadius = nearMeOpen ? NEAR_ME_RADIUS_M : NAV_PARKING_RADIUS_M;
  const navCenterKey = navActive && navCenter
    ? `${navCenter.latitude.toFixed(3)},${navCenter.longitude.toFixed(3)},${navRadius}`
    : null;
  const navParkings = React.useMemo(() => {
    if (!navCenterKey) return EMPTY_PARKINGS;
    const [lat, lon, radius] = navCenterKey.split(',').map(Number);
    const center = { latitude: lat, longitude: lon };
    const near: { parking: OsmParking; distance: number }[] = [];
    for (const p of parkings) {
      if (!kindVisible(p)) continue;
      const distance = haversineDistance(center, p.position);
      if (distance > radius) continue;
      if (feeFilter !== 'all' && !parkingMatchesFilter(p, feeFilterOptions, evaluationOptions)) continue;
      near.push({ parking: p, distance });
    }
    // Over the cap, keep the closest ones.
    near.sort((a, b) => a.distance - b.distance);
    return near.slice(0, NAV_PARKING_MAX).map((n) => n.parking);
  }, [navCenterKey, parkings, feeFilter, feeFilterOptions, evaluationOptions, kindVisible]);

  const parkingForMap  = navActive ? navParkings : previewingRoute ? EMPTY_PARKINGS : visibleParkings;
  const selectedForMap = navActive ? navFocus : previewingRoute ? null : selectedParking;
  // The selected shape: loaded on demand while browsing, already known while driving.
  const selectedPolygon  = navActive ? navFocus?.polygon ?? null : geometry?.polygon ?? null;
  const selectedPolyline = navActive ? navFocus?.polyline ?? null : geometry?.polyline ?? null;

  // "Parking near me": the closest parkings around the car, free ones first,
  // ahead of the car before behind it.
  const carHeading = nav.location?.bearingDegrees ?? null;
  const nearMeItems = React.useMemo(() => {
    if (!nearMeOpen || !carPosition) return [];
    return rankNearbyParkings(navParkings, carPosition, {
      radiusMeters: NEAR_ME_RADIUS_M,
      maxItems: NEAR_ME_MAX_ITEMS,
      evaluation: evaluationOptions,
      headingDeg: carHeading,
    });
  // carPosition/heading change every GPS tick; navParkings already moves per ~100 m.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nearMeOpen, navParkings, evaluationOptions]);
  const [nearMeLoading, setNearMeLoading] = useState(false);

  const canNavigate = true;

  // One pill under "Search this area": an error/zoom hint first, then data
  // provenance notices, then an honest empty state for the fee filter.
  const emptyFilterHint = parkingVisible && !loading && feeFilter !== 'all' && visibleParkings.length === 0
    ? feeFilter === 'free' && !includeUnverifiedFree
      ? t('No verified free parking here right now. You can include unverified (OpenStreetMap) data in the filter.')
      : t('No parking here matches "{filter}".', { filter: t(FEE_FILTER_LABELS[feeFilter]) })
    : null;
  const truncatedHint = !navActive && truncatedCount > 0 ? t(TRUNCATED_HINT) : null;
  const hintText = searchHint ?? dataNotice ?? emptyFilterHint ?? truncatedHint;
  // A notice is shown for a few seconds (or until tapped) — it must not sit
  // over the map and its buttons for good.
  const [dismissedHint, setDismissedHint] = useState<string | null>(null);
  // The render budget hid in-view parkings (ParkingLayer reports on change).
  // Back to 0 → a later truncation may show the hint again.
  const handleTruncated = useCallback((hiddenCount: number) => {
    setTruncatedCount(hiddenCount);
    if (hiddenCount === 0) setDismissedHint((d) => (d === t(TRUNCATED_HINT) ? null : d));
  }, []);
  const visibleHint = hintText && hintText !== dismissedHint ? hintText : null;
  // Hide a notice; the one-off Recent-places notice is dropped for good (it
  // must not keep masking the data notices below it).
  const dismissHint = useCallback((hint: string) => {
    setDismissedHint(hint);
    if (hint === t(RECENT_HIDDEN_BY_FILTER_HINT)) {
      setSearchHint((current) => (current === t(RECENT_HIDDEN_BY_FILTER_HINT) ? null : current));
    }
  }, []);
  // Show the "hidden by your filter" notice again, even if dismissed before.
  const showRecentFilterHint = useCallback(() => {
    setDismissedHint((d) => (d === t(RECENT_HIDDEN_BY_FILTER_HINT) ? null : d));
    setSearchHint(t(RECENT_HIDDEN_BY_FILTER_HINT));
  }, []);
  useEffect(() => {
    if (!visibleHint) return;
    const timer = setTimeout(() => dismissHint(visibleHint), HINT_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [visibleHint, dismissHint]);

  const headerFrame = useOverlayFrame();
  // Floating layout, all measured from the safe area (the map is full screen).
  const topRow = insets.top + HEADER_TOP;
  const secondRow = topRow + CONTROL_HEIGHT + CONTROL_GAP;
  // Search dropdowns (Recent, results) end above the keyboard.
  const dropdownMaxHeight = Math.max(
    0,
    windowHeight - keyboardHeight - (topRow + CONTROL_HEIGHT + DROPDOWN_TOP_GAP) - SCREEN_GUTTER,
  );
  const browsingMapPadding = React.useMemo(
    () => ({ top: insets.top + BROWSING_MAP_PADDING_TOP, right: 0, bottom: 0, left: 0 }),
    [insets.top],
  );

  // Mini legend: the colours on screen right now (tap → full explanation).
  const legendTones = React.useMemo(() => {
    const b = viewportBounds;
    const tones = new Set<ParkingTone>();
    for (const p of visibleParkings) {
      if (p.position.latitude < b.south || p.position.latitude > b.north
        || p.position.longitude < b.west || p.position.longitude > b.east) continue;
      tones.add(parkingTone(p, evaluationOptions.nowMs));
      if (tones.size >= LEGEND_MAX_TONES) break;
    }
    return miniLegendTones(tones);
  }, [visibleParkings, viewportBounds, evaluationOptions]);
  // The trip card ("You've arrived…") also shows after navigation ends.
  const tripCardShown = (carTrackingActive || tripArrived) && !nearMeOpen && !navFocus;
  const showLegendPill = parkingVisible && !navActive && !selectedDestination && !previewingRoute
    && keyboardHeight === 0 && !tripCardShown;

  // The destination sheet reports its real height (it grows with Dynamic Type
  // and with the fee rows), so the recenter button always clears it.
  const [sheetHeight, setSheetHeight] = useState(0);
  const recenterLift = Math.max(
    keyboardHeight      > 0 ? keyboardHeight + RECENTER_LIFT_MARGIN : 0,
    selectedDestination     ? sheetHeight    + RECENTER_LIFT_MARGIN : 0,
  );
  // Never lower than the map provider's logo / Apple's "Legal" link.
  const recenterBottom = recenterLift > 0
    ? recenterLift
    : insets.bottom + Math.max(RECENTER_BOTTOM_DEFAULT, MAP_LOGO_CLEARANCE);
  // The data attribution (ODbL) stays visible whenever parking data is drawn:
  // above the destination sheet or the trip card when one is open.
  const attributionLift = Math.max(
    selectedDestination ? sheetHeight + RECENTER_LIFT_MARGIN : 0,
    tripCardShown && tripCardHeight > 0 ? navOverlayBottom + tripCardHeight + RECENTER_LIFT_MARGIN : 0,
  );
  const bottomColumnBottom = attributionLift > 0 ? attributionLift : insets.bottom + MAP_LOGO_CLEARANCE;


  // ── Effects ───────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!navActive && droppedPin && !droppedPin.loading) {
      const timer = setTimeout(() => droppedMarkerRef.current?.showCallout(), 400);
      return () => clearTimeout(timer);
    }
  }, [navActive, droppedPin?.id, droppedPin?.loading]);

  useEffect(() => {
    if (!navActive && searchPin) {
      const timer = setTimeout(() => searchMarkerRef.current?.showCallout(), 500);
      return () => clearTimeout(timer);
    }
  }, [navActive, searchPin]);

  useEffect(() => () => {
    osrmFetchIdRef.current++;
    routePreviewAbortRef.current?.abort();
    parkingAccessRequestRef.current++;
    parkingAccessAbortRef.current?.abort();
  }, []);

  // Location permission + live tracking for routing. Grabs a fast one-shot fix
  // via getCurrentPositionAsync FIRST (watchPositionAsync can take many seconds
  // to emit its first sample — that lag was the "Waiting for location…" the
  // bottom sheet got stuck on), then subscribes for live updates.
  useEffect(() => {
    // Turn-by-turn owns a BestForNavigation watcher. Do not keep a second native
    // subscription alive in parallel; browsing tracking resumes after End.
    if (navActive) return;
    let sub: Location.LocationSubscription | null = null;
    let cancelled = false;
    (async () => {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        if (!cancelled) setLocationDenied(true);
        return;
      }
      // Permission granted but location services switched off: say so instead
      // of waiting forever for a fix.
      const servicesOn = await Location.hasServicesEnabledAsync().catch(() => true);
      if (!cancelled) setLocationDenied(!servicesOn);
      if (!servicesOn) return;
      try {
        const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        if (!cancelled) {
          const here = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
          setUserLocation(here);
          // First launch: show the streets around the user (zones visible,
          // parkings load by themselves) — unless they already moved the map.
          if (!focusedOnUserRef.current && !userMovedMapRef.current) {
            focusedOnUserRef.current = true;
            mapRef.current?.animateToRegion(
              { ...here, latitudeDelta: USER_FOCUS_DELTA, longitudeDelta: USER_FOCUS_DELTA },
              800,
            );
          }
        }
      } catch {
        /* one-shot fix failed — the watcher below still provides a position */
      }
      const nextSub = await Location.watchPositionAsync(
        { accuracy: Location.Accuracy.Balanced, distanceInterval: 10 },
        (loc) => {
          if (cancelled) return;
          setUserLocation({ latitude: loc.coords.latitude, longitude: loc.coords.longitude });
        },
      );
      if (cancelled) {
        nextSub.remove();
      } else {
        sub = nextSub;
      }
    })().catch(() => {
      // Permission/location APIs can reject during backgrounding or teardown.
    });
    return () => { cancelled = true; sub?.remove(); };
  }, [navActive]);

  // On-demand location acquisition — used by "Start Route" and the sheet's
  // "Enable location" retry. Requests permission if needed and resolves a fresh
  // fix without waiting for the watcher. Returns null (never throws) if the
  // user has denied access, so the caller can fall back gracefully.
  const ensureUserLocation = useCallback(async (): Promise<LatLng | null> => {
    if (userLocation) return userLocation;
    try {
      let { status } = await Location.getForegroundPermissionsAsync();
      if (status !== "granted") {
        status = (await Location.requestForegroundPermissionsAsync()).status;
      }
      if (status !== "granted") { setLocationDenied(true); return null; }
      setLocationDenied(false);
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      const loc = { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
      setUserLocation(loc);
      return loc;
    } catch {
      return null;
    }
  }, [userLocation]);

  const handleBrowseRecenter = useCallback(async () => {
    const location = userLocation ?? await ensureUserLocation();
    mapRef.current?.animateToRegion(
      location
        ? { ...location, latitudeDelta: 0.01, longitudeDelta: 0.01 }
        : MALAGA_REGION,
      650,
    );
  }, [ensureUserLocation, userLocation]);

  const clearRoutePreview = useCallback(() => {
    osrmFetchIdRef.current++;
    routePreviewAbortRef.current?.abort();
    routePreviewAbortRef.current = null;
    setRoutePreview(IDLE_ROUTE_PREVIEW);
  }, []);

  // Single source of truth for clearing the current parking/destination
  // selection and any route state built for it. One stable helper used by the
  // map-press, the close control, the re-tap toggle, the filter and the
  // "selection no longer exists" guard — so the selected marker, selected zone,
  // selected paid parking and the info sheet can never drift out of sync.
  const clearSelection = useCallback(() => {
    clearRoutePreview();
    // A Recent parking still being looked up must not reopen over a new choice.
    recentLookupRef.current++;
    recentLookupAbortRef.current?.abort();
    recentLookupAbortRef.current = null;
    parkingAccessRequestRef.current++;
    parkingAccessAbortRef.current?.abort();
    parkingAccessAbortRef.current = null;
    parkingAccessContextRef.current = null;
    setSelectedParking(null);
    setSelectedDestination(null);
    setSelectedParkingAccess(null);
    setParkingAccessLoading(false);
    clearGeometry();
  }, [clearGeometry, clearRoutePreview]);

  // Once parking is displayed AND the LOD calls for zone outlines (medium/high),
  // fetch full ring geometry for the on-screen zones that don't have it yet — in
  // one batched request. Gated by parkingVisible so it never fires while markers
  // are hidden (no display = no geometry pulls). Iterates the filtered
  // `visibleParkings` so paid zones aren't fetched while on Free Only.
  useEffect(() => {
    // Prefetch shortly before the visual switch so users never zoom into an
    // empty map. The existing LOD hysteresis keeps the actual mode stable.
    const shouldPrefetch = zoomFromDelta(latDelta) >= LOD_MEDIUM_MIN_ZOOM - 0.6;
    if (navActive || !parkingVisible || !shouldPrefetch || mapDisplay !== 'zones') return;
    const visibleIds = visibleParkings
      .filter(p =>
        !p.polygon && !p.polyline &&
        p.position.latitude  >= viewportBounds.south && p.position.latitude  <= viewportBounds.north &&
        p.position.longitude >= viewportBounds.west  && p.position.longitude <= viewportBounds.east,
      )
      .map(p => p.id);
    if (visibleIds.length) loadZoneGeometry(visibleIds);
  }, [navActive, parkingVisible, latDelta, visibleParkings, viewportBounds, loadZoneGeometry, mapDisplay]);

  // The filter just hid the selected parking — clear the whole selection so
  // nothing points at a spot the filter no longer renders (the stale selected-id
  // + geometry was the filter-toggle crash). Source data/cache is untouched;
  // switching back to All parking simply lets it be re-selected.
  useEffect(() => {
    if (!selectedParking) return;
    const feeOk = feeFilter === 'all' || parkingMatchesFilter(selectedParking, feeFilterOptions, evaluationOptions);
    if (feeOk && kindVisible(selectedParking)) return;
    clearSelection();
  }, [feeFilter, feeFilterOptions, evaluationOptions, selectedParking, clearSelection, kindVisible]);

  // Guard: if the selected parking is no longer present in the canonical dataset
  // (e.g. the parking cache was cleared), drop the stale selection so the sheet
  // and highlight never reference a spot that doesn't exist anymore.
  useEffect(() => {
    if (!selectedParking) return;
    if (!parkings.some(p => p.id === selectedParking.id)) clearSelection();
  }, [parkings, selectedParking, clearSelection]);

  // Keyboard listeners: lift the recenter button above the keyboard while it is open.
  useEffect(() => {
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";

    const showSub = Keyboard.addListener(showEvent, (e) =>
      setKeyboardHeight(e.endCoordinates?.height ?? 0),
    );
    const hideSub = Keyboard.addListener(hideEvent, () => setKeyboardHeight(0));

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // ── Map event handlers ────────────────────────────────────────────────────────

  // Parking fetch + display for a viewport. "button": the user asked (hints
  // explain why nothing happens when zoomed out). "auto": the map settled at
  // street level — parkings appear without pressing anything. loadForRegion
  // keeps its own coverage/cooldown guards, so repeated calls over an area
  // that is already loaded are cheap no-ops (no request storm).
  const searchRegion = useCallback((region: Region, mode: 'button' | 'auto') => {
    const zoom = deltaToZoom(region.latitudeDelta);
    if (zoom < PARKING_MIN_VISIBLE_ZOOM) {
      if (mode === 'button') setSearchHint(t('Zoom in to search this area.'));
      return;
    }
    // Deterministic tile guard: a viewport spanning too many data tiles is too
    // large to fetch/render sensibly — ask the user to zoom in instead of
    // pulling thousands of objects.
    const bbox  = regionToBBox(region);
    const tiles = getVisibleTileIds(bbox, getParkingDataZoom(zoom));
    if (tiles.length === 0 || tiles.length >= MAX_TILES_PER_VIEWPORT) {
      if (mode === 'button') setSearchHint(t('Zoom in to search this area.'));
      return;
    }
    if (mode === 'button') setSearchHint(null);
    // Accumulate this viewport as a new search zone (keeping earlier finds).
    // Merged (never dropped) beyond the cap: earlier finds stay on the map.
    setSearchZones((prev) => {
      const next = addSearchZone(prev, regionToBBox(region), MAX_SEARCH_ZONES);
      return next.length === prev.length && next.every((b, i) => b === prev[i]) ? prev : next;
    });
    loadForRegion(region, mapDisplay === 'zones');
  }, [loadForRegion, mapDisplay]);

  // Zoomed out: the parkings stored in the app appear at once (clusters),
  // without asking a public server for a whole city.
  const showStoredParkings = useCallback((region: Region) => {
    if (!showStoredForRegion(region)) return;
    setSearchZones((prev) => {
      const next = addSearchZone(prev, regionToBBox(region), MAX_SEARCH_ZONES);
      return next.length === prev.length && next.every((b, i) => b === prev[i]) ? prev : next;
    });
  }, [showStoredForRegion]);

  // Switching to "Zones" loads the shapes for what is on screen right away.
  const previousDisplayRef = useRef(mapDisplay);
  useEffect(() => {
    if (previousDisplayRef.current === mapDisplay) return;
    previousDisplayRef.current = mapDisplay;
    if (mapDisplay === 'zones' && !navActive && searchZones.length > 0) {
      searchRegion(lastRegionRef.current, 'auto');
    }
  }, [mapDisplay, navActive, searchZones.length, searchRegion]);

  const handleRegionChangeComplete = useCallback((
    region: Region,
    details?: { isGesture?: boolean },
  ) => {
    // 100 ms post-settle buffer: on iOS, onRegionChangeComplete fires while
    // the native animation is still winding down. Clearing isGesturingRef
    // immediately lets a marker tap race the bridge's cleanup and crash the app.
    if (gestureSettleTimer.current) clearTimeout(gestureSettleTimer.current);
    gestureSettleTimer.current = setTimeout(() => {
      isGesturingRef.current = false;
    }, 100);
    // Keep clustering + zone-outline visibility tracking the camera, but do NOT
    // fetch parking on move — the user pulls new data explicitly via the
    // "Search Parking" button (see handleSearchParking). This is what stops the
    // constant Overpass churn that drove the jank/crashes during browsing.
    lastRegionRef.current = region;
    if (!navActive) lastSeenRegion = region;
    if (details?.isGesture === true) userMovedMapRef.current = true;
    // Apple Maps: learn its altitude ↔ zoom ratio from the flat browsing map,
    // so the navigator can zoom in like Google Maps (see useNavigationCamera).
    if (IS_EXPO_GO_IOS && !navActive && Date.now() - lastCalibrationRef.current > APPLE_CALIBRATION_INTERVAL_MS) {
      lastCalibrationRef.current = Date.now();
      void calibrateAppleMapsCamera(mapRef.current, region);
    }
    // Street level, browsing: load what is on screen without a button press.
    if (autoSearchTimerRef.current) clearTimeout(autoSearchTimerRef.current);
    const settledZoom = zoomFromDelta(region.latitudeDelta);
    if (!navActive && !previewingRouteRef.current && deltaToZoom(region.latitudeDelta) >= AUTO_STORED_MIN_ZOOM) {
      const load = settledZoom >= AUTO_SEARCH_MIN_ZOOM
        ? () => searchRegion(region, 'auto')
        : () => showStoredParkings(region);
      autoSearchTimerRef.current = setTimeout(load, AUTO_SEARCH_DEBOUNCE_MS);
    }
    setLatDelta(region.latitudeDelta);
    setViewportBounds(regionToBBox(region));
    // Recompute the parking-zone LOD from the settled zoom, carrying the previous
    // level so a zoom sitting on a threshold doesn't flip back and forth
    // (hysteresis lives in getParkingLod). Settled-region only — never per frame.
    setLod(prev => getParkingLod(region.latitudeDelta, prev));
    // Parking display is scoped to the captured search zone and is intentionally
    // NOT cleared on pan/zoom, so the searched parkings never vanish when the map
    // moves. A fresh "Search Parking" press re-scopes to the new viewport.
    //
    // Let the nav camera decide if this was a genuine user gesture (→ free mode).
    camera.handleRegionChangeComplete(details?.isGesture);
    if (details?.isGesture === true && navActive) {
      navRef.current.setFollowing(false);
    }
  }, [camera.handleRegionChangeComplete, navActive, searchRegion, showStoredParkings]);

  useEffect(() => () => {
    if (autoSearchTimerRef.current) clearTimeout(autoSearchTimerRef.current);
  }, []);

  // Opened again at an earlier place: draw its parkings without a map move.
  const handleMapReady = useCallback(() => {
    if (startRegion !== MALAGA_REGION) handleRegionChangeComplete(startRegion);
  }, [startRegion, handleRegionChangeComplete]);

  // "Search this area" — also works zoomed out (down to PARKING_MIN_VISIBLE_ZOOM).
  const handleSearchParking = useCallback(() => {
    searchRegion(lastRegionRef.current, 'button');
  }, [searchRegion]);

  const trackMapHeading = camera.handleRegionChange;
  // Marks the gesture as "in flight" on every frame the camera moves.
  const handleRegionChange = useCallback(() => {
    isGesturingRef.current = true;
    trackMapHeading();
  }, [trackMapHeading]);

  // Map tap on an empty area: clears the selection, pins and route state.
  // Ignores the map-press that iOS fires for the SAME physical tap as a marker
  // press — both the immediate flag and a deterministic time window, so a
  // fresh selection can't be cancelled by its own tap (Problem 4).
  const handleMapPress = useCallback(() => {
    if (markerJustTappedRef.current || Date.now() - markerTapAtRef.current < MARKER_TAP_GUARD_MS) return;
    Keyboard.dismiss();
    setDroppedPin(null);
    setSearchPin(null);
    clearSelection();
  }, [clearSelection]);

  const addRecentPlace = useParkingStore((s) => s.addRecentPlace);

  // Drops the red pin and opens its destination sheet. Shared by the
  // long-press (address still loading) and a Recent pin (title known).
  const dropPinAt = useCallback((latitude: number, longitude: number, title: string, loading: boolean) => {
    clearSelection();
    setSearchPin(null);
    const id = Date.now();
    setDroppedPin({ id, latitude, longitude, loading, address: loading ? t('Searching…') : title });
    setSelectedDestination({ id: `pin-${id}`, type: 'pin', title, position: { latitude, longitude } });
    return id;
  }, [clearSelection]);

  // Long-press: drops a pin, sets it as navigation destination, reverse-geocodes
  // the address and keeps the pin in Recent (coordinates if there is no address).
  const handleLongPress = useCallback(async (e: LongPressEvent) => {
    const { latitude, longitude } = e.nativeEvent.coordinate;
    const coordTitle = coordinateTitle(latitude, longitude);
    console.log('[MapScreen] long-press pin placed at:', coordTitle);
    const newId = dropPinAt(latitude, longitude, coordTitle, true);
    const pinId = `pin-${newId}`;

    try {
      const [place] = await Location.reverseGeocodeAsync({ latitude, longitude });
      const addr = place
        ? `${place.street || ''} ${place.streetNumber || ''}`.trim() || coordTitle
        : coordTitle;
      setDroppedPin((prev) =>
        prev?.id === newId ? { ...prev, address: addr, loading: false } : prev,
      );
      setSelectedDestination((prev) =>
        prev?.id === pinId ? { ...prev, title: addr } : prev,
      );
      addRecentPlace({ kind: 'pin', title: addr, latitude, longitude });
      console.log('[MapScreen] long-press pin geocoded:', addr);
    } catch {
      setDroppedPin((prev) =>
        prev?.id === newId ? { ...prev, address: coordTitle, loading: false } : prev,
      );
      addRecentPlace({ kind: 'pin', title: coordTitle, latitude, longitude });
    }
  }, [dropPinAt, addRecentPlace]);

  // Shows a place (address) with its pin and destination sheet.
  const showPlace = useCallback((lat: number, lon: number, title: string) => {
    clearSelection();
    setDroppedPin(null);
    setSearchPin({ latitude: lat, longitude: lon, address: title });
    setSelectedDestination({
      id:       `search-${lat}-${lon}`,
      type:     'search',
      title,
      position: { latitude: lat, longitude: lon },
    });
    mapRef.current?.animateToRegion(
      { latitude: lat, longitude: lon, latitudeDelta: PLACE_FOCUS_DELTA, longitudeDelta: PLACE_FOCUS_DELTA },
      PLACE_FLY_MS,
    );
  }, [clearSelection]);

  // Search result selected: places a pin, sets navigation destination,
  // animates the camera and keeps the address in Recent.
  const handleLocationSelect = useCallback(
    (lat: number, lon: number, addr?: string) => {
      const title = addr || coordinateTitle(lat, lon);
      console.log('[MapScreen] search result selected:', title);
      showPlace(lat, lon, title);
      addRecentPlace({ kind: 'search', title, latitude: lat, longitude: lon });
    },
    [showPlace, addRecentPlace],
  );

  // Resolve the route target without blocking selection. Full geometry refines
  // a polygon selection to its exact centre; point objects may still use nearby
  // mapped entrances and driveways.
  const refineParkingAccess = useCallback(async (parking: OsmParking) => {
    const requestId = ++parkingAccessRequestRef.current;
    parkingAccessAbortRef.current?.abort();
    const ctrl = new AbortController();
    parkingAccessAbortRef.current = ctrl;
    parkingAccessContextRef.current = null;
    setParkingAccessLoading(true);

    const applyCandidate = (candidate: ParkingAccessCandidate | null) => {
      if (!candidate || requestId !== parkingAccessRequestRef.current || ctrl.signal.aborted) return;
      setSelectedParkingAccess(candidate);
      setSelectedDestination((current) =>
        current?.type === 'parking' && current.id === parking.id
          ? { ...current, position: candidate.position }
          : current,
      );
    };

    try {
      const loadedGeometry = await loadGeometry(parking);
      if (requestId !== parkingAccessRequestRef.current || ctrl.signal.aborted) return;

      const detailedParking: OsmParking = {
        ...parking,
        polygon: loadedGeometry?.polygon ?? parking.polygon,
        polyline: loadedGeometry?.polyline ?? parking.polyline,
      };
      const reference = userLocationRef.current ?? parking.position;
      applyCandidate(resolveParkingRouteTarget({ ...detailedParking, reference }));

      const geometryKind = classifyParkingGeometry(detailedParking);
      if (geometryKind === 'street' || geometryKind === 'area') return;

      const accessCtrl = new AbortController();
      const abortAccessLookup = () => accessCtrl.abort();
      const accessTimer = setTimeout(
        () => accessCtrl.abort(),
        PARKING_ACCESS_LOOKUP_TIMEOUT_MS,
      );
      ctrl.signal.addEventListener('abort', abortAccessLookup, { once: true });
      try {
        const context = await fetchParkingAccessContext(detailedParking, accessCtrl.signal);
        if (requestId === parkingAccessRequestRef.current && !ctrl.signal.aborted) {
          parkingAccessContextRef.current = { parkingId: parking.id, context };
        }
        applyCandidate(resolveParkingRouteTarget({
          ...detailedParking,
          explicitEntrances: context.entrances,
          serviceWays: context.serviceWays,
          reference: userLocationRef.current ?? reference,
        }));
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return;
        // The local boundary/endpoint remains a usable fallback.
      } finally {
        clearTimeout(accessTimer);
        ctrl.signal.removeEventListener('abort', abortAccessLookup);
      }
    } finally {
      if (requestId === parkingAccessRequestRef.current) {
        parkingAccessAbortRef.current = null;
        setParkingAccessLoading(false);
      }
    }
  }, [loadGeometry]);

  // OSM parking marker (free "P" or paid "€") tapped: selects it and opens the
  // info sheet, re-tapping the selected one toggles it off. Stable identity — it
  // reads nav + the selected id from refs, so it never needs to be recreated
  // (which would otherwise churn every marker/outline that takes it as onPress).
  const showParkedCar = useCallback(() => {
    if (!parkedCar) return;
    const car = { latitude: parkedCar.latitude, longitude: parkedCar.longitude };
    if (userLocation && haversineDistance(userLocation, car) > 60) {
      mapRef.current?.fitToCoordinates([userLocation, car], {
        edgePadding: { top: 200, bottom: 220, left: 60, right: 60 },
        animated: true,
      });
    } else {
      mapRef.current?.animateToRegion({ ...car, latitudeDelta: 0.004, longitudeDelta: 0.004 }, 600);
    }
  }, [parkedCar, userLocation]);

  const handlePressParkedCar = useCallback(() => {
    if (!parkedCar) return;
    const saved = t('Saved at {time}', { time: formatClock(new Date(parkedCar.savedAt)) });
    const distance = userLocation
      ? ` · ${t('{distance} from you', { distance: formatDistance(haversineDistance(userLocation, parkedCar)) })}`
      : '';
    Alert.alert(t('Your car'), `${localizeSavedLabel(parkedCar.label)}\n${saved}${distance}`, [
      { text: t('Forget'), style: 'destructive', onPress: () => setParkedCar(null) },
      { text: 'OK', style: 'cancel' },
    ]);
  }, [parkedCar, userLocation, setParkedCar]);

  // ── Driving: look at a parking, drive to it, parkings near me ─────────────
  const { focusOn: cameraFocusOn, recenter: cameraRecenter, showPoints: cameraShowPoints } = camera;
  const focusNavParking = useCallback((parking: OsmParking) => {
    setNavFocus(parking);
    cameraFocusOn(parking.position);
    navRef.current.setFollowing(false);
  }, [cameraFocusOn]);

  const backToDriving = useCallback(() => {
    setNavFocus(null);
    setNearMeOpen(false);
    cameraRecenter();
    navRef.current.recenter();
  }, [cameraRecenter]);

  const driveToParking = useCallback((parking: OsmParking) => {
    const access = resolveParkingRouteTarget({ ...parking, reference: userLocationRef.current ?? parking.position });
    const info = parkingFeeInfo(parking);
    void chooseTripParking({
      id: parking.id,
      name: parkingDisplayName(parking),
      position: parking.position,
      target: access?.position ?? parking.entrance ?? parking.position,
      status: info.status,
      verified: info.verified,
      confidence: info.confidence,
    });
    backToDriving();
  }, [chooseTripParking, backToDriving]);

  const nearMeFramedRef = useRef(false);
  const openNearMe = useCallback(() => {
    const here = navRef.current.location?.position;
    if (!here) return;
    setNavFocus(null);
    setNearMeOpen(true);
    nearMeFramedRef.current = false;
    // The shipped snapshot answers at once; live data follows when reachable.
    setNearMeLoading(true);
    loadAreaIntoCache(bboxAround(here, NEAR_ME_RADIUS_M + NEAR_ME_LOAD_MARGIN_M))
      .catch(() => undefined)
      .finally(() => setNearMeLoading(false));
  }, []);

  // Frame the car and the nearest parkings once per "near me" opening.
  useEffect(() => {
    if (!nearMeOpen || navFocus || nearMeFramedRef.current || !carPosition) return;
    if (nearMeItems.length === 0 && nearMeLoading) return;
    nearMeFramedRef.current = true;
    cameraShowPoints(
      [carPosition, ...nearMeItems.slice(0, NEAR_ME_FRAME_COUNT).map((item) => item.parking.position)],
      NEARBY_LIST_HEIGHT,
    );
  }, [nearMeOpen, navFocus, nearMeItems, nearMeLoading, carPosition, cameraShowPoints]);

  const closeNavFocus = useCallback(() => {
    setNavFocus(null);
    if (nearMeOpen) {
      nearMeFramedRef.current = false; // re-frame the list's parkings
    } else {
      cameraRecenter();
      navRef.current.recenter();
    }
  }, [nearMeOpen, cameraRecenter]);

  // Leaving navigation closes the driving overlays (state adjusted during
  // render when navActive flips — no extra effect pass).
  const [overlaysNavActive, setOverlaysNavActive] = useState(navActive);
  if (overlaysNavActive !== navActive) {
    setOverlaysNavActive(navActive);
    if (!navActive) {
      setNearMeOpen(false);
      setNavFocus(null);
    }
  }

  // Open a parking's destination sheet. No tap guards: Recent places calls it
  // while the camera is still flying there (a tap would be ignored then).
  const selectParking = useCallback((parking: OsmParking) => {
    const immediateAccess = resolveParkingRouteTarget({
      ...parking,
      reference: userLocationRef.current ?? parking.position,
    });
    const dest: SelectedDestination = {
      id:       parking.id,
      type:     'parking',
      title:    parkingName(parking),
      position: immediateAccess?.position ?? parking.position,
    };
    setSelectedParking(parking);
    setSelectedParkingAccess(immediateAccess);
    setSelectedDestination(dest);
    clearRoutePreview();
    void refineParkingAccess(parking);

    console.log('[MapScreen] info sheet opening for parking:', dest.title);
  }, [refineParkingAccess, clearRoutePreview]);

  const handlePressParkingZone = useCallback((parking: OsmParking) => {
    if (isProcessingRef.current || isGesturingRef.current) return;
    isProcessingRef.current = true;
    setTimeout(() => { isProcessingRef.current = false; }, 500);

    // Deterministic guard so the map-press for this same physical tap can't clear
    // the selection we're about to set (Problem 4).
    markerJustTappedRef.current = true;
    markerTapAtRef.current = Date.now();
    requestAnimationFrame(() => { markerJustTappedRef.current = false; });

    // Driving: show the tapped parking (camera + card) — the driver confirms
    // with "Drive here", like tapping a place in Google Maps while navigating.
    if (navRef.current.isActive) {
      focusNavParking(parking);
      return;
    }

    // Re-tap on the already-selected parking → toggle the selection off.
    if (selectedParkingIdRef.current === parking.id) {
      console.log('[MapScreen] parking re-tapped — clearing selection:', parking.id);
      clearSelection();
      return;
    }

    console.log('[MapScreen] parking marker tapped:', parking.id);
    selectParking(parking);
  }, [selectParking, clearSelection, focusNavParking]);

  // Long-press WHILE navigating → drop a new destination and reroute instantly,
  // so the driver can chain to a next stop without leaving navigation.
  const handleNavLongPress = useCallback((e: LongPressEvent) => {
    const { latitude, longitude } = e.nativeEvent.coordinate;
    console.log('[MapScreen] reroute to long-press point during navigation:', latitude, longitude);
    clearSelection();
    setSearchPin(null);
    setDroppedPin(null);
    nav.start({ latitude, longitude });
  }, [clearSelection, nav]);

  // Cluster tapped: zoom in to break the cluster apart.
  // Reads bounds from viewportBoundsRef (not state) so this callback is stable
  // across pans — preventing every ClusterMarker from re-rendering each time
  // the camera moves.
  const handlePressCluster = useCallback((position: LatLng) => {
    if (isGesturingRef.current) return;
    const bounds = viewportBoundsRef.current;
    mapRef.current?.animateToRegion(
      {
        latitude:       position.latitude,
        longitude:      position.longitude,
        latitudeDelta:  (bounds.north - bounds.south) * 0.5,
        longitudeDelta: (bounds.east  - bounds.west)  * 0.5,
      },
      400,
    );
  }, []); // stable — reads viewport from ref at call time

  // ── Bottom sheet handlers ─────────────────────────────────────────────────────
  // Committing to a destination (preview or trip) keeps it in Recent: a parking
  // only then — not on a plain tap — and an address/pin moves to the top.
  const recordDestinationUse = useCallback((destination: SelectedDestination) => {
    if (destination.type === 'parking') {
      if (!selectedParking || selectedParking.id !== destination.id) return;
      addRecentPlace({
        kind: 'parking',
        title: parkingDisplayName(selectedParking),
        latitude: selectedParking.position.latitude,
        longitude: selectedParking.position.longitude,
        parkingId: selectedParking.id,
      });
      return;
    }
    addRecentPlace({
      kind: destination.type,
      title: destination.title,
      latitude: destination.position.latitude,
      longitude: destination.position.longitude,
    });
  }, [selectedParking, addRecentPlace]);

  // Stage one builds and fits the complete route without starting guidance.
  // Stage two reuses that exact route for turn-by-turn navigation.
  const handlePreviewRoute = useCallback(async () => {
    if (!selectedDestination || parkingAccessLoading) return;
    const destination = { ...selectedDestination.position };
    const destinationId = selectedDestination.id;
    recordDestinationUse(selectedDestination);
    const requestId = ++osrmFetchIdRef.current;
    routePreviewAbortRef.current?.abort();
    const ctrl = new AbortController();
    routePreviewAbortRef.current = ctrl;
    setRoutePreview({ kind: 'building', destinationId });

    const origin = userLocation ?? await ensureUserLocation();
    if (requestId !== osrmFetchIdRef.current || ctrl.signal.aborted) return;
    if (!origin) {
      routePreviewAbortRef.current = null;
      setRoutePreview({
        kind: 'error',
        destinationId,
        message: t('Could not determine your location'),
      });
      return;
    }

    try {
      const result = await fetchOsrmRoute(origin, destination, ctrl.signal);
      if (requestId !== osrmFetchIdRef.current || ctrl.signal.aborted) return;
      setRoutePreview({
        kind: 'ready',
        revision: requestId,
        destinationId,
        destination,
        origin,
        route: result.navigationRoute,
        routeInfo: result.routeInfo,
      });
      mapRef.current?.fitToCoordinates(result.polyline, {
        edgePadding: {
          top: insets.top + 150,
          bottom: insets.bottom + sheetHeight + ROUTE_FIT_SHEET_MARGIN,
          left: 36,
          right: 36,
        },
        animated: true,
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      if (requestId !== osrmFetchIdRef.current || ctrl.signal.aborted) return;
      setRoutePreview({
        kind: 'error',
        destinationId,
        message: error instanceof Error ? error.message : t('Route unavailable'),
      });
    } finally {
      if (routePreviewAbortRef.current === ctrl) routePreviewAbortRef.current = null;
    }
  }, [
    selectedDestination,
    parkingAccessLoading,
    userLocation,
    ensureUserLocation,
    insets.top,
    insets.bottom,
    recordDestinationUse,
    sheetHeight,
  ]);

  const beginTrip = trip.beginTrip;

  // What the trip assistant needs to know about the chosen destination.
  const tripPlanFor = useCallback((position: LatLng) => {
    if (!selectedDestination) return null;
    return {
      position,
      label: selectedDestination.title,
      kind: selectedDestination.type === 'parking' ? 'parking' as const : 'place' as const,
      parkingId: selectedDestination.type === 'parking' ? selectedDestination.id : undefined,
    };
  }, [selectedDestination]);

  const handleStartRoute = useCallback(() => {
    if (routePreview.kind !== 'ready' || navigationStartPendingRef.current) return;
    navigationStartPendingRef.current = true;
    const { destination, route } = routePreview;
    if (selectedDestination) recordDestinationUse(selectedDestination);
    const plan = tripPlanFor(destination);
    if (plan) beginTrip(plan);
    clearRoutePreview();
    void nav.startPrepared(destination, route).finally(() => {
      navigationStartPendingRef.current = false;
    });
  }, [routePreview, clearRoutePreview, nav, beginTrip, tripPlanFor, selectedDestination, recordDestinationUse]);

  // One tap from the destination sheet: route + GPS + parking assistant.
  const handleStartTrip = useCallback(() => {
    if (!selectedDestination || parkingAccessLoading || navigationStartPendingRef.current) return;
    navigationStartPendingRef.current = true;
    const destination = { ...selectedDestination.position };
    recordDestinationUse(selectedDestination);
    const plan = tripPlanFor(destination);
    if (plan) beginTrip(plan);
    clearRoutePreview();
    void nav.start(destination).finally(() => {
      navigationStartPendingRef.current = false;
    });
  }, [selectedDestination, parkingAccessLoading, tripPlanFor, beginTrip, clearRoutePreview, nav, recordDestinationUse]);

  // Show a parking's zone and its destination sheet (used by Recent places).
  const focusParkingOnMap = useCallback((parking: OsmParking) => {
    mapRef.current?.animateToRegion(
      { ...parking.position, latitudeDelta: PARKING_FOCUS_DELTA, longitudeDelta: PARKING_FOCUS_DELTA },
      PARKING_FLY_MS,
    );
    selectParking(parking);
  }, [selectParking]);

  // A parking the filters show right now (else the selection would be dropped
  // at once by the "filter hid the selected parking" guard above).
  const parkingShownNow = useCallback((parking: OsmParking) =>
    kindVisible(parking)
      && (feeFilter === 'all' || parkingMatchesFilter(parking, feeFilterOptions, evaluationOptions)),
  [kindVisible, feeFilter, feeFilterOptions, evaluationOptions]);

  // Recent parking: open it from the map cache; otherwise load its area (the
  // shipped snapshot answers at once) and, if it is still unknown or hidden by
  // the filters, show its saved point as a place titled with its name.
  const showRecentParking = useCallback((place: RecentPlace) => {
    const parkingId = place.parkingId;
    if (!parkingId) return;
    const showSavedPoint = () => showPlace(place.latitude, place.longitude, localizeSavedLabel(place.title));
    const openIfShown = (parking: OsmParking | null): boolean => {
      if (!parking || !parkingShownNow(parking)) return false;
      if (selectedParkingIdRef.current !== parking.id) {
        focusParkingOnMap(parking);
      } else {
        mapRef.current?.animateToRegion(
          { ...parking.position, latitudeDelta: PARKING_FOCUS_DELTA, longitudeDelta: PARKING_FOCUS_DELTA },
          PARKING_FLY_MS,
        );
      }
      return true;
    };
    setSearchPin(null);
    setDroppedPin(null);
    // Known but hidden by the filters: say so, and show its saved point.
    const showHidden = () => { showSavedPoint(); showRecentFilterHint(); };
    const cached = getCachedParking(parkingId);
    if (openIfShown(cached)) return;
    if (cached) { showHidden(); return; }

    clearSelection();
    mapRef.current?.animateToRegion(
      { latitude: place.latitude, longitude: place.longitude, latitudeDelta: PARKING_FOCUS_DELTA, longitudeDelta: PARKING_FOCUS_DELTA },
      PARKING_FLY_MS,
    );
    const requestId = ++recentLookupRef.current;
    const ctrl = new AbortController();
    recentLookupAbortRef.current = ctrl;
    loadAreaIntoCache(
      bboxAround({ latitude: place.latitude, longitude: place.longitude }, RECENT_PARKING_LOOKUP_M),
      ctrl.signal,
    )
      .catch(() => undefined)
      .then(() => {
        if (requestId !== recentLookupRef.current || ctrl.signal.aborted) return;
        recentLookupAbortRef.current = null;
        const loaded = getCachedParking(parkingId);
        if (openIfShown(loaded)) return;
        if (loaded) showHidden();
        else showSavedPoint();
      })
      .catch(() => undefined);
    // The shipped snapshot is merged synchronously by loadAreaIntoCache: open
    // it now; the live answer still refreshes the cache but opens nothing.
    if (openIfShown(getCachedParking(parkingId))) recentLookupRef.current++;
  }, [parkingShownNow, focusParkingOnMap, showPlace, clearSelection, showRecentFilterHint]);

  // "Recent" entry tapped under the search field.
  const handleRecentSelect = useCallback((place: RecentPlace) => {
    Keyboard.dismiss();
    if (place.kind === 'parking') {
      showRecentParking(place);
      return;
    }
    if (place.kind === 'search') {
      handleLocationSelect(place.latitude, place.longitude, localizeSavedLabel(place.title));
      return;
    }
    // A pin keeps its saved title — no new reverse-geocoding.
    dropPinAt(place.latitude, place.longitude, localizeSavedLabel(place.title), false);
    mapRef.current?.animateToRegion(
      { latitude: place.latitude, longitude: place.longitude, latitudeDelta: PLACE_FOCUS_DELTA, longitudeDelta: PLACE_FOCUS_DELTA },
      PLACE_FLY_MS,
    );
    addRecentPlace({ kind: 'pin', title: place.title, latitude: place.latitude, longitude: place.longitude });
  }, [showRecentParking, handleLocationSelect, dropPinAt, addRecentPlace]);

  // Re-attempt navigation to the same destination after a recoverable error.
  const handleRetryNavigation = useCallback(() => {
    if (nav.destination) nav.start(nav.destination);
  }, [nav]);

  const handleOpenDetails = useCallback(() => {
    if (!selectedParking) return;
    rememberParking(selectedParking);
    stackNav.navigate('ParkingDetails', { parkingId: selectedParking.id });
  }, [selectedParking, stackNav]);

  // Fee summary for the bottom sheet, from the shared rules at the current time.
  const selectedFeeSummary = React.useMemo((): ParkingFeeSummary | null => {
    if (!selectedParking) return null;
    const { info, evaluation } = evaluateParking(selectedParking, evaluationOptions);
    // An expired confirmation is shown like "not verified" (same as the details screen).
    const tone = TONE_STYLES[
      confirmationExpired(info, evaluation) && info.access !== 'customers' ? 'likely' : toneForInfo(info)
    ];
    return {
      label: t(tone.label),
      badgeBg: tone.badgeBg,
      badgeText: tone.badgeText,
      verdict: verdictLine(evaluation, info.access),
      source: sourceLine(info, evaluationOptions.nowMs),
      warn: needsSignCheck(info, evaluation),
    };
  }, [selectedParking, evaluationOptions]);

  const handleCloseSheet = useCallback(() => {
    clearSelection();
    setSearchPin(null);
    setDroppedPin(null);
  }, [clearSelection]);

  return (
    <View style={styles.container}>
      <MapView
        ref={mapRef}
        style={styles.map}
        // Google Maps engine on BOTH iOS and Android (never Apple Maps). The
        // native SDK key is injected via app.config.js from
        // EXPO_PUBLIC_GOOGLE_MAPS_API_KEY. Expo Go on iOS has no Google Maps SDK
        // (renders a blank map), so there we fall back to the default provider.
        provider={IS_EXPO_GO_IOS ? undefined : PROVIDER_GOOGLE}
        customMapStyle={CLEAN_MAP_STYLE}
        // Apple Maps (Expo Go on iOS): keep landmarks for orientation but drop
        // its own parking "P" icons (and shop clutter) — FreePark's parkings
        // are the only parking marks on the map, like CLEAN_MAP_STYLE on Google.
        pointsOfInterestFilter={APPLE_POI_CATEGORIES}
        initialRegion={startRegion}
        onMapReady={handleMapReady}
        showsUserLocation={!carTrackingActive || !car.carPosition}
        showsMyLocationButton={false}
        onLongPress={navActive ? handleNavLongPress : handleLongPress}
        onPress={navActive ? undefined : handleMapPress}
        onPanDrag={navActive ? handleNavigationPanDrag : undefined}
        onRegionChange={handleRegionChange}
        onRegionChangeComplete={handleRegionChangeComplete}
        // Stable reference while browsing (BROWSING_MAP_PADDING) — a fresh object
        // each render made iOS Google Maps re-apply padding and drop the native
        // user-location dot after a few searches (Problem 3).
        mapPadding={navActive ? camera.mapPadding : browsingMapPadding}
      >
        {/* OSM parking clusters/markers + selected zone. Hidden entirely during
            active navigation (parkingForMap / selectedForMap go empty) so the
            guidance view stays clean and the follow-camera never re-clusters. */}
        <ParkingLayer
          parkings={parkingForMap}
          selectedParking={selectedForMap}
          latitudeDelta={latDelta}
          viewportBounds={viewportBounds}
          onPressMarker={handlePressParkingZone}
          onPressCluster={handlePressCluster}
          selectedPolygon={selectedPolygon}
          selectedPolyline={selectedPolyline}
          lod={lod}
          display={mapDisplay}
          onTruncated={handleTruncated}
        />

        {/* ── Active turn-by-turn navigation overlays ─────────────────────────── */}
        {/* Premium layered route (casing + accent + highlight); only the part
            ahead of the car is drawn, and nothing after arrival (without a
            tracked car the whole driven route would come back). */}
        {navActive && nav.route && nav.state.kind !== 'arrived' && (
          <NavigationRoute
            key={routeKey}
            route={renderRoute}
            completed={routeSplit.completed}
          />
        )}
        {/* Red destination pin — marks where the driver is heading (parking is
            hidden during navigation, so this is the only destination marker). */}
        {navActive && navigationEndpoint && (
          <Marker
            // Key by coordinate so a reroute remounts the pin at the new point
            // (and it re-rasterises), fixing the "tapped point disappears" case.
            key={`nav-dest-${navigationEndpoint.latitude.toFixed(5)},${navigationEndpoint.longitude.toFixed(5)}`}
            coordinate={navigationEndpoint}
            anchor={PIN_ANCHOR}
            centerOffset={PIN_CENTER_OFFSET}
          >
            <CustomPinView color="#EF4444" />
          </Marker>
        )}
        {/* Recommended parking during a trip (green-blue pin). It marks a parking
            AREA — FreePark does not know whether a space is free right now. */}
        {navActive && trip.suggestions && trip.recommendation && (
          <Marker
            key={`trip-rec-${trip.recommendation.candidate.id}`}
            coordinate={trip.recommendation.candidate.position}
            anchor={PIN_ANCHOR}
            centerOffset={PIN_CENTER_OFFSET}
            zIndex={14}
          >
            <CustomPinView color={TONE_STYLES[toneForStatus(trip.recommendation.candidate.status)].accent} />
          </Marker>
        )}
        {/* Single premium navigation arrow — smooth movement (AnimatedRegion) +
            rotation. Rendered once the first fix arrives; updated in place. */}
        {carTrackingActive && car.carPosition && (
          <NavigationArrow
            key={`nav-car-${nav.routeRevision}`}
            coordinate={car.animatedCoordinate}
            rotation={car.rotation}
            mapHeading={camera.mapHeading}
          />
        )}

        {/* Full preview stays in browsing mode until the user explicitly starts. */}
        {!navActive && routePreview.kind === 'ready' && (
          <NavigationRoute
            key={`preview-route-${routePreview.destinationId}-${routePreview.revision}`}
            route={previewRenderRoute}
            completed={NO_COORDS}
          />
        )}

        {/* Destination pin for a previewed PARKING route. Parking markers/zones
            are hidden while previewingRoute (see parkingForMap/selectedForMap
            above), so this is the only marker for that destination — matching
            the clean origin-dot + destination-pin look of mainstream map apps.
            Search/dropped-pin destinations already render their own pin below,
            so this only covers the 'parking' case to avoid a duplicate. */}
        {previewingRoute && selectedDestination?.type === 'parking' && (
          <Marker
            key={`preview-dest-${selectedDestination.id}`}
            coordinate={selectedDestination.position}
            anchor={PIN_ANCHOR}
            centerOffset={PIN_CENTER_OFFSET}
            zIndex={15}
          >
            <CustomPinView color="#EF4444" />
          </Marker>
        )}

        {/* The saved car ("where did I park?") — browsing only. */}
        {!navActive && parkedCar && (
          <ParkedCarMarker
            coordinate={{ latitude: parkedCar.latitude, longitude: parkedCar.longitude }}
            onPress={handlePressParkedCar}
          />
        )}

        {/* Search result pin */}
        {!navActive && searchPin && (
          <Marker
            key={`search-${searchPin.latitude}`}
            ref={searchMarkerRef}
            coordinate={{ latitude: searchPin.latitude, longitude: searchPin.longitude }}
            anchor={PIN_ANCHOR}
            centerOffset={PIN_CENTER_OFFSET}
          >
            <CustomPinView color="#EF4444" />
            <Callout>
              <View style={styles.callout}>
                <Text style={styles.calloutText} numberOfLines={3} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                  {searchPin.address}
                </Text>
                <Text style={styles.coordsText} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                  {searchPin.latitude.toFixed(6)}, {searchPin.longitude.toFixed(6)}
                </Text>
              </View>
            </Callout>
          </Marker>
        )}

        {/* Long-press dropped pin with reverse-geocoded address */}
        {!navActive && droppedPin && (
          <Marker
            key={`drop-${droppedPin.id}`}
            ref={droppedMarkerRef}
            coordinate={{ latitude: droppedPin.latitude, longitude: droppedPin.longitude }}
            anchor={PIN_ANCHOR}
            centerOffset={PIN_CENTER_OFFSET}
          >
            <CustomPinView color="#EF4444" />
            <Callout>
              {/* Text only — never a spinner inside a Marker/Callout. While
                  reverse-geocoding, `address` already reads "Searching…". */}
              <View style={styles.callout}>
                <Text style={styles.calloutText} numberOfLines={3} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                  {droppedPin.address}
                </Text>
                {!droppedPin.loading && (
                  <Text style={styles.coordsText} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                    {droppedPin.latitude.toFixed(6)}, {droppedPin.longitude.toFixed(6)}
                  </Text>
                )}
              </View>
            </Callout>
          </Marker>
        )}
      </MapView>

      {/* Bottom-left column, above the map provider's logo: the colour legend
          pill (tap → Map view sheet with every colour explained) and the data
          attribution (ODbL / source licences) while parking data is shown —
          lifted above the destination sheet / trip card when one is open. */}
      {parkingVisible && !navActive && (
        <View
          style={[
            styles.bottomLeftColumn,
            {
              bottom: bottomColumnBottom,
              maxWidth: windowWidth - 2 * SCREEN_GUTTER - ROUND_BUTTON_SIZE - CONTROL_GAP,
            },
          ]}
          pointerEvents="box-none"
        >
          {showLegendPill && (
            <TouchableOpacity
              style={styles.legendPill}
              onPress={openMapView}
              hitSlop={LEGEND_PILL_HIT_SLOP}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={t('What the colours mean')}
            >
              {legendTones.map((tone) => (
                <View key={tone} style={[styles.legendDot, { backgroundColor: TONE_STYLES[tone].accent }]} />
              ))}
              <ButtonLabel style={styles.legendPillText}>{t('Colours')}</ButtonLabel>
              <AppIcon name="information-circle-outline" size={LEGEND_PILL_ICON_SIZE} color="#64748B" />
            </TouchableOpacity>
          )}
          <View style={styles.attribution} pointerEvents="none">
            <Text style={styles.attributionText} numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE_CONTROL}>
              {t('Parking data © OpenStreetMap contributors')}
            </Text>
          </View>
        </View>
      )}

      {/* Thin animated bar at screen top — visible during any fetch */}
      <GeometryLoadingBar visible={geometryLoading || zoneGeometryLoading || loading} top={insets.top} />
      {/* Map-browsing UI — hidden entirely while turn-by-turn navigation runs
          (the NavigationPanel owns the screen then). */}
      {/* Search chrome — hidden while a route is being previewed/built so the
          map stays focused on origin → destination, the same way mainstream
          map apps collapse search UI once directions are requested. The
          RouteBottomSheet's close (X) brings it back. */}
      {!navActive && !previewingRoute && (
        <>
          {/* Header: search bar + free/all filter toggle */}
          <View style={[styles.headerWrapper, headerFrame, { top: topRow }]}>
            <View style={styles.searchBox}>
              <SearchBar
                onLocationSelect={handleLocationSelect}
                onClear={() => setSearchPin(null)}
                onRecentSelect={handleRecentSelect}
                dropdownMaxHeight={dropdownMaxHeight}
                dropdownWidth={windowWidth - headerFrame.left - headerFrame.right}
              />
            </View>
            <View style={styles.filterBox}>
              <FilterToggle count={visibleParkings.length} />
            </View>
          </View>

          {/* Map view (Zones / Lines / P markers + language + colour legend) — right edge,
              under the search row, like the layers button of Google Maps. */}
          <TouchableOpacity
            style={[styles.roundButton, styles.mapViewButton, { top: secondRow }]}
            onPress={openMapView}
            accessibilityRole="button"
            accessibilityLabel={t('Map view: zones, lines or P markers, colour legend and language')}
          >
            <AppIcon name="layers-outline" size={ROUND_BUTTON_ICON_SIZE} color="#0878F9" />
            {/* The language is chosen here too: a globe is understood in any language. */}
            <View style={styles.languageBadge} pointerEvents="none">
              <AppIcon name="globe-outline" size={LANGUAGE_BADGE_ICON_SIZE} color="#FFFFFF" />
            </View>
          </TouchableOpacity>

          {parkedCar && (
            <TouchableOpacity
              style={[styles.roundButton, styles.parkedCarButton, { top: secondRow }]}
              onPress={showParkedCar}
              onLongPress={handlePressParkedCar}
              accessibilityRole="button"
              accessibilityLabel={t('Show my parked car')}
            >
              <AppIcon name="car" size={ROUND_BUTTON_ICON_SIZE} color="#0F172A" />
            </TouchableOpacity>
          )}

          {/* Manual "Search Parking" — the only trigger that pulls new Overpass
              data. Always visible directly under the search bar; the search
              results dropdown (higher zIndex) overlays it while typing. */}
          <View style={[styles.searchParkingWrapper, { top: secondRow }]} pointerEvents="box-none">
            <TouchableOpacity
              style={[styles.searchParkingBtn, loading && styles.searchParkingBtnBusy]}
              onPress={handleSearchParking}
              activeOpacity={0.85}
              disabled={loading}
              accessibilityRole="button"
              accessibilityLabel={t('Search this area')}
            >
              <SearchAreaIcon color={loading ? '#7EB1FA' : '#0878F9'} />
              <ButtonLabel style={styles.searchParkingText} fit>
                {t(loading ? 'Searching…' : windowWidth < NARROW_SCREEN_WIDTH ? 'Search area' : 'Search this area')}
              </ButtonLabel>
            </TouchableOpacity>
          </View>
          {/* Notices get the full width under the button (the button's column
              between the round buttons is too narrow for a sentence). */}
          {visibleHint && (
            <TouchableOpacity
              style={[styles.searchHintBox, headerFrame, { top: secondRow + CONTROL_HEIGHT + SEARCH_HINT_GAP }]}
              onPress={() => dismissHint(visibleHint)}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel={t('{hint} Tap to hide.', { hint: visibleHint })}
            >
              <Text style={styles.searchHintText} numberOfLines={3} maxFontSizeMultiplier={MAX_FONT_SCALE_BODY}>
                {visibleHint}
              </Text>
            </TouchableOpacity>
          )}
        </>
      )}

      {!navActive && (
        <>
          {!selectedDestination && keyboardHeight === 0 && (
            <VoiceSettingsButton bottom={recenterBottom + ROUND_BUTTON_SIZE + CONTROL_GAP} />
          )}

          {/* Recenter — bottom right; lifts above the keyboard and/or the bottom info panel */}
          <View style={[styles.recenterContainer, { bottom: recenterBottom }]}>
            <TouchableOpacity
              style={styles.recenterButton}
              onPress={handleBrowseRecenter}
              accessibilityRole="button"
              accessibilityLabel={t('Recenter map')}
            >
              <AppIcon name="locate-outline" size={ROUND_BUTTON_ICON_SIZE} color="#0878F9" />
            </TouchableOpacity>
          </View>

          {/* Universal destination + routing bottom sheet */}
          <RouteBottomSheet
            destination={selectedDestination}
            parkingFee={selectedDestination?.type === 'parking' ? selectedFeeSummary : null}
            onOpenDetails={selectedDestination?.type === 'parking' ? handleOpenDetails : undefined}
            routingNote={ROUTING_IS_PUBLIC_DEMO ? t('Public OSRM demo — development only') : null}
            parkingAccessLabel={
              selectedDestination?.type === 'parking' && selectedParkingAccess
                ? parkingAccessLabel(selectedParkingAccess.source)
                : null
            }
            parkingAccessLoading={
              selectedDestination?.type === 'parking' && parkingAccessLoading
            }
            previewStatus={routePreview.kind}
            routeInfo={routePreview.kind === 'ready' ? routePreview.routeInfo : null}
            userLocation={userLocation}
            canNavigate={canNavigate}
            routeError={routePreview.kind === 'error' ? routePreview.message : null}
            locationDenied={locationDenied}
            onPreviewRoute={handlePreviewRoute}
            onStartRoute={handleStartRoute}
            onStartTrip={handleStartTrip}
            onRequestLocation={ensureUserLocation}
            onClose={handleCloseSheet}
            onHeightChange={setSheetHeight}
          />
        </>
      )}

      {/* A new language draws the app again (an open place card closes), so it is
          not offered during a trip. */}
      <MapViewSheet
        visible={mapViewOpen}
        onClose={() => setMapViewOpen(false)}
        showLanguage={!navActive && !tripArrived}
      />

      {/* Driving: "Parking near me" — right edge under the instruction banner
          (where Google Maps keeps its search button while navigating). */}
      {navActive && carTrackingActive && !nearMeOpen && !navFocus && !tripArrived && (
        <TouchableOpacity
          style={[styles.nearMeButton, { top: insets.top + NAV_BANNER_TOP + navBannerHeight + CONTROL_GAP }]}
          onPress={openNearMe}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={t('Parking near me')}
        >
          <View style={styles.pSign}><Text style={styles.pSignText}>P</Text></View>
          <ButtonLabel style={styles.nearMeText}>{t('Parking|button')}</ButtonLabel>
        </TouchableOpacity>
      )}

      {navActive && nearMeOpen && !navFocus && (
        <NearbyParkingList
          items={nearMeItems}
          title={t('Parking near you')}
          loading={nearMeLoading}
          bottom={navOverlayBottom}
          onSelect={focusNavParking}
          onGo={driveToParking}
          goLabel={t('Drive')}
          legend={miniLegendTones(nearMeItems.map((item) => item.tone))}
          onLegendPress={openMapView}
          onClose={backToDriving}
          onHeightChange={setNearListHeight}
          emptyText={t('No parking known within {radius} m — keep driving and try again.', { radius: NEAR_ME_RADIUS_M })}
        />
      )}

      {navActive && navFocus && (
        <ParkingFocusCard
          name={parkingDisplayName(navFocus)}
          kindLabel={parkingKindLabel(navFocus.tags)}
          tone={parkingTone(navFocus, evaluationOptions.nowMs)}
          verdict={verdictLine(
            evaluateParking(navFocus, evaluationOptions).evaluation,
            parkingFeeInfo(navFocus, evaluationOptions.nowMs).access,
          )}
          distanceFromCar={carPosition ? haversineDistance(carPosition, navFocus.position) : null}
          walkToDestination={trip.destinationIsParking || !trip.destinationPosition
            ? null
            : haversineDistance(navFocus.position, trip.destinationPosition)}
          isTarget={trip.targetParking?.id === navFocus.id}
          bottom={navOverlayBottom}
          onHeightChange={setFocusCardHeight}
          onDrive={() => driveToParking(navFocus)}
          onClose={closeNavFocus}
        />
      )}

      {/* Floating recenter button — only in free mode; restores following, car
          below centre, road ahead up. Sits above the bottom trip bar + safe area. */}
      {navActive && camera.cameraMode === 'free' && !nearMeOpen && !navFocus && (
        <NavigationRecenterButton
          onPress={handleNavigationRecenter}
          bottom={navOverlayBottom + (navOverlayHeight > 0 ? navOverlayHeight + CONTROL_GAP : 0)}
        />
      )}

      {/* Trip parking suggestion — above the trip bar, never blocking it. */}
      {(carTrackingActive || tripArrived) && !nearMeOpen && !navFocus && (
        <ParkingRecommendationCard
          trip={trip}
          onRememberCar={rememberCar}
          carSaved={carSavedThisTrip}
          onShowNearby={openNearMe}
          bottom={navOverlayBottom}
          onHeightChange={setTripCardHeight}
        />
      )}

      {/* Turn-by-turn navigation overlay (top banner + trip bar + status/errors) */}
      <NavigationPanel
        state={nav.state}
        onStop={nav.stop}
        onToggleMute={nav.toggleMute}
        onRecenter={handleNavigationRecenter}
        onRetry={handleRetryNavigation}
        hideArrived={tripArrived}
        onBannerHeight={setNavBannerHeight}
        onBarHeight={setNavBarHeight}
      />
    </View>
  );
};

const CustomPinView = ({ color }: { color: string }) => (
  <View style={pinStyles.container}>
    <View style={[pinStyles.head, { backgroundColor: color }]}>
      <View style={pinStyles.dot} />
    </View>
    <View style={[pinStyles.needle, { backgroundColor: color }]} />
  </View>
);

const SearchAreaIcon = ({ color }: { color: string }) => (
  <View style={searchAreaIconStyles.container}>
    <View style={[searchAreaIconStyles.ring, { borderColor: color }]} />
    <View style={[searchAreaIconStyles.dot, { backgroundColor: color }]} />
    <View style={[searchAreaIconStyles.tickVertical, searchAreaIconStyles.tickTop, { backgroundColor: color }]} />
    <View style={[searchAreaIconStyles.tickVertical, searchAreaIconStyles.tickBottom, { backgroundColor: color }]} />
    <View style={[searchAreaIconStyles.tickHorizontal, searchAreaIconStyles.tickLeft, { backgroundColor: color }]} />
    <View style={[searchAreaIconStyles.tickHorizontal, searchAreaIconStyles.tickRight, { backgroundColor: color }]} />
  </View>
);

const styles = StyleSheet.create({
  container: { flex: 1 },
  map: { flex: 1 },
  // `top` comes from the safe area at render time (topRow / secondRow).
  headerWrapper: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "flex-start",
    zIndex: 100,
  },
  // The search field keeps room for its placeholder; the filter pill takes at
  // most about a third of the row (its label is one short word).
  searchBox: { flex: 1, minWidth: SEARCH_FIELD_MIN_WIDTH, zIndex: 110 },
  filterBox: { marginLeft: CONTROL_GAP, maxWidth: FILTER_PILL_MAX_WIDTH, zIndex: 100 },
  searchParkingWrapper: {
    position: "absolute",
    left: SCREEN_GUTTER + ROUND_BUTTON_SIZE + CONTROL_GAP,
    right: SCREEN_GUTTER + ROUND_BUTTON_SIZE + CONTROL_GAP,
    alignItems: "center",
    zIndex: 80,
  },
  searchParkingBtn: {
    minHeight: CONTROL_HEIGHT,
    maxWidth: "100%",
    backgroundColor: "#FFFFFF",
    borderRadius: CONTROL_RADIUS,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "rgba(15, 23, 42, 0.08)",
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.14,
    shadowRadius: 8,
    elevation: 5,
  },
  searchParkingBtnBusy: { opacity: 0.72 },
  searchParkingText: {
    color: "#0878F9",
    fontSize: CONTROL_FONT_SIZE,
    fontWeight: "600",
  },
  searchHintBox: {
    position: "absolute",
    zIndex: 80,
    backgroundColor: "#FEF3C7",
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  searchHintText: { color: "#92400E", fontSize: 12, fontWeight: "600", textAlign: "center" },
  // `bottom` / `maxWidth` come from the safe area and window width at render.
  bottomLeftColumn: {
    position: "absolute",
    left: SCREEN_GUTTER,
    alignItems: "flex-start",
    gap: 6,
  },
  legendPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    maxWidth: "100%",
    minHeight: LEGEND_PILL_MIN_HEIGHT,
    borderRadius: LEGEND_PILL_RADIUS,
    paddingHorizontal: 10,
    backgroundColor: "#FFFFFF",
    shadowColor: "#0F172A",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.16,
    shadowRadius: 5,
    elevation: 4,
  },
  legendDot: { width: LEGEND_DOT_SIZE, height: LEGEND_DOT_SIZE, borderRadius: LEGEND_DOT_SIZE / 2 },
  legendPillText: { fontSize: 13, fontWeight: "700", color: "#334155" },
  attribution: {
    maxWidth: "100%",
    backgroundColor: "rgba(255,255,255,0.75)",
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  attributionText: { fontSize: 10, color: "#334155" },
  recenterContainer: { position: "absolute", right: SCREEN_GUTTER },
  roundButton: {
    position: "absolute",
    right: SCREEN_GUTTER,
    width: ROUND_BUTTON_SIZE,
    height: ROUND_BUTTON_SIZE,
    borderRadius: ROUND_BUTTON_SIZE / 2,
    backgroundColor: "white",
    alignItems: "center",
    justifyContent: "center",
    elevation: 4,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
  mapViewButton: { zIndex: 70 },
  languageBadge: {
    position: "absolute", right: -2, bottom: -2, padding: 2, borderRadius: LANGUAGE_BADGE_ICON_SIZE,
    backgroundColor: "#0878F9", borderWidth: 1.5, borderColor: "#FFFFFF",
  },
  parkedCarButton: { left: SCREEN_GUTTER, right: undefined, zIndex: 70 },
  nearMeButton: {
    position: "absolute",
    right: SCREEN_GUTTER,
    minHeight: CONTROL_HEIGHT,
    borderRadius: CONTROL_RADIUS,
    paddingLeft: 8,
    paddingRight: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "white",
    zIndex: 10001,
    elevation: 6,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
  nearMeText: { fontSize: CONTROL_FONT_SIZE, fontWeight: "800", color: "#0F172A" },
  pSign: {
    width: 28, height: 28, borderRadius: 7, backgroundColor: "#1A73E8",
    alignItems: "center", justifyContent: "center",
  },
  pSignText: { color: "#FFFFFF", fontSize: 18, fontWeight: "900", marginTop: -1 },
  recenterButton: {
    backgroundColor: "white",
    width: ROUND_BUTTON_SIZE,
    height: ROUND_BUTTON_SIZE,
    borderRadius: ROUND_BUTTON_SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
    elevation: 4,
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
  callout: {
    padding: 10,
    backgroundColor: "white",
    borderRadius: 10,
    minWidth: 140,
    maxWidth: CALLOUT_MAX_WIDTH,
    alignItems: "center",
    justifyContent: "center",
  },
  calloutText: {
    fontSize: 13,
    fontWeight: "bold",
    color: "#1F2937",
    textAlign: "center",
  },
  coordsText: {
    fontSize: 11,
    color: "#6B7280",
    marginTop: 2,
    textAlign: "center",
  },
});

const searchAreaIconStyles = StyleSheet.create({
  container: {
    width: 20,
    height: 20,
    position: "relative",
  },
  ring: {
    position: "absolute",
    left: 5,
    top: 5,
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 1.5,
  },
  dot: {
    position: "absolute",
    left: 8.5,
    top: 8.5,
    width: 3,
    height: 3,
    borderRadius: 1.5,
  },
  tickVertical: {
    position: "absolute",
    left: 9.25,
    width: 1.5,
    height: 5,
    borderRadius: 1,
  },
  tickTop: { top: 0 },
  tickBottom: { bottom: 0 },
  tickHorizontal: {
    position: "absolute",
    top: 9.25,
    width: 5,
    height: 1.5,
    borderRadius: 1,
  },
  tickLeft: { left: 0 },
  tickRight: { right: 0 },
});

const pinStyles = StyleSheet.create({
  container: { alignItems: "center", width: PIN_WIDTH, height: PIN_HEIGHT },
  head: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: "white",
    alignItems: "center",
    justifyContent: "center",
  },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "white" },
  needle: { width: 4, height: 12, marginTop: -3, borderRadius: 2 },
});
