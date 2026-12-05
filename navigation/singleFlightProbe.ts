// ─── Single-flight liveness probe with timeout (pure, no RN imports) ──────────
// A one-shot OS fix request can't be cancelled. If it outlives our timeout, a
// later probe must NOT start a second native request on top of it: it waits on
// the one still pending instead (again bounded by the timeout). A request that
// never settles (hung native call) is abandoned after `staleAfterMs`, so it
// can't disable probing for the rest of the trip.

export function createSingleFlightProbe<T>(
  fetchOnce: () => Promise<T | null>,
  timeoutMs: number,
  staleAfterMs: number,
  now: () => number = Date.now,
): () => Promise<T | null> {
  let pending: { request: Promise<T | null>; startedAt: number } | null = null;

  return async () => {
    if (pending && now() - pending.startedAt >= staleAfterMs) pending = null; // hung: abandon
    if (!pending) {
      const request = fetchOnce().catch(() => null);
      const entry = { request, startedAt: now() };
      pending = entry;
      void request.then(() => {
        if (pending === entry) pending = null;
      });
    }
    const inFlight = pending.request;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });
    try {
      return await Promise.race([inFlight, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
