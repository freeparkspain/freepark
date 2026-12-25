// ─── Trip parking recommendations — tuning (no magic numbers elsewhere) ──────

export interface TripParkingConfig {
  /**
   * Suggest parkings by itself during a trip (cards, a pin, voice). Switched
   * OFF on the owner's request (2026-12): the driver opens "P Parking" or taps
   * a parking on the map instead. `true` brings the whole assistant back.
   */
  suggestionsEnabled:          boolean;
  /** Start looking for parking when this close to the destination (along the route)… */
  searchStartRemainingMeters:  number;
  /** …or this many seconds away, whichever comes first. */
  searchStartRemainingSeconds: number;
  /** Never query more often than this… */
  requeryIntervalMs:           number;
  /** …and only after driving at least this far since the last query. */
  requeryMovedMeters:          number;
  /** Retry an empty/failed search after this long. */
  retryAfterEmptyMs:           number;
  /** Parkings within this distance of the remaining route count as "on the way". */
  corridorMeters:              number;
  /** Parkings within this distance of the destination are always considered. */
  destinationRadiusMeters:     number;
  maxWalkMeters:               number;
  /** A candidate is "passed" once the driver is this far beyond it along the route… */
  passedMarginMeters:          number;
  /** …on this many consecutive updates (GPS-noise guard). */
  passedConfirmations:         number;
  /** Keep a recommendation at least this long before switching to a better one… */
  minDwellMs:                  number;
  /** …and only switch if the new one is better by this many seconds. */
  betterByMarginSeconds:       number;
  /** Max candidates kept per query. */
  maxCandidates:               number;
  /** Network timeout for one candidate search. */
  queryTimeoutMs:              number;
  /** Max points of the remaining route sent to the server. */
  maxRoutePoints:              number;
  /** "Could not build a route to that parking" stays on screen this long. */
  routeErrorVisibleMs:         number;
}

export const TRIP_PARKING_CONFIG: TripParkingConfig = {
  suggestionsEnabled:          false,
  searchStartRemainingMeters:  2_000,
  searchStartRemainingSeconds: 300,
  requeryIntervalMs:           90_000,
  requeryMovedMeters:          500,
  retryAfterEmptyMs:           45_000,
  corridorMeters:              150,
  destinationRadiusMeters:     800,
  maxWalkMeters:               1_000,
  passedMarginMeters:          60,
  passedConfirmations:         2,
  minDwellMs:                  20_000,
  betterByMarginSeconds:       90,
  maxCandidates:               12,
  queryTimeoutMs:              12_000,
  maxRoutePoints:              400,
  routeErrorVisibleMs:         10_000,
};

/** GPS health thresholds during navigation (see navigation/gpsHealth.ts). */
export const GPS_HEALTH_CONFIG = {
  /**
   * No fix (watcher OR liveness probe) for this long → "GPS signal lost".
   * The watcher delivers ~1 Hz even when stationary (distanceInterval 0) and
   * silent periods are probed first, so this only fires on a real loss
   * (tunnel, permission revoked, dead watcher whose probe also fails).
   */
  lostAfterMs:            12_000,
  /** Accuracy worse than this (for weakEnterMs) → "weak GPS". */
  weakAccuracyMeters:     50,
  /** …and back to "ok" only once accuracy is this good (hysteresis). */
  weakRecoverAccuracyMeters: 35,
  /** Accuracy must stay bad this long before "weak" is shown… */
  weakEnterMs:            4_000,
  /** …and good this long before it is cleared (no flicker). */
  weakExitMs:             4_000,
  /** How often the watchdog checks. */
  checkIntervalMs:        2_000,
  /** Watcher silent this long → ask the OS for one fix (cheap liveness probe). */
  probeAfterSilenceMs:    4_000,
  /** Minimum gap between two liveness probes. */
  probeIntervalMs:        4_000,
  /** After returning from background, restart the watcher if no fix within this. */
  resumeGraceMs:          4_000,
  /**
   * After returning from background, silence is not reported as "lost" for
   * this long — covers resumeGraceMs plus the restarted watcher's first fix.
   */
  resumeLostGraceMs:      10_000,
  /** While in the foreground: restart a silent watcher after this long without watcher fixes. */
  restartWatchAfterSilenceMs: 20_000,
  /** "GPS signal lost" is spoken at most once per this window (flicker-proof). */
  lostVoiceCooldownMs:    180_000,
} as const;

/** Spoken-event pacing. */
export const VOICE_EVENT_CONFIG = {
  /** Same informational phrase is never repeated within this window. */
  repeatCooldownMs:       60_000,
  /** Minimum gap between two different parking announcements. */
  parkingAnnounceGapMs:   15_000,
} as const;
