import * as fs from 'fs';
import * as path from 'path';
import { RECENT_HIDDEN_BY_FILTER_HINT } from '../constants/mapUx';

// Source checks for MapScreen wiring that cannot run under node (no RN renderer).
const source = fs.readFileSync(path.join(__dirname, '..', 'screens', 'MapScreen.tsx'), 'utf8');

function body(name: string): string {
  const start = source.indexOf(`const ${name} = useCallback(`);
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf('\n  }, [', start);
  return source.slice(start, end);
}

describe('MapScreen: Recent places open the parking even while the camera flies', () => {
  it('opens through the guard-free selectParking, not the tap handler', () => {
    const focus = body('focusParkingOnMap');
    expect(focus).toMatch(/selectParking\(parking\)/);
    expect(focus).not.toMatch(/handlePressParkingZone/);
    // The tap handler keeps its guards and delegates.
    const tap = body('handlePressParkingZone');
    expect(tap).toMatch(/isGesturingRef\.current/);
    expect(tap).toMatch(/selectParking\(parking\)/);
    expect(body('selectParking')).not.toMatch(/isGesturingRef|isProcessingRef/);
  });

  it('says when the filter hides the recent parking', () => {
    expect(RECENT_HIDDEN_BY_FILTER_HINT).toMatch(/filter/);
    expect(body('showRecentParking')).toMatch(/showRecentFilterHint\(\)/);
  });
});

describe('MapScreen: bottom corners', () => {
  it('the recenter button never sits lower than the map logo / "Legal" link', () => {
    expect(source).toMatch(/Math\.max\(RECENTER_BOTTOM_DEFAULT, MAP_LOGO_CLEARANCE\)/);
  });

  it('keeps the data attribution on screen while a sheet or trip card is open', () => {
    expect(source).toMatch(/\{parkingVisible && !navActive && \(\s*<View\s*style=\{\[\s*styles\.bottomLeftColumn/);
    expect(source).toMatch(/bottom: bottomColumnBottom/);
    expect(source).toMatch(/&& !tripCardShown;/);
  });
});
