# FreePark architecture

```
┌──────────────── Mobile app (Expo / React Native) ────────────────┐
│ MapScreen ─ ParkingLayer ─ FilterToggle ─ RouteBottomSheet         │
│ ParkingDetailsScreen (status, sources, history, report)            │
│ useMapParkings ── ParkingDataProvider ─┬─ FreePark API (default)   │
│                                        └─ Overpass (fallback/dev)  │
│ useNavigation ── NavigationRepository ─┬─ Valhalla (self-hosted)   │
│                                        └─ OSRM (explicit, dev)     │
│ useTripParking ── TripParkingController ── TripParkingAdvisor      │
│                   └ candidate sources: API along-route │ local     │
│ VoiceGuidanceManager (expo-speech) · GPS watchdog · AppState       │
└────────────────────────────────────────────────────────────────────┘
            │ HTTPS/JSON (contract: shared/api/contract.ts)
┌──────────────── API (backend/, Node + Fastify) ──────────────────┐
│ GET /health · /sources · /parking/nearby · /parking/search          │
│ POST /parking/along-route · GET /parking/:id · POST /parking/reports│
│ /admin/* moderation (Bearer token)                                  │
│ resolveService ── shared resolver ── status history                 │
│ worker: scheduled imports + expiry re-resolution                    │
│ source adapters: Overpass (OSM) · Málaga open data · GeoJSON config │
└─────────────┬──────────────────────────────┬───────────────────────┘
              │ SQL (PostGIS, GIST indexes)  │ HTTP
        PostgreSQL 17 + PostGIS 3.5     Valhalla 3.9 (Docker, OSM road tiles)
```

## Shared code (`shared/`)

Pure TypeScript with no dependencies, compiled by Metro (app) and by `tsc`
(API). One implementation of every rule that decides what users see:

| Module | Responsibility |
|---|---|
| `parking/model.ts` | Status vocabulary, `Observation`, `ResolvedFeeInfo` |
| `parking/osmClassifier.ts` | OSM tags → explicit claim (`fee`, `fee:conditional`, street schemes, `maxstay`, `access`, disc, survey dates) |
| `parking/schedule.ts` | Limited, safe `opening_hours` parser/evaluator (unsupported syntax → error, never "free") |
| `parking/resolver.ts` | Multi-source resolution: freshness, confirmation, conflicts → `needs_review`, moderator decisions, pending disputes |
| `parking/eligibility.ts` | "Free at my arrival time for my stay?" + the single filter rule |
| `parking/ranking.ts` | Candidate ranking (drive + walk + data-quality penalties) |
| `parking/localTime.ts` | Wall-clock time in the parking's zone (Intl, EU-DST fallback) |
| `osm/elements.ts` | Overpass element parsing (geometry, multipolygons, street tags) |
| `api/contract.ts`, `api/validate.ts` | HTTP contract + runtime validation of responses |
| `geo.ts`, `polyline.ts`, `cities.ts` | Geodesy, polyline6, supported cities |

## The trust model

| Status | Meaning | In "Free now"? |
|---|---|---|
| `confirmed_free` | Free per an official source, a recent on-site survey (`check_date`), a moderator, or ≥ 2 independent approved user reports | Yes |
| `likely_free` | A single unverified claim (typically OSM `fee=no`) | Only with "Include unverified free" |
| `conditional` | Fee depends on time/day, or free with max stay, disc, permit… | Only if free at the arrival time for the whole requested stay |
| `paid` | Paid per at least one source, contradicted by none | No |
| `unknown` | No source says anything about the fee | No |
| `needs_review` | Sources contradict, or ≥ 3 recent user reports dispute the status | No |

Rules worth knowing:

* Missing `fee` is **unknown**, never free. Unparseable schedules make the
  verdict **uncertain**, never free.
* Restrictions (max stay, disc, access) never create a fee conflict; they make a
  free parking `conditional`.
* Every source has a refresh TTL (OSM 14 d, Málaga open data 30 d, reports
  180 d). A record not re-imported in time is **stale**: it can no longer
  confirm anything and its confidence decays. `valid_until` is stored and the
  worker re-resolves expired records, so stale data visibly ages.
* User reports wait for moderation. One approved report that contradicts an
  official source yields `needs_review` — it never overwrites. Moderator
  decisions resolve disputes until a source changes after the decision.
* FreePark has no real-time occupancy data. Responses carry
  `occupancy.realtime = false` and the UI says it names parking **areas**, not
  free spaces.

## Data flow

1. **Import** (worker, every `IMPORT_INTERVAL_HOURS`): each adapter fetches a
   city → normalised records → upsert by `(source_id, external_id)` with a
   content hash (no duplicates on re-run) → link to a parking (OSM element, or
   spatial match within the source's radius with a compatible kind) →
   deactivate records missing from a *complete, plausible* run → re-resolve
   touched parkings → history rows.
2. **Query**: PostGIS selects candidates (bbox `&&`, `ST_DWithin` on
   `geography`, corridor around a route); the shared evaluator decides each
   one at the arrival time; results are ranked and explained (`why`).
3. **App**: map viewport → `/parking/search`; selection → details; trip →
   `/parking/along-route` with the *remaining* route only, re-queried by time
   AND distance thresholds (or a reroute), never per GPS update.
4. **Bundled snapshot** (`data/osm/malaga-parking.json`,
   `services/parking/bundledParkings.ts`): the city's OSM parkings with their
   shapes, built from a dated Geofabrik extract by
   `scripts/build_parking_snapshot.py`. Every viewport / trip area takes its
   parkings from it first (instant zones, offline), parsed by the same code as
   live Overpass data; items keep the extract date as `fetchedAt`. It never
   overwrites newer live data (only adds missing parkings / shapes); bundled
   items carry the snapshot date, so live data restored from AsyncStorage
   after the first merge still replaces them (`restoredEntryWins`), and a
   server record hides its OSM twin (`osmRef`). If the
   live request fails where the snapshot covers the area, the map says it is
   showing data from that date instead of reporting an error.

## Map browsing

* `useMapParkings.loadForRegion` runs on "Search this area" and automatically
  (`AUTO_SEARCH_DEBOUNCE_MS` after the map stops, zoom ≥ `AUTO_SEARCH_MIN_ZOOM`,
  not during route preview or navigation). Tile coverage avoids refetching.
* Zone geometry comes **in the same request** as the parkings from zoom 13
  (`out geom qt;` instead of `out center;`); coverage entries remember whether
  they included geometry, so a centre-only fetch never hides zones later. The
  per-id geometry request (`useMapParkings.loadZoneGeometry`) only fills gaps;
  `useGeometryLoader` fetches the selected parking's full geometry.
* The user picks the drawing in the **Map view** sheet
  (`components/MapViewSheet.tsx`, `mapDisplay`, persisted): **zones** —
  areas filled and outlined in the fee-status colour, streets as thick kerb
  lines; **lines** — every parking as ONE coloured stripe: kerb lines stay,
  an area becomes the line along its middle (`asLineGeometry` /
  `polygonCenterLine` in `utils/parkingGeometry.ts`: for narrow bays the
  average of both long sides between the two short ends — follows bends and
  curves; otherwise the long axis of the minimum-area bounding rectangle; a
  line that would leave the shape falls back to the next candidate / the
  longest edge) — most Málaga street parking is mapped as narrow bays, so this
  draws stripes along the streets; points
  without a shape are small dots in both, clusters only when zoomed out
  (`parkingLayerPresentation` in `constants/parkingLod.ts`); or **P markers**
  (badges/clusters at every zoom; the selected parking's zone is still
  highlighted up close). Marker mode skips shape downloads.
* Colours (`constants/feeTheme.ts`): green free (dark = verified), purple
  conditional, orange paid, amber disputed, magenta "customers only"
  (`toneForInfo`), and the plain parking **blue for
  "fee unknown"** — never the free colour, and the label always says so.
* The **Type** filter (street / car parks / garages, `hiddenKinds`) applies to
  the map, the nearby list and the in-trip map; the last visible type cannot
  be switched off.
* Control sizes come from `constants/ui.ts` (one height for the search row,
  one size for round buttons, one for action buttons).
* Browsing shows no automatic list of parkings; a **Colours** pill (bottom
  left, above the map provider's logo, `MAP_LOGO_CLEARANCE`) shows the tones
  on screen and opens the Map view legend.
* Parkings are drawn only inside searched areas (`utils/searchZones.ts`): at
  most `MAX_SEARCH_ZONES` boxes; beyond that the closest boxes are **merged,
  never dropped**, so earlier finds never vanish from the map.
* Render and cache limits: per-LOD budgets of native zone **overlays**
  (`MAX_ZONE_OVERLAYS_MEDIUM` / `_HIGH` 1000; an area zone is 1 polygon, every
  drawn line is 2 polylines, so "Lines" and two-sided kerbs cost more —
  `zoneOverlayCost`), `MAX_POINT_MARKERS` 200 with adaptive
  clustering (it clusters more instead of dropping markers); when in-view
  parkings still do not fit, `ParkingLayer.onTruncated` makes the map say
  "Zoom in to see all parkings". The memory cache holds
  `MAX_MEMORY_PARKINGS` (6000) and evicts the farthest from the view; the
  bundled snapshot is never evicted or persisted (it ships with the app).
* **Recent places** (`recentPlaces` in the store, `utils/recentPlaces.ts`,
  `components/RecentPlacesList.tsx`): searched addresses, dropped pins and
  parkings the user committed to (preview / trip), newest first, max
  `RECENT_PLACES_MAX`, one entry per place (same parking id, or within
  `RECENT_DEDUPE_METERS`; two different parkings are never merged). Local
  only; never holds a fee status.
* The parking sheet's "Hours & rules" row opens `ParkingDetailsScreen`: answer
  card → sign warning → when it is paid → one closed row "Where this
  information comes from" (how sure, how recent, sources, changes over time) →
  report a mistake.
* **What is on the map**: every parking an ordinary driver may use. Customer
  car parks (`access=customers`) are shown, always labelled "Customers only"
  (`verdictLine`), never match the free or "free at times" filter and are never suggested during
  a trip; private / permit / residents-only ones stay hidden
  (`isRestrictedParking`). Garages mapped only by an entrance are added when
  the entrance is evidently public (`shared/osm/entrances.ts`, used by the app
  and the importer).
* An Overpass answer with a runtime-error `remark` (HTTP 200, empty list) is a
  failed request (`overpassRuntimeError`), never "no parking here".
* Between zoom `AUTO_STORED_MIN_ZOOM` and `AUTO_SEARCH_MIN_ZOOM` the bundled
  parkings appear by themselves (`showStoredForRegion`, no request).
* `NearbyParkingList` (driving only, the **P** button) ranks parkings by
  distance plus a status penalty (`NEARBY_TONE_PENALTY_M`), so free ones come
  first without hiding a much closer unknown one. **Drive** = drive there.
* Cards, sheets and bars over the map take their sides from `useOverlayFrame`
  (`utils/layout.ts`): edge to edge on phones, centred at `MAX_OVERLAY_WIDTH`
  on tablets / landscape, clear of the notch. The navigation banner and trip
  bar report their real height, so controls never overlap them.
* Text never leaves its control: button / pill labels use
  `components/ButtonLabel.tsx` (one line, ellipsis, Dynamic Type capped at
  `MAX_FONT_SCALE_CONTROL`, optional shrink-to-fit), controls use `minHeight`
  (never a fixed `height`), tap targets ≥ `MIN_TAP_TARGET`, and the
  destination sheet measures its own height.
* During a trip nothing is drawn far from the destination. Within
  `NAV_PARKING_SHOW_REMAINING_M` of it (and after arrival), parkings within
  `NAV_PARKING_RADIUS_M` of the **destination** are shown. The **P** button
  ("parking near me") shows parkings within `NEAR_ME_RADIUS_M` of the **car**,
  ranked by `rankNearbyParkings` (distance + status penalty + a penalty for
  parkings behind the car), loads that area (`loadAreaIntoCache`, snapshot
  first) and frames car + nearest parkings (`camera.showPoints`). Tapping a
  parking focuses the camera on it (`camera.focusOn`, free mode) with
  `ParkingFocusCard`; **Drive here** calls `TripParkingController.chooseParking`
  (re-routes the running session) and returns to following.
* **Apple Maps (Expo Go on iOS)** ignores a camera `zoom`; `useNavigationCamera`
  sends the equivalent `altitude` (`appleAltitudeForZoom`), calibrated from
  the flat browsing map (`calibrateAppleMapsCamera`), so the navigator zooms
  like on Google Maps. Its markers also ignore `rotation`, `flat` and
  `anchor`: `NavigationArrow` turns its own glyph by car heading − map heading
  (`camera.mapHeading`), and pins use `centerOffset`.
* "Remember where I parked" (`parkedCar` in the store: one point, on the
  device only, deletable) — saved from the arrival card, shown with
  `ParkedCarMarker` and a button while browsing.
All map-UX thresholds live in `constants/mapUx.ts`.

## Trip flow (the driver assistant)

**Automatic suggestions are switched off** (`suggestionsEnabled: false` in
`constants/tripParking.ts`, owner's request 2026-12): no search, card, pin or
voice about parkings on the way. The state is `driving` (nothing drawn); the
driver opens **P · Parking** or taps a parking. Still shown: a compact
"Back to destination" card after re-routing to a tapped parking, and the
arrival card (check the signs, remember where I parked, end trip, other
parkings on demand). The rest of this section describes the assistant when the
switch is `true`.

One tap on **Start trip** in the destination sheet: route (Valhalla/OSRM) →
foreground GPS (permission requested, "Open Settings" offered if denied/off) →
keep-awake while the trip runs → the trip assistant
(`TripParkingController`, bound by `hooks/useTripParking.ts`, UI in
`components/ParkingRecommendationCard.tsx`).

| Assistant state | What the driver sees | Primary action |
|---|---|---|
| `waiting` | one-line pill: "Parking assistant · starts in X km" | — (the **P · Parking** button is always there) |
| `searching` | one-line pill with a spinner | — |
| `ready` | one parking: drive time, walk to destination, tier (verified / not verified / paid fallback), why | **Drive here** · Next |
| `none` | one-line pill: no free parking known / data unavailable | Retry |
| `to_parking` | compact: "To <parking>" · "N m walk to <destination>" | **Next parking** (if full) · Back to destination |
| `arrived_parking` | "You've arrived … check the signs" + other parkings nearby | **End trip** · Next parking or a chip |
| `arrived_destination` | parking nearby (searched automatically on arrival) | **Drive here** or **End trip** |

While driving the card stays small (a one-line pill when there is nothing to
decide); its measured height moves the car arrow and the recenter button above
it (`carVerticalRatio`). The full card — alternatives, "remember where I
parked" — appears after arrival.

Behaviour:

* data near the destination is pre-loaded when the trip starts (local/OSM mode);
* searching starts within 2 km / 5 min of the destination and repeats after
  ≥ 90 s **and** ≥ 500 m driven (or on reroute) — never per GPS update;
* free search: verified free first; if none, an unverified free parking is
  offered **labelled as unverified**; if no free parking is known, the closest
  known **paid** parking is offered and said to be paid; otherwise an honest
  "nothing found" with the reason;
* a recommendation is kept ≥ 20 s unless it becomes invalid or something is
  ≥ 90 s better; passed (2 confirmations, ≥ 60 m beyond) and skipped parkings
  never come back;
* "Drive here" / "Next parking" / "Back to destination" re-route the
  RUNNING session (`useNavigation.changeDestination`); after arrival a new
  session is started for the same trip;
* voice: search start, the recommendation (once per parking), passed, next
  option, back to destination, GPS lost/restored, arrival (parking-specific
  text) — throttled per phrase and category; switchable without stopping
  navigation;
* GPS: fixes arrive about once a second even when stopped; a silent watcher is
  probed after 4 s; "lost" only after 12 s with no fix at all (banner, voice at
  most once per 3 min); weak GPS with hysteresis; a silent watcher is
  restarted every 20 s. A stopped car's GPS jitter is ignored (the arrow and
  the route line don't move); no "lost" for 10 s after returning to the app.
* Driving against the route (U-turn) is detected from the GPS heading and
  triggers an immediate reroute that starts in the driving direction. Only the
  part of the route ahead of the car is drawn.

All thresholds live in `constants/tripParking.ts`.

## Languages

`i18n/index.ts` holds the current language; `t()` looks an English text up in the
dictionary of that language. `useAppLanguage` (App.tsx) resolves the setting
(`auto` = phone language, else English), sets it before the first render and
remounts the app when it changes, so no component subscribes to the language and
the map reopens where it was. The picker is hidden during a trip.

`shared/` is language-free for the server's sake: it explains its verdicts in
English and the API sends those sentences. `i18n/dataText.ts` matches them against
known patterns and translates them; anything unknown (a note from a source) is
shown unchanged. Instructions come from Valhalla in the app's language
(`directions_options.language`) or, with OSRM, from `instructionGenerator.ts`.

## Routing

The app calls Valhalla `/route` directly (`EXPO_PUBLIC_VALHALLA_URL`); the API
uses Valhalla `/sources_to_targets` for real driving times to the best
candidates and reports reachability in `/health`. OSRM remains available only
when explicitly selected (`EXPO_PUBLIC_ROUTING_PROVIDER=osrm`); the public OSRM
demo is labelled "development only" in the UI. Google Directions is not used.

## Privacy

* The API logs route templates, status and latency only — never query strings
  or bodies (which contain coordinates).
* No location history is stored. Along-route requests are processed in memory.
* Reports store an HMAC of a random install id, the claim, an optional comment
  and the observation time — no IP, account or location.
* The app requests foreground location only; background location is blocked
  in `app.config.js`.
