import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { CITIES } from '../../../shared/cities';
import { ACCESS_LEVELS, PARKING_KINDS } from '../../../shared/parking/model';
import { AppConfig } from '../config';
import { FeatureInterpretation, GeoJsonSourceAdapter, GeoJsonSourceConfig } from './geojsonAdapter';
import { MALAGA_RESIDENTS_SOURCE, MALAGA_ROTATION_SOURCE } from './malaga';
import { OverpassAdapter } from './overpassAdapter';
import { SourceAdapter, SourceDescriptor } from './types';

// ─── Source registry ──────────────────────────────────────────────────────────
// Every source FreePark knows about, including ones that are NOT connected —
// declared so the API and docs are transparent about what is missing.

export const USER_REPORT_SOURCE: SourceDescriptor = {
  id: 'user-reports',
  kind: 'user_report',
  name: 'FreePark user reports (moderated)',
  license: null,
  attribution: 'FreePark users',
  url: null,
  termsUrl: null,
  reliability: 0.65,
  refreshTtlDays: 180,
  confirmTtlDays: 180,
  cityIds: CITIES.map((city) => city.id),
  connection: 'connected',
  note: 'Only reports approved by a moderator count; two independent approvals are needed to confirm a status.',
  matchRadiusMeters: 0,
};

export const MODERATION_SOURCE: SourceDescriptor = {
  id: 'moderation',
  kind: 'moderator',
  name: 'FreePark moderation',
  license: null,
  attribution: 'FreePark moderators',
  url: null,
  termsUrl: null,
  reliability: 0.95,
  refreshTtlDays: 365,
  confirmTtlDays: 365,
  cityIds: CITIES.map((city) => city.id),
  connection: 'connected',
  note: 'Explicit moderator decisions resolving disputes; reopened automatically when a source changes afterwards.',
  matchRadiusMeters: 0,
};

/** Declared but not fetchable — kept visible on /health and /sources. */
export const UNAVAILABLE_SOURCES: SourceDescriptor[] = [
  {
    id: 'malaga-sare-zones',
    kind: 'official',
    name: 'Málaga SARE regulated street parking zones',
    license: null,
    attribution: null,
    url: 'https://datosabiertos.malaga.eu/dataset/plazas-aparcamientos-s-a-re',
    termsUrl: null,
    reliability: 0.9,
    refreshTtlDays: 30,
    confirmTtlDays: 730,
    cityIds: ['malaga'],
    connection: 'unavailable',
    note: 'The open data portal only publishes 2013 SARE statistics without zone geometry or schedules. Connect when the city or the operator publishes current zones.',
    matchRadiusMeters: 30,
  },
  {
    id: 'operator-feed',
    kind: 'operator',
    name: 'Parking operator feed (tariffs / opening hours)',
    license: null,
    attribution: null,
    url: null,
    termsUrl: null,
    reliability: 0.85,
    refreshTtlDays: 7,
    confirmTtlDays: 90,
    cityIds: CITIES.map((city) => city.id),
    connection: 'not_configured',
    note: 'Requires an agreement and credentials with an operator. Once a GeoJSON export is available, declare it in SOURCES_CONFIG_FILE.',
    matchRadiusMeters: 80,
  },
];

// ── Extra GeoJSON sources declared in a JSON file (other cities, operators) ──

const ExtraSourceSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{3,60}$/),
  kind: z.enum(['official', 'operator']),
  name: z.string().min(3).max(200),
  cityId: z.string(),
  dataUrl: z.string().url(),
  metadataUrl: z.string().url().nullable().default(null),
  datasetPageUrl: z.string().url().nullable().default(null),
  license: z.string().min(1),
  attribution: z.string().min(1),
  termsUrl: z.string().url().nullable().default(null),
  reliability: z.number().min(0).max(1),
  refreshTtlDays: z.number().int().positive(),
  confirmTtlDays: z.number().int().positive().nullable(),
  matchRadiusMeters: z.number().min(0).max(500).default(60),
  note: z.string().nullable().default(null),
  mapping: z.object({
    idProperty: z.string(),
    nameProperty: z.string().optional(),
    addressProperty: z.string().optional(),
    capacityProperty: z.string().optional(),
    kind: z.enum(PARKING_KINDS),
    /** The dataset-level claim this source makes (e.g. "all features are paid car parks"). */
    claim: z.enum(['free', 'paid', 'conditional', 'unknown']),
    access: z.enum(ACCESS_LEVELS).default('unknown'),
    evidence: z.string().min(5),
  }),
});

const ExtraSourcesFileSchema = z.object({ sources: z.array(ExtraSourceSchema).max(50) });

type ExtraSource = z.infer<typeof ExtraSourceSchema>;

function declarativeConfig(source: ExtraSource): GeoJsonSourceConfig {
  const { mapping } = source;
  const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
  return {
    ...source,
    interpret(properties): FeatureInterpretation | { reject: string } {
      const rawId = properties[mapping.idProperty];
      const id = typeof rawId === 'number' ? String(rawId) : text(rawId);
      if (!id) return { reject: `missing ${mapping.idProperty}` };
      const rawCapacity = mapping.capacityProperty ? Number(properties[mapping.capacityProperty]) : NaN;
      return {
        externalId: id,
        name: mapping.nameProperty ? text(properties[mapping.nameProperty]) : null,
        address: mapping.addressProperty ? text(properties[mapping.addressProperty]) : null,
        kind: mapping.kind,
        claim: mapping.claim,
        access: mapping.access,
        capacity: Number.isInteger(rawCapacity) && rawCapacity >= 0 ? rawCapacity : null,
        evidence: [mapping.evidence],
      };
    },
  };
}

export function loadExtraSources(file: string | undefined): GeoJsonSourceConfig[] {
  if (!file) return [];
  const parsed = ExtraSourcesFileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
  if (!parsed.success) {
    throw new Error(`Invalid SOURCES_CONFIG_FILE: ${parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`);
  }
  for (const source of parsed.data.sources) {
    if (!CITIES.some((city) => city.id === source.cityId)) {
      throw new Error(`SOURCES_CONFIG_FILE: unknown city "${source.cityId}" for source ${source.id}`);
    }
  }
  return parsed.data.sources.map(declarativeConfig);
}

export interface SourceRegistry {
  adapters:     SourceAdapter[];
  /** Every descriptor, fetchable or not. */
  descriptors:  SourceDescriptor[];
  find(id: string): SourceAdapter | null;
}

export function buildRegistry(config: AppConfig, fetchImpl?: typeof fetch): SourceRegistry {
  const adapters: SourceAdapter[] = [
    new OverpassAdapter({
      urls: config.OVERPASS_URLS,
      userAgent: config.OVERPASS_USER_AGENT,
      tileDegrees: config.OVERPASS_TILE_DEGREES,
      delayMs: config.OVERPASS_DELAY_MS,
      fetchImpl,
    }, CITIES.map((city) => city.id)),
    new GeoJsonSourceAdapter(MALAGA_ROTATION_SOURCE, fetchImpl),
    new GeoJsonSourceAdapter(MALAGA_RESIDENTS_SOURCE, fetchImpl),
    ...loadExtraSources(config.SOURCES_CONFIG_FILE).map((source) => new GeoJsonSourceAdapter(source, fetchImpl)),
  ];
  const descriptors = [
    ...adapters.map((adapter) => adapter.descriptor),
    USER_REPORT_SOURCE,
    MODERATION_SOURCE,
    ...UNAVAILABLE_SOURCES,
  ];
  return {
    adapters,
    descriptors,
    find: (id) => adapters.find((adapter) => adapter.descriptor.id === id) ?? null,
  };
}
