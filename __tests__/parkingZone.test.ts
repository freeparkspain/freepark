import { readFileSync } from 'fs';
import { join } from 'path';
import { selectedZoneStyle, zoneStyle } from '../constants/parkingZoneTheme';
import { TONE_STYLES } from '../constants/feeTheme';
import { NAV_ROUTE_STYLE } from '../constants/navigationTheme';

describe('Parking zone renders as a translucent AREA in its fee-status colour', () => {
  // Zones are the zone's own status colour: green free, blue fee-unknown,
  // orange paid. The selected zone keeps that colour with a stronger look.
  it('free zone is green, unknown zone is blue, paid zone is orange', () => {
    expect(zoneStyle('free').stroke).toBe(TONE_STYLES.free.accent);
    expect(zoneStyle('unknown').stroke.toLowerCase()).toBe('#1a73e8');
    expect(selectedZoneStyle('paid').stroke.toLowerCase()).toBe('#c2410c');
    expect(selectedZoneStyle('unknown').stroke).not.toBe(selectedZoneStyle('free').stroke);
  });

  it('zone outline is thinner than the route main line (reads as an area, not a path)', () => {
    expect(selectedZoneStyle('free').width).toBeLessThan(NAV_ROUTE_STYLE.mainWidth);
    expect(zoneStyle('paid').width).toBeLessThan(selectedZoneStyle('paid').width);
  });

  it('zone has a translucent fill (stronger when selected), while the route line has no fill', () => {
    const alpha = (rgba: string) => Number(rgba.replace(/rgba?\(|\)/g, '').split(',')[3]);
    for (const tone of ['free', 'likely', 'conditional', 'paid', 'unknown', 'review'] as const) {
      expect(alpha(zoneStyle(tone).fill)).toBeGreaterThan(0);
      expect(alpha(selectedZoneStyle(tone).fill)).toBeGreaterThan(alpha(zoneStyle(tone).fill));
      expect(alpha(selectedZoneStyle(tone).fill)).toBeLessThan(0.5);
    }
    // The route style exposes no fill at all.
    expect((NAV_ROUTE_STYLE as { fill?: string }).fill).toBeUndefined();
  });
});

describe('BUG 7 — no loading spinner is rendered inside a parking marker', () => {
  it('ParkingMarker source contains no ActivityIndicator (never a spinner-as-marker)', () => {
    const src = readFileSync(join(__dirname, '../components/ParkingMarker.tsx'), 'utf8');
    expect(src).not.toContain('ActivityIndicator');
  });

  it('ParkingMarker always renders its fee-status glyph (no loading branch)', () => {
    const src = readFileSync(join(__dirname, '../components/ParkingMarker.tsx'), 'utf8');
    // The glyph comes from the static fee theme (P / € / !), never a loading state.
    expect(src).toContain('{toneStyle.glyph}');
    for (const tone of Object.values(TONE_STYLES)) expect(tone.glyph).toMatch(/^(P|€|!)$/);
    // No isLoadingGeometry prop remains that could gate a spinner.
    expect(src).not.toContain('isLoadingGeometry');
  });
});
