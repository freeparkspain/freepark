import { LatLng, OsmParking } from '../types/parking';
import { ParkingTone } from '../constants/feeTheme';
import { BEHIND_ANGLE_DEG, BEHIND_PENALTY_M, NEARBY_TONE_PENALTY_M } from '../constants/mapUx';
import { haversineDistance } from './geo';
import { parkingDisplayName, parkingKindLabel } from './parking';
import { ParkingEvaluationOptions, evaluateParking, parkingTone, verdictLine } from './parkingFee';
import { bearingBetween, shortestBearingDelta } from '../navigation/services/bearing';

export interface NearbyParkingItem {
  parking:        OsmParking;
  name:           string;
  kindLabel:      string;
  distanceMeters: number;
  tone:           ParkingTone;
  /** "Free now", "Fee not known", "Paid now · free from 20:00"… */
  verdict:        string;
}

export interface NearbyRankOptions {
  radiusMeters: number;
  maxItems:     number;
  evaluation:   ParkingEvaluationOptions & { nowMs: number };
  /** Driving direction: parkings behind the car rank lower. */
  headingDeg?:  number | null;
}

/**
 * Closest parkings to `reference`, free ones first: distance plus a penalty by
 * fee status (and, while driving, for parkings behind the car). Pure.
 */
export function rankNearbyParkings(
  parkings: readonly OsmParking[],
  reference: LatLng,
  options: NearbyRankOptions,
): NearbyParkingItem[] {
  const scored: { parking: OsmParking; distance: number; tone: ParkingTone; score: number }[] = [];
  for (const parking of parkings) {
    const distance = haversineDistance(reference, parking.position);
    if (distance > options.radiusMeters) continue;
    const tone = parkingTone(parking, options.evaluation.nowMs);
    let score = distance + NEARBY_TONE_PENALTY_M[tone];
    if (options.headingDeg != null && distance > 30) {
      const off = Math.abs(shortestBearingDelta(options.headingDeg, bearingBetween(reference, parking.position)));
      if (off > BEHIND_ANGLE_DEG) score += BEHIND_PENALTY_M;
    }
    scored.push({ parking, distance, tone, score });
  }
  scored.sort((a, b) => a.score - b.score);
  return scored.slice(0, options.maxItems).map(({ parking, distance, tone }) => {
    const { info, evaluation } = evaluateParking(parking, options.evaluation);
    return {
      parking,
      name: parkingDisplayName(parking),
      kindLabel: parkingKindLabel(parking.tags),
      distanceMeters: distance,
      tone,
      verdict: verdictLine(evaluation, info.access),
    };
  });
}

/** Tones to list in the mini legend: present ones, the two greens as one. */
export function miniLegendTones(tones: Iterable<ParkingTone>): ParkingTone[] {
  const order: ParkingTone[] = ['likely', 'free', 'conditional', 'unknown', 'paid', 'review', 'customers'];
  const present = new Set(tones);
  if (present.has('free')) present.delete('likely');
  return order.filter((tone) => present.has(tone));
}
