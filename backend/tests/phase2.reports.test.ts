import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { loginAgent, resetTestDb } from './helpers.js';

let app: ReturnType<(typeof import('../src/app.js'))['createApp']>;
let prisma: (typeof import('../src/db/prisma.js'))['prisma'];

// Inside verified KGIS ward 41 (CENTRAL MARKET), used for API-level submissions.
const TEST_POINT = { lat: 12.86919, lng: 74.83922 };

function buildJpegWithExifGps(): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  // APP0 JFIF
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  // APP1 EXIF with fake GPS payload
  const exifPayload = Buffer.from('Exif\0\0GPSLatitude=12.8617;GPSLongitude=74.8358', 'ascii');
  const app1Header = Buffer.alloc(4);
  app1Header[0] = 0xff;
  app1Header[1] = 0xe1;
  app1Header.writeUInt16BE(exifPayload.length + 2, 2);
  // Minimal SOS + EOI
  const sosAndEoi = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xaa, 0xbb, 0xff, 0xd9]);
  return Buffer.concat([soi, app0, app1Header, exifPayload, sosAndEoi]);
}

function buildPngWithExif(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const makeChunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = makeChunk('IHDR', Buffer.alloc(13));
  const text = makeChunk('tEXt', Buffer.from('GPS\0Mangaluru', 'ascii'));
  const exif = makeChunk('eXIf', Buffer.from('ExifData1234', 'ascii'));
  const idat = makeChunk('IDAT', Buffer.from([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01]));
  const iend = makeChunk('IEND', Buffer.alloc(0));
  return Buffer.concat([sig, ihdr, text, exif, idat, iend]);
}

function buildWebpWithExif(): Buffer {
  const vp8xPayload = Buffer.alloc(10);
  vp8xPayload[0] = 0x08; // EXIF flag bit
  const vp8x = Buffer.concat([Buffer.from('VP8X'), Buffer.from([10, 0, 0, 0]), vp8xPayload]);
  const vp8Payload = Buffer.from([0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a, 0x01, 0x00, 0x01, 0x00]);
  const vp8 = Buffer.concat([Buffer.from('VP8 '), Buffer.from([vp8Payload.length, 0, 0, 0]), vp8Payload]);
  const exifPayload = Buffer.from('GPSSECRET123', 'ascii');
  const exif = Buffer.concat([Buffer.from('EXIF'), Buffer.from([exifPayload.length, 0, 0, 0]), exifPayload]);
  const body = Buffer.concat([vp8x, vp8, exif]);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, body]);
}

beforeAll(async () => {
  await resetTestDb();
  const uploadDir = process.env.UPLOAD_DIR!;
  fs.rmSync(uploadDir, { recursive: true, force: true });
  const appMod = await import('../src/app.js');
  const dbMod = await import('../src/db/prisma.js');
  app = appMod.createApp();
  prisma = dbMod.prisma;
});

afterAll(async () => {
  if (process.env.UPLOAD_DIR) {
    fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
  }
  await prisma.$disconnect();
});

describe('Phase 2 — Reports API, Photo Upload, Ownership & Admin Actions', () => {
  it('creates a citizen report with GPS coordinates and records initial status history & audit log', async () => {
    const asha = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const ward = await prisma.ward.findFirst();

    const res = await asha.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', asha.csrf)
      .send({
        wardId: ward!.id,
        type: 'blocked_drain',
        severity: 3,
        description: 'Main stormwater grate completely clogged near Bunder road.',
        lat: 12.8619,
        lng: 74.8361,
      });

    expect(res.status).toBe(201);
    expect(res.body.report.status).toBe('open');
    expect(res.body.report.lat).toBe(12.8619);

    const history = await prisma.reportStatusHistory.findMany({
      where: { reportId: res.body.report.id },
    });
    expect(history).toHaveLength(1);
    expect(history[0].newStatus).toBe('open');

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'REPORT_CREATED', entityId: String(res.body.report.id) },
    });
    expect(audit).toBeTruthy();
  });

  it('rejects invalid report payloads with 400 validation errors', async () => {
    const asha = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const ward = await prisma.ward.findFirst();

    const badType = await asha.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', asha.csrf)
      .send({
        wardId: ward!.id,
        type: 'asteroid_strike',
        severity: 2,
        description: 'Invalid type test description',
      });
    expect(badType.status).toBe(400);

    const partialCoords = await asha.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', asha.csrf)
      .send({
        wardId: ward!.id,
        type: 'waterlogging',
        severity: 2,
        description: 'Missing lng coordinate test',
        lat: 12.86,
      });
    expect(partialCoords.status).toBe(400);
  });

  it('accepts valid JPEG photo, uses random UUID filename, and strips EXIF GPS metadata', async () => {
    const asha = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const ward = await prisma.ward.findFirst();
    const rawJpeg = buildJpegWithExifGps();
    expect(rawJpeg.toString('ascii')).toContain('GPSLatitude');

    const res = await asha.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', asha.csrf)
      .field('wardId', String(ward!.id))
      .field('type', 'waterlogging')
      .field('severity', '3')
      .field('description', 'Submerged lane with photo evidence attached.')
      .field('lat', String(TEST_POINT.lat))
      .field('lng', String(TEST_POINT.lng))
      .attach('photo', rawJpeg, { filename: 'my-secret-iphone.jpg', contentType: 'image/jpeg' });

    expect(res.status).toBe(201);
    const photoUrl: string = res.body.report.photoUrl;
    expect(photoUrl).toMatch(/^\/uploads\/[0-9a-f-]{36}\.jpg$/);

    const savedBytes = fs.readFileSync(path.join(process.env.UPLOAD_DIR!, path.basename(photoUrl)));
    expect(savedBytes[0]).toBe(0xff);
    expect(savedBytes[1]).toBe(0xd8);
    expect(savedBytes.toString('ascii')).not.toContain('GPSLatitude');
    expect(savedBytes.toString('ascii')).not.toContain('Exif');
  });

  it('accepts PNG and WebP uploads and strips EXIF/text metadata chunks', async () => {
    const asha = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const ward = await prisma.ward.findFirst();

    const pngRes = await asha.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', asha.csrf)
      .field('wardId', String(ward!.id))
      .field('type', 'overflowing_bin')
      .field('severity', '2')
      .field('description', 'Overflowing bin captured as PNG.')
      .field('lat', String(TEST_POINT.lat))
      .field('lng', String(TEST_POINT.lng))
      .attach('photo', buildPngWithExif(), { filename: 'bin.png', contentType: 'image/png' });
    expect(pngRes.status).toBe(201);
    const savedPng = fs.readFileSync(
      path.join(process.env.UPLOAD_DIR!, path.basename(pngRes.body.report.photoUrl)),
    );
    expect(savedPng.toString('ascii')).not.toContain('ExifData1234');
    expect(savedPng.toString('ascii')).not.toContain('Mangaluru');

    const webpRes = await asha.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', asha.csrf)
      .field('wardId', String(ward!.id))
      .field('type', 'illegal_dumping')
      .field('severity', '2')
      .field('description', 'Dumping site captured as WebP.')
      .field('lat', String(TEST_POINT.lat))
      .field('lng', String(TEST_POINT.lng))
      .attach('photo', buildWebpWithExif(), { filename: 'dump.webp', contentType: 'image/webp' });
    expect(webpRes.status).toBe(201);
    const savedWebp = fs.readFileSync(
      path.join(process.env.UPLOAD_DIR!, path.basename(webpRes.body.report.photoUrl)),
    );
    expect(savedWebp.toString('ascii')).not.toContain('GPSSECRET123');
  });

  it('rejects fake image files masquerading with .jpg extension and files > 5 MB', async () => {
    const asha = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const ward = await prisma.ward.findFirst();

    const fakeImg = await asha.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', asha.csrf)
      .field('wardId', String(ward!.id))
      .field('type', 'blocked_drain')
      .field('severity', '1')
      .field('description', 'Uploading fake HTML disguised as JPEG')
      .field('lat', String(TEST_POINT.lat))
      .field('lng', String(TEST_POINT.lng))
      .attach('photo', Buffer.from('<script>alert(1)</script>'), {
        filename: 'evil.jpg',
        contentType: 'image/jpeg',
      });
    expect(fakeImg.status).toBe(400);

    const tooBig = Buffer.alloc(5 * 1024 * 1024 + 100, 0xff);
    tooBig[0] = 0xff;
    tooBig[1] = 0xd8;
    tooBig[2] = 0xff;
    const oversizeRes = await asha.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', asha.csrf)
      .field('wardId', String(ward!.id))
      .field('type', 'blocked_drain')
      .field('severity', '1')
      .field('description', 'Uploading file larger than 5 MB')
      .field('lat', String(TEST_POINT.lat))
      .field('lng', String(TEST_POINT.lng))
      .attach('photo', tooBig, { filename: 'huge.jpg', contentType: 'image/jpeg' });
    expect(oversizeRes.status).toBe(400);
  });

  it('isolates citizen reports so reading another citizen report returns 404', async () => {
    const asha = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const ravi = await loginAgent(app, 'ravi.kumar@civicpulse.in', 'Citizen@123');
    const ward = await prisma.ward.findFirst();

    const created = await asha.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', asha.csrf)
      .send({
        wardId: ward!.id,
        type: 'fallen_tree',
        severity: 2,
        description: 'Asha private report ownership verification test.',
        ...TEST_POINT,
      });
    expect(created.status).toBe(201);
    const reportId = created.body.report.id;

    // Asha can read her own report with timeline
    const own = await asha.agent.get(`/api/v1/me/reports/${reportId}`);
    expect(own.status).toBe(200);
    expect(own.body.report.statusHistory.length).toBeGreaterThanOrEqual(1);

    // Ravi cannot read Asha's report -> must return 404
    const other = await ravi.agent.get(`/api/v1/me/reports/${reportId}`);
    expect(other.status).toBe(404);

    // Ravi's list must not contain Asha's report
    const raviList = await ravi.agent.get('/api/v1/me/reports?limit=100');
    expect(raviList.status).toBe(200);
    expect(raviList.body.items.some((r: { id: number }) => r.id === reportId)).toBe(false);
  });

  it('serves /me/dashboard, /me/ward, /wards, /wards/:id, and /alerts?ward_id=', async () => {
    const asha = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');

    const wards = await asha.agent.get('/api/v1/wards');
    expect(wards.status).toBe(200);
    expect(wards.body.items).toHaveLength(60);

    const targetWard = wards.body.items[0];
    const wardDetail = await asha.agent.get(`/api/v1/wards/${targetWard.id}`);
    expect(wardDetail.status).toBe(200);
    expect(wardDetail.body.ward.name).toBe(targetWard.name);

    const dash = await asha.agent.get('/api/v1/me/dashboard');
    expect(dash.status).toBe(200);
    expect(dash.body.ward).toBeTruthy();
    expect(dash.body.ward).toHaveProperty('wardNo');
    expect(dash.body.risk).toBeTruthy();
    expect(dash.body.reportCounts).toHaveProperty('open');

    const alerts = await asha.agent.get(`/api/v1/alerts?ward_id=${targetWard.id}`);
    expect(alerts.status).toBe(200);
    expect(
      alerts.body.items.every(
        (a: { wardId: number | null }) => a.wardId === targetWard.id || a.wardId === null,
      ),
    ).toBe(true);

    const secondWard = wards.body.items[1];
    const switchWard = await asha.agent
      .patch('/api/v1/me/ward')
      .set('X-CSRF-Token', asha.csrf)
      .send({ wardId: secondWard.id });
    expect(switchWard.status).toBe(200);
    expect(switchWard.body.wardId).toBe(secondWard.id);
  });

  it('paginates and filters admin reports and enforces RBAC against citizens', async () => {
    const asha = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const citBlocked = await asha.agent.get('/api/v1/admin/reports');
    expect(citBlocked.status).toBe(403);

    const adm = await loginAgent(app, 'admin@civicpulse.in', 'Admin@1234');
    const page1 = await adm.agent.get('/api/v1/admin/reports?page=1&limit=5&sort=severity:desc');
    expect(page1.status).toBe(200);
    expect(page1.body.items.length).toBeLessThanOrEqual(5);
    expect(page1.body.pagination.page).toBe(1);
    expect(page1.body.pagination.total).toBeGreaterThan(5);

    const filtered = await adm.agent.get('/api/v1/admin/reports?status=open&type=blocked_drain');
    expect(filtered.status).toBe(200);
    expect(
      filtered.body.items.every(
        (r: { status: string; type: string }) => r.status === 'open' && r.type === 'blocked_drain',
      ),
    ).toBe(true);
  });

  it('lets admin update report status/assignee/note and creates history, audit log, and citizen notification', async () => {
    const ravi = await loginAgent(app, 'ravi.kumar@civicpulse.in', 'Citizen@123');
    const adm = await loginAgent(app, 'admin@civicpulse.in', 'Admin@1234');
    const ward = await prisma.ward.findFirst();

    const created = await ravi.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', ravi.csrf)
      .send({
        wardId: ward!.id,
        type: 'blocked_drain',
        severity: 3,
        description: 'Drain overflowing near Ullal junction',
        ...TEST_POINT,
      });
    const reportId = created.body.report.id;

    const updated = await adm.agent
      .patch(`/api/v1/admin/reports/${reportId}`)
      .set('X-CSRF-Token', adm.csrf)
      .send({
        status: 'resolved',
        assignedTo: 'Drainage Rapid Team',
        note: 'Cleared silt and flushed culvert',
      });

    expect(updated.status).toBe(200);
    expect(updated.body.report.status).toBe('resolved');
    expect(updated.body.report.assignedTo).toBe('Drainage Rapid Team');
    expect(updated.body.report.resolvedAt).toBeTruthy();
    expect(updated.body.report.statusHistory).toHaveLength(2);
    expect(updated.body.report.statusHistory[1].note).toBe('Cleared silt and flushed culvert');

    // Citizen receives notification and can mark it read
    const notifs = await ravi.agent.get('/api/v1/notifications?unreadOnly=true');
    expect(notifs.status).toBe(200);
    const match = notifs.body.items.find((n: { title: string }) => n.title.includes(`#${reportId}`));
    expect(match).toBeTruthy();

    // Another citizen cannot mark Ravi's notification read
    const asha = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const hijack = await asha.agent
      .patch(`/api/v1/notifications/${match.id}`)
      .set('X-CSRF-Token', asha.csrf)
      .send({ read: true });
    expect(hijack.status).toBe(404);

    // Ravi marks his notification read
    const markRead = await ravi.agent
      .patch(`/api/v1/notifications/${match.id}`)
      .set('X-CSRF-Token', ravi.csrf)
      .send({ read: true });
    expect(markRead.status).toBe(200);
    expect(markRead.body.notification.readAt).toBeTruthy();
  });

  it('supports admin bulk status updates with history & notifications', async () => {
    const meena = await loginAgent(app, 'meena.shetty@civicpulse.in', 'Citizen@123');
    const adm = await loginAgent(app, 'admin@civicpulse.in', 'Admin@1234');
    const ward = await prisma.ward.findFirst();

    const r1 = await meena.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', meena.csrf)
      .send({ wardId: ward!.id, type: 'overflowing_bin', severity: 1, description: 'Bulk test item one.', ...TEST_POINT });
    const r2 = await meena.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', meena.csrf)
      .send({ wardId: ward!.id, type: 'overflowing_bin', severity: 2, description: 'Bulk test item two.', ...TEST_POINT });

    const bulk = await adm.agent
      .patch('/api/v1/admin/reports/bulk')
      .set('X-CSRF-Token', adm.csrf)
      .send({
        ids: [r1.body.report.id, r2.body.report.id],
        status: 'in_progress',
        assignedTo: 'MCC Ward Squad A',
        note: 'Dispatched morning truck',
      });

    expect(bulk.status).toBe(200);
    expect(bulk.body.updatedCount).toBe(2);

    const detail = await meena.agent.get(`/api/v1/me/reports/${r1.body.report.id}`);
    expect(detail.body.report.status).toBe('in_progress');
    expect(detail.body.report.statusHistory).toHaveLength(2);
  });

  it('filters citizen own reports by status and paginates results', async () => {
    const meena = await loginAgent(app, 'meena.shetty@civicpulse.in', 'Citizen@123');
    const res = await meena.agent.get('/api/v1/me/reports?status=in_progress&page=1&limit=1');
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].status).toBe('in_progress');
    expect(res.body.pagination.total).toBeGreaterThanOrEqual(2);
  });

  it('rate-limits report creation to 10 reports per hour per user', async () => {
    const ward = await prisma.ward.findFirst();
    const reg = await request(app).post('/api/v1/auth/register').send({
      name: 'Rate Limit Citizen',
      email: 'ratelimit@civicpulse.in',
      password: 'ValidUser123',
      wardId: ward!.id,
    });
    expect(reg.status).toBe(201);

    const user = await loginAgent(app, 'ratelimit@civicpulse.in', 'ValidUser123');

    for (let i = 1; i <= 10; i++) {
      const ok = await user.agent
        .post('/api/v1/reports')
        .set('X-CSRF-Token', user.csrf)
        .send({
          wardId: ward!.id,
          type: 'overflowing_bin',
          severity: 1,
          description: `Rate limit test report #${i}`,
          ...TEST_POINT,
        });
      expect(ok.status).toBe(201);
    }

    const eleventh = await user.agent
      .post('/api/v1/reports')
      .set('X-CSRF-Token', user.csrf)
      .send({
        wardId: ward!.id,
        type: 'overflowing_bin',
        severity: 1,
        description: 'Rate limit test report #11 should fail',
        ...TEST_POINT,
      });
    expect(eleventh.status).toBe(429);
  });
});
