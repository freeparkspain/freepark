import { classifyOsmTags } from '../shared/parking/osmClassifier';
import { normaliseStreetParkingTags } from '../shared/osm/elements';

const NOW = Date.parse('2026-10-12T10:00:00Z');
const classify = (tags: Record<string, string>) => classifyOsmTags(tags, NOW);

describe('OSM fee classification — explicit values', () => {
  it('fee=yes is a paid claim', () => {
    const result = classify({ amenity: 'parking', fee: 'yes' });
    expect(result.claim).toBe('paid');
    expect(result.feeRule).toEqual({ base: 'paid', overrides: [], unresolvedVariation: false });
    expect(result.evidence).toContain('OSM fee=yes');
  });

  it('fee=no is a free claim (a signal — confirmation is the resolver\'s job)', () => {
    const result = classify({ amenity: 'parking', fee: 'no' });
    expect(result.claim).toBe('free');
    expect(result.feeRule.base).toBe('free');
  });

  it('a missing fee tag is unknown — never free', () => {
    const result = classify({ amenity: 'parking', parking: 'surface' });
    expect(result.claim).toBe('unknown');
    expect(result.feeRule.base).toBe('unknown');
    expect(result.evidence).toEqual(['OSM has no fee information for this parking']);
  });

  it('fee=interval is conditional with an unresolved schedule', () => {
    const result = classify({ amenity: 'parking', fee: 'interval' });
    expect(result.claim).toBe('conditional');
    expect(result.feeRule.unresolvedVariation).toBe(true);
  });

  it('fee=unknown and unrecognised values stay unknown', () => {
    expect(classify({ fee: 'unknown' }).claim).toBe('unknown');
    const odd = classify({ fee: 'ask the attendant' });
    expect(odd.claim).toBe('unknown');
    expect(odd.evidence[0]).toMatch(/unrecognised/);
  });

  it('fee=donation counts as free with a note', () => {
    const result = classify({ fee: 'donation' });
    expect(result.claim).toBe('free');
    expect(result.evidence[0]).toMatch(/donation/);
  });

  it('fee given as opening hours means paid during those hours', () => {
    const result = classify({ fee: 'Mo-Fr 09:00-20:00' });
    expect(result.claim).toBe('conditional');
    expect(result.feeRule).toEqual({
      base: 'free',
      overrides: [{ claim: 'paid', schedule: 'Mo-Fr 09:00-20:00' }],
      unresolvedVariation: false,
    });
  });

  it('charge=* without fee implies paid', () => {
    const result = classify({ amenity: 'parking', charge: '1.50 EUR/hour' });
    expect(result.claim).toBe('paid');
    expect(result.priceText).toBe('1.50 EUR/hour');
  });
});

describe('OSM fee classification — conditional fees', () => {
  it('fee=yes with free nights is conditional', () => {
    const result = classify({ fee: 'yes', 'fee:conditional': 'no @ (Mo-Fr 20:00-09:00; Sa,Su)' });
    expect(result.claim).toBe('conditional');
    expect(result.feeRule.overrides).toEqual([{ claim: 'free', schedule: 'Mo-Fr 20:00-09:00; Sa,Su' }]);
    expect(result.feeRule.unresolvedVariation).toBe(false);
  });

  it('non-time conditions cannot be evaluated', () => {
    const result = classify({ fee: 'no', 'fee:conditional': 'yes @ (stay > 2 hours)' });
    expect(result.claim).toBe('conditional');
    expect(result.feeRule.unresolvedVariation).toBe(true);
  });

  it('a malformed conditional is unresolved, not silently ignored', () => {
    const result = classify({ fee: 'no', 'fee:conditional': 'yes (Mo-Fr' });
    expect(result.feeRule.unresolvedVariation).toBe(true);
    expect(result.claim).toBe('conditional');
  });
});

describe('OSM street parking schemes', () => {
  it('reads a side-consistent street fee after normalisation', () => {
    const tags = normaliseStreetParkingTags({
      highway: 'residential',
      'parking:both': 'lane',
      'parking:both:fee': 'no',
    });
    const result = classify(tags);
    expect(result.claim).toBe('free');
    expect(result.kind).toBe('street');
  });

  it('a street with a different fee on each side is unresolved', () => {
    const result = classify({
      highway: 'residential',
      'parking:left': 'lane',
      'parking:left:fee': 'yes',
      'parking:right': 'lane',
      'parking:right:fee': 'no',
    });
    expect(result.claim).toBe('conditional');
    expect(result.feeRule.unresolvedVariation).toBe(true);
  });

  it('old scheme ticket during a time interval and free otherwise', () => {
    const result = classify({
      highway: 'residential',
      'parking:lane:both': 'parallel',
      'parking:condition:both': 'ticket',
      'parking:condition:both:time_interval': 'Mo-Sa 09:00-14:00,17:00-20:00',
      'parking:condition:both:default': 'free',
    });
    expect(result.claim).toBe('conditional');
    expect(result.feeRule).toEqual({
      base: 'free',
      overrides: [{ claim: 'paid', schedule: 'Mo-Sa 09:00-14:00,17:00-20:00' }],
      unresolvedVariation: false,
    });
  });

  it('a parking disc is recorded as a restriction', () => {
    const result = classify({
      highway: 'residential',
      'parking:both': 'lane',
      'parking:both:fee': 'no',
      'parking:both:authentication:disc': 'yes',
      'parking:both:maxstay': '2 hours',
    });
    expect(result.requiresDisc).toBe(true);
    expect(result.maxStay).toEqual({ minutes: 120, conditional: [], unparsed: null });
  });

  it('no_parking restrictions on every side mean access=no', () => {
    const result = classify({
      highway: 'residential',
      'parking:both': 'no',
      'parking:both:restriction': 'no_stopping',
    });
    expect(result.access).toBe('no');
  });
});

describe('restrictions and metadata', () => {
  it('parses maxstay and maxstay:conditional', () => {
    const result = classify({ fee: 'no', maxstay: '90 minutes', 'maxstay:conditional': '2 hours @ (Sa,Su)' });
    expect(result.maxStay).toEqual({ minutes: 90, conditional: [{ minutes: 120, schedule: 'Sa,Su' }], unparsed: null });
  });

  it('keeps an unparseable maxstay visible as unparsed', () => {
    expect(classify({ maxstay: 'a while' }).maxStay?.unparsed).toBe('a while');
  });

  it('access keys: motor_vehicle beats access', () => {
    expect(classify({ access: 'yes', motor_vehicle: 'customers' }).access).toBe('customers');
    expect(classify({ access: 'private' }).access).toBe('private');
    expect(classify({}).access).toBe('unknown');
  });

  it('survey dates: valid, not in the future', () => {
    expect(classify({ 'check_date:fee': '2025-05-02', check_date: '2020-01-01' }).surveyedAt).toBe('2025-05-02');
    expect(classify({ check_date: '2031-01-01' }).surveyedAt).toBeNull();
    expect(classify({ check_date: 'last summer' }).surveyedAt).toBeNull();
    expect(classify({ 'survey:date': '2024-03' }).surveyedAt).toBe('2024-03-01');
  });

  it('kind, capacity, name and address', () => {
    const result = classify({
      parking: 'multi-storey', capacity: '450', name: 'Plaza de la Marina',
      'addr:street': 'Plaza de la Marina', 'addr:housenumber': '1',
    });
    expect(result.kind).toBe('multi_storey');
    expect(result.capacity).toBe(450);
    expect(result.name).toBe('Plaza de la Marina');
    expect(result.address).toBe('Plaza de la Marina 1');
    expect(classify({ capacity: 'many' }).capacity).toBeNull();
  });
});
