import { isPureTimeCondition, parseConditionalValue, parseDurationMinutes } from './conditional';
import {
  AccessLevel,
  FeeClaim,
  FeeOverride,
  FeeRule,
  MaxStayRule,
  ParkingKind,
  SourceClaim,
} from './model';
import { parseScheduleCached } from './schedule';

// ─── OSM tags → explicit, testable fee claim ──────────────────────────────────
// Every rule here is about what the TAGS say — nothing is inferred from the
// absence of a tag:
//   fee=no                → claim 'free'   (a signal, not a confirmation)
//   fee=yes/paid/ticket   → claim 'paid'
//   no fee tag            → claim 'unknown' (never free)
//   fee=interval, …       → claim 'conditional' with an unresolved schedule
//   fee:conditional       → overrides, evaluated against arrival time
//   maxstay, disc, access, opening_hours → restrictions, kept separately
// `claim` speaks ONLY about money. Restrictions never turn into fee conflicts.

export interface OsmClassification extends SourceClaim {
  kind:       ParkingKind;
  name:       string | null;
  address:    string | null;
  operator:   string | null;
  /** check_date:fee / check_date / survey:date as ISO date, if valid and not in the future. */
  surveyedAt: string | null;
}

type Side = 'both' | 'left' | 'right';
const SIDES: readonly Side[] = ['both', 'left', 'right'];

function clean(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Distinct values of a street-parking key across sides, e.g. parking:left:fee. */
function sideValues(tags: Record<string, string>, suffix: string): string[] {
  const values: string[] = [];
  for (const side of SIDES) {
    const value = clean(tags[`parking:${side}:${suffix}`]);
    if (value !== null) values.push(value);
  }
  return [...new Set(values)];
}

/** Old street scheme: parking:condition:<side>[:suffix]. */
function oldConditionValues(tags: Record<string, string>, suffix = ''): string[] {
  const values: string[] = [];
  for (const side of SIDES) {
    const value = clean(tags[`parking:condition:${side}${suffix}`]);
    if (value !== null) values.push(value);
  }
  return [...new Set(values)];
}

interface FeeValueMeaning {
  base:       FeeRule['base'];
  overrides:  FeeOverride[];
  unresolved: boolean;
  evidence:   string;
}

function interpretFeeValue(raw: string, key: string): FeeValueMeaning {
  const value = raw.trim();
  const lower = value.toLowerCase();
  if (['yes', 'paid', 'ticket', 'charge', 'true', 'pay'].includes(lower)) {
    return { base: 'paid', overrides: [], unresolved: false, evidence: `OSM ${key}=${value}` };
  }
  if (['no', 'free', 'false', 'none', '0'].includes(lower)) {
    return { base: 'free', overrides: [], unresolved: false, evidence: `OSM ${key}=${value}` };
  }
  if (lower === 'donation') {
    return { base: 'free', overrides: [], unresolved: false, evidence: `OSM ${key}=donation (voluntary donation)` };
  }
  if (lower === 'unknown') {
    return { base: 'unknown', overrides: [], unresolved: false, evidence: `OSM ${key}=unknown` };
  }
  if (['interval', 'varying', 'variable', 'conditional', 'seasonal', 'partly', 'some'].includes(lower)) {
    return {
      base: 'unknown',
      overrides: [],
      unresolved: true,
      evidence: `OSM ${key}=${value}: the fee applies only at some times, but no schedule is mapped`,
    };
  }
  // fee=<opening_hours>: the fee applies during the stated times.
  const schedule = parseScheduleCached(value);
  if (schedule.ok) {
    return {
      base: 'free',
      overrides: [{ claim: 'paid', schedule: value }],
      unresolved: false,
      evidence: `OSM ${key}=${value}: paid during these hours`,
    };
  }
  return {
    base: 'unknown',
    overrides: [],
    unresolved: false,
    evidence: `OSM ${key}=${value}: unrecognised value, ignored`,
  };
}

function interpretConditional(raw: string, key: string, evidence: string[]): {
  overrides: FeeOverride[];
  unresolved: boolean;
} {
  const parts = parseConditionalValue(raw);
  if (!parts) {
    evidence.push(`OSM ${key}=${raw}: could not be parsed`);
    return { overrides: [], unresolved: true };
  }
  const overrides: FeeOverride[] = [];
  let unresolved = false;
  for (const part of parts) {
    const lower = part.value.toLowerCase();
    const claim = ['yes', 'paid', 'ticket'].includes(lower) ? 'paid'
      : ['no', 'free'].includes(lower) ? 'free'
        : null;
    if (!claim) {
      unresolved = true;
      evidence.push(`OSM ${key}: unsupported value "${part.value}"`);
      continue;
    }
    if (!isPureTimeCondition(part.condition) || !parseScheduleCached(part.condition).ok) {
      unresolved = true;
      evidence.push(`OSM ${key}: condition "${part.condition}" cannot be evaluated`);
      continue;
    }
    overrides.push({ claim, schedule: part.condition });
  }
  if (overrides.length > 0) evidence.push(`OSM ${key}=${raw}`);
  return { overrides, unresolved };
}

/** Summarise a fee rule as a money-only claim. */
export function claimFromRule(rule: FeeRule): FeeClaim {
  if (rule.unresolvedVariation) return 'conditional';
  const effective = rule.overrides.filter((override) => override.claim !== rule.base);
  if (effective.length > 0) return 'conditional';
  return rule.base;
}

function resolveFeeRule(tags: Record<string, string>, evidence: string[]): FeeRule {
  const rule: FeeRule = { base: 'unknown', overrides: [], unresolvedVariation: false };

  // 1. Facility-level fee (amenity=parking, or a street normalised to `fee`).
  const facilityKey = clean(tags.fee) !== null ? 'fee' : clean(tags['parking:fee']) !== null ? 'parking:fee' : null;
  if (facilityKey) {
    const meaning = interpretFeeValue(tags[facilityKey], facilityKey);
    rule.base = meaning.base;
    rule.overrides.push(...meaning.overrides);
    rule.unresolvedVariation = rule.unresolvedVariation || meaning.unresolved;
    evidence.push(meaning.evidence);
  } else {
    // 2. Street parking, per side (current scheme).
    const sideFees = sideValues(tags, 'fee');
    if (sideFees.length === 1) {
      const meaning = interpretFeeValue(sideFees[0], 'parking:<side>:fee');
      rule.base = meaning.base;
      rule.overrides.push(...meaning.overrides);
      rule.unresolvedVariation = rule.unresolvedVariation || meaning.unresolved;
      evidence.push(meaning.evidence);
    } else if (sideFees.length > 1) {
      rule.unresolvedVariation = true;
      evidence.push(`OSM street parking fee differs by side (${sideFees.join(' / ')})`);
    } else {
      // 3. Street parking, old parking:condition scheme.
      const conditions = oldConditionValues(tags).map((value) => value.toLowerCase());
      const feeConditions = conditions.filter((value) => ['free', 'ticket', 'disc'].includes(value));
      if (feeConditions.length === 1) {
        const inside: 'free' | 'paid' = feeConditions[0] === 'ticket' ? 'paid' : 'free';
        rule.base = inside;
        evidence.push(`OSM parking:condition=${feeConditions[0]}`);
        const interval = oldConditionValues(tags, ':time_interval');
        const fallback = oldConditionValues(tags, ':default').map((value) => value.toLowerCase());
        if (interval.length === 1 && fallback.length === 1) {
          // e.g. condition=ticket during time_interval, default=free otherwise.
          const outside = fallback[0] === 'ticket' ? 'paid' : fallback[0] === 'free' || fallback[0] === 'disc' ? 'free' : null;
          if (outside && parseScheduleCached(interval[0]).ok) {
            rule.base = outside;
            rule.overrides.push({ claim: inside, schedule: interval[0] });
            evidence.push(`OSM parking:condition time_interval=${interval[0]}, default=${fallback[0]}`);
          } else {
            rule.unresolvedVariation = true;
            evidence.push('OSM parking:condition time interval could not be evaluated');
          }
        }
      } else if (feeConditions.length > 1) {
        rule.unresolvedVariation = true;
        evidence.push(`OSM parking:condition differs by side (${feeConditions.join(' / ')})`);
      } else if (clean(tags.charge) !== null || sideValues(tags, 'charge').length > 0) {
        // 4. A published charge implies a fee even without fee=yes.
        rule.base = 'paid';
        evidence.push('OSM charge=* is set (implies a fee)');
      }
    }
  }

  // Conditional overrides, right-most wins at evaluation time.
  for (const key of ['fee:conditional', 'parking:fee:conditional', 'parking:both:fee:conditional']) {
    const raw = clean(tags[key]);
    if (raw === null) continue;
    const parsed = interpretConditional(raw, key, evidence);
    rule.overrides.push(...parsed.overrides);
    rule.unresolvedVariation = rule.unresolvedVariation || parsed.unresolved;
  }

  return rule;
}

const ACCESS_RANK: Record<AccessLevel, number> = {
  unknown: 0, public: 1, customers: 2, permit: 3, residents: 4, private: 5, no: 6,
};

function accessFromValue(raw: string): AccessLevel {
  const value = raw.trim().toLowerCase();
  if (['yes', 'permissive', 'public', 'designated', 'destination'].includes(value)) return 'public';
  if (value === 'customers') return 'customers';
  if (value === 'permit') return 'permit';
  if (value === 'residents') return 'residents';
  if (value === 'private') return 'private';
  if (['no', 'delivery', 'agricultural', 'forestry', 'emergency', 'military'].includes(value)) return 'no';
  return 'unknown';
}

const NO_PARKING_RESTRICTIONS = new Set([
  'no_parking', 'no_stopping', 'no_standing', 'loading_only', 'loading', 'charging_only',
  'disabled', 'disabled_private', 'taxi', 'bus',
]);

function resolveAccess(tags: Record<string, string>, evidence: string[]): AccessLevel {
  // Facility level: the most specific vehicle key wins.
  for (const key of ['motor_vehicle', 'vehicle', 'access']) {
    const value = clean(tags[key]);
    if (value === null) continue;
    const level = accessFromValue(value);
    if (level !== 'unknown') {
      if (level !== 'public') evidence.push(`OSM ${key}=${value}`);
      return level;
    }
  }

  // Street sides: a street is usable if ANY side is usable → least restrictive.
  const sideLevels: AccessLevel[] = [];
  for (const side of SIDES) {
    const restriction = clean(tags[`parking:${side}:restriction`]);
    if (restriction && NO_PARKING_RESTRICTIONS.has(restriction.toLowerCase())) {
      sideLevels.push('no');
      continue;
    }
    const access = clean(tags[`parking:${side}:access`]);
    const condition = clean(tags[`parking:condition:${side}`])?.toLowerCase();
    if (access) sideLevels.push(accessFromValue(access));
    else if (condition === 'residents') sideLevels.push('residents');
    else if (condition === 'customers') sideLevels.push('customers');
    else if (condition === 'private') sideLevels.push('private');
    else if (condition && NO_PARKING_RESTRICTIONS.has(condition)) sideLevels.push('no');
    else if (tags[`parking:${side}`] || condition) sideLevels.push('unknown');
  }
  const known = sideLevels.filter((level) => level !== 'unknown');
  if (known.length > 0 && known.length === sideLevels.length) {
    const least = known.reduce((a, b) => (ACCESS_RANK[a] <= ACCESS_RANK[b] ? a : b));
    if (least !== 'public') evidence.push(`OSM street parking access: ${least}`);
    return least;
  }
  return 'unknown';
}

function resolveMaxStay(tags: Record<string, string>, evidence: string[]): MaxStayRule | null {
  const rule: MaxStayRule = { minutes: null, conditional: [], unparsed: null };
  let found = false;

  const plain = clean(tags.maxstay) ?? clean(tags['parking:maxstay'])
    ?? (sideValues(tags, 'maxstay').length === 1 ? sideValues(tags, 'maxstay')[0] : null)
    ?? (oldConditionValues(tags, ':maxstay').length === 1 ? oldConditionValues(tags, ':maxstay')[0] : null);
  if (plain !== null) {
    found = true;
    if (['unlimited', 'no', 'none'].includes(plain.toLowerCase())) {
      evidence.push('OSM maxstay=unlimited');
    } else {
      const minutes = parseDurationMinutes(plain);
      if (minutes !== null) {
        rule.minutes = minutes;
        evidence.push(`OSM maxstay=${plain}`);
      } else {
        rule.unparsed = plain;
        evidence.push(`OSM maxstay=${plain}: could not be parsed`);
      }
    }
  }

  for (const key of ['maxstay:conditional', 'parking:maxstay:conditional', 'parking:both:maxstay:conditional']) {
    const raw = clean(tags[key]);
    if (raw === null) continue;
    found = true;
    const parts = parseConditionalValue(raw);
    if (!parts) {
      rule.unparsed = raw;
      evidence.push(`OSM ${key}=${raw}: could not be parsed`);
      continue;
    }
    for (const part of parts) {
      const minutes = parseDurationMinutes(part.value);
      if (minutes === null || !isPureTimeCondition(part.condition) || !parseScheduleCached(part.condition).ok) {
        rule.unparsed = raw;
        evidence.push(`OSM ${key}: "${part.value} @ ${part.condition}" cannot be evaluated`);
        continue;
      }
      rule.conditional.push({ minutes, schedule: part.condition });
    }
    if (rule.conditional.length > 0) evidence.push(`OSM ${key}=${raw}`);
  }

  return found ? rule : null;
}

function resolveKind(tags: Record<string, string>): ParkingKind {
  const parking = clean(tags.parking)?.toLowerCase() ?? '';
  if (tags.__parking_geometry === 'street') return 'street';
  if (['street_side', 'lane', 'on_kerb', 'half_on_kerb', 'shoulder', 'street', 'layby'].includes(parking)) return 'street';
  if (parking === 'surface') return 'surface';
  if (parking === 'multi-storey') return 'multi_storey';
  if (parking === 'underground') return 'underground';
  if (parking === 'rooftop') return 'rooftop';
  if (['garage_boxes', 'carports', 'garage'].includes(parking)) return 'garage';
  if (parking.length > 0) return 'other';
  if (clean(tags.highway) !== null && SIDES.some((side) => tags[`parking:${side}`] !== undefined
    || tags[`parking:lane:${side}`] !== undefined)) return 'street';
  return 'unknown';
}

function resolveSurveyDate(tags: Record<string, string>, nowMs: number): string | null {
  for (const key of ['check_date:fee', 'check_date', 'survey:date']) {
    const value = clean(tags[key]);
    if (value === null) continue;
    const match = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(value);
    if (!match) continue;
    const iso = `${match[1]}-${match[2]}-${match[3] ?? '01'}`;
    const ms = Date.parse(`${iso}T00:00:00Z`);
    if (!Number.isFinite(ms) || ms > nowMs + 86_400_000) continue;
    return iso;
  }
  return null;
}

function parseCapacity(raw: string | undefined): number | null {
  const value = clean(raw);
  if (value === null || !/^\d{1,6}$/.test(value)) return null;
  return Number(value);
}

export function classifyOsmTags(tags: Record<string, string>, nowMs = Date.now()): OsmClassification {
  const evidence: string[] = [];
  const feeRule = resolveFeeRule(tags, evidence);
  const claim = claimFromRule(feeRule);
  if (claim === 'unknown' && evidence.length === 0) {
    evidence.push('OSM has no fee information for this parking');
  }
  const access = resolveAccess(tags, evidence);
  const maxStay = resolveMaxStay(tags, evidence);
  const discKeys = ['parking:both:authentication:disc', 'parking:left:authentication:disc', 'parking:right:authentication:disc', 'authentication:disc'];
  const requiresDisc = discKeys.some((key) => clean(tags[key])?.toLowerCase() === 'yes')
    || oldConditionValues(tags).some((value) => value.toLowerCase() === 'disc');
  if (requiresDisc) evidence.push('Parking disc required (OSM)');

  const openingHours = clean(tags.opening_hours);
  const street = clean(tags['addr:street']);
  const number = clean(tags['addr:housenumber']);

  return {
    claim,
    feeRule,
    maxStay,
    access,
    openingHours,
    requiresDisc,
    capacity: parseCapacity(tags.capacity),
    priceText: clean(tags.charge) ?? (sideValues(tags, 'charge')[0] ?? null),
    evidence,
    kind: resolveKind(tags),
    name: clean(tags.name) ?? clean(tags['name:es']) ?? clean(tags['name:en']),
    address: street ? (number ? `${street} ${number}` : street) : null,
    operator: clean(tags.operator),
    surveyedAt: resolveSurveyDate(tags, nowMs),
  };
}
