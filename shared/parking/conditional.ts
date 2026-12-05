// ─── OSM conditional restriction values ───────────────────────────────────────
//   fee:conditional = no @ (Mo-Fr 20:00-09:00; Sa,Su); yes @ (Jul-Aug)
// Split into (value, condition) pairs. Conditions are returned verbatim; the
// caller decides whether a condition is a pure schedule it can evaluate.

export interface ConditionalPart {
  value:     string;
  condition: string;
}

export function parseConditionalValue(raw: string): ConditionalPart[] | null {
  const text = raw.trim();
  if (text.length === 0 || text.length > 1_000) return null;

  const parts: ConditionalPart[] = [];
  let index = 0;
  while (index < text.length) {
    const at = text.indexOf('@', index);
    if (at < 0) return null;
    const value = text.slice(index, at).trim();
    if (value.length === 0) return null;

    let cursor = at + 1;
    while (cursor < text.length && text[cursor] === ' ') cursor += 1;

    let condition: string;
    if (text[cursor] === '(') {
      let depth = 0;
      let end = cursor;
      for (; end < text.length; end += 1) {
        if (text[end] === '(') depth += 1;
        if (text[end] === ')') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      if (depth !== 0) return null;
      condition = text.slice(cursor + 1, end).trim();
      cursor = end + 1;
    } else {
      const next = text.indexOf(';', cursor);
      const end = next < 0 ? text.length : next;
      condition = text.slice(cursor, end).trim();
      cursor = end;
    }
    if (condition.length === 0) return null;
    parts.push({ value, condition });

    while (cursor < text.length && (text[cursor] === ' ' || text[cursor] === ';')) cursor += 1;
    index = cursor;
  }
  return parts.length > 0 ? parts : null;
}

/** Conditions that mention anything other than time can't be evaluated for a driver. */
export function isPureTimeCondition(condition: string): boolean {
  return !/\b(AND|stay|weight|length|wet|snow|occupants|customers|residents|permit|destination|delivery|disabled)\b|[<>=]/i
    .test(condition);
}

/** Parse "2 hours", "90 minutes", "1.5 h", "2:00" → minutes. */
export function parseDurationMinutes(raw: string): number | null {
  const text = raw.trim().toLowerCase();
  if (text === '') return null;
  const clock = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  const match = /^(\d+(?:[.,]\d+)?)\s*(minutes?|mins?|min|m|hours?|hrs?|h|days?|d)$/.exec(text);
  if (!match) return null;
  const amount = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const unit = match[2];
  if (unit.startsWith('d')) return Math.round(amount * 1440);
  if (unit.startsWith('h')) return Math.round(amount * 60);
  return Math.round(amount);
}
