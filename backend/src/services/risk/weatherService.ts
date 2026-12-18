import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { prisma } from '../../db/prisma.js';

const openMeteoResponseSchema = z.object({
  hourly: z.object({
    time: z.array(z.string()).min(1),
    precipitation: z.array(z.number().nullable()).min(1),
  }),
});

export interface HourlyForecastPoint {
  time: string;
  precipitationMm: number;
  isForecast: boolean;
}

export interface ParsedWeatherPayload {
  rainMm24h: number;
  rainMmNext1h: number;
  next24hTotalMm: number;
  maxNext48hMmH: number;
  hourly: HourlyForecastPoint[];
}

export type FetchLike = typeof fetch;

export interface WeatherFetchOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  now?: Date;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function parseOpenMeteoPayload(raw: unknown, now = new Date()): ParsedWeatherPayload {
  const parsed = openMeteoResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Invalid Open-Meteo JSON payload');
  }

  const { time, precipitation } = parsed.data.hourly;
  if (time.length !== precipitation.length) {
    throw new Error('Open-Meteo hourly time and precipitation arrays differ in length');
  }

  const nowMs = now.getTime();
  const past24hCutoff = nowMs - 24 * 3_600_000;
  const next24hCutoff = nowMs + 24 * 3_600_000;
  const next48hCutoff = nowMs + 48 * 3_600_000;

  let rainMm24h = 0;
  let rainMmNext1h: number | null = null;
  let next24hTotalMm = 0;
  let maxNext48hMmH = 0;
  const hourly: HourlyForecastPoint[] = [];

  for (let i = 0; i < time.length; i++) {
    const tStr = time[i];
    const tMs = Date.parse(tStr.endsWith('Z') ? tStr : `${tStr}Z`);
    if (Number.isNaN(tMs)) {
      throw new Error(`Invalid timestamp in Open-Meteo hourly array: ${tStr}`);
    }
    const mm = Math.max(0, Number(precipitation[i] ?? 0));
    const isForecast = tMs > nowMs;

    if (!isForecast && tMs >= past24hCutoff) {
      rainMm24h += mm;
    } else if (isForecast && tMs <= next48hCutoff) {
      if (rainMmNext1h === null) {
        rainMmNext1h = mm;
      }
      if (tMs <= next24hCutoff) {
        next24hTotalMm += mm;
      }
      if (mm > maxNext48hMmH) {
        maxNext48hMmH = mm;
      }
      hourly.push({ time: new Date(tMs).toISOString(), precipitationMm: Number(mm.toFixed(2)), isForecast: true });
    }
  }

  return {
    rainMm24h: Number(rainMm24h.toFixed(2)),
    rainMmNext1h: Number((rainMmNext1h ?? 0).toFixed(2)),
    next24hTotalMm: Number(next24hTotalMm.toFixed(2)),
    maxNext48hMmH: Number(maxNext48hMmH.toFixed(2)),
    hourly: hourly.slice(0, 48),
  };
}

export async function fetchOpenMeteoForCoords(
  lat: number,
  lng: number,
  options: WeatherFetchOptions = {},
): Promise<ParsedWeatherPayload> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 8000;
  const maxRetries = options.maxRetries ?? 2;
  const baseDelay = options.retryBaseDelayMs ?? 300;
  const now = options.now ?? new Date();

  const endpoint = new URL(env.OPEN_METEO_URL);
  endpoint.searchParams.set('latitude', String(lat));
  endpoint.searchParams.set('longitude', String(lng));
  endpoint.searchParams.set('hourly', 'precipitation');
  endpoint.searchParams.set('past_hours', '24');
  endpoint.searchParams.set('forecast_hours', '48');
  endpoint.searchParams.set('timezone', 'UTC');
  const url = endpoint.toString();

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'CivicPulse/1.0 (+https://civicpulse.in; monsoon-early-warning)',
        },
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new Error(`Open-Meteo HTTP ${res.status}`);
      }

      const json = (await res.json()) as unknown;
      return parseOpenMeteoPayload(json, now);
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        await sleep(baseDelay * Math.pow(2, attempt));
      }
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Open-Meteo fetch failed');
}

export interface WardWeatherSyncResult {
  wardId: number;
  wardName: string;
  ok: boolean;
  stale: boolean;
  error?: string;
}

export async function ingestWeatherForAllWards(
  options: WeatherFetchOptions = {},
): Promise<WardWeatherSyncResult[]> {
  const wards = await prisma.ward.findMany({ orderBy: { id: 'asc' } });
  const results: WardWeatherSyncResult[] = [];

  for (const ward of wards) {
    try {
      const data = await fetchOpenMeteoForCoords(ward.lat, ward.lng, options);
      await prisma.weatherReading.create({
        data: {
          wardId: ward.id,
          rainMm24h: data.rainMm24h,
          rainMmNext1h: data.rainMmNext1h,
          forecastJson: {
            past24hMm: data.rainMm24h,
            next24hTotalMm: data.next24hTotalMm,
            maxNext48hMmH: data.maxNext48hMmH,
            hourly: data.hourly,
          } as unknown as Prisma.InputJsonValue,
        },
      });
      results.push({ wardId: ward.id, wardName: ward.name, ok: true, stale: false });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Weather fetch failed';
      logger.warn({ wardId: ward.id, wardName: ward.name, err: msg }, 'Open-Meteo fetch failed; keeping cached reading');
      results.push({ wardId: ward.id, wardName: ward.name, ok: false, stale: true, error: msg });
    }
  }

  return results;
}

export function isWeatherStale(fetchedAt: Date | null | undefined, now = new Date()): boolean {
  if (!fetchedAt) return true;
  const ageMs = now.getTime() - fetchedAt.getTime();
  return ageMs > env.WEATHER_STALE_MINUTES * 60_000;
}

export function extractForecastSummary(forecastJson: unknown): {
  next24hTotalMm: number;
  maxNext48hMmH: number;
  hourly: Array<{ time: string; precipitationMm: number }>;
} {
  if (Array.isArray(forecastJson)) {
    const hourly = forecastJson as Array<{ time: string; precipitationMm: number }>;
    const next24hTotalMm = hourly.slice(0, 24).reduce((s, p) => s + Number(p.precipitationMm || 0), 0);
    const maxNext48hMmH = hourly.reduce((m, p) => Math.max(m, Number(p.precipitationMm || 0)), 0);
    return {
      next24hTotalMm: Number(next24hTotalMm.toFixed(2)),
      maxNext48hMmH: Number(maxNext48hMmH.toFixed(2)),
      hourly,
    };
  }
  if (forecastJson && typeof forecastJson === 'object') {
    const obj = forecastJson as Record<string, unknown>;
    const hourly = Array.isArray(obj.hourly)
      ? (obj.hourly as Array<{ time: string; precipitationMm: number }>)
      : [];
    return {
      next24hTotalMm: Number(obj.next24hTotalMm ?? 0),
      maxNext48hMmH: Number(obj.maxNext48hMmH ?? 0),
      hourly,
    };
  }
  return { next24hTotalMm: 0, maxNext48hMmH: 0, hourly: [] };
}

export async function cleanupOldReadings(retentionDays = 90): Promise<{
  weatherDeleted: number;
  riskDeleted: number;
}> {
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000);
  const [weather, risk] = await prisma.$transaction([
    prisma.weatherReading.deleteMany({ where: { fetchedAt: { lt: cutoff } } }),
    prisma.riskScore.deleteMany({ where: { computedAt: { lt: cutoff } } }),
  ]);
  return { weatherDeleted: weather.count, riskDeleted: risk.count };
}
