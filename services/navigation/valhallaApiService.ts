import { LatLng } from '../../types/parking';
import { NavigationError, ValhallaConfig } from '../../types/navigation';
import { ValhallaLocation, ValhallaRouteResponse } from './valhallaTypes';

// ─── Valhalla HTTP client (self-hosted routing) ───────────────────────────────
// POST {baseUrl}/route. Valhalla answers routing failures with HTTP 400 and a
// JSON body ({error_code, error}) that the mapper turns into a user message,
// so 4xx bodies are returned rather than thrown here.

export interface ValhallaApiService {
  fetchRoute(origin: LatLng, destination: LatLng, signal?: AbortSignal): Promise<ValhallaRouteResponse>;
  status(signal?: AbortSignal): Promise<boolean>;
}

export function buildValhallaRouteRequest(config: ValhallaConfig, origin: LatLng, destination: LatLng): string {
  const locations: ValhallaLocation[] = [
    { lat: origin.latitude, lon: origin.longitude, type: 'break' },
    { lat: destination.latitude, lon: destination.longitude, type: 'break' },
  ];
  return JSON.stringify({
    locations,
    costing: 'auto',
    units: 'kilometers',
    language: config.language,
    directions_options: { units: 'kilometers', language: config.language },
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
        throw new NavigationError('Route request timed out', true);
      }
      throw new NavigationError('No connection to the routing server', true);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  async fetchRoute(origin: LatLng, destination: LatLng, signal?: AbortSignal): Promise<ValhallaRouteResponse> {
    const response = await this.request('/route', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: buildValhallaRouteRequest(this.config, origin, destination),
    }, signal);
    if (response.status >= 500) {
      throw new NavigationError(`Routing server error (${response.status})`, true);
    }
    try {
      return (await response.json()) as ValhallaRouteResponse;
    } catch {
      throw new NavigationError(
        response.ok ? 'Invalid response from the routing server' : `Routing server error (${response.status})`,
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
