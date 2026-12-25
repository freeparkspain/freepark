import { LatLng } from '../../types/parking';
import { NavigationError, RouteRequestOptions, ValhallaConfig } from '../../types/navigation';
import { ROUTING_HEADING_CONFIG } from '../../constants/navigation';
import { normalizeBearing } from '../../navigation/services/bearing';
import { getLanguage, t } from '../../i18n';
import { LANGUAGE_TAGS } from '../../i18n/languages';
import { ValhallaLocation, ValhallaRouteResponse } from './valhallaTypes';

// ─── Valhalla HTTP client (self-hosted routing) ───────────────────────────────
// POST {baseUrl}/route. Valhalla answers routing failures with HTTP 400 and a
// JSON body ({error_code, error}) that the mapper turns into a user message,
// so 4xx bodies are returned rather than thrown here.

export interface ValhallaApiService {
  fetchRoute(
    origin: LatLng,
    destination: LatLng,
    signal?: AbortSignal,
    options?: RouteRequestOptions,
  ): Promise<ValhallaRouteResponse>;
  status(signal?: AbortSignal): Promise<boolean>;
}

export function buildValhallaRouteRequest(
  origin: LatLng,
  destination: LatLng,
  options: RouteRequestOptions = {},
): string {
  const start: ValhallaLocation = { lat: origin.latitude, lon: origin.longitude, type: 'break' };
  const heading = options.originHeadingDegrees;
  if (heading != null && Number.isFinite(heading)) {
    // Start in the direction the car is already driving (no U-turn route).
    start.heading = Math.round(normalizeBearing(heading)) % 360; // 359.6 → 0, not 360
    start.heading_tolerance = ROUTING_HEADING_CONFIG.valhallaHeadingToleranceDegrees;
  }
  // Valhalla writes the instructions itself, in the app's language.
  const language = LANGUAGE_TAGS[getLanguage()];
  const locations: ValhallaLocation[] = [
    start,
    { lat: destination.latitude, lon: destination.longitude, type: 'break' },
  ];
  return JSON.stringify({
    locations,
    costing: 'auto',
    units: 'kilometers',
    language,
    directions_options: { units: 'kilometers', language },
  });
}

export class ValhallaHttpApiService implements ValhallaApiService {
  constructor(private readonly config: ValhallaConfig) {}

  private async request(path: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    const timeoutCtrl = new AbortController();
    const timer = setTimeout(() => timeoutCtrl.abort(), this.config.requestTimeoutMs);
    const onExternalAbort = () => timeoutCtrl.abort();
    if (signal) {
      if (signal.aborted) timeoutCtrl.abort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      return await fetch(`${this.config.baseUrl}${path}`, { ...init, signal: timeoutCtrl.signal });
    } catch (err) {
      if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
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
  }

  async fetchRoute(
    origin: LatLng,
    destination: LatLng,
    signal?: AbortSignal,
    options?: RouteRequestOptions,
  ): Promise<ValhallaRouteResponse> {
    const response = await this.request('/route', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: buildValhallaRouteRequest(origin, destination, options),
    }, signal);
    if (response.status >= 500) {
      throw new NavigationError(t('Routing server error ({status})', { status: response.status }), true);
    }
    try {
      return (await response.json()) as ValhallaRouteResponse;
    } catch {
      throw new NavigationError(
        response.ok
          ? t('Invalid response from the routing server')
          : t('Routing server error ({status})', { status: response.status }),
        true,
      );
    }
  }

  async status(signal?: AbortSignal): Promise<boolean> {
    try {
      const response = await this.request('/status', { method: 'GET' }, signal);
      return response.ok;
    } catch {
      return false;
    }
  }
}
