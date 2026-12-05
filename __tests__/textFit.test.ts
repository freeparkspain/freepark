import { readFileSync } from 'fs';
import { join } from 'path';
import {
  MAX_FONT_SCALE_BODY, MAX_FONT_SCALE_CONTROL, MIN_FIT_SCALE, MIN_TAP_TARGET,
} from '../constants/ui';
import { MAP_LOGO_CLEARANCE } from '../constants/mapUx';

const read = (file: string) => readFileSync(join(__dirname, '..', file), 'utf8');

// Source checks (the RN render stack is not available under plain ts-jest; see
// jest.config.js): text in buttons must fit its control on every phone.
describe('text fits its controls', () => {
  it('scale limits are sane', () => {
    expect(MIN_TAP_TARGET).toBeGreaterThanOrEqual(44);
    expect(MAX_FONT_SCALE_CONTROL).toBeGreaterThan(1);
    expect(MAX_FONT_SCALE_BODY).toBeGreaterThanOrEqual(MAX_FONT_SCALE_CONTROL);
    expect(MIN_FIT_SCALE).toBeGreaterThan(0.5);
    expect(MIN_FIT_SCALE).toBeLessThan(1);
    expect(MAP_LOGO_CLEARANCE).toBeGreaterThan(0);
  });

  it('ButtonLabel caps Dynamic Type, cuts with an ellipsis and can shrink to fit', () => {
    const src = read('components/ButtonLabel.tsx');
    for (const needle of ['maxFontSizeMultiplier={MAX_FONT_SCALE_CONTROL}', 'ellipsizeMode="tail"', 'adjustsFontSizeToFit', 'flexShrink: 1']) {
      expect(src).toContain(needle);
    }
  });

  it('action buttons use a minimum height, never a fixed one', () => {
    const fixedHeight = /(^|[^A-Za-z])height: ACTION_BUTTON_HEIGHT/m;
    for (const file of [
      'components/RouteBottomSheet.tsx', 'components/ParkingFocusCard.tsx',
      'components/ParkingRecommendationCard.tsx', 'components/MapViewSheet.tsx',
    ]) {
      expect(read(file)).not.toMatch(fixedHeight);
    }
  });

  it('the destination sheet is measured, not a fixed height', () => {
    const src = read('components/RouteBottomSheet.tsx');
    expect(src).not.toContain('SHEET_HEIGHT');
    expect(src).toContain('onLayout');
    // The sign warning is its own line and may wrap — never cut to one line.
    expect(src).toMatch(/signWarning[^>]*numberOfLines=\{2\}/);
  });
});

describe('browsing map without the automatic parking strip', () => {
  it('the strip and its dead components are gone; the driving list stays', () => {
    const src = read('screens/MapScreen.tsx');
    expect(src).not.toContain('handleQuickTrip');
    expect(src).not.toContain('showNearbyList');
    // "Parking near me" while driving still uses the list.
    expect(src).toContain('<NearbyParkingList');
    expect(src).toContain('nearMeOpen');
  });
});
