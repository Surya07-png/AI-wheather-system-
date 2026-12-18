import { z } from 'zod';

export const REPORT_TYPES = [
  'overflowing_bin',
  'illegal_dumping',
  'blocked_drain',
  'waterlogging',
  'fallen_tree',
] as const;

export const REPORT_STATUSES = ['open', 'in_progress', 'resolved'] as const;

const requiredCoord = (min: number, max: number) =>
  z.preprocess(
    (v) => (v === '' || v === null ? undefined : v),
    z.coerce.number().min(min).max(max),
  );

/**
 * Ward is intentionally absent: the server derives it from lat/lng using the
 * verified KGIS polygons. A client-supplied wardId is never authoritative.
 */
export const createReportSchema = z.object({
  type: z.enum(REPORT_TYPES),
  severity: z.coerce.number().int().min(1).max(3),
  description: z.string().trim().min(5, 'Description must be at least 5 characters').max(1000),
  lat: requiredCoord(-90, 90),
  lng: requiredCoord(-180, 180),
});

export const myReportsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(REPORT_STATUSES).optional(),
});

export const adminReportsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(REPORT_STATUSES).optional(),
  wardId: z.coerce.number().int().positive().optional(),
  ward: z.coerce.number().int().positive().optional(),
  type: z.enum(REPORT_TYPES).optional(),
  severity: z.coerce.number().int().min(1).max(3).optional(),
  q: z.string().trim().max(120).optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  sort: z
    .enum([
      'createdAt:desc',
      'createdAt:asc',
      'severity:desc',
      'severity:asc',
      'status:asc',
      'status:desc',
    ])
    .default('createdAt:desc'),
});

export const adminUpdateReportSchema = z
  .object({
    status: z.enum(REPORT_STATUSES).optional(),
    assignedTo: z.string().trim().max(100).nullable().optional(),
    note: z.string().trim().max(500).optional(),
  })
  .refine((d) => d.status !== undefined || d.assignedTo !== undefined || d.note !== undefined, {
    message: 'At least one of status, assignedTo, or note must be provided',
  });

export const adminBulkUpdateSchema = z.object({
  ids: z.array(z.coerce.number().int().positive()).min(1).max(100),
  status: z.enum(REPORT_STATUSES),
  assignedTo: z.string().trim().max(100).nullable().optional(),
  note: z.string().trim().max(500).optional(),
});

/** Privacy-safe marker feed for the admin map: no reporter, description, or photo. */
export const adminMapReportsQuerySchema = z.object({
  status: z.enum(REPORT_STATUSES).optional(),
  wardId: z.coerce.number().int().positive().optional(),
  type: z.enum(REPORT_TYPES).optional(),
  severity: z.coerce.number().int().min(1).max(3).optional(),
  limit: z.coerce.number().int().min(1).max(2000).default(1000),
});
