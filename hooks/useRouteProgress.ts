import { useMemo } from 'react';
import { LatLng } from '../types/parking';
import { MatchedLocation } from '../types/navigation';
import { ROUTE_TRIM_CONFIG } from '../constants/navigation';
import { buildRouteIndex } from '../navigation/services/routeMatcher';
import {
  quantizeRouteProgress,
  RouteSplit,
  splitRouteAtProgress,
} from '../navigation/services/routeProgress';

// ─── useRouteProgress ─────────────────────────────────────────────────────────
// Derives the completed/remaining split from the route + the car's along-route
// DISPLAY progress (useCarTracking: at the arrow's glide start, monotonic) —
// cut on the route line even when the arrow is drawn at the raw GPS position,
// e.g. while driving the wrong way. Progress is quantized to
// ROUTE_TRIM_CONFIG.minUpdateMeters steps (rounded DOWN, so the drawn line
// never starts ahead of the car): the split — and therefore every native
// polyline update — changes only after the car moved a step, never per
// animation frame and not while it stands still. Same inputs → same arrays, so
// NavigationRoute's memo skips re-rendering.

export function useRouteProgress(
  routeCoordinates: LatLng[],
  matched: MatchedLocation | null,
): RouteSplit {
  const index = useMemo(() => buildRouteIndex(routeCoordinates), [routeCoordinates]);
  const cutMeters = quantizeRouteProgress(
    matched ? matched.displayProgressMeters ?? matched.routeProgressMeters : null,
    ROUTE_TRIM_CONFIG.minUpdateMeters,
  );

  return useMemo(
    () => (routeCoordinates.length >= 2
      ? splitRouteAtProgress(index, cutMeters)
      : { completed: [], remaining: routeCoordinates }),
    [routeCoordinates, index, cutMeters],
  );
}
