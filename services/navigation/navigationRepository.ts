import { LatLng } from '../../types/parking';
import {
  NavigationError,
  NavigationRoute,
  RouteRequestOptions,
  RoutingConfig,
  RoutingProvider,
  ValhallaConfig,
} from '../../types/navigation';
import { TextKey, t } from '../../i18n';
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
    options?: RouteRequestOptions,
  ): Promise<NavigationRoute>;
}

/**
 * Run `attempt` with the origin heading; if the routing engine itself rejects
 * that (a non-recoverable routing answer, e.g. no street matches the heading),
 * retry ONCE without it. Network/timeouts (recoverable) and cancellation are
 * not retried — a second request would only fail the same way, later.
 */
export async function withHeadingFallback(
  options: RouteRequestOptions | undefined,
  attempt: (options: RouteRequestOptions | undefined) => Promise<NavigationRoute>,
): Promise<NavigationRoute> {
  const hasHeading = options?.originHeadingDegrees != null;
  try {
    return await attempt(options);
  } catch (err) {
    if (!hasHeading) throw err;
    if (err instanceof Error && err.name === 'AbortError') throw err;
    if (err instanceof NavigationError && err.recoverable) throw err;
    return attempt({ ...options, originHeadingDegrees: null });
  }
}

export class OsrmNavigationRepository implements NavigationRepository {
  constructor(private readonly api: OsrmApiService) {}

  async getRoute(
    origin: LatLng,
    destination: LatLng,
    signal?: AbortSignal,
    options?: RouteRequestOptions,
  ): Promise<NavigationRoute> {
    try {
      return await withHeadingFallback(options, async (opts) =>
        mapOsrmToRoute(await this.api.fetchRoute(origin, destination, signal, opts)));
    } catch (err) {
      // Preserve intentional cancellation so callers can ignore it silently.
      if (err instanceof Error && err.name === 'AbortError') throw err;
      // NavigationError already carries a user-facing message.
      if (err instanceof NavigationError) throw err;
      throw new NavigationError(t('Could not build the route'), true);
    }
  }
}

export class ValhallaNavigationRepository implements NavigationRepository {
  constructor(private readonly api: ValhallaApiService) {}

  async getRoute(
    origin: LatLng,
    destination: LatLng,
    signal?: AbortSignal,
    options?: RouteRequestOptions,
  ): Promise<NavigationRoute> {
    try {
      return await withHeadingFallback(options, async (opts) =>
        mapValhallaToRoute(await this.api.fetchRoute(origin, destination, signal, opts)));
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
      if (err instanceof NavigationError) throw err;
      throw new NavigationError(t('Could not build the route'), true);
    }
  }
}

/** Fails clearly instead of silently routing through some other service. */
export class UnconfiguredNavigationRepository implements NavigationRepository {
  constructor(private readonly reason: TextKey) {}

  async getRoute(): Promise<NavigationRoute> {
    throw new NavigationError(t(this.reason), false);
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
