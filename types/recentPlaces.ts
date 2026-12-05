import type { SelectedDestination } from './parking';

/** What the user chose: a searched address, a dropped pin or a parking. */
export type RecentPlaceKind = SelectedDestination['type'];

/**
 * A place the user chose before, kept on this phone only ("Recent" under the
 * search field). Deliberately holds NO fee status or verdict: those go stale,
 * and an old "free" must never be shown as if it were current.
 */
export interface RecentPlace {
  /** 'search:<lat5>,<lon5>' | 'pin:<lat5>,<lon5>' | 'parking:<parkingId>' */
  id:         string;
  kind:       RecentPlaceKind;
  /** Address, parking name or coordinates — never empty. */
  title:      string;
  latitude:   number;
  longitude:  number;
  /** Set for kind 'parking'. */
  parkingId?: string;
  /** When it was last chosen (ms since epoch). */
  usedAt:     number;
}

/** What callers pass in; id and usedAt are filled in by the helpers. */
export interface RecentPlaceInput {
  kind:       RecentPlaceKind;
  title:      string | null | undefined;
  latitude:   number;
  longitude:  number;
  parkingId?: string;
}
