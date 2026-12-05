import { classifyOsmTags } from '../shared/parking/osmClassifier';
import { Observation, SourceClaim } from '../shared/parking/model';
import { resolveFeeStatus } from '../shared/parking/resolver';

const NOW = Date.parse('2026-10-12T10:00:00Z');
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

function claimOf(tags: Record<string, string>): SourceClaim {
  return classifyOsmTags(tags, NOW);
}

function osm(tags: Record<string, string>, overrides: Partial<Observation> = {}): Observation {
  const classified = classifyOsmTags(tags, NOW);
  return {
    sourceId: 'osm',
    sourceKind: 'osm',
    sourceName: 'OpenStreetMap',
    externalId: 'w1',
    url: 'https://www.openstreetmap.org/way/1',
    license: 'ODbL-1.0',
    attribution: '© OpenStreetMap contributors',
    reliability: 0.6,
    data: classified,
    observedAt: daysAgo(400),
    fetchedAt: daysAgo(1),
    surveyedAt: classified.surveyedAt,
    active: true,
    refreshTtlDays: 14,
    confirmTtlDays: 730,
    ...overrides,
  };
}

function official(data: Partial<SourceClaim>, overrides: Partial<Observation> = {}): Observation {
  return {
    sourceId: 'malaga-rotacion',
    sourceKind: 'official',
    sourceName: 'Ayuntamiento de Málaga',
    externalId: '4',
    url: 'https://datosabiertos.malaga.eu/dataset/aparcamientos-en-rotacion',
    license: 'CC BY-SA 4.0',
    attribution: 'Ayuntamiento de Málaga',
    reliability: 0.9,
    data: { ...claimOf({}), ...data },
    observedAt: daysAgo(30),
    fetchedAt: daysAgo(1),
    surveyedAt: null,
    active: true,
    refreshTtlDays: 30,
    confirmTtlDays: 730,
    ...overrides,
  };
}

function report(claim: 'free' | 'paid', reporterKey: string, overrides: Partial<Observation> = {}): Observation {
  const base = claimOf(claim === 'free' ? { fee: 'no' } : { fee: 'yes' });
  return {
    sourceId: 'user-reports',
    sourceKind: 'user_report',
    sourceName: 'FreePark users',
    externalId: `report-${reporterKey}`,
    url: null,
    license: null,
    attribution: null,
    reliability: 0.65,
    data: { ...base, evidence: [`User reported: ${claim}`] },
    observedAt: daysAgo(3),
    fetchedAt: daysAgo(3),
    surveyedAt: daysAgo(3),
    active: true,
    refreshTtlDays: 180,
    confirmTtlDays: 180,
    reporterKey,
    ...overrides,
  };
}

const resolve = (observations: Observation[], pending = [] as Parameters<typeof resolveFeeStatus>[1]) =>
  resolveFeeStatus(observations, pending, { nowMs: NOW });

describe('single source', () => {
  it('no sources → unknown', () => {
    const info = resolve([]);
    expect(info.status).toBe('unknown');
    expect(info.confidence).toBe(0);
  });

  it('OSM without a fee tag → unknown, not free', () => {
    expect(resolve([osm({ amenity: 'parking' })]).status).toBe('unknown');
  });

  it('OSM fee=no without a survey date → likely_free, unverified', () => {
    const info = resolve([osm({ fee: 'no' })]);
    expect(info.status).toBe('likely_free');
    expect(info.verified).toBe(false);
    expect(info.confidence).toBeLessThanOrEqual(0.6);
    expect(info.reasons.join(' ')).toMatch(/not independently verified/);
  });

  it('OSM fee=no with a recent check_date → confirmed_free', () => {
    const info = resolve([osm({ fee: 'no', check_date: '2025-06-01' })]);
    expect(info.status).toBe('confirmed_free');
    expect(info.verified).toBe(true);
    expect(info.lastVerifiedAt).toBe('2025-06-01T00:00:00.000Z');
  });

  it('OSM fee=no with an old check_date stays likely_free', () => {
    expect(resolve([osm({ fee: 'no', check_date: '2019-06-01' })]).status).toBe('likely_free');
  });

  it('fee=no with a max stay → conditional (free with a time limit)', () => {
    const info = resolve([osm({ fee: 'no', maxstay: '2 hours' })]);
    expect(info.status).toBe('conditional');
    expect(info.maxStay?.minutes).toBe(120);
  });

  it('fee:conditional → conditional with the effective rule', () => {
    const info = resolve([osm({ fee: 'yes', 'fee:conditional': 'no @ (Mo-Fr 20:00-09:00)' })]);
    expect(info.status).toBe('conditional');
    expect(info.feeRule?.overrides).toHaveLength(1);
  });
});

describe('freshness', () => {
  it('a record not refreshed within its TTL is stale and never verified', () => {
    const info = resolve([osm({ fee: 'no', check_date: '2026-01-01' }, { fetchedAt: daysAgo(40) })]);
    expect(info.stale).toBe(true);
    expect(info.verified).toBe(false);
    expect(info.status).toBe('likely_free');
    expect(info.reasons[0]).toMatch(/not been refreshed/);
  });

  it('validUntil is the earliest refresh/confirmation deadline', () => {
    const info = resolve([osm({ fee: 'no', check_date: '2025-06-01' }, { fetchedAt: daysAgo(1) })]);
    expect(info.validUntil).toBe(new Date(NOW - 86_400_000 + 14 * 86_400_000).toISOString());
  });

  it('inactive (deleted at source) records do not decide', () => {
    const info = resolve([osm({ fee: 'no' }, { active: false })]);
    expect(info.status).toBe('unknown');
  });
});

describe('conflicts between sources', () => {
  it('OSM free vs official paid → needs_review, both listed', () => {
    const info = resolve([osm({ fee: 'no' }), official(claimOf({ fee: 'yes' }))]);
    expect(info.status).toBe('needs_review');
    expect(info.verified).toBe(false);
    expect(info.confidence).toBeLessThanOrEqual(0.2);
    expect(info.conflicts).toEqual(expect.arrayContaining([
      'OpenStreetMap: free',
      'Ayuntamiento de Málaga: paid',
    ]));
  });

  it('free vs sometimes-paid is also a conflict', () => {
    const info = resolve([
      osm({ fee: 'no' }),
      official(claimOf({ fee: 'yes', 'fee:conditional': 'no @ (Su)' })),
    ]);
    expect(info.status).toBe('needs_review');
  });

  it('paid + sometimes-paid is consistent → conditional with lower confidence', () => {
    const consistent = resolve([osm({ fee: 'yes', 'fee:conditional': 'no @ (Su)' })]);
    const withPaid = resolve([
      osm({ fee: 'yes', 'fee:conditional': 'no @ (Su)' }),
      official(claimOf({ fee: 'yes' })),
    ]);
    expect(withPaid.status).toBe('conditional');
    expect(withPaid.confidence).toBeLessThan(consistent.confidence + 0.0001);
  });

  it('agreeing sources raise confidence', () => {
    const single = resolve([official(claimOf({ fee: 'yes' }))]);
    const both = resolve([official(claimOf({ fee: 'yes' })), osm({ fee: 'yes' })]);
    expect(both.status).toBe('paid');
    expect(both.confidence).toBeGreaterThan(single.confidence);
  });

  it('restriction differences are not fee conflicts', () => {
    const info = resolve([osm({ fee: 'no', maxstay: '2 hours' }), official(claimOf({ fee: 'no' }))]);
    expect(info.status).toBe('conditional');
    expect(info.verified).toBe(true);
  });
});

describe('moderation and user reports', () => {
  it('one approved report cannot override a confirmed status', () => {
    const info = resolve([official(claimOf({ fee: 'yes' })), report('free', 'a')]);
    expect(info.status).toBe('needs_review');
  });

  it('a single approved report does not confirm a claim on its own', () => {
    const info = resolve([report('free', 'a')]);
    expect(info.status).toBe('likely_free');
    expect(info.verified).toBe(false);
  });

  it('two independent approved reports confirm a claim', () => {
    const info = resolve([report('free', 'a'), report('free', 'b')]);
    expect(info.status).toBe('confirmed_free');
    expect(info.verified).toBe(true);
  });

  it('the same reporter twice still counts once', () => {
    expect(resolve([report('free', 'a'), report('free', 'a')]).verified).toBe(false);
  });

  it('a moderator decision settles an older conflict', () => {
    const decision: Observation = {
      ...official(claimOf({ fee: 'no' })),
      sourceId: 'moderation',
      sourceKind: 'moderator',
      sourceName: 'FreePark moderation',
      externalId: 'decision-1',
      reliability: 0.95,
      observedAt: daysAgo(2),
      fetchedAt: daysAgo(2),
      refreshTtlDays: 365,
      confirmTtlDays: 365,
    };
    const info = resolve([
      osm({ fee: 'no' }, { observedAt: daysAgo(300) }),
      official(claimOf({ fee: 'yes' }), { observedAt: daysAgo(30) }),
      decision,
    ]);
    expect(info.status).toBe('confirmed_free');
  });

  it('a source changing after the decision reopens the dispute', () => {
    const decision: Observation = {
      ...official(claimOf({ fee: 'no' })),
      sourceId: 'moderation',
      sourceKind: 'moderator',
      sourceName: 'FreePark moderation',
      externalId: 'decision-1',
      observedAt: daysAgo(10),
      fetchedAt: daysAgo(10),
      refreshTtlDays: 365,
    };
    const info = resolve([official(claimOf({ fee: 'yes' }), { observedAt: daysAgo(1) }), decision]);
    expect(info.status).toBe('needs_review');
  });

  it('several pending disputes flag the record without changing the underlying claim', () => {
    const info = resolve([osm({ fee: 'no', check_date: '2026-01-01' })], [{ claim: 'paid', distinctReporters: 3 }]);
    expect(info.status).toBe('needs_review');
    expect(info.conflicts[0]).toMatch(/3 recent user reports/);
    const below = resolve([osm({ fee: 'no', check_date: '2026-01-01' })], [{ claim: 'paid', distinctReporters: 2 }]);
    expect(below.status).toBe('confirmed_free');
  });
});
