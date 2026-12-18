import 'dotenv/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { listOfficialWards } from '../src/services/geo/mccWards.js';
import { hashPassword, PASSWORD_POLICY_REGEX } from '../src/utils/crypto.js';

const prisma = new PrismaClient();
const LEGACY_ADMIN_EMAIL = 'admin@civicpulse.in';
const configuredAdminEmail =
  process.env.ADMIN_EMAIL?.trim().toLowerCase() ||
  process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase() ||
  undefined;
const configuredAdminPassword = process.env.ADMIN_PASSWORD || process.env.SEED_ADMIN_PASSWORD || undefined;

const MANGALURU_WARDS = [
  { name: 'Bunder (Harbour)', elevationM: 1.5, lat: 12.8617, lng: 74.8358, population: 28400 },
  { name: 'Panambur', elevationM: 2.2, lat: 12.9488, lng: 74.8056, population: 31200 },
  { name: 'Ullal (Riverside)', elevationM: 2.5, lat: 12.8159, lng: 74.8559, population: 44800 },
  { name: 'Kavoor (Lakeview)', elevationM: 4.0, lat: 12.9277, lng: 74.8482, population: 39100 },
  { name: 'Hampankatta (Old Market)', elevationM: 5.5, lat: 12.8705, lng: 74.8427, population: 35600 },
  { name: 'Surathkal', elevationM: 7.0, lat: 13.0018, lng: 74.7966, population: 48900 },
  { name: 'Bejai', elevationM: 11.0, lat: 12.8878, lng: 74.8442, population: 42300 },
  { name: 'Kadri (Hill Crest)', elevationM: 22.0, lat: 12.8834, lng: 74.8568, population: 46500 },
];

// Preserve the original demo ward rows (and every user/report that references
// them) while attaching them to the matching verified KGIS ward where possible.
// Ullal (Riverside) is deliberately left non-official: it is outside the MCC
// boundary dataset and must not be presented as an MCC ward.
const LEGACY_TO_KGIS_WARD_NO: Record<string, number> = {
  'Bunder (Harbour)': 44,
  Panambur: 11,
  'Kavoor (Lakeview)': 18,
  'Hampankatta (Old Market)': 41,
  Surathkal: 2,
  Bejai: 31,
  'Kadri (Hill Crest)': 33,
};

const REPORT_TYPES = [
  'overflowing_bin',
  'illegal_dumping',
  'blocked_drain',
  'waterlogging',
  'fallen_tree',
] as const;

const DESCRIPTIONS: Record<(typeof REPORT_TYPES)[number], string[]> = {
  overflowing_bin: [
    'Community waste bin overflowing onto footpath near bus stop.',
    'Wet waste bin uncollected for two days near market lane.',
  ],
  illegal_dumping: [
    'Construction debris dumped alongside storm drain channel.',
    'Mixed plastic sacks dumped near empty corner plot.',
  ],
  blocked_drain: [
    'Stormwater grate clogged with silt and plastic bottles.',
    'Roadside culvert blocked near junction, backing up runoff.',
  ],
  waterlogging: [
    'Ankle-deep waterlogging across main carriageway after showers.',
    'Low-lying crossroad submerged near school entrance.',
  ],
  fallen_tree: [
    'Large rain-soaked branch obstructing one lane of traffic.',
    'Uprooted roadside tree leaning close to overhead lines.',
  ],
};

async function reconcileOfficialWards() {
  if (process.env.SEED_OFFICIAL_WARDS === 'false') return;

  const officialWards = listOfficialWards();
  const existingWards = await prisma.ward.findMany();
  const byName = new Map(existingWards.map((w) => [w.name, w]));

  for (const [legacyName, wardNo] of Object.entries(LEGACY_TO_KGIS_WARD_NO)) {
    const legacyWard = byName.get(legacyName);
    const official = officialWards.find((w) => w.wardNo === wardNo);
    if (!legacyWard || !official) continue;
    await prisma.ward.update({
      where: { id: legacyWard.id },
      data: {
        kgisWardNo: official.wardNo,
        kgisWardCode: official.kgisWardCode,
        officialName: official.wardName,
        boundarySource: official.source,
        isOfficial: true,
      },
    });
  }

  for (const official of officialWards) {
    const alreadyPresent = await prisma.ward.findUnique({
      where: { kgisWardNo: official.wardNo },
    });
    if (alreadyPresent) continue;
    await prisma.ward.create({
      data: {
        name: official.wardName,
        elevationM: 5,
        lat: official.centroid.lat,
        lng: official.centroid.lng,
        population: 25000,
        kgisWardNo: official.wardNo,
        kgisWardCode: official.kgisWardCode,
        officialName: official.wardName,
        boundarySource: official.source,
        isOfficial: true,
      },
    });
  }

  const officialCount = await prisma.ward.count({ where: { isOfficial: true } });
  console.log(`Verified KGIS ward boundaries reconciled: ${officialCount} MCC wards.`);
}

async function seedProductionAdminOnly() {
  const existingAdmin = await prisma.user.findFirst({
    where: { role: 'ADMIN' },
    select: { id: true },
  });
  if (existingAdmin) {
    console.log('Production admin already exists; skipping admin creation.');
    return;
  }

  if (!configuredAdminEmail || !configuredAdminPassword) {
    throw new Error(
      'Production seed requires ADMIN_EMAIL and ADMIN_PASSWORD (or SEED_ADMIN_EMAIL/SEED_ADMIN_PASSWORD). Do not use demo passwords.',
    );
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(configuredAdminEmail)) {
    throw new Error('ADMIN_EMAIL/SEED_ADMIN_EMAIL is not a valid email address');
  }
  if (!PASSWORD_POLICY_REGEX.test(configuredAdminPassword)) {
    throw new Error('ADMIN_PASSWORD/SEED_ADMIN_PASSWORD does not satisfy the application password policy');
  }

  const existingByEmail = await prisma.user.findUnique({ where: { email: configuredAdminEmail } });
  if (existingByEmail) {
    throw new Error('ADMIN_EMAIL is already used by another account');
  }

  const passwordHash = await hashPassword(configuredAdminPassword);
  const ward = await prisma.ward.findFirst({ where: { isOfficial: true }, orderBy: { kgisWardNo: 'asc' } })
    ?? await prisma.ward.findFirst({ orderBy: { id: 'asc' } });

  await prisma.user.create({
    data: {
      name: 'Mangaluru City Admin',
      email: configuredAdminEmail,
      passwordHash,
      role: 'ADMIN',
      wardId: ward?.id ?? null,
    },
  });
  console.log('Production admin account created (credentials redacted).');
}

async function main() {
  const isProd = process.env.NODE_ENV === 'production';
  const seedDemo =
    process.env.SEED_DEMO_DATA === 'true' ||
    (!isProd && process.env.SEED_DEMO_DATA !== 'false');

  if (!seedDemo) {
    await reconcileOfficialWards();
    if (isProd) {
      await seedProductionAdminOnly();
    } else {
      console.log('Production admin seed skipped (NODE_ENV is not production).');
    }
    console.log('Demo seed skipped (SEED_DEMO_DATA is not true).');
    return;
  }

  if (isProd && process.env.ALLOW_DEFAULT_DEMO_PASSWORDS !== 'true') {
    throw new Error(
      'Refusing to seed demo data in production. Set SEED_DEMO_DATA=false and provide ADMIN_EMAIL/ADMIN_PASSWORD for the production admin.',
    );
  }

  const existingWards = await prisma.ward.count();
  if (existingWards > 0) {
    await reconcileOfficialWards();
    console.log('Database already seeded; skipping duplicate demo data.');
    return;
  }

  console.log('Seeding Mangaluru wards...');
  const wards = [];
  for (const w of MANGALURU_WARDS) {
    wards.push(await prisma.ward.create({ data: w }));
  }
  await reconcileOfficialWards();

  const adminPassword = configuredAdminPassword || 'Admin@1234';
  const citizenPassword = process.env.SEED_CITIZEN_PASSWORD || 'Citizen@123';

  if (
    isProd &&
    (adminPassword === 'Admin@1234' || citizenPassword === 'Citizen@123') &&
    process.env.ALLOW_DEFAULT_DEMO_PASSWORDS !== 'true'
  ) {
    throw new Error(
      'Refusing to seed default demo passwords in production. Set SEED_ADMIN_PASSWORD and SEED_CITIZEN_PASSWORD, or explicitly set ALLOW_DEFAULT_DEMO_PASSWORDS=true for a local demo.',
    );
  }

  const adminHash = await hashPassword(adminPassword);
  const citizenHash = await hashPassword(citizenPassword);

  const admin = await prisma.user.create({
    data: {
      name: 'Mangaluru City Admin',
      email: configuredAdminEmail || LEGACY_ADMIN_EMAIL,
      passwordHash: adminHash,
      role: 'ADMIN',
      wardId: wards[4].id,
      phone: '+918242220001',
    },
  });

  const citizens = await Promise.all([
    prisma.user.create({
      data: {
        name: 'Asha Rao',
        email: 'asha.rao@civicpulse.in',
        passwordHash: citizenHash,
        role: 'CITIZEN',
        wardId: wards[0].id, // Bunder
        phone: '+919845001101',
      },
    }),
    prisma.user.create({
      data: {
        name: 'Ravi Kumar',
        email: 'ravi.kumar@civicpulse.in',
        passwordHash: citizenHash,
        role: 'CITIZEN',
        wardId: wards[2].id, // Ullal
        phone: '+919845001102',
      },
    }),
    prisma.user.create({
      data: {
        name: 'Meena Shetty',
        email: 'meena.shetty@civicpulse.in',
        passwordHash: citizenHash,
        role: 'CITIZEN',
        wardId: wards[4].id, // Hampankatta
        phone: '+919845001103',
      },
    }),
    prisma.user.create({
      data: {
        name: 'Imran Khan',
        email: 'imran.khan@civicpulse.in',
        passwordHash: citizenHash,
        role: 'CITIZEN',
        wardId: wards[6].id, // Bejai
        phone: '+919845001104',
      },
    }),
  ]);

  // Deterministic PRNG for realistic 7-day sample history
  let seed = 42;
  const rand = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };

  const now = Date.now();
  const DAY = 86_400_000;
  const teams = ['MCC Ward Squad A', 'MCC Ward Squad B', 'Drainage Rapid Team', 'Tree & Road Unit'];

  for (let d = 6; d >= 0; d--) {
    const count = 4 + Math.floor(rand() * 4);
    for (let k = 0; k < count; k++) {
      const createdAt = new Date(now - d * DAY - rand() * DAY * (d === 0 ? 0.45 : 0.85));
      const ward = wards[Math.floor(rand() * wards.length)];
      const reporter = citizens[Math.floor(rand() * citizens.length)];
      const type = REPORT_TYPES[Math.floor(rand() * REPORT_TYPES.length)];
      const descList = DESCRIPTIONS[type];
      const description = descList[Math.floor(rand() * descList.length)];
      const severity = 1 + Math.floor(rand() * 3);

      const status =
        d > 1
          ? rand() < 0.78
            ? 'resolved'
            : 'in_progress'
          : rand() < 0.25
            ? 'resolved'
            : rand() < 0.55
              ? 'in_progress'
              : 'open';

      const resolvedAt =
        status === 'resolved'
          ? new Date(Math.min(now - 60_000, createdAt.getTime() + (2 + rand() * 26) * 3_600_000))
          : null;

      const report = await prisma.report.create({
        data: {
          userId: reporter.id,
          wardId: ward.id,
          type,
          severity,
          description,
          lat: Number((ward.lat + (rand() - 0.5) * 0.01).toFixed(5)),
          lng: Number((ward.lng + (rand() - 0.5) * 0.01).toFixed(5)),
          status,
          assignedTo: status === 'open' ? null : teams[Math.floor(rand() * teams.length)],
          createdAt,
          resolvedAt,
        },
      });

      await prisma.reportStatusHistory.create({
        data: {
          reportId: report.id,
          oldStatus: null,
          newStatus: 'open',
          changedBy: reporter.id,
          note: 'Report submitted by citizen',
          createdAt,
        },
      });

      await prisma.auditLog.create({
        data: {
          userId: reporter.id,
          role: 'CITIZEN',
          action: 'REPORT_CREATED',
          entity: 'report',
          entityId: String(report.id),
          metadataJson: { ward: ward.name, type, severity } as Prisma.InputJsonValue,
          createdAt,
        },
      });

      if (status === 'in_progress' || status === 'resolved') {
        const inProgAt = new Date(Math.min(now - 120_000, createdAt.getTime() + 3_600_000));
        await prisma.reportStatusHistory.create({
          data: {
            reportId: report.id,
            oldStatus: 'open',
            newStatus: 'in_progress',
            changedBy: admin.id,
            note: 'Assigned field inspection crew',
            createdAt: inProgAt,
          },
        });
      }

      if (status === 'resolved' && resolvedAt) {
        await prisma.reportStatusHistory.create({
          data: {
            reportId: report.id,
            oldStatus: 'in_progress',
            newStatus: 'resolved',
            changedBy: admin.id,
            note: 'Site cleared and verified by ward engineer',
            createdAt: resolvedAt,
          },
        });

        await prisma.auditLog.create({
          data: {
            userId: admin.id,
            role: 'ADMIN',
            action: 'REPORT_STATUS_UPDATED',
            entity: 'report',
            entityId: String(report.id),
            metadataJson: { oldStatus: 'in_progress', newStatus: 'resolved' } as Prisma.InputJsonValue,
            createdAt: resolvedAt,
          },
        });
      }
    }
  }

  // Seed alerts
  const alert1Time = new Date(now - 1.5 * DAY);
  await prisma.alert.create({
    data: {
      wardId: wards[0].id, // Bunder (Harbour)
      level: 'high',
      message: 'High tide + monsoon squall expected tonight near Bunder harbour. Keep low-lying lanes clear.',
      source: 'manual',
      createdBy: admin.id,
      createdAt: alert1Time,
      expiresAt: new Date(now + 2 * DAY),
    },
  });

  await prisma.alert.create({
    data: {
      wardId: null, // All wards
      level: 'moderate',
      message: 'Mangaluru City Corporation pre-monsoon drain desilting underway across all wards.',
      source: 'manual',
      createdBy: admin.id,
      createdAt: new Date(now - 4 * DAY),
      expiresAt: new Date(now + 5 * DAY),
    },
  });

  // Seed initial weather readings & risk scores so dashboard works immediately offline
  for (const w of wards) {
    const rain24h = Number((28 + rand() * 48).toFixed(1));
    const rainNext1h = Number((2 + rand() * 12).toFixed(1));
    const hourly = Array.from({ length: 48 }, (_, h) => ({
      time: new Date(now + h * 3_600_000).toISOString(),
      precipitationMm: Number(Math.max(0, (rainNext1h * (0.6 + Math.sin(h / 4) * 0.5))).toFixed(1)),
    }));

    await prisma.weatherReading.create({
      data: {
        wardId: w.id,
        rainMm24h: rain24h,
        rainMmNext1h: rainNext1h,
        forecastJson: hourly as Prisma.InputJsonValue,
      },
    });

    const openDrainCount = await prisma.report.count({
      where: {
        wardId: w.id,
        status: { not: 'resolved' },
        type: { in: ['blocked_drain', 'waterlogging'] },
      },
    });

    const elevFactor = Math.max(0, Math.round((15 - Math.min(15, w.elevationM)) * 1.4));
    const rainFactor = Math.min(40, Math.round(rain24h * 0.45 + rainNext1h * 1.2));
    const drainFactor = Math.min(30, openDrainCount * 10);
    const score = Math.min(100, elevFactor + rainFactor + drainFactor);
    const level = score < 35 ? 'low' : score < 60 ? 'moderate' : score < 80 ? 'high' : 'severe';

    await prisma.riskScore.create({
      data: {
        wardId: w.id,
        score,
        level,
        factorsJson: {
          rainIntensity1hMm: rainNext1h,
          rain24hMm: rain24h,
          elevationM: w.elevationM,
          openDrainReports: openDrainCount,
          contributions: {
            rainfall: rainFactor,
            elevation: elevFactor,
            drainageBacklog: drainFactor,
            floodHistory: 0,
          },
          summary: [
            `${rain24h} mm 24h rain & ${rainNext1h} mm/h next-hour forecast (+${rainFactor} pts)`,
            `Elevation ${w.elevationM} m (+${elevFactor} pts)`,
            `${openDrainCount} unresolved drain/waterlogging reports (+${drainFactor} pts)`,
          ],
        } as Prisma.InputJsonValue,
      },
    });
  }

  await prisma.notification.create({
    data: {
      userId: citizens[0].id,
      type: 'alert',
      title: 'High Flood Advisory — Bunder (Harbour)',
      body: 'High tide + monsoon squall expected tonight near Bunder harbour. Keep low-lying lanes clear.',
    },
  });

  // Credentials are supplied through environment configuration; never log them.
  console.log('Seed complete. Demo users are ready; credentials are supplied via environment configuration.');
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
