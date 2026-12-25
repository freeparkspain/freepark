import { LatLng } from '../../types/parking';
import { NavigationError, RouteRequestOptions, RoutingConfig } from '../../types/navigation';
import { ROUTING_HEADING_CONFIG } from '../../constants/navigation';
import { normalizeBearing } from '../../navigation/services/bearing';
import { t } from '../../i18n';
import { OsrmRouteResponse } from './osrmTypes';

// ─── OSRM HTTP client ─────────────────────────────────────────────────────────
// Thin transport layer: builds the request URL, enforces a timeout, and returns
// the raw OSRM JSON. All higher-level meaning lives in the mapper/repository.
// The interface exists so tests (and future providers) can supply a fake.

export interface OsrmApiService {
  fetchRoute(
    origin: LatLng,
    destination: LatLng,
    signal?: AbortSignal,
    options?: RouteRequestOptions,
  ): Promise<OsrmRouteResponse>;
}

/**
 * Error for a non-OK OSRM HTTP status. OSRM answers a request it cannot serve
 * (NoSegment — no street matches the origin bearing —, InvalidValue,
 * InvalidQuery, NoRoute) with 400 (422 from some proxies): that is the routing
 * engine's ANSWER, so it is non-recoverable (and lets the heading fallback
 * retry without the bearing). Everything else (404 misconfigured URL, 429 rate
 * limit, 5xx) is treated as transient.
 */
const OSRM_REJECTION_STATUSES: readonly number[] = [400, 422];

export function osrmHttpError(status: number): NavigationError {
  const transient = !OSRM_REJECTION_STATUSES.includes(status);
  return transient
    ? new NavigationError(t('Routing server error ({status})', { status }), true)
    : new NavigationError(t('The routing server rejected the request'), false);
}

export function buildOsrmRouteUrl(
  config: RoutingConfig,
  origin: LatLng,
  destination: LatLng,
  options: RouteRequestOptions = {},
): string {
  const coordinates =
    `${origin.longitude},${origin.latitude};` +
    `${destination.longitude},${destination.latitude}`;
  const heading = options.originHeadingDegrees;
  // OSRM: one `bearing,range` per coordinate; empty = no constraint.
  const bearings = heading != null && Number.isFinite(heading)
    ? `&bearings=${Math.round(normalizeBearing(heading)) % 360},${ROUTING_HEADING_CONFIG.osrmBearingRangeDegrees};`
    : '';
  return `${config.baseUrl}/route/v1/driving/${coordinates}` +
    '?overview=full&geometries=polyline6&steps=true&alternatives=3' + bearings;
}

export class OsrmHttpApiService implements OsrmApiService {
  constructor(private readonly config: RoutingConfig) {}

  async fetchRoute(
    origin: LatLng,
    destination: LatLng,
    signal?: AbortSignal,
    options?: RouteRequestOptions,
  ): Promise<OsrmRouteResponse> {
    // OSRM expects longitude,latitude — the OPPOSITE of Google's lat,lng.
    const url = buildOsrmRouteUrl(this.config, origin, destination, options);

    // Combine an internal timeout with any caller-provided abort signal, so a
    // reroute superseding an in-flight request cancels it immediately.
    const timeoutCtrl = new AbortController();
    const timer = setTimeout(() => timeoutCtrl.abort(), this.config.requestTimeoutMs);
    const onExternalAbort = () => timeoutCtrl.abort();
    if (signal) {
      if (signal.aborted) timeoutCtrl.abort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    let response: Response;
    try {
      response = await fetch(url, { signal: timeoutCtrl.signal });
    } catch (err) {
      // Distinguish "we cancelled it" from a genuine network failure.
      if (signal?.aborted) {
        throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      }
      // Our timeout controller fired. (Expo's native fetch does not name the
      // cancellation error "AbortError", so check the controller, not the name.)
      if (timeoutCtrl.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw new NavigationError(t('Route request timed out'), true);
      }
      throw new NavigationError(t('No connection to the routing server'), true);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }

    if (!response.ok) throw osrmHttpError(response.status);

    try {
      return (await response.json()) as OsrmRouteResponse;
    } catch {
      throw new NavigationError(t('Invalid response from the routing server'), true);
    }
  }
}
