// ─── Navigation route visual tokens ───────────────────────────────────────────
// Layered route styling so the line reads as a premium, map-agnostic ribbon
// (dark casing → accent core → soft inner highlight) over any basemap. Only the
// part AHEAD of the car is drawn — the travelled part disappears behind the
// arrow (components/NavigationRoute.tsx). Widths/colors live here so they can
// be tuned in one place.

export interface NavigationRouteStyle {
  casingWidth:    number;
  casingColor:    string;
  mainWidth:      number;
  mainColor:      string;
  highlightWidth: number;
  highlightColor: string;
}

export const NAV_ROUTE_STYLE: NavigationRouteStyle = {
  // Outer casing: dark translucent halo — keeps the line legible over light
  // streets, satellite imagery, water and green areas alike.
  casingWidth:    12,
  casingColor:    'rgba(2, 6, 23, 0.35)',
  // Primary active line: application accent blue.
  mainWidth:      7.5,
  mainColor:      '#2563EB',
  // Inner highlight: a thin soft-white core for a glossy, premium feel.
  highlightWidth: 2,
  highlightColor: 'rgba(255, 255, 255, 0.5)',
};

// Stable z-indices so layers never reorder / flicker during camera movement on
// Google Maps. Apple Maps ignores Polyline zIndex (draws in update order), so
// nothing may DEPEND on these — see NavigationRoute.tsx.
export const NAV_ROUTE_Z = {
  casing:    20,
  main:      21,
  highlight: 22,
} as const;
