import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { authenticate, requireRole } from '../../middleware/auth.js';
import { validateBody, validateParams, validateQuery } from '../../middleware/validate.js';
import { writeAuditLog } from '../../services/audit.js';
import { sendEmail, sendSmsOrWhatsApp } from '../../services/mailer.js';
import { BadRequestError, NotFoundError } from '../../utils/errors.js';
import {
  adminBulkUpdateSchema,
  adminMapReportsQuerySchema,
  adminReportsQuerySchema,
  adminUpdateReportSchema,
} from '../reports/reports.schemas.js';

export const adminReportsRouter = Router();

adminReportsRouter.use(authenticate, requireRole('ADMIN'));

const idParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

/**
 * Map marker feed. Deliberately omits description, photo, reporter identity,
 * assigned team, and status history: markers carry category/status only.
 */
adminReportsRouter.get('/map', validateQuery(adminMapReportsQuerySchema), async (req, res, next) => {
  try {
    const { status, wardId, type, severity, limit } = (
      req as unknown as { validatedQuery: z.infer<typeof adminMapReportsQuerySchema> }
    ).validatedQuery;
    const where: Record<string, unknown> = {
      lat: { not: null },
      lng: { not: null },
    };
    if (status) where.status = status;
    if (wardId) where.wardId = wardId;
    if (type) where.type = type;
    if (severity) where.severity = severity;

    const reports = await prisma.report.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        lat: true,
        lng: true,
        type: true,
        severity: true,
        status: true,
        wardId: true,
        createdAt: true,
        ward: { select: { name: true, officialName: true, kgisWardNo: true } },
      },
    });

    res.json({
      generatedAt: new Date().toISOString(),
      count: reports.length,
      items: reports.map((r) => ({
        id: r.id,
        lat: r.lat,
        lng: r.lng,
        type: r.type,
        severity: r.severity,
        status: r.status,
        wardId: r.wardId,
        wardNo: r.ward.kgisWardNo,
        wardName: r.ward.officialName ?? r.ward.name,
        createdAt: r.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

function formatReportLabel(type: string): string {
  return type.replace(/_/g, ' ');
}

function formatStatusLabel(status: string): string {
  return status === 'in_progress' ? 'In progress' : status.charAt(0).toUpperCase() + status.slice(1);
}

adminReportsRouter.get('/', validateQuery(adminReportsQuerySchema), async (req, res, next) => {
  try {
    const { page, limit, status, wardId, ward, type, severity, q, from, to, sort } = (
      req as unknown as { validatedQuery: z.infer<typeof adminReportsQuerySchema> }
    ).validatedQuery;

    const effectiveWardId = wardId ?? ward;
    const where: Record<string, unknown> = {};
    if (status) where.status = status;
    if (effectiveWardId) where.wardId = effectiveWardId;
    if (type) where.type = type;
    if (severity) where.severity = severity;

    if (from || to) {
      const createdAt: Record<string, Date> = {};
      if (from) {
        const d = new Date(from);
        if (Number.isNaN(d.getTime())) throw new BadRequestError('Invalid "from" date');
        createdAt.gte = d;
      }
      if (to) {
        const d = new Date(to);
        if (Number.isNaN(d.getTime())) throw new BadRequestError('Invalid "to" date');
        if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
          d.setUTCHours(23, 59, 59, 999);
        }
        createdAt.lte = d;
      }
      where.createdAt = createdAt;
    }

    if (q) {
      where.OR = [
        { description: { contains: q } },
        { assignedTo: { contains: q } },
        { ward: { name: { contains: q } } },
        { user: { name: { contains: q } } },
      ];
    }

    const [sortField, sortDir] = sort.split(':') as ['createdAt' | 'severity' | 'status', 'asc' | 'desc'];
    const orderBy = { [sortField]: sortDir };

    const [total, items] = await Promise.all([
      prisma.report.count({ where }),
      prisma.report.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
        include: {
          ward: { select: { id: true, name: true } },
          user: { select: { id: true, name: true, email: true } },
          statusHistory: {
            orderBy: { createdAt: 'asc' },
            include: { user: { select: { id: true, name: true, role: true } } },
          },
        },
      }),
    ]);

    res.json({
      items: items.map((r) => ({
        id: r.id,
        userId: r.userId,
        reporterName: r.user.name,
        reporterEmail: r.user.email,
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
        statusHistory: r.statusHistory.map((h) => ({
          id: h.id,
          oldStatus: h.oldStatus,
          newStatus: h.newStatus,
          note: h.note,
          changedByName: h.user.name,
          changedByRole: h.user.role,
          createdAt: h.createdAt,
        })),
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

adminReportsRouter.patch('/bulk', validateBody(adminBulkUpdateSchema), async (req, res, next) => {
  try {
    const { ids, status, assignedTo, note } = req.body as z.infer<typeof adminBulkUpdateSchema>;

    const existing = await prisma.report.findMany({
      where: { id: { in: ids } },
      include: {
        ward: { select: { name: true } },
        user: { select: { id: true, name: true, email: true, phone: true } },
      },
    });

    if (existing.length !== ids.length) {
      throw new NotFoundError('One or more selected reports were not found');
    }

    const now = new Date();
    const updated = await prisma.$transaction(async (tx) => {
      const results = [];
      for (const rep of existing) {
        const resolvedAt = status === 'resolved' ? rep.resolvedAt ?? now : null;
        const row = await tx.report.update({
          where: { id: rep.id },
          data: {
            status,
            ...(assignedTo !== undefined ? { assignedTo } : {}),
            resolvedAt,
          },
        });

        await tx.reportStatusHistory.create({
          data: {
            reportId: rep.id,
            oldStatus: rep.status,
            newStatus: status,
            changedBy: req.user!.id,
            note: note || `Bulk update to ${formatStatusLabel(status)}`,
          },
        });

        await tx.notification.create({
          data: {
            userId: rep.userId,
            type: 'report_status',
            title: `Report #${rep.id} updated: ${formatStatusLabel(status)}`,
            body: `Your ${formatReportLabel(rep.type)} report in ${rep.ward.name} is now ${formatStatusLabel(status)}.${note ? ` Note: ${note}` : ''}`,
          },
        });

        results.push(row);
      }
      return results;
    });

    await writeAuditLog({
      userId: req.user!.id,
      role: req.user!.role,
      action: 'REPORT_BULK_UPDATED',
      entity: 'report',
      entityId: ids.join(','),
      metadata: { count: updated.length, status, assignedTo, note },
      ip: req.ip,
    });

    res.json({ updatedCount: updated.length, status });
  } catch (err) {
    next(err);
  }
});

adminReportsRouter.patch(
  '/:id',
  validateParams(idParamSchema),
  validateBody(adminUpdateReportSchema),
  async (req, res, next) => {
    try {
      const { id } = (req as unknown as { validatedParams: { id: number } }).validatedParams;
      const { status, assignedTo, note } = req.body as z.infer<typeof adminUpdateReportSchema>;

      const existing = await prisma.report.findUnique({
        where: { id },
        include: {
          ward: { select: { name: true } },
          user: { select: { id: true, name: true, email: true, phone: true } },
        },
      });

      if (!existing) {
        throw new NotFoundError('Report not found');
      }

      const nextStatus = status ?? existing.status;
      const resolvedAt =
        nextStatus === 'resolved'
          ? existing.resolvedAt ?? new Date()
          : status !== undefined
            ? null
            : existing.resolvedAt;

      const updated = await prisma.$transaction(async (tx) => {
        const row = await tx.report.update({
          where: { id },
          data: {
            ...(status !== undefined ? { status } : {}),
            ...(assignedTo !== undefined ? { assignedTo } : {}),
            resolvedAt,
          },
          include: {
            ward: { select: { id: true, name: true } },
            user: { select: { id: true, name: true, email: true } },
          },
        });

        await tx.reportStatusHistory.create({
          data: {
            reportId: id,
            oldStatus: existing.status,
            newStatus: nextStatus,
            changedBy: req.user!.id,
            note:
              note ??
              (assignedTo !== undefined
                ? `Assigned to ${assignedTo || 'Unassigned'}`
                : `Status changed to ${formatStatusLabel(nextStatus)}`),
          },
        });

        const title = `Report #${id} ${
          status !== undefined && status !== existing.status
            ? `is now ${formatStatusLabel(nextStatus)}`
            : 'updated'
        }`;
        const body = `Your ${formatReportLabel(existing.type)} report in ${existing.ward.name} was updated by ${req.user!.name}.${assignedTo ? ` Assigned to: ${assignedTo}.` : ''}${note ? ` Note: ${note}` : ''}`;

        await tx.notification.create({
          data: {
            userId: existing.userId,
            type: 'report_status',
            title,
            body,
          },
        });

        return row;
      });

      await writeAuditLog({
        userId: req.user!.id,
        role: req.user!.role,
        action: 'REPORT_UPDATED',
        entity: 'report',
        entityId: id,
        metadata: {
          oldStatus: existing.status,
          newStatus: nextStatus,
          assignedTo: updated.assignedTo,
          note,
        },
        ip: req.ip,
      });

      // Best-effort email/SMS dispatch behind feature flags
      await Promise.all([
        sendEmail({
          to: existing.user.email,
          subject: `CivicPulse Update: Report #${id}`,
          text: `Your ${formatReportLabel(existing.type)} report in ${existing.ward.name} is now ${formatStatusLabel(nextStatus)}.`,
        }),
        sendSmsOrWhatsApp(
          existing.user.phone,
          `CivicPulse: Report #${id} (${existing.ward.name}) is now ${formatStatusLabel(nextStatus)}.`,
        ),
      ]);

      const history = await prisma.reportStatusHistory.findMany({
        where: { reportId: id },
        orderBy: { createdAt: 'asc' },
        include: { user: { select: { id: true, name: true, role: true } } },
      });

      res.json({
        report: {
          id: updated.id,
          userId: updated.userId,
          reporterName: updated.user.name,
          wardId: updated.wardId,
          wardName: updated.ward.name,
          type: updated.type,
          severity: updated.severity,
          description: updated.description,
          photoUrl: updated.photoUrl,
          lat: updated.lat,
          lng: updated.lng,
          status: updated.status,
          assignedTo: updated.assignedTo,
          createdAt: updated.createdAt,
          updatedAt: updated.updatedAt,
          resolvedAt: updated.resolvedAt,
          statusHistory: history.map((h) => ({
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
  },
);
