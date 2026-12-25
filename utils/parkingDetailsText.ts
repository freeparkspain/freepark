// ─── Plain-language text for the "Hours & rules" screen (pure) ──────
import { isFeeStatus } from '../shared/parking/model';
import { TONE_STYLES, toneForStatus } from '../constants/feeTheme';
import { t, tn } from '../i18n';
import { formatDay } from '../i18n/format';
import { relativeAge } from './parkingFee';

const DAY_MS = 86_400_000;

/** "2026-12-02", or null for a missing / unreadable date. */
export function isoDay(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

/** A past date: "3 days ago (2026-12-02)". */
export function ageWithDate(iso: string | null, nowMs: number): string | null {
  const day = isoDay(iso);
  const age = relativeAge(iso, nowMs);
  if (!day || !age) return null;
  return `${age} (${formatDay(day)})`;
}

/**
 * A due date: "in 12 days (2026-12-17)", "today (…)", or "overdue since …".
 * Days are counted between calendar days (UTC, like the date shown), so
 * "tomorrow" never sits next to the day after tomorrow's date.
 */
export function dueWithDate(iso: string | null, nowMs: number): string | null {
  const day = isoDay(iso);
  const today = new Date(nowMs).toISOString().slice(0, 10);
  if (!day || !iso) return null;
  if (Date.parse(iso) < nowMs) return t('overdue since {date}', { date: formatDay(day) });
  const days = Math.round((Date.parse(day) - Date.parse(today)) / DAY_MS);
  if (days === 0) return t('today ({date})', { date: formatDay(day) });
  if (days === 1) return t('tomorrow ({date})', { date: formatDay(day) });
  return tn('in {count} days ({date})', days, { date: formatDay(day) });
}

/** Status name as on the map badges ("Free · unverified"); unknown text as is. */
export function statusLabel(status: string): string {
  return isFeeStatus(status) ? t(TONE_STYLES[toneForStatus(status)].label) : status;
}

/** "Free · unverified → Free · verified", or "First recorded: Paid". */
export function statusChangeText(oldStatus: string | null, newStatus: string): string {
  return oldStatus === null
    ? t('First recorded: {status}', { status: statusLabel(newStatus) })
    : `${statusLabel(oldStatus)} → ${statusLabel(newStatus)}`;
}
