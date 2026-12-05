# Data sources, licences and attribution

| Source id | Kind | Status | Licence | What it can say |
|---|---|---|---|---|
| `osm` | community | connected (Overpass) | ODbL 1.0 | fee / conditional fee / max stay / access / opening hours / entrances / geometry |
| `malaga-aparcamientos-rotacion` | official | connected | CC BY-SA 4.0 (portal `license_id` `by-sa-40`) | municipal car parks with public *rotation* (pay-per-time) spaces → **paid**, capacity |
| `malaga-aparcamientos-residentes` | official | connected | CC BY-SA 4.0 | car parks with resident (permit) spaces; paid where rotation spaces are listed |
| `user-reports` | users | connected | — | free / paid / conditional / restricted / not existing — after moderation only |
| `moderation` | moderators | connected | — | explicit dispute resolutions |
| `malaga-sare-zones` | official | **unavailable** | — | the portal only has 2013 SARE statistics, no current zone geometry/schedules |
| `operator-feed` | operator | **not configured** | — | needs an agreement and credentials with a parking operator |

Verified on 2026-10-12 against `https://datosabiertos.malaga.eu` (CKAN API):
the two Málaga datasets above are GeoJSON (EPSG:4326) with `ID_EQUIPAMIENTO`,
`TOOLTIP` and a free-text `FINALIDAD` ("450 Plazas Públicas a Rotación …").
The adapter reads only space counts and the "rotación" wording; it does **not**
use the "Plazas Libres" text (it is static, not live occupancy) and invents no
tariffs or hours. The portal's metadata shows the title "CC BY 4.0" while the
`license_id`/URL say BY-SA 4.0 — FreePark follows the stricter BY-SA.

The municipal *occupancy* CSV (`ocupacion-aparcamientos-publicos-municipales`)
exists, but its car-park codes (AL, MA, CA, PA…) are not linked to the
location datasets, so it is not integrated (no guessing of the mapping).

## Bundled OpenStreetMap snapshot

`data/osm/malaga-parking.json` is shipped inside the app: every parking in the
Málaga bbox (`shared/cities.ts`) with its zone shape, cut from a Geofabrik
extract by `scripts/build_parking_snapshot.py` (same selection as the app's
Overpass query). The file records the OSM data date (`generatedAt`) and the
ODbL notice; the app dates every parking from it with that date. Refresh it
from time to time:

```sh
pip install osmium
curl -LO https://download.geofabrik.de/europe/spain/andalucia-latest.osm.pbf
python scripts/build_parking_snapshot.py andalucia-latest.osm.pbf --city malaga
```

The file is an extract of the OpenStreetMap database and stays under ODbL 1.0
(© OpenStreetMap contributors); the map shows the attribution.

## Attribution requirements

* **OpenStreetMap (ODbL)**: "© OpenStreetMap contributors" wherever OSM-derived
  data is shown. The app shows it on the map and on every details screen; the
  API returns an `attribution` array in every list/detail response.
  A database containing OSM data that you *publicly use* is a "Derivative
  Database" under ODbL — offer it under ODbL on request. Mixing with CC BY-SA
  data has share-alike implications: get legal advice before publishing an
  extract of the combined database.
* **Ayuntamiento de Málaga (CC BY-SA 4.0)**: credit "Ayuntamiento de Málaga —
  Portal de Datos Abiertos (datosabiertos.malaga.eu)"; legal notice:
  http://www.malaga.eu/portal/menu/varios/avisoLegal
* **Google Maps** basemap: governed by the Google Maps Platform terms; the SDK
  renders Google's own attribution.
* **Valhalla** (MIT) routes on OSM data (ODbL) — routes shown to users are
  OSM-derived.

## External service etiquette

* **Overpass**: the importer runs *sequential* tile queries with a delay
  (`OVERPASS_DELAY_MS`, default 5 s), sends an identifying `User-Agent`
  (`OVERPASS_USER_AGENT` — put real contact details there), backs off on 429
  (honouring `Retry-After`) and 5xx, and treats `remark: runtime error` as a
  failed tile. An incomplete run never deactivates records. The app's
  direct-Overpass mode is a fallback for development or server outages.
* **Geofabrik** extracts for Valhalla: download once and rebuild tiles when you
  need fresh roads (e.g. monthly), not continuously.

## Adding a source

1. **GeoJSON point dataset** (another city's car parks, an operator export):
   declare it in a JSON file and set `SOURCES_CONFIG_FILE`. See
   `backend/config/sources.example.json`; the schema is validated at start-up
   (`backend/src/sources/registry.ts`). The `mapping.claim` must reflect what
   the publisher actually states.
2. **Anything else** (APIs, polygons, schedules): implement `SourceAdapter`
   (`backend/src/sources/types.ts`) returning `NormalizedSourceRecord`s, and
   register it in `buildRegistry`. Reliability and TTLs belong in the
   descriptor — they drive confirmation and staleness.

## Adding a city

Add an entry to `shared/cities.ts` (id, time zone, bbox), restart the API (it
upserts cities on migrate), and run `npm run import -- --all --city <id>`.
