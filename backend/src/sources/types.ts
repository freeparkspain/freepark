import { CityConfig } from '../../../shared/cities';
import { GeoPoint } from '../../../shared/geo';
import { ParkingKind, SourceClaim, SourceKind } from '../../../shared/parking/model';
import { Logger } from './http';

// ─── Source adapters — one internal format for every data source ─────────────

export type GeoJsonGeometry =
  | { type: 'Point'; coordinates: [number, number] }
  | { type: 'LineString'; coordinates: [number, number][] }
  | { type: 'Polygon'; coordinates: [number, number][][] };

export interface NormalizedSourceRecord {
  /** Stable id within the source (dedupe key together with the source id). */
  externalId:     string;
  geometry:       GeoJsonGeometry;
  /** Representative point (centroid / label point). */
  position:       GeoPoint;
  entrance:       GeoPoint | null;
  entranceSource: string | null;
  kind:           ParkingKind;
  name:           string | null;
  address:        string | null;
  claim:          SourceClaim;
  /** Raw source attributes, kept for audit. Never personal data. */
  raw:            Record<string, unknown>;
  observedAt:     string | null;
  surveyedAt:     string | null;
  sourceUrl:      string | null;
  /** OSM element reference, for OSM-derived records. */
  osmRef:         string | null;
}

export interface RejectedRecord {
  externalId: string | null;
  reason:     string;
}

export interface AdapterResult {
  records:  NormalizedSourceRecord[];
  rejected: RejectedRecord[];
  /** True only when the WHOLE city was fetched — required before deactivating missing records. */
  complete: boolean;
  /** Source-level metadata timestamp (e.g. dataset modification date). */
  datasetModifiedAt: string | null;
  warnings: string[];
}

export type SourceConnection = 'connected' | 'not_configured' | 'unavailable' | 'error';

export interface SourceDescriptor {
  id:             string;
  kind:           SourceKind;
  name:           string;
  license:        string | null;
  attribution:    string | null;
  url:            string | null;
  termsUrl:       string | null;
  reliability:    number;
  refreshTtlDays: number;
  confirmTtlDays: number | null;
  /** Cities this source covers. */
  cityIds:        string[];
  connection:     SourceConnection;
  note:           string | null;
  /** Max distance (m) to link a record to an existing parking from another source. */
  matchRadiusMeters: number;
}

export interface AdapterContext {
  signal?: AbortSignal;
  logger:  Logger;
  nowMs:   number;
}

export interface SourceAdapter {
  readonly descriptor: SourceDescriptor;
  fetchCity(city: CityConfig, context: AdapterContext): Promise<AdapterResult>;
}

/** A source that is declared (for transparency) but cannot be fetched. */
export class UnavailableSourceError extends Error {
  constructor(readonly sourceId: string, reason: string) {
    super(reason);
    this.name = 'UnavailableSourceError';
  }
}
