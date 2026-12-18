import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';

const TEST_DB_PATH = path.resolve(process.cwd(), 'prisma', 'test.db');

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = `file:${TEST_DB_PATH.replace(/\\/g, '/')}`;
process.env.JWT_ACCESS_SECRET = 'test_access_secret_32_characters_minimum_abc';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_32_characters_minimum_xyz';
process.env.CORS_ORIGINS = 'http://localhost:4000';
process.env.COOKIE_SECURE = 'false';
process.env.ENABLE_EMAIL = 'false';
process.env.ENABLE_TWILIO = 'false';
process.env.CRON_ENABLED = 'false';
process.env.UPLOAD_DIR = path.resolve(process.cwd(), 'uploads-test');

export async function resetTestDb() {
  if (fs.existsSync(TEST_DB_PATH)) {
    fs.rmSync(TEST_DB_PATH, { force: true });
  }
  execSync('npx prisma db push --schema=prisma/schema.sqlite.prisma --skip-generate --accept-data-loss', {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: `file:${TEST_DB_PATH.replace(/\\/g, '/')}` },
    stdio: 'pipe',
  });
  execSync('npx tsx prisma/seed.ts', {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: `file:${TEST_DB_PATH.replace(/\\/g, '/')}` },
    stdio: 'pipe',
  });
}

export function extractCsrfFromSetCookie(setCookie: string[] | string | undefined): string {
  const arr = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of arr) {
    const m = c.match(/cp_csrf=([^;]+)/);
    if (m) return decodeURIComponent(m[1]);
  }
  return '';
}

export async function loginAgent(
  app: Parameters<typeof request>[0],
  email: string,
  password: string,
) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ email, password });
  const csrf = res.body?.csrfToken || extractCsrfFromSetCookie(res.headers['set-cookie']);
  return { agent, res, csrf };
}
