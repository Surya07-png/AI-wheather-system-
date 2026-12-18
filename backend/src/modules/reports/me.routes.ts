import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { authenticate } from '../../middleware/auth.js';
import { validateBody, validateParams, validateQuery } from '../../middleware/validate.js';
import { writeAuditLog } from '../../services/audit.js';
import { getWardRiskSnapshot } from '../../services/risk/riskEngine.js';
import { BadRequestError, NotFoundError } from '../../utils/errors.js';
import { myReportsQuerySchema } from './reports.schemas.js';

export const meRouter = Router();

meRouter.use(authenticate);

const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const updateWardSchema = z.object({
  wardId: z.coerce.number().int().positive(),
});

meRouter.get('/dashboard', async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      include: { ward: true },
    });

    const ward =
      user?.ward ??
      (await prisma.ward.findFirst({
        orderBy: { id: 'asc' },
      }));

    if (!ward) {
      throw new NotFoundError('No wards configured');
    }

    const [riskSnap, activeAlerts, groupedCounts, unreadNotifications] =
      await Promise.all([
        getWardRiskSnapshot(ward.id),
        prisma.alert.findMany({
          where: {
            AND: [
              { OR: [{ wardId: ward.id }, { wardId: null }] },
              { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
            ],
          },
          orderBy: { createdAt: 'desc' },
          take: 6,
          include: {
            ward: { select: { id: true, name: true } },
            user: { select: { id: true, name: true } },
          },
        }),
        prisma.report.groupBy({
          by: ['status'],
          where: { userId: req.user!.id },
          _count: { _all: true },
        }),
        prisma.notification.count({
          where: { userId: req.user!.id, readAt: null },
        }),
      ]);

    const counts = { open: 0, in_progress: 0, resolved: 0, total: 0 };
    for (const g of groupedCounts) {
      if (g.status === 'open' || g.status === 'in_progress' || g.status === 'resolved') {
        counts[g.status] = g._count._all;
      }
      counts.total += g._count._all;
    }

    res.json({
      ward: {
        id: ward.id,
        name: ward.name,
        officialName: ward.officialName,
        wardNo: ward.kgisWardNo,
        isOfficial: ward.isOfficial,
        elevationM: ward.elevationM,
        lat: ward.lat,
        lng: ward.lng,
        population: ward.population,
      },
      risk: riskSnap
        ? {
            score: riskSnap.score,
            level: riskSnap.level,
            factors: riskSnap.factors,
            why: riskSnap.why,
            model: riskSnap.model,
            updatedAt: riskSnap.updatedAt,
            stale: riskSnap.stale,
            simulated: riskSnap.simulated,
            simulationExpiresAt: riskSnap.simulationExpiresAt,
          }
        : null,
      weather: riskSnap?.weather ?? null,
      simulated: riskSnap?.simulated ?? false,
      simulationExpiresAt: riskSnap?.simulationExpiresAt ?? null,
      alerts: activeAlerts.map((a) => ({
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
      reportCounts: counts,
      unreadNotifications,
    });
  } catch (err) {
    next(err);
  }
});

meRouter.patch('/ward', validateBody(updateWardSchema), async (req, res, next) => {
  try {
    const { wardId } = req.body as { wardId: number };
    const ward = await prisma.ward.findUnique({ where: { id: wardId } });
    if (!ward) {
      throw new BadRequestError('Ward not found');
    }

    await prisma.user.update({
      where: { id: req.user!.id },
      data: { wardId: ward.id },
    });

    await writeAuditLog({
      userId: req.user!.id,
      role: req.user!.role,
      action: 'WARD_UPDATED',
      entity: 'user',
      entityId: req.user!.id,
      metadata: { wardId: ward.id, wardName: ward.name },
      ip: req.ip,
    });

    res.json({ wardId: ward.id, wardName: ward.name });
  } catch (err) {
    next(err);
  }
});

meRouter.get('/reports', validateQuery(myReportsQuerySchema), async (req, res, next) => {
  try {
    const { page, limit, status } = (
      req as unknown as { validatedQuery: z.infer<typeof myReportsQuerySchema> }
    ).validatedQuery;

    const where = {
      userId: req.user!.id,
      ...(status ? { status } : {}),
    };

    const [total, items] = await Promise.all([
      prisma.report.count({ where }),
      prisma.report.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          ward: { select: { id: true, name: true } },
        },
      }),
    ]);

    res.json({
      items: items.map((r) => ({
        id: r.id,
        wardId: r.wardId,
        wardName: r.ward.name,
        type: r.type,
        severity: r.severity,
        description: r.description,
        photoUrl: r.photoUrl,
        lat: r.lat,
        lng: r.lng,
        status: r.status,
        assignedTo: r.assignedTo,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        resolvedAt: r.resolvedAt,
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

meRouter.get('/reports/:id', validateParams(idParamSchema), async (req, res, next) => {
  try {
    const { id } = (req as unknown as { validatedParams: { id: number } }).validatedParams;

    // Ownership check: citizen can ONLY read their own report; return 404 otherwise
    const report = await prisma.report.findFirst({
      where: { id, userId: req.user!.id },
      include: {
        ward: { select: { id: true, name: true } },
        statusHistory: {
          orderBy: { createdAt: 'asc' },
          include: {
            user: { select: { id: true, name: true, role: true } },
          },
        },
      },
    });

    if (!report) {
      throw new NotFoundError('Report not found');
    }

    res.json({
      report: {
        id: report.id,
        wardId: report.wardId,
        wardName: report.ward.name,
        type: report.type,
        severity: report.severity,
        description: report.description,
        photoUrl: report.photoUrl,
        lat: report.lat,
        lng: report.lng,
        status: report.status,
        assignedTo: report.assignedTo,
        createdAt: report.createdAt,
        updatedAt: report.updatedAt,
        resolvedAt: report.resolvedAt,
        statusHistory: report.statusHistory.map((h) => ({
          id: h.id,
          oldStatus: h.oldStatus,
          newStatus: h.newStatus,
          note: h.note,
          changedByName: h.user.name,
          changedByRole: h.user.role,
          createdAt: h.createdAt,
        })),
      },
    });
  } catch (err) {
    next(err);
  }
});
