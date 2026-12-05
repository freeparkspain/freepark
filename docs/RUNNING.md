# Running FreePark

Three independent parts. The app works on its own (OSM data read directly,
public OSRM demo routing — both labelled as such); each server part you add
upgrades it.

| You run | You get |
|---|---|
| App only | Map, OSM parking (unverified), development routing |
| + API + PostGIS | Multi-source statuses, official Málaga data, reports, along-route search |
| + Valhalla | Self-hosted routing in the app; routed detour times in the API |

## 1. Server stack with Docker Compose (recommended)

Requirements: Docker with Compose v2 and enough RAM/disk for the first
Valhalla tile build (several GB for a regional extract; if the build gets
killed, lower `VALHALLA_THREADS` — advice from the official Valhalla Docker
docs). These figures were not measured for FreePark.

```sh
cp infra/.env.example infra/.env          # set POSTGRES_PASSWORD, REPORT_HASH_SALT, OVERPASS_USER_AGENT, ADMIN_TOKEN
./infra/valhalla/prepare-region.sh         # optional pre-download; otherwise the container downloads VALHALLA_PBF_URL
docker compose --env-file infra/.env up -d --build
docker compose logs -f valhalla            # first start builds routing tiles (minutes to an hour)
```

Then load data (the worker also does this on its own schedule):

```sh
docker compose exec api node dist/backend/src/cli/import.js --source malaga-aparcamientos-rotacion
docker compose exec api node dist/backend/src/cli/import.js --source malaga-aparcamientos-residentes
docker compose exec api node dist/backend/src/cli/import.js --source osm --city malaga   # ~24 tiles, polite delays
```

Check:

```sh
curl http://127.0.0.1:3000/health
curl "http://127.0.0.1:3000/parking/nearby?lat=36.7175&lon=-4.42&radius=1000"
curl -X POST http://127.0.0.1:8002/route -H 'Content-Type: application/json' \
  -d '{"locations":[{"lat":36.7196,"lon":-4.4200},{"lat":36.7245,"lon":-4.4268}],"costing":"auto"}'
```

### Valhalla road data

* Default region: Geofabrik **Andalucía** (~195 MB PBF). Any Geofabrik URL works
  via `VALHALLA_PBF_URL` (Spain ≈ 1.5 GB).
* Smaller graph: `CLIP_BBOX=-5.1,36.3,-3.7,37.3 ./infra/valhalla/prepare-region.sh`
  (needs `osmium-tool`) keeps only Málaga province.
* Tiles are built once into `infra/valhalla/custom_files/` and reused
  (`use_tiles_ignore_pbf=True`). To refresh roads: re-run the prepare script,
  set `force_rebuild: "True"` for one start, then set it back.
* Valhalla is ready when `GET /status` answers 200; until then routing fails
  with "No connection to the routing server".

## 2. API without Docker (development)

Requirements: Node ≥ 20, PostgreSQL ≥ 15 with PostGIS 3.

```sh
createdb freepark && psql freepark -c 'CREATE EXTENSION postgis'
cd backend
npm install
cp .env.example .env        # edit DATABASE_URL etc.
set -a; . ./.env; set +a
npm run migrate             # schema + cities + declared sources
npm run import -- --source malaga-aparcamientos-rotacion
npm run import -- --all --city malaga
npm run dev                 # API on :3000
npm run worker:dev          # optional scheduler (imports + expiry)
```

`npm run import -- --source osm --dry-run` fetches and normalises without a
database (prints counts per claim, rejected records, warnings).

## 3. Mobile app

```sh
npm install
cp .env.example .env        # Google Maps key, API and Valhalla URLs
npx expo start              # Expo Go, or a development build
```

* **From a phone, `localhost` is the phone.** Use your computer's LAN IP in
  `EXPO_PUBLIC_API_URL` / `EXPO_PUBLIC_VALHALLA_URL` and bind the Compose
  ports to `0.0.0.0` (edit `docker-compose.yml`) on a trusted network only.
* `EXPO_PUBLIC_*` values are compiled in: restart Expo with `-c` after editing.
* Production builds need **HTTPS** endpoints (iOS ATS and Android block
  cleartext HTTP outside development).

### Expo Go vs development build

| Feature | Expo Go | Dev / production build |
|---|---|---|
| Map | iOS: Apple Maps fallback (no Google SDK); Android: Google | Google Maps (key from `.env`) |
| Location, routing, voice (`expo-speech`) | Works | Works |
| Permission text from `app.config.js` | Expo Go's own text | FreePark's text |
| Navigation with the screen off / app in background | No | No — not implemented (see below) |

### During a trip

* The screen is kept awake (`expo-keep-awake`) while a trip runs, because a
  locked phone puts the app in the background. Works in Expo Go and builds.
* Keep FreePark in the foreground (e.g. in a phone holder). The trip card says
  so.

### Background navigation (not implemented, on purpose)

FreePark tracks location **only while the app is in the foreground**. When the
app returns from the background mid-trip, the GPS watcher is restarted if no
fix arrives within 4 s, and the trip continues. Voice prompts also stop in the
background. Supporting navigation with the screen off would need
`expo-task-manager` + `Location.startLocationUpdatesAsync`, iOS
`UIBackgroundModes: location, audio`, Android `ACCESS_BACKGROUND_LOCATION` +
a foreground service, store-policy justification and testing on real devices.
`app.config.js` currently blocks those permissions explicitly.

## Environment variables

### App (`.env`)

| Variable | Required | Meaning |
|---|---|---|
| `EXPO_PUBLIC_GOOGLE_MAPS_API_KEY` | for Google basemap in builds | Restrict to `com.freepark.app` + Maps SDKs |
| `EXPO_PUBLIC_API_URL` | no | FreePark API base URL; unset = direct OSM (unverified) |
| `EXPO_PUBLIC_ROUTING_PROVIDER` | no | `valhalla` or `osrm`; default `valhalla` when a Valhalla URL is set, else `osrm` |
| `EXPO_PUBLIC_VALHALLA_URL` | for self-hosted routing | e.g. `http://192.168.1.20:8002` |
| `EXPO_PUBLIC_OSRM_BASE_URL` | no | Own OSRM; unset with provider `osrm` = public demo (dev only) |

### API (`backend/.env` or Compose)

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | — (required) | PostgreSQL connection string |
| `PORT`, `HOST` | 3000, 0.0.0.0 | Listen address |
| `VALHALLA_URL`, `VALHALLA_TIMEOUT_MS` | unset, 5000 | Routed detour times + `/health` |
| `OVERPASS_URLS` | overpass-api.de | Comma-separated, tried in order |
| `OVERPASS_USER_AGENT` | placeholder | **Set** with contact info |
| `OVERPASS_TILE_DEGREES`, `OVERPASS_DELAY_MS` | 0.04, 5000 | Import tiling / politeness |
| `ADMIN_TOKEN` | unset | ≥ 24 chars; unset disables `/admin` |
| `REPORT_HASH_SALT` | required in production | HMAC key for install ids |
| `RATE_LIMIT_PER_MINUTE` | 120 | Per IP |
| `REPORTS_PER_HOUR`, `REPORTS_PER_IP_PER_HOUR` | 5, 30 | Report quotas |
| `BODY_LIMIT_BYTES` | 512000 | Request body cap |
| `TRUST_PROXY` | false | Set `true` behind a reverse proxy |
| `IMPORT_INTERVAL_HOURS`, `RESOLVE_INTERVAL_MINUTES` | 24, 15 | Worker cadence |
| `IMPORT_SOURCES` | all connected | Comma-separated subset for the worker |
| `SOURCES_CONFIG_FILE` | unset | Extra GeoJSON sources (docs/DATA_SOURCES.md) |

## Checks

```sh
# app
npx tsc --noEmit -p .      # types
npm test                   # Jest: shared rules, routing, trip logic, cache…
npm run lint               # ESLint (pre-existing React-Compiler findings remain)
npx expo-doctor
npx expo export --platform android   # Metro + Hermes bundle

# API
cd backend
npm run typecheck
npm test                   # Vitest on PGlite + PostGIS: real migrations & spatial SQL
npm run build
```
