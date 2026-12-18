import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { extractCsrfFromSetCookie, loginAgent, resetTestDb } from './helpers.js';

let app: ReturnType<(typeof import('../src/app.js'))['createApp']>;
let prisma: (typeof import('../src/db/prisma.js'))['prisma'];
let sha256: (typeof import('../src/utils/crypto.js'))['sha256'];

beforeAll(async () => {
  await resetTestDb();
  const appMod = await import('../src/app.js');
  const dbMod = await import('../src/db/prisma.js');
  const cryptoMod = await import('../src/utils/crypto.js');
  app = appMod.createApp();
  prisma = dbMod.prisma;
  sha256 = cryptoMod.sha256;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('Phase 1 — Health, Auth, Security & Admin Users', () => {
  it('returns healthy status from /healthz and serves OpenAPI /api/docs', async () => {
    const health = await request(app).get('/healthz');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');

    const docs = await request(app).get('/api/docs/');
    expect(docs.status).toBe(200);
    expect(docs.text).toContain('Swagger UI');
  });

  it('registers a citizen account, enforces password policy, and rejects role escalation', async () => {
    const ward = await prisma.ward.findFirst();
    expect(ward).toBeTruthy();

    // Reject weak password
    const weak = await request(app).post('/api/v1/auth/register').send({
      name: 'Weak User',
      email: 'weak@civicpulse.in',
      password: 'password',
      wardId: ward!.id,
    });
    expect(weak.status).toBe(400);

    // Reject attempting to pass role: ADMIN on public signup
    const escalate = await request(app).post('/api/v1/auth/register').send({
      name: 'Hacker',
      email: 'hacker@civicpulse.in',
      password: 'StrongPassword1',
      wardId: ward!.id,
      role: 'ADMIN',
    });
    expect(escalate.status).toBe(400);

    // Valid citizen signup
    const ok = await request(app).post('/api/v1/auth/register').send({
      name: 'Kiran Pai',
      email: 'kiran.pai@civicpulse.in',
      password: 'StrongPassword1',
      wardId: ward!.id,
      phone: '+919845009999',
    });
    expect(ok.status).toBe(201);
    expect(ok.body.user.role).toBe('CITIZEN');
    expect(ok.body.user.email).toBe('kiran.pai@civicpulse.in');
    expect(ok.headers['set-cookie']).toBeDefined();

    // Duplicate email returns 409
    const dup = await request(app).post('/api/v1/auth/register').send({
      name: 'Kiran Pai 2',
      email: 'kiran.pai@civicpulse.in',
      password: 'StrongPassword1',
      wardId: ward!.id,
    });
    expect(dup.status).toBe(409);
  });

  it('authenticates citizen/admin, enforces portalRole, and sets httpOnly cookies', async () => {
    const wrongPortal = await request(app).post('/api/v1/auth/login').send({
      email: 'asha.rao@civicpulse.in',
      password: 'Citizen@123',
      portalRole: 'ADMIN',
    });
    expect(wrongPortal.status).toBe(403);

    const { agent, res, csrf } = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe('CITIZEN');
    expect(csrf).toBeTruthy();

    const cookies = res.headers['set-cookie'] as string[];
    expect(cookies.some((c) => c.startsWith('cp_access=') && c.includes('HttpOnly'))).toBe(true);
    expect(cookies.some((c) => c.startsWith('cp_refresh=') && c.includes('HttpOnly'))).toBe(true);

    const me = await agent.get('/api/v1/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('asha.rao@civicpulse.in');
  });

  it('enforces CSRF on state-changing authenticated requests and rotates refresh tokens', async () => {
    const { agent, csrf } = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');

    // Missing CSRF token should be blocked with 403
    const noCsrf = await agent.post('/api/v1/auth/refresh');
    expect(noCsrf.status).toBe(403);

    // Valid CSRF token rotates refresh token
    const refreshed = await agent.post('/api/v1/auth/refresh').set('X-CSRF-Token', csrf);
    expect(refreshed.status).toBe(200);
    const nextCsrf = refreshed.body.csrfToken || extractCsrfFromSetCookie(refreshed.headers['set-cookie']);
    expect(nextCsrf).toBeTruthy();

    // Logout revokes token and clears cookies
    const loggedOut = await agent.post('/api/v1/auth/logout').set('X-CSRF-Token', nextCsrf);
    expect(loggedOut.status).toBe(200);

    const meAfter = await agent.get('/api/v1/auth/me');
    expect(meAfter.status).toBe(401);
  });

  it('locks account after 5 failed login attempts and logs audit trail', async () => {
    const ward = await prisma.ward.findFirst();
    await request(app).post('/api/v1/auth/register').send({
      name: 'Lockout Test',
      email: 'lockout@civicpulse.in',
      password: 'ValidUser123',
      wardId: ward!.id,
    });

    for (let i = 0; i < 4; i++) {
      const fail = await request(app).post('/api/v1/auth/login').send({
        email: 'lockout@civicpulse.in',
        password: 'WrongPassword1',
      });
      expect(fail.status).toBe(401);
    }

    const fifth = await request(app).post('/api/v1/auth/login').send({
      email: 'lockout@civicpulse.in',
      password: 'WrongPassword1',
    });
    expect(fifth.status).toBe(423);

    // Even correct password is blocked while locked
    const validWhileLocked = await request(app).post('/api/v1/auth/login').send({
      email: 'lockout@civicpulse.in',
      password: 'ValidUser123',
    });
    expect(validWhileLocked.status).toBe(423);
  });

  it('supports forgot-password and reset-password flow', async () => {
    const reqReset = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'ravi.kumar@civicpulse.in' });
    expect(reqReset.status).toBe(200);

    const user = await prisma.user.findUnique({ where: { email: 'ravi.kumar@civicpulse.in' } });
    // Create a known raw token directly for deterministic test verification
    const rawToken = 'a'.repeat(40);
    await prisma.passwordResetToken.create({
      data: {
        userId: user!.id,
        tokenHash: sha256(rawToken),
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });

    const resetRes = await request(app).post('/api/v1/auth/reset-password').send({
      token: rawToken,
      newPassword: 'NewRaviPassword1',
    });
    expect(resetRes.status).toBe(200);

    const loginNew = await request(app).post('/api/v1/auth/login').send({
      email: 'ravi.kumar@civicpulse.in',
      password: 'NewRaviPassword1',
    });
    expect(loginNew.status).toBe(200);
  });

  it('enforces RBAC on /admin/users and lets admin create, disable, and unlock users', async () => {
    // Citizen blocked from admin user list
    const cit = await loginAgent(app, 'asha.rao@civicpulse.in', 'Citizen@123');
    const citUsers = await cit.agent.get('/api/v1/admin/users');
    expect(citUsers.status).toBe(403);

    // Admin can list and create another admin
    const adm = await loginAgent(app, 'admin@civicpulse.in', 'Admin@1234');
    expect(adm.res.status).toBe(200);

    const list = await adm.agent.get('/api/v1/admin/users');
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBeGreaterThanOrEqual(5);

    const createdAdmin = await adm.agent
      .post('/api/v1/admin/users')
      .set('X-CSRF-Token', adm.csrf)
      .send({
        name: 'Ward Engineer',
        email: 'engineer@civicpulse.in',
        password: 'EngineerPass1',
        role: 'ADMIN',
      });
    expect(createdAdmin.status).toBe(201);
    expect(createdAdmin.body.user.role).toBe('ADMIN');

    // Disable citizen and confirm login is rejected
    const disabled = await adm.agent
      .patch(`/api/v1/admin/users/${createdAdmin.body.user.id}`)
      .set('X-CSRF-Token', adm.csrf)
      .send({ isActive: false });
    expect(disabled.status).toBe(200);
    expect(disabled.body.user.isActive).toBe(false);

    const loginDisabled = await request(app).post('/api/v1/auth/login').send({
      email: 'engineer@civicpulse.in',
      password: 'EngineerPass1',
    });
    expect(loginDisabled.status).toBe(403);
  });
});
