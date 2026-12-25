import { TripParkingController, TripNavigationUpdate, TripPlan } from '../navigation/tripParkingController';
import { TripCandidate } from '../navigation/tripParkingAdvisor';
import { CandidateQuery, CandidateResult, TripCandidateSource } from '../services/parking/tripCandidates';
import { ApiError } from '../services/api/freeparkApi';
import { TRIP_PARKING_CONFIG } from '../constants/tripParking';
import { GeoPoint } from '../shared/geo';
import { FeeStatus } from '../shared/parking/model';

const START: GeoPoint = { latitude: 36.70, longitude: -4.42 };
const north = (m: number, east = 0): GeoPoint => ({
  latitude: START.latitude + m / 111_320,
  longitude: START.longitude + east / (111_320 * Math.cos((START.latitude * Math.PI) / 180)),
});
const DESTINATION = north(6_000);
const ROUTE = [START, north(3_000), DESTINATION];
const TOTAL = 6_000;

function candidate(id: string, along: number, east: number, extra: Partial<TripCandidate> = {}): TripCandidate {
  const position = north(along, east);
  return {
    id, name: `Parking ${id}`, position, target: position, status: 'confirmed_free', verdict: 'free',
    verified: true, confidence: 0.85, walkMetersToDestination: Math.hypot(TOTAL - along, east),
    routedDriveSeconds: null, sourceLine: 'test', reasons: ['Maximum stay 2 h.'], ...extra,
  };
}
const unverified = (id: string, along: number, east: number) =>
  candidate(id, along, east, { verified: false, status: 'likely_free' as FeeStatus, confidence: 0.55 });
const paid = (id: string, along: number, east: number) =>
  candidate(id, along, east, { verified: true, status: 'paid' as FeeStatus, verdict: 'paid', confidence: 0.9 });

const result = (candidates: TripCandidate[], notice: string | null = null): CandidateResult =>
  ({ candidates, parkings: new Map(), origin: 'backend', notice });

class FakeSource implements TripCandidateSource {
  calls: CandidateQuery[] = [];
  prepared: GeoPoint[] = [];
  free: TripCandidate[] = [];
  paidOptions: TripCandidate[] = [];
  next: ((query: CandidateQuery) => Promise<CandidateResult>) | null = null;

  find(query: CandidateQuery, signal?: AbortSignal): Promise<CandidateResult> {
    this.calls.push(query);
    return new Promise((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      const run = this.next ?? (async (q: CandidateQuery) => result(q.filter.filter === 'paid' ? this.paidOptions : this.free));
      run(query).then(resolve, reject);
    });
  }

  async prepare(destination: GeoPoint): Promise<void> {
    this.prepared.push(destination);
  }
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
};

function setup(plan: TripPlan | null = { position: DESTINATION, label: 'Calle Larios 5', kind: 'place' }, suggestionsEnabled = true) {
  let now = 1_000_000;
  let session = 1;
  const source = new FakeSource();
  const controller = new TripParkingController(source, { ...TRIP_PARKING_CONFIG, suggestionsEnabled }, () => now);
  const spoken: string[] = [];
  const retargets: GeoPoint[] = [];
  const arrivalMessages: string[] = [];
  let stopped = 0;
  let retargetOk = true;
  controller.setPort({
    announce: (key, text) => { spoken.push(`${key}|${text}`); },
    changeDestination: async (dest) => { retargets.push(dest); return retargetOk; },
    stop: () => { stopped += 1; },
    setArrivalMessage: (text) => { arrivalMessages.push(text); },
  });
  controller.setSettings({ filter: { filter: 'free', includeUnverifiedFree: false }, minStayMinutes: 60, voiceEnabled: true });
  controller.setRoute(ROUTE, 1);
  if (plan) controller.beginTrip(plan);
  const nav = (kind: TripNavigationUpdate['kind'], travelled = 0, extra: Partial<TripNavigationUpdate> = {}) => controller.onNavigation({
    sessionRevision: session, kind, destination: DESTINATION, travelledMeters: travelled,
    remainingDistanceMeters: TOTAL - travelled, remainingDurationSeconds: (TOTAL - travelled) / 10,
    routeRevision: 1, ...extra,
  });
  return {
    controller, source, spoken, retargets, arrivalMessages, nav,
    snap: () => controller.getSnapshot(),
    advance: (ms: number) => { now += ms; },
    newSession: () => { session += 1; },
    stops: () => stopped,
    failRetarget: () => { retargetOk = false; },
  };
}

describe('trip assistant: driving to the destination', () => {
  it('is visibly on while far away, warms up data, and does not search yet', () => {
    const t = setup();
    t.nav('starting');
    t.nav('navigating', 0);
    expect(t.snap()).toMatchObject({ status: 'waiting', destinationLabel: 'Calle Larios 5', searchStartsInMeters: 4_000 });
    expect(t.source.prepared).toEqual([DESTINATION]);
    expect(t.source.calls).toHaveLength(0);
    expect(t.arrivalMessages.at(-1)).toMatch(/destination/);
  });

  it('searches automatically near the destination and explains a verified recommendation', async () => {
    const t = setup();
    t.source.free = [candidate('a', 5_900, 60), unverified('u', 5_950, 20)];
    t.nav('navigating', 0);
    t.nav('navigating', 4_200); // 1.8 km left
    expect(t.snap().status).toBe('searching');
    await flush();
    const snap = t.snap();
    expect(snap.status).toBe('ready');
    expect(snap.recommendation?.candidate.id).toBe('a');
    expect(snap.tier).toBe('verified_free');
    expect(snap.why[0]).toMatch(/confirmed/);
    expect(snap.why[1]).toMatch(/min drive .* walk to Calle Larios 5/);
    expect(snap.why).toContain('Maximum stay 2 h.');
    // Strict mode: the unverified option is not offered when a verified one exists.
    expect(snap.alternatives).toBe(0);
    expect(t.spoken.map((s) => s.split('|')[0])).toEqual(['trip:search', 'trip:rec:a']);
    // Driving on does not re-query on every GPS update.
    for (let m = 4_210; m <= 4_300; m += 10) t.nav('navigating', m);
    expect(t.source.calls).toHaveLength(1);
  });

  it('strict mode with only unverified data: offers it as a clearly-labelled fallback', async () => {
    const t = setup();
    t.source.free = [unverified('u', 5_950, 20)];
    t.nav('navigating', 4_500);
    await flush();
    expect(t.snap()).toMatchObject({ status: 'ready', tier: 'unverified_free' });
    expect(t.snap().why[0]).toMatch(/No verified free parking found .* OpenStreetMap only/);
    expect(t.spoken.at(-1)).toMatch(/Possibly free parking.*check the signs/);
  });

  it('no free parking known: offers the closest PAID parking, saying so', async () => {
    const t = setup();
    t.source.paidOptions = [paid('g', 5_980, 80)];
    t.nav('navigating', 4_500);
    await flush();
    expect(t.source.calls.map((q) => q.filter.filter)).toEqual(['free', 'paid']);
    expect(t.snap()).toMatchObject({ status: 'ready', tier: 'paid_fallback' });
    expect(t.snap().why[0]).toMatch(/No free parking found/);
    expect(t.spoken.at(-1)).toMatch(/closest paid parking/);
  });

  it('nothing at all: honest "none" state, and "search again" works', async () => {
    const t = setup();
    t.source.next = async () => result([], 'OpenStreetMap servers did not answer, so only parkings already loaded on this phone were checked.');
    t.nav('navigating', 4_500);
    await flush();
    expect(t.snap()).toMatchObject({ status: 'none' });
    expect(t.snap().notice).toMatch(/did not answer/);
    t.source.next = null;
    t.source.free = [candidate('a', 5_900, 60)];
    t.controller.searchNow();
    await flush();
    expect(t.snap().status).toBe('ready');
  });

  it('an API error is shown and retried later — never hammered', async () => {
    const t = setup();
    t.source.next = async () => { throw new ApiError('network', 'Cannot reach the FreePark server. Check your connection.'); };
    t.nav('navigating', 4_500);
    await flush();
    expect(t.snap()).toMatchObject({ status: 'none', error: 'Cannot reach the FreePark server. Check your connection.' });
    t.nav('navigating', 4_550);
    expect(t.source.calls).toHaveLength(1);
    t.advance(TRIP_PARKING_CONFIG.retryAfterEmptyMs);
    t.nav('navigating', 4_600);
    expect(t.source.calls).toHaveLength(2);
  });

  it('a hung search times out and is reported', async () => {
    jest.useFakeTimers();
    try {
      const t = setup();
      t.source.next = () => new Promise(() => undefined);
      t.nav('navigating', 4_500);
      jest.advanceTimersByTime(TRIP_PARKING_CONFIG.queryTimeoutMs + 1);
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
      expect(t.snap()).toMatchObject({ status: 'none', error: 'Parking search timed out.' });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('trip assistant: actions', () => {
  async function withRecommendation(free = [candidate('a', 5_900, 60), candidate('b', 5_800, 40)]) {
    const t = setup();
    t.source.free = free;
    t.nav('navigating', 4_500);
    await flush();
    return t;
  }

  it('"Drive to this parking" re-routes the running trip to its entrance', async () => {
    const t = await withRecommendation();
    const target = t.snap().recommendation!.candidate.target;
    await t.controller.goToRecommended();
    expect(t.retargets).toEqual([target]);
    expect(t.snap()).toMatchObject({ status: 'to_parking', targetParking: { id: 'a' }, destinationLabel: 'Calle Larios 5' });
    expect(t.arrivalMessages.at(-1)).toMatch(/arrived at the parking/);
  });

  it('a failed re-route keeps the original destination and does not exclude the parking', async () => {
    const t = await withRecommendation();
    t.failRetarget();
    await t.controller.goToRecommended();
    expect(t.snap().status).toBe('ready');
    expect(t.snap().recommendation?.candidate.id).toBe('a');
    expect(t.snap().error).toMatch(/Could not build a route/);
  });

  it('"Next parking" while heading there: excludes it and drives to the next one', async () => {
    const t = await withRecommendation();
    await t.controller.goToRecommended();
    await t.controller.nextParking();
    expect(t.snap()).toMatchObject({ status: 'to_parking', targetParking: { id: 'b' } });
    expect(t.retargets.map((p) => p.latitude)).toEqual([north(5_900, 60).latitude, north(5_800, 40).latitude]);
    expect(t.spoken.at(-1)).toMatch(/Next parking/);
  });

  it('"Next parking" with nothing left returns to the destination', async () => {
    const t = await withRecommendation([candidate('a', 5_900, 60)]);
    await t.controller.goToRecommended();
    await t.controller.nextParking();
    expect(t.retargets.at(-1)).toEqual(DESTINATION);
    expect(t.snap().targetParking).toBeNull();
    expect(t.snap().notice).toMatch(/No other suitable parking/);
  });

  it('"Back to destination" keeps the parking as an option and does not re-announce it', async () => {
    const t = await withRecommendation();
    await t.controller.goToRecommended();
    const spokenBefore = t.spoken.length;
    await t.controller.backToDestination();
    expect(t.retargets.at(-1)).toEqual(DESTINATION);
    expect(t.snap()).toMatchObject({ status: 'ready', recommendation: { candidate: { id: 'a' } } });
    expect(t.spoken.slice(spokenBefore).map((s) => s.split('|')[0])).toEqual(['trip:back']);
  });

  it('"Next" on a recommendation shows the next one without re-routing', async () => {
    const t = await withRecommendation();
    await t.controller.nextParking();
    expect(t.retargets).toEqual([]);
    expect(t.snap().recommendation?.candidate.id).toBe('b');
  });
});

describe('trip assistant: arrival and end', () => {
  it('arrived at the parking → "End trip" or, if full, the next parking (same trip)', async () => {
    const t = setup();
    t.source.free = [candidate('a', 5_900, 60), candidate('b', 5_800, 40)];
    t.nav('navigating', 4_500);
    await flush();
    await t.controller.goToRecommended();
    t.nav('arrived');
    expect(t.snap()).toMatchObject({ status: 'arrived_parking', targetParking: { id: 'a' } });

    // Full → next parking: the finished session restarts, the trip continues.
    await t.controller.nextParking();
    expect(t.snap().targetParking?.id).toBe('b');
    t.newSession();
    t.nav('starting');
    t.nav('navigating', 0, { remainingDistanceMeters: 300, remainingDurationSeconds: 40 });
    expect(t.snap()).toMatchObject({ status: 'to_parking', targetParking: { id: 'b' }, destinationLabel: 'Calle Larios 5' });

    t.nav('arrived');
    t.controller.endTrip();
    expect(t.stops()).toBe(1);
    expect(t.snap().status).toBe('off');
  });

  it('arrived at the destination without a parking → searches right there', async () => {
    const t = setup();
    t.nav('navigating', 5_990); // short trip: first search starts at once
    await flush();
    expect(t.source.calls).toHaveLength(2); // free + paid fallback, both empty
    t.source.free = [candidate('near', 5_990, 120)];
    t.nav('arrived');
    expect(t.snap().status).toBe('arrived_destination');
    await flush();
    expect(t.source.calls.length).toBeGreaterThan(2);
    expect(t.snap().recommendation?.candidate.id).toBe('near');
    await t.controller.goToRecommended();
    expect(t.retargets).toHaveLength(1);
    t.newSession();
    t.nav('navigating', 0, { remainingDistanceMeters: 150, remainingDurationSeconds: 30 });
    expect(t.snap().status).toBe('to_parking');
  });

  it('the user ending navigation from the trip bar ends the trip', () => {
    const t = setup();
    t.nav('navigating', 100);
    t.nav('idle');
    expect(t.snap().status).toBe('off');
  });
});

describe('trip assistant: misc', () => {
  it('a trip to a map-selected parking starts as "heading to parking" and never recommends itself', async () => {
    const t = setup({ position: north(5_950, 30), label: 'Parking Muelle', kind: 'parking', parkingId: 'self' });
    t.source.free = [candidate('self', 5_950, 30), candidate('alt', 5_850, 50)];
    t.nav('navigating', 4_500);
    expect(t.snap()).toMatchObject({ status: 'to_parking', targetParking: { name: 'Parking Muelle' } });
    await flush();
    expect(t.snap().recommendation?.candidate.id).not.toBe('self');
    // Full → the alternative, silently prepared.
    await t.controller.nextParking();
    expect(t.snap().targetParking?.id).toBe('alt');
    expect(t.spoken.some((s) => s.startsWith('trip:rec:'))).toBe(false);
  });

  it('stopping navigation cancels an in-flight search silently', async () => {
    const t = setup();
    let resolve: (value: CandidateResult) => void = () => undefined;
    t.source.next = () => new Promise((r) => { resolve = r; });
    t.nav('navigating', 4_500);
    t.nav('idle');
    resolve(result([candidate('late', 5_900, 50)]));
    await flush();
    expect(t.snap().status).toBe('off');
    expect(t.spoken.some((s) => s.includes('late'))).toBe(false);
  });

  it('voice can be off without stopping suggestions', async () => {
    const t = setup();
    t.controller.setSettings({ filter: { filter: 'free', includeUnverifiedFree: false }, minStayMinutes: 60, voiceEnabled: false });
    t.source.free = [candidate('a', 5_900, 60)];
    t.nav('navigating', 4_500);
    await flush();
    expect(t.snap().status).toBe('ready');
    expect(t.spoken).toEqual([]);
  });

  it('GPS ticks that change nothing visible do not notify subscribers', async () => {
    const t = setup();
    t.source.free = [candidate('a', 5_900, 60)];
    t.nav('navigating', 4_500);
    await flush();
    let notifications = 0;
    t.controller.subscribe(() => { notifications += 1; });
    for (let m = 4_505; m <= 4_530; m += 5) t.nav('navigating', m);
    expect(notifications).toBe(0);
  });

  it('a retry to the same place keeps the destination label', () => {
    const t = setup();
    t.nav('navigating', 0);
    t.nav('error');
    t.newSession();
    t.nav('starting');
    t.nav('navigating', 0);
    expect(t.snap().destinationLabel).toBe('Calle Larios 5');
  });
});

describe('trip assistant: picking any parking during the trip', () => {
  it('a parking tapped on the map becomes the target; the trip goes on', async () => {
    const t = setup();
    t.source.free = [candidate('a', 5_900, 60), candidate('b', 5_800, 40), candidate('c', 5_700, 30)];
    t.nav('navigating', 4_500);
    await flush();
    const mapPick = { id: 'map-1', name: 'Calle Larios', position: north(5_990, 10), target: north(5_990, 5), status: 'unknown' as const, verified: false, confidence: 0 };
    await t.controller.chooseParking(mapPick);
    expect(t.retargets.at(-1)).toEqual(mapPick.target);
    expect(t.snap()).toMatchObject({ status: 'to_parking', targetParking: { id: 'map-1', name: 'Calle Larios' } });
    expect(t.snap().targetWalkMeters).toBeLessThan(20);
    // "Next parking" from a hand-picked one goes to the best known option.
    await t.controller.nextParking();
    expect(t.snap().targetParking?.id).toBe('a');
  });

  it('the card offers one-tap options other than the recommendation / target', async () => {
    const t = setup();
    t.source.free = [candidate('a', 5_900, 60), candidate('b', 5_800, 40), candidate('c', 5_700, 30), candidate('d', 5_600, 20)];
    t.nav('navigating', 4_500);
    await flush();
    const ready = t.snap();
    expect(ready.options.map((o) => o.candidate.id)).not.toContain(ready.recommendation?.candidate.id);
    expect(ready.options.length).toBeLessThanOrEqual(3);

    await t.controller.goToRecommended();
    t.nav('arrived');
    const arrived = t.snap();
    expect(arrived.status).toBe('arrived_parking');
    expect(arrived.options.map((o) => o.candidate.id)).not.toContain('a');
    const pick = arrived.options[0].candidate;
    await t.controller.chooseParking(pick);
    expect(t.snap().targetParking?.id).toBe(pick.id);
  });
});

describe('trip assistant: where the driver is going', () => {
  it('exposes the final destination so a tapped parking can show its walk to it', async () => {
    const t = setup();
    t.nav('navigating', 4_500);
    await flush();
    expect(t.snap().destinationPosition).toEqual(DESTINATION);
    await t.controller.chooseParking({ id: 'p', name: 'P', position: north(5_900), target: north(5_900), status: 'unknown', verified: false, confidence: 0 });
    expect(t.snap().destinationPosition).toEqual(DESTINATION);
  });
});

describe('suggestions switched off (the app default)', () => {
  const place: TripPlan = { position: DESTINATION, label: 'Calle Larios 5', kind: 'place' };

  it('the app ships with suggestions off', () => {
    expect(TRIP_PARKING_CONFIG.suggestionsEnabled).toBe(false);
  });

  it('never searches, recommends or speaks — on the way or on arrival', async () => {
    const t = setup(place, false);
    t.source.free = [candidate('a', 5_900, 60)];
    t.nav('starting');
    for (const travelled of [0, 4_200, 5_000, 5_900]) {
      t.nav('navigating', travelled);
      t.advance(10_000);
      await flush();
      expect(t.snap()).toMatchObject({
        suggestions: false, status: 'driving', recommendation: null, options: [], searchStartsInMeters: null, error: null,
      });
    }
    t.controller.searchNow();
    t.nav('arrived');
    await flush();
    expect(t.snap()).toMatchObject({ status: 'arrived_destination', recommendation: null, options: [] });
    expect(t.source.calls).toHaveLength(0);
    expect(t.spoken).toEqual([]);
    // The map around the destination is still warmed up for "P Parking".
    expect(t.source.prepared).toEqual([DESTINATION]);
  });

  it('a parking tapped by the driver still becomes the target, and the trip can go back', async () => {
    const t = setup(place, false);
    t.nav('navigating', 1_000);
    const pick = candidate('tapped', 5_800, 40);
    await t.controller.chooseParking(pick);
    expect(t.retargets.at(-1)).toEqual(pick.target);
    expect(t.snap()).toMatchObject({ status: 'to_parking', targetParking: { id: 'tapped' }, destinationIsParking: false });
    await t.controller.backToDestination();
    expect(t.retargets.at(-1)).toEqual(DESTINATION);
    expect(t.snap().status).toBe('driving');
  });

  it('a failed re-route is reported and then clears itself', async () => {
    const t = setup(place, false);
    t.nav('navigating', 1_000);
    t.failRetarget();
    await t.controller.chooseParking(candidate('tapped', 5_800, 40));
    expect(t.snap()).toMatchObject({ status: 'driving', error: 'Could not build a route to that parking.' });
    t.advance(TRIP_PARKING_CONFIG.routeErrorVisibleMs - 1);
    t.nav('navigating', 1_050);
    expect(t.snap().error).not.toBeNull();
    t.advance(1);
    t.nav('navigating', 1_100);
    expect(t.snap().error).toBeNull();
  });
});
