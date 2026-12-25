import { LatLng } from '../../types/parking';
import { NavigationError, NavigationRoute, NavigationStep } from '../../types/navigation';
import { t } from '../../i18n';
import { arriveInstruction } from './instructionGenerator';
import { decodePolyline6 } from './polyline';
import { sanitizeRouteCoordinates } from '../../navigation/services/routeValidator';
import { ValhallaManeuver, ValhallaRouteResponse } from './valhallaTypes';

// ─── Valhalla JSON → domain NavigationRoute ───────────────────────────────────
// Maneuver types are translated to the OSRM-style vocabulary the rest of the
// app (icons, voice, engine) already understands; Valhalla's own localized
// instruction text is used verbatim (except the arrival step).

const MAX_ROUTE_DISTANCE_METERS = 1_500_000;

interface ManeuverMapping {
  type:     string;
  modifier: string | null;
}

/** Valhalla maneuver type codes (see Valhalla API docs, "maneuver types"). */
export function mapValhallaManeuverType(code: number): ManeuverMapping {
  switch (code) {
    case 1: case 2: case 3:   return { type: 'depart', modifier: code === 2 ? 'right' : code === 3 ? 'left' : null };
    case 4: case 5: case 6:   return { type: 'arrive', modifier: code === 5 ? 'right' : code === 6 ? 'left' : null };
    case 7:                   return { type: 'new name', modifier: 'straight' };
    case 8:                   return { type: 'continue', modifier: 'straight' };
    case 9:                   return { type: 'turn', modifier: 'slight right' };
    case 10:                  return { type: 'turn', modifier: 'right' };
    case 11:                  return { type: 'turn', modifier: 'sharp right' };
    case 12: case 13:         return { type: 'turn', modifier: 'uturn' };
    case 14:                  return { type: 'turn', modifier: 'sharp left' };
    case 15:                  return { type: 'turn', modifier: 'left' };
    case 16:                  return { type: 'turn', modifier: 'slight left' };
    case 17:                  return { type: 'on ramp', modifier: 'straight' };
    case 18:                  return { type: 'on ramp', modifier: 'right' };
    case 19:                  return { type: 'on ramp', modifier: 'left' };
    case 20:                  return { type: 'off ramp', modifier: 'right' };
    case 21:                  return { type: 'off ramp', modifier: 'left' };
    case 22:                  return { type: 'fork', modifier: 'straight' };
    case 23:                  return { type: 'fork', modifier: 'slight right' };
    case 24:                  return { type: 'fork', modifier: 'slight left' };
    case 25:                  return { type: 'merge', modifier: 'straight' };
    case 26:                  return { type: 'roundabout', modifier: null };
    case 27:                  return { type: 'roundabout', modifier: 'straight' };
    case 28: case 29:         return { type: 'notification', modifier: null };
    case 37:                  return { type: 'merge', modifier: 'slight right' };
    case 38:                  return { type: 'merge', modifier: 'slight left' };
    default:                  return { type: 'continue', modifier: null };
  }
}

function firstName(names: string[] | undefined): string | null {
  const name = names?.find((value) => typeof value === 'string' && value.trim().length > 0);
  return name ? name.trim() : null;
}

function stripTrailingPeriod(text: string): string {
  return text.trim().replace(/\.$/, '');
}

function toStep(maneuver: ValhallaManeuver, points: LatLng[], lengthFactor: number): NavigationStep {
  const mapped = mapValhallaManeuverType(maneuver.type);
  const index = Math.max(0, Math.min(points.length - 1, Math.floor(maneuver.begin_shape_index ?? 0)));
  // Valhalla words the last step as already done ("You have arrived…").
  const instruction = mapped.type === 'arrive' ? arriveInstruction()
    : maneuver.instruction ?? maneuver.verbal_pre_transition_instruction ?? t('Continue');
  return {
    instruction: stripTrailingPeriod(instruction),
    maneuverLocation: points[index],
    distanceMeters: Math.max(0, (maneuver.length ?? 0) * lengthFactor),
    durationSeconds: Math.max(0, maneuver.time ?? 0),
    maneuverType: mapped.type,
    maneuverModifier: mapped.modifier,
    streetName: firstName(maneuver.street_names) ?? firstName(maneuver.begin_street_names),
    exit: typeof maneuver.roundabout_exit_count === 'number' ? maneuver.roundabout_exit_count : null,
  };
}

export function mapValhallaToRoute(response: ValhallaRouteResponse): NavigationRoute {
  if (response.error_code !== undefined || !response.trip) {
    // 442 = "No path could be found for input", 171/170 = locations too far from roads.
    if (response.error_code === 442 || response.error_code === 171 || response.error_code === 170) {
      throw new NavigationError(t('No route found to this place'), false);
    }
    throw new NavigationError(response.error ? t('Routing failed: {reason}', { reason: response.error }) : t('No route found'), false);
  }
  const trip = response.trip;
  if (trip.status !== 0 || !Array.isArray(trip.legs) || trip.legs.length === 0) {
    throw new NavigationError(t('No route found'), false);
  }
  // Valhalla reports lengths in the requested units; we always ask for km.
  const lengthFactor = trip.units === 'miles' ? 1_609.344 : 1_000;
  const totalDistanceMeters = (trip.summary?.length ?? NaN) * lengthFactor;
  const totalDurationSeconds = trip.summary?.time ?? NaN;
  if (!Number.isFinite(totalDistanceMeters) || totalDistanceMeters < 0 || !Number.isFinite(totalDurationSeconds) || totalDurationSeconds < 0) {
    throw new NavigationError(t('The route data is invalid'), false);
  }
  if (totalDistanceMeters > MAX_ROUTE_DISTANCE_METERS) {
    throw new NavigationError(t('Destination is too far away for in-app navigation'), false);
  }
  if (trip.summary.has_ferry) {
    throw new NavigationError(t('This route requires a ferry and is not supported'), false);
  }

  const points: LatLng[] = [];
  const steps: NavigationStep[] = [];
  for (const leg of trip.legs) {
    if (typeof leg.shape !== 'string' || leg.shape.length === 0) {
      throw new NavigationError(t('The server returned an empty route'), false);
    }
    const legPoints = decodePolyline6(leg.shape);
    // Shape indexes are per leg; map maneuvers against the leg's own points.
    for (const maneuver of leg.maneuvers ?? []) steps.push(toStep(maneuver, legPoints, lengthFactor));
    points.push(...(points.length > 0 ? legPoints.slice(1) : legPoints));
  }
  const sanitized = sanitizeRouteCoordinates(points);
  if (sanitized.length < 2) throw new NavigationError(t('The route data is invalid'), false);
  if (steps.length === 0) throw new NavigationError(t('No step-by-step directions for this route'), false);

  return { points: sanitized, steps, totalDistanceMeters, totalDurationSeconds };
}
