import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { authenticate, requireRole } from '../../middleware/auth.js';
import { validateBody, validateParams, validateQuery } from '../../middleware/validate.js';
import { writeAuditLog } from '../../services/audit.js';
import {
  buildWeeklyReportCsv,
  buildWeeklyReportPdf,
  generateWeeklyReport,
  WeeklyReportSummary,
} from '../../services/weeklyReportService.js';
import { NotFoundError } from '../../utils/errors.js';
import { getIstWeekBounds } from '../../utils/timezone.js';

export const adminWeeklyRouter = Router();

adminWeeklyRouter.use(authenticate, requireRole('ADMIN'));

const listWeeklyQuerySchema = z.object({
  week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(12),
});

const generateBodySchema = z.object({
  week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  emailAdmins: z.boolean().default(false),
});

const exportParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const exportQuerySchema = z.object({
  format: z.enum(['csv', 'pdf']).default('csv'),
});

adminWeeklyRouter.get('/', validateQuery(listWeeklyQuerySchema), async (req, res, next) => {
  try {
    const { week, page, limit } = (
      req as unknown as { validatedQuery: z.infer<typeof listWeeklyQuerySchema> }
    ).validatedQuery;

    if (week) {
      const { weekStart, weekEnd } = getIstWeekBounds(week);
      let existing = await prisma.weeklyReport.findFirst({
        where: { weekStart: { gte: weekStart, lte: weekEnd } },
        orderBy: { generatedAt: 'desc' },
      });

      if (!existing) {
        const gen = await generateWeeklyReport({
          refDate: week,
          triggeredBy: { userId: req.user!.id, role: req.user!.role, ip: req.ip },
          emailAdmins: false,
        });
        existing = gen.record;
      }

      res.json({
        items: [existing],
        current: existing,
        pagination: { page: 1, limit: 1, total: 1, totalPages: 1 },
      });
      return;
    }

    const [total, items] = await Promise.all([
      prisma.weeklyReport.count(),
      prisma.weeklyReport.findMany({
        orderBy: { generatedAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    res.json({
      items,
      current: items[0] ?? null,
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

adminWeeklyRouter.post('/generate', validateBody(generateBodySchema), async (req, res, next) => {
  try {
    const { week, emailAdmins } = req.body as z.infer<typeof generateBodySchema>;
    const { record, summary } = await generateWeeklyReport({
      refDate: week,
      triggeredBy: { userId: req.user!.id, role: req.user!.role, ip: req.ip },
      emailAdmins,
    });
    res.status(201).json({ report: record, summary });
  } catch (err) {
    next(err);
  }
});

adminWeeklyRouter.get(
  '/:id/export',
  validateParams(exportParamsSchema),
  validateQuery(exportQuerySchema),
  async (req, res, next) => {
    try {
      const { id } = (req as unknown as { validatedParams: { id: number } }).validatedParams;
      const { format } = (req as unknown as { validatedQuery: z.infer<typeof exportQuerySchema> })
        .validatedQuery;

      const report = await prisma.weeklyReport.findUnique({ where: { id } });
      if (!report) {
        throw new NotFoundError('Weekly report not found');
      }

      const summary = report.summaryJson as unknown as WeeklyReportSummary;
      const fileSlug = summary.weekStart || report.weekStart.toISOString().slice(0, 10);

      await writeAuditLog({
        userId: req.user!.id,
        role: req.user!.role,
        action: 'WEEKLY_REPORT_EXPORTED',
        entity: 'weekly_report',
        entityId: report.id,
        metadata: { format, weekStart: fileSlug },
        ip: req.ip,
      });

      if (format === 'pdf') {
        const pdfBuf = await buildWeeklyReportPdf(summary);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="civicpulse-weekly-${fileSlug}.pdf"`);
        res.send(pdfBuf);
        return;
      }

      const csv = buildWeeklyReportCsv(summary);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="civicpulse-weekly-${fileSlug}.csv"`);
      res.send(csv);
    } catch (err) {
      next(err);
    }
  },
);
