import { GeoPoint, distanceMeters, projectOntoPath } from '../../../shared/geo';
import { GeoJsonGeometry } from './types';

export function pointGeometry(point: GeoPoint): GeoJsonGeometry {
  return { type: 'Point', coordinates: [point.longitude, point.latitude] };
}

export function toGeoJsonGeometry(
  position: GeoPoint,
  polygon: GeoPoint[] | null,
  polyline: GeoPoint[] | null,
): GeoJsonGeometry {
  if (polygon && polygon.length >= 4) {
    const ring = polygon.map((p): [number, number] => [p.longitude, p.latitude]);
    const [first] = ring;
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
    return { type: 'Polygon', coordinates: [ring] };
  }
  if (polyline && polyline.length >= 2) {
    return { type: 'LineString', coordinates: polyline.map((p): [number, number] => [p.longitude, p.latitude]) };
  }
  return pointGeometry(position);
}

/** Distance from a point to a parking's shape (boundary for areas). */
export function distanceToShape(point: GeoPoint, position: GeoPoint, polygon: GeoPoint[] | null, polyline: GeoPoint[] | null): number {
  const path = polygon ?? polyline;
  if (!path || path.length < 2) return distanceMeters(point, position);
  return projectOntoPath(point, path)?.offsetMeters ?? distanceMeters(point, position);
}

export function isInside(point: GeoPoint, bbox: { south: number; west: number; north: number; east: number }): boolean {
  return point.latitude >= bbox.south && point.latitude <= bbox.north
    && point.longitude >= bbox.west && point.longitude <= bbox.east;
}
