import { t } from '../i18n';
import { FeeStatus } from '../shared/parking/model';
import { ParkingTone, TONE_STYLES, toneForStatus } from '../constants/feeTheme';

/** Tones that must never read as "free" without a hint to check the signs. */
const SIGN_CHECK_TONES: ReadonlySet<ParkingTone> = new Set<ParkingTone>(['likely', 'conditional', 'unknown', 'review']);

/**
 * Trip card line for a parking that only matches the user's filter (the
 * `requested` tier): say its real fee status — "Matches your filter" alone
 * would hide that it may be paid or unknown.
 */
export function requestedTierText(status: FeeStatus): string {
  const tone = toneForStatus(status);
  const label = t(TONE_STYLES[tone].label);
  return SIGN_CHECK_TONES.has(tone) ? t('{status} — check the signs', { status: label }) : label;
}
