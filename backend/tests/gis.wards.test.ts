import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { loginAgent, resetTestDb } from './helpers.js';

let app: ReturnType<(typeof import('../src/app.js'))['createApp']>;
let prisma: (typeof import('../src/db/prisma.js'))['prisma'];

const BEJAI = { lat: 12.89086, lng: 74.84571 }; // inside verified ward 31
const OUTSIDE = { lat: 12.5, lng: 74.5 };

beforeAll(async () => {
  await resetTestDb();
  const appMod = await import('../src/app.js');
  const dbMod = await import('../src/db/prisma.js');
  app = appMod.createApp();
  prisma = dbMod.prisma;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('GIS — verified KGIS boundaries and server-side ward detection', () => {
  it('loads and serves 60 validated KGIS ward polygons with provenance', async () => {
    const cit = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const res = await cit.agent.get('/api/v1/wards/geojson');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(60);
    expect(res.body.featureCollection.type).toBe('FeatureCollection');
    expect(res.body.featureCollection.features).toHaveLength(60);
    expect(res.body.metadata).toHaveProperty('sourceUrl');
    expect(res.body.metadata).toHaveProperty('retrievedAt', '2026-12-18');

    const numbers = res.body.featureCollection.features.map((f: { properties: { wardNo: number } }) => f.properties.wardNo);
    expect(new Set(numbers).size).toBe(60);
    expect(Math.min(...numbers)).toBe(1);
    expect(Math.max(...numbers)).toBe(60);
  });

  it('detects wards by point-in-polygon and rejects points outside MCC', async () => {
    const cit = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const inside = await cit.agent.get(
      `/api/v1/wards/lookup?lat=${BEJAI.lat}&lng=${BEJAI.lng}`,
    );
    expect(inside.status).toBe(200);
    expect(inside.body.insideCity).toBe(true);
    expect(inside.body.ward.wardNo).toBe(31);
    expect(inside.body.ward.wardName).toBe('BEJAI');

    const outside = await cit.agent.get(
      `/api/v1/wards/lookup?lat=${OUTSIDE.lat}&lng=${OUTSIDE.lng}`,
    );
    expect(outside.status).toBe(200);
    expect(outside.body.insideCity).toBe(false);
    expect(outside.body.ward).toBeNull();
  });

  it('ignores a client wardId and assigns reports using the verified point', async () => {
    const cit = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const wrongWard = await prisma.ward.findUniqueOrThrow({ where: { kgisWardNo: 1 } });
    const correctWard = await prisma.ward.findUniqueOrThrow({ where: { kgisWardNo: 31 } });

    const res = await cit.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', cit.csrf)
      .send({
        wardId: wrongWard.id,
        type: 'blocked_drain',
        severity: 3,
        description: 'GIS server-side ward assignment verification test.',
        ...BEJAI,
      });

    expect(res.status).toBe(201);
    expect(res.body.report.wardId).toBe(correctWard.id);
    expect(res.body.report.lat).toBe(BEJAI.lat);
    expect(res.body.report.lng).toBe(BEJAI.lng);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'REPORT_CREATED', entityId: String(res.body.report.id) },
    });
    expect((audit?.metadataJson as { detection?: string })?.detection).toBe(
      'server_point_in_polygon',
    );
  });

  it('refuses reports whose coordinates are outside the verified city boundary', async () => {
    const cit = await loginAgent(app, 'ravi.kumar@civicpulse.in', 'Citizen@123');
    const res = await cit.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', cit.csrf)
      .send({
        wardId: 1,
        type: 'waterlogging',
        severity: 2,
        description: 'Outside boundary report must be rejected.',
        ...OUTSIDE,
      });
    expect(res.status).toBe(400);
    expect(res.body.error?.message ?? res.body.message ?? '').toMatch(/outside/i);
  });

  it('exposes privacy-safe ward stats and admin markers only to admins', async () => {
    const cit = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const statsRes = await cit.agent.get('/api/v1/wards/map/stats');
    expect(statsRes.status).toBe(200);
    expect(statsRes.body.items).toHaveLength(60);
    expect(statsRes.body.totals.total).toBeGreaterThan(0);
    const serialized = JSON.stringify(statsRes.body);
    expect(serialized).not.toContain('reporterName');
    expect(serialized).not.toContain('reporterEmail');

    expect((await cit.agent.get('/api/v1/admin/reports/map')).status).toBe(403);
    const adm = await loginAgent(app, 'admin@civicpulse.in', 'Admin@1234');
    const markers = await adm.agent.get('/api/v1/admin/reports/map?severity=3');
    expect(markers.status).toBe(200);
    expect(markers.body.count).toBeGreaterThan(0);
    expect(markers.body.items.every((m: { severity: number }) => m.severity === 3)).toBe(true);
    const markerText = JSON.stringify(markers.body.items[0]);
    expect(markerText).not.toContain('description');
    expect(markerText).not.toContain('reporter');
    expect(markerText).not.toContain('photoUrl');
  });

  it('filters admin reports by severity', async () => {
    const adm = await loginAgent(app, 'admin@civicpulse.in', 'Admin@1234');
    const res = await adm.agent.get('/api/v1/admin/reports?severity=2&limit=100');
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.items.every((r: { severity: number }) => r.severity === 2)).toBe(true);
  });
});
