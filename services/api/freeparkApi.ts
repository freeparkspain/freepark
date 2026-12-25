import { t } from '../../i18n';
import { translateDataText } from '../../i18n/dataText';
import {
  AlongRouteRequest,
  ApiErrorBody,
  ParkingDetailResponse,
  ParkingListResponse,
  ReportRequest,
  ReportResponse,
} from '../../shared/api/contract';
import { parseParkingDetailResponse, parseParkingListResponse } from '../../shared/api/validate';
import { FeeFilter } from '../../shared/parking/eligibility';
import { BBox, LatLng } from '../../types/parking';
import { API_BASE_URL, API_TIMEOUT_MS } from '../../constants/api';

// ─── FreePark API client ──────────────────────────────────────────────────────
// Every response is validated against the shared contract before use. Errors
// are typed so the UI can tell "no server configured", "offline", "timeout"
// and "server error" apart instead of showing a generic failure.

export type ApiErrorKind = 'not_configured' | 'network' | 'timeout' | 'http' | 'invalid_response';

export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    message: string,
    readonly status: number | null = null,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export interface ApiClientOptions {
  baseUrl:    string | null;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface ListQuery {
  filter?:                FeeFilter;
  includeUnverifiedFree?: boolean;
  includeRestricted?:     boolean;
  includeCustomers?:      boolean;
  arrival?:               Date;
  minStayMinutes?:        number;
  limit?:                 number;
}

function listParams(query: ListQuery): string[] {
  const params: string[] = [];
  if (query.filter) params.push(`filter=${query.filter}`);
  if (query.includeUnverifiedFree) params.push('includeUnverified=true');
  if (query.includeRestricted) params.push('includeRestricted=true');
  if (query.includeCustomers) params.push('includeCustomers=true');
  if (query.arrival) params.push(`arrival=${encodeURIComponent(query.arrival.toISOString())}`);
  if (query.minStayMinutes !== undefined) params.push(`minStay=${Math.round(query.minStayMinutes)}`);
  if (query.limit !== undefined) params.push(`limit=${Math.round(query.limit)}`);
  return params;
}

const fixed = (value: number) => value.toFixed(6);

export class FreeParkApi {
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: ApiClientOptions) {
    this.timeoutMs = options.timeoutMs ?? API_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  get configured(): boolean {
    return this.options.baseUrl !== null;
  }

  get baseUrl(): string | null {
    return this.options.baseUrl;
  }

  private async request(path: string, init: RequestInit, signal?: AbortSignal): Promise<unknown> {
    const base = this.options.baseUrl;
    if (!base) throw new ApiError('not_configured', t('FreePark server is not configured (EXPO_PUBLIC_API_URL).'));

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const onAbort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', onAbort, { once: true });

    let response: Response;
    try {
      response = await this.fetchImpl(`${base}${path}`, {
        ...init,
        headers: { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
        signal: controller.signal,
      });
    } catch {
      if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      if (timedOut) throw new ApiError('timeout', t('The FreePark server did not answer in time.'));
      throw new ApiError('network', t('Cannot reach the FreePark server. Check your connection.'));
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }

    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (!response.ok) {
      const error = (body ?? {}) as Partial<ApiErrorBody>;
      throw new ApiError(
        'http',
        typeof error.message === 'string' ? translateDataText(error.message) : t('FreePark server error ({status}).', { status: response.status }),
        response.status,
        typeof error.error === 'string' ? error.error : null,
      );
    }
    if (body === null) throw new ApiError('invalid_response', t('The FreePark server sent an invalid response.'));
    return body;
  }

  private parseList(json: unknown): ParkingListResponse {
    const parsed = parseParkingListResponse(json);
    if (!parsed) throw new ApiError('invalid_response', t('The FreePark server sent an unexpected response.'));
    return parsed.response;
  }

  async searchBbox(bbox: BBox, query: ListQuery, signal?: AbortSignal): Promise<ParkingListResponse> {
    const params = [
      `south=${fixed(bbox.south)}`, `west=${fixed(bbox.west)}`,
      `north=${fixed(bbox.north)}`, `east=${fixed(bbox.east)}`,
      ...listParams(query),
    ];
    return this.parseList(await this.request(`/parking/search?${params.join('&')}`, { method: 'GET' }, signal));
  }

  async nearby(center: LatLng, radiusMeters: number, query: ListQuery, signal?: AbortSignal): Promise<ParkingListResponse> {
    const params = [
      `lat=${fixed(center.latitude)}`, `lon=${fixed(center.longitude)}`, `radius=${Math.round(radiusMeters)}`,
      ...listParams(query),
    ];
    return this.parseList(await this.request(`/parking/nearby?${params.join('&')}`, { method: 'GET' }, signal));
  }

  async alongRoute(body: AlongRouteRequest, signal?: AbortSignal): Promise<ParkingListResponse> {
    return this.parseList(await this.request('/parking/along-route', { method: 'POST', body: JSON.stringify(body) }, signal));
  }

  async getParking(id: string, signal?: AbortSignal): Promise<ParkingDetailResponse> {
    const parsed = parseParkingDetailResponse(
      await this.request(`/parking/${encodeURIComponent(id)}`, { method: 'GET' }, signal),
    );
    if (!parsed) throw new ApiError('invalid_response', t('The FreePark server sent an unexpected response.'));
    return parsed;
  }

  async submitReport(report: ReportRequest, signal?: AbortSignal): Promise<ReportResponse> {
    const json = await this.request('/parking/reports', { method: 'POST', body: JSON.stringify(report) }, signal);
    const body = json as Partial<ReportResponse>;
    if (typeof body.id !== 'string' || body.status !== 'pending') {
      throw new ApiError('invalid_response', t('The FreePark server sent an unexpected response.'));
    }
    return { id: body.id, status: 'pending', message: typeof body.message === 'string' ? body.message : '' };
  }
}

export const freeParkApi = new FreeParkApi({ baseUrl: API_BASE_URL });

/** Short, user-facing description of an API failure. */
export function describeApiError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === 'http' && error.status === 429) return t('Too many requests — please wait a moment.');
    return error.message;
  }
  return t('Something went wrong talking to the FreePark server.');
}
