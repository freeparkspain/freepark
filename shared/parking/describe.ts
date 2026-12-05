import { AccessLevel, FeeRule, MaxStayRule } from './model';

// ─── Human-readable rule descriptions (English UI) ───────────────────────────

const DAY_NAMES: Record<string, string> = {
  Mo: 'Mon', Tu: 'Tue', We: 'Wed', Th: 'Thu', Fr: 'Fri', Sa: 'Sat', Su: 'Sun',
};

/** "Mo-Fr 20:00-09:00; Sa,Su" → "Mon–Fri 20:00–09:00; Sat, Sun". */
export function humanizeSchedule(schedule: string): string {
  return schedule
    .replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su)\b/g, (day) => DAY_NAMES[day] ?? day)
    .replace(/\bPH\b/g, 'public holidays')
    .replace(/\b(off|closed)\b/g, 'closed')
    .replace(/(\d)-(\d)/g, '$1–$2')
    .replace(/([a-z])-([A-Z])/g, '$1–$2')
    .replace(/,(?=\S)/g, ', ')
    .replace(/\s*;\s*/g, '; ');
}

export function describeFeeRule(rule: FeeRule | null): string[] {
  if (!rule) return ['No source states the fee.'];
  const lines: string[] = [];
  const free = rule.overrides.filter((o) => o.claim === 'free').map((o) => humanizeSchedule(o.schedule));
  const paid = rule.overrides.filter((o) => o.claim === 'paid').map((o) => humanizeSchedule(o.schedule));

  if (rule.base === 'paid') {
    lines.push(free.length > 0 ? `Paid, except free: ${free.join('; ')}` : 'Paid.');
  } else if (rule.base === 'free') {
    lines.push(paid.length > 0 ? `Free, except paid: ${paid.join('; ')}` : 'Free.');
  } else if (free.length > 0 || paid.length > 0) {
    if (free.length > 0) lines.push(`Free: ${free.join('; ')}`);
    if (paid.length > 0) lines.push(`Paid: ${paid.join('; ')}`);
    lines.push('Other times: not stated.');
  } else if (!rule.unresolvedVariation) {
    lines.push('No source states the fee.');
  }
  if (rule.unresolvedVariation) {
    lines.push('The fee changes at certain times, but the exact schedule is not known.');
  }
  return lines;
}

export function describeMaxStay(rule: MaxStayRule | null): string | null {
  if (!rule) return null;
  const parts: string[] = [];
  const format = (minutes: number) => (minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} h` : minutes >= 60 ? `${Math.round((minutes / 60) * 10) / 10} h` : `${minutes} min`);
  if (rule.minutes !== null) parts.push(`max ${format(rule.minutes)}`);
  for (const conditional of rule.conditional) {
    parts.push(`max ${format(conditional.minutes)} (${humanizeSchedule(conditional.schedule)})`);
  }
  if (rule.unparsed) parts.push(`limit stated as "${rule.unparsed}"`);
  return parts.length > 0 ? parts.join('; ') : null;
}

export function describeAccess(access: AccessLevel): string | null {
  switch (access) {
    case 'customers': return 'Customers only';
    case 'permit':    return 'Permit holders only';
    case 'residents': return 'Residents only (permit)';
    case 'private':   return 'Private — not open to the public';
    case 'no':        return 'No parking allowed';
    default:          return null;
  }
}
