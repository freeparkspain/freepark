import { FeeFilterOptions } from '../shared/parking/eligibility';
import { GeoPoint, distanceMeters } from '../shared/geo';
import { TripParkingConfig, VOICE_EVENT_CONFIG } from '../constants/tripParking';
import { TripCandidateSource, remainingRoute } from '../services/parking/tripCandidates';
import { describeApiError, isAbortError } from '../services/api/freeparkApi';
import { OsmParking } from '../types/parking';
import { TextKey, t, tn } from '../i18n';
import { translateDataText } from '../i18n/dataText';
import { formatDistance } from './format';
import {
  RankedTripCandidate,
  TripCandidate,
  TripEvent,
  TripParkingAdvisor,
  TripProgress,
} from './tripParkingAdvisor';

// ─── TripParkingController — the trip assistant ──────────────────────────────
// Owns one trip end-to-end, outside React:
//   destination chosen → driving (search starts near the destination) →
//   one recommendation with an explanation → "Drive to this parking" /
//   "Next parking" / "Back to destination" → arrival → "End trip".
// It drives the navigation session through a small port (re-route, stop,
// speak), throttles searches through the TripParkingAdvisor, falls back
// honestly when data is weak (unverified free → paid option → explanation),
// and never claims that a space is free right now.
// React subscribes via useSyncExternalStore; effects only forward navigation
// updates. Fully unit-testable with fakes.

export type TripParkingStatus =
  | 'off'
  /** Driving with suggestions switched off: nothing to show. */
  | 'driving'
  /** Driving; too far from the destination to search yet. */
  | 'waiting'
  /** First search for this trip is running. */
  | 'searching'
  /** One recommendation is ready. */
  | 'ready'
  /** Searched — nothing suitable (yet). */
  | 'none'
  /** Driving to a chosen parking. */
  | 'to_parking'
  | 'arrived_parking'
  | 'arrived_destination';

/** How good the recommendation is, stated plainly to the driver. */
export type RecommendationTier =
  | 'verified_free'
  /** Free per a single unverified source (typically OSM fee=no). */
  | 'unverified_free'
  /** No free parking found: closest known PAID parking. */
  | 'paid_fallback'
  /** The driver explicitly filtered for conditional / paid parking. */
  | 'requested';

export interface TripSnapshot {
  /** Automatic suggestions are on (config.suggestionsEnabled). */
  suggestions:          boolean;
  status:               TripParkingStatus;
  /** Where the driver ultimately wants to go. */
  destinationLabel:     string;
  /** The trip was started to a parking picked on the map (no separate destination). */
  destinationIsParking: boolean;
  /** Where the driver ultimately wants to go (null when no trip). */
  destinationPosition:  GeoPoint | null;
  recommendation:       RankedTripCandidate | null;
  tier:                 RecommendationTier | null;
  /** Why this recommendation — short lines, shown under the card title. */
  why:                  string[];
  /** The parking currently driven to / arrived at. */
  targetParking:        TripCandidate | null;
  /** Walking distance from the target parking to the destination. */
  targetWalkMeters:     number | null;
  /** Approximate distance left before the parking search starts. */
  searchStartsInMeters: number | null;
  /** A background refresh is running (recommendation may still be shown). */
  refreshing:           boolean;
  alternatives:         number;
  /** Up to 3 other parkings to pick with one tap (not the recommendation / target). */
  options:              RankedTripCandidate[];
  notice:               string | null;
  error:                string | null;
}

export interface TripNavigationPort {
  announce(key: string, text: string, options?: { cooldownMs?: number; category?: string; categoryGapMs?: number }): void;
  changeDestination(destination: GeoPoint): Promise<boolean>;
  stop(): void;
  /** Phrase spoken when the navigation session arrives. */
  setArrivalMessage(text: string): void;
}

export interface TripSettings {
  filter:         FeeFilterOptions;
  minStayMinutes: number;
  voiceEnabled:   boolean;
}

export interface TripPlan {
  position: GeoPoint;
  label:    string;
  /** 'parking' = the driver picked a parking on the map as the destination. */
  kind:     'place' | 'parking';
  parkingId?: string;
}

export type TripNavigationKind = 'idle' | 'starting' | 'navigating' | 'arrived' | 'error';

export interface TripNavigationUpdate {
  sessionRevision:          number;
  kind:                     TripNavigationKind;
  /** The navigation session's current destination. */
  destination:              GeoPoint | null;
  travelledMeters:          number;
  remainingDistanceMeters:  number;
  remainingDurationSeconds: number;
  routeRevision:            number;
}

const OFF: TripSnapshot = {
  suggestions: false, status: 'off', destinationLabel: '', destinationIsParking: false, destinationPosition: null, recommendation: null, tier: null, why: [], targetParking: null,
  targetWalkMeters: null, searchStartsInMeters: null, refreshing: false, alternatives: 0, options: [], notice: null, error: null,
};

const ARRIVED_DESTINATION: TextKey = 'You have arrived at your destination.';
const ARRIVED_PARKING: TextKey = 'You have arrived at the parking. Please check the signs before you leave the car.';

function sameSnapshot(a: TripSnapshot, b: TripSnapshot): boolean {
  if (a === b) return true;
  const ra = a.recommendation;
  const rb = b.recommendation;
  const sameRecommendation = ra === rb || (ra !== null && rb !== null
    && ra.candidate.id === rb.candidate.id
    && Math.round(ra.detourSeconds / 30) === Math.round(rb.detourSeconds / 30)
    && Math.round(ra.driveSeconds / 30) === Math.round(rb.driveSeconds / 30));
  return a.status === b.status && sameRecommendation && a.tier === b.tier
    && a.destinationLabel === b.destinationLabel && a.destinationIsParking === b.destinationIsParking
    && a.destinationPosition === b.destinationPosition
    && a.targetParking?.id === b.targetParking?.id
    && a.searchStartsInMeters === b.searchStartsInMeters
    && a.refreshing === b.refreshing && a.alternatives === b.alternatives
    && a.options.map((o) => o.candidate.id).join() === b.options.map((o) => o.candidate.id).join()
    && a.notice === b.notice && a.error === b.error
    && a.why.join('|') === b.why.join('|');
}

/** How many extra one-tap options the trip card offers. */
const MAX_OPTIONS = 3;

const minutes = (seconds: number) => Math.max(1, Math.round(seconds / 60));
const walkMinutes = (meters: number) => minutes(meters / 1.25);
const walkPhrase = (meters: number) => tn('{count} minutes walk from your destination', walkMinutes(meters));

/** Round to 100 m so the "search starts in…" line does not change every tick. */
const roundTo100 = (meters: number) => Math.max(0, Math.round(meters / 100) * 100);

/** A parking picked by the driver (map tap or option chip) during a trip. */
export interface ParkingChoice {
  id:         string;
  name:       string;
  position:   GeoPoint;
  /** Routable point (entrance or access point). */
  target:     GeoPoint;
  status:     TripCandidate['status'];
  verified:   boolean;
  confidence: number;
}

export class TripParkingController {
  private advisor: TripParkingAdvisor;
  private snapshot: TripSnapshot = OFF;
  private readonly listeners = new Set<() => void>();
  private abort: AbortController | null = null;
  private prepareAbort: AbortController | null = null;
  private inFlight = false;
  private queried = false;
  private notice: string | null = null;
  private error: string | null = null;
  /** When a failed re-route was reported (it clears itself), else null. */
  private routeErrorAtMs: number | null = null;
  private poolKind: 'free' | 'paid_fallback' | 'requested' = 'free';
  private sessionRevision = -1;
  private active = false;
  private driving = false;
  private arrival: 'destination' | 'parking' | null = null;
  private lastProgress: TripProgress | null = null;
  private route: GeoPoint[] | null = null;
  private plan: TripPlan | null = null;
  private pendingPlan: TripPlan | null = null;
  private pendingRestart = false;
  /** What the navigation session is heading to right now. */
  private target: { kind: 'destination' } | { kind: 'parking'; parking: TripCandidate } = { kind: 'destination' };
  private readonly parkings = new Map<string, OsmParking>();
  private port: TripNavigationPort | null = null;
  private settings: TripSettings = {
    filter: { filter: 'free', includeUnverifiedFree: false },
    minStayMinutes: 60,
    voiceEnabled: true,
  };

  constructor(
    private readonly source: TripCandidateSource,
    private readonly config: TripParkingConfig,
    private readonly clock: () => number = Date.now,
  ) {
    this.advisor = new TripParkingAdvisor(config);
    this.subscribe = this.subscribe.bind(this);
    this.getSnapshot = this.getSnapshot.bind(this);
    this.beginTrip = this.beginTrip.bind(this);
    this.goToRecommended = this.goToRecommended.bind(this);
    this.nextParking = this.nextParking.bind(this);
    this.backToDestination = this.backToDestination.bind(this);
    this.searchNow = this.searchNow.bind(this);
    this.chooseParking = this.chooseParking.bind(this);
    this.endTrip = this.endTrip.bind(this);
    this.parkingFor = this.parkingFor.bind(this);
  }

  // ── store protocol ────────────────────────────────────────────────────────
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSnapshot(): TripSnapshot {
    return this.snapshot;
  }

  private status(): TripParkingStatus {
    if (!this.active) return 'off';
    if (this.arrival === 'parking') return 'arrived_parking';
    if (this.arrival === 'destination') return 'arrived_destination';
    if (this.target.kind === 'parking') return 'to_parking';
    if (!this.config.suggestionsEnabled) return 'driving';
    switch (this.advisor.phase) {
      case 'recommending': return 'ready';
      case 'waiting':      return this.inFlight ? 'searching' : 'waiting';
      default:             return this.inFlight ? 'searching' : 'none';
    }
  }

  private tierOf(candidate: TripCandidate): RecommendationTier {
    if (this.poolKind === 'requested') return 'requested';
    if (this.poolKind === 'paid_fallback' || candidate.status === 'paid') return 'paid_fallback';
    return candidate.verified ? 'verified_free' : 'unverified_free';
  }

  private explain(ranked: RankedTripCandidate, tier: RecommendationTier): string[] {
    const { candidate } = ranked;
    const lines: string[] = [];
    switch (tier) {
      case 'verified_free':
        lines.push(t(candidate.status === 'conditional'
          ? 'Free when you arrive (time-limited rules apply) — confirmed by a reliable source.'
          : 'Free when you arrive — confirmed by a reliable source.'));
        break;
      case 'unverified_free':
        lines.push(t(this.settings.filter.includeUnverifiedFree
          ? 'Free according to OpenStreetMap only — not verified. Check the signs.'
          : 'No verified free parking found — this one is free according to OpenStreetMap only. Check the signs.'));
        break;
      case 'paid_fallback':
        lines.push(t('No free parking found near your destination — this is the closest paid option.'));
        break;
      default:
        lines.push(t('Matches your filter.'));
    }
    lines.push(t('≈ {minutes} min drive · {distance} walk to {place}', {
      minutes: minutes(ranked.driveSeconds),
      distance: formatDistance(candidate.walkMetersToDestination),
      place: this.destinationLabel(),
    }));
    if (ranked.detourSeconds >= 60) {
      lines.push(t('+{minutes} min compared with driving straight there', { minutes: minutes(ranked.detourSeconds) }));
    }
    // The rules explain themselves in English (shared/): filter first, then translate.
    const extra = candidate.reasons.filter((reason) => !/unverified|check signs|check the signs|from your route|drive \(|walk$/i.test(reason));
    lines.push(...extra.slice(0, 2).map(translateDataText));
    return lines;
  }

  private destinationLabel(): string {
    return this.plan?.label ?? t('your destination');
  }

  private publish(): void {
    const status = this.status();
    let next: TripSnapshot = OFF;
    if (status !== 'off') {
      const current = this.advisor.current;
      const recommendation = current && current.candidate.id !== (this.target.kind === 'parking' ? this.target.parking.id : null)
        ? current
        : null;
      const tier = recommendation ? this.tierOf(recommendation.candidate) : null;
      const targetParking = this.target.kind === 'parking' ? this.target.parking : null;
      const remaining = this.lastProgress?.remainingDistanceMeters ?? null;
      next = {
        suggestions: this.config.suggestionsEnabled,
        status,
        destinationLabel: this.destinationLabel(),
        destinationIsParking: this.plan?.kind === 'parking',
        destinationPosition: this.plan?.position ?? null,
        recommendation,
        tier,
        why: recommendation && tier ? this.explain(recommendation, tier) : [],
        targetParking,
        targetWalkMeters: targetParking ? targetParking.walkMetersToDestination : null,
        searchStartsInMeters: status === 'waiting' && remaining !== null
          ? roundTo100(remaining - this.config.searchStartRemainingMeters) || null
          : null,
        refreshing: this.inFlight,
        alternatives: this.advisor.alternatives,
        options: this.advisor.ranked
          .filter((ranked) => ranked.candidate.id !== recommendation?.candidate.id
            && ranked.candidate.id !== targetParking?.id)
          .slice(0, MAX_OPTIONS),
        notice: this.notice,
        error: this.error,
      };
    }
    // Publish only real changes: GPS ticks must not re-render the screen twice.
    if (sameSnapshot(this.snapshot, next)) return;
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }

  // ── inputs ────────────────────────────────────────────────────────────────
  setPort(port: TripNavigationPort): void {
    this.port = port;
  }

  setSettings(settings: TripSettings): void {
    const filterChanged = settings.filter.filter !== this.settings.filter.filter
      || settings.filter.includeUnverifiedFree !== this.settings.filter.includeUnverifiedFree
      || settings.minStayMinutes !== this.settings.minStayMinutes;
    this.settings = settings;
    if (filterChanged && this.target.kind === 'destination') {
      // New criteria: drop the current suggestion and search again soon.
      this.cancelQuery();
      this.advisor.reopen();
      this.queried = false;
      this.publish();
    }
  }

  setRoute(points: GeoPoint[] | null, revision: number): void {
    this.route = points;
    if (points && points.length >= 2) this.advisor.setRoute(points, revision);
  }

  /** Call right before starting navigation to a destination the user chose. */
  beginTrip(plan: TripPlan): void {
    this.pendingPlan = plan;
  }

  onNavigation(update: TripNavigationUpdate): void {
    if (update.sessionRevision !== this.sessionRevision) {
      this.sessionRevision = update.sessionRevision;
      if (this.pendingRestart) {
        // Our own re-route after arrival restarted the session: same trip.
        this.pendingRestart = false;
      } else if (update.kind !== 'idle') {
        this.startNewTrip(update.destination);
      }
    }

    switch (update.kind) {
      case 'idle':
        if (this.active && !this.pendingRestart) this.finishTrip();
        return;
      case 'starting':
      case 'error':
        this.driving = false;
        this.publish();
        return;
      case 'arrived':
        this.onArrived();
        return;
      default:
        break;
    }

    this.driving = true;
    this.active = true;
    this.arrival = null;
    const progress: TripProgress = {
      nowMs: this.clock(),
      travelledMeters: update.travelledMeters,
      remainingDistanceMeters: update.remainingDistanceMeters,
      remainingDurationSeconds: update.remainingDurationSeconds,
      routeRevision: update.routeRevision,
    };
    this.lastProgress = progress;
    if (this.routeErrorAtMs !== null && progress.nowMs - this.routeErrorAtMs >= this.config.routeErrorVisibleMs) {
      this.clearRouteError();
    }
    if (!this.config.suggestionsEnabled) {
      this.publish();
      return;
    }
    this.speak(this.advisor.update(progress));
    // Search while heading to the destination — and, silently, while heading to
    // a parking the driver picked on the map (alternatives in case it is full).
    // Not while driving to a parking FreePark recommended (already decided).
    const searching = this.target.kind === 'destination' || !this.advisor.accepted;
    if (searching && !this.inFlight && this.advisor.shouldQuery(progress)) {
      void this.query(progress);
    }
    this.publish();
  }

  // ── actions ───────────────────────────────────────────────────────────────

  /** "Drive to this parking": re-route the running session to its entrance. */
  async goToRecommended(): Promise<void> {
    const advisor = this.advisor;
    const chosen = advisor.accept();
    if (!chosen) return;
    await this.driveTo(chosen, advisor, t('Heading to the parking.'));
  }

  /**
   * "Next parking":
   *  • looking at a recommendation → show the next one (no re-route);
   *  • driving to / arrived at a parking → exclude it (full, closed…) and
   *    drive to the next best one; with none left, go back to the destination
   *    (or, if already arrived, say so and offer to search).
   */
  async nextParking(): Promise<void> {
    const at = this.progressNow();
    if (this.target.kind === 'destination') {
      if (!at) return;
      const events = this.advisor.skip(at);
      this.speak(events.filter((event) => event.type !== 'skipped'), { announceRecommendations: true });
      this.publish();
      return;
    }

    const advisor = this.advisor;
    const current = this.target.parking;
    if (advisor.accepted) {
      if (at) advisor.rejectAccepted(at);
    } else {
      // The trip itself was to a map-selected parking.
      advisor.exclude(current.id);
      if (at) advisor.reevaluateNow(at);
    }
    const next = advisor.current?.candidate ?? null;
    if (next && advisor.accept()) {
      this.port?.announce(`trip:next:${next.id}`, t('Next parking: {walk}.', { walk: walkPhrase(next.walkMetersToDestination) }), { cooldownMs: 10 * 60_000 });
      await this.driveTo(next, advisor, null);
      return;
    }
    // Nothing else known yet.
    this.target = { kind: 'destination' };
    this.notice = t('No other suitable parking found yet.');
    if (this.arrival === 'parking') {
      this.arrival = 'destination';
      this.advisor.requestRefresh();
      this.publish();
      this.searchNow();
      return;
    }
    this.port?.setArrivalMessage(t(ARRIVED_DESTINATION));
    this.port?.announce('trip:back', t('No other suitable parking found. Heading to your destination.'), { cooldownMs: 60_000 });
    if (this.plan) await this.navigateTo(this.plan.position);
    advisor.requestRefresh();
    this.publish();
  }

  /** Return to the original destination (the chosen parking is NOT excluded). */
  async backToDestination(): Promise<void> {
    if (!this.plan || this.target.kind === 'destination') return;
    const at = this.progressNow();
    if (at) this.advisor.cancelAccept(at);
    this.target = { kind: 'destination' };
    this.port?.setArrivalMessage(t(ARRIVED_DESTINATION));
    this.port?.announce('trip:back', t('Heading back to your destination.'), { cooldownMs: 30_000 });
    this.publish();
    await this.navigateTo(this.plan.position);
  }

  /** Search right away (on arrival, or after "nothing found"). */
  searchNow(): void {
    const at = this.progressNow();
    if (!at || this.inFlight || !this.config.suggestionsEnabled) return;
    this.advisor.requestRefresh();
    void this.query(at);
  }

  /**
   * The driver picked a specific parking (tapped a zone on the map or an
   * option on the card): drive there without ending the trip. "Next parking"
   * and "Back to destination" keep working from there.
   */
  async chooseParking(choice: ParkingChoice): Promise<void> {
    if (!this.active) return;
    const known = this.advisor.ranked.find((ranked) => ranked.candidate.id === choice.id)?.candidate ?? null;
    const candidate: TripCandidate = known ?? {
      ...choice,
      verdict: 'uncertain',
      walkMetersToDestination: this.plan ? distanceMeters(choice.position, this.plan.position) : 0,
      routedDriveSeconds: null,
      sourceLine: '',
      reasons: [],
    };
    const at = this.progressNow();
    if (this.advisor.accepted && at) this.advisor.cancelAccept(at);
    await this.driveTo(candidate, this.advisor, t('Heading to the selected parking.'));
  }

  /** "End trip". */
  endTrip(): void {
    this.finishTrip();
    this.port?.stop();
  }

  parkingFor(id: string): OsmParking | null {
    return this.parkings.get(id) ?? null;
  }

  dispose(): void {
    this.cancelQuery();
    this.prepareAbort?.abort();
    this.listeners.clear();
  }

  // ── internals ─────────────────────────────────────────────────────────────
  private progressNow(): TripProgress | null {
    return this.lastProgress ? { ...this.lastProgress, nowMs: this.clock() } : null;
  }

  private clearRouteError(): void {
    if (this.routeErrorAtMs === null) return;
    this.routeErrorAtMs = null;
    this.error = null;
  }

  private startNewTrip(sessionDestination: GeoPoint | null): void {
    this.cancelQuery();
    this.prepareAbort?.abort();
    this.advisor = new TripParkingAdvisor(this.config);
    if (this.route && this.route.length >= 2) this.advisor.setRoute(this.route, -1);
    this.parkings.clear();
    this.notice = null;
    this.error = null;
    this.routeErrorAtMs = null;
    this.queried = false;
    this.poolKind = 'free';
    this.lastProgress = null;
    this.arrival = null;
    this.active = true;

    // The plan comes from beginTrip(); a retry to the same place keeps its
    // label; anything else (e.g. a long-press destination) gets a generic one.
    const previous = this.plan;
    if (this.pendingPlan) {
      this.plan = this.pendingPlan;
    } else if (previous && sessionDestination && distanceMeters(previous.position, sessionDestination) < 50) {
      this.plan = previous;
    } else {
      this.plan = sessionDestination ? { position: sessionDestination, label: t('your destination'), kind: 'place' } : null;
    }
    this.pendingPlan = null;

    if (this.plan?.kind === 'parking') {
      const parking: TripCandidate = {
        id: this.plan.parkingId ?? `plan:${this.plan.position.latitude},${this.plan.position.longitude}`,
        name: this.plan.label,
        position: this.plan.position,
        target: this.plan.position,
        status: 'unknown',
        verdict: 'uncertain',
        verified: false,
        confidence: 0,
        walkMetersToDestination: 0,
        routedDriveSeconds: null,
        sourceLine: '',
        reasons: [],
      };
      this.target = { kind: 'parking', parking };
      this.advisor.exclude(parking.id);
      this.port?.setArrivalMessage(t(ARRIVED_PARKING));
    } else {
      this.target = { kind: 'destination' };
      this.port?.setArrivalMessage(t(ARRIVED_DESTINATION));
    }

    // Warm up data near the destination now, not 2 km before it.
    if (this.plan && this.source.prepare) {
      const controller = new AbortController();
      this.prepareAbort = controller;
      this.source.prepare(this.plan.position, this.config, controller.signal).catch(() => undefined);
    }
  }

  private finishTrip(): void {
    this.cancelQuery();
    this.prepareAbort?.abort();
    this.active = false;
    this.driving = false;
    this.arrival = null;
    this.target = { kind: 'destination' };
    this.pendingRestart = false;
    this.publish();
  }

  private onArrived(): void {
    this.driving = false;
    this.active = true;
    this.cancelQuery();
    if (this.target.kind === 'parking') {
      this.arrival = 'parking';
      this.publish();
      return;
    }
    this.arrival = 'destination';
    this.publish();
    // Arrived without a parking: look around the destination once, right away.
    if (!this.advisor.current) this.searchNow();
  }

  private async driveTo(parking: TripCandidate, advisor: TripParkingAdvisor, announcement: string | null): Promise<void> {
    const previousTarget = this.target;
    this.clearRouteError();
    this.target = { kind: 'parking', parking };
    this.cancelQuery();
    this.port?.setArrivalMessage(t(ARRIVED_PARKING));
    if (announcement) this.port?.announce(`trip:go:${parking.id}`, announcement, { cooldownMs: 60_000 });
    this.publish();
    const ok = await this.navigateTo(parking.target);
    if (!ok && advisor === this.advisor) {
      // Could not route there: keep the previous target, don't exclude the parking.
      const at = this.progressNow();
      if (at) advisor.cancelAccept(at);
      this.target = previousTarget;
      this.port?.setArrivalMessage(t(previousTarget.kind === 'parking' ? ARRIVED_PARKING : ARRIVED_DESTINATION));
      this.error = t('Could not build a route to that parking.');
      this.routeErrorAtMs = this.clock();
      this.publish();
    }
  }

  private async navigateTo(position: GeoPoint): Promise<boolean> {
    if (!this.port) return false;
    // After arrival the session is over: changeDestination starts a new one —
    // which is still this trip.
    if (this.arrival !== null) {
      this.pendingRestart = true;
      this.arrival = null;
    }
    const ok = await this.port.changeDestination(position);
    if (!ok) this.pendingRestart = false;
    return ok;
  }

  private cancelQuery(): void {
    this.abort?.abort();
    this.abort = null;
    this.inFlight = false;
  }

  private async query(at: TripProgress): Promise<void> {
    const route = this.route;
    const destination = this.plan?.position ?? (route ? route[route.length - 1] : null);
    if (!route || route.length < 2 || !destination) return;
    const advisor = this.advisor;
    const events = advisor.markQueried(at);
    if (this.target.kind === 'destination') this.speak(events);
    this.inFlight = true;
    const controller = new AbortController();
    this.abort = controller;
    const timer = setTimeout(() => controller.abort(), this.config.queryTimeoutMs);
    this.publish();

    const wantsFree = this.settings.filter.filter === 'free';
    const base = {
      remainingRoute: remainingRoute(route, at.travelledMeters),
      remainingDurationSeconds: at.remainingDurationSeconds,
      destination,
      departureMs: this.clock(),
      minStayMinutes: this.settings.minStayMinutes,
      config: this.config,
    };
    try {
      // Free search always fetches verified AND unverified free parkings; the
      // driver's strict setting decides whether unverified ones are used only
      // as a clearly-labelled fallback.
      const result = await this.source.find({
        ...base,
        filter: wantsFree ? { filter: 'free', includeUnverifiedFree: true } : this.settings.filter,
      }, controller.signal);
      if (controller.signal.aborted || advisor !== this.advisor) return;
      for (const [id, parking] of result.parkings) this.parkings.set(id, parking);

      let candidates = result.candidates;
      this.poolKind = wantsFree ? 'free' : 'requested';
      if (wantsFree) {
        const verified = candidates.filter((candidate) => candidate.verified);
        if (verified.length > 0 && !this.settings.filter.includeUnverifiedFree) candidates = verified;
      }
      let notice = result.notice;
      if (wantsFree && candidates.length === 0) {
        // Honest alternative: no free parking known → closest KNOWN paid parking.
        const paid = await this.source.find({ ...base, filter: { filter: 'paid', includeUnverifiedFree: false } }, controller.signal);
        if (controller.signal.aborted || advisor !== this.advisor) return;
        for (const [id, parking] of paid.parkings) this.parkings.set(id, parking);
        if (paid.candidates.length > 0) {
          candidates = paid.candidates;
          this.poolKind = 'paid_fallback';
        }
        notice = notice ?? paid.notice;
      }
      this.queried = true;
      this.notice = notice;
      this.error = null;
      this.routeErrorAtMs = null;
      const ingested = advisor.ingest(candidates, { ...at, nowMs: this.clock() });
      if (this.target.kind === 'destination' && this.arrival === null) this.speak(ingested);
    } catch (error) {
      if (advisor !== this.advisor) return;
      // A time-boxed query that we aborted ourselves is a timeout, not a cancel.
      if (isAbortError(error) && this.abort !== controller) return;
      this.queried = true;
      this.routeErrorAtMs = null;
      this.error = isAbortError(error) ? t('Parking search timed out.') : describeApiError(error);
      const ingested = advisor.ingest([], { ...at, nowMs: this.clock() });
      if (this.target.kind === 'destination' && this.arrival === null) this.speak(ingested);
    } finally {
      clearTimeout(timer);
      if (this.abort === controller) {
        this.abort = null;
        this.inFlight = false;
        this.publish();
      }
    }
  }

  private speak(events: TripEvent[], options: { announceRecommendations?: boolean } = {}): void {
    if (!this.settings.voiceEnabled || !this.port || events.length === 0) return;
    // While driving to a chosen parking, alternatives are offered silently.
    const announceRecommendations = options.announceRecommendations ?? this.target.kind === 'destination';
    const parkingGap = { category: 'parking', categoryGapMs: VOICE_EVENT_CONFIG.parkingAnnounceGapMs };
    for (const event of events) {
      switch (event.type) {
        case 'search_started':
          this.port.announce('trip:search', t('Approaching your destination. Looking for parking nearby.'), { cooldownMs: 10 * 60_000 });
          break;
        case 'passed':
          if (announceRecommendations) {
            this.port.announce(`trip:passed:${event.candidate.id}`, t('You passed the suggested parking.'), { cooldownMs: 10 * 60_000 });
          }
          break;
        case 'recommended': {
          if (!announceRecommendations) break;
          const { candidate } = event;
          const next = event.reason === 'after_skip' || event.reason === 'after_pass';
          const tier = this.tierOf(candidate);
          const walk = walkPhrase(candidate.walkMetersToDestination);
          const text = tier === 'paid_fallback'
            ? t('No free parking found nearby. The closest paid parking is {walk}.', { walk })
            : tier === 'unverified_free'
              ? t(next
                ? 'Next option: possibly free parking, {walk}. Not verified — check the signs.'
                : 'Possibly free parking, {walk}. Not verified — check the signs.', { walk })
              : t(next ? 'Next option: free parking found, {walk}.' : 'Free parking found, {walk}.', { walk });
          this.port.announce(`trip:rec:${candidate.id}`, text, { cooldownMs: 30 * 60_000, ...(next ? {} : parkingGap) });
          break;
        }
        case 'exhausted':
        case 'none_found':
          if (announceRecommendations) {
            this.port.announce('trip:none', t('No suitable parking found near your destination yet.'), { cooldownMs: 5 * 60_000 });
          }
          break;
        default:
          break;
      }
    }
  }
}
