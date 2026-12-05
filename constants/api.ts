// ─── FreePark API endpoint ────────────────────────────────────────────────────
// EXPO_PUBLIC_API_URL points at the FreePark backend (backend/). When unset the
// app reads OpenStreetMap directly through Overpass — clearly labelled as
// unverified data — so the map still works without a server.
//
// From a phone, `localhost` is the PHONE: use your computer's LAN address,
// e.g. http://192.168.1.20:3000 (see docs/RUNNING.md).

function normaliseUrl(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed.replace(/\/+$/, '');
}

export const API_BASE_URL: string | null = normaliseUrl(process.env.EXPO_PUBLIC_API_URL);

export const API_TIMEOUT_MS = 10_000;

/** Map viewport fetches ask for at most this many parkings (server cap: 500). */
export const API_VIEWPORT_LIMIT = 500;
