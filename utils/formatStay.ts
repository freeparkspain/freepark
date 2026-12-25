import { formatMinutes } from '../i18n/format';

/** "30 min", "1 h", "1 h 30 min" — the stay lengths of the filter. */
export function formatStayLength(minutes: number): string {
  return formatMinutes(minutes);
}
