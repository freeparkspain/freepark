import {
  CAR_OVERLAY_CLEARANCE_PT, appleAltitudeCalibration, appleAltitudeForZoom, carVerticalRatio, computeMapPadding, metersPerPointAtZoom,
} from '../navigation/services/cameraLogic';
import { parkingLayerPresentation } from '../constants/parkingLod';
import { STRIPE_WIDTH, zoneStyle } from '../constants/parkingZoneTheme';
import { asLineGeometry, polygonCenterLine } from '../utils/parkingGeometry';
import { miniLegendTones, rankNearbyParkings } from '../utils/nearbyParkings';
import { isParkedCar } from '../store/useParkingStore';
import { isMapDisplay, MAP_DISPLAYS } from '../constants/mapDisplay';
import { OsmParking } from '../types/parking';
import { haversineDistance } from '../utils/geo';

const NOW = Date.parse('2026-11-02T10:00:00Z');
const evaluation = { arrivalMs: NOW, minStayMinutes: 60, nowMs: NOW };
const CAR = { latitude: 36.7200, longitude: -4.4200 };
const north = (meters: number) => ({ latitude: CAR.latitude + meters / 111_320, longitude: CAR.longitude });
const parking = (id: string, position: { latitude: number; longitude: number }, tags: Record<string, string> = {}): OsmParking => ({
  id, position, polygon: null, polyline: null, tags: { amenity: 'parking', ...tags },
});

describe('three ways to draw parkings', () => {
  it('zones, lines and P markers are the choices', () => {
    expect(MAP_DISPLAYS).toEqual(['zones', 'lines', 'markers']);
    expect(isMapDisplay('lines')).toBe(true);
    expect(isMapDisplay('dots')).toBe(false);
  });

  it('lines draw every parking as a plain coloured stripe — no fill, no outline', () => {
    const zones = parkingLayerPresentation('zones', 'high');
    const lines = parkingLayerPresentation('lines', 'high');
    expect(lines).toMatchObject({ showZones: true, showMarkers: false, pointStyle: 'dot', shapeStyle: 'line' });
    expect(zones.shapeStyle).toBe('area');
    expect(zoneStyle('unknown', 'line').fill).toBe('rgba(0,0,0,0)');
    expect(zoneStyle('unknown', 'line').width).toBe(STRIPE_WIDTH);
    expect(zoneStyle('unknown', 'line').stroke).toBe(zoneStyle('unknown', 'area').stroke);
  });
});

describe('"Lines": a car park becomes the line along its length', () => {
  // A 60 m × 12 m car park lying east–west.
  const metresLon = (m: number) => m / (111_320 * Math.cos((36.72 * Math.PI) / 180));
  const metresLat = (m: number) => m / 111_320;
  const ring = [
    { latitude: 36.72, longitude: -4.42 },
    { latitude: 36.72, longitude: -4.42 + metresLon(60) },
    { latitude: 36.72 + metresLat(12), longitude: -4.42 + metresLon(60) },
    { latitude: 36.72 + metresLat(12), longitude: -4.42 },
    { latitude: 36.72, longitude: -4.42 },
  ];

  const lengthMetres = (line: { latitude: number; longitude: number }[]) =>
    line.slice(1).reduce((sum, p, i) => sum + haversineDistance(line[i], p), 0);

  it('runs along the long side, through the middle', () => {
    const line = polygonCenterLine(ring)!;
    expect(line.length).toBeGreaterThanOrEqual(2);
    // Through the middle: half-way across the 12 m width, all along.
    for (const p of line) expect(p.latitude).toBeCloseTo(36.72 + metresLat(6), 6);
    // Along the whole 60 m length.
    expect(lengthMetres(line)).toBeGreaterThan(50);
    expect(lengthMetres(line)).toBeLessThan(61);
  });

  it('follows a bent street bay instead of cutting across the corner', () => {
    // An L-shaped 4 m wide bay: 50 m east, then 50 m north (a street corner).
    const w = 4;
    const L = [
      [0, 0], [50, 0], [50, 50], [50 - w, 50], [50 - w, w], [0, w], [0, 0],
    ].map(([x, y]) => ({ latitude: 36.72 + metresLat(y), longitude: -4.42 + metresLon(x) }));
    const line = polygonCenterLine(L)!;
    // Every point of the line stays inside the bay (≤ 4 m from its outer kerb)…
    for (const p of line) {
      const x = (p.longitude + 4.42) / metresLon(1);
      const y = (p.latitude - 36.72) / metresLat(1);
      expect(Math.min(y, 50 - x)).toBeLessThanOrEqual(w + 0.5);
    }
    // …and it goes round the corner (a straight chord would be ~70 m and cut across).
    expect(lengthMetres(line)).toBeGreaterThan(80);
  });

  it('an L-shaped car park never gets a line across the gap', () => {
    const lot = [
      [0, 0], [80, 0], [80, 30], [30, 30], [30, 80], [0, 80], [0, 0],
    ].map(([x, y]) => ({ latitude: 36.72 + metresLat(y), longitude: -4.42 + metresLon(x) }));
    const line = polygonCenterLine(lot)!;
    for (const p of line) {
      const x = (p.longitude + 4.42) / metresLon(1);
      const y = (p.latitude - 36.72) / metresLat(1);
      const insideL = x >= -0.5 && y >= -0.5 && ((x <= 80.5 && y <= 30.5) || (x <= 30.5 && y <= 80.5));
      expect(insideL).toBe(true);
    }
  });

  it('does the same for a rotated car park', () => {
    const rotated = ring.map((p) => ({
      latitude: 36.72 + (p.longitude + 4.42) * 0.5 * Math.cos((36.72 * Math.PI) / 180) + (p.latitude - 36.72),
      longitude: p.longitude,
    }));
    expect(polygonCenterLine(rotated)!.length).toBeGreaterThanOrEqual(2);
  });

  it('a tiny shape is not a line (it is drawn as a dot) and streets stay as they are', () => {
    const tiny = ring.map((p) => ({
      latitude: 36.72 + (p.latitude - 36.72) / 20,
      longitude: -4.42 + (p.longitude + 4.42) / 20,
    }));
    expect(polygonCenterLine(tiny)).toBeNull();
    const street = { polygon: null, lines: [{ side: 'left' as const, coordinates: ring.slice(0, 2) }] };
    expect(asLineGeometry(street)).toBe(street);
    expect(asLineGeometry({ polygon: ring, lines: [] })).toEqual({
      polygon: null, lines: [{ side: 'center', coordinates: polygonCenterLine(ring) }],
    });
  });
});

describe('navigator zoom on Apple Maps (Expo Go on iPhone)', () => {
  it('one zoom step halves the camera altitude, like Google zoom', () => {
    const a17 = appleAltitudeForZoom(17, 36.72, 800, 1);
    const a18 = appleAltitudeForZoom(18, 36.72, 800, 1);
    expect(a17 / a18).toBeCloseTo(2, 5);
    // ≈ 766 m of ground on an 800 pt tall map at zoom 17 in Málaga.
    expect(800 * metersPerPointAtZoom(17, 36.72)).toBeGreaterThan(700);
    expect(800 * metersPerPointAtZoom(17, 36.72)).toBeLessThan(800);
  });

  it('calibrates from a flat browsing view and rejects unusable readings', () => {
    expect(appleAltitudeCalibration(900, 0, 0.01)).toBeCloseTo(900 / 1_113.2, 3);
    expect(appleAltitudeCalibration(900, 45, 0.01)).toBeNull();   // pitched view
    expect(appleAltitudeCalibration(900, 0, 0.01, 90)).toBeNull(); // rotated view
    expect(appleAltitudeCalibration(900, 0, 0.01, 359.5)).not.toBeNull();
    expect(appleAltitudeCalibration(0, 0, 0.01)).toBeNull();
    expect(appleAltitudeCalibration(900, 0, 0)).toBeNull();
    expect(appleAltitudeCalibration(1e7, 0, 0.0001)).toBeNull(); // nonsense ratio
  });
});

describe('parking near me while driving', () => {
  it('lists close parkings, free ones first, and drops what is out of range', () => {
    const items = rankNearbyParkings([
      parking('unknown-100', north(100)),
      parking('free-150', north(150), { fee: 'no' }),
      parking('far', north(900), { fee: 'no' }),
    ], CAR, { radiusMeters: 600, maxItems: 8, evaluation });
    expect(items.map((i) => i.parking.id)).toEqual(['free-150', 'unknown-100']);
    expect(items[0].tone).toBe('likely');
    expect(items[1].tone).toBe('unknown');
    expect(items[0].verdict.length).toBeGreaterThan(0);
  });

  it('ranks parkings ahead of the car before ones behind it', () => {
    const ahead = parking('ahead', north(300));
    const behind = parking('behind', { latitude: CAR.latitude - 200 / 111_320, longitude: CAR.longitude });
    const heading = rankNearbyParkings([ahead, behind], CAR, { radiusMeters: 600, maxItems: 8, evaluation, headingDeg: 0 });
    expect(heading.map((i) => i.parking.id)).toEqual(['ahead', 'behind']);
    const noHeading = rankNearbyParkings([ahead, behind], CAR, { radiusMeters: 600, maxItems: 8, evaluation });
    expect(noHeading.map((i) => i.parking.id)).toEqual(['behind', 'ahead']);
  });
});

describe('mini legend on the map', () => {
  it('shows the colours present, the two greens as one "Free"', () => {
    expect(miniLegendTones(['unknown', 'likely', 'paid'])).toEqual(['likely', 'unknown', 'paid']);
    expect(miniLegendTones(['free', 'likely'])).toEqual(['free']);
    expect(miniLegendTones([])).toEqual([]);
  });
});

describe('remember where I parked', () => {
  it('accepts only a well-formed saved car', () => {
    expect(isParkedCar({ latitude: 36.72, longitude: -4.42, label: 'Calle Larios', savedAt: NOW })).toBe(true);
    expect(isParkedCar({ latitude: 200, longitude: -4.42, label: 'x', savedAt: NOW })).toBe(false);
    expect(isParkedCar({ latitude: 36.72, longitude: -4.42, savedAt: NOW })).toBe(false);
    expect(isParkedCar(null)).toBe(false);
  });
});

describe('driving camera like Google Maps', () => {
  it('a 45° tilted Apple Maps camera comes down by cos(45°) to keep the zoom', () => {
    const flat = appleAltitudeForZoom(17.6, 36.72, 844, 1.8, 0);
    const tilted = appleAltitudeForZoom(17.6, 36.72, 844, 1.8, 45);
    expect(tilted / flat).toBeCloseTo(Math.SQRT1_2, 5);
  });

  it('the car stays above the cards at the bottom, low on screen when there is room', () => {
    const layout = { width: 390, height: 844, topOverlayHeight: 110, bottomOverlayHeight: 96, safeAreaTop: 47, safeAreaBottom: 34 };
    // Only the trip bar: the usual spot, 70 % down.
    expect(carVerticalRatio(layout, 0.7)).toBeCloseTo(0.7, 5);
    // A 200 pt card above the bar: the car moves up, clear of it.
    const withCard = { ...layout, bottomOverlayHeight: 96 + 24 + 200 };
    const y = carVerticalRatio(withCard, 0.7) * 844;
    const cardTop = 844 - 34 - (96 + 24 + 200);
    expect(y).toBeLessThanOrEqual(cardTop - CAR_OVERLAY_CLEARANCE_PT + 0.001);
    // And the camera padding really puts it there.
    const pad = computeMapPadding(withCard, carVerticalRatio(withCard, 0.7));
    const carY = pad.top + (844 - pad.top - pad.bottom) / 2;
    expect(carY).toBeLessThan(cardTop);
  });
});
