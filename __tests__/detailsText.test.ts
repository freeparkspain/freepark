import { formatStayLength } from '../utils/formatStay';
import { ageWithDate, dueWithDate, isoDay, statusChangeText, statusLabel } from '../utils/parkingDetailsText';
import { bboxAround, haversineDistance } from '../utils/geo';
import { TONE_EXPLANATIONS, TONE_ORDER, TONE_STYLES } from '../constants/feeTheme';

const NOW = Date.parse('2026-12-05T12:00:00Z');

describe('stay length', () => {
  it('reads like the filter chips', () => {
    expect(formatStayLength(15)).toBe('15 min');
    expect(formatStayLength(60)).toBe('1 h');
    expect(formatStayLength(240)).toBe('4 h');
    expect(formatStayLength(90)).toBe('1 h 30 min');
  });
});

describe('details screen dates', () => {
  it('past dates: relative age first, then the day', () => {
    expect(ageWithDate('2026-12-02T08:00:00Z', NOW)).toBe('3 days ago (2 Dec 2026)');
    expect(ageWithDate(null, NOW)).toBeNull();
    expect(ageWithDate('not a date', NOW)).toBeNull();
    expect(isoDay('2026-12-02T08:00:00Z')).toBe('2026-12-02');
  });

  it('due dates count forward, and say when they are overdue', () => {
    expect(dueWithDate('2026-12-17T12:00:00Z', NOW)).toBe('in 12 days (17 Dec 2026)');
    expect(dueWithDate('2026-12-06T13:00:00Z', NOW)).toBe('tomorrow (6 Dec 2026)');
    expect(dueWithDate('2026-12-05T18:00:00Z', NOW)).toBe('today (5 Dec 2026)');
    expect(dueWithDate('2026-11-30T12:00:00Z', NOW)).toBe('overdue since 30 Nov 2026');
    expect(dueWithDate(null, NOW)).toBeNull();
  });

  it('counts calendar days, consistent with the date shown', () => {
    // 13 h ahead but on the next calendar day.
    expect(dueWithDate('2026-12-06T01:00:00Z', NOW)).toBe('tomorrow (6 Dec 2026)');
    // 37 h ahead: two calendar days away.
    expect(dueWithDate('2026-12-07T01:00:00Z', NOW)).toBe('in 2 days (7 Dec 2026)');
    // Earlier today: already past.
    expect(dueWithDate('2026-12-05T08:00:00Z', NOW)).toBe('overdue since 5 Dec 2026');
  });
});

describe('status history wording', () => {
  it('uses the badge names of the map', () => {
    expect(statusChangeText('likely_free', 'confirmed_free')).toBe('Free · unverified → Free · verified');
    expect(statusChangeText(null, 'paid')).toBe('First recorded: Paid');
    expect(statusLabel('unknown')).toBe(TONE_STYLES.unknown.label);
    // A status this app version does not know is shown as is, never as "free".
    expect(statusLabel('closed_forever')).toBe('closed_forever');
  });
});

describe('colour explanations', () => {
  it('every tone is explained; unknown and disputed say they are not free', () => {
    expect([...TONE_ORDER].sort()).toEqual(Object.keys(TONE_STYLES).sort());
    expect(TONE_EXPLANATIONS.unknown.caution).toBe('Unknown does not mean free.');
    expect(TONE_EXPLANATIONS.review.caution).toContain('Check the signs');
    expect(TONE_EXPLANATIONS.likely.text).toContain('Check the signs');
    for (const tone of TONE_ORDER) {
      const { text, caution } = TONE_EXPLANATIONS[tone];
      // Never a real-time occupancy claim.
      expect(`${text} ${caution ?? ''}`).not.toMatch(/available|space free|free spot/i);
    }
  });
});

describe('bboxAround', () => {
  it('reaches the radius on every side', () => {
    const center = { latitude: 36.72, longitude: -4.42 };
    const box = bboxAround(center, 300);
    expect(haversineDistance(center, { latitude: box.north, longitude: center.longitude })).toBeCloseTo(300, -1);
    expect(haversineDistance(center, { latitude: center.latitude, longitude: box.east })).toBeCloseTo(300, -1);
    expect(box.south).toBeLessThan(center.latitude);
    expect(box.west).toBeLessThan(center.longitude);
  });
});
