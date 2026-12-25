import { ParsedOsmElement, overpassRuntimeError } from '../shared/osm/elements';
import { isPublicGarageEntrance, standaloneGarageEntrances } from '../shared/osm/entrances';
import { parseOverpassData } from '../services/overpassService';
import { evaluateParking, parkingMatchesFilter, parkingTone, verdictLine } from '../utils/parkingFee';
import { matchesFeeFilter } from '../shared/parking/eligibility';

const LAT = 36.72;
const LON = -4.42;
const metersNorth = (m: number) => LAT + m / 111_320;

function element(osmId: string, tags: Record<string, string>, north = 0): ParsedOsmElement {
  return { osmId, position: { latitude: metersNorth(north), longitude: LON }, polygon: null, polyline: null, tags } as ParsedOsmElement;
}
const entrance = (osmId: string, tags: Record<string, string>, north = 0) =>
  element(osmId, { amenity: 'parking_entrance', ...tags }, north);
const ids = (items: ParsedOsmElement[]) => items.map((item) => item.osmId);

describe('garages mapped only by their entrance', () => {
  it('needs public evidence; a bare or closed entrance is not a public parking', () => {
    expect(isPublicGarageEntrance({ amenity: 'parking_entrance' })).toBe(false);
    expect(isPublicGarageEntrance({ amenity: 'parking_entrance', fee: 'no' })).toBe(false);
    expect(isPublicGarageEntrance({ amenity: 'parking_entrance', name: 'Muelle Uno' })).toBe(true);
    expect(isPublicGarageEntrance({ amenity: 'parking_entrance', fee: 'yes' })).toBe(true);
    expect(isPublicGarageEntrance({ amenity: 'parking_entrance', access: 'yes' })).toBe(true);
    for (const access of ['private', 'no', 'customers', 'permit', 'residents']) {
      expect(isPublicGarageEntrance({ amenity: 'parking_entrance', name: 'X', access })).toBe(false);
    }
    expect(isPublicGarageEntrance({ amenity: 'parking', name: 'X' })).toBe(false);
  });

  it('is skipped when the garage is already on the map', () => {
    const garage = element('w1', { amenity: 'parking', name: 'Centro' });
    expect(ids(standaloneGarageEntrances([entrance('n1', { fee: 'yes' }, 40)], [garage]))).toEqual([]);
    expect(ids(standaloneGarageEntrances([entrance('n1', { name: 'Centro' }, 250)], [garage]))).toEqual([]);
    expect(ids(standaloneGarageEntrances([entrance('n1', { name: 'Otro' }, 250)], [garage]))).toEqual(['n1']);
  });

  it('a door in the middle of a large car park belongs to it', () => {
    const corner = (north: number, east: number) => ({ latitude: metersNorth(north), longitude: LON + east / 89_000 });
    const large = {
      ...element('w3', { amenity: 'parking', access: 'private' }),
      polygon: [corner(-300, -300), corner(-300, 300), corner(300, 300), corner(300, -300), corner(-300, -300)],
    };
    expect(ids(standaloneGarageEntrances([entrance('n1', { name: 'X' }, 180)], [large]))).toEqual([]);
  });

  it('without an outline the door may be further from the centre', () => {
    const centreOnly = element('w4', { amenity: 'parking', parking: 'underground' });
    expect(ids(standaloneGarageEntrances([entrance('n1', { fee: 'yes' }, 120)], [centreOnly]))).toEqual([]);
    expect(ids(standaloneGarageEntrances([entrance('n1', { fee: 'yes' }, 200)], [centreOnly]))).toEqual(['n1']);
  });

  it('kerb parking next to the door does not hide the garage', () => {
    const kerb = element('w2', { amenity: 'parking', parking: 'street_side' });
    expect(ids(standaloneGarageEntrances([entrance('n1', { name: 'Centro' }, 5)], [kerb]))).toEqual(['n1']);
  });

  it('several doors of one garage give one parking', () => {
    const doors = [entrance('n1', { name: 'Centro' }), entrance('n2', { name: 'Centro' }, 200), entrance('n3', { fee: 'yes' }, 30)];
    expect(ids(standaloneGarageEntrances(doors, []))).toEqual(['n1']);
  });
});

describe('Overpass runtime errors', () => {
  it('are told apart from informational remarks', () => {
    expect(overpassRuntimeError({ elements: [], remark: 'runtime error: Query ran out of memory' })).toMatch(/memory/);
    expect(overpassRuntimeError({ elements: [], remark: 'runtime error: Query timed out in "query"' })).toMatch(/timed out/);
    expect(overpassRuntimeError({ elements: [], remark: 'data is one hour old' })).toBeNull();
    expect(overpassRuntimeError({ elements: [] })).toBeNull();
    expect(overpassRuntimeError(null)).toBeNull();
  });
});

describe('customer car parks', () => {
  const NOW = Date.UTC(2026, 11, 22, 11);
  const parse = (fee: Record<string, string>) => parseOverpassData({
    elements: [{ type: 'node', id: 1, lat: LAT, lon: LON, tags: { amenity: 'parking', access: 'customers', ...fee } }],
  })[0];

  it('say "Customers only" and never count as free', () => {
    for (const fee of [{ fee: 'no' }, {}, { fee: 'yes' }]) {
      const { info, evaluation } = evaluateParking(parse(fee as Record<string, string>), { arrivalMs: NOW, minStayMinutes: 60 });
      expect(verdictLine(evaluation, info.access)).toMatch(/^Customers only/);
      expect(verdictLine(evaluation, info.access)).not.toMatch(/free/i);
      // Neither the marker colour nor the "Free at times" filter calls it free.
      expect(['customers', 'paid', 'unknown']).toContain(parkingTone(parse(fee as Record<string, string>), NOW));
      expect(parkingMatchesFilter(
        parse(fee as Record<string, string>), { filter: 'conditional', includeUnverifiedFree: true },
        { arrivalMs: NOW, minStayMinutes: 60, nowMs: NOW },
      )).toBe(false);
      expect(matchesFeeFilter(info, evaluation, { filter: 'free', includeUnverifiedFree: true })).toBe(false);
    }
  });
});
