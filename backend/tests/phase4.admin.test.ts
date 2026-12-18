import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loginAgent, resetTestDb } from './helpers.js';

let app: ReturnType<(typeof import('../src/app.js'))['createApp']>;
let prisma: (typeof import('../src/db/prisma.js'))['prisma'];
let clearOverviewCache: (typeof import('../src/modules/admin/overview.routes.js'))['clearOverviewCache'];
let toIstDateString: (typeof import('../src/utils/timezone.js'))['toIstDateString'];
let getIstWeekBounds: (typeof import('../src/utils/timezone.js'))['getIstWeekBounds'];
let runWeeklyReportJob: (typeof import('../src/services/cron.js'))['runWeeklyReportJob'];

// Inside verified KGIS ward 11 (PANAMBUR), mapped to the legacy "Panambur" row.
const PANAMBUR_POINT = { lat: 12.921096891889901, lng: 74.81867533512431 };

beforeAll(async () => {
  await resetTestDb();
  const appMod = await import('../src/app.js');
  const dbMod = await import('../src/db/prisma.js');
  const ovMod = await import('../src/modules/admin/overview.routes.js');
  const tzMod = await import('../src/utils/timezone.js');
  const cronMod = await import('../src/services/cron.js');

  app = appMod.createApp();
  prisma = dbMod.prisma;
  clearOverviewCache = ovMod.clearOverviewCache;
  toIstDateString = tzMod.toIstDateString;
  getIstWeekBounds = tzMod.getIstWeekBounds;
  runWeeklyReportJob = cronMod.runWeeklyReportJob;
  clearOverviewCache();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('Phase 4 — Admin Overview, Daily Activity Log & Weekly Exports', () => {
  it('returns live KPIs, 7-day trend, top 6 risky wards, and 30s cache on /admin/overview', async () => {
    const asha = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    expect((await asha.agent.get('/api/v1/admin/overview')).status).toBe(403);

    const adm = await loginAgent(app, 'admin@civicpulse.in', 'Admin@1234');
    clearOverviewCache();

    const first = await adm.agent.get('/api/v1/admin/overview');
    expect(first.status).toBe(200);
    expect(first.body.cached).toBe(false);
    expect(first.body.kpis).toMatchObject({
      registeredCitizens: 4,
    });
    expect(typeof first.body.kpis.reportsToday).toBe('number');
    expect(typeof first.body.kpis.openNow).toBe('number');
    expect(typeof first.body.kpis.avgFixTimeHoursThisWeek).toBe('number');
    expect(first.body.kpis.highestRiskWard.wardName).toBeTruthy();
    expect(first.body.last7Days).toHaveLength(7);
    expect(first.body.topWards).toHaveLength(6);
    expect(first.body.topWards[0].score).toBeGreaterThanOrEqual(first.body.topWards[1].score);

    const second = await adm.agent.get('/api/v1/admin/overview');
    expect(second.status).toBe(200);
    expect(second.body.cached).toBe(true);
  });

  it('filters audit_log by date, role, action, search, and includes readable sentences + summary', async () => {
    const asha = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const ward = await prisma.ward.findFirst({ where: { name: { contains: 'Panambur' } } });
    await asha.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', asha.csrf)
      .send({
        wardId: ward!.id,
        type: 'blocked_drain',
        severity: 3,
        description: 'Activity sentence verification report.',
        ...PANAMBUR_POINT,
      });

    const adm = await loginAgent(app, 'admin@civicpulse.in', 'Admin@1234');
    const todayIst = toIstDateString();

    const byAction = await adm.agent.get(
      `/api/v1/admin/activity?date=${todayIst}&role=CITIZEN&action=REPORT_CREATED`,
    );
    expect(byAction.status).toBe(200);
    expect(byAction.body.items.length).toBeGreaterThanOrEqual(1);
    const latest = byAction.body.items[0];
    expect(latest.sentence).toContain('Asha Rao reported a Blocked drain in Panambur');

    const summary = await adm.agent.get(`/api/v1/admin/activity/summary?date=${todayIst}`);
    expect(summary.status).toBe(200);
    expect(summary.body.date).toBe(todayIst);
    expect(summary.body.timezone).toBe('Asia/Kolkata');
    expect(summary.body.total).toBeGreaterThanOrEqual(1);
    expect(summary.body.byAction.some((a: { action: string }) => a.action === 'REPORT_CREATED')).toBe(
      true,
    );
  });

  it('computes Asia/Kolkata Monday-Sunday week bounds, generates weekly reports, and exports CSV & PDF', async () => {
    // 2026-12-18 is a Friday -> Monday is 2026-12-14, Sunday is 2026-12-20
    const bounds = getIstWeekBounds('2026-12-18');
    expect(bounds.weekStartStr).toBe('2026-12-14');
    expect(bounds.weekEndStr).toBe('2026-12-20');

    const adm = await loginAgent(app, 'admin@civicpulse.in', 'Admin@1234');

    const gen = await adm.agent
      .post('/api/v1/admin/reports/weekly/generate')
      .set('X-CSRF-Token', adm.csrf)
      .send({ emailAdmins: false });

    expect(gen.status).toBe(201);
    expect(gen.body.report.id).toBeTruthy();
    expect(gen.body.summary.timezone).toBe('Asia/Kolkata');
    expect(gen.body.summary.daily).toHaveLength(7);
    expect(gen.body.summary.byType).toHaveLength(5);
    expect(gen.body.summary.summaryText).toContain('CivicPulse Weekly Report');

    const reportId = gen.body.report.id;

    // Lookup via GET /admin/reports/weekly?week=
    const list = await adm.agent.get(`/api/v1/admin/reports/weekly?week=${gen.body.summary.weekStart}`);
    expect(list.status).toBe(200);
    expect(list.body.current.id).toBe(reportId);

    // Export CSV
    const csvRes = await adm.agent.get(`/api/v1/admin/reports/weekly/${reportId}/export?format=csv`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.text).toContain('CivicPulse Weekly Operations & Flood Risk Report');
    expect(csvRes.text).toContain('Resolution Rate (%)');

    // Export PDF (binary %PDF-1.)
    const pdfRes = await adm.agent
      .get(`/api/v1/admin/reports/weekly/${reportId}/export?format=pdf`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect((pdfRes.body as Buffer).subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // Scheduled weekly job runs cleanly under DB lock
    const jobRes = await runWeeklyReportJob();
    expect(jobRes.acquired).toBe(true);
    expect(jobRes.result?.id).toBeTruthy();
  });
});
