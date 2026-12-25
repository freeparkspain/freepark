# FreePark API v1

Types: `shared/api/contract.ts` (the app validates every response with
`shared/api/validate.ts`). Errors: `{ "error": "<code>", "message": "…" }`
with 400 (validation), 404, 409 (duplicate report), 413 (body too large),
429 (rate limit), 503 (database down / moderation disabled), 500.

Limits: radius ≤ 5 km · bbox ≤ 0.25° per side · ≤ 500 results · route ≤ 5 000
points and ≤ 300 km · corridor ≤ 1 km · body ≤ 512 KB · 120 req/min/IP ·
reports ≤ 5/h per install and ≤ 30/h per IP.

## `GET /health`

`{ status: ok|degraded|down, database: {ok}, routing: {configured, ok}, sources: [...] }`
— 503 when the database is down; `degraded` when Valhalla is configured but
unreachable. Sources list connection state, including unconnected ones.

## `GET /sources`

All declared sources with licence, attribution, connection state and last
successful import.

## `GET /parking/nearby`

`lat, lon, radius=800, arrival (ISO, ≤ 7 days ahead), filter=all|free|conditional|paid,
includeUnverified=false, includeRestricted=false, includeCustomers=false,
minStay=60, limit=100`

`includeCustomers=true` adds customers-only car parks (`fee.access = customers`,
verdict never `free`); `includeRestricted=true` adds every restricted one.

Nearest first. Each item has `fee` (full `ResolvedFeeInfo` with sources),
`evaluation` (verdict for `arrival`), `distanceMeters`, `why`.

## `GET /parking/search`

`south, west, north, east` + the same filter parameters. Used for the map
viewport. `truncated=true` means "zoom in".

## `POST /parking/along-route`

```json
{
  "route": { "polyline6": "…" },
  "routeDurationSeconds": 420,
  "departureTime": "2026-10-12T18:30:00Z",
  "destination": { "latitude": 36.7213, "longitude": -4.4214 },
  "corridorMeters": 150,
  "destinationRadiusMeters": 800,
  "filter": "free",
  "includeUnverifiedFree": false,
  "minStayMinutes": 60,
  "maxWalkMeters": 1000,
  "limit": 10
}
```

`route` takes exactly one of `polyline6` or `coordinates`. Candidates within
the corridor or near the destination are evaluated **at their own arrival
time** (departure + drive time), ranked by drive + walk + data quality, and
returned with `route: { alongRouteMeters, offsetMeters, driveSeconds,
driveSecondsKind: routed|estimated, detourSeconds, walkMetersToDestination }`.
With `VALHALLA_URL` set, the best 25 get real driving times from Valhalla's
matrix; otherwise times are geometric estimates (labelled in `why`).

## `GET /parking/:id`

`{ parking, history[≤20], attribution }`. Moderator identities are not exposed.

## `POST /parking/reports`

```json
{ "parkingId": "uuid", "reportedStatus": "free|paid|conditional|restricted|not_exist",
  "observedAt": "ISO (≤ 30 days old)", "comment": "≤ 500 chars", "installId": "16–128 [A-Za-z0-9-]" }
```

202 `{ id, status: "pending" }`. Never changes the claim directly. Three or
more distinct pending reports disputing a status within 30 days flag the
parking `needs_review`.

## Moderation (`Authorization: Bearer $ADMIN_TOKEN`, optional `X-Moderator: name`)

* `GET /admin/reports?status=pending&limit=50`
* `POST /admin/reports/:id/decision` `{ "decision": "approve"|"reject", "note"?: "…" }`
* `GET /admin/parkings/needs-review`
* `POST /admin/parkings/:id/decision`
  `{ "claim": "free"|"paid"|"conditional", "feeRule"?: {base, overrides:[{claim, schedule}]}, "maxStayMinutes"?, "access"?, "reason": "…", "expiresInDays"? }`
  — schedules must be supported `opening_hours` expressions.

Example:

```sh
curl -H "Authorization: Bearer $ADMIN_TOKEN" -H "X-Moderator: ana" \
  -H "Content-Type: application/json" \
  -d '{"decision":"approve","note":"photo of sign checked"}' \
  http://localhost:3000/admin/reports/<id>/decision
```
