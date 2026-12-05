import * as fs from 'fs';
import * as path from 'path';
import { GpsHealthMonitor, GpsStatus } from '../navigation/gpsHealth';
import { GPS_HEALTH_CONFIG } from '../constants/tripParking';
import { LOCATION_WATCH_CONFIG } from '../constants/navigation';

const c = GPS_HEALTH_CONFIG;

/** Run the watchdog every checkIntervalMs from `from` to `to`, collecting statuses/speech. */
function tickRange(m: GpsHealthMonitor, from: number, to: number) {
  const statuses: GpsStatus[] = [];
  const spoken: string[] = [];
  const probes: number[] = [];
  const restarts: number[] = [];
  for (let now = from; now <= to; now += c.checkIntervalMs) {
    const maint = m.maintenance(now);
    if (maint.probe) probes.push(now);
    if (maint.restartWatch) restarts.push(now);
    const u = m.evaluate(now);
    statuses.push(u.status);
    if (u.speak) spoken.push(u.speak);
  }
  return { statuses, spoken, probes, restarts };
}

describe('location watcher configuration', () => {
  it('has no distance filter, so fixes keep coming while the car stands still', () => {
    expect(LOCATION_WATCH_CONFIG.distanceIntervalMeters).toBe(0);
    const src = fs.readFileSync(path.join(__dirname, '..', 'navigation', 'locationProvider.ts'), 'utf8');
    expect(src).toMatch(/distanceInterval:\s*LOCATION_WATCH_CONFIG\.distanceIntervalMeters/);
    expect(src).not.toMatch(/distanceInterval:\s*\d/);
  });
});

describe('GpsHealthMonitor — liveness', () => {
  it('a stationary car with ~1 Hz fixes never shows "lost"', () => {
    const m = new GpsHealthMonitor(c);
    m.start(0, 5);
    for (let now = 1_000; now <= 120_000; now += 1_000) {
      m.recordFix(now, 5, 'watch');
      expect(m.evaluate(now).status).toBe('ok');
    }
  });

  it('a silent watcher is probed; a fresh probe answer keeps the status ok', () => {
    const m = new GpsHealthMonitor(c);
    m.start(0, 5);
    const spoken: string[] = [];
    let probes = 0;
    for (let now = c.checkIntervalMs; now <= 60_000; now += c.checkIntervalMs) {
      if (m.maintenance(now).probe) {
        probes++;
        m.recordFix(now + 500, 6, 'probe'); // probe answers half a second later
      }
      const u = m.evaluate(now);
      expect(u.status).not.toBe('lost');
      if (u.speak) spoken.push(u.speak);
    }
    expect(probes).toBeGreaterThan(0);
    expect(spoken).toEqual([]);
  });

  it('first probe only after the watcher was silent for probeAfterSilenceMs', () => {
    const m = new GpsHealthMonitor(c);
    m.start(0, 5);
    expect(m.maintenance(c.probeAfterSilenceMs - 1).probe).toBe(false);
    expect(m.maintenance(c.probeAfterSilenceMs).probe).toBe(true);
    expect(m.maintenance(c.probeAfterSilenceMs + 1).probe).toBe(false); // rate-limited
    expect(m.maintenance(c.probeAfterSilenceMs + c.probeIntervalMs).probe).toBe(true);
  });

  it('a real loss (no watcher fix, no probe answer) shows "lost" and speaks once', () => {
    const m = new GpsHealthMonitor(c);
    m.start(0, 5);
    expect(m.evaluate(c.lostAfterMs).status).toBe('ok');
    const lost = m.evaluate(c.lostAfterMs + 1);
    expect(lost).toEqual({ status: 'lost', changed: true, speak: 'lost' });
    const again = m.evaluate(c.lostAfterMs + c.checkIntervalMs);
    expect(again).toEqual({ status: 'lost', changed: false, speak: null });
  });

  it('restores on the next fix and pairs "restored" with the spoken "lost"', () => {
    const m = new GpsHealthMonitor(c);
    m.start(0, 5);
    m.evaluate(c.lostAfterMs + 1);
    m.recordFix(30_000, 5, 'watch');
    expect(m.evaluate(30_000)).toEqual({ status: 'ok', changed: true, speak: 'restored' });
  });

  it('a flickering signal does not repeat "GPS signal lost" (nor "restored")', () => {
    const m = new GpsHealthMonitor(c);
    m.start(0, 5);
    const spoken: string[] = [];
    let now = 0;
    // Five loss/restore cycles inside the voice cooldown.
    for (let cycle = 0; cycle < 5; cycle++) {
      now += c.lostAfterMs + 1;
      const lost = m.evaluate(now);
      expect(lost.status).toBe('lost');
      if (lost.speak) spoken.push(lost.speak);
      now += 1_000;
      m.recordFix(now, 5, 'watch');
      const back = m.evaluate(now);
      if (back.speak) spoken.push(back.speak);
    }
    expect(now).toBeLessThan(c.lostVoiceCooldownMs);
    expect(spoken).toEqual(['lost', 'restored']);
  });

  it('speaks "lost" again after the cooldown', () => {
    const m = new GpsHealthMonitor(c);
    m.start(0, 5);
    expect(m.evaluate(c.lostAfterMs + 1).speak).toBe('lost');
    const later = c.lostAfterMs + 1 + c.lostVoiceCooldownMs;
    m.recordFix(later - c.lostAfterMs - 1, 5, 'watch');
    m.evaluate(later - c.lostAfterMs - 1);
    expect(m.evaluate(later).speak).toBe('lost');
  });

  it('restarts a silent watcher, and retries while it stays silent (even if probes answer)', () => {
    const m = new GpsHealthMonitor(c);
    m.start(0, 5);
    const { restarts, statuses } =
      tickRange(m, c.checkIntervalMs, 2 * c.restartWatchAfterSilenceMs + c.checkIntervalMs);
    expect(restarts[0]).toBeGreaterThanOrEqual(c.restartWatchAfterSilenceMs);
    expect(restarts.length).toBe(2);
    expect(statuses).toContain('lost'); // no probe answers in this run
  });

  it('a watcher fix ends the silence episode (no restart)', () => {
    const m = new GpsHealthMonitor(c);
    m.start(0, 5);
    for (let now = 1_000; now <= 3 * c.restartWatchAfterSilenceMs; now += 1_000) {
      m.recordFix(now, 5, 'watch');
      expect(m.maintenance(now)).toEqual({ probe: false, restartWatch: false });
    }
  });
});

describe('GpsHealthMonitor — "weak" hysteresis', () => {
  it('needs bad accuracy for weakEnterMs before showing "weak"', () => {
    const m = new GpsHealthMonitor(c);
    m.start(0, 5);
    let now = 0;
    for (; now < c.weakEnterMs; now += 1_000) {
      m.recordFix(now, c.weakAccuracyMeters + 20, 'watch');
      expect(m.evaluate(now).status).toBe('ok');
    }
    m.recordFix(now, c.weakAccuracyMeters + 20, 'watch');
    expect(m.evaluate(now).status).toBe('weak');
  });

  it('alternating good/bad fixes never flicker into "weak"', () => {
    const m = new GpsHealthMonitor(c);
    m.start(0, 5);
    for (let now = 1_000; now <= 60_000; now += 1_000) {
      const acc = now % 2_000 === 0 ? c.weakAccuracyMeters + 30 : c.weakRecoverAccuracyMeters - 10;
      m.recordFix(now, acc, 'watch');
      expect(m.evaluate(now).status).toBe('ok');
    }
  });

  it('stays "weak" in the hysteresis band and clears only after good accuracy for weakExitMs', () => {
    const m = new GpsHealthMonitor(c);
    m.start(0, 80);
    let now = 0;
    for (; now <= c.weakEnterMs; now += 1_000) m.recordFix(now, 80, 'watch');
    expect(m.evaluate(now).status).toBe('weak');
    // Between recover (35) and weak (50): still weak, however long.
    const band = (c.weakAccuracyMeters + c.weakRecoverAccuracyMeters) / 2;
    for (let i = 0; i < 20; i++, now += 1_000) {
      m.recordFix(now, band, 'watch');
      expect(m.evaluate(now).status).toBe('weak');
    }
    const goodFrom = now;
    for (; now - goodFrom < c.weakExitMs; now += 1_000) {
      m.recordFix(now, 10, 'watch');
      expect(m.evaluate(now).status).toBe('weak');
    }
    m.recordFix(now, 10, 'watch');
    expect(m.evaluate(now)).toEqual({ status: 'ok', changed: true, speak: null });
  });
});
