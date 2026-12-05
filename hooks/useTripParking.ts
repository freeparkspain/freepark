import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { FeeFilterOptions } from '../shared/parking/eligibility';
import { TRIP_PARKING_CONFIG } from '../constants/tripParking';
import {
  BackendCandidateSource,
  FallbackCandidateSource,
  LocalCandidateSource,
  TripCandidateSource,
} from '../services/parking/tripCandidates';
import { freeParkApi } from '../services/api/freeparkApi';
import { getCachedParkings, loadAreaIntoCache } from './useMapParkings';
import { OsmParking } from '../types/parking';
import { UseNavigation } from './useNavigation';
import {
  ParkingChoice,
  TripNavigationKind,
  TripParkingController,
  TripPlan,
  TripSnapshot,
} from '../navigation/tripParkingController';

export type { TripParkingStatus, RecommendationTier, TripPlan, ParkingChoice } from '../navigation/tripParkingController';

// ─── useTripParking — the trip assistant ─────────────────────────────────────
// Thin React binding around TripParkingController: effects forward the
// navigation session, route and settings; rendering reads an immutable
// snapshot; actions drive the trip ("Drive to this parking", "Next parking",
// "Back to destination", "End trip").

export interface TripParkingView extends TripSnapshot {
  /** Call right before starting navigation to a chosen destination. */
  beginTrip:         (plan: TripPlan) => void;
  goToRecommended:   () => Promise<void>;
  nextParking:       () => Promise<void>;
  backToDestination: () => Promise<void>;
  searchNow:         () => void;
  /** Drive to a parking the driver picked (map tap / option), keeping the trip. */
  chooseParking:     (choice: ParkingChoice) => Promise<void>;
  endTrip:           () => void;
  parkingFor:        (id: string) => OsmParking | null;
}

function defaultSource(): TripCandidateSource {
  const local = new LocalCandidateSource(
    getCachedParkings,
    // Without a server, load the destination area ONCE per trip — into the map
    // cache, so the same request also draws the zones there.
    loadAreaIntoCache,
    freeParkApi.configured ? null : 'No FreePark server configured — suggestions use OpenStreetMap data.',
  );
  return freeParkApi.configured
    ? new FallbackCandidateSource(new BackendCandidateSource(freeParkApi), local)
    : local;
}

function navigationKind(kind: UseNavigation['state']['kind']): TripNavigationKind {
  switch (kind) {
    case 'navigating': return 'navigating';
    case 'arrived':    return 'arrived';
    case 'error':      return 'error';
    case 'idle':       return 'idle';
    default:           return 'starting';
  }
}

export function useTripParking(params: {
  nav: UseNavigation;
  filter: FeeFilterOptions;
  minStayMinutes: number;
  voiceEnabled: boolean;
  source?: TripCandidateSource;
}): TripParkingView {
  const { nav, minStayMinutes, voiceEnabled } = params;
  const [controller] = useState(() => new TripParkingController(params.source ?? defaultSource(), TRIP_PARKING_CONFIG));

  // During a trip "all" means: look for FREE parking. An explicit paid /
  // conditional choice is respected.
  const tripFilter = params.filter.filter === 'all' ? 'free' : params.filter.filter;
  const includeUnverifiedFree = params.filter.includeUnverifiedFree;

  const { announce, changeDestination, stop, setArrivalMessage } = nav;
  useEffect(() => {
    controller.setPort({ announce, changeDestination, stop, setArrivalMessage });
  }, [controller, announce, changeDestination, stop, setArrivalMessage]);

  useEffect(() => {
    controller.setSettings({
      filter: { filter: tripFilter, includeUnverifiedFree },
      minStayMinutes,
      voiceEnabled,
    });
  }, [controller, tripFilter, includeUnverifiedFree, minStayMinutes, voiceEnabled]);

  useEffect(() => {
    controller.setRoute(nav.route?.points ?? null, nav.routeRevision);
  }, [controller, nav.route, nav.routeRevision]);

  const navState = nav.state;
  const sessionRevision = nav.sessionRevision;
  const routeRevision = nav.routeRevision;
  const destination = nav.destination;
  useEffect(() => {
    const navigating = navState.kind === 'navigating';
    controller.onNavigation({
      sessionRevision,
      kind: navigationKind(navState.kind),
      destination,
      travelledMeters: navigating ? navState.travelledMeters : 0,
      remainingDistanceMeters: navigating ? navState.remainingDistanceMeters : 0,
      remainingDurationSeconds: navigating ? navState.remainingDurationSeconds : 0,
      routeRevision,
    });
  }, [controller, navState, sessionRevision, routeRevision, destination]);

  useEffect(() => () => controller.dispose(), [controller]);

  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return useMemo(() => ({
    ...snapshot,
    beginTrip: controller.beginTrip,
    goToRecommended: controller.goToRecommended,
    nextParking: controller.nextParking,
    backToDestination: controller.backToDestination,
    searchNow: controller.searchNow,
    chooseParking: controller.chooseParking,
    endTrip: controller.endTrip,
    parkingFor: controller.parkingFor,
  }), [snapshot, controller]);
}
