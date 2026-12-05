import type { ResolvedFeeInfo } from '../shared/parking/model';

export type ParkingType = 'free' | 'paid' | 'unknown';

export interface ParkingSpot {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  type: ParkingType;
  description: string;
  address?: string;
  maxHours?: number | null;
  notes?: string;
}

export type RootStackParamList = {
  Map: undefined;
  /** Details of a parking currently known to the map (server or OSM). */
  ParkingDetails: { parkingId: string };
};

export interface LatLng {
  latitude: number;
  longitude: number;
}

export interface BBox {
  south: number;
  west:  number;
  north: number;
  east:  number;
}

export interface OsmParking {
  id:       string;
  position: LatLng;
  polygon:  LatLng[] | null;
  polyline: LatLng[] | null;
  tags:     Record<string, string>;
  /** Server-resolved fee status (absent for parkings read directly from OSM). */
  fee?:       ResolvedFeeInfo;
  /** Routable entrance mapped by a source, when known. */
  entrance?:  LatLng | null;
  /** OSM element ('w123') behind a server parking, for geometry/access lookups. */
  osmRef?:    string | null;
  /** Where this record came from. Absent = OSM via Overpass (legacy cache). */
  dataSource?: 'backend' | 'osm';
  /** When the app fetched this record (ms since epoch). */
  fetchedAt?: number;
}

export interface RouteInfo {
  distance: number;
  duration: number;
}

export interface SelectedDestination {
  id:       string;
  type:     'parking' | 'search' | 'pin';
  title:    string;
  position: LatLng;
}
