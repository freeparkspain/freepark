import { CityConfig } from '../../../shared/cities';
import { GeoPoint, isValidGeoPoint } from '../../../shared/geo';
import { EMPTY_FEE_RULE, FeeClaim, ParkingKind, SourceClaim, SourceKind, AccessLevel } from '../../../shared/parking/model';
import { isInside, pointGeometry } from './geometry';
import { HttpError, fetchJsonWithRetry } from './http';
import {
  AdapterContext,
  AdapterResult,
  NormalizedSourceRecord,
  RejectedRecord,
  SourceAdapter,
  SourceDescriptor,
} from './types';

// ─── Official / operator GeoJSON point datasets ───────────────────────────────
// A generic adapter configured per dataset. The `interpret` function turns ONE
// feature's properties into a claim — and must only state what the dataset
// actually says. Unknown stays unknown.

export interface FeatureInterpretation {
  externalId: string;
  name:       string | null;
  address:    string | null;
  kind:       ParkingKind;
  claim:      FeeClaim;
  access:     AccessLevel;
  capacity:   number | null;
  evidence:   string[];
}

export interface GeoJsonSourceConfig {
  id:              string;
  kind:            Extract<SourceKind, 'official' | 'operator'>;
  name:            string;
  cityId:          string;
  dataUrl:         string;
  /** CKAN package_show URL used to read the dataset modification date (optional). */
  metadataUrl:     string | null;
  datasetPageUrl:  string | null;
  license:         string;
  attribution:     string;
  termsUrl:        string | null;
  reliability:     number;
  refreshTtlDays:  number;
  confirmTtlDays:  number | null;
  matchRadiusMeters: number;
  note:            string | null;
  interpret(properties: Record<string, unknown>, featureId: string | null): FeatureInterpretation | { reject: string };
}

interface Feature {
  type?: unknown;
  id?: unknown;
  geometry?: { type?: unknown; coordinates?: unknown } | null;
  properties?: Record<string, unknown> | null;
}

function featurePoint(feature: Feature): GeoPoint | null {
  const geometry = feature.geometry;
  if (!geometry || geometry.type !== 'Point' || !Array.isArray(geometry.coordinates)) return null;
  const [longitude, latitude] = geometry.coordinates as unknown[];
  const point = { latitude, longitude };
  return isValidGeoPoint(point) ? point : null;
}

function buildClaim(interpretation: FeatureInterpretation): SourceClaim {
  const base = interpretation.claim === 'free' || interpretation.claim === 'paid' ? interpretation.claim : 'unknown';
  return {
    claim: interpretation.claim,
    feeRule: interpretation.claim === 'conditional'
      ? { base: 'unknown', overrides: [], unresolvedVariation: true }
      : { ...EMPTY_FEE_RULE, base },
    maxStay: null,
    access: interpretation.access,
    openingHours: null,
    requiresDisc: false,
    capacity: interpretation.capacity,
    priceText: null,
    evidence: interpretation.evidence,
  };
}

export class GeoJsonSourceAdapter implements SourceAdapter {
  readonly descriptor: SourceDescriptor;

  constructor(
    private readonly config: GeoJsonSourceConfig,
    private readonly fetchImpl?: typeof fetch,
  ) {
    this.descriptor = {
      id: config.id,
      kind: config.kind,
      name: config.name,
      license: config.license,
      attribution: config.attribution,
      url: config.datasetPageUrl ?? config.dataUrl,
      termsUrl: config.termsUrl,
      reliability: config.reliability,
      refreshTtlDays: config.refreshTtlDays,
      confirmTtlDays: config.confirmTtlDays,
      cityIds: [config.cityId],
      connection: 'connected',
      note: config.note,
      matchRadiusMeters: config.matchRadiusMeters,
    };
  }

  private async datasetModifiedAt(context: AdapterContext): Promise<string | null> {
    if (!this.config.metadataUrl) return null;
    try {
      const json = await fetchJsonWithRetry<{ success?: boolean; result?: { metadata_modified?: unknown } }>(
        this.config.metadataUrl,
        { timeoutMs: 20_000, maxAttempts: 2, signal: context.signal, logger: context.logger, label: `${this.config.id}:metadata`, fetchImpl: this.fetchImpl },
      );
      const modified = json.result?.metadata_modified;
      if (typeof modified !== 'string') return null;
      // CKAN timestamps are UTC without a zone suffix.
      const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(modified) ? modified : `${modified}Z`);
      return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw error;
      context.logger.warn({ source: this.config.id, error: error instanceof Error ? error.message : String(error) }, 'dataset metadata unavailable');
      return null;
    }
  }

  async fetchCity(city: CityConfig, context: AdapterContext): Promise<AdapterResult> {
    if (city.id !== this.config.cityId) {
      return { records: [], rejected: [], complete: true, datasetModifiedAt: null, warnings: [`${this.config.id} does not cover ${city.id}`] };
    }
    const json = await fetchJsonWithRetry<{ type?: unknown; features?: unknown }>(this.config.dataUrl, {
      timeoutMs: 30_000,
      maxAttempts: 3,
      maxBytes: 20_000_000,
      signal: context.signal,
      logger: context.logger,
      label: this.config.id,
      fetchImpl: this.fetchImpl,
    });
    if (json.type !== 'FeatureCollection' || !Array.isArray(json.features)) {
      throw new HttpError(`${this.config.id}: response is not a GeoJSON FeatureCollection`, null, false);
    }
    const datasetModifiedAt = await this.datasetModifiedAt(context);

    const records: NormalizedSourceRecord[] = [];
    const rejected: RejectedRecord[] = [];
    const seen = new Set<string>();
    for (const raw of json.features as Feature[]) {
      const featureId = typeof raw?.id === 'string' || typeof raw?.id === 'number' ? String(raw.id) : null;
      const properties = raw?.properties && typeof raw.properties === 'object' ? raw.properties : {};
      const point = featurePoint(raw);
      if (!point) {
        rejected.push({ externalId: featureId, reason: 'missing or invalid point geometry' });
        continue;
      }
      if (!isInside(point, city.bbox)) {
        // e.g. placeholder [0,0] coordinates for not-yet-located facilities.
        rejected.push({ externalId: featureId, reason: `coordinates outside ${city.name} (${point.latitude}, ${point.longitude})` });
        continue;
      }
      const interpretation = this.config.interpret(properties, featureId);
      if ('reject' in interpretation) {
        rejected.push({ externalId: featureId, reason: interpretation.reject });
        continue;
      }
      if (seen.has(interpretation.externalId)) {
        rejected.push({ externalId: interpretation.externalId, reason: 'duplicate id in dataset' });
        continue;
      }
      seen.add(interpretation.externalId);
      records.push({
        externalId: interpretation.externalId,
        geometry: pointGeometry(point),
        position: point,
        entrance: null,
        entranceSource: null,
        kind: interpretation.kind,
        name: interpretation.name,
        address: interpretation.address,
        claim: buildClaim(interpretation),
        raw: properties,
        observedAt: datasetModifiedAt,
        surveyedAt: null,
        sourceUrl: this.config.datasetPageUrl,
        osmRef: null,
      });
    }

    return { records, rejected, complete: true, datasetModifiedAt, warnings: [] };
  }
}
