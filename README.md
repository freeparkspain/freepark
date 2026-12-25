# FreePark — free parking finder & navigation for Málaga

FreePark finds parking in Málaga and tells you **how sure it is that it's
free** — at the time you will actually arrive, for as long as you need to stay.
It routes you there with a self-hosted routing engine and turn-by-turn voice
guidance; parkings around you are one tap away during the trip.

* React Native / Expo app (`/`), TypeScript strict.
* API in `backend/`: Node + Fastify + PostgreSQL/PostGIS, scheduled imports.
* Routing: self-hosted **Valhalla** (Docker). OSRM only when explicitly
  configured; the public OSRM demo is labelled "development only". Google
  Directions is not used.
* Shared rules in `shared/` — the app and the API apply the same code.

> Missing data is never shown as free. A parking is `confirmed_free` only when
> an official source, a recent on-site survey, a moderator or several approved
> user reports say so. FreePark does not know whether a **space** is free right
> now — it shows where parking exists and what the rules are.

## Finding parking on the map

* The map opens on your position. At street zoom (≥ 14) parkings in view load
  by themselves after you stop moving the map — no button needed; "Search this
  area" is still there for wider views.
* Málaga's OpenStreetMap parkings **ship with the app** (with their shapes,
  dated): they appear at once, also offline or when the public OSM servers are
  slow, and live data replaces them as it arrives.
* **Map view** (round layers button, right edge): draw parkings as **Zones**
  (filled areas + thick kerb lines), **Lines** (every parking is one coloured
  stripe — along the kerb, or along the car park; no areas or outlines) or
  **P markers**, with the full colour legend. In Zones / Lines a
  parking mapped as a single point is a small dot, never a "P".
* The filter pill next to the search bar: **price**, **type** (street / car
  parks / garages), unverified free data, the stay length. Choices are
  remembered. The **Colours** pill (bottom left) shows a dot for each colour
  on screen; tap it for the explanations.
* **Recent** (tap the empty search field, like Google Maps): addresses you
  searched, pins you dropped (long-press) and parkings you previewed or drove
  to, newest first, with their kind and age. Tap one to go back to it; × removes
  one, **Clear history** removes all. Stored on the phone only (never sent
  anywhere) and without any fee status, so an old "free" is never shown.
* **Hours & rules** (link in the parking's sheet, next to "Check the
  signs on site"): the answer to "Can I park here for free?", when it is paid,
  how sure the data is, how recent it is, where it comes from, its history and
  "Report a mistake".
* **Remember where I parked**: one tap on the arrival card; the car then has
  its own marker and a button (left edge) to find it.
* During a trip the map stays clean; parkings around the **destination**
  appear once ≤ 1.2 km is left. **P** (right edge, under the instruction
  banner) shows **parking near you** at any time: the map frames the car and
  the closest parkings (free first, ahead of the car first) with a list.
  Tapping a parking moves the camera to it with a card — **Drive here** or
  close — like tapping a place in Google Maps while navigating.

## Languages

English, Russian, Spanish, German and French: screens, turn instructions, voice
and the explanations of the parking rules. The app follows the phone's language;
**Map view (layers button) → Language** changes it. Names of streets and places,
and notes written by a data source, stay as they are. The labels of the map
itself follow the phone, not the app.

## A trip with FreePark

1. Search an address (or long-press the map, or tap a parking) → **Start trip**.
2. FreePark builds the route, follows your GPS and keeps the screen on.
3. The app does not suggest parkings by itself. Tap **P Parking** or any parking
   on the map when you need one; **Drive here** re-routes you, **Back to
   destination** if you change your mind.
4. On arrival: **End trip**, **Remember where I parked**, or open the list of
   parkings nearby.

Automatic suggestions (one recommended parking near the destination, with
voice) still exist behind one switch, `suggestionsEnabled` in
`constants/tripParking.ts`. Navigation runs in the foreground only.

## Fee statuses

| Status | Shown as | "Free now" filter |
|---|---|---|
| `confirmed_free` | dark green · "Free · verified" | yes |
| `likely_free` | green · "Free · unverified" | only with "Include unverified free" |
| `conditional` | purple · "Free at times" | only if free at arrival for the chosen stay |
| `paid` | orange (**€** marker) | no |
| `unknown` | parking blue · "Fee unknown" | no |
| `needs_review` | amber (**!** marker) | no |

Details, sources (with licence and dates), history and a "report a mistake"
form are on the parking details screen. See
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full trust model.

## Quick start

```sh
# App only (OSM data + development routing)
npm install
cp .env.example .env            # add your Google Maps key; leave API/Valhalla empty for now
npx expo start

# Full stack (API + PostGIS + worker + Valhalla)
cp infra/.env.example infra/.env
docker compose --env-file infra/.env up -d --build
```

Full instructions, environment variables and phone networking:
[docs/RUNNING.md](docs/RUNNING.md). API reference: [docs/API.md](docs/API.md).
Sources, licences and attribution: [docs/DATA_SOURCES.md](docs/DATA_SOURCES.md).

## Project structure

```
App.tsx, index.ts, app/Navigation.tsx   App entry + stack (Map, ParkingDetails)
screens/MapScreen.tsx                   Map, search, filter, selection, route preview, trip UI
screens/ParkingDetailsScreen.tsx        Status, rules, sources, freshness, history, report form
components/                             ParkingLayer/Marker (zones + status colours), FilterToggle (filter
                                        menu + legend), NearbyParkingList, RouteBottomSheet,
                                        ParkingRecommendationCard, NavigationPanel, VoiceSettingsButton, …
hooks/useMapParkings.ts                 Viewport data via ParkingDataProvider (API → Overpass fallback), cache
hooks/useNavigation.ts                  Turn-by-turn session: routing, reroute, GPS watchdog, resume, retarget
hooks/useTripParking.ts                 Trip suggestions (binds TripParkingController)
navigation/                             Pure engine: progress, reroute, voice, GPS health, trip advisor
services/api/freeparkApi.ts             Typed API client (timeouts, validated responses)
services/parking/                       Data providers, trip candidate sources, details registry
services/navigation/                    Valhalla + OSRM clients/mappers, repository (provider selection)
services/overpassService.ts             Direct Overpass access (fallback / geometry / entrances)
i18n/                                   Five languages (en, ru, es, de, fr): texts, plurals, dates, voice tags,
                                        translation of the shared rules' sentences (dataText.ts)
store/useParkingStore.ts                Zustand: language, fee filter, unverified opt-in, min stay, voice settings (persisted)
utils/parkingFee.ts                     Fee info / tone / evaluation for map parkings
constants/                              feeTheme (status colours), ui (control sizes), mapDisplay (zones /
                                        markers, types), mapUx (auto-load, nearby list), tripParking (all
                                        trip thresholds), navigation (routing config), …
data/osm/malaga-parking.json            Bundled OSM parking snapshot (ODbL) — scripts/build_parking_snapshot.py
shared/                                 Rules shared with the API (model, classifier, schedules, resolver,
                                        eligibility, ranking, contract, geo)
backend/                                API, migrations, source adapters, importer, worker, tests
infra/valhalla/prepare-region.sh        Road data download / clipping for Valhalla
docker-compose.yml                      PostGIS + API + worker + Valhalla
docs/                                   Architecture, running, API, data sources
__tests__/                              Jest (app + shared); backend/test: Vitest (PGlite + PostGIS)
```

## Tests

```sh
npm test                  # 45 suites: OSM classification, schedules, resolver, filter, ranking,
                          # trip advisor/controller, candidate sources, Valhalla mapping, navigation…
cd backend && npm test    # migrations, idempotent import, spatial queries, API contract, reports/moderation
```

The backend tests run the real SQL and migrations on PGlite with the PostGIS
extension (no Docker needed).

## Known limitations

* No real-time occupancy: FreePark names parking areas, not free spaces.
* OSM fee data for Málaga is sparse (in a 2026-10-12 import of 4 of 6 city
  tiles, ~96 % of 3 705 parkings had no fee information) — most parkings are
  honestly `unknown` until official data or moderated reports cover them.
* Official Málaga data covers municipal car parks only; there is no current
  open dataset of SARE street zones.
* Navigation runs in the foreground only (see docs/RUNNING.md).
* `opening_hours` support is a deliberate subset; unsupported syntax makes a
  verdict "uncertain", never "free".
* Public holidays are not known to the app; rules that depend on `PH` are
  "uncertain" on days where it matters.

## Legacy code

* `data/parkingSpots.json` and the store's `spots`/`useFilteredSpots`: the
  original static dataset, not used by the live map.
* `hooks/useDestinationSelection.ts`, `components/SpotMarker.tsx`,
  `components/LoadingOverlay.tsx`, `hooks/useLOD.ts` are not imported by the app.
* `parking-layer.js` is a standalone Leaflet prototype, not part of the build.
