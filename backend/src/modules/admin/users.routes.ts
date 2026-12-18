import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { authenticate, requireRole } from '../../middleware/auth.js';
import { validateBody, validateParams, validateQuery } from '../../middleware/validate.js';
import { writeAuditLog } from '../../services/audit.js';
import { hashPassword, PASSWORD_POLICY_MSG, PASSWORD_POLICY_REGEX } from '../../utils/crypto.js';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors.js';

export const adminUsersRouter = Router();

adminUsersRouter.use(authenticate, requireRole('ADMIN'));

const listUsersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  role: z.enum(['ADMIN', 'CITIZEN']).optional(),
  isActive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  q: z.string().trim().max(100).optional(),
});

const createUserSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().toLowerCase(),
  password: z.string().regex(PASSWORD_POLICY_REGEX, PASSWORD_POLICY_MSG),
  role: z.enum(['ADMIN', 'CITIZEN']).default('CITIZEN'),
  wardId: z.coerce.number().int().positive().nullable().optional(),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9]{7,15}$/)
    .optional()
    .or(z.literal('')),
});

const updateUserSchema = z.object({
  role: z.enum(['ADMIN', 'CITIZEN']).optional(),
  isActive: z.boolean().optional(),
  wardId: z.coerce.number().int().positive().nullable().optional(),
  unlock: z.boolean().optional(),
  newPassword: z.string().regex(PASSWORD_POLICY_REGEX, PASSWORD_POLICY_MSG).optional(),
});

const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

adminUsersRouter.get('/', validateQuery(listUsersQuerySchema), async (req, res, next) => {
  try {
    const { page, limit, role, isActive, q } = (
      req as unknown as { validatedQuery: z.infer<typeof listUsersQuerySchema> }
    ).validatedQuery;

    const where: Record<string, unknown> = {};
    if (role) where.role = role;
    if (isActive !== undefined) where.isActive = isActive;
    if (q) {
      where.OR = [{ name: { contains: q } }, { email: { contains: q } }];
    }

    const [total, users] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          wardId: true,
          ward: { select: { id: true, name: true } },
          phone: true,
          isActive: true,
          failedLoginAttempts: true,
          lockedUntil: true,
          createdAt: true,
          lastLoginAt: true,
        },
      }),
    ]);

    res.json({
      items: users,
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

adminUsersRouter.post('/', validateBody(createUserSchema), async (req, res, next) => {
  try {
    const { name, email, password, role, wardId, phone } = req.body as z.infer<typeof createUserSchema>;

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictError('Email is already registered');
    }

    if (wardId) {
      const ward = await prisma.ward.findUnique({ where: { id: wardId } });
      if (!ward) throw new BadRequestError('Ward not found');
    }

    const passwordHash = await hashPassword(password);
    const created = await prisma.user.create({
      data: {
        name,
        email,
        passwordHash,
        role,
        wardId: wardId ?? null,
        phone: phone || null,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        wardId: true,
        ward: { select: { id: true, name: true } },
        phone: true,
        isActive: true,
        createdAt: true,
      },
    });

    await writeAuditLog({
      userId: req.user!.id,
      role: req.user!.role,
      action: 'USER_CREATED',
      entity: 'user',
      entityId: created.id,
      metadata: { targetEmail: created.email, targetRole: created.role },
      ip: req.ip,
    });

    res.status(201).json({ user: created });
  } catch (err) {
    next(err);
  }
});

adminUsersRouter.patch(
  '/:id',
  validateParams(idParamSchema),
  validateBody(updateUserSchema),
  async (req, res, next) => {
    try {
      const { id } = (req as unknown as { validatedParams: { id: number } }).validatedParams;
      const body = req.body as z.infer<typeof updateUserSchema>;

      const target = await prisma.user.findUnique({ where: { id } });
      if (!target) {
        throw new NotFoundError('User not found');
      }

      if (id === req.user!.id && body.isActive === false) {
        throw new BadRequestError('You cannot disable your own active admin account');
      }
      if (id === req.user!.id && body.role && body.role !== 'ADMIN') {
        throw new BadRequestError('You cannot demote your own admin account');
      }

      if (body.wardId) {
        const ward = await prisma.ward.findUnique({ where: { id: body.wardId } });
        if (!ward) throw new BadRequestError('Ward not found');
      }

      const data: Record<string, unknown> = {};
      if (body.role !== undefined) data.role = body.role;
      if (body.isActive !== undefined) data.isActive = body.isActive;
      if (body.wardId !== undefined) data.wardId = body.wardId;
      if (body.unlock) {
        data.failedLoginAttempts = 0;
        data.lockedUntil = null;
      }
      if (body.newPassword) {
        data.passwordHash = await hashPassword(body.newPassword);
        data.failedLoginAttempts = 0;
        data.lockedUntil = null;
      }

      const updated = await prisma.user.update({
        where: { id },
        data,
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          wardId: true,
          ward: { select: { id: true, name: true } },
          isActive: true,
          lockedUntil: true,
          lastLoginAt: true,
        },
      });

      if (body.isActive === false || body.newPassword) {
        await prisma.refreshToken.updateMany({
          where: { userId: id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }

      await writeAuditLog({
        userId: req.user!.id,
        role: req.user!.role,
        action: 'USER_UPDATED',
        entity: 'user',
        entityId: id,
        metadata: {
          role: body.role,
          isActive: body.isActive,
          passwordResetByAdmin: Boolean(body.newPassword),
          unlocked: Boolean(body.unlock),
        },
        ip: req.ip,
      });

      res.json({ user: updated });
    } catch (err) {
      next(err);
    }
  },
);
