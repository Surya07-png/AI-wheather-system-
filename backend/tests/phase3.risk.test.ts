import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { loginAgent, resetTestDb } from './helpers.js';

let app: ReturnType<(typeof import('../src/app.js'))['createApp']>;
let prisma: (typeof import('../src/db/prisma.js'))['prisma'];
let RuleBasedRiskModel: (typeof import('../src/services/risk/riskModel.js'))['RuleBasedRiskModel'];
let ExternalHttpRiskModel: (typeof import('../src/services/risk/riskModel.js'))['ExternalHttpRiskModel'];
let scoreToLevel: (typeof import('../src/services/risk/riskConfig.js'))['scoreToLevel'];
let ingestWeatherForAllWards: (typeof import('../src/services/risk/weatherService.js'))['ingestWeatherForAllWards'];
let cleanupOldReadings: (typeof import('../src/services/risk/weatherService.js'))['cleanupOldReadings'];
let recomputeAllWardRisks: (typeof import('../src/services/risk/riskEngine.js'))['recomputeAllWardRisks'];
let acquireJobLock: (typeof import('../src/services/cron.js'))['acquireJobLock'];
let releaseJobLock: (typeof import('../src/services/cron.js'))['releaseJobLock'];
let generateTrainingCsv: (typeof import('../scripts/export-training-data.js'))['generateTrainingCsv'];

beforeAll(async () => {
  await resetTestDb();
  const appMod = await import('../src/app.js');
  const dbMod = await import('../src/db/prisma.js');
  const modelMod = await import('../src/services/risk/riskModel.js');
  const cfgMod = await import('../src/services/risk/riskConfig.js');
  const weatherMod = await import('../src/services/risk/weatherService.js');
  const engineMod = await import('../src/services/risk/riskEngine.js');
  const cronMod = await import('../src/services/cron.js');
  const exportMod = await import('../scripts/export-training-data.js');

  app = appMod.createApp();
  prisma = dbMod.prisma;
  RuleBasedRiskModel = modelMod.RuleBasedRiskModel;
  ExternalHttpRiskModel = modelMod.ExternalHttpRiskModel;
  scoreToLevel = cfgMod.scoreToLevel;
  ingestWeatherForAllWards = weatherMod.ingestWeatherForAllWards;
  cleanupOldReadings = weatherMod.cleanupOldReadings;
  recomputeAllWardRisks = engineMod.recomputeAllWardRisks;
  acquireJobLock = cronMod.acquireJobLock;
  releaseJobLock = cronMod.releaseJobLock;
  generateTrainingCsv = exportMod.generateTrainingCsv;
});

afterAll(async () => {
  await prisma.$disconnect();
});

function buildOpenMeteoJson(pastMmPerHour: number, futureMmPerHour: number, now = new Date()) {
  const times: string[] = [];
  const precip: number[] = [];
  const baseHour = new Date(now);
  baseHour.setUTCMinutes(0, 0, 0);

  for (let h = -23; h <= 0; h++) {
    times.push(new Date(baseHour.getTime() + h * 3_600_000).toISOString().slice(0, 16));
    precip.push(pastMmPerHour);
  }
  for (let h = 1; h <= 48; h++) {
    times.push(new Date(baseHour.getTime() + h * 3_600_000).toISOString().slice(0, 16));
    precip.push(futureMmPerHour);
  }
  return { hourly: { time: times, precipitation: precip } };
}

describe('Phase 3 — AI Risk Engine, Open-Meteo Ingestion, Alerts & Simulation', () => {
  it('scores all risk factors accurately, respects level boundaries, and handles missing weather data', async () => {
    const model = new RuleBasedRiskModel();

    expect(scoreToLevel(0)).toBe('low');
    expect(scoreToLevel(34)).toBe('low');
    expect(scoreToLevel(35)).toBe('moderate');
    expect(scoreToLevel(59)).toBe('moderate');
    expect(scoreToLevel(60)).toBe('high');
    expect(scoreToLevel(79)).toBe('high');
    expect(scoreToLevel(80)).toBe('severe');
    expect(scoreToLevel(100)).toBe('severe');

    // Zero weather data, high elevation, no reports -> low
    const missingWeather = await model.computeRisk({
      wardId: 1,
      wardName: 'Kadri',
      elevationM: 22,
      rainMm24h: 0,
      rainMmNext1h: 0,
      forecastMaxMmH: 0,
      forecastNext24hMm: 0,
      unresolvedDrainReports: [],
      recentSevereEventsCount: 0,
      hasWeatherData: false,
    });
    expect(missingWeather.score).toBe(0);
    expect(missingWeather.level).toBe('low');
    expect(missingWeather.why).toContain('telemetry is currently unavailable');
    expect(missingWeather.factors).toHaveLength(5);

    // Extreme monsoon + low elevation + aged blocked drains + history -> severe (clamped <= 100)
    const extreme = await model.computeRisk({
      wardId: 2,
      wardName: 'Bunder (Harbour)',
      elevationM: 1.5,
      rainMm24h: 180,
      rainMmNext1h: 25,
      forecastMaxMmH: 30,
      forecastNext24hMm: 160,
      unresolvedDrainReports: [
        { severity: 3, ageHours: 80 },
        { severity: 3, ageHours: 50 },
        { severity: 2, ageHours: 30 },
      ],
      recentSevereEventsCount: 5,
      hasWeatherData: true,
    });
    expect(extreme.score).toBeGreaterThanOrEqual(80);
    expect(extreme.score).toBeLessThanOrEqual(100);
    expect(extreme.level).toBe('severe');
    expect(extreme.factors.every((f) => f.contribution >= 0 && f.weight > 0)).toBe(true);
    expect(extreme.why).toContain('Bunder (Harbour) is SEVERE');
  });

  it('supports swapping to ExternalHttpRiskModel with safe fallback on upstream failure', async () => {
    const ext = new ExternalHttpRiskModel('http://127.0.0.1:1/unreachable-ml');
    const out = await ext.computeRisk({
      wardId: 1,
      wardName: 'Bejai',
      elevationM: 11,
      rainMm24h: 30,
      rainMmNext1h: 4,
      forecastMaxMmH: 6,
      forecastNext24hMm: 25,
      unresolvedDrainReports: [],
      recentSevereEventsCount: 0,
      hasWeatherData: true,
    });
    expect(out.model).toBe('rules_v1');
    expect(out.score).toBeGreaterThanOrEqual(0);
  });

  it('ingests mocked Open-Meteo data, handles timeouts/bad JSON gracefully, and marks stale data', async () => {
    const now = new Date();
    const validPayload = buildOpenMeteoJson(2.5, 4.0, now);

    // 1. Success fetch
    const okFetch = async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>)['User-Agent']).toContain('CivicPulse');
      return new Response(JSON.stringify(validPayload), { status: 200 });
    };
    const okResults = await ingestWeatherForAllWards({
      fetchImpl: okFetch as typeof fetch,
      maxRetries: 0,
      now,
    });
    expect(okResults.every((r) => r.ok && !r.stale)).toBe(true);

    // 2. Bad JSON leaves cached readings intact and never crashes
    const badJsonFetch = async () => new Response('{"broken": true}', { status: 200 });
    const badResults = await ingestWeatherForAllWards({
      fetchImpl: badJsonFetch as typeof fetch,
      maxRetries: 0,
    });
    expect(badResults.every((r) => !r.ok && r.stale)).toBe(true);

    // 3. Timeout / abort error retries and never crashes
    let attempts = 0;
    const timeoutFetch = async (_url: RequestInfo | URL, init?: RequestInit) => {
      attempts++;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
      });
    };
    const timeoutResults = await ingestWeatherForAllWards({
      fetchImpl: timeoutFetch as typeof fetch,
      timeoutMs: 20,
      maxRetries: 1,
      retryBaseDelayMs: 5,
    });
    expect(attempts).toBeGreaterThanOrEqual(8 * 2);
    expect(timeoutResults.every((r) => !r.ok && r.stale)).toBe(true);
  });

  it('enforces DB job lock and cleans up weather/risk readings older than 90 days', async () => {
    const lockOk = await acquireJobLock('test_job', 60_000);
    expect(lockOk).toBe(true);
    // Simulate a different instance by updating lockedBy directly
    await prisma.jobLock.update({
      where: { name: 'test_job' },
      data: { lockedBy: 'other-worker-pod' },
    });
    const lockBlocked = await acquireJobLock('test_job', 60_000);
    expect(lockBlocked).toBe(false);
    await prisma.jobLock.delete({ where: { name: 'test_job' } });
    await releaseJobLock('test_job');

    const ward = await prisma.ward.findFirst();
    const oldDate = new Date(Date.now() - 100 * 86_400_000);
    await prisma.weatherReading.create({
      data: {
        wardId: ward!.id,
        rainMm24h: 12,
        rainMmNext1h: 1,
        forecastJson: [],
        fetchedAt: oldDate,
      },
    });
    await prisma.riskScore.create({
      data: {
        wardId: ward!.id,
        score: 20,
        level: 'low',
        factorsJson: {},
        computedAt: oldDate,
      },
    });

    const cleaned = await cleanupOldReadings(90);
    expect(cleaned.weatherDeleted).toBeGreaterThanOrEqual(1);
    expect(cleaned.riskDeleted).toBeGreaterThanOrEqual(1);
  });

  it('auto-creates ai_auto alerts on high/severe crossing, deduplicates within 6h, and auto-expires when risk drops', async () => {
    const now = new Date();
    const heavyPayload = buildOpenMeteoJson(6.0, 22.0, now); // heavy monsoon rain

    await recomputeAllWardRisks({
      fetchWeather: true,
      weatherOptions: {
        fetchImpl: (async () => new Response(JSON.stringify(heavyPayload), { status: 200 })) as typeof fetch,
        maxRetries: 0,
        now,
      },
    });

    const bunder = await prisma.ward.findFirst({ where: { name: { contains: 'Bunder' } } });
    const autoAlerts1 = await prisma.alert.findMany({
      where: { wardId: bunder!.id, source: 'ai_auto' },
    });
    expect(autoAlerts1.length).toBe(1);
    expect(['high', 'severe']).toContain(autoAlerts1[0].level);

    // Citizens in Bunder got notified
    const asha = await prisma.user.findUnique({ where: { email: 'asha.rao@civicpulse.in' } });
    const notif = await prisma.notification.findFirst({
      where: { userId: asha!.id, type: 'ai_alert' },
    });
    expect(notif).toBeTruthy();

    // Second recompute within 6 hours must NOT create duplicate alert
    await recomputeAllWardRisks({ fetchWeather: false });
    const autoAlerts2 = await prisma.alert.findMany({
      where: { wardId: bunder!.id, source: 'ai_auto' },
    });
    expect(autoAlerts2.length).toBe(1);

    // When weather clears and Kadri drops to low/moderate, any active ai_auto alerts for Kadri auto-expire
    const kadri = await prisma.ward.findFirst({ where: { name: { contains: 'Kadri' } } });
    await prisma.alert.create({
      data: {
        wardId: kadri!.id,
        level: 'high',
        message: 'Previous high risk in Kadri',
        source: 'ai_auto',
        expiresAt: new Date(Date.now() + 12 * 3_600_000),
      },
    });
    const dryPayload = buildOpenMeteoJson(0, 0, now);
    await recomputeAllWardRisks({
      fetchWeather: true,
      weatherOptions: {
        fetchImpl: (async () => new Response(JSON.stringify(dryPayload), { status: 200 })) as typeof fetch,
        maxRetries: 0,
        now,
      },
    });

    const kadriActiveAuto = await prisma.alert.findMany({
      where: {
        wardId: kadri!.id,
        source: 'ai_auto',
        expiresAt: { gt: new Date() },
      },
    });
    expect(kadriActiveAuto).toHaveLength(0);
  });

  it('serves /wards/:id/risk, /admin/wards/risk, manual /admin/alerts, and admin simulation mode with audit logs', async () => {
    const asha = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const adm = await loginAgent(app, 'admin@civicpulse.in', 'Admin@1234');
    const bunder = await prisma.ward.findFirst({ where: { name: { contains: 'Bunder' } } });

    // Citizen cannot access admin risk or simulation endpoints
    expect((await asha.agent.get('/api/v1/admin/wards/risk')).status).toBe(403);
    expect(
      (
        await asha.agent
          .post('/api/v1/admin/simulation')
          .set('X-CSRF-Token', asha.csrf)
          .send({ rain_mm_24h: 150, duration_minutes: 10 })
      ).status,
    ).toBe(403);

    // Citizen can read /wards/:id/risk with factors, why, stale, and 24h history
    const wardRisk = await asha.agent.get(`/api/v1/wards/${bunder!.id}/risk`);
    expect(wardRisk.status).toBe(200);
    expect(wardRisk.body.why).toBeTruthy();
    expect(Array.isArray(wardRisk.body.factors)).toBe(true);
    expect(typeof wardRisk.body.stale).toBe('boolean');
    expect(Array.isArray(wardRisk.body.history24h)).toBe(true);

    // Start admin simulation mode
    const simStart = await adm.agent
      .post('/api/v1/admin/simulation')
      .set('X-CSRF-Token', adm.csrf)
      .send({ rain_mm_24h: 180, duration_minutes: 15 });
    expect(simStart.status).toBe(200);
    expect(simStart.body.simulated).toBe(true);

    // Verify SIMULATED flag appears across ward risk, admin risk, and citizen dashboard
    const simWardRisk = await asha.agent.get(`/api/v1/wards/${bunder!.id}/risk`);
    expect(simWardRisk.body.simulated).toBe(true);
    expect(simWardRisk.body.why).toContain('SIMULATED');

    const simAdminRisk = await adm.agent.get('/api/v1/admin/wards/risk');
    expect(simAdminRisk.body.simulated).toBe(true);

    const simDash = await asha.agent.get('/api/v1/me/dashboard');
    expect(simDash.body.simulated).toBe(true);

    const simAudit = await prisma.auditLog.findFirst({ where: { action: 'SIMULATION_STARTED' } });
    expect(simAudit).toBeTruthy();

    // Stop simulation mode
    const simStop = await adm.agent.delete('/api/v1/admin/simulation').set('X-CSRF-Token', adm.csrf);
    expect(simStop.status).toBe(200);
    expect(simStop.body.simulated).toBe(false);

    // Manual alert creation
    const manualAlert = await adm.agent
      .post('/api/v1/admin/alerts')
      .set('X-CSRF-Token', adm.csrf)
      .send({
        wardId: bunder!.id,
        level: 'high',
        message: 'Manual advisory: pumps deployed near Bunder dock.',
        expiresInHours: 6,
      });
    expect(manualAlert.status).toBe(201);
    expect(manualAlert.body.alert.source).toBe('manual');
  });

  it('exports ward-day ML training CSV via generateTrainingCsv', async () => {
    const { csv, rowCount } = await generateTrainingCsv();
    expect(rowCount).toBeGreaterThanOrEqual(8);
    const lines = csv.split('\n');
    expect(lines[0]).toContain('date,ward_id,ward_name,elevation_m');
    expect(lines[0]).toContain('risk_score_max,risk_level_max,flood_reported');
  });
});
