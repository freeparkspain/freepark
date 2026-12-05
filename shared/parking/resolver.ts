import {
  AccessLevel,
  FeeClaim,
  FeeRule,
  FeeStatus,
  MaxStayRule,
  Observation,
  ResolvedFeeInfo,
  SourceSummary,
} from './model';

// ─── Multi-source fee resolution ──────────────────────────────────────────────
// Pure function of (observations, pending report signal, now). Rules:
//  1. Only active, fresh observations decide. If every observation is stale the
//     answer is still computed, but flagged stale and never "verified".
//  2. A moderator decision settles a dispute — until a source changes after it.
//  3. free vs paid (or free vs sometimes-paid) is a CONFLICT → needs_review.
//     Never pick one side arbitrarily.
//  4. free is `confirmed_free` only with a confirming source: an official
//     dataset, a recent on-site survey, a moderator, or enough independent
//     approved user reports. Otherwise it is `likely_free`.
//  5. Restrictions (max stay, disc, access) make a free parking `conditional`
//     but never create a conflict.
//  6. Several recent pending user reports disputing the status → needs_review.

export interface ResolverOptions {
  nowMs: number;
  /** Distinct approved reporters needed for reports alone to confirm a claim. */
  minApprovedReportsToConfirm?: number;
  /** Distinct pending reporters disputing the status before it is flagged. */
  pendingDisputesForReview?: number;
}

export interface PendingReportSignal {
  /** Claim reported by users (money only). */
  claim: Exclude<FeeClaim, 'unknown'>;
  distinctReporters: number;
}

const DAY_MS = 86_400_000;

const toMs = (iso: string | null): number | null => {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
};

const toIso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

function isFresh(observation: Observation, nowMs: number): boolean {
  const fetched = toMs(observation.fetchedAt);
  return fetched !== null && nowMs <= fetched + observation.refreshTtlDays * DAY_MS;
}

/** When this observation's confirmation (if any) expires; null = not confirming. */
function confirmationExpiry(observation: Observation): number | null {
  if (observation.confirmTtlDays === null) return null;
  const basis = observation.sourceKind === 'osm'
    ? toMs(observation.surveyedAt) // OSM only confirms through an on-site survey date
    : toMs(observation.surveyedAt) ?? toMs(observation.observedAt) ?? toMs(observation.fetchedAt);
  return basis === null ? null : basis + observation.confirmTtlDays * DAY_MS;
}

function summarise(observation: Observation, nowMs: number): SourceSummary {
  return {
    sourceId:    observation.sourceId,
    sourceKind:  observation.sourceKind,
    sourceName:  observation.sourceName,
    externalId:  observation.externalId,
    url:         observation.url,
    license:     observation.license,
    attribution: observation.attribution,
    claim:       observation.data.claim,
    observedAt:  observation.observedAt,
    fetchedAt:   observation.fetchedAt,
    surveyedAt:  observation.surveyedAt,
    stale:       !observation.active || !isFresh(observation, nowMs),
    evidence:    observation.data.evidence,
  };
}

const ACCESS_RANK: Record<AccessLevel, number> = {
  unknown: 0, public: 1, customers: 2, permit: 3, residents: 4, private: 5, no: 6,
};

function mostRestrictiveAccess(observations: Observation[]): AccessLevel {
  return observations
    .map((observation) => observation.data.access)
    .reduce<AccessLevel>((a, b) => (ACCESS_RANK[b] > ACCESS_RANK[a] ? b : a), 'unknown');
}

function byReliability(a: Observation, b: Observation): number {
  return b.reliability - a.reliability;
}

function firstNonNull<T>(observations: Observation[], pick: (o: Observation) => T | null): T | null {
  for (const observation of [...observations].sort(byReliability)) {
    const value = pick(observation);
    if (value !== null) return value;
  }
  return null;
}

function hasRestrictions(maxStay: MaxStayRule | null, requiresDisc: boolean, access: AccessLevel): boolean {
  const limited = maxStay !== null && (maxStay.minutes !== null || maxStay.conditional.length > 0 || maxStay.unparsed !== null);
  return limited || requiresDisc || (access !== 'public' && access !== 'unknown');
}

/** Decay confidence once a record is more than half-way through its refresh window. */
function freshnessFactor(observations: Observation[], nowMs: number): number {
  let factor = 1;
  for (const observation of observations) {
    const fetched = toMs(observation.fetchedAt);
    if (fetched === null) continue;
    const ttl = observation.refreshTtlDays * DAY_MS;
    const age = nowMs - fetched;
    if (age <= ttl / 2) continue;
    factor = Math.min(factor, Math.max(0.5, 1 - ((age - ttl / 2) / (ttl / 2)) * 0.5));
  }
  return factor;
}

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
const round2 = (value: number): number => Math.round(value * 100) / 100;

function describeClaim(claim: FeeClaim): string {
  switch (claim) {
    case 'free':        return 'free';
    case 'paid':        return 'paid';
    case 'conditional': return 'paid only at some times';
    default:            return 'unknown';
  }
}

export function resolveFeeStatus(
  observations: Observation[],
  pending: PendingReportSignal[],
  options: ResolverOptions,
): ResolvedFeeInfo {
  const nowMs = options.nowMs;
  const minReports = options.minApprovedReportsToConfirm ?? 2;
  const disputesForReview = options.pendingDisputesForReview ?? 3;

  const sources = observations.map((observation) => summarise(observation, nowMs));
  const active = observations.filter((observation) => observation.active);
  const fresh = active.filter((observation) => isFresh(observation, nowMs));
  const stale = fresh.length === 0 && active.length > 0;
  const considered = stale ? active : fresh;

  const reasons: string[] = [];
  const conflicts: string[] = [];

  const lastUpdatedMs = considered
    .map((observation) => toMs(observation.observedAt) ?? toMs(observation.fetchedAt))
    .filter((ms): ms is number => ms !== null)
    .reduce<number | null>((max, ms) => (max === null || ms > max ? ms : max), null);

  const access = mostRestrictiveAccess(considered);
  const maxStay = firstNonNull(considered, (o) => o.data.maxStay);
  const requiresDisc = considered.some((o) => o.data.requiresDisc);
  const openingHours = firstNonNull(considered, (o) => o.data.openingHours);
  const capacity = firstNonNull(considered, (o) => o.data.capacity);
  const priceText = firstNonNull(considered, (o) => o.data.priceText);

  const base: Omit<ResolvedFeeInfo, 'status' | 'confidence' | 'verified' | 'feeRule' | 'lastVerifiedAt' | 'validUntil'> = {
    maxStay, access, openingHours, requiresDisc, capacity, priceText,
    reasons, conflicts,
    lastUpdatedAt: toIso(lastUpdatedMs),
    stale,
    sources,
  };

  // Validity window: the earliest moment any deciding source needs refreshing.
  const refreshDeadline = considered
    .map((observation) => {
      const fetched = toMs(observation.fetchedAt);
      return fetched === null ? null : fetched + observation.refreshTtlDays * DAY_MS;
    })
    .filter((ms): ms is number => ms !== null)
    .reduce<number | null>((min, ms) => (min === null || ms < min ? ms : min), null);

  if (stale) {
    reasons.push('Source data has not been refreshed recently — check signs on site.');
  }

  // ── 2. Moderator decisions ────────────────────────────────────────────────
  const decisions = considered
    .filter((o) => o.sourceKind === 'moderator' && o.data.claim !== 'unknown')
    .sort((a, b) => (toMs(b.observedAt) ?? 0) - (toMs(a.observedAt) ?? 0));
  const decision = decisions[0] ?? null;
  const decisionMs = decision ? toMs(decision.observedAt) ?? toMs(decision.fetchedAt) ?? 0 : null;

  let deciding = considered.filter((o) => o.sourceKind !== 'moderator');
  if (decision && decisionMs !== null) {
    // Sources that changed AFTER the decision can reopen the dispute.
    deciding = deciding.filter((o) => (toMs(o.observedAt) ?? toMs(o.fetchedAt) ?? 0) > decisionMs);
    deciding.push(decision);
  }

  // ── Approved user reports: count distinct reporters per claim ─────────────
  const reports = deciding.filter((o) => o.sourceKind === 'user_report' && o.data.claim !== 'unknown');
  const reportSupport = new Map<FeeClaim, Set<string>>();
  for (const report of reports) {
    const set = reportSupport.get(report.data.claim) ?? new Set<string>();
    set.add(report.reporterKey ?? report.externalId);
    reportSupport.set(report.data.claim, set);
  }

  const informative = deciding.filter((o) => o.data.claim !== 'unknown');
  const claims = new Set(informative.map((o) => o.data.claim));

  const confirming = (claim: FeeClaim): Observation[] => informative.filter((o) => {
    if (o.data.claim !== claim) return false;
    if (stale) return false;
    if (o.sourceKind === 'user_report') {
      return (reportSupport.get(claim)?.size ?? 0) >= minReports && (confirmationExpiry(o) ?? 0) >= nowMs;
    }
    const expiry = confirmationExpiry(o);
    return expiry !== null && expiry >= nowMs;
  });

  const lastVerified = (list: Observation[]): string | null => toIso(
    list
      .map((o) => (o.sourceKind === 'osm' ? toMs(o.surveyedAt) : toMs(o.surveyedAt) ?? toMs(o.observedAt) ?? toMs(o.fetchedAt)))
      .filter((ms): ms is number => ms !== null)
      .reduce<number | null>((max, ms) => (max === null || ms > max ? ms : max), null),
  );

  const confirmationDeadline = (list: Observation[]): number | null => list
    .map(confirmationExpiry)
    .filter((ms): ms is number => ms !== null)
    .reduce<number | null>((min, ms) => (min === null || ms < min ? ms : min), null);

  const finish = (
    status: FeeStatus,
    confidence: number,
    verified: boolean,
    feeRule: FeeRule | null,
    verifiedBy: Observation[],
  ): ResolvedFeeInfo => {
    let finalStatus = status;
    let finalConfidence = confidence;

    // ── 6. Pending disputes from users ──────────────────────────────────────
    const disputed = pending.filter((signal) => {
      if (signal.distinctReporters < disputesForReview) return false;
      if (finalStatus === 'confirmed_free' || finalStatus === 'likely_free') return signal.claim !== 'free';
      if (finalStatus === 'paid') return signal.claim !== 'paid';
      if (finalStatus === 'conditional') return signal.claim === 'free' || signal.claim === 'paid';
      return false;
    });
    if (disputed.length > 0 && finalStatus !== 'unknown' && finalStatus !== 'needs_review') {
      const top = disputed.reduce((a, b) => (b.distinctReporters > a.distinctReporters ? b : a));
      conflicts.push(`${top.distinctReporters} recent user reports say this parking is ${describeClaim(top.claim)} (awaiting moderation).`);
      finalStatus = 'needs_review';
      finalConfidence = Math.min(finalConfidence, 0.3);
    }

    const confirmDeadline = verified ? confirmationDeadline(verifiedBy) : null;
    const validUntilMs = [refreshDeadline, confirmDeadline]
      .filter((ms): ms is number => ms !== null)
      .reduce<number | null>((min, ms) => (min === null || ms < min ? ms : min), null);

    return {
      ...base,
      status: finalStatus,
      confidence: round2(clamp01(finalConfidence * (stale ? 0.5 : freshnessFactor(considered, nowMs)))),
      verified: verified && !stale && finalStatus !== 'needs_review',
      feeRule,
      lastVerifiedAt: verified ? lastVerified(verifiedBy) : null,
      validUntil: toIso(validUntilMs),
    };
  };

  // ── Nothing to go on ─────────────────────────────────────────────────────
  if (claims.size === 0) {
    reasons.push(considered.length === 0
      ? 'No data source currently describes this parking.'
      : 'No source states whether this parking is free — treat it as unknown.');
    return finish('unknown', 0, false, null, []);
  }

  // ── 3. Conflicts ─────────────────────────────────────────────────────────
  if (claims.has('free') && (claims.has('paid') || claims.has('conditional'))) {
    for (const claim of ['free', 'paid', 'conditional'] as const) {
      const holders = informative.filter((o) => o.data.claim === claim);
      if (holders.length === 0) continue;
      const names = [...new Set(holders.map((o) => o.sourceName))].join(', ');
      conflicts.push(`${names}: ${describeClaim(claim)}`);
    }
    reasons.push('Sources disagree about the fee — the status needs review. Check signs on site.');
    return finish('needs_review', 0.2, false, null, []);
  }

  const maxReliability = (list: Observation[]): number => list.reduce((max, o) => Math.max(max, o.reliability), 0);
  const agreementBonus = (list: Observation[]): number =>
    Math.min(0.1, 0.05 * (new Set(list.map((o) => o.sourceId)).size - 1));

  // ── 4/5. Free ────────────────────────────────────────────────────────────
  if (claims.has('free')) {
    const holders = informative.filter((o) => o.data.claim === 'free');
    const confirmedBy = confirming('free');
    const verified = confirmedBy.length > 0;
    const rule = firstNonNull(holders, (o) => o.data.feeRule);
    const restricted = hasRestrictions(maxStay, requiresDisc, access);
    const names = [...new Set(holders.map((o) => o.sourceName))].join(', ');

    if (verified) {
      reasons.push(`Free according to ${names}; confirmed by ${[...new Set(confirmedBy.map((o) => o.sourceName))].join(', ')}.`);
    } else {
      reasons.push(`Free according to ${names}, but not independently verified — check signs on site.`);
    }
    if (restricted) reasons.push('Free with conditions (time limit, parking disc or restricted access).');

    const confidence = (verified ? maxReliability(confirmedBy) : Math.min(0.6, maxReliability(holders)))
      + agreementBonus(holders);
    const status: FeeStatus = restricted ? 'conditional' : verified ? 'confirmed_free' : 'likely_free';
    return finish(status, confidence, verified, rule, confirmedBy);
  }

  // ── Paid / sometimes paid ────────────────────────────────────────────────
  const conditionalHolders = informative.filter((o) => o.data.claim === 'conditional');
  const paidHolders = informative.filter((o) => o.data.claim === 'paid');
  if (conditionalHolders.length > 0) {
    const confirmedBy = confirming('conditional');
    const verified = confirmedBy.length > 0;
    const best = [...conditionalHolders].sort(byReliability)[0];
    reasons.push(`Paid only at some times according to ${[...new Set(conditionalHolders.map((o) => o.sourceName))].join(', ')}.`);
    let confidence = verified ? maxReliability(confirmedBy) : Math.min(0.6, best.reliability);
    if (best.data.feeRule.unresolvedVariation) {
      reasons.push('The exact schedule is not known — do not rely on it being free.');
      confidence *= 0.6;
    }
    if (paidHolders.length > 0) {
      reasons.push(`${[...new Set(paidHolders.map((o) => o.sourceName))].join(', ')} lists it as paid without a schedule.`);
      confidence *= 0.85;
    }
    return finish('conditional', confidence, verified, best.data.feeRule, confirmedBy);
  }

  const confirmedBy = confirming('paid');
  reasons.push(`Paid according to ${[...new Set(paidHolders.map((o) => o.sourceName))].join(', ')}.`);
  const confidence = (confirmedBy.length > 0 ? maxReliability(confirmedBy) : maxReliability(paidHolders))
    + agreementBonus(paidHolders);
  return finish('paid', confidence, confirmedBy.length > 0, firstNonNull(paidHolders, (o) => o.data.feeRule), confirmedBy);
}
