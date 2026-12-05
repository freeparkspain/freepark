import React, { memo, useMemo } from 'react';
import { Polyline } from 'react-native-maps';
import { LatLng } from '../types/parking';
import { NAV_ROUTE_STYLE as S, NAV_ROUTE_Z as Z } from '../constants/navigationTheme';
import { ROUTE_TRIM_CONFIG } from '../constants/navigation';
import { buildRouteIndex } from '../navigation/services/routeMatcher';
import { polylineLengthMeters, trimRouteAhead } from '../navigation/services/routeProgress';

interface Props {
  /** The FULL route to draw (may be simplified for rendering); stable per route. */
  route: LatLng[];
  /**
   * The already-travelled part of the route, cut ON the route at the car's
   * progress (useRouteProgress). It is NOT drawn — it only says where the car
   * is, so the line can be trimmed there. Empty = draw the whole route
   * (route preview, or before the first GPS fix).
   */
  completed: LatLng[];
}

// Layered route that is "eaten" behind the car, like Google Maps navigation:
// only the part AHEAD of the car is drawn (casing → accent → highlight).
//
// Why it is built this way (both map providers):
//   • The three polylines are ALWAYS mounted, with no per-tick keys and no
//     conditional rendering — only their `coordinates` change, in place. A
//     re-mount (new key / mount-unmount) is what made Google Maps drop the line
//     during zoom gestures in an earlier version.
//   • Apple Maps (Expo Go on iOS) ignores Polyline `zIndex`: every coordinate
//     update removes and re-adds the overlay, so stacking = update order. The
//     three layers always update together, in declaration order (casing first,
//     highlight last), so their order is the same on both providers. Nothing
//     relies on an overlay being drawn on top to hide the travelled part (the
//     old grey "completed" overlay did, and on Apple Maps it was not on top).
//   • Updates happen only when the car's progress crosses a
//     ROUTE_TRIM_CONFIG.minUpdateMeters step (useRouteProgress returns the same
//     arrays otherwise) — ≤ ~1 Hz while driving, none while standing still.
function NavigationRouteBase({ route, completed }: Props) {
  const renderIndex = useMemo(() => buildRouteIndex(route), [route]);

  const ahead = useMemo(() => {
    if (completed.length < 2) return route;
    return trimRouteAhead(
      renderIndex,
      completed[completed.length - 1],
      polylineLengthMeters(completed),
      ROUTE_TRIM_CONFIG,
    );
  }, [renderIndex, route, completed]);

  if (route.length < 2) return null;

  return (
    <>
      <Polyline
        coordinates={ahead}
        strokeWidth={S.casingWidth}
        strokeColor={S.casingColor}
        lineCap="round"
        lineJoin="round"
        zIndex={Z.casing}
      />
      <Polyline
        coordinates={ahead}
        strokeWidth={S.mainWidth}
        strokeColor={S.mainColor}
        lineCap="round"
        lineJoin="round"
        zIndex={Z.main}
      />
      <Polyline
        coordinates={ahead}
        strokeWidth={S.highlightWidth}
        strokeColor={S.highlightColor}
        lineCap="round"
        lineJoin="round"
        zIndex={Z.highlight}
      />
    </>
  );
}

export const NavigationRoute = memo(
  NavigationRouteBase,
  (prev, next) => prev.route === next.route && prev.completed === next.completed,
);
