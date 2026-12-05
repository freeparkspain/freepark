import { LocationSample } from '../../types/navigation';
import { haversineDistance } from '../../utils/geo';
import { STATIONARY_FILTER_CONFIG } from '../../constants/navigation';

// ─── App-level distance filter for a stopped car (pure) ───────────────────────
// The watcher runs without a distance filter so fixes (= proof of a live GPS)
// keep coming at a red light. Those fixes jitter by a few metres; moving the
// arrow, the route cut and the camera on each of them makes the car creep and
// the map twitch. A fix is "stationary jitter" when the car reports (almost) no
// speed AND it is closer to the last ACCEPTED fix than its own uncertainty.
// Comparing with the last accepted fix (not the previous one) means real slow
// movement still gets through once it adds up.

export type StationaryFilterConfig = typeof STATIONARY_FILTER_CONFIG;

/** Minimum move (metres) that counts as real for a fix with this accuracy. */
export function stationaryMoveThresholdMeters(
  accuracyMeters: number | null,
  config: StationaryFilterConfig = STATIONARY_FILTER_CONFIG,
): number {
  const fromAccuracy = accuracyMeters == null ? config.minMoveMeters : accuracyMeters * config.accuracyFactor;
  return Math.min(config.maxMoveMeters, Math.max(config.minMoveMeters, fromAccuracy));
}

export function isStationaryJitter(
  lastAccepted: LocationSample | null,
  sample: LocationSample,
  config: StationaryFilterConfig = STATIONARY_FILTER_CONFIG,
): boolean {
  if (!lastAccepted) return false;
  // Unknown speed is treated like "stopped": the distance test still lets
  // real movement through.
  const stopped = sample.speedMps == null || sample.speedMps <= config.maxStationarySpeedMps;
  if (!stopped) return false;
  const moved = haversineDistance(lastAccepted.position, sample.position);
  return moved < stationaryMoveThresholdMeters(sample.accuracyMeters, config);
}
