import { GeoPoint, cumulativePathDistances, projectOntoPath } from '../shared/geo';
import { ArrivalVerdict } from '../shared/parking/eligibility';
import { FeeStatus } from '../shared/parking/model';
import { RankingInput, estimateDriveSeconds, rankCandidates } from '../shared/parking/ranking';
import { TripParkingConfig } from '../constants/tripParking';

// ─── TripParkingAdvisor (pure, framework-free) ────────────────────────────────
// Decides WHEN to search for parking during a trip and WHICH candidate to
// recommend, with explicit guards against request storms, GPS noise and
// flip-flopping:
//   • searches start near the destination and repeat only after both time AND
//     distance thresholds (or a reroute) — never per GPS update;
//   • a candidate the driver has passed (confirmed over several updates) or
//     skipped is never recommended again on this trip;
//   • a recommendation is kept for a minimum dwell time and replaced only by a
//     clearly better one.
// It knows nothing about networks, React or speech: callers feed it progress
// and candidates and act on the events it returns.

export interface TripCandidate {
  id:                      string;
  name:                    string;
  position:                GeoPoint;
  /** Routable point: the mapped entrance when known, else the parking itself. */
  target:                  GeoPoint;
  status:                  FeeStatus;
  verdict:                 ArrivalVerdict;
  verified:                boolean;
  confidence:              number;
  walkMetersToDestination: number;
  /** Driving time measured by the routing engine from the query position, if any. */
  routedDriveSeconds:      number | null;
  sourceLine:              string;
  reasons:                 string[];
}

export interface TripProgress {
  nowMs:                    number;
  travelledMeters:          number;
  remainingDistanceMeters:  number;
  remainingDurationSeconds: number;
  routeRevision:            number;
}

export type TripRecommendationReason = 'first' | 'better' | 'after_skip' | 'after_pass' | 'replaced';

export type TripEvent =
  | { type: 'search_started' }
  | { type: 'recommended'; candidate: TripCandidate; reason: TripRecommendationReason }
  | { type: 'passed'; candidate: TripCandidate }
  | { type: 'skipped'; candidate: TripCandidate }
  | { type: 'exhausted' }
  | { type: 'none_found' };

export interface RankedTripCandidate {
  candidate:     TripCandidate;
  score:         number;
  driveSeconds:  number;
  walkSeconds:   number;
  detourSeconds: number;
  alongMeters:   number;
  offsetMeters:  number;
}

interface Placed {
  candidate:    TripCandidate;
  alongMeters:  number;
  offsetMeters: number;
  /** Near the destination rather than along the way — never auto-"passed". */
  nearDestination: boolean;
}

export type AdvisorPhase = 'waiting' | 'searching' | 'recommending' | 'accepted';

export class TripParkingAdvisor {
  private route: GeoPoint[] = [];
  private cumulative: number[] = [];
  private routeLength = 0;
  private routeRevision = -1;
  private placed = new Map<string, Placed>();
  private readonly skipped = new Set<string>();
  private readonly passed = new Set<string>();
  private readonly passedStreak = new Map<string, number>();
  private currentId: string | null = null;
  private currentSince = 0;
  private lastQuery: { atMs: number; travelledMeters: number; routeRevision: number; found: number } | null = null;
  private searchStarted = false;
  private acceptedId: string | null = null;
  private acceptedCandidate: TripCandidate | null = null;
  private lastRanked: RankedTripCandidate[] = [];

  constructor(private readonly config: TripParkingConfig) {}

  get phase(): AdvisorPhase {
    if (this.acceptedId) return 'accepted';
    if (!this.searchStarted) return 'waiting';
    return this.currentId ? 'recommending' : 'searching';
  }

  get current(): RankedTripCandidate | null {
    return this.lastRanked.find((ranked) => ranked.candidate.id === this.currentId) ?? null;
  }

  /** Remaining eligible alternatives (excluding the current recommendation). */
  get alternatives(): number {
    return this.lastRanked.filter((ranked) => ranked.candidate.id !== this.currentId).length;
  }

  /** The current ranking, best first (excluded parkings are never in it). */
  get ranked(): readonly RankedTripCandidate[] {
    return this.lastRanked;
  }

  isExcluded(id: string): boolean {
    return this.skipped.has(id) || this.passed.has(id);
  }

  /** Call when the route is (re)built. Re-projects every known candidate. */
  setRoute(points: GeoPoint[], revision: number): void {
    if (revision === this.routeRevision && points === this.route) return;
    this.route = points;
    this.cumulative = cumulativePathDistances(points);
    this.routeLength = this.cumulative[this.cumulative.length - 1] ?? 0;
    this.routeRevision = revision;
    const candidates = [...this.placed.values()].map((placed) => placed.candidate);
    this.placed.clear();
    for (const candidate of candidates) this.place(candidate);
  }

  private place(candidate: TripCandidate): void {
    const projection = projectOntoPath(candidate.target, this.route, this.cumulative);
    if (!projection) return;
    const destination = this.route[this.route.length - 1];
    const nearDestination = projection.offsetMeters > this.config.corridorMeters
      || (destination !== undefined && this.routeLength - projection.alongMeters <= this.config.corridorMeters);
    this.placed.set(candidate.id, {
      candidate,
      alongMeters: projection.alongMeters,
      offsetMeters: projection.offsetMeters,
      nearDestination,
    });
  }

  /** Whether a candidate search should run now (cheap; call on every update). */
  shouldQuery(progress: TripProgress): boolean {
    if (this.acceptedId) return false;
    const near = progress.remainingDistanceMeters <= this.config.searchStartRemainingMeters
      || progress.remainingDurationSeconds <= this.config.searchStartRemainingSeconds;
    if (!near) return false;
    const last = this.lastQuery;
    if (!last) return true;
    const elapsed = progress.nowMs - last.atMs;
    if (progress.routeRevision !== last.routeRevision && elapsed >= this.config.retryAfterEmptyMs / 3) return true;
    if (last.found === 0 || this.lastRanked.length === 0) return elapsed >= this.config.retryAfterEmptyMs;
    return elapsed >= this.config.requeryIntervalMs
      && progress.travelledMeters - last.travelledMeters >= this.config.requeryMovedMeters;
  }

  /** Record that a query was issued (before awaiting it). Returns events. */
  markQueried(progress: TripProgress): TripEvent[] {
    this.lastQuery = { atMs: progress.nowMs, travelledMeters: progress.travelledMeters, routeRevision: progress.routeRevision, found: -1 };
    if (this.searchStarted) return [];
    this.searchStarted = true;
    return [{ type: 'search_started' }];
  }

  /** Replace the candidate pool with fresh search results. */
  ingest(candidates: TripCandidate[], progress: TripProgress): TripEvent[] {
    if (this.acceptedId) return [];
    const fresh = candidates
      .filter((candidate) => !this.isExcluded(candidate.id))
      .slice(0, this.config.maxCandidates * 2);
    this.placed.clear();
    for (const candidate of fresh) this.place(candidate);
    const events = this.reevaluate(progress, 'replaced');
    // "Found" means usable after ranking (walk limit etc.), not merely returned.
    if (this.lastQuery) this.lastQuery.found = this.lastRanked.length;
    if (this.lastRanked.length === 0 && !events.some((event) => event.type === 'exhausted')) {
      events.push({ type: 'none_found' });
    }
    return events;
  }

  /** Call on every navigation update. Detects passed candidates and re-ranks. */
  update(progress: TripProgress): TripEvent[] {
    if (this.acceptedId || this.placed.size === 0) return [];
    const events: TripEvent[] = [];
    let currentPassed = false;
    for (const placed of [...this.placed.values()]) {
      if (placed.nearDestination) continue;
      const beyond = progress.travelledMeters > placed.alongMeters + this.config.passedMarginMeters;
      const streak = beyond ? (this.passedStreak.get(placed.candidate.id) ?? 0) + 1 : 0;
      this.passedStreak.set(placed.candidate.id, streak);
      if (streak >= this.config.passedConfirmations) {
        this.passed.add(placed.candidate.id);
        this.placed.delete(placed.candidate.id);
        if (placed.candidate.id === this.currentId) {
          currentPassed = true;
          events.push({ type: 'passed', candidate: placed.candidate });
        }
      }
    }
    events.push(...this.reevaluate(progress, currentPassed ? 'after_pass' : 'replaced'));
    return events;
  }

  /** The driver dismissed the current recommendation. */
  skip(progress: TripProgress): TripEvent[] {
    const current = this.current?.candidate ?? null;
    if (!current) return [];
    this.skipped.add(current.id);
    this.placed.delete(current.id);
    return [{ type: 'skipped', candidate: current }, ...this.reevaluate(progress, 'after_skip')];
  }

  /** The driver chose the current recommendation as the new destination. */
  accept(): TripCandidate | null {
    const current = this.current?.candidate ?? null;
    if (current) {
      this.acceptedId = current.id;
      this.acceptedCandidate = current;
    }
    return current;
  }

  get accepted(): TripCandidate | null {
    return this.acceptedId ? this.acceptedCandidate : null;
  }

  /**
   * The accepted parking turned out to be unusable (full, closed, wrong signs):
   * exclude it for the rest of the trip and recommend the next best one.
   */
  rejectAccepted(progress: TripProgress): TripEvent[] {
    const rejected = this.accepted;
    if (!rejected) return [];
    this.skipped.add(rejected.id);
    this.placed.delete(rejected.id);
    this.acceptedId = null;
    this.acceptedCandidate = null;
    this.currentId = null;
    return [{ type: 'skipped', candidate: rejected }, ...this.reevaluate(progress, 'after_skip')];
  }

  /**
   * Undo an acceptance WITHOUT excluding the parking (the driver returns to the
   * original destination). The same recommendation stays current, so it is
   * not announced again.
   */
  cancelAccept(progress: TripProgress): TripEvent[] {
    if (!this.acceptedId) return [];
    this.acceptedId = null;
    this.acceptedCandidate = null;
    return this.reevaluate(progress, 'replaced');
  }

  /** Never recommend this parking on this trip (e.g. it IS the destination). */
  exclude(id: string): void {
    this.skipped.add(id);
    this.placed.delete(id);
    if (this.currentId === id) this.currentId = null;
  }

  /** Re-rank now (after an exclusion) and report the resulting recommendation. */
  reevaluateNow(progress: TripProgress): TripEvent[] {
    return this.reevaluate(progress, 'after_skip');
  }

  /** Allow a new search immediately (e.g. on arrival, or "find parking here"). */
  requestRefresh(): void {
    this.lastQuery = null;
  }

  /** Resume recommending (e.g. the accepted parking turned out to be full). */
  reopen(): void {
    if (this.acceptedId) this.skipped.add(this.acceptedId);
    this.acceptedId = null;
    this.acceptedCandidate = null;
    this.currentId = null;
    this.lastQuery = null;
  }

  private rank(progress: TripProgress): RankedTripCandidate[] {
    const routeSpeed = progress.remainingDurationSeconds > 0
      ? Math.max(2, progress.remainingDistanceMeters / progress.remainingDurationSeconds)
      : 8.3;
    const inputs: (RankingInput & { placed: Placed })[] = [];
    for (const placed of this.placed.values()) {
      const { candidate } = placed;
      const driveSeconds = estimateDriveSeconds({
        alongRouteMetersAhead: placed.alongMeters - progress.travelledMeters,
        offsetMeters: placed.offsetMeters,
        routeSpeedMps: routeSpeed,
      });
      inputs.push({
        id: candidate.id,
        status: candidate.status,
        verdict: candidate.verdict,
        verified: candidate.verified,
        confidence: candidate.confidence,
        driveSeconds,
        driveSecondsKind: 'estimated',
        walkMeters: candidate.walkMetersToDestination,
        placed,
      });
    }
    return rankCandidates(inputs, progress.remainingDurationSeconds, {
      walkSpeedMps: 1.25,
      maxWalkMeters: this.config.maxWalkMeters,
      confidencePenaltySeconds: 240,
      unverifiedPenaltySeconds: 120,
      conditionalPenaltySeconds: 45,
      estimateUncertaintySeconds: 0,
    }).slice(0, this.config.maxCandidates).map((ranked) => ({
      candidate: ranked.candidate.placed.candidate,
      score: ranked.score,
      driveSeconds: ranked.candidate.driveSeconds,
      walkSeconds: ranked.walkSeconds,
      detourSeconds: ranked.detourSeconds,
      alongMeters: ranked.candidate.placed.alongMeters,
      offsetMeters: ranked.candidate.placed.offsetMeters,
    }));
  }

  private reevaluate(progress: TripProgress, reasonIfChanged: TripRecommendationReason): TripEvent[] {
    this.lastRanked = this.rank(progress);
    const best = this.lastRanked[0] ?? null;
    const current = this.lastRanked.find((ranked) => ranked.candidate.id === this.currentId) ?? null;

    if (!best) {
      const hadCurrent = this.currentId !== null;
      this.currentId = null;
      return hadCurrent || reasonIfChanged === 'after_skip' || reasonIfChanged === 'after_pass'
        ? [{ type: 'exhausted' }]
        : [];
    }
    if (!current) {
      const reason: TripRecommendationReason = this.currentId === null && reasonIfChanged === 'replaced'
        ? 'first'
        : reasonIfChanged;
      this.currentId = best.candidate.id;
      this.currentSince = progress.nowMs;
      return [{ type: 'recommended', candidate: best.candidate, reason }];
    }
    if (best.candidate.id !== current.candidate.id
        && progress.nowMs - this.currentSince >= this.config.minDwellMs
        && best.score + this.config.betterByMarginSeconds < current.score) {
      this.currentId = best.candidate.id;
      this.currentSince = progress.nowMs;
      return [{ type: 'recommended', candidate: best.candidate, reason: 'better' }];
    }
    return [];
  }
}
