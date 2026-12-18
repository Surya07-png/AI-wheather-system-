import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../db/prisma.js';
import { authenticate, requireRole } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { writeAuditLog } from '../../services/audit.js';
import { sendEmail, sendSmsOrWhatsApp } from '../../services/mailer.js';
import {
  getActiveSimulation,
  getAllWardRiskSnapshots,
  recomputeAllWardRisks,
} from '../../services/risk/riskEngine.js';
import { env } from '../../config/env.js';
import { getEffectiveRiskModelName } from '../../services/risk/riskModel.js';
import { BadRequestError } from '../../utils/errors.js';
import { clearOverviewCache } from './overview.routes.js';

export const adminRiskRouter = Router();

adminRiskRouter.use(authenticate, requireRole('ADMIN'));

const recomputeSchema = z.object({
  fetchWeather: z.boolean().default(true),
});

const simulationSchema = z
  .object({
    rain_mm_24h: z.coerce.number().min(0).max(500).optional(),
    rainMm24h: z.coerce.number().min(0).max(500).optional(),
    duration_minutes: z.coerce.number().int().min(1).max(240).optional(),
    durationMinutes: z.coerce.number().int().min(1).max(240).optional(),
  })
  .transform((d) => ({
    rainMm24h: d.rain_mm_24h ?? d.rainMm24h,
    durationMinutes: d.duration_minutes ?? d.durationMinutes ?? 15,
  }))
  .refine((d) => d.rainMm24h !== undefined, {
    message: 'rain_mm_24h is required',
    path: ['rain_mm_24h'],
  });

const createAlertSchema = z.object({
  wardId: z.coerce.number().int().positive().nullable().optional(),
  level: z.enum(['low', 'moderate', 'high', 'severe']),
  message: z.string().trim().min(5, 'Alert message is required').max(1000),
  expiresInHours: z.coerce.number().int().min(1).max(720).optional(),
});

adminRiskRouter.get('/settings', async (_req, res, next) => {
  try {
    const sim = await getActiveSimulation();
    res.json({
      riskModel: env.RISK_MODEL,
      // Report what is actually scoring wards, not just what was requested:
      // an external model without a URL silently falls back to rules_v1.
      activeRiskModel: getEffectiveRiskModelName(),
      riskModelUrlConfigured: Boolean(env.RISK_MODEL_URL),
      weatherStaleMinutes: env.WEATHER_STALE_MINUTES,
      cronEnabled: env.CRON_ENABLED,
      emailEnabled: env.ENABLE_EMAIL,
      twilioEnabled: env.ENABLE_TWILIO,
      storageDriver: env.STORAGE_DRIVER,
      timezone: 'Asia/Kolkata',
      simulation: sim
        ? { active: true, rainMm24h: sim.rainMm24h, activeUntil: sim.activeUntil }
        : { active: false, rainMm24h: null, activeUntil: null },
    });
  } catch (err) {
    next(err);
  }
});

adminRiskRouter.get('/wards/risk', async (_req, res, next) => {
  try {
    const items = await getAllWardRiskSnapshots();
    res.json({
      simulated: items.some((i) => i.simulated),
      simulationExpiresAt: items[0]?.simulationExpiresAt ?? null,
      items,
    });
  } catch (err) {
    next(err);
  }
});

adminRiskRouter.post('/risk/recompute', validateBody(recomputeSchema), async (req, res, next) => {
  try {
    const { fetchWeather } = req.body as { fetchWeather: boolean };
    const result = await recomputeAllWardRisks({
      fetchWeather,
      triggeredBy: { userId: req.user!.id, role: req.user!.role, ip: req.ip },
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

adminRiskRouter.post('/simulation', validateBody(simulationSchema), async (req, res, next) => {
  try {
    const { rainMm24h, durationMinutes } = req.body as {
      rainMm24h: number;
      durationMinutes: number;
    };

    const activeUntil = new Date(Date.now() + durationMinutes * 60_000);
    await prisma.simulationState.upsert({
      where: { id: 1 },
      create: {
        id: 1,
        rainMm24h,
        activeUntil,
        createdBy: req.user!.id,
      },
      update: {
        rainMm24h,
        activeUntil,
        createdBy: req.user!.id,
      },
    });

    await writeAuditLog({
      userId: req.user!.id,
      role: req.user!.role,
      action: 'SIMULATION_STARTED',
      entity: 'simulation',
      entityId: '1',
      metadata: { rainMm24h, durationMinutes, activeUntil: activeUntil.toISOString() },
      ip: req.ip,
    });

    clearOverviewCache();
    const wards = await getAllWardRiskSnapshots();
    res.json({
      simulated: true,
      rainMm24h,
      durationMinutes,
      simulationExpiresAt: activeUntil,
      wards,
    });
  } catch (err) {
    next(err);
  }
});

adminRiskRouter.delete('/simulation', async (req, res, next) => {
  try {
    await prisma.simulationState.deleteMany({ where: { id: 1 } });
    await writeAuditLog({
      userId: req.user!.id,
      role: req.user!.role,
      action: 'SIMULATION_STOPPED',
      entity: 'simulation',
      entityId: '1',
      ip: req.ip,
    });
    clearOverviewCache();
    const wards = await getAllWardRiskSnapshots();
    res.json({ simulated: false, wards });
  } catch (err) {
    next(err);
  }
});

adminRiskRouter.post('/alerts', validateBody(createAlertSchema), async (req, res, next) => {
  try {
    const { wardId, level, message, expiresInHours } = req.body as z.infer<typeof createAlertSchema>;

    let wardName = 'All wards';
    if (wardId !== undefined && wardId !== null) {
      const ward = await prisma.ward.findUnique({ where: { id: wardId } });
      if (!ward) throw new BadRequestError('Target ward not found');
      wardName = ward.name;
    }

    const expiresAt = expiresInHours ? new Date(Date.now() + expiresInHours * 3_600_000) : null;

    const alert = await prisma.alert.create({
      data: {
        wardId: wardId ?? null,
        level,
        message,
        source: 'manual',
        createdBy: req.user!.id,
        expiresAt,
      },
    });

    const citizens = await prisma.user.findMany({
      where: {
        isActive: true,
        role: 'CITIZEN',
        ...(wardId ? { wardId } : {}),
      },
      select: { id: true, email: true, phone: true, name: true },
    });

    if (citizens.length > 0) {
      await prisma.notification.createMany({
        data: citizens.map((c) => ({
          userId: c.id,
          type: 'alert',
          title: `${level.toUpperCase()} Alert — ${wardName}`,
          body: message,
        })),
      });

      await Promise.all(
        citizens.map((c) =>
          Promise.all([
            sendEmail({
              to: c.email,
              subject: `[CivicPulse] ${level.toUpperCase()} Alert — ${wardName}`,
              text: `Hello ${c.name},\n\n${message}`,
            }),
            sendSmsOrWhatsApp(c.phone, `CivicPulse ${level.toUpperCase()} (${wardName}): ${message}`),
          ]),
        ),
      );
    }

    await writeAuditLog({
      userId: req.user!.id,
      role: req.user!.role,
      action: 'ALERT_CREATED',
      entity: 'alert',
      entityId: alert.id,
      metadata: { wardId: wardId ?? null, wardName, level, notifiedCitizens: citizens.length },
      ip: req.ip,
    });

    res.status(201).json({
      alert: {
        id: alert.id,
        wardId: alert.wardId,
        wardName,
        level: alert.level,
        message: alert.message,
        source: alert.source,
        createdBy: req.user!.name,
        createdAt: alert.createdAt,
        expiresAt: alert.expiresAt,
      },
    });
  } catch (err) {
    next(err);
  }
});
