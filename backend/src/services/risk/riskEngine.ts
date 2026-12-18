import { Prisma } from '@prisma/client';
import { prisma } from '../../db/prisma.js';
import { writeAuditLog } from '../audit.js';
import { sendEmail, sendSmsOrWhatsApp } from '../mailer.js';
import { getRiskModel, RiskFactorDetail, RiskOutput } from './riskModel.js';
import {
  extractForecastSummary,
  ingestWeatherForAllWards,
  isWeatherStale,
  WeatherFetchOptions,
} from './weatherService.js';

const SIX_HOURS_MS = 6 * 3_600_000;
const FOURTEEN_DAYS_MS = 14 * 86_400_000;
const TWENTY_FOUR_HOURS_MS = 24 * 3_600_000;

export interface WardRiskSnapshot {
  wardId: number;
  wardName: string;
  wardNo: number | null;
  officialName: string | null;
  elevationM: number;
  lat: number;
  lng: number;
  population: number;
  openDrainReports: number;
  score: number;
  level: 'low' | 'moderate' | 'high' | 'severe';
  factors: RiskFactorDetail[];
  why: string;
  model: string;
  updatedAt: Date;
  stale: boolean;
  simulated: boolean;
  simulationExpiresAt: Date | null;
  weather: {
    rainMm24h: number;
    rainMmNext1h: number;
    next24hTotalMm: number;
    maxNext48hMmH: number;
    hourly: Array<{ time: string; precipitationMm: number }>;
    fetchedAt: Date | null;
  };
}

export async function getActiveSimulation(now = new Date()) {
  const sim = await prisma.simulationState.findUnique({ where: { id: 1 } });
  if (!sim || sim.activeUntil <= now) {
    return null;
  }
  return sim;
}

async function gatherWardInputs(wardId: number, now = new Date()) {
  const since14d = new Date(now.getTime() - FOURTEEN_DAYS_MS);
  const sixHoursAgo = new Date(now.getTime() - SIX_HOURS_MS);
  const [ward, latestWeather, openDrains, historicalAutoAlerts, recentWaterlogging] = await Promise.all([
    prisma.ward.findUnique({ where: { id: wardId } }),
    prisma.weatherReading.findFirst({ where: { wardId }, orderBy: { fetchedAt: 'desc' } }),
    prisma.report.findMany({
      where: {
        wardId,
        status: { not: 'resolved' },
        type: { in: ['blocked_drain', 'waterlogging'] },
      },
      select: { severity: true, createdAt: true },
    }),
    prisma.alert.count({
      where: {
        wardId,
        source: 'ai_auto',
        createdAt: { gte: since14d, lt: sixHoursAgo },
      },
    }),
    prisma.report.count({
      where: {
        wardId,
        type: 'waterlogging',
        createdAt: { gte: since14d },
      },
    }),
  ]);

  if (!ward) return null;

  const forecast = extractForecastSummary(latestWeather?.forecastJson);
  const recentSevereEventsCount = Math.min(6, historicalAutoAlerts + recentWaterlogging);

  return {
    ward,
    latestWeather,
    forecast,
    openDrains,
    recentSevereEventsCount,
  };
}

async function handleAutoAlertsForWard(
  ward: { id: number; name: string },
  risk: RiskOutput,
  now = new Date(),
): Promise<void> {
  if (risk.level === 'high' || risk.level === 'severe') {
    const sixHoursAgo = new Date(now.getTime() - SIX_HOURS_MS);
    const duplicate = await prisma.alert.findFirst({
      where: {
        wardId: ward.id,
        source: 'ai_auto',
        level: risk.level,
        createdAt: { gte: sixHoursAgo },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    });

    if (!duplicate) {
      const expiresAt = new Date(now.getTime() + 12 * 3_600_000);
      const message =
        risk.level === 'severe'
          ? `SEVERE flood warning for ${ward.name} (Risk ${risk.score}/100). ${risk.why}`
          : `HIGH flood advisory for ${ward.name} (Risk ${risk.score}/100). ${risk.why}`;

      const alert = await prisma.alert.create({
        data: {
          wardId: ward.id,
          level: risk.level,
          message,
          source: 'ai_auto',
          createdBy: null,
          expiresAt,
        },
      });

      const citizens = await prisma.user.findMany({
        where: { wardId: ward.id, isActive: true, role: 'CITIZEN' },
        select: { id: true, email: true, phone: true, name: true },
      });

      if (citizens.length > 0) {
        await prisma.notification.createMany({
          data: citizens.map((c) => ({
            userId: c.id,
            type: 'ai_alert',
            title: `${risk.level.toUpperCase()} Flood Alert — ${ward.name}`,
            body: message,
          })),
        });

        await Promise.all(
          citizens.map((c) =>
            Promise.all([
              sendEmail({
                to: c.email,
                subject: `[CivicPulse] ${risk.level.toUpperCase()} Flood Alert for ${ward.name}`,
                text: `Hello ${c.name},\n\n${message}\n\nStay safe and avoid low-lying waterlogged roads.`,
              }),
              sendSmsOrWhatsApp(c.phone, `CivicPulse ${risk.level.toUpperCase()}: ${message}`),
            ]),
          ),
        );
      }

      await writeAuditLog({
        userId: null,
        role: 'SYSTEM',
        action: 'AI_ALERT_CREATED',
        entity: 'alert',
        entityId: alert.id,
        metadata: {
          wardId: ward.id,
          wardName: ward.name,
          level: risk.level,
          score: risk.score,
          notifiedCitizens: citizens.length,
        },
      });
    }
  } else {
    // Auto-expire active ai_auto alerts for this ward when risk drops back to low/moderate
    const expired = await prisma.alert.updateMany({
      where: {
        wardId: ward.id,
        source: 'ai_auto',
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      data: { expiresAt: now },
    });

    if (expired.count > 0) {
      await writeAuditLog({
        userId: null,
        role: 'SYSTEM',
        action: 'AI_ALERT_EXPIRED',
        entity: 'ward',
        entityId: ward.id,
        metadata: {
          wardName: ward.name,
          newLevel: risk.level,
          expiredCount: expired.count,
        },
      });
    }
  }
}

export async function recomputeAllWardRisks(options: {
  fetchWeather?: boolean;
  weatherOptions?: WeatherFetchOptions;
  triggeredBy?: { userId: number; role: string; ip?: string };
} = {}): Promise<{
  weatherResults: Array<{ wardId: number; wardName: string; ok: boolean; stale: boolean; error?: string }>;
  wards: WardRiskSnapshot[];
}> {
  const now = new Date();
  const weatherResults = options.fetchWeather
    ? await ingestWeatherForAllWards(options.weatherOptions)
    : [];

  const wards = await prisma.ward.findMany({ orderBy: { id: 'asc' } });
  const model = getRiskModel();
  const snapshots: WardRiskSnapshot[] = [];

  for (const w of wards) {
    const data = await gatherWardInputs(w.id, now);
    if (!data) continue;

    const { latestWeather, forecast, openDrains, recentSevereEventsCount } = data;
    const hasWeatherData = Boolean(latestWeather);

    const output = await model.computeRisk({
      wardId: w.id,
      wardName: w.name,
      elevationM: w.elevationM,
      rainMm24h: latestWeather?.rainMm24h ?? 0,
      rainMmNext1h: latestWeather?.rainMmNext1h ?? 0,
      forecastMaxMmH: forecast.maxNext48hMmH,
      forecastNext24hMm: forecast.next24hTotalMm,
      unresolvedDrainReports: openDrains.map((r) => ({
        severity: r.severity,
        ageHours: Math.max(0, (now.getTime() - r.createdAt.getTime()) / 3_600_000),
      })),
      recentSevereEventsCount,
      hasWeatherData,
    });

    const saved = await prisma.riskScore.create({
      data: {
        wardId: w.id,
        score: output.score,
        level: output.level,
        factorsJson: {
          factors: output.factors,
          why: output.why,
          model: output.model,
        } as unknown as Prisma.InputJsonValue,
        computedAt: now,
      },
    });

    await handleAutoAlertsForWard(w, output, now);

    snapshots.push({
      wardId: w.id,
      wardName: w.name,
      wardNo: w.kgisWardNo,
      officialName: w.officialName,
      elevationM: w.elevationM,
      lat: w.lat,
      lng: w.lng,
      population: w.population,
      openDrainReports: openDrains.length,
      score: saved.score,
      level: output.level,
      factors: output.factors,
      why: output.why,
      model: output.model,
      updatedAt: saved.computedAt,
      stale: isWeatherStale(latestWeather?.fetchedAt, now),
      simulated: false,
      simulationExpiresAt: null,
      weather: {
        rainMm24h: latestWeather?.rainMm24h ?? 0,
        rainMmNext1h: latestWeather?.rainMmNext1h ?? 0,
        next24hTotalMm: forecast.next24hTotalMm,
        maxNext48hMmH: forecast.maxNext48hMmH,
        hourly: forecast.hourly,
        fetchedAt: latestWeather?.fetchedAt ?? null,
      },
    });
  }

  if (options.triggeredBy) {
    await writeAuditLog({
      userId: options.triggeredBy.userId,
      role: options.triggeredBy.role,
      action: 'RISK_RECOMPUTED',
      entity: 'risk_score',
      metadata: {
        fetchWeather: Boolean(options.fetchWeather),
        wardCount: snapshots.length,
      },
      ip: options.triggeredBy.ip,
    });
  }

  return { weatherResults, wards: snapshots };
}

function parseFactorsJson(
  factorsJson: unknown,
  wardName: string,
  score: number,
  level: string,
): { factors: RiskFactorDetail[]; why: string; model: string } {
  if (factorsJson && typeof factorsJson === 'object' && !Array.isArray(factorsJson)) {
    const obj = factorsJson as Record<string, unknown>;
    if (Array.isArray(obj.factors)) {
      return {
        factors: obj.factors as RiskFactorDetail[],
        why: typeof obj.why === 'string' ? obj.why : `${wardName} is ${level.toUpperCase()} (${score}/100).`,
        model: typeof obj.model === 'string' ? obj.model : 'rules_v1',
      };
    }
    // Compatibility with seed.ts legacy shape
    const summaryArr = Array.isArray(obj.summary) ? (obj.summary as string[]) : [];
    return {
      factors: [],
      why: summaryArr.length
        ? `${wardName} is ${level.toUpperCase()} (${score}/100): ${summaryArr.join('; ')}.`
        : `${wardName} is ${level.toUpperCase()} (${score}/100).`,
      model: 'rules_v1',
    };
  }
  return { factors: [], why: `${wardName} is ${level.toUpperCase()} (${score}/100).`, model: 'rules_v1' };
}

export async function getWardRiskSnapshot(wardId: number, now = new Date()): Promise<WardRiskSnapshot | null> {
  const sim = await getActiveSimulation(now);
  const data = await gatherWardInputs(wardId, now);
  if (!data) return null;

  const { ward, latestWeather, forecast, openDrains, recentSevereEventsCount } = data;

  if (sim) {
    const model = getRiskModel();
    const simRain1h = Number((sim.rainMm24h / 12).toFixed(1));
    const simHourly = Array.from({ length: 24 }, (_, h) => ({
      time: new Date(now.getTime() + h * 3_600_000).toISOString(),
      precipitationMm: Number(
        Math.max(0, (sim.rainMm24h / 24) * (1 + Math.sin((h / 24) * Math.PI * 2 - 1.2) * 0.65)).toFixed(1),
      ),
    }));
    const output = await model.computeRisk({
      wardId: ward.id,
      wardName: ward.name,
      elevationM: ward.elevationM,
      rainMm24h: sim.rainMm24h,
      rainMmNext1h: simRain1h,
      forecastMaxMmH: simRain1h,
      forecastNext24hMm: sim.rainMm24h,
      unresolvedDrainReports: openDrains.map((r) => ({
        severity: r.severity,
        ageHours: Math.max(0, (now.getTime() - r.createdAt.getTime()) / 3_600_000),
      })),
      recentSevereEventsCount,
      hasWeatherData: true,
    });

    return {
      wardId: ward.id,
      wardName: ward.name,
      wardNo: ward.kgisWardNo,
      officialName: ward.officialName,
      elevationM: ward.elevationM,
      lat: ward.lat,
      lng: ward.lng,
      population: ward.population,
      openDrainReports: openDrains.length,
      score: output.score,
      level: output.level,
      factors: output.factors,
      why: `[SIMULATED ${sim.rainMm24h} mm/24h] ${output.why}`,
      model: output.model,
      updatedAt: sim.createdAt,
      stale: false,
      simulated: true,
      simulationExpiresAt: sim.activeUntil,
      weather: {
        rainMm24h: sim.rainMm24h,
        rainMmNext1h: simRain1h,
        next24hTotalMm: sim.rainMm24h,
        maxNext48hMmH: simRain1h,
        hourly: simHourly,
        fetchedAt: sim.createdAt,
      },
    };
  }

  const latestRisk = await prisma.riskScore.findFirst({
    where: { wardId: ward.id },
    orderBy: { computedAt: 'desc' },
  });

  if (!latestRisk) {
    const model = getRiskModel();
    const output = await model.computeRisk({
      wardId: ward.id,
      wardName: ward.name,
      elevationM: ward.elevationM,
      rainMm24h: latestWeather?.rainMm24h ?? 0,
      rainMmNext1h: latestWeather?.rainMmNext1h ?? 0,
      forecastMaxMmH: forecast.maxNext48hMmH,
      forecastNext24hMm: forecast.next24hTotalMm,
      unresolvedDrainReports: openDrains.map((r) => ({
        severity: r.severity,
        ageHours: Math.max(0, (now.getTime() - r.createdAt.getTime()) / 3_600_000),
      })),
      recentSevereEventsCount,
      hasWeatherData: Boolean(latestWeather),
    });

    return {
      wardId: ward.id,
      wardName: ward.name,
      wardNo: ward.kgisWardNo,
      officialName: ward.officialName,
      elevationM: ward.elevationM,
      lat: ward.lat,
      lng: ward.lng,
      population: ward.population,
      openDrainReports: openDrains.length,
      score: output.score,
      level: output.level,
      factors: output.factors,
      why: output.why,
      model: output.model,
      updatedAt: now,
      stale: isWeatherStale(latestWeather?.fetchedAt, now),
      simulated: false,
      simulationExpiresAt: null,
      weather: {
        rainMm24h: latestWeather?.rainMm24h ?? 0,
        rainMmNext1h: latestWeather?.rainMmNext1h ?? 0,
        next24hTotalMm: forecast.next24hTotalMm,
        maxNext48hMmH: forecast.maxNext48hMmH,
        hourly: forecast.hourly,
        fetchedAt: latestWeather?.fetchedAt ?? null,
      },
    };
  }

  const parsed = parseFactorsJson(latestRisk.factorsJson, ward.name, latestRisk.score, latestRisk.level);
  return {
    wardId: ward.id,
    wardName: ward.name,
    wardNo: ward.kgisWardNo,
    officialName: ward.officialName,
    elevationM: ward.elevationM,
    lat: ward.lat,
    lng: ward.lng,
    population: ward.population,
    openDrainReports: openDrains.length,
    score: latestRisk.score,
    level: latestRisk.level as WardRiskSnapshot['level'],
    factors: parsed.factors,
    why: parsed.why,
    model: parsed.model,
    updatedAt: latestRisk.computedAt,
    stale: isWeatherStale(latestWeather?.fetchedAt, now),
    simulated: false,
    simulationExpiresAt: null,
    weather: {
      rainMm24h: latestWeather?.rainMm24h ?? 0,
      rainMmNext1h: latestWeather?.rainMmNext1h ?? 0,
      next24hTotalMm: forecast.next24hTotalMm,
      maxNext48hMmH: forecast.maxNext48hMmH,
      hourly: forecast.hourly,
      fetchedAt: latestWeather?.fetchedAt ?? null,
    },
  };
}

export async function getAllWardRiskSnapshots(now = new Date()): Promise<WardRiskSnapshot[]> {
  // Only verified MCC wards appear in city-wide lists/maps. Legacy demo wards
  // remain addressable by id so existing users/reports keep working.
  const wards = await prisma.ward.findMany({
    where: { isOfficial: true },
    orderBy: [{ kgisWardNo: 'asc' }, { id: 'asc' }],
  });
  const results: WardRiskSnapshot[] = [];
  for (const w of wards) {
    const snap = await getWardRiskSnapshot(w.id, now);
    if (snap) results.push(snap);
  }
  return results;
}

export async function getWardRisk24hHistory(wardId: number, now = new Date()) {
  const since = new Date(now.getTime() - TWENTY_FOUR_HOURS_MS);
  return prisma.riskScore.findMany({
    where: { wardId, computedAt: { gte: since } },
    orderBy: { computedAt: 'asc' },
    select: {
      id: true,
      score: true,
      level: true,
      computedAt: true,
    },
  });
}
