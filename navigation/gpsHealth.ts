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
