import { CityConfig, findCity } from '../../../shared/cities';
import { GeoPoint } from '../../../shared/geo';
import { classifyOsmTags } from '../../../shared/parking/osmClassifier';
import { OSM_SOURCE, osmElementUrl } from '../../../shared/parking/osmObservation';
import { ParkingKind, SourceClaim, EMPTY_FEE_RULE } from '../../../shared/parking/model';
import { pointGeometry } from '../../src/sources/geometry';
import {
  AdapterResult,
  NormalizedSourceRecord,
  SourceAdapter,
  SourceDescriptor,
} from '../../src/sources/types';
import { silentLogger } from '../../src/sources/http';

export const MALAGA: CityConfig = findCity('malaga')!;
export const NOW = Date.parse('2026-10-12T10:00:00Z'); // Monday 12:00 in Málaga

/** Offset a point by metres (north, east). */
export function offset(point: GeoPoint, northMeters: number, eastMeters: number): GeoPoint {
  const dLat = northMeters / 111_320;
  const dLon = eastMeters / (111_320 * Math.cos((point.latitude * Math.PI) / 180));
  return { latitude: point.latitude + dLat, longitude: point.longitude + dLon };
}

export const CENTER: GeoPoint = { latitude: 36.7213, longitude: -4.4214 };

export function osmRecord(osmId: string, position: GeoPoint, tags: Record<string, string>, extra: Partial<NormalizedSourceRecord> = {}): NormalizedSourceRecord {
  const { kind, name, address, operator: _operator, surveyedAt, ...claim } = classifyOsmTags({ amenity: 'parking', ...tags }, NOW);
  return {
    externalId: osmId,
    geometry: pointGeometry(position),
    position,
    entrance: null,
    entranceSource: null,
    kind,
    name,
    address,
    claim,
    raw: { tags },
    observedAt: '2025-01-01T00:00:00.000Z',
    surveyedAt: surveyedAt ? `${surveyedAt}T00:00:00.000Z` : null,
    sourceUrl: osmElementUrl(osmId),
    osmRef: osmId,
    ...extra,
  };
}

export function officialRecord(id: string, position: GeoPoint, claim: 'paid' | 'free' | 'unknown', kind: ParkingKind = 'garage'): NormalizedSourceRecord {
  const sourceClaim: SourceClaim = {
    claim,
    feeRule: { ...EMPTY_FEE_RULE, base: claim },
    maxStay: null,
    access: 'public',
    openingHours: null,
    requiresDisc: false,
    capacity: 100,
    priceText: null,
    evidence: [`Test official dataset: ${claim}`],
  };
  return {
    externalId: id,
    geometry: pointGeometry(position),
    position,
    entrance: null,
    entranceSource: null,
    kind,
    name: `Official ${id}`,
    address: null,
    claim: sourceClaim,
    raw: { id },
    observedAt: '2026-09-01T00:00:00.000Z',
    surveyedAt: null,
    sourceUrl: 'https://example.test/dataset',
    osmRef: null,
  };
}

/** A scripted adapter: returns whatever the test sets on `next`. */
export class FakeAdapter implements SourceAdapter {
  next: AdapterResult | Error = { records: [], rejected: [], complete: true, datasetModifiedAt: null, warnings: [] };

  constructor(readonly descriptor: SourceDescriptor) {}

  async fetchCity(): Promise<AdapterResult> {
    if (this.next instanceof Error) throw this.next;
    return this.next;
  }

  set(records: NormalizedSourceRecord[], complete = true): void {
    this.next = { records, rejected: [], complete, datasetModifiedAt: null, warnings: [] };
  }
}

export const OSM_DESCRIPTOR: SourceDescriptor = {
  id: OSM_SOURCE.id,
  kind: 'osm',
  name: OSM_SOURCE.name,
  license: OSM_SOURCE.license,
  attribution: OSM_SOURCE.attribution,
  url: null,
  termsUrl: null,
  reliability: OSM_SOURCE.reliability,
  refreshTtlDays: OSM_SOURCE.refreshTtlDays,
  confirmTtlDays: OSM_SOURCE.confirmTtlDays,
  cityIds: ['malaga'],
  connection: 'connected',
  note: null,
  matchRadiusMeters: 40,
};

export const OFFICIAL_DESCRIPTOR: SourceDescriptor = {
  id: 'malaga-aparcamientos-rotacion',
  kind: 'official',
  name: 'Ayuntamiento de Málaga — car parks with rotation spaces',
  license: 'CC BY-SA 4.0',
  attribution: 'Ayuntamiento de Málaga',
  url: null,
  termsUrl: null,
  reliability: 0.9,
  refreshTtlDays: 30,
  confirmTtlDays: 730,
  cityIds: ['malaga'],
  connection: 'connected',
  note: null,
  matchRadiusMeters: 80,
};

export const quietImport = { logger: silentLogger, nowMs: () => NOW };
