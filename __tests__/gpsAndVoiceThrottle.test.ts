import { classifyGps, shouldRestartWatchOnResume } from '../navigation/gpsHealth';
import { AnnouncementThrottle } from '../navigation/announcementThrottle';
import { GPS_HEALTH_CONFIG } from '../constants/tripParking';

describe('GPS health', () => {
  const t = GPS_HEALTH_CONFIG;
  it('ok with a recent, accurate fix', () => {
    expect(classifyGps(1_000, 8, 3_000, t)).toBe('ok');
  });
  it('weak when accuracy is poor', () => {
    expect(classifyGps(1_000, 120, 3_000, t)).toBe('weak');
  });
  it('lost when no fix arrived for too long (regardless of the last accuracy)', () => {
    expect(classifyGps(1_000, 5, 1_000 + t.lostAfterMs + 1, t)).toBe('lost');
    expect(classifyGps(null, null, 0, t)).toBe('lost');
  });
  it('restarts the watcher after resume only when fixes stopped', () => {
    expect(shouldRestartWatchOnResume(10_000, 12_000, t.resumeGraceMs)).toBe(false);
    expect(shouldRestartWatchOnResume(10_000, 10_000 + t.resumeGraceMs + 1, t.resumeGraceMs)).toBe(true);
    expect(shouldRestartWatchOnResume(null, 0, t.resumeGraceMs)).toBe(true);
  });
});

describe('announcement throttle', () => {
  it('never repeats the same phrase within the cooldown', () => {
    const throttle = new AnnouncementThrottle();
    expect(throttle.allow('gps-lost', 0, { cooldownMs: 60_000 })).toBe(true);
    expect(throttle.allow('gps-lost', 30_000, { cooldownMs: 60_000 })).toBe(false);
    expect(throttle.allow('gps-lost', 61_000, { cooldownMs: 60_000 })).toBe(true);
  });

  it('spaces out different announcements of the same category', () => {
    const throttle = new AnnouncementThrottle();
    const opts = { cooldownMs: 600_000, category: 'parking', categoryGapMs: 15_000 };
    expect(throttle.allow('parking:a', 0, opts)).toBe(true);
    expect(throttle.allow('parking:b', 5_000, opts)).toBe(false);
    expect(throttle.allow('parking:b', 16_000, opts)).toBe(true);
    expect(throttle.allow('parking:a', 20_000, opts)).toBe(false);
  });

  it('reset clears history (new trip)', () => {
    const throttle = new AnnouncementThrottle();
    throttle.allow('x', 0, { cooldownMs: 60_000 });
    throttle.reset();
    expect(throttle.allow('x', 1, { cooldownMs: 60_000 })).toBe(true);
  });
});
