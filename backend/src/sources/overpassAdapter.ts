import { CityConfig } from '../../../shared/cities';
import { GeoBBox, GeoPoint } from '../../../shared/geo';
import { ParsedOsmElement, isOverpassEnvelope, overpassRuntimeError, parseOsmElement } from '../../../shared/osm/elements';
import { standaloneGarageEntrances } from '../../../shared/osm/entrances';
import { classifyOsmTags } from '../../../shared/parking/osmClassifier';
import { OSM_SOURCE, osmElementUrl } from '../../../shared/parking/osmObservation';
import { distanceToShape, toGeoJsonGeometry } from './geometry';
import { HttpError, fetchTextWithRetry } from './http';
import {
  AdapterContext,
  AdapterResult,
  NormalizedSourceRecord,
  RejectedRecord,
  SourceAdapter,
  SourceDescriptor,
} from './types';

// ─── OpenStreetMap via Overpass (server-side import) ──────────────────────────
// The app no longer has to query Overpass on every GPS update: the importer
// pulls a city tile by tile on a schedule, politely (sequential tiles, delay,
// identifying User-Agent, failover — never parallel racing of public mirrors).

export interface OverpassAdapterOptions {
  urls:          string[];
  userAgent:     string;
  tileDegrees:   number;
  delayMs:       number;
  timeoutMs?:    number;
  fetchImpl?:    typeof fetch;
  sleep?:        (ms: number) => Promise<void>;
}

const STREET_VALUES = '^(yes|lane|street_side|on_kerb|half_on_kerb|shoulder)$';
const OLD_LANE_VALUES = '^(parallel|diagonal|perpendicular|marked|yes)$';
/** An entrance node is linked to a parking within this distance of its shape. */
const ENTRANCE_LINK_METERS = 50;

export function buildCityTiles(bbox: GeoBBox, tileDegrees: number): GeoBBox[] {
  const tiles: GeoBBox[] = [];
  for (let south = bbox.south; south < bbox.north - 1e-9; south += tileDegrees) {
    for (let west = bbox.west; west < bbox.east - 1e-9; west += tileDegrees) {
      tiles.push({
        south: round6(south),
        west:  round6(west),
        north: round6(Math.min(bbox.north, south + tileDegrees)),
        east:  round6(Math.min(bbox.east, west + tileDegrees)),
      });
    }
  }
  return tiles;
}

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

export function buildTileQuery(tile: GeoBBox): string {
  const b = `${tile.south},${tile.west},${tile.north},${tile.east}`;
  return `[out:json][timeout:90][maxsize:268435456];
(
  nwr["amenity"="parking"](${b});
  nwr["parking"~"^(street_side|lane)$"](${b});
  way["highway"]["parking:left"~"${STREET_VALUES}"](${b});
  way["highway"]["parking:right"~"${STREET_VALUES}"](${b});
  way["highway"]["parking:both"~"${STREET_VALUES}"](${b});
  way["highway"]["parking:lane:both"~"${OLD_LANE_VALUES}"](${b});
  way["highway"]["parking:lane:left"~"${OLD_LANE_VALUES}"](${b});
  way["highway"]["parking:lane:right"~"${OLD_LANE_VALUES}"](${b});
  node["amenity"="parking_entrance"](${b});
);
out meta geom;`;
}

function toRecord(element: ParsedOsmElement, nowMs: number): NormalizedSourceRecord {
  const classification = classifyOsmTags(element.tags, nowMs);
  const { kind, name, address, operator, surveyedAt, ...claim } = classification;
  return {
    externalId: element.osmId,
    geometry: toGeoJsonGeometry(element.position, element.polygon, element.polyline),
    position: element.position,
    entrance: null,
    entranceSource: null,
    kind,
    name,
    address,
    claim,
    raw: { tags: element.tags, version: element.version, operator },
    observedAt: element.timestamp,
    surveyedAt: surveyedAt === null ? null : `${surveyedAt}T00:00:00.000Z`,
    sourceUrl: osmElementUrl(element.osmId),
    osmRef: element.osmId,
  };
}

function isDrivableEntrance(tags: Record<string, string>): boolean {
  const blocked = (value: string | undefined) => value === 'no' || value === 'private';
  return !blocked(tags.access) && !blocked(tags.vehicle) && !blocked(tags.motor_vehicle);
}

export class OverpassAdapter implements SourceAdapter {
  readonly descriptor: SourceDescriptor;

  constructor(private readonly options: OverpassAdapterOptions, cityIds: string[]) {
    this.descriptor = {
      id: OSM_SOURCE.id,
      kind: OSM_SOURCE.kind,
      name: OSM_SOURCE.name,
      license: OSM_SOURCE.license,
      attribution: OSM_SOURCE.attribution,
      url: 'https://www.openstreetmap.org',
      termsUrl: 'https://www.openstreetmap.org/copyright',
      reliability: OSM_SOURCE.reliability,
      refreshTtlDays: OSM_SOURCE.refreshTtlDays,
      confirmTtlDays: OSM_SOURCE.confirmTtlDays,
      cityIds,
      connection: options.urls.length > 0 ? 'connected' : 'not_configured',
      note: 'Imported via the Overpass API. Fee tags are community-mapped signals; only an on-site check_date confirms them.',
      matchRadiusMeters: 40,
    };
  }

  private async fetchTile(tile: GeoBBox, context: AdapterContext): Promise<unknown> {
    let lastError: Error | null = null;
    for (const url of this.options.urls) {
      try {
        const text = await fetchTextWithRetry(url, {
          method: 'POST',
          headers: {
            'User-Agent': this.options.userAgent,
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: `data=${encodeURIComponent(buildTileQuery(tile))}`,
          timeoutMs: this.options.timeoutMs ?? 120_000,
          // Overpass rate-limits by slots per IP: back off generously on 429.
          maxAttempts: 4,
          baseDelayMs: 15_000,
          maxDelayMs: 120_000,
          maxBytes: 256 * 1024 * 1024,
          signal: context.signal,
          logger: context.logger,
          label: `overpass:${new URL(url).host}`,
          fetchImpl: this.options.fetchImpl,
          sleep: this.options.sleep,
        });
        const json: unknown = JSON.parse(text);
        if (!isOverpassEnvelope(json)) throw new HttpError('Overpass returned no elements array', null, true);
        // A runtime-error remark means the result is TRUNCATED — never treat as complete.
        const remark = overpassRuntimeError(json);
        if (remark) {
          throw new HttpError(`Overpass runtime error: ${remark.slice(0, 200)}`, null, true);
        }
        return json;
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') throw error;
        lastError = error instanceof Error ? error : new Error(String(error));
        context.logger.warn({ source: 'osm', endpoint: new URL(url).host, error: lastError.message }, 'overpass endpoint failed, trying next');
      }
    }
    throw lastError ?? new Error('No Overpass endpoint configured');
  }

  async fetchCity(city: CityConfig, context: AdapterContext): Promise<AdapterResult> {
    const tiles = buildCityTiles(city.bbox, this.options.tileDegrees);
    const sleep = this.options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const parsedById = new Map<string, ParsedOsmElement>();
    const entrances = new Map<string, ParsedOsmElement>();
    const rejected: RejectedRecord[] = [];
    const warnings: string[] = [];
    let failedTiles = 0;

    for (let index = 0; index < tiles.length; index += 1) {
      if (index > 0 && this.options.delayMs > 0) await sleep(this.options.delayMs);
      let json: unknown;
      try {
        json = await this.fetchTile(tiles[index], context);
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') throw error;
        failedTiles += 1;
        warnings.push(`tile ${index + 1}/${tiles.length} failed: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const elements = (json as { elements: unknown[] }).elements;
      for (const raw of elements) {
        const parsed = parseOsmElement(raw);
        if (!parsed) {
          rejected.push({ externalId: null, reason: 'invalid OSM element' });
          continue;
        }
        if (parsed.tags.amenity === 'parking_entrance') {
          if (parsed.type === 'node' && isDrivableEntrance(parsed.tags)) entrances.set(parsed.osmId, parsed);
          continue;
        }
        parsedById.set(parsed.osmId, parsed);
      }
      context.logger.info({ source: 'osm', city: city.id, tile: index + 1, tiles: tiles.length, elements: elements.length }, 'overpass tile imported');
    }

    // Garages mapped only by their entrance become parkings of their own — not
    // after a failed tile: the garage itself may be on the missing one.
    const garages = failedTiles === 0
      ? standaloneGarageEntrances([...entrances.values()], [...parsedById.values()]) : [];
    for (const garage of garages) {
      parsedById.set(garage.osmId, garage);
      entrances.delete(garage.osmId);
    }

    const records = [...parsedById.values()].map((element) => toRecord(element, context.nowMs));
    attachEntrances(records, [...parsedById.values()], [...entrances.values()].map((entrance) => entrance.position));

    return {
      records,
      rejected,
      complete: failedTiles === 0,
      datasetModifiedAt: null,
      warnings,
    };
  }
}

/** Link each mapped vehicle entrance to the closest parking shape within range. */
export function attachEntrances(
  records: NormalizedSourceRecord[],
  elements: ParsedOsmElement[],
  entrances: GeoPoint[],
): void {
  const elementById = new Map(elements.map((element) => [element.osmId, element]));
  for (const entrance of entrances) {
    let best: { record: NormalizedSourceRecord; distance: number } | null = null;
    for (const record of records) {
      if (record.kind === 'street') continue;
      const element = elementById.get(record.externalId);
      if (!element) continue;
      const distance = distanceToShape(entrance, element.position, element.polygon, element.polyline);
      if (distance <= ENTRANCE_LINK_METERS && (!best || distance < best.distance)) best = { record, distance };
    }
    if (best && best.record.entrance === null) {
      best.record.entrance = entrance;
      best.record.entranceSource = 'osm:amenity=parking_entrance';
    }
  }
}
