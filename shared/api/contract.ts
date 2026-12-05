import { GeoPoint } from '../geo';
import { ArrivalEvaluation, FeeFilter } from '../parking/eligibility';
import { ParkingKind, ResolvedFeeInfo } from '../parking/model';

// ─── FreePark HTTP API contract (v1) ──────────────────────────────────────────
// The ONE definition of what the server returns and the app consumes. Server
// handlers are typed against these interfaces and the app validates every
// response with shared/api/validate.ts before using it.

export const API_VERSION = 1;

/** Hard limits — enforced by the server, mirrored by the client. */
export const API_LIMITS = {
  maxNearbyRadiusMeters:     5_000,
  maxBboxSpanDegrees:        0.25,
  maxResults:                500,
  defaultResults:            100,
  maxRoutePoints:            5_000,
  maxRouteLengthMeters:      300_000,
  maxCorridorMeters:         1_000,
  defaultCorridorMeters:     150,
  maxDestinationRadiusMeters: 2_000,
  maxReportCommentLength:    500,
  maxReportAgeDays:          30,
  maxMinStayMinutes:         24 * 60,
} as const;

export type LatLngDto = GeoPoint;

export interface ArrivalEvaluationDto extends ArrivalEvaluation {
  arrivalTime:   string;
  matchesFilter: boolean;
}

export interface RouteRelationDto {
  /** Along-route distance from the route start to the closest route point. */
  alongRouteMeters:        number;
  /** Distance from the route to the parking. */
  offsetMeters:            number;
  /** Driving time from the route start to the parking. */
  driveSeconds:            number;
  driveSecondsKind:        'routed' | 'estimated';
  /** Extra time vs driving to the destination (when a destination was given). */
  detourSeconds:           number | null;
  walkMetersToDestination: number | null;
}

export interface ParkingDto {
  id:        string;
  cityId:    string;
  /** OpenStreetMap element reference ('w123'), when the parking came from OSM. */
  osmRef:    string | null;
  name:      string | null;
  kind:      ParkingKind;
  address:   string | null;
  position:  LatLngDto;
  /** A routable entrance, only when a source maps one. */
  entrance:  { position: LatLngDto; source: string } | null;
  geometry:  { polygon: LatLngDto[] | null; polyline: LatLngDto[] | null };
  /** Street parking only: which kerb sides are parked ('both' | 'left' | 'right' | 'left,right'). */
  streetSides: string | null;
  fee:       ResolvedFeeInfo;
  /** FreePark has no live occupancy data — never claim a free SPACE. */
  occupancy: { realtime: false; note: string };
  evaluation:     ArrivalEvaluationDto | null;
  distanceMeters: number | null;
  route:          RouteRelationDto | null;
  /** Why this parking is in the results (shown to the user). */
  why:       string[];
}

export interface ParkingListResponse {
  apiVersion:  number;
  generatedAt: string;
  arrivalTime: string;
  filter:      FeeFilter;
  includeUnverifiedFree: boolean;
  count:       number;
  truncated:   boolean;
  items:       ParkingDto[];
  attribution: string[];
}

export interface StatusHistoryEntryDto {
  changedAt:       string;
  oldStatus:       string | null;
  newStatus:       string;
  oldConfidence:   number | null;
  newConfidence:   number;
  reason:          string;
  actor:           string;
}

export interface ParkingDetailResponse {
  apiVersion: number;
  parking:    ParkingDto;
  history:    StatusHistoryEntryDto[];
  attribution: string[];
}

export const REPORTED_STATUSES = ['free', 'paid', 'conditional', 'restricted', 'not_exist'] as const;
export type ReportedStatus = (typeof REPORTED_STATUSES)[number];

export interface ReportRequest {
  parkingId:      string;
  reportedStatus: ReportedStatus;
  /** When the user saw the signs (ISO); defaults to now. */
  observedAt?:    string;
  comment?:       string;
  /** Random per-install id; hashed server-side, never stored raw. */
  installId:      string;
}

export interface ReportResponse {
  id:      string;
  status:  'pending';
  message: string;
}

export interface AlongRouteRequest {
  /** Either an encoded polyline (precision 6) or raw coordinates. */
  route: { polyline6?: string; coordinates?: LatLngDto[] };
  /** Total route duration, used to estimate arrival time along the route. */
  routeDurationSeconds?: number;
  departureTime?:        string;
  corridorMeters?:       number;
  destination?:          LatLngDto;
  destinationRadiusMeters?: number;
  filter?:               FeeFilter;
  includeUnverifiedFree?: boolean;
  minStayMinutes?:       number;
  maxWalkMeters?:        number;
  limit?:                number;
}

export interface SourceStatusDto {
  id:            string;
  name:          string;
  kind:          string;
  license:       string | null;
  attribution:   string | null;
  url:           string | null;
  enabled:       boolean;
  connection:    'connected' | 'not_configured' | 'unavailable' | 'error';
  note:          string | null;
  lastSuccessAt: string | null;
  lastErrorAt:   string | null;
}

export interface HealthResponse {
  status:      'ok' | 'degraded' | 'down';
  apiVersion:  number;
  time:        string;
  database:    { ok: boolean; error?: string };
  routing:     { configured: boolean; ok: boolean | null; error?: string };
  sources:     SourceStatusDto[];
}

export interface ApiErrorBody {
  error:   string;
  message: string;
  details?: unknown;
}
