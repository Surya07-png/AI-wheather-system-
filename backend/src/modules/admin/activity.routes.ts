import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { authenticate, requireRole } from '../../middleware/auth.js';
import { validateQuery } from '../../middleware/validate.js';
import { BadRequestError } from '../../utils/errors.js';
import { getIstDayBounds, toIstDateString } from '../../utils/timezone.js';

export const adminActivityRouter = Router();

adminActivityRouter.use(authenticate, requireRole('ADMIN'));

const activityQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  from: z.string().trim().optional(),
  to: z.string().trim().optional(),
  userId: z.coerce.number().int().positive().optional(),
  user: z.string().trim().max(80).optional(),
  role: z.enum(['ADMIN', 'CITIZEN', 'SYSTEM', 'ANONYMOUS']).optional(),
  action: z.string().trim().max(80).optional(),
  entity: z.string().trim().max(80).optional(),
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const summaryQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

function formatType(t: unknown): string {
  if (typeof t !== 'string' || !t) return 'issue';
  const spaced = t.replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function formatStatus(s: unknown): string {
  if (typeof s !== 'string' || !s) return '';
  if (s === 'in_progress') return 'In progress';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function formatActivitySentence(entry: {
  action: string;
  role: string;
  entity: string;
  entityId: string | null;
  metadataJson: unknown;
  user?: { name: string; email: string } | null;
}): string {
  const actor =
    entry.user?.name ??
    (entry.role === 'SYSTEM'
      ? 'CivicPulse AI Engine'
      : entry.role === 'ANONYMOUS'
        ? 'Anonymous visitor'
        : 'System');
  const meta =
    entry.metadataJson && typeof entry.metadataJson === 'object' && !Array.isArray(entry.metadataJson)
      ? (entry.metadataJson as Record<string, unknown>)
      : {};

  switch (entry.action) {
    case 'SIGNUP':
      return `${actor} created a citizen account${meta.wardName ? ` in ${meta.wardName}` : ''}`;
    case 'LOGIN':
      return `${actor} signed in`;
    case 'LOGOUT':
      return `${actor} signed out`;
    case 'LOGIN_FAILED':
      return `Failed sign-in attempt for ${String(meta.email ?? actor)}`;
    case 'ACCOUNT_LOCKED':
      return `${actor} account was locked after repeated failed login attempts`;
    case 'LOGIN_LOCKED':
      return `Blocked sign-in attempt on locked account (${actor})`;
    case 'PASSWORD_RESET_REQUEST':
      return `${actor} requested a password reset`;
    case 'PASSWORD_RESET':
      return `${actor} completed a password reset`;
    case 'WARD_UPDATED':
      return `${actor} switched default ward to ${String(meta.wardName ?? 'a new ward')}`;
    case 'REPORT_CREATED':
      return `${actor} reported a ${formatType(meta.type)} in ${String(meta.wardName ?? meta.ward ?? 'a ward')}`;
    case 'REPORT_UPDATED':
    case 'REPORT_STATUS_UPDATED': {
      const oldS = formatStatus(meta.oldStatus);
      const newS = formatStatus(meta.newStatus);
      const ref = entry.entityId ? `#${entry.entityId}` : 'a report';
      return oldS && newS
        ? `${actor} updated report ${ref} from ${oldS} to ${newS}`
        : `${actor} updated report ${ref}${newS ? ` (${newS})` : ''}`;
    }
    case 'REPORT_BULK_UPDATED':
      return `${actor} bulk-updated ${String(meta.count ?? '')} reports to ${formatStatus(meta.status)}`.trim();
    case 'ALERT_CREATED':
      return `${actor} issued a ${formatStatus(meta.level)} alert for ${String(meta.wardName ?? 'All wards')}`;
    case 'AI_ALERT_CREATED':
      return `${actor} issued an AI ${formatStatus(meta.level)} alert for ${String(meta.wardName ?? 'a ward')}`;
    case 'AI_ALERT_EXPIRED':
      return `${actor} auto-expired AI alert for ${String(meta.wardName ?? 'a ward')}`;
    case 'SIMULATION_STARTED':
      return `${actor} started rainfall simulation (${String(meta.rainMm24h ?? 0)} mm/24h)`;
    case 'SIMULATION_STOPPED':
      return `${actor} stopped rainfall simulation mode`;
    case 'RISK_RECOMPUTED':
      return `${actor} recomputed flood risk scores across ${String(meta.wardCount ?? 8)} wards`;
    case 'USER_CREATED':
      return `${actor} created ${String(meta.targetRole ?? 'user')} account ${String(meta.targetEmail ?? '')}`.trim();
    case 'USER_UPDATED':
      return `${actor} updated user #${entry.entityId ?? ''}`.trim();
    case 'WEEKLY_REPORT_GENERATED':
      return `${actor} generated weekly report (${String(meta.weekStart ?? '')} to ${String(meta.weekEnd ?? '')})`;
    case 'WEEKLY_REPORT_EXPORTED':
      return `${actor} exported weekly report #${entry.entityId ?? ''} (${String(meta.format ?? '').toUpperCase()})`;
    default:
      return `${actor} performed ${entry.action} on ${entry.entity}${entry.entityId ? ` #${entry.entityId}` : ''}`;
  }
}

adminActivityRouter.get('/', validateQuery(activityQuerySchema), async (req, res, next) => {
  try {
    const q = (req as unknown as { validatedQuery: z.infer<typeof activityQuerySchema> }).validatedQuery;
    const where: Record<string, unknown> = {};

    if (q.date) {
      const { start, end } = getIstDayBounds(q.date);
      where.createdAt = { gte: start, lte: end };
    } else if (q.from || q.to) {
      const createdAt: Record<string, Date> = {};
      if (q.from) {
        const d = /^\d{4}-\d{2}-\d{2}$/.test(q.from)
          ? getIstDayBounds(q.from).start
          : new Date(q.from);
        if (Number.isNaN(d.getTime())) throw new BadRequestError('Invalid "from" date');
        createdAt.gte = d;
      }
      if (q.to) {
        const d = /^\d{4}-\d{2}-\d{2}$/.test(q.to) ? getIstDayBounds(q.to).end : new Date(q.to);
        if (Number.isNaN(d.getTime())) throw new BadRequestError('Invalid "to" date');
        createdAt.lte = d;
      }
      where.createdAt = createdAt;
    }

    if (q.userId) where.userId = q.userId;
    if (q.role) where.role = q.role;
    if (q.action) where.action = q.action;
    if (q.entity) where.entity = q.entity;
    if (q.user) {
      where.user = {
        OR: [{ name: { contains: q.user } }, { email: { contains: q.user } }],
      };
    }
    if (q.q) {
      where.OR = [
        { action: { contains: q.q } },
        { entity: { contains: q.q } },
        { entityId: { contains: q.q } },
        { user: { name: { contains: q.q } } },
        { user: { email: { contains: q.q } } },
      ];
    }

    const [total, items] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.limit,
        take: q.limit,
        include: {
          user: { select: { id: true, name: true, email: true } },
        },
      }),
    ]);

    res.json({
      items: items.map((item) => ({
        id: item.id,
        userId: item.userId,
        userName: item.user?.name ?? (item.role === 'SYSTEM' ? 'CivicPulse AI Engine' : 'Anonymous'),
        userEmail: item.user?.email ?? null,
        role: item.role,
        action: item.action,
        entity: item.entity,
        entityId: item.entityId,
        sentence: formatActivitySentence(item),
        metadata: item.metadataJson,
        ip: item.ip,
        createdAt: item.createdAt,
      })),
      pagination: {
        page: q.page,
        limit: q.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / q.limit)),
      },
    });
  } catch (err) {
    next(err);
  }
});

adminActivityRouter.get('/summary', validateQuery(summaryQuerySchema), async (req, res, next) => {
  try {
    const { date } = (req as unknown as { validatedQuery: z.infer<typeof summaryQuerySchema> }).validatedQuery;
    const targetDate = date ?? toIstDateString();
    const { start, end } = getIstDayBounds(targetDate);

    const [byActionRows, byRoleRows, total] = await Promise.all([
      prisma.auditLog.groupBy({
        by: ['action'],
        where: { createdAt: { gte: start, lte: end } },
        _count: { _all: true },
      }),
      prisma.auditLog.groupBy({
        by: ['role'],
        where: { createdAt: { gte: start, lte: end } },
        _count: { _all: true },
      }),
      prisma.auditLog.count({
        where: { createdAt: { gte: start, lte: end } },
      }),
    ]);

    res.json({
      date: targetDate,
      timezone: 'Asia/Kolkata',
      total,
      byAction: byActionRows
        .map((r) => ({ action: r.action, count: r._count._all }))
        .sort((a, b) => b.count - a.count),
      byRole: byRoleRows
        .map((r) => ({ role: r.role, count: r._count._all }))
        .sort((a, b) => b.count - a.count),
    });
  } catch (err) {
    next(err);
  }
});
