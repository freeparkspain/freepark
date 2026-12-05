import { GeoPoint } from '../../../shared/geo';

// ─── Valhalla (self-hosted routing) — server-side use ────────────────────────
// Used for: /health reachability and real driving times to candidate parkings
// (sources_to_targets). The app talks to Valhalla's /route directly.

export interface RoutingProbe {
  ok:     boolean;
  error?: string;
}

export interface ValhallaClient {
  status(): Promise<RoutingProbe>;
  /** Driving seconds from `source` to each target (null = unreachable). */
  drivingTimes(source: GeoPoint, targets: GeoPoint[], signal?: AbortSignal): Promise<(number | null)[]>;
}

const MAX_MATRIX_TARGETS = 50;

export function createValhallaClient(baseUrl: string, timeoutMs: number, fetchImpl: typeof fetch = fetch): ValhallaClient {
  const root = baseUrl.replace(/\/+$/, '');

  async function request(path: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await fetchImpl(`${root}${path}`, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  return {
    async status() {
      try {
        const response = await request('/status', { method: 'GET' });
        return response.ok ? { ok: true } : { ok: false, error: `HTTP ${response.status}` };
      } catch (error) {
        return { ok: false, error: error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'unreachable' };
      }
    },

    async drivingTimes(source, targets, signal) {
      if (targets.length === 0) return [];
      const limited = targets.slice(0, MAX_MATRIX_TARGETS);
      const response = await request('/sources_to_targets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sources: [{ lat: source.latitude, lon: source.longitude }],
          targets: limited.map((target) => ({ lat: target.latitude, lon: target.longitude })),
          costing: 'auto',
          units: 'kilometers',
        }),
      }, signal);
      if (!response.ok) throw new Error(`Valhalla matrix HTTP ${response.status}`);
      const json = await response.json() as { sources_to_targets?: unknown };
      return parseMatrixTimes(json, limited.length);
    },
  };
}

/** Accepts Valhalla's nested `sources_to_targets: [[{to_index, time}]]` format. */
export function parseMatrixTimes(json: { sources_to_targets?: unknown }, targetCount: number): (number | null)[] {
  const times: (number | null)[] = new Array(targetCount).fill(null);
  const rows = json.sources_to_targets;
  if (!Array.isArray(rows) || !Array.isArray(rows[0])) return times;
  for (const cell of rows[0] as unknown[]) {
    if (!cell || typeof cell !== 'object') continue;
    const { to_index: index, time } = cell as { to_index?: unknown; time?: unknown };
    if (typeof index === 'number' && index >= 0 && index < targetCount && typeof time === 'number' && Number.isFinite(time)) {
      times[index] = time;
    }
  }
  return times;
}
