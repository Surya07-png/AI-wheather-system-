import crypto from 'node:crypto';
import cron, { ScheduledTask } from 'node-cron';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { prisma } from '../db/prisma.js';
import { recomputeAllWardRisks } from './risk/riskEngine.js';
import { cleanupOldReadings } from './risk/weatherService.js';
import { generateWeeklyReport } from './weeklyReportService.js';

const INSTANCE_ID = `${process.pid}-${crypto.randomUUID().slice(0, 8)}`;

export async function acquireJobLock(jobName: string, ttlMs = 10 * 60_000): Promise<boolean> {
  const now = new Date();
  const lockedUntil = new Date(now.getTime() + ttlMs);

  return prisma.$transaction(async (tx) => {
    const existing = await tx.jobLock.findUnique({ where: { name: jobName } });
    if (existing && existing.lockedUntil > now && existing.lockedBy !== INSTANCE_ID) {
      return false;
    }

    if (existing) {
      await tx.jobLock.update({
        where: { name: jobName },
        data: { lockedBy: INSTANCE_ID, lockedUntil },
      });
    } else {
      await tx.jobLock.create({
        data: { name: jobName, lockedBy: INSTANCE_ID, lockedUntil },
      });
    }
    return true;
  });
}

export async function releaseJobLock(jobName: string): Promise<void> {
  await prisma.jobLock.deleteMany({
    where: { name: jobName, lockedBy: INSTANCE_ID },
  });
}

export async function runWithJobLock<T>(
  jobName: string,
  ttlMs: number,
  fn: () => Promise<T>,
): Promise<{ acquired: boolean; result?: T }> {
  const acquired = await acquireJobLock(jobName, ttlMs);
  if (!acquired) {
    logger.info({ jobName }, 'Skipped scheduled job because another instance holds the DB lock');
    return { acquired: false };
  }
  try {
    const result = await fn();
    return { acquired: true, result };
  } finally {
    await releaseJobLock(jobName).catch((err) => {
      logger.warn({ err, jobName }, 'Failed to release job lock');
    });
  }
}

export async function runWeatherAndRiskJob() {
  return runWithJobLock('weather_and_risk_sync', 10 * 60_000, async () => {
    const res = await recomputeAllWardRisks({ fetchWeather: true });
    logger.info(
      {
        synced: res.weatherResults.filter((r) => r.ok).length,
        failed: res.weatherResults.filter((r) => !r.ok).length,
        wardsScored: res.wards.length,
      },
      'Completed 30-min Open-Meteo sync and risk recompute',
    );
    return res;
  });
}

export async function runNightlyCleanupJob() {
  return runWithJobLock('nightly_readings_cleanup', 15 * 60_000, async () => {
    const deleted = await cleanupOldReadings(90);
    logger.info(deleted, 'Completed nightly 90-day weather/risk cleanup');
    return deleted;
  });
}

export async function runWeeklyReportJob() {
  return runWithJobLock('weekly_report_generation', 15 * 60_000, async () => {
    // At Monday 06:00 IST, target the just-completed Mon..Sun week
    const prevWeekRef = new Date(Date.now() - 2 * 86_400_000);
    const { record, summary } = await generateWeeklyReport({
      refDate: prevWeekRef,
      triggeredBy: { userId: null, role: 'SYSTEM' },
      emailAdmins: true,
    });
    logger.info(
      { reportId: record.id, weekStart: summary.weekStart, weekEnd: summary.weekEnd },
      'Generated and dispatched scheduled Monday weekly report',
    );
    return record;
  });
}

let scheduledTasks: ScheduledTask[] = [];

export function startScheduler(): void {
  if (!env.CRON_ENABLED) {
    logger.info('Cron scheduler disabled via CRON_ENABLED=false');
    return;
  }
  if (scheduledTasks.length > 0) return;

  const schedulerOptions = { timezone: env.CRON_TIMEZONE };

  // Default: every 30 minutes — fetch Open-Meteo weather and recompute ward risk.
  const weatherTask = cron.schedule(env.WEATHER_SYNC_CRON, () => {
    runWeatherAndRiskJob().catch((err) => logger.error({ err }, 'Weather/risk cron failed'));
  });

  // Default: nightly at 02:30 IST — prune weather_readings and risk_scores older than 90 days.
  const cleanupTask = cron.schedule(env.NIGHTLY_CLEANUP_CRON, () => {
    runNightlyCleanupJob().catch((err) => logger.error({ err }, 'Nightly cleanup cron failed'));
  }, schedulerOptions);

  // Default: Monday at 06:00 IST — generate weekly report & email admins.
  const weeklyTask = cron.schedule(env.WEEKLY_REPORT_CRON, () => {
    runWeeklyReportJob().catch((err) => logger.error({ err }, 'Weekly report cron failed'));
  }, schedulerOptions);

  scheduledTasks = [weatherTask, cleanupTask, weeklyTask];
  logger.info(
    {
      timezone: env.CRON_TIMEZONE,
      weather: env.WEATHER_SYNC_CRON,
      cleanup: env.NIGHTLY_CLEANUP_CRON,
      weekly: env.WEEKLY_REPORT_CRON,
    },
    'Cron scheduler started',
  );

  // Populate initial weather & risk scores on startup if no fresh reading exists yet
  prisma.weatherReading
    .findFirst({ orderBy: { fetchedAt: 'desc' }, select: { fetchedAt: true } })
    .then((latest) => {
      const staleCutoff = Date.now() - env.WEATHER_STALE_MINUTES * 60_000;
      if (!latest || latest.fetchedAt.getTime() < staleCutoff) {
        logger.info('No fresh weather reading on startup; triggering initial Open-Meteo sync');
        return runWeatherAndRiskJob();
      }
      return undefined;
    })
    .catch((err) => logger.warn({ err }, 'Startup weather sync check failed'));
}

export function stopScheduler(): void {
  for (const t of scheduledTasks) {
    t.stop();
  }
  scheduledTasks = [];
}
