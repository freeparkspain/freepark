// ─── Local wall-clock time in a parking's time zone ──────────────────────────
// Fee rules ("free Mo-Fr after 20:00") are written in the parking's LOCAL time,
// not the phone's or the server's. Intl handles any IANA zone where available
// (Node, Hermes); a deterministic EU-DST fallback covers the Spanish zones if
// Intl time-zone support is missing on a device.

export interface LocalDateTime {
  year:        number;
  /** 1–12 */
  month:       number;
  /** 1–31 */
  day:         number;
  /** 0 = Monday … 6 = Sunday (ISO order, matching OSM opening_hours). */
  weekday:     number;
  /** Minutes since local midnight, 0–1439. */
  minuteOfDay: number;
}

const WEEKDAY_INDEX: Record<string, number> = {
  Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6,
};

const formatterCache = new Map<string, Intl.DateTimeFormat | null>();

function formatterFor(timeZone: string): Intl.DateTimeFormat | null {
  if (formatterCache.has(timeZone)) return formatterCache.get(timeZone) ?? null;
  let formatter: Intl.DateTimeFormat | null = null;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
    });
    // Probe once: some runtimes accept the option but ignore the zone.
    formatter.formatToParts(0);
  } catch {
    formatter = null;
  }
  formatterCache.set(timeZone, formatter);
  return formatter;
}

/** Base UTC offsets (minutes) for zones covered by the EU-DST fallback. */
const FALLBACK_BASE_OFFSET_MIN: Record<string, number> = {
  'Europe/Madrid':   60,
  'Africa/Ceuta':    60,
  'Atlantic/Canary': 0,
  'Europe/Lisbon':   0,
  UTC:               0,
};

function lastSundayUtc(year: number, monthIndex: number): number {
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0));
  const dow = lastDay.getUTCDay(); // 0 = Sunday
  return Date.UTC(year, monthIndex, lastDay.getUTCDate() - dow, 1, 0, 0);
}

/** EU rule: DST from last Sunday of March 01:00 UTC to last Sunday of October 01:00 UTC. */
export function euDstActive(epochMs: number): boolean {
  const year = new Date(epochMs).getUTCFullYear();
  return epochMs >= lastSundayUtc(year, 2) && epochMs < lastSundayUtc(year, 9);
}

export function fallbackLocalDateTime(epochMs: number, timeZone: string): LocalDateTime {
  const base = FALLBACK_BASE_OFFSET_MIN[timeZone];
  if (base === undefined) {
    throw new Error(`No time-zone support for ${timeZone}`);
  }
  const offset = base + (timeZone !== 'UTC' && euDstActive(epochMs) ? 60 : 0);
  return fromUtcParts(new Date(epochMs + offset * 60_000));
}

function fromUtcParts(date: Date): LocalDateTime {
  return {
    year:        date.getUTCFullYear(),
    month:       date.getUTCMonth() + 1,
    day:         date.getUTCDate(),
    weekday:     (date.getUTCDay() + 6) % 7,
    minuteOfDay: date.getUTCHours() * 60 + date.getUTCMinutes(),
  };
}

export function toLocalDateTime(epochMs: number, timeZone: string): LocalDateTime {
  const formatter = formatterFor(timeZone);
  if (!formatter) return fallbackLocalDateTime(epochMs, timeZone);

  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(epochMs)) parts[part.type] = part.value;
  const hour = Number(parts.hour) % 24;
  const weekday = WEEKDAY_INDEX[parts.weekday ?? ''];
  if (weekday === undefined || !Number.isFinite(hour)) {
    return fallbackLocalDateTime(epochMs, timeZone);
  }
  return {
    year:        Number(parts.year),
    month:       Number(parts.month),
    day:         Number(parts.day),
    weekday,
    minuteOfDay: hour * 60 + Number(parts.minute),
  };
}

/**
 * Advance a local wall-clock time by whole minutes. DST transitions inside the
 * window are deliberately ignored: callers sample at most ~24 h ahead, and a
 * one-hour drift on two nights a year is an acceptable, documented error for
 * "is this still free in 2 hours?" questions.
 */
export function addLocalMinutes(local: LocalDateTime, minutes: number): LocalDateTime {
  const base = Date.UTC(local.year, local.month - 1, local.day, 0, local.minuteOfDay);
  return fromUtcParts(new Date(base + minutes * 60_000));
}

export function formatLocalClock(local: LocalDateTime): string {
  const hours = Math.floor(local.minuteOfDay / 60).toString().padStart(2, '0');
  const minutes = (local.minuteOfDay % 60).toString().padStart(2, '0');
  return `${hours}:${minutes}`;
}
