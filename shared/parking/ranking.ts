import { ArrivalVerdict } from './eligibility';
import { FeeStatus } from './model';

// ─── Candidate ranking ────────────────────────────────────────────────────────
// Lower score = better. The score is "total seconds until the driver is
// standing at the destination", plus explicit penalties for weaker data, so
// every term is explainable to the user.

export interface RankingInput {
  id:                    string;
  status:                FeeStatus;
  verdict:               ArrivalVerdict;
  verified:              boolean;
  confidence:            number;
  /** Driving time from the current position to the parking (entrance). */
  driveSeconds:          number;
  /** 'routed' = from the routing engine; 'estimated' = from route geometry. */
  driveSecondsKind:      'routed' | 'estimated';
  /** Straight-line walking distance from the parking to the destination. */
  walkMeters:            number;
}

export interface RankingConfig {
  walkSpeedMps:              number;
  maxWalkMeters:             number;
  /** Seconds added per missing unit of confidence (1 - confidence). */
  confidencePenaltySeconds:  number;
  unverifiedPenaltySeconds:  number;
  conditionalPenaltySeconds: number;
  /** Extra seconds assumed for an estimated (not routed) drive time. */
  estimateUncertaintySeconds: number;
}

export const DEFAULT_RANKING_CONFIG: RankingConfig = {
  walkSpeedMps:               1.25,
  maxWalkMeters:              1_000,
  confidencePenaltySeconds:   240,
  unverifiedPenaltySeconds:   120,
  conditionalPenaltySeconds:  45,
  estimateUncertaintySeconds: 30,
};

export interface RankedCandidate<T extends RankingInput = RankingInput> {
  candidate:      T;
  score:          number;
  walkSeconds:    number;
  /** Extra time compared to driving straight to the destination. */
  detourSeconds:  number;
  explanation:    string[];
}

export function rankCandidates<T extends RankingInput>(
  candidates: T[],
  baselineSecondsToDestination: number,
  config: RankingConfig = DEFAULT_RANKING_CONFIG,
): RankedCandidate<T>[] {
  const ranked: RankedCandidate<T>[] = [];
  for (const candidate of candidates) {
    if (!Number.isFinite(candidate.driveSeconds) || !Number.isFinite(candidate.walkMeters)) continue;
    if (candidate.walkMeters > config.maxWalkMeters) continue;

    const walkSeconds = candidate.walkMeters / config.walkSpeedMps;
    const explanation: string[] = [];
    let penalty = (1 - Math.max(0, Math.min(1, candidate.confidence))) * config.confidencePenaltySeconds;
    if (!candidate.verified) {
      penalty += config.unverifiedPenaltySeconds;
      explanation.push('unverified data');
    }
    if (candidate.status === 'conditional') {
      penalty += config.conditionalPenaltySeconds;
      explanation.push('free under conditions');
    }
    if (candidate.driveSecondsKind === 'estimated') {
      penalty += config.estimateUncertaintySeconds;
    }

    const total = candidate.driveSeconds + walkSeconds;
    const detourSeconds = Math.max(0, total - baselineSecondsToDestination);
    explanation.unshift(
      `~${Math.round(candidate.driveSeconds / 60)} min drive (${candidate.driveSecondsKind})`,
      `~${Math.round(walkSeconds / 60)} min walk`,
    );
    ranked.push({
      candidate,
      score: total + penalty,
      walkSeconds,
      detourSeconds,
      explanation,
    });
  }
  return ranked.sort((a, b) => a.score - b.score || a.candidate.id.localeCompare(b.candidate.id));
}

/**
 * Estimate driving time to a parking from route geometry when the routing
 * engine was not asked: travel along the route to the closest point, then a
 * detour of `offsetMeters` each way at a slower side-street speed.
 */
export function estimateDriveSeconds(params: {
  alongRouteMetersAhead: number;
  offsetMeters:          number;
  routeSpeedMps:         number;
  sideStreetSpeedMps?:   number;
}): number {
  const routeSpeed = Math.max(2, params.routeSpeedMps);
  const sideSpeed = Math.max(2, params.sideStreetSpeedMps ?? 5);
  return Math.max(0, params.alongRouteMetersAhead) / routeSpeed
    + (Math.max(0, params.offsetMeters) * 1.4) / sideSpeed;
}
