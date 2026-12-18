import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../src/utils/crypto.js';

const SEED_TEST_DB = path.resolve(process.cwd(), 'prisma', 'seed-prod-test.db');
const SEED_DB_URL = `file:${SEED_TEST_DB.replace(/\\/g, '/')}`;

function runSeed(extraEnv: Record<string, string>) {
  execSync('npx tsx prisma/seed.ts', {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATABASE_URL: SEED_DB_URL,
      NODE_ENV: 'production',
      SEED_DEMO_DATA: 'false',
      SEED_OFFICIAL_WARDS: 'false',
      ...extraEnv,
    },
    stdio: 'pipe',
  });
}

describe('Production seed admin safety', () => {
  const client = new PrismaClient({ datasources: { db: { url: SEED_DB_URL } } });

  afterAll(async () => {
    await client.$disconnect();
    if (fs.existsSync(SEED_TEST_DB)) {
      fs.rmSync(SEED_TEST_DB, { force: true });
    }
  });

  it('creates an admin only when no admin exists and never overwrites an existing admin password or role', async () => {
    if (fs.existsSync(SEED_TEST_DB)) {
      fs.rmSync(SEED_TEST_DB, { force: true });
    }

    execSync(
      'npx prisma db push --schema=prisma/schema.sqlite.prisma --skip-generate --accept-data-loss',
      {
        cwd: process.cwd(),
        env: { ...process.env, DATABASE_URL: SEED_DB_URL },
        stdio: 'pipe',
      },
    );

    // 1. Fresh DB: creates initial admin
    runSeed({
      ADMIN_EMAIL: 'prod.admin@civicpulse.in',
      ADMIN_PASSWORD: 'InitialAdmin123',
    });

    const created = await client.user.findUnique({ where: { email: 'prod.admin@civicpulse.in' } });
    expect(created).toBeTruthy();
    expect(created!.role).toBe('ADMIN');
    expect(await verifyPassword(created!.passwordHash, 'InitialAdmin123')).toBe(true);

    // 2. Simulate admin changing their own password in production
    const rotatedHash = await hashPassword('RotatedAdmin456');
    await client.user.update({
      where: { id: created!.id },
      data: { passwordHash: rotatedHash },
    });

    // 3. Re-running seed on container restart with different ADMIN_EMAIL / ADMIN_PASSWORD must NOT overwrite
    runSeed({
      ADMIN_EMAIL: 'other.admin@civicpulse.in',
      ADMIN_PASSWORD: 'OverwriteAttempt999',
    });

    const admins = await client.user.findMany({ where: { role: 'ADMIN' } });
    expect(admins).toHaveLength(1);
    expect(admins[0].email).toBe('prod.admin@civicpulse.in');
    expect(await verifyPassword(admins[0].passwordHash, 'RotatedAdmin456')).toBe(true);
    expect(await verifyPassword(admins[0].passwordHash, 'OverwriteAttempt999')).toBe(false);
  });
});
