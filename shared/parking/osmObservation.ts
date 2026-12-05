import { Observation } from './model';
import { classifyOsmTags, OsmClassification } from './osmClassifier';

// ─── OpenStreetMap as a data source ───────────────────────────────────────────
// OSM is a community source: reliable enough to SIGNAL a status, not to confirm
// it — except through an explicit on-site survey date (check_date), which then
// confirms for `confirmTtlDays`.

export const OSM_SOURCE = {
  id:             'osm',
  kind:           'osm' as const,
  name:           'OpenStreetMap',
  license:        'ODbL-1.0',
  attribution:    '© OpenStreetMap contributors',
  reliability:    0.6,
  /** A record not re-imported within this window is stale. */
  refreshTtlDays: 14,
  /** How long an OSM check_date keeps confirming a status. */
  confirmTtlDays: 730,
};

export function osmElementUrl(osmId: string): string | null {
  const match = /^([nwr])(\d+)$/.exec(osmId);
  if (!match) return null;
  const type = match[1] === 'n' ? 'node' : match[1] === 'w' ? 'way' : 'relation';
  return `https://www.openstreetmap.org/${type}/${match[2]}`;
}

export interface OsmObservationInput {
  osmId:      string;
  tags:       Record<string, string>;
  fetchedAt:  string;
  observedAt: string | null;
  active?:    boolean;
}

export function buildOsmObservation(
  input: OsmObservationInput,
  nowMs = Date.now(),
  classification: OsmClassification = classifyOsmTags(input.tags, nowMs),
): Observation {
  return {
    sourceId:       OSM_SOURCE.id,
    sourceKind:     OSM_SOURCE.kind,
    sourceName:     OSM_SOURCE.name,
    externalId:     input.osmId,
    url:            osmElementUrl(input.osmId),
    license:        OSM_SOURCE.license,
    attribution:    OSM_SOURCE.attribution,
    reliability:    OSM_SOURCE.reliability,
    data:           classification,
    observedAt:     input.observedAt,
    fetchedAt:      input.fetchedAt,
    surveyedAt:     classification.surveyedAt === null ? null : `${classification.surveyedAt}T00:00:00.000Z`,
    active:         input.active ?? true,
    refreshTtlDays: OSM_SOURCE.refreshTtlDays,
    confirmTtlDays: OSM_SOURCE.confirmTtlDays,
  };
}
