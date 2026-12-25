import { GeoBBox, GeoPoint } from '../../../shared/geo';
import { FeeFilter } from '../../../shared/parking/eligibility';
import { Db } from '../db/db';

// ─── PostGIS queries ──────────────────────────────────────────────────────────
// SQL does the spatial pre-selection (GIST indexes) and a coarse status
// pre-filter; the exact arrival-time evaluation runs in shared TypeScript so
// the API and the app apply the identical rule.

export interface ParkingRow {
  id:               string;
  city_id:          string;
  osm_ref:          string | null;
  name:             string | null;
  kind:             string;
  address:          string | null;
  lat:              number;
  lon:              number;
  entrance_lat:     number | null;
  entrance_lon:     number | null;
  entrance_source:  string | null;
  geometry:         string;
  street_sides:     string | null;
  fee_info:         unknown;
  fee_status:       string;
  confidence:       number;
  distance_m?:      number | null;
}

export interface QueryFilters {
  filter:            FeeFilter;
  includeRestricted: boolean;
  /** Also return customers-only car parks (the app labels them). */
  includeCustomers?: boolean;
}

const SELECT_COLUMNS = `
  p.id, p.city_id, p.osm_ref, p.name, p.kind, p.address,
  ST_Y(p.centroid::geometry) AS lat, ST_X(p.centroid::geometry) AS lon,
  CASE WHEN p.entrance IS NULL THEN NULL ELSE ST_Y(p.entrance::geometry) END AS entrance_lat,
  CASE WHEN p.entrance IS NULL THEN NULL ELSE ST_X(p.entrance::geometry) END AS entrance_lon,
  p.entrance_source,
  ST_AsGeoJSON(ST_SimplifyPreserveTopology(p.geom, 0.000005), 7) AS geometry,
  (SELECT r.raw->'tags'->>'__parking_sides' FROM parking_source_records r
    WHERE r.parking_id = p.id AND r.source_id = 'osm' AND r.active LIMIT 1) AS street_sides,
  p.fee_info, p.fee_status, p.confidence`;

/** Status pre-filter; the final decision is made by matchesFeeFilter(). */
function statusClause(filter: FeeFilter): string {
  switch (filter) {
    case 'free':        return `AND p.fee_status IN ('confirmed_free', 'likely_free', 'conditional')`;
    case 'conditional': return `AND p.fee_status = 'conditional'`;
    case 'paid':        return `AND p.fee_status = 'paid'`;
    default:            return '';
  }
}

function restrictionClause({ includeRestricted, includeCustomers }: QueryFilters): string {
  if (includeRestricted) return '';
  return `AND p.access NOT IN ('private', 'no', 'permit', 'residents'${includeCustomers ? '' : `, 'customers'`})`;
}

/** Parkings whose every source record disappeared are hidden. */
const HAS_ACTIVE_SOURCE = `AND EXISTS (SELECT 1 FROM parking_source_records r WHERE r.parking_id = p.id AND r.active)`;

const STATUS_ORDER = `CASE p.fee_status
  WHEN 'confirmed_free' THEN 0 WHEN 'conditional' THEN 1 WHEN 'likely_free' THEN 2
  WHEN 'paid' THEN 3 WHEN 'needs_review' THEN 4 ELSE 5 END`;

export async function queryBbox(db: Db, bbox: GeoBBox, filters: QueryFilters, cap: number): Promise<ParkingRow[]> {
  const result = await db.query<ParkingRow>(
    `SELECT ${SELECT_COLUMNS}, NULL::float8 AS distance_m
       FROM parkings p
      WHERE p.geom && ST_MakeEnvelope($1, $2, $3, $4, 4326)
        ${statusClause(filters.filter)} ${restrictionClause(filters)} ${HAS_ACTIVE_SOURCE}
      ORDER BY ${STATUS_ORDER}, p.confidence DESC, p.id
      LIMIT $5`,
    [bbox.west, bbox.south, bbox.east, bbox.north, cap],
  );
  return result.rows;
}

export async function queryNearby(
  db: Db,
  center: GeoPoint,
  radiusMeters: number,
  filters: QueryFilters,
  cap: number,
): Promise<ParkingRow[]> {
  const result = await db.query<ParkingRow>(
    `SELECT ${SELECT_COLUMNS},
            ST_Distance(p.centroid, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography) AS distance_m
       FROM parkings p
      WHERE ST_DWithin(p.centroid, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $3)
        ${statusClause(filters.filter)} ${restrictionClause(filters)} ${HAS_ACTIVE_SOURCE}
      ORDER BY distance_m, p.id
      LIMIT $4`,
    [center.longitude, center.latitude, radiusMeters, cap],
  );
  return result.rows;
}

/**
 * Parkings within `corridorMeters` of the route line, plus (optionally) those
 * within `destinationRadius` of the destination. The route is passed as a
 * GeoJSON parameter — never interpolated into SQL.
 */
export async function queryCorridor(
  db: Db,
  route: GeoPoint[],
  corridorMeters: number,
  destination: GeoPoint | null,
  destinationRadiusMeters: number,
  filters: QueryFilters,
  cap: number,
): Promise<ParkingRow[]> {
  const line = JSON.stringify({
    type: 'LineString',
    coordinates: route.map((point) => [point.longitude, point.latitude]),
  });
  const result = await db.query<ParkingRow>(
    `WITH route AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS g)
     SELECT ${SELECT_COLUMNS},
            ST_Distance(p.centroid, route.g::geography) AS distance_m
       FROM parkings p, route
      WHERE (ST_DWithin(p.centroid, route.g::geography, $2)
             OR ($3::float8 IS NOT NULL
                 AND ST_DWithin(p.centroid, ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography, $5)))
        ${statusClause(filters.filter)} ${restrictionClause(filters)} ${HAS_ACTIVE_SOURCE}
      ORDER BY distance_m, p.id
      LIMIT $6`,
    [line, corridorMeters, destination?.longitude ?? null, destination?.latitude ?? null, destinationRadiusMeters, cap],
  );
  return result.rows;
}

export async function queryById(db: Db, id: string): Promise<ParkingRow | null> {
  const result = await db.query<ParkingRow>(
    `SELECT ${SELECT_COLUMNS}, NULL::float8 AS distance_m FROM parkings p WHERE p.id = $1`,
    [id],
  );
  return result.rows[0] ?? null;
}
