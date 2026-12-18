import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { authenticate } from '../../middleware/auth.js';
import { validateQuery } from '../../middleware/validate.js';

export const alertsRouter = Router();

alertsRouter.use(authenticate);

const listAlertsQuerySchema = z.object({
  ward_id: z.coerce.number().int().positive().optional(),
  includeExpired: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

alertsRouter.get('/', validateQuery(listAlertsQuerySchema), async (req, res, next) => {
  try {
    const { ward_id, includeExpired, page, limit } = (
      req as unknown as { validatedQuery: z.infer<typeof listAlertsQuerySchema> }
    ).validatedQuery;

    const andConditions: Record<string, unknown>[] = [];
    if (ward_id !== undefined) {
      andConditions.push({
        OR: [{ wardId: ward_id }, { wardId: null }],
      });
    }
    if (!includeExpired) {
      andConditions.push({
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      });
    }

    const where = andConditions.length ? { AND: andConditions } : {};

    const [total, items] = await Promise.all([
      prisma.alert.count({ where }),
      prisma.alert.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          ward: { select: { id: true, name: true } },
          user: { select: { id: true, name: true } },
        },
      }),
    ]);

    res.json({
      items: items.map((a) => ({
        id: a.id,
        wardId: a.wardId,
        wardName: a.ward?.name ?? 'All wards',
        level: a.level,
        message: a.message,
        source: a.source,
        createdBy: a.user?.name ?? 'CivicPulse AI Engine',
        createdAt: a.createdAt,
        expiresAt: a.expiresAt,
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (err) {
    next(err);
  }
});
