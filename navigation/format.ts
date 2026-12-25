// ─── Distance / time / ETA formatting in the app's language ──────────────────
import { t, tn } from '../i18n';
import { formatClock, formatDecimal, formatMinutes } from '../i18n/format';

// Pure — unit-tested. Navigation-specific (metres / seconds in) so
// it stays independent of utils/geo.ts (which formats km / minutes for the
// parking UI).

/**
 * Distance:
 *   < 1000 m  → "350 m"   (rounded to 10 m below 1 km for a calmer readout)
 *   ≥ 1000 m  → "1.4 km"  (one decimal; whole km above 10)
 */
export function formatDistance(meters: number): string {
  const m = Math.max(0, meters);
  if (m < 1000) {
    const rounded = m < 100 ? Math.round(m) : Math.round(m / 10) * 10;
    return t('{value} m', { value: rounded });
  }
  const km = m / 1000;
  if (km >= 10) return t('{value} km', { value: Math.round(km) });
  return t('{value} km', { value: formatDecimal(km, 1) });
}

/** The same distance in words for the voice: "460 meters", "1,4 километра". */
export function spokenDistance(meters: number): string {
  const m = Math.max(0, meters);
  const rounded = m < 100 ? Math.round(m) : Math.round(m / 10) * 10;
  if (rounded < 1000) return tn('{count} meters|spoken', rounded);
  const km = m / 1000;
  const shown = km >= 10 ? Math.round(km) : Math.round(km * 10) / 10;
  return tn('{count} kilometers|spoken', shown, undefined, formatDecimal(shown, Number.isInteger(shown) ? 0 : 1));
}

/**
 * Duration:
 *   < 60 min → "25 min"
 *   ≥ 60 min → "1 h 20 min"  (minutes omitted when zero: "2 h")
 */
export function formatDuration(seconds: number): string {
  return formatMinutes(seconds / 60);
}

/**
 * ETA as local device time ("4:47 PM" in English, "16:47" elsewhere) for
 * `now + remainingSeconds`. Injectable `now` keeps it deterministic under test.
 */
export function formatEta(remainingSeconds: number, now: Date = new Date()): string {
  return formatClock(new Date(now.getTime() + Math.max(0, remainingSeconds) * 1000));
}

/** Absolute epoch ms of arrival — stored in state so the UI can re-render live. */
export function etaEpochMs(remainingSeconds: number, now: Date = new Date()): number {
  return now.getTime() + Math.max(0, remainingSeconds) * 1000;
}
