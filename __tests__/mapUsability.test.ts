import { buildOverpassQuery, parseOverpassData } from '../services/overpassService';
import { compactCoverage, decodeParkingCache, encodeParkingCache } from '../services/cache/parkingCacheModel';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parkingDisplayName, parkingKindGroup, parkingKindLabel } from '../utils/parking';
import { parkingLayerPresentation } from '../constants/parkingLod';
import { toggledHiddenKinds } from '../store/useParkingStore';
import { ACTION_BUTTON_HEIGHT, CONTROL_HEIGHT, ROUND_BUTTON_SIZE } from '../constants/ui';
import { TONE_STYLES } from '../constants/feeTheme';
import { NEARBY_TONE_PENALTY_M } from '../constants/mapUx';
import { OsmParking } from '../types/parking';

const NOW = Date.parse('2026-11-02T10:00:00Z');

describe('zone geometry in the viewport search', () => {
  it('street-level searches ask for geometry in the same request', () => {
    expect(buildOverpassQuery(36.71, -4.43, 36.72, -4.42)).toContain('out center;');
    const withGeometry = buildOverpassQuery(36.71, -4.43, 36.72, -4.42, true);
    expect(withGeometry).toContain('out geom qt;');
    expect(withGeometry).not.toContain('out center;');
    // Busy mirrors need well over 10 s — the server timeout must allow it.
    expect(withGeometry).toContain('[timeout:25]');
  });

  it('a geometry response yields drawable zones (areas and kerb lines)', () => {
    const parsed = parseOverpassData({
      elements: [
        {
          type: 'way', id: 1, tags: { amenity: 'parking', fee: 'no' },
          geometry: [
            { lat: 36.7200, lon: -4.4200 }, { lat: 36.7200, lon: -4.4190 },
            { lat: 36.7195, lon: -4.4190 }, { lat: 36.7200, lon: -4.4200 },
          ],
        },
        {
          type: 'way', id: 2, tags: { highway: 'residential', 'parking:both': 'lane', name: 'Calle Larios' },
          geometry: [{ lat: 36.7210, lon: -4.4210 }, { lat: 36.7220, lon: -4.4210 }],
        },
      ],
    });
    expect(parsed).toHaveLength(2);
    expect(parsed[0].polygon).toHaveLength(4);
    expect(parsed[1].polyline).toHaveLength(2);
    expect(parsed[1].tags.__parking_geometry).toBe('street');
  });
});

describe('coverage remembers whether zones were included', () => {
  const bounds = { south: 36.71, west: -4.43, north: 36.72, east: -4.42 };

  it('keeps a with-geometry and a without-geometry fetch of the same area apart', () => {
    const merged = compactCoverage([
      { bounds, fetchedAt: NOW - 1_000 },
      { bounds, fetchedAt: NOW, geometry: true },
    ]);
    expect(merged).toHaveLength(2);
  });

  it('survives the persisted cache round trip', () => {
    const json = encodeParkingCache({ entries: [], coverage: [{ bounds, fetchedAt: NOW, geometry: true }] }, NOW);
    expect(decodeParkingCache(json, NOW).snapshot.coverage[0].geometry).toBe(true);
  });
});

describe('names in the nearby list', () => {
  const parking = (tags: Record<string, string>): OsmParking => ({
    id: 'w1', position: { latitude: 36.72, longitude: -4.42 }, polygon: null, polyline: null, tags,
  });

  it('street parking shows its street; unnamed parkings show their kind', () => {
    expect(parkingDisplayName(parking({ name: 'Calle Larios', __parking_geometry: 'street' }))).toBe('Calle Larios');
    expect(parkingKindLabel({ __parking_geometry: 'street' })).toBe('Street parking');
    expect(parkingDisplayName(parking({ amenity: 'parking', parking: 'surface' }))).toBe('Car park');
    expect(parkingDisplayName(parking({ amenity: 'parking', parking: 'underground' }))).toBe('Underground garage');
    expect(parkingDisplayName(parking({ __kind: 'multi_storey' }))).toBe('Multi-storey car park');
    expect(parkingDisplayName(parking({}))).toBe('Parking');
  });
});

describe('visibility of zones', () => {
  it('every status has a visible fill and outline (unknown is not washed out)', () => {
    for (const tone of Object.values(TONE_STYLES)) {
      const alpha = Number(/rgba\([^)]*,\s*([\d.]+)\)/.exec(tone.fill)?.[1]);
      expect(alpha).toBeGreaterThanOrEqual(0.15);
      expect(tone.accent).toMatch(/^#[0-9A-F]{6}$/i);
    }
  });

  it('the nearby list prefers free parkings without hiding closer ones entirely', () => {
    expect(NEARBY_TONE_PENALTY_M.free).toBe(0);
    expect(NEARBY_TONE_PENALTY_M.likely).toBeLessThan(NEARBY_TONE_PENALTY_M.unknown);
    expect(NEARBY_TONE_PENALTY_M.unknown).toBeLessThan(NEARBY_TONE_PENALTY_M.paid);
  });
});

describe('display choice: zones or P markers', () => {
  it('zones mode never draws P badges for parkings without a shape (dots instead)', () => {
    for (const lod of ['low', 'medium', 'high'] as const) {
      expect(parkingLayerPresentation('zones', lod).pointStyle).toBe('dot');
    }
    expect(parkingLayerPresentation('zones', 'medium')).toMatchObject({ showZones: true, showMarkers: false });
    // Zoomed far out, zones would be invisible specks: clusters + dots instead.
    expect(parkingLayerPresentation('zones', 'low')).toMatchObject({ showZones: false, showMarkers: true });
  });

  it('markers mode shows P badges at every zoom and still highlights the selected zone up close', () => {
    for (const lod of ['low', 'medium', 'high'] as const) {
      expect(parkingLayerPresentation('markers', lod)).toMatchObject({ showMarkers: true, showZones: false, pointStyle: 'badge' });
    }
    expect(parkingLayerPresentation('markers', 'low').showSelectedZone).toBe(false);
    expect(parkingLayerPresentation('markers', 'high').showSelectedZone).toBe(true);
  });
});

describe('type filter', () => {
  it('groups parkings into street / car parks / garages', () => {
    expect(parkingKindGroup({ __parking_geometry: 'street' })).toBe('street');
    expect(parkingKindGroup({ amenity: 'parking', parking: 'lane' })).toBe('street');
    expect(parkingKindGroup({ amenity: 'parking', parking: 'underground' })).toBe('garage');
    expect(parkingKindGroup({ __kind: 'multi_storey' })).toBe('garage');
    expect(parkingKindGroup({ amenity: 'parking', parking: 'surface' })).toBe('lot');
    expect(parkingKindGroup({ amenity: 'parking' })).toBe('lot');
  });

  it('a kind can be hidden and shown again, but never all kinds at once', () => {
    let hidden = toggledHiddenKinds([], 'garage');
    expect(hidden).toEqual(['garage']);
    hidden = toggledHiddenKinds(hidden, 'lot');
    expect(hidden).toEqual(['garage', 'lot']);
    expect(toggledHiddenKinds(hidden, 'street')).toEqual(['garage', 'lot']);
    expect(toggledHiddenKinds(hidden, 'garage')).toEqual(['lot']);
  });
});

describe('colours', () => {
  it('fee unknown is parking blue, free is green — never the same colour', () => {
    expect(TONE_STYLES.unknown.accent).toBe('#1A73E8');
    expect(TONE_STYLES.unknown.label).toBe('Fee unknown');
    for (const free of ['free', 'likely'] as const) {
      expect(TONE_STYLES[free].accent).not.toBe(TONE_STYLES.unknown.accent);
    }
    const grey = /^#(94A3B8|64748B|475569|334155|9CA3AF|6B7280)$/i;
    for (const tone of Object.values(TONE_STYLES)) expect(tone.accent).not.toMatch(grey);
  });
});

describe('one size system for map controls', () => {
  it('the top row shares one height, round buttons one size, action buttons ≥ 44 pt', () => {
    expect(CONTROL_HEIGHT).toBeGreaterThanOrEqual(44);
    expect(ROUND_BUTTON_SIZE).toBeGreaterThanOrEqual(CONTROL_HEIGHT);
    expect(ACTION_BUTTON_HEIGHT).toBeGreaterThanOrEqual(44);
    for (const file of ['components/SearchBar.tsx', 'components/FilterToggle.tsx', 'screens/MapScreen.tsx']) {
      expect(readFileSync(join(__dirname, '..', file), 'utf8')).toContain('CONTROL_HEIGHT');
    }
    for (const file of ['components/VoiceSettingsButton.tsx', 'components/NavigationRecenterButton.tsx', 'screens/MapScreen.tsx']) {
      expect(readFileSync(join(__dirname, '..', file), 'utf8')).toContain('ROUND_BUTTON_SIZE');
    }
  });
});
