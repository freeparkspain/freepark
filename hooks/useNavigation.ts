import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, AppStateStatus } from 'react-native';
import { LatLng } from '../types/parking';
import {
  LocationSample,
  NavigationError,
  NavigationProgress,
  NavigationRoute,
  NavigationState,
} from '../types/navigation';
import { NAVIGATION_CONFIG } from '../constants/navigation';
import { NavigationEngine } from '../navigation/navigationEngine';
import { NavigationSessionGuard } from '../navigation/navigationSession';
import { RerouteController } from '../navigation/rerouteController';
import { VoiceGuidanceManager } from '../navigation/voiceGuidanceManager';
import { ExpoLocationProvider, LocationProvider } from '../navigation/locationProvider';
import { etaEpochMs } from '../navigation/format';
import { isFreshLocationSample, isValidLocationSample } from '../navigation/locationValidation';
import { isUsablePreparedNavigationRoute } from '../navigation/services/routeValidator';
import { GpsStatus, classifyGps, shouldRestartWatchOnResume } from '../navigation/gpsHealth';
import { GPS_HEALTH_CONFIG } from '../constants/tripParking';
import {
  createDefaultNavigationRepository,
  NavigationRepository,
} from '../services/navigation/navigationRepository';

// ─── useNavigation — the turn-by-turn "ViewModel" ─────────────────────────────
// Owns the navigation session lifecycle and glues the pure engine to live GPS,
// voice and the routing repository. All heavy logic lives in the injected,
// unit-tested collaborators; this hook only orchestrates them and exposes a
// small, explicit surface + a NavigationState to render. No business rules,
// no direct expo-location/expo-speech calls here.

export interface UseNavigation {
  state:       NavigationState;
  route:       NavigationRoute | null;
  location:    LocationSample | null;
  destination: LatLng | null;
  isActive:    boolean;
  /** Increments for every explicit user start/restart. */
  sessionRevision: number;
  /** Increments whenever a new native route should be rendered. */
  routeRevision:   number;
  start:        (destination: LatLng) => Promise<void>;
  startPrepared: (destination: LatLng, route: NavigationRoute) => Promise<void>;
  /** Re-route the RUNNING session to a new destination (e.g. a chosen parking). */
  changeDestination: (destination: LatLng) => Promise<boolean>;
  stop:         () => void;
  toggleMute:   () => void;
  /** Persistent voice setting; navigation keeps running when off. */
  setVoiceEnabled: (enabled: boolean) => void;
  /** Phrase spoken on arrival (the trip assistant knows if it is a parking). */
  setArrivalMessage: (text: string) => void;
  /** Speak an informational event (throttled, respects mute/settings). */
  announce:     (key: string, text: string, options?: AnnounceOptions) => void;
  setFollowing: (following: boolean) => void;
  recenter:     () => void;
}

export interface AnnounceOptions {
  cooldownMs?:    number;
  category?:      string;
  categoryGapMs?: number;
}

export function useNavigation(deps?: {
  repository?: NavigationRepository;
  locationProvider?: LocationProvider;
  voice?: VoiceGuidanceManager;
}): UseNavigation {
  const config = NAVIGATION_CONFIG;

  // Long-lived collaborators (created once).
  const repositoryRef = useRef<NavigationRepository>(
    deps?.repository ?? createDefaultNavigationRepository(),
  );
  const providerRef = useRef<LocationProvider>(
    deps?.locationProvider ?? new ExpoLocationProvider(),
  );
  const voiceRef = useRef<VoiceGuidanceManager>(deps?.voice ?? new VoiceGuidanceManager());

  // Per-session mutable state (refs so async callbacks always read fresh values).
  const engineRef           = useRef<NavigationEngine | null>(null);
  const rerouteRef          = useRef<RerouteController | null>(null);
  const destinationRef      = useRef<LatLng | null>(null);
  const travelledRef        = useRef(0);
  const sessionGuardRef     = useRef(new NavigationSessionGuard());
  const routeAbortRef       = useRef<AbortController | null>(null);
  // Monotonic id shared by the initial fetch and every reroute: only the newest
  // request may commit a route, so a slow/stale response can't clobber a fresher
  // one even if its abort didn't fire in time (latest-request-wins).
  const routeRequestIdRef   = useRef(0);
  const rerouteInFlightRef  = useRef(false);
  const isFollowingRef      = useRef(true);
  const isMutedRef          = useRef(false);
  const isReroutingRef      = useRef(false);
  const activeRef           = useRef(false);
  // GPS watchdog: when the last valid fix ARRIVED (device clock) and its accuracy.
  const lastFixAtRef        = useRef<number | null>(null);
  const lastAccuracyRef     = useRef<number | null>(null);
  const gpsStatusRef        = useRef<GpsStatus>('ok');
  const sessionIdRef        = useRef<number | null>(null);
  const lastPositionRef     = useRef<LatLng | null>(null);
  const arrivalMessageRef   = useRef('You have arrived at your destination');
  // One watcher restart per GPS-loss episode (see the watchdog below).
  const lostSinceRef        = useRef<number | null>(null);
  const restartedForLossRef = useRef(false);

  const [state, setStateRaw]     = useState<NavigationState>({ kind: 'idle' });
  const stateRef                 = useRef<NavigationState>({ kind: 'idle' });
  const [route, setRoute]        = useState<NavigationRoute | null>(null);
  const [location, setLocation]  = useState<LocationSample | null>(null);
  const [destination, setDestination] = useState<LatLng | null>(null);
  const [sessionRevision, setSessionRevision] = useState(0);
  const [routeRevision, setRouteRevision] = useState(0);

  const apply = useCallback((s: NavigationState) => {
    stateRef.current = s;
    setStateRaw(s);
  }, []);

  const buildNavigating = useCallback((progress: NavigationProgress): NavigationState => {
    const upcoming = progress.upcomingStep;
    return {
      kind: 'navigating',
      currentInstruction:           upcoming?.instruction ?? 'Follow the route',
      streetName:                   upcoming?.streetName ?? null,
      distanceToNextManeuverMeters: progress.distanceToNextManeuverMeters,
      remainingDistanceMeters:      progress.remainingDistanceMeters,
      remainingDurationSeconds:     progress.remainingDurationSeconds,
      etaEpochMs:                   etaEpochMs(progress.remainingDurationSeconds),
      maneuverType:                 upcoming?.maneuverType ?? 'continue',
      maneuverModifier:             upcoming?.maneuverModifier ?? null,
      isMuted:                      isMutedRef.current,
      isFollowingUser:              isFollowingRef.current,
      isRerouting:                  isReroutingRef.current,
      travelledMeters:              progress.travelledMeters,
      gpsStatus:                    gpsStatusRef.current,
    };
  }, []);

  const teardown = useCallback(() => {
    activeRef.current = false;
    sessionGuardRef.current.invalidate();
    // Invalidate even a repository that does not honour AbortSignal.
    routeRequestIdRef.current++;
    routeAbortRef.current?.abort();
    routeAbortRef.current = null;
    engineRef.current = null;
    rerouteRef.current = null;
    rerouteInFlightRef.current = false;
    isReroutingRef.current = false;
    voiceRef.current.dispose();
  }, []);

  const applyRoute = useCallback((newRoute: NavigationRoute) => {
    engineRef.current = new NavigationEngine(newRoute, config);
    travelledRef.current = 0;
    voiceRef.current.reset();
    setRoute(newRoute);
    setRouteRevision((revision) => revision + 1);
  }, [config]);

  const finishArrived = useCallback((sessionId: number) => {
    if (!sessionGuardRef.current.isCurrent(sessionId)) return;
    const dest = destinationRef.current;
    teardown();
    // Announce after teardown, whose dispose() intentionally stops any stale
    // maneuver prompt. Otherwise the arrival phrase is cancelled immediately.
    voiceRef.current.announceNow(arrivalMessageRef.current);
    if (dest) apply({ kind: 'arrived', destination: dest });
  }, [apply, teardown]);

  const triggerReroute = useCallback(async (sample: LocationSample, sessionId: number) => {
    if (
      !sessionGuardRef.current.isCurrent(sessionId) ||
      rerouteInFlightRef.current ||
      !destinationRef.current
    ) return;
    rerouteInFlightRef.current = true;
    isReroutingRef.current = true;
    rerouteRef.current?.markRerouted(sample.timestampMs);
    if (stateRef.current.kind === 'navigating') {
      apply({ ...stateRef.current, isRerouting: true });
    }

    routeAbortRef.current?.abort();
    const ctrl = new AbortController();
    routeAbortRef.current = ctrl;
    const reqId = ++routeRequestIdRef.current;

    try {
      const fresh = await repositoryRef.current.getRoute(
        sample.position,
        destinationRef.current,
        ctrl.signal,
      );
      if (
        routeRequestIdRef.current !== reqId ||
        !activeRef.current ||
        !sessionGuardRef.current.isCurrent(sessionId)
      ) return;
      applyRoute(fresh);
      voiceRef.current.announceNow('Route recalculated');
    } catch (err) {
      // Aborted (superseded) or failed — keep guiding on the existing route.
      if (err instanceof Error && err.name === 'AbortError') return;
      voiceRef.current.announceEvent('reroute-failed', 'Could not recalculate the route');
    } finally {
      if (sessionGuardRef.current.isCurrent(sessionId)) {
        if (routeAbortRef.current === ctrl) routeAbortRef.current = null;
        rerouteInFlightRef.current = false;
        isReroutingRef.current = false;
        if (stateRef.current.kind === 'navigating') {
          apply({ ...stateRef.current, isRerouting: false });
        }
      }
    }
  }, [apply, applyRoute]);

  const handleSample = useCallback((sample: LocationSample, sessionId: number) => {
    if (
      !sessionGuardRef.current.isCurrent(sessionId) ||
      !isValidLocationSample(sample)
    ) return;
    const engine = engineRef.current;
    if (!activeRef.current || !engine) return;

    lastFixAtRef.current = Date.now();
    lastAccuracyRef.current = sample.accuracyMeters;
    lastPositionRef.current = sample.position;
    const health = classifyGps(lastFixAtRef.current, sample.accuracyMeters, Date.now(), GPS_HEALTH_CONFIG);
    if (gpsStatusRef.current === 'lost' && health !== 'lost') {
      voiceRef.current.announceEvent('gps-restored', 'GPS signal restored');
    }
    gpsStatusRef.current = health;

    setLocation(sample);

    const progress = engine.computeProgress(sample.position, travelledRef.current);
    travelledRef.current = progress.travelledMeters;

    if (progress.hasArrived) {
      finishArrived(sessionId);
      return;
    }

    // Voice: announce the upcoming maneuver (skip while a reroute is resolving).
    if (progress.upcomingStep && !isReroutingRef.current) {
      voiceRef.current.maybeAnnounce(
        progress.currentStepIndex + 1,           // stable key for the upcoming maneuver
        progress.upcomingStep.instruction,
        progress.distanceToNextManeuverMeters,
        sample.speedMps,
      );
    }

    apply(buildNavigating(progress));

    // Reroute only on confirmed off-route with usable GPS accuracy.
    const accuracyOk =
      sample.accuracyMeters == null || sample.accuracyMeters <= config.maxUsableAccuracyMeters;
    const offRoute = progress.isOffRoute && accuracyOk;
    if (rerouteRef.current?.update(offRoute, sample.timestampMs)) {
      void triggerReroute(sample, sessionId);
    }
  }, [apply, buildNavigating, config.maxUsableAccuracyMeters, finishArrived, triggerReroute]);

  const onLocationError = useCallback((err: NavigationError, sessionId: number) => {
    if (!sessionGuardRef.current.isCurrent(sessionId)) return;
    // Expo's watcher error callback is used for setup/service failures, not for
    // ordinary accuracy fluctuations. Continuing would leave a route UI with no
    // live car updates, so terminate this session and offer Retry.
    teardown();
    apply({ kind: 'error', message: err.message, recoverable: err.recoverable, reason: err.reason });
  }, [apply, teardown]);

  const startWatching = useCallback(async (sessionId: number) => {
    try {
      const stopWatch = await providerRef.current.watch(
        (sample) => handleSample(sample, sessionId),
        (error) => onLocationError(error, sessionId),
      );
      sessionGuardRef.current.adoptWatch(sessionId, stopWatch);
    } catch {
      onLocationError(
        new NavigationError('Could not start live location tracking', true),
        sessionId,
      );
    }
  }, [handleSample, onLocationError]);

  const startInternal = useCallback(async (
    dest: LatLng,
    preparedRoute: NavigationRoute | null,
  ) => {
    teardown();
    const sessionId = sessionGuardRef.current.begin();
    sessionIdRef.current = sessionId;
    lastFixAtRef.current = null;
    lastAccuracyRef.current = null;
    lastPositionRef.current = null;
    gpsStatusRef.current = 'ok';
    lostSinceRef.current = null;
    restartedForLossRef.current = false;
    setSessionRevision((revision) => revision + 1);
    activeRef.current = true;
    destinationRef.current = dest;
    setDestination(dest);
    setLocation(null);
    travelledRef.current = 0;
    isMutedRef.current = false;
    isFollowingRef.current = true;
    isReroutingRef.current = false;
    voiceRef.current.setMuted(false);
    voiceRef.current.reset();
    rerouteRef.current = new RerouteController(config);
    setRoute(null);

    apply({ kind: 'requestingLocation' });
    const granted = await providerRef.current.ensurePermission();
    if (!sessionGuardRef.current.isCurrent(sessionId)) return;
    if (!granted) {
      activeRef.current = false;
      sessionGuardRef.current.complete(sessionId);
      apply({ kind: 'error', message: 'Location access is off for FreePark. Allow it in Settings', recoverable: true, reason: 'permission' });
      return;
    }

    const current = await providerRef.current.getCurrent();
    if (!sessionGuardRef.current.isCurrent(sessionId)) return;
    if (!current || !isFreshLocationSample(current, Date.now())) {
      const servicesOn = providerRef.current.servicesEnabled
        ? await providerRef.current.servicesEnabled()
        : true;
      if (!sessionGuardRef.current.isCurrent(sessionId)) return;
      activeRef.current = false;
      sessionGuardRef.current.complete(sessionId);
      apply(servicesOn
        ? { kind: 'error', message: 'Could not determine your location. Move to open sky and retry', recoverable: true, reason: 'no_fix' }
        : { kind: 'error', message: 'Location services are off. Turn them on in Settings', recoverable: true, reason: 'location_off' });
      return;
    }
    setLocation(current);
    lastFixAtRef.current = Date.now();
    lastAccuracyRef.current = current.accuracyMeters;
    lastPositionRef.current = current.position;

    apply({ kind: 'buildingRoute' });
    const preparedIsUsable = isUsablePreparedNavigationRoute(preparedRoute);
    let initial: NavigationRoute;

    if (preparedIsUsable) {
      initial = preparedRoute!;
    } else {
      routeAbortRef.current?.abort();
      const ctrl = new AbortController();
      routeAbortRef.current = ctrl;
      const reqId = ++routeRequestIdRef.current;
      try {
        initial = await repositoryRef.current.getRoute(current.position, dest, ctrl.signal);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        if (
          routeRequestIdRef.current !== reqId ||
          !sessionGuardRef.current.isCurrent(sessionId)
        ) return;
        activeRef.current = false;
        sessionGuardRef.current.complete(sessionId);
        const message = err instanceof NavigationError ? err.message : 'Could not build the route';
        const recoverable = err instanceof NavigationError ? err.recoverable : true;
        apply({ kind: 'error', message, recoverable });
        return;
      }
      if (routeRequestIdRef.current !== reqId) return;
      if (routeAbortRef.current === ctrl) routeAbortRef.current = null;
    }

    if (!activeRef.current || !sessionGuardRef.current.isCurrent(sessionId)) return;

    applyRoute(initial);
    const progress = engineRef.current!.computeProgress(current.position, 0);
    travelledRef.current = progress.travelledMeters;
    apply(buildNavigating(progress));
    voiceRef.current.announceEvent('nav-start', 'Navigation started', { cooldownMs: 5_000 });

    await startWatching(sessionId);
  }, [apply, applyRoute, buildNavigating, config, startWatching, teardown]);

  const start = useCallback(
    (dest: LatLng) => startInternal(dest, null),
    [startInternal],
  );

  const startPrepared = useCallback(
    (dest: LatLng, preparedRoute: NavigationRoute) => startInternal(dest, preparedRoute),
    [startInternal],
  );

  const changeDestination = useCallback(async (dest: LatLng): Promise<boolean> => {
    const sessionId = sessionIdRef.current;
    const from = lastPositionRef.current;
    if (!activeRef.current || sessionId === null || !sessionGuardRef.current.isCurrent(sessionId) || !from) {
      await startInternal(dest, null);
      return stateRef.current.kind === 'navigating';
    }
    const previous = destinationRef.current;
    routeAbortRef.current?.abort();
    const ctrl = new AbortController();
    routeAbortRef.current = ctrl;
    const reqId = ++routeRequestIdRef.current;
    isReroutingRef.current = true;
    if (stateRef.current.kind === 'navigating') apply({ ...stateRef.current, isRerouting: true });
    try {
      const fresh = await repositoryRef.current.getRoute(from, dest, ctrl.signal);
      if (routeRequestIdRef.current !== reqId || !activeRef.current || !sessionGuardRef.current.isCurrent(sessionId)) {
        return false;
      }
      destinationRef.current = dest;
      setDestination(dest);
      rerouteRef.current?.reset();
      applyRoute(fresh);
      voiceRef.current.announceNow('Heading to the selected parking');
      return true;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return false;
      destinationRef.current = previous;
      voiceRef.current.announceEvent('retarget-failed', 'Could not build a route to that parking');
      return false;
    } finally {
      if (sessionGuardRef.current.isCurrent(sessionId)) {
        if (routeAbortRef.current === ctrl) routeAbortRef.current = null;
        isReroutingRef.current = false;
        if (stateRef.current.kind === 'navigating') apply({ ...stateRef.current, isRerouting: false });
      }
    }
  }, [apply, applyRoute, startInternal]);

  const stop = useCallback(() => {
    teardown();
    setRoute(null);
    setLocation(null);
    setDestination(null);
    destinationRef.current = null;
    apply({ kind: 'idle' });
  }, [apply, teardown]);

  const toggleMute = useCallback(() => {
    isMutedRef.current = !isMutedRef.current;
    voiceRef.current.setMuted(isMutedRef.current);
    if (stateRef.current.kind === 'navigating') {
      apply({ ...stateRef.current, isMuted: isMutedRef.current });
    }
  }, [apply]);

  const setFollowing = useCallback((following: boolean) => {
    if (isFollowingRef.current === following) return;
    isFollowingRef.current = following;
    if (stateRef.current.kind === 'navigating') {
      apply({ ...stateRef.current, isFollowingUser: following });
    }
  }, [apply]);

  const recenter = useCallback(() => setFollowing(true), [setFollowing]);

  const setVoiceEnabled = useCallback((enabled: boolean) => {
    voiceRef.current.setEnabled(enabled);
  }, []);

  const setArrivalMessage = useCallback((text: string) => {
    arrivalMessageRef.current = text;
  }, []);

  const announce = useCallback((key: string, text: string, options?: AnnounceOptions) => {
    if (!activeRef.current) return;
    voiceRef.current.announceEvent(key, text, options);
  }, []);

  const isActive = state.kind !== 'idle';

  // GPS watchdog: surface lost/weak signal while navigating.
  useEffect(() => {
    if (!isActive) return;
    const timer = setInterval(() => {
      if (!activeRef.current || stateRef.current.kind !== 'navigating') return;
      const now = Date.now();
      const health = classifyGps(lastFixAtRef.current, lastAccuracyRef.current, now, GPS_HEALTH_CONFIG);
      if (health === 'lost') {
        lostSinceRef.current = lostSinceRef.current ?? now;
        // A watcher that went silent (OS hiccup, tunnel exit) is restarted
        // once per loss episode instead of waiting forever.
        const sessionId = sessionIdRef.current;
        if (!restartedForLossRef.current && sessionId !== null
            && now - lostSinceRef.current >= GPS_HEALTH_CONFIG.restartWatchAfterLostMs) {
          restartedForLossRef.current = true;
          void startWatching(sessionId);
        }
      } else {
        lostSinceRef.current = null;
        restartedForLossRef.current = false;
      }
      if (health === gpsStatusRef.current) return;
      if (health === 'lost') voiceRef.current.announceEvent('gps-lost', 'GPS signal lost. Guidance continues when it returns');
      gpsStatusRef.current = health;
      apply({ ...stateRef.current, gpsStatus: health });
    }, GPS_HEALTH_CONFIG.checkIntervalMs);
    return () => clearInterval(timer);
  }, [isActive, apply, startWatching]);

  // App lifecycle: FreePark only tracks location in the foreground. When the
  // app returns mid-trip and no fix arrives shortly, the watcher is restarted.
  useEffect(() => {
    if (!isActive) return;
    let resumeTimer: ReturnType<typeof setTimeout> | null = null;
    const onChange = (next: AppStateStatus) => {
      if (resumeTimer) clearTimeout(resumeTimer);
      if (next !== 'active') return;
      resumeTimer = setTimeout(() => {
        const sessionId = sessionIdRef.current;
        if (!activeRef.current || sessionId === null || !sessionGuardRef.current.isCurrent(sessionId)) return;
        if (shouldRestartWatchOnResume(lastFixAtRef.current, Date.now(), GPS_HEALTH_CONFIG.resumeGraceMs)) {
          void startWatching(sessionId);
        }
      }, GPS_HEALTH_CONFIG.resumeGraceMs);
    };
    const subscription = AppState.addEventListener('change', onChange);
    return () => {
      if (resumeTimer) clearTimeout(resumeTimer);
      subscription.remove();
    };
  }, [isActive, startWatching]);

  // Clean up GPS/TTS/coroutines on unmount — no leaks.
  useEffect(() => () => teardown(), [teardown]);

  return {
    state,
    route,
    location,
    destination,
    isActive,
    sessionRevision,
    routeRevision,
    start,
    startPrepared,
    changeDestination,
    stop,
    toggleMute,
    setVoiceEnabled,
    setArrivalMessage,
    announce,
    setFollowing,
    recenter,
  };
}
