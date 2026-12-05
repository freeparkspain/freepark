import { LatLng } from '../../types/parking';
import { NavigationError, NavigationRoute, RoutingConfig, RoutingProvider, ValhallaConfig } from '../../types/navigation';
import { OsrmApiService, OsrmHttpApiService } from './osrmApiService';
import { mapOsrmToRoute } from './osrmMapper';
import { ValhallaApiService, ValhallaHttpApiService } from './valhallaApiService';
import { mapValhallaToRoute } from './valhallaMapper';
import { ROUTING_CONFIG, ROUTING_PROVIDER, VALHALLA_CONFIG } from '../../constants/navigation';

// ─── NavigationRepository ─────────────────────────────────────────────────────
// The app's routing seam. UI/engine depend only on this interface, so swapping
// the public OSRM for a self-hosted server (or a different provider entirely)
// means constructing a different repository — nothing else changes.

export interface NavigationRepository {
  getRoute(
    origin: LatLng,
    destination: LatLng,
    signal?: AbortSignal,
  ): Promise<NavigationRoute>;
}

export class OsrmNavigationRepository implements NavigationRepository {
  constructor(private readonly api: OsrmApiService) {}

  async getRoute(
    origin: LatLng,
    destination: LatLng,
    signal?: AbortSignal,
  ): Promise<NavigationRoute> {
    try {
      const raw = await this.api.fetchRoute(origin, destination, signal);
      return mapOsrmToRoute(raw);
    } catch (err) {
      // Preserve intentional cancellation so callers can ignore it silently.
      if (err instanceof Error && err.name === 'AbortError') throw err;
      // NavigationError already carries a user-facing RU message.
      if (err instanceof NavigationError) throw err;
      throw new NavigationError('Could not build the route', true);
    }
  }
}

export class ValhallaNavigationRepository implements NavigationRepository {
  constructor(private readonly api: ValhallaApiService) {}

  async getRoute(
    origin: LatLng,
    destination: LatLng,
    signal?: AbortSignal,
  ): Promise<NavigationRoute> {
    try {
      return mapValhallaToRoute(await this.api.fetchRoute(origin, destination, signal));
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
      if (err instanceof NavigationError) throw err;
      throw new NavigationError('Could not build the route', true);
    }
  }
}

/** Fails clearly instead of silently routing through some other service. */
export class UnconfiguredNavigationRepository implements NavigationRepository {
  constructor(private readonly reason: string) {}

  async getRoute(): Promise<NavigationRoute> {
    throw new NavigationError(this.reason, false);
  }
}

/** Default wiring for the configured provider (see constants/navigation.ts). */
export function createDefaultNavigationRepository(
  provider: RoutingProvider = ROUTING_PROVIDER,
  osrmConfig: RoutingConfig = ROUTING_CONFIG,
  valhallaConfig: ValhallaConfig | null = VALHALLA_CONFIG,
): NavigationRepository {
  if (provider === 'valhalla') {
    return valhallaConfig
      ? new ValhallaNavigationRepository(new ValhallaHttpApiService(valhallaConfig))
      : new UnconfiguredNavigationRepository('Routing is not configured: set EXPO_PUBLIC_VALHALLA_URL.');
  }
  return new OsrmNavigationRepository(new OsrmHttpApiService(osrmConfig));
}
