import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { authenticate } from '../../middleware/auth.js';
import { validateBody, validateParams, validateQuery } from '../../middleware/validate.js';
import { NotFoundError } from '../../utils/errors.js';

export const notificationsRouter = Router();

notificationsRouter.use(authenticate);

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  unreadOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const patchNotificationSchema = z.object({
  read: z.boolean().default(true),
});

notificationsRouter.get('/', validateQuery(listQuerySchema), async (req, res, next) => {
  try {
    const { page, limit, unreadOnly } = (
      req as unknown as { validatedQuery: z.infer<typeof listQuerySchema> }
    ).validatedQuery;

    const where = {
      userId: req.user!.id,
      ...(unreadOnly ? { readAt: null } : {}),
    };

    const [total, unreadCount, items] = await Promise.all([
      prisma.notification.count({ where }),
      prisma.notification.count({ where: { userId: req.user!.id, readAt: null } }),
      prisma.notification.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    res.json({
      items,
      unreadCount,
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

notificationsRouter.patch('/read-all', async (req, res, next) => {
  try {
    const result = await prisma.notification.updateMany({
      where: { userId: req.user!.id, readAt: null },
      data: { readAt: new Date() },
    });
    res.json({ updatedCount: result.count });
  } catch (err) {
    next(err);
  }
});

notificationsRouter.patch(
  '/:id',
  validateParams(idParamSchema),
  validateBody(patchNotificationSchema),
  async (req, res, next) => {
    try {
      const { id } = (req as unknown as { validatedParams: { id: number } }).validatedParams;
      const { read } = req.body as { read: boolean };

      const existing = await prisma.notification.findFirst({
        where: { id, userId: req.user!.id },
      });

      if (!existing) {
        throw new NotFoundError('Notification not found');
      }

      const updated = await prisma.notification.update({
        where: { id },
        data: { readAt: read ? existing.readAt ?? new Date() : null },
      });

      res.json({ notification: updated });
    } catch (err) {
      next(err);
    }
  },
);
