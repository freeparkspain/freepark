import { ParkingDto } from '../../shared/api/contract';
import { BBox, OsmParking } from '../../types/parking';
import { fetchParkingData } from '../overpassService';
import { ApiError, FreeParkApi, freeParkApi, isAbortError } from '../api/freeparkApi';
import { API_VIEWPORT_LIMIT } from '../../constants/api';
import { t } from '../../i18n';

// ─── ParkingDataProvider ──────────────────────────────────────────────────────
// Isolates the parking data SOURCE behind an interface:
//
//   BackendParkingDataProvider   → FreePark API (PostGIS, multi-source, verified)
//   OverpassParkingDataProvider  → public Overpass, OSM only, unverified
//   FallbackParkingDataProvider  → backend first; on outage, Overpass — and says so
//
// The hook/UI never know which one answered except through `origin`/`notice`.

export interface ViewportResult {
  items:     OsmParking[];
  origin:    'backend' | 'osm';
  /** Set when results are incomplete or degraded, shown to the user. */
  notice:    string | null;
  truncated: boolean;
}

export interface ViewportOptions {
  /** Include zone geometry in the same request (street-level views). */
  withGeometry?: boolean;
}

export interface ParkingDataProvider {
  /** Load parking for a viewport bounding box. Honours an AbortSignal. */
  loadViewport(bounds: BBox, signal?: AbortSignal, options?: ViewportOptions): Promise<ViewportResult>;
}

export class OverpassParkingDataProvider implements ParkingDataProvider {
  async loadViewport(bounds: BBox, signal?: AbortSignal, options: ViewportOptions = {}): Promise<ViewportResult> {
    const { south, west, north, east } = bounds;
    const fetchedAt = Date.now();
    const items = (await fetchParkingData(south, west, north, east, signal, options.withGeometry ?? false))
      .map((parking) => ({ ...parking, dataSource: 'osm' as const, fetchedAt }));
    return { items, origin: 'osm', notice: null, truncated: false };
  }
}

/** Convert an API parking into the map's parking shape. */
export function dtoToParking(dto: ParkingDto, fetchedAt: number): OsmParking {
  const tags: Record<string, string> = { __kind: dto.kind };
  if (dto.name) tags.name = dto.name;
  // Street parkings are drawn as kerb lines — keep the hint the renderer uses.
  if (dto.kind === 'street' && dto.geometry.polyline && dto.streetSides) {
    tags.__parking_geometry = 'street';
    tags.__parking_sides = dto.streetSides;
  }
  return {
    id: dto.id,
    position: dto.position,
    polygon: dto.geometry.polygon,
    polyline: dto.geometry.polyline,
    tags,
    fee: dto.fee,
    entrance: dto.entrance?.position ?? null,
    osmRef: dto.osmRef,
    dataSource: 'backend',
    fetchedAt,
  };
}

export class BackendParkingDataProvider implements ParkingDataProvider {
  constructor(private readonly api: FreeParkApi = freeParkApi) {}

  async loadViewport(bounds: BBox, signal?: AbortSignal): Promise<ViewportResult> {
    // Customer car parks are shown (labelled); other restricted ones are not.
    const response = await this.api.searchBbox(
      bounds, { filter: 'all', limit: API_VIEWPORT_LIMIT, includeCustomers: true }, signal,
    );
    const fetchedAt = Date.now();
    return {
      items: response.items.map((dto) => dtoToParking(dto, fetchedAt)),
      origin: 'backend',
      notice: response.truncated ? t('Showing the first parkings found here — zoom in to see all.') : null,
      truncated: response.truncated,
    };
  }
}

export class FallbackParkingDataProvider implements ParkingDataProvider {
  constructor(
    private readonly primary: ParkingDataProvider,
    private readonly fallback: ParkingDataProvider,
  ) {}

  async loadViewport(bounds: BBox, signal?: AbortSignal, options?: ViewportOptions): Promise<ViewportResult> {
    try {
      return await this.primary.loadViewport(bounds, signal, options);
    } catch (error) {
      if (isAbortError(error)) throw error;
      // Server outages fall back to OSM; a 4xx means the request itself is
      // wrong (e.g. viewport too large) and must not be papered over.
      if (error instanceof ApiError && error.kind === 'http' && error.status !== null && error.status < 500 && error.status !== 429) {
        throw error;
      }
      const result = await this.fallback.loadViewport(bounds, signal, options);
      return {
        ...result,
        notice: t('FreePark server unavailable — showing OpenStreetMap data directly (not verified).'),
      };
    }
  }
}

/** The default provider: the FreePark API when configured, else OSM directly. */
export const defaultParkingDataProvider: ParkingDataProvider = freeParkApi.configured
  ? new FallbackParkingDataProvider(new BackendParkingDataProvider(), new OverpassParkingDataProvider())
  : new OverpassParkingDataProvider();
