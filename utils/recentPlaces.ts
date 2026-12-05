// ─── Recent places: pure list helpers (no React Native imports) ──────────────
// Newest first, at most RECENT_PLACES_MAX, one entry per place. Stored on the
// phone only. Never holds a fee status (see types/recentPlaces.ts).

import { RecentPlace, RecentPlaceInput, RecentPlaceKind } from '../types/recentPlaces';
import {
  RECENT_COORD_DECIMALS, RECENT_DEDUPE_METERS, RECENT_PARKING_ID_MAX, RECENT_PLACES_MAX, RECENT_PLACE_TITLE_MAX,
} from '../constants/recentPlaces';
import { haversineDistance } from './geo';

const KINDS: readonly RecentPlaceKind[] = ['search', 'pin', 'parking'];
const MAX_LATITUDE = 90;
const MAX_LONGITUDE = 180;
// "36.72130, -4.42140" — what a pin is called before (or without) an address.
const COORDINATE_TITLE = /^\s*-?\d{1,3}(\.\d+)?\s*,\s*-?\d{1,3}(\.\d+)?\s*$/;

/** "36.72130, -4.42140" */
export function coordinateTitle(latitude: number, longitude: number): string {
  return `${latitude.toFixed(RECENT_COORD_DECIMALS)}, ${longitude.toFixed(RECENT_COORD_DECIMALS)}`;
}

/** True for a title that is only coordinates (a real address is nicer). */
export function isCoordinateTitle(title: string): boolean {
  return COORDINATE_TITLE.test(title);
}

export function recentPlaceId(
  kind: RecentPlaceKind, latitude: number, longitude: number, parkingId?: string,
): string {
  if (kind === 'parking' && parkingId) return `parking:${parkingId}`;
  return `${kind}:${latitude.toFixed(RECENT_COORD_DECIMALS)},${longitude.toFixed(RECENT_COORD_DECIMALS)}`;
}

function validCoordinates(latitude: unknown, longitude: unknown): boolean {
  return typeof latitude === 'number' && Number.isFinite(latitude) && Math.abs(latitude) <= MAX_LATITUDE
    && typeof longitude === 'number' && Number.isFinite(longitude) && Math.abs(longitude) <= MAX_LONGITUDE;
}

function validParkingId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= RECENT_PARKING_ID_MAX;
}

function cleanTitle(title: string | null | undefined, latitude: number, longitude: number): string {
  const text = (title ?? '').replace(/\s+/g, ' ').trim().slice(0, RECENT_PLACE_TITLE_MAX).trim();
  return text.length > 0 ? text : coordinateTitle(latitude, longitude);
}

/** A storable entry, or null when the input cannot be a place. */
export function makeRecentPlace(input: RecentPlaceInput, usedAt: number): RecentPlace | null {
  const { kind, latitude, longitude, parkingId } = input;
  if (!KINDS.includes(kind) || !validCoordinates(latitude, longitude) || !Number.isFinite(usedAt)) return null;
  if (kind === 'parking' && !validParkingId(parkingId)) return null;
  const place: RecentPlace = {
    id: recentPlaceId(kind, latitude, longitude, parkingId),
    kind,
    title: cleanTitle(input.title, latitude, longitude),
    latitude,
    longitude,
    usedAt,
  };
  if (kind === 'parking') place.parkingId = parkingId;
  return place;
}

/** Same place: the same parking, or two points (address / dropped pin)
 *  within RECENT_DEDUPE_METERS. Two DIFFERENT parkings are never one place,
 *  however close; an address next to a parking stays its own entry (a parking
 *  and a point merge only when saved at the very same spot). */
function samePlace(a: RecentPlace, b: RecentPlace): boolean {
  if (a.parkingId && b.parkingId) return a.parkingId === b.parkingId;
  if ((a.kind === 'parking') !== (b.kind === 'parking')) {
    return a.latitude === b.latitude && a.longitude === b.longitude;
  }
  return haversineDistance(a, b) <= RECENT_DEDUPE_METERS;
}

/** One entry from an older and a newer choice of the same place. */
function mergePlaces(older: RecentPlace, newer: RecentPlace): RecentPlace {
  const parkingSide = newer.parkingId ? newer : older.parkingId ? older : null;
  const kind: RecentPlaceKind = parkingSide ? 'parking' : newer.kind;
  const at = parkingSide ?? newer;
  // Keep the nicer title: a real address/name beats a coordinate string.
  const title = isCoordinateTitle(newer.title) && !isCoordinateTitle(older.title) ? older.title : newer.title;
  const merged: RecentPlace = {
    id: recentPlaceId(kind, at.latitude, at.longitude, parkingSide?.parkingId),
    kind,
    title,
    latitude: at.latitude,
    longitude: at.longitude,
    usedAt: Math.max(older.usedAt, newer.usedAt),
  };
  if (parkingSide?.parkingId) merged.parkingId = parkingSide.parkingId;
  return merged;
}

/**
 * The list after choosing `entry`: it goes to the top; an earlier entry for the
 * same place is replaced (keeping the nicer title and the parking link);
 * beyond RECENT_PLACES_MAX the oldest entries are dropped. Pure.
 */
export function addRecentPlace(list: readonly RecentPlace[], entry: RecentPlace): RecentPlace[] {
  let merged = entry;
  const kept: RecentPlace[] = [];
  for (const place of list) {
    if (place.id === merged.id || samePlace(place, merged)) {
      merged = mergePlaces(place, merged);
    } else {
      kept.push(place);
    }
  }
  return [merged, ...kept].slice(0, RECENT_PLACES_MAX);
}

export function removeRecentPlace(list: readonly RecentPlace[], id: string): RecentPlace[] {
  return list.filter((place) => place.id !== id);
}

/** Validates one stored entry (persisted data is untrusted). */
export function isRecentPlace(value: unknown): value is RecentPlace {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (typeof v.kind !== 'string' || !KINDS.includes(v.kind as RecentPlaceKind)) return false;
  if (!validCoordinates(v.latitude, v.longitude)) return false;
  if (typeof v.id !== 'string' || v.id.length === 0) return false;
  if (typeof v.title !== 'string' || v.title.trim().length === 0 || v.title.length > RECENT_PLACE_TITLE_MAX) return false;
  if (typeof v.usedAt !== 'number' || !Number.isFinite(v.usedAt)) return false;
  if (v.parkingId !== undefined && !validParkingId(v.parkingId)) return false;
  return v.kind !== 'parking' || validParkingId(v.parkingId);
}

/**
 * Stored list → clean list: only valid entries, only known fields (anything
 * else, e.g. a fee status, is dropped), newest first, one per id, capped.
 * Null when the stored value is not a list at all.
 */
export function sanitizeRecentPlaces(value: unknown): RecentPlace[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  const places: RecentPlace[] = [];
  const valid = value.filter(isRecentPlace).sort((a, b) => b.usedAt - a.usedAt);
  for (const v of valid) {
    if (seen.has(v.id)) continue;
    seen.add(v.id);
    const place: RecentPlace = {
      id: v.id, kind: v.kind, title: v.title, latitude: v.latitude, longitude: v.longitude, usedAt: v.usedAt,
    };
    if (v.parkingId !== undefined) place.parkingId = v.parkingId;
    places.push(place);
    if (places.length >= RECENT_PLACES_MAX) break;
  }
  return places;
}
