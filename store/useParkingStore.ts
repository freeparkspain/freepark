import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ParkingSpot } from '../types/parking';
import { FeeFilter, isFeeFilter } from '../shared/parking/eligibility';
import {
  MapDisplay, ParkingKindGroup, PARKING_KIND_GROUPS, isMapDisplay, isParkingKindGroup,
} from '../constants/mapDisplay';
import { RecentPlace, RecentPlaceInput } from '../types/recentPlaces';
import {
  addRecentPlace as withRecentPlace, makeRecentPlace, removeRecentPlace as withoutRecentPlace, sanitizeRecentPlaces,
} from '../utils/recentPlaces';
import { LanguageSetting, isLanguageSetting } from '../i18n/languages';
import spotsData from '../data/parkingSpots.json';

// Single flat store. Map data itself lives in hooks/useMapParkings (module
// caches); this store holds user choices: the fee filter, how parkings are
// drawn, which kinds are shown, voice settings, the parked car and the recent
// places, persisted across launches ON THIS PHONE ONLY (nothing is sent
// anywhere). `spots`/`selectedSpot` are the legacy static dataset (see README
// "Known Legacy / Unused Code").

interface ParkingState {
  spots: ParkingSpot[];
  selectedSpot: ParkingSpot | null;
  /** Which parkings the map and trip recommendations show. */
  feeFilter: FeeFilter;
  /** Also count free claims nobody has verified (e.g. OSM fee=no). */
  includeUnverifiedFree: boolean;
  /** Free windows shorter than this are not offered as "free". */
  minStayMinutes: number;
  /** Master switch for spoken guidance (persisted). */
  voiceEnabled: boolean;
  /** Spoken parking suggestions during a trip (persisted). */
  parkingVoiceEnabled: boolean;
  /** Draw parkings as zones (areas / kerb lines) or as "P" markers. */
  mapDisplay: MapDisplay;
  /** Parking kinds the user switched off in the "Type" filter. */
  hiddenKinds: ParkingKindGroup[];
  /** Where the user said they left the car (one point, on this device only). */
  parkedCar: ParkedCar | null;
  /** Places the user chose (searched address, dropped pin, parking), newest
   *  first. Never holds a fee status — that would go stale. */
  recentPlaces: RecentPlace[];
  /** Language of texts and voice; 'auto' follows the phone. */
  language: LanguageSetting;
  setSelectedSpot: (spot: ParkingSpot | null) => void;
  setFeeFilter: (filter: FeeFilter) => void;
  setIncludeUnverifiedFree: (include: boolean) => void;
  setMinStayMinutes: (minutes: number) => void;
  setVoiceEnabled: (enabled: boolean) => void;
  setParkingVoiceEnabled: (enabled: boolean) => void;
  setMapDisplay: (display: MapDisplay) => void;
  /** Show / hide one kind; the last visible kind cannot be hidden. */
  toggleKind: (kind: ParkingKindGroup) => void;
  setParkedCar: (car: ParkedCar | null) => void;
  /** Records a chosen place (moves an existing one to the top). */
  addRecentPlace: (place: RecentPlaceInput) => void;
  removeRecentPlace: (id: string) => void;
  clearRecentPlaces: () => void;
  setLanguage: (language: LanguageSetting) => void;
}

export interface ParkedCar {
  latitude:  number;
  longitude: number;
  /** Parking / street name shown with the car marker. */
  label:     string;
  savedAt:   number;
}

export function isParkedCar(value: unknown): value is ParkedCar {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.latitude === 'number' && Math.abs(v.latitude) <= 90
    && typeof v.longitude === 'number' && Math.abs(v.longitude) <= 180
    && typeof v.label === 'string' && v.label.length <= 200
    && typeof v.savedAt === 'number' && Number.isFinite(v.savedAt);
}

type PersistedSettings = Pick<
  ParkingState,
  | 'feeFilter' | 'includeUnverifiedFree' | 'minStayMinutes' | 'voiceEnabled' | 'parkingVoiceEnabled'
  | 'mapDisplay' | 'hiddenKinds' | 'parkedCar' | 'recentPlaces' | 'language'
>;

/** Hidden kinds after toggling one — never all of them. Pure, for tests. */
export function toggledHiddenKinds(hidden: readonly ParkingKindGroup[], kind: ParkingKindGroup): ParkingKindGroup[] {
  if (hidden.includes(kind)) return hidden.filter((k) => k !== kind);
  const next = [...hidden, kind];
  return next.length >= PARKING_KIND_GROUPS.length ? [...hidden] : next;
}

const MIN_STAY_OPTIONS = [15, 30, 60, 120, 240] as const;
export const MIN_STAY_CHOICES: readonly number[] = MIN_STAY_OPTIONS;

export const useParkingStore = create<ParkingState>()(
  persist(
    (set) => ({
      spots: spotsData as ParkingSpot[],
      selectedSpot: null,
      feeFilter: 'all',
      includeUnverifiedFree: false,
      minStayMinutes: 60,
      voiceEnabled: true,
      parkingVoiceEnabled: true,
      mapDisplay: 'zones',
      hiddenKinds: [],
      parkedCar: null,
      recentPlaces: [],
      language: 'auto',
      setSelectedSpot: (spot) => set({ selectedSpot: spot }),
      setFeeFilter: (feeFilter) => set({ feeFilter }),
      setIncludeUnverifiedFree: (includeUnverifiedFree) => set({ includeUnverifiedFree }),
      setMinStayMinutes: (minStayMinutes) => set({ minStayMinutes }),
      setVoiceEnabled: (voiceEnabled) => set({ voiceEnabled }),
      setParkingVoiceEnabled: (parkingVoiceEnabled) => set({ parkingVoiceEnabled }),
      setMapDisplay: (mapDisplay) => set({ mapDisplay }),
      toggleKind: (kind) => set((state) => ({ hiddenKinds: toggledHiddenKinds(state.hiddenKinds, kind) })),
      setParkedCar: (parkedCar) => set({ parkedCar }),
      addRecentPlace: (input) => {
        const place = makeRecentPlace(input, Date.now());
        if (!place) return;
        set((state) => ({ recentPlaces: withRecentPlace(state.recentPlaces, place) }));
      },
      removeRecentPlace: (id) => set((state) => ({ recentPlaces: withoutRecentPlace(state.recentPlaces, id) })),
      clearRecentPlaces: () => set({ recentPlaces: [] }),
      setLanguage: (language) => set({ language }),
    }),
    {
      name: 'freepark-settings-v1',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state): PersistedSettings => ({
        feeFilter: state.feeFilter,
        includeUnverifiedFree: state.includeUnverifiedFree,
        minStayMinutes: state.minStayMinutes,
        voiceEnabled: state.voiceEnabled,
        parkingVoiceEnabled: state.parkingVoiceEnabled,
        mapDisplay: state.mapDisplay,
        hiddenKinds: state.hiddenKinds,
        parkedCar: state.parkedCar,
        recentPlaces: state.recentPlaces,
        language: state.language,
      }),
      merge: mergePersistedSettings,
    },
  ),
);

/** Persisted data is untrusted: keep only well-formed values. Pure, for tests. */
export function mergePersistedSettings<T extends ParkingState>(persisted: unknown, current: T): T {
  const saved = (persisted ?? {}) as Partial<Record<keyof PersistedSettings, unknown>>;
  return {
    ...current,
    feeFilter: isFeeFilter(saved.feeFilter) ? saved.feeFilter : current.feeFilter,
    includeUnverifiedFree: typeof saved.includeUnverifiedFree === 'boolean' ? saved.includeUnverifiedFree : current.includeUnverifiedFree,
    minStayMinutes: typeof saved.minStayMinutes === 'number' && MIN_STAY_CHOICES.includes(saved.minStayMinutes)
      ? saved.minStayMinutes
      : current.minStayMinutes,
    voiceEnabled: typeof saved.voiceEnabled === 'boolean' ? saved.voiceEnabled : current.voiceEnabled,
    parkingVoiceEnabled: typeof saved.parkingVoiceEnabled === 'boolean' ? saved.parkingVoiceEnabled : current.parkingVoiceEnabled,
    mapDisplay: isMapDisplay(saved.mapDisplay) ? saved.mapDisplay : current.mapDisplay,
    hiddenKinds: sanitizeHiddenKinds(saved.hiddenKinds) ?? current.hiddenKinds,
    parkedCar: isParkedCar(saved.parkedCar) ? saved.parkedCar : null,
    recentPlaces: sanitizeRecentPlaces(saved.recentPlaces) ?? current.recentPlaces,
    language: isLanguageSetting(saved.language) ? saved.language : current.language,
  };
}

function sanitizeHiddenKinds(value: unknown): ParkingKindGroup[] | null {
  if (!Array.isArray(value)) return null;
  const kinds = Array.from(new Set(value.filter(isParkingKindGroup)));
  return kinds.length < PARKING_KIND_GROUPS.length ? kinds : null;
}

/** Derived selector — legacy static spots filtered by the free filter. */
export const useFilteredSpots = (): ParkingSpot[] => {
  const spots = useParkingStore((s) => s.spots);
  const feeFilter = useParkingStore((s) => s.feeFilter);
  return feeFilter === 'free' ? spots.filter((s) => s.type === 'free') : spots;
};
