import { TextKey, getLanguage, t } from '../../i18n';

// ─── Turn-by-turn instruction generator (OSRM) ───────────────────────────────
// Pure (no RN/Expo imports) so it is trivially unit-testable. Turns an OSRM
// maneuver (type + modifier + optional street/exit) into a natural phrase in
// the app's language. Always produces a valid instruction even when the street
// name is missing. Voice and on-screen text share this single source of truth.

interface ManeuverInput {
  type:        string;
  modifier?:   string | null;
  streetName?: string | null;
  exit?:       number | null;
}

// Directional phrasing for `turn`, keyed by modifier.
const TURN_BY_MODIFIER: Record<string, TextKey> = {
  'left':         'Turn left',
  'right':        'Turn right',
  'slight left':  'Bear left',
  'slight right': 'Bear right',
  'sharp left':   'Turn sharply left',
  'sharp right':  'Turn sharply right',
  'straight':     'Continue straight',
  'uturn':        'Make a U-turn',
};

type Side = 'left' | 'right' | 'straight';

const KEEP: Readonly<Record<Side, TextKey>> = { left: 'Keep left', right: 'Keep right', straight: 'Keep straight' };
const MERGE: Readonly<Record<Side, TextKey>> = { left: 'Merge left', right: 'Merge right', straight: 'Merge straight' };
const FORK: Readonly<Record<Side, TextKey>> = {
  left: 'Keep left at the fork', right: 'Keep right at the fork', straight: 'Keep straight at the fork',
};
const EXIT: Readonly<Record<Side, TextKey>> = {
  left: 'Take the exit on the left', right: 'Take the exit on the right', straight: 'Take the exit on the straight',
};
const END_OF_ROAD: Readonly<Record<Side, TextKey>> = {
  left:     'At the end of the road, turn left',
  right:    'At the end of the road, turn right',
  straight: 'At the end of the road, turn straight',
};

/** The maneuver plus the street it leads onto, when the street has a name. */
function onto(maneuver: string, streetName?: string | null): string {
  const street = streetName?.trim();
  return street ? t('{maneuver} onto {street}', { maneuver, street }) : maneuver;
}

/** Same, for going on along a street (not turning into it). */
function along(maneuver: string, streetName?: string | null): string {
  const street = streetName?.trim();
  return street ? t('{maneuver} onto {street}|along', { maneuver, street }) : maneuver;
}

// Left / right / straight for lane-style maneuvers.
function sideOf(modifier?: string | null): Side {
  switch (modifier) {
    case 'left':
    case 'slight left':
    case 'sharp left':
      return 'left';
    case 'right':
    case 'slight right':
    case 'sharp right':
      return 'right';
    default:
      return 'straight';
  }
}

// Ordinal for roundabout exits, 1..9 then a numeric fallback ("11th").
const EXIT_ORDINAL: readonly TextKey[] = [
  'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth',
];

function ordinal(n: number): string {
  if (n >= 1 && n <= EXIT_ORDINAL.length) return t(EXIT_ORDINAL[n - 1]);
  if (getLanguage() !== 'en') return t('{number}|exit', { number: n });
  const mod100 = n % 100;
  const mod10 = n % 10;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  if (mod10 === 1) return `${n}st`;
  if (mod10 === 2) return `${n}nd`;
  if (mod10 === 3) return `${n}rd`;
  return `${n}th`;
}

function roundaboutPhrase(exit?: number | null): string {
  return exit && exit > 0
    ? t('At the roundabout, take the {ordinal} exit', { ordinal: ordinal(exit) })
    : t('At the roundabout, continue');
}

/** Shown and spoken BEFORE the end ("In 200 meters, …"), so not "you have
 *  arrived"; the arrival itself has its own message. */
export function arriveInstruction(): string {
  return t('Arrive at your destination');
}

/**
 * Build the instruction for a maneuver in the app's language.
 * Handles: depart, arrive, turn (+ all modifiers), continue/straight,
 * roundabout/rotary (+ exit), merge, on/off ramp, fork, end of road, new name.
 */
export function generateInstruction(m: ManeuverInput): string {
  const street = m.streetName?.trim();

  switch (m.type) {
    case 'depart':
      return street ? t('Head out on {street}', { street }) : t('Start driving');

    case 'arrive':
      return arriveInstruction();

    case 'turn':
      return m.modifier === 'straight'
        ? along(t('Continue straight'), street)
        : onto(t((m.modifier && TURN_BY_MODIFIER[m.modifier]) || 'Turn'), street);

    case 'continue':
      // "continue" + "uturn" is a real U-turn on the same road.
      if (m.modifier === 'uturn') {
        return street ? t('{maneuver} onto {street}|U-turn', { maneuver: t('Make a U-turn'), street }) : t('Make a U-turn');
      }
      return m.modifier && m.modifier !== 'straight'
        ? along(t(KEEP[sideOf(m.modifier)]), street)
        : along(t('Continue straight'), street);

    case 'new name':
      return street ? along(t('Continue'), street) : t('Continue straight');

    case 'merge':
      return onto(t(MERGE[sideOf(m.modifier)]), street);

    case 'on ramp':
      return onto(t('Take the ramp'), street);

    case 'off ramp':
      return street ? onto(t('Take the exit'), street) : t(EXIT[sideOf(m.modifier)]);

    case 'fork':
      return onto(t(FORK[sideOf(m.modifier)]), street);

    case 'end of road': {
      const side: Side = m.modifier === 'left' || m.modifier === 'right' ? m.modifier : 'straight';
      return onto(t(END_OF_ROAD[side]), street);
    }

    case 'roundabout':
    case 'rotary':
    case 'roundabout turn':
      return onto(roundaboutPhrase(m.exit), street);

    default:
      // Unknown/opaque maneuver — never produce an empty or misleading line.
      return street ? t('Continue on {street}', { street }) : t('Continue');
  }
}
