import { ParkingDto } from '../../shared/api/contract';
import { GeoPoint, bboxAround, cumulativePathDistances, distanceMeters, projectOntoPath } from '../../shared/geo';
import { FeeFilterOptions, matchesFeeFilter } from '../../shared/parking/eligibility';
import { isRestrictedAccess } from '../../shared/parking/model';
import { estimateDriveSeconds } from '../../shared/parking/ranking';
import { encodePolyline } from '../../shared/polyline';
import { TripParkingConfig } from '../../constants/tripParking';
import { TripCandidate } from '../../navigation/tripParkingAdvisor';
import { BBox, LatLng, OsmParking } from '../../types/parking';
import { parkingName } from '../../utils/parking';
import { evaluateParking, sourceLine } from '../../utils/parkingFee';
import { ApiError, FreeParkApi, isAbortError } from '../api/freeparkApi';
import { dtoToParking } from './parkingDataProvider';
import { TextKey, t } from '../../i18n';

// ─── Where trip recommendations come from ────────────────────────────────────
//   BackendCandidateSource  → POST /parking/along-route (PostGIS corridor search)
//   LocalCandidateSource    → parkings already loaded on the device (+ at most
//                             ONE Overpass fetch around the destination per trip)
//   FallbackCandidateSource → backend, or local when the server is unreachable

export interface CandidateQuery {
  /** The route still ahead (current position → destination). */
  remainingRoute:           LatLng[];
  remainingDurationSeconds: number;
  destination:              LatLng;
  departureMs:              number;
  filter:                   FeeFilterOptions;
  minStayMinutes:           number;
  config:                   TripParkingConfig;
}

export interface CandidateResult {
  candidates: TripCandidate[];
  /** Map-shaped parkings for the candidates (used when one is selected). */
  parkings:   Map<string, OsmParking>;
  origin:     'backend' | 'local';
  notice:     string | null;
}

export interface TripCandidateSource {
  find(query: CandidateQuery, signal?: AbortSignal): Promise<CandidateResult>;
  /**
   * Optional warm-up when a trip starts: fetch what will be needed near the
   * destination BEFORE the driver gets close (public servers can be slow).
   */
  prepare?(destination: LatLng, config: TripParkingConfig, signal?: AbortSignal): Promise<void>;
}

/** Route still ahead, cut at the driver's along-route position. */
export function remainingRoute(points: LatLng[], travelledMeters: number): LatLng[] {
  if (points.length < 2) return points;
  const cumulative = cumulativePathDistances(points);
  const total = cumulative[cumulative.length - 1];
  const travelled = Math.max(0, Math.min(total, travelledMeters));
  let index = 0;
  while (index < cumulative.length - 1 && cumulative[index + 1] <= travelled) index += 1;
  if (index >= points.length - 1) return [points[points.length - 1], points[points.length - 1]];
  const segment = cumulative[index + 1] - cumulative[index];
  const t = segment > 0 ? (travelled - cumulative[index]) / segment : 0;
  const a = points[index];
  const b = points[index + 1];
  const start = { latitude: a.latitude + (b.latitude - a.latitude) * t, longitude: a.longitude + (b.longitude - a.longitude) * t };
  return [start, ...points.slice(index + 1)];
}

/** Keep the first/last point and an even sample in between (payload bound). */
export function downsampleRoute(points: LatLng[], maxPoints: number): LatLng[] {
  if (points.length <= maxPoints) return points;
  const stride = (points.length - 1) / (maxPoints - 1);
  const result: LatLng[] = [];
  for (let index = 0; index < maxPoints; index += 1) result.push(points[Math.round(index * stride)]);
  return result;
}

function candidateFromDto(dto: ParkingDto, destination: LatLng): TripCandidate {
  return {
    id: dto.id,
    name: dto.name ?? 'Parking',
    position: dto.position,
    target: dto.entrance?.position ?? dto.position,
    status: dto.fee.status,
    verdict: dto.evaluation?.verdict ?? 'uncertain',
    verified: dto.evaluation?.verified ?? false,
    confidence: dto.fee.confidence,
    walkMetersToDestination: dto.route?.walkMetersToDestination ?? distanceMeters(dto.position, destination),
    routedDriveSeconds: dto.route?.driveSecondsKind === 'routed' ? dto.route.driveSeconds : null,
    sourceLine: sourceLine(dto.fee),
    reasons: dto.why,
  };
}

export class BackendCandidateSource implements TripCandidateSource {
  constructor(private readonly api: FreeParkApi) {}

  async find(query: CandidateQuery, signal?: AbortSignal): Promise<CandidateResult> {
    const route = downsampleRoute(query.remainingRoute, query.config.maxRoutePoints);
    const response = await this.api.alongRoute({
      route: { polyline6: encodePolyline(route, 6) },
      routeDurationSeconds: Math.max(0, Math.round(query.remainingDurationSeconds)),
      departureTime: new Date(query.departureMs).toISOString(),
      destination: query.destination,
      corridorMeters: query.config.corridorMeters,
      destinationRadiusMeters: query.config.destinationRadiusMeters,
      filter: query.filter.filter,
      includeUnverifiedFree: query.filter.includeUnverifiedFree,
      minStayMinutes: query.minStayMinutes,
      maxWalkMeters: query.config.maxWalkMeters,
      limit: query.config.maxCandidates,
    }, signal);
    const fetchedAt = Date.now();
    const parkings = new Map<string, OsmParking>();
    const candidates = response.items.map((dto) => {
      parkings.set(dto.id, dtoToParking(dto, fetchedAt));
      return candidateFromDto(dto, query.destination);
    });
    return { candidates, parkings, origin: 'backend', notice: null };
  }
}

export type AreaFetcher = (bbox: BBox, signal?: AbortSignal) => Promise<OsmParking[]>;

export class LocalCandidateSource implements TripCandidateSource {
  private fetchedForDestination: string | null = null;
  private areaParkings: OsmParking[] = [];
  private areaError: string | null = null;

  constructor(
    private readonly getParkings: () => OsmParking[],
    private readonly fetchArea: AreaFetcher | null = null,
    private readonly notice: TextKey | null = null,
  ) {}

  /** At most ONE area fetch per destination — never per GPS update. */
  async prepare(destination: LatLng, config: TripParkingConfig, signal?: AbortSignal): Promise<void> {
    const destinationKey = `${destination.latitude.toFixed(4)},${destination.longitude.toFixed(4)}`;
    if (!this.fetchArea || this.fetchedForDestination === destinationKey) return;
    this.fetchedForDestination = destinationKey;
    try {
      this.areaParkings = await this.fetchArea(bboxAround(destination, config.destinationRadiusMeters), signal);
    } catch (error) {
      if (isAbortError(error)) {
        this.fetchedForDestination = null;
        throw error;
      }
      this.areaParkings = [];
      this.areaError = error instanceof Error ? error.message : 'unavailable';
    }
  }

  async find(query: CandidateQuery, signal?: AbortSignal): Promise<CandidateResult> {
    this.areaError = null;
    await this.prepare(query.destination, query.config, signal);

    const pool = new Map<string, OsmParking>();
    for (const parking of [...this.getParkings(), ...this.areaParkings]) pool.set(parking.id, parking);

    const route = query.remainingRoute;
    const cumulative = cumulativePathDistances(route);
    const routeLength = cumulative[cumulative.length - 1] ?? 0;
    const routeSpeed = query.remainingDurationSeconds > 0 ? Math.max(2, routeLength / query.remainingDurationSeconds) : 8.3;
    const candidates: TripCandidate[] = [];
    const parkings = new Map<string, OsmParking>();

    for (const parking of pool.values()) {
      const target: GeoPoint = parking.entrance ?? parking.position;
      const walk = distanceMeters(parking.position, query.destination);
      if (walk > query.config.maxWalkMeters) continue;
      const projection = projectOntoPath(target, route, cumulative);
      if (!projection) continue;
      const inCorridor = projection.offsetMeters <= query.config.corridorMeters;
      if (!inCorridor && walk > query.config.destinationRadiusMeters) continue;

      const driveSeconds = estimateDriveSeconds({
        alongRouteMetersAhead: projection.alongMeters,
        offsetMeters: projection.offsetMeters,
        routeSpeedMps: routeSpeed,
      });
      const { info, evaluation } = evaluateParking(parking, {
        arrivalMs: query.departureMs + driveSeconds * 1_000,
        minStayMinutes: query.minStayMinutes,
      });
      // Never suggest a car park that is not open to everybody.
      if (isRestrictedAccess(info.access)) continue;
      if (!matchesFeeFilter(info, evaluation, query.filter)) continue;

      parkings.set(parking.id, parking);
      candidates.push({
        id: parking.id,
        name: parkingName(parking),
        position: parking.position,
        target,
        status: info.status,
        verdict: evaluation.verdict,
        verified: evaluation.verified,
        confidence: info.confidence,
        walkMetersToDestination: walk,
        routedDriveSeconds: null,
        sourceLine: sourceLine(info),
        reasons: evaluation.reasons.slice(0, 3),
      });
    }
    const notice = this.areaError && candidates.length === 0
      ? t('OpenStreetMap servers did not answer, so only parkings already loaded on this phone were checked.')
      : this.notice && t(this.notice);
    return { candidates, parkings, origin: 'local', notice };
  }
}

export class FallbackCandidateSource implements TripCandidateSource {
  constructor(
    private readonly primary: TripCandidateSource,
    private readonly fallback: TripCandidateSource,
  ) {}

  // No prepare(): the server needs no warm-up, and pre-loading the local
  // fallback would put load on public Overpass servers even when the FreePark
  // server is healthy. If the server fails later, the fallback loads on demand.

  async find(query: CandidateQuery, signal?: AbortSignal): Promise<CandidateResult> {
    try {
      return await this.primary.find(query, signal);
    } catch (error) {
      if (isAbortError(error)) throw error;
      const result = await this.fallback.find(query, signal);
      const notice = error instanceof ApiError && error.kind === 'timeout'
        ? t('FreePark server timed out — suggestions use parkings loaded on this device (unverified).')
        : t('FreePark server unavailable — suggestions use parkings loaded on this device (unverified).');
      return { ...result, notice };
    }
  }
}
