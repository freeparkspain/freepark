const MINUTES_PER_HOUR = 60;

/** "30 min", "1 h", "1 h 30 min" — the stay lengths of the filter. */
export function formatStayLength(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  if (total < MINUTES_PER_HOUR) return `${total} min`;
  const hours = Math.floor(total / MINUTES_PER_HOUR);
  const rest = total % MINUTES_PER_HOUR;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}
