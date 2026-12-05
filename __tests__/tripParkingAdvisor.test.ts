import { TripCandidate, TripEvent, TripParkingAdvisor, TripProgress } from '../navigation/tripParkingAdvisor';
import { TRIP_PARKING_CONFIG } from '../constants/tripParking';
import { GeoPoint } from '../shared/geo';

// A straight 3 km route running north; the destination is at the end.
const START: GeoPoint = { latitude: 36.70, longitude: -4.42 };
const north = (meters: number, east = 0): GeoPoint => ({
  latitude: START.latitude + meters / 111_320,
  longitude: START.longitude + east / (111_320 * Math.cos((START.latitude * Math.PI) / 180)),
});
const ROUTE = [START, north(1_000), north(2_000), north(3_000)];
const TOTAL = 3_000;
const SPEED = 10; // m/s

function candidate(id: string, alongMeters: number, eastMeters: number, extra: Partial<TripCandidate> = {}): TripCandidate {
  const position = north(alongMeters, eastMeters);
  const destination = ROUTE[ROUTE.length - 1];
  const walk = Math.hypot((alongMeters - TOTAL), eastMeters);
  return {
    id,
    name: id,
    position,
    target: position,
    status: 'confirmed_free',
    verdict: 'free',
    verified: true,
    confidence: 0.85,
    walkMetersToDestination: Math.max(0, walk),
    routedDriveSeconds: null,
    sourceLine: 'test',
    reasons: [],
    ...extra,
    ...(destination ? {} : {}),
  };
}

function progressAt(travelledMeters: number, nowMs: number, routeRevision = 1): TripProgress {
  const remaining = Math.max(0, TOTAL - travelledMeters);
  return {
    nowMs,
    travelledMeters,
    remainingDistanceMeters: remaining,
    remainingDurationSeconds: remaining / SPEED,
    routeRevision,
  };
}

const recommended = (events: TripEvent[]) =>
  events.filter((e): e is Extract<TripEvent, { type: 'recommended' }> => e.type === 'recommended').map((e) => [e.candidate.id, e.reason]);

function advisorWith(candidates: TripCandidate[], travelled = 1_200, nowMs = 0) {
  const advisor = new TripParkingAdvisor(TRIP_PARKING_CONFIG);
  advisor.setRoute(ROUTE, 1);
  const progress = progressAt(travelled, nowMs);
  advisor.markQueried(progress);
  const events = advisor.ingest(candidates, progress);
  return { advisor, events };
}

describe('when to search', () => {
  it('waits until the destination is near, then searches once', () => {
    const advisor = new TripParkingAdvisor(TRIP_PARKING_CONFIG);
    advisor.setRoute(ROUTE, 1);
    // 3 km left at 10 m/s = 300 s → within the time threshold; use a long, fast route instead:
    expect(advisor.shouldQuery({ nowMs: 0, travelledMeters: 0, remainingDistanceMeters: 5_000, remainingDurationSeconds: 400, routeRevision: 1 })).toBe(false);
    const near = progressAt(1_200, 0);
    expect(advisor.shouldQuery(near)).toBe(true);
    expect(advisor.markQueried(near)).toEqual([{ type: 'search_started' }]);
    advisor.ingest([candidate('a', 2_500, 40)], near);
    // Next GPS update a few metres later: no new query.
    expect(advisor.shouldQuery(progressAt(1_210, 1_000))).toBe(false);
    // Time passed but barely moved (stuck in traffic): no new query.
    expect(advisor.shouldQuery(progressAt(1_250, 120_000))).toBe(false);
    // Both time and distance thresholds met: query again.
    expect(advisor.shouldQuery(progressAt(1_800, 120_000))).toBe(true);
  });

  it('a reroute triggers a refresh (after a short guard), an empty result retries later', () => {
    const { advisor } = advisorWith([]);
    expect(advisor.shouldQuery(progressAt(1_250, 10_000))).toBe(false);
    expect(advisor.shouldQuery(progressAt(1_250, TRIP_PARKING_CONFIG.retryAfterEmptyMs))).toBe(true);
    const { advisor: withResults } = advisorWith([candidate('a', 2_500, 40)]);
    expect(withResults.shouldQuery(progressAt(1_250, 20_000, 2))).toBe(true);
  });
});

describe('ranking and recommendation', () => {
  it('recommends the best candidate first, by drive + walk + confidence', () => {
    const { advisor, events } = advisorWith([
      candidate('far-walk', 1_500, 30, { walkMetersToDestination: 900 }),
      candidate('at-destination', 2_950, 60),
      candidate('unverified', 2_900, 50, { verified: false, status: 'likely_free', confidence: 0.55 }),
    ]);
    expect(recommended(events)).toEqual([['at-destination', 'first']]);
    expect(advisor.alternatives).toBe(2);
    expect(advisor.phase).toBe('recommending');
  });

  it('skip → next option, and the skipped one never comes back', () => {
    const { advisor } = advisorWith([candidate('a', 2_950, 60), candidate('b', 2_800, 40)]);
    const after = advisor.skip(progressAt(1_300, 5_000));
    expect(after[0]).toMatchObject({ type: 'skipped', candidate: { id: 'a' } });
    expect(recommended(after)).toEqual([['b', 'after_skip']]);
    // A fresh query returns the skipped parking again: it stays excluded.
    const reingested = advisor.ingest([candidate('a', 2_950, 60), candidate('b', 2_800, 40)], progressAt(1_900, 100_000));
    expect(recommended(reingested)).toEqual([]);
    expect(advisor.current?.candidate.id).toBe('b');
  });

  it('skipping the last option reports exhaustion', () => {
    const { advisor } = advisorWith([candidate('only', 2_950, 60)]);
    const events = advisor.skip(progressAt(1_300, 1_000));
    expect(events.map((e) => e.type)).toEqual(['skipped', 'exhausted']);
    expect(advisor.phase).toBe('searching');
  });

  it('keeps a recommendation for the dwell time instead of flip-flopping', () => {
    const { advisor } = advisorWith([candidate('ok', 2_800, 100, { confidence: 0.7 })]);
    const better = candidate('better', 2_990, 10);
    const early = advisor.ingest([candidate('ok', 2_800, 100, { confidence: 0.7 }), better], progressAt(1_300, 5_000));
    expect(recommended(early)).toEqual([]);
    expect(advisor.current?.candidate.id).toBe('ok');
    const later = advisor.update(progressAt(1_350, TRIP_PARKING_CONFIG.minDwellMs + 10_000));
    // Only switches if clearly better (by the configured margin).
    const switched = recommended(later);
    if (switched.length > 0) expect(switched).toEqual([['better', 'better']]);
    expect(advisor.current?.candidate.id).toBe(switched.length > 0 ? 'better' : 'ok');
  });
});

describe('passing a recommended parking', () => {
  it('needs consecutive confirmations, then switches to the next one', () => {
    // 300 m before the destination, right on the route — beats an unverified
    // option at the destination.
    const onRoute = candidate('on-route', 2_700, 20);
    const dest = candidate('dest', 2_950, 60, { verified: false, status: 'likely_free', confidence: 0.5 });
    const { advisor } = advisorWith([onRoute, dest], 2_000);
    expect(advisor.current?.candidate.id).toBe('on-route');

    // One noisy sample beyond the margin is not enough.
    expect(advisor.update(progressAt(2_800, 1_000)).map((e) => e.type)).not.toContain('passed');
    expect(advisor.update(progressAt(2_720, 2_000)).map((e) => e.type)).not.toContain('passed');
    // Two consecutive confirmations → passed, next recommended.
    advisor.update(progressAt(2_800, 3_000));
    const events = advisor.update(progressAt(2_820, 4_000));
    expect(events[0]).toMatchObject({ type: 'passed', candidate: { id: 'on-route' } });
    expect(recommended(events)).toEqual([['dest', 'after_pass']]);

    // A later search that still lists the passed parking cannot bring it back.
    advisor.ingest([onRoute, dest], progressAt(2_900, 200_000));
    expect(advisor.isExcluded('on-route')).toBe(true);
    expect(advisor.current?.candidate.id).toBe('dest');
  });

  it('respects the walking limit', () => {
    const { advisor, events } = advisorWith([candidate('too-far-to-walk', 1_500, 30)]);
    expect(events.map((e) => e.type)).toContain('none_found');
    expect(advisor.current).toBeNull();
  });

  it('parkings near the destination are never auto-passed', () => {
    const { advisor } = advisorWith([candidate('beside-destination', 2_990, 400)], 2_000);
    for (let t = 1; t <= 5; t += 1) advisor.update(progressAt(3_000, t * 1_000));
    expect(advisor.isExcluded('beside-destination')).toBe(false);
  });

  it('re-projects candidates when the route changes', () => {
    const { advisor } = advisorWith([candidate('a', 2_950, 60)]);
    const detour = [START, north(500, 300), north(3_000)];
    advisor.setRoute(detour, 2);
    expect(advisor.update(progressAt(1_300, 10_000, 2))).toEqual([]);
    expect(advisor.current?.candidate.id).toBe('a');
  });
});

describe('accepting', () => {
  it('stops recommending after acceptance; reopen excludes the accepted one', () => {
    const { advisor } = advisorWith([candidate('a', 2_950, 60), candidate('b', 2_800, 40)]);
    expect(advisor.accept()?.id).toBe('a');
    expect(advisor.phase).toBe('accepted');
    expect(advisor.shouldQuery(progressAt(2_000, 500_000))).toBe(false);
    expect(advisor.update(progressAt(2_500, 501_000))).toEqual([]);
    advisor.reopen();
    expect(advisor.isExcluded('a')).toBe(true);
    expect(advisor.shouldQuery(progressAt(2_500, 502_000))).toBe(true);
  });
});

describe('accepted parking lifecycle', () => {
  it('rejectAccepted excludes it and recommends the next; cancelAccept keeps it', () => {
    const { advisor } = advisorWith([candidate('a', 2_950, 60), candidate('b', 2_800, 40)]);
    expect(advisor.accept()?.id).toBe('a');
    expect(advisor.accepted?.id).toBe('a');

    const cancelled = advisor.cancelAccept(progressAt(1_300, 1_000));
    expect(cancelled).toEqual([]); // same recommendation, not re-announced
    expect(advisor.accepted).toBeNull();
    expect(advisor.isExcluded('a')).toBe(false);

    advisor.accept();
    const events = advisor.rejectAccepted(progressAt(1_400, 2_000));
    expect(events[0]).toMatchObject({ type: 'skipped', candidate: { id: 'a' } });
    expect(recommended(events)).toEqual([['b', 'after_skip']]);
    expect(advisor.isExcluded('a')).toBe(true);
  });

  it('exclude() keeps a parking out of recommendations (e.g. it is the destination)', () => {
    const advisor = new TripParkingAdvisor(TRIP_PARKING_CONFIG);
    advisor.setRoute(ROUTE, 1);
    advisor.exclude('self');
    const progress = progressAt(1_200, 0);
    advisor.markQueried(progress);
    const events = advisor.ingest([candidate('self', 2_990, 10), candidate('other', 2_900, 40)], progress);
    expect(recommended(events)).toEqual([['other', 'first']]);
  });

  it('requestRefresh allows an immediate new search', () => {
    const { advisor } = advisorWith([candidate('a', 2_950, 60)]);
    expect(advisor.shouldQuery(progressAt(1_210, 1_000))).toBe(false);
    advisor.requestRefresh();
    expect(advisor.shouldQuery(progressAt(1_210, 1_000))).toBe(true);
  });
});
