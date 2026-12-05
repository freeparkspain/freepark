import {
  addRecentPlace, coordinateTitle, isCoordinateTitle, isRecentPlace, makeRecentPlace, recentPlaceId,
  removeRecentPlace, sanitizeRecentPlaces,
} from '../utils/recentPlaces';
import { RECENT_PLACES_MAX, RECENT_PLACE_TITLE_MAX } from '../constants/recentPlaces';
import { RecentPlace, RecentPlaceInput } from '../types/recentPlaces';
import { mergePersistedSettings, useParkingStore } from '../store/useParkingStore';

// The store persists to AsyncStorage: use its in-memory mock (no `window` in
// node). ts-jest hoists this above the imports.
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'));

const LARIOS = { latitude: 36.72135, longitude: -4.42118 };
// ≈ 11 m north of LARIOS (0.0001° latitude).
const NEAR_LARIOS = { latitude: 36.72145, longitude: -4.42118 };
// ≈ 111 m north of LARIOS.
const FAR_FROM_LARIOS = { latitude: 36.72235, longitude: -4.42118 };

function place(input: RecentPlaceInput, usedAt: number): RecentPlace {
  const made = makeRecentPlace(input, usedAt);
  if (!made) throw new Error('invalid test place');
  return made;
}

describe('recent places: building entries', () => {
  it('ids follow the kind: coordinates for addresses and pins, the id for a parking', () => {
    expect(recentPlaceId('search', 36.721351, -4.421184)).toBe('search:36.72135,-4.42118');
    expect(recentPlaceId('pin', 36.721351, -4.421184)).toBe('pin:36.72135,-4.42118');
    expect(recentPlaceId('parking', 36.7, -4.4, 'w123')).toBe('parking:w123');
  });

  it('a title is never empty: coordinates stand in, long titles are cut', () => {
    expect(place({ kind: 'pin', title: '   ', ...LARIOS }, 1).title).toBe(coordinateTitle(LARIOS.latitude, LARIOS.longitude));
    expect(place({ kind: 'search', title: undefined, ...LARIOS }, 1).title).toBe('36.72135, -4.42118');
    expect(place({ kind: 'search', title: 'x'.repeat(500), ...LARIOS }, 1).title).toHaveLength(RECENT_PLACE_TITLE_MAX);
    expect(place({ kind: 'search', title: '  Calle   Larios  ', ...LARIOS }, 1).title).toBe('Calle Larios');
  });

  it('rejects impossible places (bad coordinates, a parking without id)', () => {
    expect(makeRecentPlace({ kind: 'pin', title: 'x', latitude: 91, longitude: 0 }, 1)).toBeNull();
    expect(makeRecentPlace({ kind: 'pin', title: 'x', latitude: Number.NaN, longitude: 0 }, 1)).toBeNull();
    expect(makeRecentPlace({ kind: 'parking', title: 'P', ...LARIOS }, 1)).toBeNull();
  });

  it('recognises coordinate titles', () => {
    expect(isCoordinateTitle('36.72135, -4.42118')).toBe(true);
    expect(isCoordinateTitle('Calle Larios 5')).toBe(false);
  });
});

describe('recent places: adding', () => {
  it('newest first', () => {
    let list: RecentPlace[] = [];
    list = addRecentPlace(list, place({ kind: 'search', title: 'A', ...LARIOS }, 1));
    list = addRecentPlace(list, place({ kind: 'search', title: 'B', ...FAR_FROM_LARIOS }, 2));
    expect(list.map((p) => p.title)).toEqual(['B', 'A']);
  });

  it('a choice within 30 m replaces the earlier entry and moves it to the top', () => {
    let list: RecentPlace[] = [];
    list = addRecentPlace(list, place({ kind: 'search', title: 'Calle Larios 5', ...LARIOS }, 1));
    list = addRecentPlace(list, place({ kind: 'search', title: 'Other', ...FAR_FROM_LARIOS }, 2));
    list = addRecentPlace(list, place({ kind: 'pin', title: 'Calle Larios 7', ...NEAR_LARIOS }, 3));
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ kind: 'pin', title: 'Calle Larios 7', usedAt: 3 });
    expect(list[1].title).toBe('Other');
  });

  it('keeps the nicer title: a real address beats a coordinate string', () => {
    let list: RecentPlace[] = [];
    list = addRecentPlace(list, place({ kind: 'pin', title: 'Calle Larios 5', ...LARIOS }, 1));
    list = addRecentPlace(list, place({ kind: 'pin', title: coordinateTitle(NEAR_LARIOS.latitude, NEAR_LARIOS.longitude), ...NEAR_LARIOS }, 2));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: 'Calle Larios 5', usedAt: 2 });
  });

  it('the same parking id replaces its entry, wherever its point is', () => {
    let list: RecentPlace[] = [];
    list = addRecentPlace(list, place({ kind: 'parking', title: 'Parking Larios', parkingId: 'w1', ...LARIOS }, 1));
    list = addRecentPlace(list, place({ kind: 'search', title: 'Far away', ...FAR_FROM_LARIOS }, 2));
    list = addRecentPlace(list, place({ kind: 'parking', title: 'Parking Larios', parkingId: 'w1', ...FAR_FROM_LARIOS }, 3));
    expect(list.filter((p) => p.parkingId === 'w1')).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'parking:w1', usedAt: 3 });
  });

  it('an address next to a parking stays its own entry', () => {
    let list: RecentPlace[] = [];
    list = addRecentPlace(list, place({ kind: 'parking', title: 'Parking Larios', parkingId: 'w1', ...LARIOS }, 1));
    list = addRecentPlace(list, place({ kind: 'search', title: 'Calle Larios 7', ...NEAR_LARIOS }, 2));
    expect(list).toHaveLength(2);
    expect(list.map((p) => p.kind)).toEqual(['search', 'parking']);
    expect(list[1]).toMatchObject({ id: 'parking:w1', parkingId: 'w1' });
  });

  it('a nearby choice of the same kind is merged', () => {
    let list: RecentPlace[] = [];
    list = addRecentPlace(list, place({ kind: 'search', title: 'Calle Larios 5', ...LARIOS }, 1));
    list = addRecentPlace(list, place({ kind: 'search', title: 'Calle Larios 7', ...NEAR_LARIOS }, 2));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: 'Calle Larios 7', usedAt: 2 });
  });

  it('different kinds saved at the very same point are one entry (parking wins)', () => {
    let list: RecentPlace[] = [];
    list = addRecentPlace(list, place({ kind: 'parking', title: 'Parking Larios', parkingId: 'w1', ...LARIOS }, 1));
    list = addRecentPlace(list, place({ kind: 'search', title: 'Calle Larios 7', ...LARIOS }, 2));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'parking:w1', kind: 'parking', usedAt: 2 });
  });

  it('two different parkings are never merged, however close', () => {
    let list: RecentPlace[] = [];
    list = addRecentPlace(list, place({ kind: 'parking', title: 'Street', parkingId: 'w1', ...LARIOS }, 1));
    list = addRecentPlace(list, place({ kind: 'parking', title: 'Garage', parkingId: 'w2', ...NEAR_LARIOS }, 2));
    expect(list.map((p) => p.id)).toEqual(['parking:w2', 'parking:w1']);
  });

  it(`keeps at most ${RECENT_PLACES_MAX}, dropping the oldest`, () => {
    let list: RecentPlace[] = [];
    for (let i = 0; i < RECENT_PLACES_MAX + 3; i++) {
      // 0.01° apart ≈ 1.1 km: all distinct places.
      list = addRecentPlace(list, place({ kind: 'search', title: `P${i}`, latitude: 36 + i * 0.01, longitude: -4.4 }, i));
    }
    expect(list).toHaveLength(RECENT_PLACES_MAX);
    expect(list[0].title).toBe(`P${RECENT_PLACES_MAX + 2}`);
    expect(list.some((p) => p.title === 'P0')).toBe(false);
  });

  it('removes one entry by id', () => {
    let list: RecentPlace[] = [];
    list = addRecentPlace(list, place({ kind: 'search', title: 'A', ...LARIOS }, 1));
    list = addRecentPlace(list, place({ kind: 'search', title: 'B', ...FAR_FROM_LARIOS }, 2));
    expect(removeRecentPlace(list, list[0].id).map((p) => p.title)).toEqual(['A']);
    expect(removeRecentPlace(list, 'nope')).toHaveLength(2);
  });
});

describe('recent places: stored data is untrusted', () => {
  const valid = place({ kind: 'search', title: 'Calle Larios 5', ...LARIOS }, 10);

  it('validates single entries', () => {
    expect(isRecentPlace(valid)).toBe(true);
    expect(isRecentPlace(null)).toBe(false);
    expect(isRecentPlace({ ...valid, kind: 'teleport' })).toBe(false);
    expect(isRecentPlace({ ...valid, title: '' })).toBe(false);
    expect(isRecentPlace({ ...valid, latitude: 200 })).toBe(false);
    expect(isRecentPlace({ ...valid, usedAt: 'yesterday' })).toBe(false);
    expect(isRecentPlace({ ...valid, kind: 'parking' })).toBe(false); // parking without id
  });

  it('keeps only valid entries and only known fields (never a fee status)', () => {
    const list = sanitizeRecentPlaces([
      { ...valid, feeStatus: 'confirmed_free' },
      'garbage',
      { id: 'x' },
    ]);
    expect(list).toEqual([valid]);
    expect(list?.[0]).not.toHaveProperty('feeStatus');
  });

  it('sorts newest first, drops duplicate ids and caps the list', () => {
    const older = { ...valid, usedAt: 1 };
    const many = Array.from({ length: RECENT_PLACES_MAX + 5 }, (_, i) => ({
      ...valid, id: `search:${i}`, latitude: 36 + i * 0.01, usedAt: 100 + i,
    }));
    const list = sanitizeRecentPlaces([older, valid, ...many]);
    expect(list).toHaveLength(RECENT_PLACES_MAX);
    expect(list?.[0].usedAt).toBe(100 + RECENT_PLACES_MAX + 4);
    expect(new Set(list?.map((p) => p.id)).size).toBe(list?.length);
  });

  it('not a list → null', () => {
    expect(sanitizeRecentPlaces({ 0: valid })).toBeNull();
    expect(sanitizeRecentPlaces(undefined)).toBeNull();
  });
});

describe('settings store: recent places', () => {
  const current = useParkingStore.getState();
  const saved = place({ kind: 'pin', title: 'Calle Larios 5', ...LARIOS }, 10);

  it('restores a valid stored list', () => {
    expect(mergePersistedSettings({ recentPlaces: [saved] }, current).recentPlaces).toEqual([saved]);
  });

  it('cleans a damaged stored list and ignores a non-list', () => {
    expect(mergePersistedSettings({ recentPlaces: [saved, 42, { bad: true }] }, current).recentPlaces).toEqual([saved]);
    expect(mergePersistedSettings({ recentPlaces: 'oops' }, current).recentPlaces).toEqual(current.recentPlaces);
    expect(mergePersistedSettings(undefined, current).recentPlaces).toEqual(current.recentPlaces);
  });

  it('add / remove / clear actions keep the list newest first', () => {
    const store = useParkingStore.getState();
    store.clearRecentPlaces();
    store.addRecentPlace({ kind: 'search', title: 'A', ...LARIOS });
    store.addRecentPlace({ kind: 'search', title: 'B', ...FAR_FROM_LARIOS });
    store.addRecentPlace({ kind: 'parking', title: 'P', ...LARIOS }); // no parkingId → ignored
    expect(useParkingStore.getState().recentPlaces.map((p) => p.title)).toEqual(['B', 'A']);
    store.removeRecentPlace(useParkingStore.getState().recentPlaces[0].id);
    expect(useParkingStore.getState().recentPlaces.map((p) => p.title)).toEqual(['A']);
    store.clearRecentPlaces();
    expect(useParkingStore.getState().recentPlaces).toEqual([]);
  });
});
