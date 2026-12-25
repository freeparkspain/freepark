# FreePark — AI Project Context

## What This Project Is

A React Native (Expo) app + Node API that find parking in Málaga, Spain, say how reliably it is free at the arrival time, route there with self-hosted Valhalla, and suggest free parking during a trip (with voice). See `docs/ARCHITECTURE.md`.

## Tech Decisions

- **react-native-maps + Google Maps**: `provider={PROVIDER_GOOGLE}` everywhere except Expo Go on iOS (no Google SDK there → default provider). The native SDK key is injected by `app.config.js` from `EXPO_PUBLIC_GOOGLE_MAPS_API_KEY` (`.env`, never committed).
- **Shared rules (`shared/`)**: pure TypeScript used by BOTH the app and `backend/`. Fee classification, schedules, multi-source resolution, the free filter, ranking and the HTTP contract live here — never duplicate them in app or server code.
- **Trust model**: missing data is `unknown`, never free; `likely_free` (unverified) vs `confirmed_free`; conflicts → `needs_review`; user reports need moderation. No real-time occupancy claims.
- **Zustand**: single flat store (`store/useParkingStore.ts`) for user settings (fee filter, unverified opt-in, min stay, voice), persisted to AsyncStorage. Map data lives in module caches in `hooks/useMapParkings.ts`.
- **Data source**: `ParkingDataProvider` — FreePark API when `EXPO_PUBLIC_API_URL` is set (falls back to Overpass with a visible notice), else Overpass directly. A bundled, dated OSM snapshot (`data/osm/malaga-parking.json`, `services/parking/bundledParkings.ts`, built by `scripts/build_parking_snapshot.py`) is shown first and never overwrites newer live data.
- **Map display**: user choice of zones / lines / P markers in the Map view sheet + type filter (`constants/mapDisplay.ts`, persisted); status colours in `constants/feeTheme.ts` (unknown = blue, free = green); control sizes in `constants/ui.ts`.
- **Languages** (`i18n/`: en, ru, es, de, fr): every text a user sees or hears goes through `t('English text', params)` / `tn('{count} …', n)`. The English text IS the key; `text|context` separates two meanings. Add the text to all five files in `i18n/locales/` (tsc and `__tests__/i18n.test.ts` fail otherwise). Labels in `constants/` are typed `TextKey` and translated where shown, never at import time. `shared/` stays English; its sentences are recognised and translated by `i18n/dataText.ts` (a new sentence there needs a row, `__tests__/i18nDataText.test.ts` checks). Never let a translation promise more than the English (unknown/unverified is not "free"). Make labels wrap or shrink: German and Russian run longer.
- **Apple Maps** (Expo Go on iOS): camera `zoom` is ignored there — always go through `useNavigationCamera` (zoom → altitude), never `animateCamera({ zoom })` directly.
- **Routing**: `NavigationRepository` — Valhalla (`EXPO_PUBLIC_VALHALLA_URL`) or explicitly configured OSRM. No Google Directions.
- **Trip logic**: pure `TripParkingAdvisor` + `TripParkingController` (outside React, `useSyncExternalStore`). All thresholds in `constants/tripParking.ts`.
- **NativeWind v4**: `className` on RN components; `StyleSheet.create` where className cannot apply (Marker children, MapView, absolute overlays).
- **React Navigation Native Stack**: `Map` and `ParkingDetails` (`{ parkingId }`). No Expo Router.
- **Backend**: Fastify 5, zod validation, `pg`, CommonJS (so it can import `shared/` without extensions), Vitest on PGlite + PostGIS.

## Key Files

| File | Purpose |
|---|---|
| `screens/MapScreen.tsx` | Map, filter, selection sheet, route preview, navigation + trip UI |
| `screens/ParkingDetailsScreen.tsx` | Status, rules, sources, freshness, history, report form |
| `hooks/useMapParkings.ts` | Viewport fetch, cache, server/OSM dedupe |
| `hooks/useNavigation.ts` | Navigation session, reroute, GPS watchdog, resume, `changeDestination` |
| `hooks/useTripParking.ts` / `navigation/tripParkingController.ts` | Trip parking suggestions |
| `i18n/index.ts`, `i18n/locales/*` | `t()` / `tn()` and the five dictionaries |
| `utils/parkingFee.ts` | Fee info / tone / evaluation for a map parking |
| `services/api/freeparkApi.ts` | Typed, validated API client |
| `shared/parking/*.ts` | Model, OSM classifier, schedules, resolver, eligibility, ranking |
| `shared/api/contract.ts` | API contract (keep app + server in sync) |
| `backend/src/api/` | Fastify routes, PostGIS queries, DTOs |
| `backend/src/sources/` | Source adapters (Overpass, Málaga open data, GeoJSON config) |
| `backend/src/import/importRunner.ts` | Idempotent import + deactivation + re-resolution |
| `backend/migrations/` | SQL migrations |

## Conventions

- All React components are named exports (not default), except `App.tsx`.
- Props interfaces are defined inline above the component.
- `memo()` on map markers; `tracksViewChanges` warm-up pattern in `ParkingMarker`.
- No `any` — strict TypeScript throughout (app and backend).
- No magic numbers for behaviour: thresholds go in `constants/` (app) or config (`backend/src/config.ts`).
- Never invent data: tariffs, schedules, entrances and sources must come from a source; unknown stays unknown.
- Avoid regex look-behind and logical-assignment operators in `shared/` (must run on every RN engine).

## Adding a New Screen

1. Add a route name + params to `RootStackParamList` in `types/parking.ts`
2. Create the screen component in `screens/`
3. Register it in `app/Navigation.tsx`

## Adding Data Sources / Cities

See `docs/DATA_SOURCES.md` (GeoJSON sources via `SOURCES_CONFIG_FILE`, custom `SourceAdapter`s, cities in `shared/cities.ts`).

## AI Team

The main session is the lead: it plans, delegates to the subagents in `.claude/agents/` (mobile-dev, navigation-dev, backend-dev, parking-rules, data-sources, qa-tester, code-reviewer, ux-reviewer, devops), verifies and opens PRs. Workflow, owner-approval rules and the PR process: `.claude/rules/orchestration.md` (auto-loaded). Hooks in `.claude/settings.json` + `.claude/hooks/`; CI in `.github/workflows/`.
