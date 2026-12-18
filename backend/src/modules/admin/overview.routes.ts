import { Router } from 'express';
import { prisma } from '../../db/prisma.js';
import { authenticate, requireRole } from '../../middleware/auth.js';
import { getAllWardRiskSnapshots } from '../../services/risk/riskEngine.js';
import {
  formatIstShortLabel,
  getIstDayBounds,
  getIstWeekBounds,
  toIstDateString,
} from '../../utils/timezone.js';

export const adminOverviewRouter = Router();

adminOverviewRouter.use(authenticate, requireRole('ADMIN'));

const CACHE_TTL_MS = 30_000;
let cachedOverview: { data: Record<string, unknown>; expiresAt: number } | null = null;

export function clearOverviewCache(): void {
  cachedOverview = null;
}

adminOverviewRouter.get('/', async (_req, res, next) => {
  try {
    const now = new Date();
    if (cachedOverview && cachedOverview.expiresAt > now.getTime()) {
      res.json({ ...cachedOverview.data, cached: true });
      return;
    }

    const { start: todayStart, end: todayEnd } = getIstDayBounds(toIstDateString(now));
    const { weekStart, weekEnd } = getIstWeekBounds(now);
    const last24h = new Date(now.getTime() - 24 * 3_600_000);

    // 7-day rolling window ending today in Asia/Kolkata
    const dayKeys: string[] = [];
    for (let i = 6; i >= 0; i--) {
      dayKeys.push(toIstDateString(new Date(now.getTime() - i * 86_400_000)));
    }
    const sevenDaysStart = getIstDayBounds(dayKeys[0]).start;

    const [
      reportsToday,
      openNow,
      resolvedToday,
      alertsLast24h,
      registeredCitizens,
      resolvedThisWeek,
      reportsLast7d,
      resolvedLast7d,
      wardRisks,
    ] = await Promise.all([
      prisma.report.count({ where: { createdAt: { gte: todayStart, lte: todayEnd } } }),
      prisma.report.count({ where: { status: 'open' } }),
      prisma.report.count({ where: { resolvedAt: { gte: todayStart, lte: todayEnd } } }),
      prisma.alert.count({ where: { createdAt: { gte: last24h } } }),
      prisma.user.count({ where: { role: 'CITIZEN', isActive: true } }),
      prisma.report.findMany({
        where: { resolvedAt: { gte: weekStart, lte: weekEnd } },
        select: { createdAt: true, resolvedAt: true },
      }),
      prisma.report.findMany({
        where: { createdAt: { gte: sevenDaysStart, lte: todayEnd } },
        select: { createdAt: true },
      }),
      prisma.report.findMany({
        where: { resolvedAt: { gte: sevenDaysStart, lte: todayEnd } },
        select: { resolvedAt: true },
      }),
      getAllWardRiskSnapshots(now),
    ]);

    let avgFixTimeHoursThisWeek = 0;
    if (resolvedThisWeek.length > 0) {
      const totalMs = resolvedThisWeek.reduce((sum, r) => {
        if (!r.resolvedAt) return sum;
        return sum + Math.max(0, r.resolvedAt.getTime() - r.createdAt.getTime());
      }, 0);
      avgFixTimeHoursThisWeek = Number((totalMs / resolvedThisWeek.length / 3_600_000).toFixed(1));
    }

    const dailyMap = new Map<string, { newCount: number; resolvedCount: number }>();
    for (const k of dayKeys) dailyMap.set(k, { newCount: 0, resolvedCount: 0 });

    for (const r of reportsLast7d) {
      const b = dailyMap.get(toIstDateString(r.createdAt));
      if (b) b.newCount += 1;
    }
    for (const r of resolvedLast7d) {
      if (r.resolvedAt) {
        const b = dailyMap.get(toIstDateString(r.resolvedAt));
        if (b) b.resolvedCount += 1;
      }
    }

    const last7Days = dayKeys.map((date) => {
      const counts = dailyMap.get(date)!;
      return {
        date,
        label: formatIstShortLabel(date),
        newCount: counts.newCount,
        resolvedCount: counts.resolvedCount,
      };
    });

    const sortedRisks = [...wardRisks].sort((a, b) => b.score - a.score);
    const top6Wards = sortedRisks.slice(0, 6);
    const highestRiskWard = sortedRisks[0]
      ? {
          wardId: sortedRisks[0].wardId,
          wardName: sortedRisks[0].wardName,
          score: sortedRisks[0].score,
          level: sortedRisks[0].level,
        }
      : { wardId: null, wardName: 'N/A', score: 0, level: 'low' };

    const payload = {
      kpis: {
        reportsToday,
        openNow,
        resolvedToday,
        alertsLast24h,
        highestRiskWard,
        registeredCitizens,
        avgFixTimeHoursThisWeek,
      },
      last7Days,
      topWards: top6Wards,
      simulated: wardRisks.some((w) => w.simulated),
      simulationExpiresAt: wardRisks[0]?.simulationExpiresAt ?? null,
      generatedAt: now.toISOString(),
    };

    cachedOverview = {
      data: payload,
      expiresAt: now.getTime() + CACHE_TTL_MS,
    };

    res.json({ ...payload, cached: false });
  } catch (err) {
    next(err);
  }
});
