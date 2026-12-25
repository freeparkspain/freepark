import { z } from 'zod';
import { API_LIMITS, REPORTED_STATUSES } from '../../../shared/api/contract';
import { FEE_FILTERS } from '../../../shared/parking/eligibility';
import { parseSchedule } from '../../../shared/parking/schedule';

// ─── Request validation ───────────────────────────────────────────────────────

const latitude = z.coerce.number().min(-90).max(90);
const longitude = z.coerce.number().min(-180).max(180);
const point = z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) });
const booleanFlag = z.enum(['true', 'false', '1', '0']).transform((value) => value === 'true' || value === '1');
const isoDate = z.string().max(40).refine((value) => Number.isFinite(Date.parse(value)), 'must be an ISO date-time');

const commonQuery = {
  arrival: isoDate.optional(),
  filter: z.enum(FEE_FILTERS).default('all'),
  includeUnverified: booleanFlag.default(false),
  includeRestricted: booleanFlag.default(false),
  includeCustomers: booleanFlag.default(false),
  minStay: z.coerce.number().int().min(0).max(API_LIMITS.maxMinStayMinutes).default(60),
  limit: z.coerce.number().int().min(1).max(API_LIMITS.maxResults).default(API_LIMITS.defaultResults),
};

export const NearbyQuery = z.object({
  lat: latitude,
  lon: longitude,
  radius: z.coerce.number().min(10).max(API_LIMITS.maxNearbyRadiusMeters).default(800),
  ...commonQuery,
});

export const BboxQuery = z.object({
  south: latitude,
  west: longitude,
  north: latitude,
  east: longitude,
  ...commonQuery,
}).refine((q) => q.north > q.south && q.east > q.west, 'bbox must have north > south and east > west')
  .refine(
    (q) => q.north - q.south <= API_LIMITS.maxBboxSpanDegrees && q.east - q.west <= API_LIMITS.maxBboxSpanDegrees,
    `bbox must span at most ${API_LIMITS.maxBboxSpanDegrees}° per side — zoom in`,
  );

export const AlongRouteBody = z.object({
  route: z.object({
    polyline6: z.string().min(2).max(200_000).optional(),
    coordinates: z.array(point).min(2).max(API_LIMITS.maxRoutePoints).optional(),
  }).refine((route) => (route.polyline6 === undefined) !== (route.coordinates === undefined), 'provide exactly one of polyline6 or coordinates'),
  routeDurationSeconds: z.number().min(0).max(86_400).optional(),
  departureTime: isoDate.optional(),
  corridorMeters: z.number().min(10).max(API_LIMITS.maxCorridorMeters).default(API_LIMITS.defaultCorridorMeters),
  destination: point.optional(),
  destinationRadiusMeters: z.number().min(0).max(API_LIMITS.maxDestinationRadiusMeters).default(800),
  filter: z.enum(FEE_FILTERS).default('free'),
  includeUnverifiedFree: z.boolean().default(false),
  includeRestricted: z.boolean().default(false),
  minStayMinutes: z.number().int().min(0).max(API_LIMITS.maxMinStayMinutes).default(60),
  maxWalkMeters: z.number().min(0).max(3_000).default(1_000),
  limit: z.number().int().min(1).max(50).default(10),
}).strict();

export const IdParams = z.object({ id: z.string().uuid() });

// Control characters are stripped from free text; length is bounded.
const freeText = (max: number) => z.string().max(max * 2)
  .transform((value) => value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim())
  .refine((value) => value.length <= max, `must be at most ${max} characters`);

export const ReportBody = z.object({
  parkingId: z.string().uuid(),
  reportedStatus: z.enum(REPORTED_STATUSES),
  observedAt: isoDate.optional(),
  comment: freeText(API_LIMITS.maxReportCommentLength).optional(),
  installId: z.string().regex(/^[A-Za-z0-9-]{16,128}$/, 'installId must be 16–128 letters, digits or dashes'),
}).strict();

export const ReportDecisionBody = z.object({
  decision: z.enum(['approve', 'reject']),
  note: freeText(500).optional(),
}).strict();

const scheduleString = z.string().min(1).max(500).refine((value) => parseSchedule(value).ok, 'schedule is not a supported opening_hours expression');

export const ParkingDecisionBody = z.object({
  claim: z.enum(['free', 'paid', 'conditional']),
  /** Required for 'conditional': base fee and schedule overrides. */
  feeRule: z.object({
    base: z.enum(['free', 'paid', 'unknown']),
    overrides: z.array(z.object({ claim: z.enum(['free', 'paid']), schedule: scheduleString })).max(10),
  }).optional(),
  maxStayMinutes: z.number().int().min(1).max(7 * 24 * 60).optional(),
  access: z.enum(['public', 'customers', 'permit', 'residents', 'private', 'no']).optional(),
  reason: freeText(500).refine((value) => value.length >= 5, 'reason is required'),
  expiresInDays: z.number().int().min(1).max(730).optional(),
}).strict().refine((body) => body.claim !== 'conditional' || body.feeRule !== undefined, 'conditional decisions need a feeRule');

export const ListQuery = z.object({
  status: z.enum(['pending', 'approved', 'rejected']).default('pending'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
