// ─── Polite, bounded HTTP for external data sources ───────────────────────────
// Timeouts, a hard attempt limit, exponential backoff with jitter, Retry-After
// for 429/503, and a response size cap. Never retries 4xx other than 408/429.

export interface Logger {
  debug(obj: object, msg?: string): void;
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export interface FetchOptions {
  method?:        'GET' | 'POST';
  headers?:       Record<string, string>;
  body?:          string;
  timeoutMs?:     number;
  maxAttempts?:   number;
  baseDelayMs?:   number;
  maxDelayMs?:    number;
  maxBytes?:      number;
  signal?:        AbortSignal;
  logger?:        Logger;
  /** Label for logs — never the full URL with query (may contain tokens). */
  label?:         string;
  /** Injection points for tests. */
  fetchImpl?:     typeof fetch;
  sleep?:         (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function retryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

async function readLimited(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpError(`Response too large (${declared} bytes)`, response.status, false);
  }
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(`Response exceeded ${maxBytes} bytes`, response.status, false);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Fetch text with retries. Throws HttpError on final failure, AbortError on cancel. */
export async function fetchTextWithRetry(url: string, options: FetchOptions = {}): Promise<string> {
  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 30_000,
    maxAttempts = 3,
    baseDelayMs = 1_000,
    maxDelayMs = 30_000,
    maxBytes = 50_000_000,
    signal,
    logger,
    label = new URL(url).host,
    fetchImpl = fetch,
    sleep = defaultSleep,
  } = options;

  let lastError: HttpError | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const started = Date.now();
    let delayHint: number | null = null;

    try {
      const response = await fetchImpl(url, { method, headers, body, signal: controller.signal });
      if (response.ok) {
        const text = await readLimited(response, maxBytes);
        logger?.debug({ source: label, status: response.status, ms: Date.now() - started, attempt }, 'source fetch ok');
        return text;
      }
      const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
      delayHint = retryAfterMs(response.headers.get('retry-after'));
      lastError = new HttpError(`HTTP ${response.status} from ${label}`, response.status, retryable);
      await response.body?.cancel().catch(() => undefined);
    } catch (error) {
      if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      if (error instanceof HttpError) {
        lastError = error;
      } else {
        const timedOut = controller.signal.aborted;
        lastError = new HttpError(
          timedOut ? `Timeout after ${timeoutMs} ms from ${label}` : `Network error from ${label}: ${error instanceof Error ? error.message : 'unknown'}`,
          null,
          true,
        );
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }

    if (!lastError.retryable || attempt === maxAttempts) break;
    const backoff = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
    const jitter = Math.round(backoff * 0.2 * Math.random());
    const delay = Math.min(maxDelayMs, Math.max(delayHint ?? 0, backoff + jitter));
    logger?.warn({ source: label, attempt, status: lastError.status, delayMs: delay, error: lastError.message }, 'source fetch failed, retrying');
    await sleep(delay);
  }
  logger?.error({ source: label, status: lastError?.status ?? null, error: lastError?.message }, 'source fetch failed');
  throw lastError ?? new HttpError(`Request to ${label} failed`, null, false);
}

export async function fetchJsonWithRetry<T = unknown>(url: string, options: FetchOptions = {}): Promise<T> {
  const text = await fetchTextWithRetry(url, options);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(`Invalid JSON from ${options.label ?? new URL(url).host}`, null, false);
  }
}
