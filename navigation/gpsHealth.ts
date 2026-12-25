import { t } from '../i18n';

// ─── GPS health during navigation (pure) ──────────────────────────────────────

export type GpsStatus = 'ok' | 'weak' | 'lost';

export interface GpsHealthThresholds {
  lostAfterMs:        number;
  weakAccuracyMeters: number;
}

/**
 * @param lastFixReceivedAtMs when the app last RECEIVED a valid fix (device
 *   clock at receipt — not the fix's own timestamp, which may be skewed).
 */
export function classifyGps(
  lastFixReceivedAtMs: number | null,
  lastAccuracyMeters: number | null,
  nowMs: number,
  thresholds: GpsHealthThresholds,
): GpsStatus {
  if (lastFixReceivedAtMs === null || nowMs - lastFixReceivedAtMs > thresholds.lostAfterMs) return 'lost';
  if (lastAccuracyMeters !== null && lastAccuracyMeters > thresholds.weakAccuracyMeters) return 'weak';
  return 'ok';
}

/** Should the location watcher be restarted after the app returns to the foreground? */
export function shouldRestartWatchOnResume(
  lastFixReceivedAtMs: number | null,
  nowMs: number,
  graceMs: number,
): boolean {
  return lastFixReceivedAtMs === null || nowMs - lastFixReceivedAtMs > graceMs;
}

// ─── GpsHealthMonitor (pure, injected clock) ──────────────────────────────────
// The navigation watchdog's brain. Owns:
//   • liveness — "lost" only after `lostAfterMs` without ANY fix (watcher or a
//     one-shot liveness probe). A car standing at a red light keeps receiving
//     fixes (distanceInterval 0) and, if the OS still goes quiet, a probe
//     proves the GPS is alive — so a stationary car never shows "lost";
//   • "weak" with hysteresis — entered only after accuracy stayed worse than
//     `weakAccuracyMeters` for `weakEnterMs`, left only after it stayed at or
//     better than `weakRecoverAccuracyMeters` for `weakExitMs` (no flicker);
//   • voice pairing — "GPS signal lost" at most once per `lostVoiceCooldownMs`,
//     and "restored" only after a "lost" that was actually spoken;
//   • maintenance — when to probe, when to restart a silent watcher.

export type GpsFixSource = 'watch' | 'probe';

export interface GpsHealthMonitorConfig extends GpsHealthThresholds {
  weakRecoverAccuracyMeters:  number;
  weakEnterMs:                number;
  weakExitMs:                 number;
  probeAfterSilenceMs:        number;
  probeIntervalMs:            number;
  restartWatchAfterSilenceMs: number;
  lostVoiceCooldownMs:        number;
}

export interface GpsStatusUpdate {
  status:  GpsStatus;
  /** Status differs from the previous evaluation. */
  changed: boolean;
  /** Voice event to speak now (already de-duplicated), if any. */
  speak:   'lost' | 'restored' | null;
}

export interface GpsMaintenance {
  /** Ask the OS for one fix now (the watcher has been silent). */
  probe:        boolean;
  /** Re-subscribe the watcher (silent for too long). */
  restartWatch: boolean;
}

export class GpsHealthMonitor {
  private lastFixAt: number | null = null;
  private lastWatchFixAt: number | null = null;
  private lastRestartAt: number | null = null;
  private lastProbeAt: number | null = null;
  private weak = false;
  private badSince: number | null = null;
  private goodSince: number | null = null;
  private status: GpsStatus = 'ok';
  private lostSpoken = false;
  private lastLostSpokenAt: number | null = null;
  /** Until this time silence is not reported as "lost" (app just resumed). */
  private graceUntil: number | null = null;

  constructor(private readonly config: GpsHealthMonitorConfig) {}

  /** When the last valid fix (any source) was received, device clock. */
  get lastFixReceivedAtMs(): number | null {
    return this.lastFixAt;
  }

  get currentStatus(): GpsStatus {
    return this.status;
  }

  /**
   * New navigation session that starts from a fresh one-shot fix. The voice
   * cooldown deliberately survives sessions (no "lost" spam across restarts).
   */
  start(nowMs: number, accuracyMeters: number | null): void {
    this.lastFixAt = null;
    this.lastWatchFixAt = null;
    this.lastRestartAt = null;
    this.lastProbeAt = null;
    this.weak = false;
    this.badSince = null;
    this.goodSince = null;
    this.status = 'ok';
    this.lostSpoken = false;
    this.graceUntil = null;
    this.recordFix(nowMs, accuracyMeters, 'watch');
  }

  /**
   * Don't report silence as "lost" before `untilMs` — e.g. right after the app
   * returns from the background, where the watcher legitimately delivered
   * nothing and needs a moment (it is restarted if it stays silent).
   */
  grantGrace(untilMs: number): void {
    this.graceUntil = untilMs;
  }

  recordFix(nowMs: number, accuracyMeters: number | null, source: GpsFixSource): void {
    this.lastFixAt = nowMs;
    if (source === 'watch') this.lastWatchFixAt = nowMs;

    const c = this.config;
    if (accuracyMeters === null) return; // unknown accuracy: no evidence either way
    if (accuracyMeters > c.weakAccuracyMeters) {
      this.goodSince = null;
      if (this.badSince === null) this.badSince = nowMs;
    } else if (accuracyMeters <= c.weakRecoverAccuracyMeters) {
      this.badSince = null;
      if (this.goodSince === null) this.goodSince = nowMs;
    } else {
      // In the hysteresis band: neither enters nor leaves "weak".
      this.badSince = null;
      this.goodSince = null;
    }
  }

  /** Re-evaluate the status (call on every fix and on every watchdog tick). */
  evaluate(nowMs: number): GpsStatusUpdate {
    const c = this.config;
    if (!this.weak && this.badSince !== null && nowMs - this.badSince >= c.weakEnterMs) this.weak = true;
    if (this.weak && this.goodSince !== null && nowMs - this.goodSince >= c.weakExitMs) this.weak = false;

    const prev = this.status;
    const inGrace = this.graceUntil !== null && nowMs < this.graceUntil;
    const silent = this.lastFixAt === null || nowMs - this.lastFixAt > c.lostAfterMs;
    // In grace, silence changes nothing: keep showing what was shown.
    const next: GpsStatus = silent
      ? (inGrace ? prev : 'lost')
      : this.weak ? 'weak' : 'ok';
    this.status = next;

    let speak: GpsStatusUpdate['speak'] = null;
    if (next === 'lost' && prev !== 'lost') {
      const cooledDown = this.lastLostSpokenAt === null ||
        nowMs - this.lastLostSpokenAt >= c.lostVoiceCooldownMs;
      if (cooledDown) {
        speak = 'lost';
        this.lostSpoken = true;
        this.lastLostSpokenAt = nowMs;
      }
    } else if (prev === 'lost' && next !== 'lost' && this.lostSpoken) {
      speak = 'restored';
      this.lostSpoken = false;
    }

    return { status: next, changed: next !== prev, speak };
  }

  /** Watchdog housekeeping: probe a silent watcher, restart a dead one. */
  maintenance(nowMs: number): GpsMaintenance {
    const c = this.config;
    const watchSilenceMs = this.lastWatchFixAt === null ? Infinity : nowMs - this.lastWatchFixAt;

    const probe = watchSilenceMs >= c.probeAfterSilenceMs &&
      (this.lastProbeAt === null || nowMs - this.lastProbeAt >= c.probeIntervalMs);
    if (probe) this.lastProbeAt = nowMs;

    // Measured from the last watcher fix OR the last restart, so a watcher that
    // stays dead is retried every `restartWatchAfterSilenceMs`, not once.
    const since = Math.max(this.lastWatchFixAt ?? -Infinity, this.lastRestartAt ?? -Infinity);
    const restartWatch = nowMs - since >= c.restartWatchAfterSilenceMs;
    if (restartWatch) this.lastRestartAt = nowMs;

    return { probe, restartWatch };
  }
}

/** What to say for a GPS status update (null = nothing). */
export interface GpsVoiceEvent {
  key:        string;
  text:       string;
  /** Voice-throttle cooldown for this key. */
  cooldownMs: number;
}

/**
 * Voice event for a monitor update. The monitor already de-duplicates and
 * pairs the two, so "restored" needs no extra cooldown of its own — a long one
 * would swallow the "restored" that belongs to a freshly spoken "lost".
 */
export function gpsVoiceEvent(update: GpsStatusUpdate, lostCooldownMs: number): GpsVoiceEvent | null {
  if (update.speak === 'lost') {
    return { key: 'gps-lost', text: t('GPS signal lost. Guidance continues when it returns'), cooldownMs: lostCooldownMs };
  }
  if (update.speak === 'restored') {
    return { key: 'gps-restored', text: t('GPS signal restored'), cooldownMs: 0 };
  }
  return null;
}

/**
 * GPS-loss grace for an app-state change: unlimited while the app is not
 * active (no fixes are delivered there), `resumeGraceMs` from the moment it
 * becomes active again.
 */
export function gpsGraceUntilForAppState(appState: string, nowMs: number, resumeGraceMs: number): number {
  return appState === 'active' ? nowMs + resumeGraceMs : Infinity;
}
