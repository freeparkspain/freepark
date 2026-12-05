-- FreePark schema v1 — PostgreSQL 15+ with PostGIS 3.
-- Coordinates are WGS84 (SRID 4326). Distances use geography (metres).

CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE cities (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  country_code  text NOT NULL,
  time_zone     text NOT NULL,
  bbox          geometry(Polygon, 4326) NOT NULL,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Every place a fee claim can come from, with its licence and trust settings.
CREATE TABLE data_sources (
  id                text PRIMARY KEY,
  kind              text NOT NULL CHECK (kind IN ('osm', 'official', 'operator', 'user_report', 'moderator')),
  name              text NOT NULL,
  license           text,
  attribution       text,
  url               text,
  terms_url         text,
  reliability       real NOT NULL CHECK (reliability BETWEEN 0 AND 1),
  refresh_ttl_days  integer NOT NULL CHECK (refresh_ttl_days > 0),
  confirm_ttl_days  integer CHECK (confirm_ttl_days IS NULL OR confirm_ttl_days > 0),
  enabled           boolean NOT NULL DEFAULT false,
  connection        text NOT NULL DEFAULT 'not_configured'
                    CHECK (connection IN ('connected', 'not_configured', 'unavailable', 'error')),
  note              text,
  last_success_at   timestamptz,
  last_error_at     timestamptz,
  last_error        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE parkings (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  city_id                text NOT NULL REFERENCES cities(id),
  kind                   text NOT NULL DEFAULT 'unknown'
                         CHECK (kind IN ('street', 'surface', 'multi_storey', 'underground', 'rooftop', 'garage', 'other', 'unknown')),
  name                   text,
  address                text,
  -- Full shape (point, street line or area) and a representative point.
  geom                   geometry(Geometry, 4326) NOT NULL,
  centroid               geography(Point, 4326) NOT NULL,
  -- Routable entrance, only when a source maps one.
  entrance               geography(Point, 4326),
  entrance_source        text,
  -- Primary OpenStreetMap element ('w123'), when the parking exists in OSM.
  osm_ref                text,
  -- Resolved status (see shared/parking/resolver.ts). fee_info is the full,
  -- explainable ResolvedFeeInfo snapshot returned by the API.
  fee_status             text NOT NULL DEFAULT 'unknown'
                         CHECK (fee_status IN ('confirmed_free', 'likely_free', 'conditional', 'paid', 'unknown', 'needs_review')),
  confidence             real NOT NULL DEFAULT 0 CHECK (confidence BETWEEN 0 AND 1),
  verified               boolean NOT NULL DEFAULT false,
  fee_info               jsonb,
  access                 text NOT NULL DEFAULT 'unknown'
                         CHECK (access IN ('public', 'customers', 'permit', 'residents', 'private', 'no', 'unknown')),
  capacity               integer CHECK (capacity IS NULL OR capacity >= 0),
  max_stay_minutes       integer,
  last_verified_at       timestamptz,
  last_source_update_at  timestamptz,
  -- After this instant the status must be re-resolved (sources age out).
  valid_until            timestamptz,
  stale                  boolean NOT NULL DEFAULT false,
  moderation_status      text NOT NULL DEFAULT 'auto' CHECK (moderation_status IN ('auto', 'needs_review', 'reviewed')),
  resolved_at            timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX parkings_centroid_gix ON parkings USING GIST (centroid);
CREATE INDEX parkings_geom_gix ON parkings USING GIST (geom);
CREATE INDEX parkings_city_status_idx ON parkings (city_id, fee_status);
CREATE INDEX parkings_valid_until_idx ON parkings (valid_until);
CREATE INDEX parkings_moderation_idx ON parkings (moderation_status) WHERE moderation_status = 'needs_review';
CREATE UNIQUE INDEX parkings_osm_ref_uidx ON parkings (osm_ref) WHERE osm_ref IS NOT NULL;

-- One row per (source, external id): re-running an import updates in place,
-- it never duplicates.
CREATE TABLE parking_source_records (
  id                  bigserial PRIMARY KEY,
  parking_id          uuid NOT NULL REFERENCES parkings(id) ON DELETE CASCADE,
  source_id           text NOT NULL REFERENCES data_sources(id),
  external_id         text NOT NULL,
  claim               jsonb NOT NULL,
  raw                 jsonb NOT NULL,
  geom                geometry(Geometry, 4326) NOT NULL,
  position            geography(Point, 4326) NOT NULL,
  entrance            geography(Point, 4326),
  entrance_source     text,
  kind                text NOT NULL DEFAULT 'unknown',
  name                text,
  address             text,
  source_url          text,
  content_hash        text NOT NULL,
  observed_at         timestamptz,
  surveyed_at         timestamptz,
  first_seen_at       timestamptz NOT NULL DEFAULT now(),
  fetched_at          timestamptz NOT NULL,
  last_changed_at     timestamptz NOT NULL DEFAULT now(),
  active              boolean NOT NULL DEFAULT true,
  last_import_run_id  bigint,
  UNIQUE (source_id, external_id)
);

CREATE INDEX psr_parking_idx ON parking_source_records (parking_id);
CREATE INDEX psr_geom_gix ON parking_source_records USING GIST (geom);

CREATE TABLE parking_status_history (
  id              bigserial PRIMARY KEY,
  parking_id      uuid NOT NULL REFERENCES parkings(id) ON DELETE CASCADE,
  changed_at      timestamptz NOT NULL DEFAULT now(),
  old_status      text,
  new_status      text NOT NULL,
  old_confidence  real,
  new_confidence  real NOT NULL,
  reason          text NOT NULL,
  actor           text NOT NULL
);

CREATE INDEX psh_parking_idx ON parking_status_history (parking_id, changed_at DESC);

-- User reports never change a status directly: they wait for moderation.
-- reporter_hash is an HMAC of a random install id — no account, IP or location.
CREATE TABLE user_reports (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parking_id       uuid NOT NULL REFERENCES parkings(id) ON DELETE CASCADE,
  reported_status  text NOT NULL CHECK (reported_status IN ('free', 'paid', 'conditional', 'restricted', 'not_exist')),
  comment          text CHECK (comment IS NULL OR char_length(comment) <= 500),
  observed_at      timestamptz NOT NULL,
  reporter_hash    text NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  moderated_by     text,
  moderated_at     timestamptz,
  moderation_note  text,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX user_reports_parking_idx ON user_reports (parking_id, status, created_at DESC);
CREATE INDEX user_reports_status_idx ON user_reports (status, created_at);
CREATE INDEX user_reports_reporter_idx ON user_reports (reporter_hash, created_at DESC);

-- A moderator's explicit resolution of a dispute; acts as a high-trust source.
CREATE TABLE moderation_decisions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parking_id     uuid NOT NULL REFERENCES parkings(id) ON DELETE CASCADE,
  claim          jsonb NOT NULL,
  reason         text NOT NULL,
  decided_by     text NOT NULL,
  decided_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz,
  superseded_at  timestamptz
);

CREATE INDEX moderation_parking_idx ON moderation_decisions (parking_id, decided_at DESC);

CREATE TABLE import_runs (
  id           bigserial PRIMARY KEY,
  source_id    text NOT NULL REFERENCES data_sources(id),
  city_id      text NOT NULL REFERENCES cities(id),
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'failed', 'partial')),
  fetched      integer NOT NULL DEFAULT 0,
  created      integer NOT NULL DEFAULT 0,
  updated      integer NOT NULL DEFAULT 0,
  unchanged    integer NOT NULL DEFAULT 0,
  deactivated  integer NOT NULL DEFAULT 0,
  rejected     integer NOT NULL DEFAULT 0,
  error        text
);

CREATE INDEX import_runs_source_idx ON import_runs (source_id, city_id, started_at DESC);
