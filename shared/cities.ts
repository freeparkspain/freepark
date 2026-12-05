import { GeoBBox, GeoPoint, bboxContainsPoint } from './geo';

// ─── Supported cities ─────────────────────────────────────────────────────────
// Adding a Spanish city = adding an entry here (and enabling its sources on the
// server). Nothing else in the app or API is city-specific.

export interface CityConfig {
  id:          string;
  name:        string;
  countryCode: string;
  /** IANA zone used to evaluate local fee schedules. */
  timeZone:    string;
  center:      GeoPoint;
  /** Import / coverage area. */
  bbox:        GeoBBox;
}

export const CITIES: readonly CityConfig[] = [
  {
    id: 'malaga',
    name: 'Málaga',
    countryCode: 'ES',
    timeZone: 'Europe/Madrid',
    center: { latitude: 36.7213, longitude: -4.4214 },
    bbox: { south: 36.65, west: -4.56, north: 36.78, east: -4.33 },
  },
];

export const DEFAULT_CITY_ID = 'malaga';

export function findCity(id: string): CityConfig | null {
  return CITIES.find((city) => city.id === id) ?? null;
}

export function cityForPoint(point: GeoPoint): CityConfig | null {
  return CITIES.find((city) => bboxContainsPoint(city.bbox, point)) ?? null;
}

/** Spain only: the Canary Islands are one hour behind the peninsula. */
export function timeZoneForPoint(point: GeoPoint): string {
  const city = cityForPoint(point);
  if (city) return city.timeZone;
  if (point.latitude < 29.5 && point.longitude < -13) return 'Atlantic/Canary';
  return 'Europe/Madrid';
}
