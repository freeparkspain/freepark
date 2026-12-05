// ─── FreePark parking trust model ─────────────────────────────────────────────
// One vocabulary shared by the API server and the mobile client. The core rule:
// a parking is only ever called free when a source SAYS so — missing data is
// `unknown`, contradicting data is `needs_review`, and a single community claim
// without verification is `likely_free`, never `confirmed_free`.

export const FEE_STATUSES = [
  /** Free, confirmed by an authoritative or recently verified source. */
  'confirmed_free',
  /** A source says free (e.g. OSM fee=no) but nothing has verified it recently. */
  'likely_free',
  /** Free only at some times / under conditions (schedule, disc, max stay…). */
  'conditional',
  /** Paid, according to at least one source and contradicted by none. */
  'paid',
  /** No source says anything about the fee. */
  'unknown',
  /** Sources contradict each other, or users dispute the status. */
  'needs_review',
] as const;

export type FeeStatus = (typeof FEE_STATUSES)[number];

/** What a single source claims about the fee. */
export type FeeClaim = 'free' | 'paid' | 'conditional' | 'unknown';

export const PARKING_KINDS = [
  'street', 'surface', 'multi_storey', 'underground', 'rooftop', 'garage', 'other', 'unknown',
] as const;
export type ParkingKind = (typeof PARKING_KINDS)[number];

export const ACCESS_LEVELS = [
  'public', 'customers', 'permit', 'residents', 'private', 'no', 'unknown',
] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

export const SOURCE_KINDS = ['osm', 'official', 'operator', 'user_report', 'moderator'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/**
 * A fee rule as written by a source. `base` applies whenever no override
 * matches; overrides follow OSM conditional semantics (the right-most matching
 * condition wins). Raw schedule text is kept — it is re-parsed on evaluation
 * so the rule stays serialisable and auditable.
 */
export interface FeeRule {
  base:      'free' | 'paid' | 'unknown';
  overrides: FeeOverride[];
  /** The fee varies in a way we cannot evaluate (fee=interval, non-time conditions…). */
  unresolvedVariation: boolean;
}

export interface FeeOverride {
  claim:    'free' | 'paid';
  schedule: string;
}

export interface MaxStayRule {
  /** Unconditional limit in minutes (null = none stated). */
  minutes:     number | null;
  /** Time-dependent limits, right-most match wins. */
  conditional: { minutes: number; schedule: string }[];
  /** A limit exists but could not be parsed. */
  unparsed:    string | null;
}

/** Normalised content of ONE source record — what that source claims. */
export interface SourceClaim {
  claim:         FeeClaim;
  feeRule:       FeeRule;
  maxStay:       MaxStayRule | null;
  access:        AccessLevel;
  /** Facility opening hours (raw OSM syntax), when stated. */
  openingHours:  string | null;
  requiresDisc:  boolean;
  capacity:      number | null;
  /** Price text exactly as published by the source (never invented). */
  priceText:     string | null;
  /** Human-readable evidence lines, e.g. 'OSM fee=no'. */
  evidence:      string[];
}

/** A source claim plus provenance, as the resolver consumes it. */
export interface Observation {
  sourceId:      string;
  sourceKind:    SourceKind;
  sourceName:    string;
  externalId:    string;
  url:           string | null;
  license:       string | null;
  attribution:   string | null;
  /** 0–1 trust weight for fee claims from this source. */
  reliability:   number;
  data:          SourceClaim;
  /** When the record last changed at the source (ISO), if known. */
  observedAt:    string | null;
  /** When FreePark last fetched it successfully (ISO). */
  fetchedAt:     string;
  /** On-the-ground verification date (ISO), if the source states one. */
  surveyedAt:    string | null;
  /** Still present in the latest successful import of its source. */
  active:        boolean;
  /** Days after `fetchedAt` before this record counts as stale. */
  refreshTtlDays: number;
  /** Days a confirmation from this source stays valid; null = can never confirm. */
  confirmTtlDays: number | null;
  /** Distinct reporter key for approved user reports (hashed). */
  reporterKey?:  string;
}

export interface SourceSummary {
  sourceId:    string;
  sourceKind:  SourceKind;
  sourceName:  string;
  externalId:  string;
  url:         string | null;
  license:     string | null;
  attribution: string | null;
  claim:       FeeClaim;
  observedAt:  string | null;
  fetchedAt:   string;
  surveyedAt:  string | null;
  stale:       boolean;
  evidence:    string[];
}

/** The resolved, explainable fee picture for one parking. */
export interface ResolvedFeeInfo {
  status:         FeeStatus;
  /** 0–1. */
  confidence:     number;
  /** True only when a confirming source backs the status. */
  verified:       boolean;
  /** Effective fee rule (from the most reliable consistent source). */
  feeRule:        FeeRule | null;
  maxStay:        MaxStayRule | null;
  access:         AccessLevel;
  openingHours:   string | null;
  requiresDisc:   boolean;
  capacity:       number | null;
  priceText:      string | null;
  /** Why the status is what it is — shown to users. */
  reasons:        string[];
  conflicts:      string[];
  lastVerifiedAt: string | null;
  lastUpdatedAt:  string | null;
  /** After this instant the status must be re-checked (ISO). */
  validUntil:     string | null;
  stale:          boolean;
  sources:        SourceSummary[];
}

export const EMPTY_FEE_RULE: FeeRule = { base: 'unknown', overrides: [], unresolvedVariation: false };

export function isFeeStatus(value: unknown): value is FeeStatus {
  return typeof value === 'string' && (FEE_STATUSES as readonly string[]).includes(value);
}

export function isParkingKind(value: unknown): value is ParkingKind {
  return typeof value === 'string' && (PARKING_KINDS as readonly string[]).includes(value);
}

export function isAccessLevel(value: unknown): value is AccessLevel {
  return typeof value === 'string' && (ACCESS_LEVELS as readonly string[]).includes(value);
}

/** Access levels a typical driver cannot use. */
export function isRestrictedAccess(access: AccessLevel): boolean {
  return access === 'private' || access === 'no' || access === 'customers'
    || access === 'permit' || access === 'residents';
}
