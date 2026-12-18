import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { prisma } from '../src/db/prisma.js';
import { escapeCsvCell } from '../src/utils/crypto.js';

function toDayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export async function generateTrainingCsv(): Promise<{ csv: string; rowCount: number }> {
  const [wards, weatherReadings, riskScores, reports] = await Promise.all([
    prisma.ward.findMany({ orderBy: { id: 'asc' } }),
    prisma.weatherReading.findMany({ orderBy: { fetchedAt: 'asc' } }),
    prisma.riskScore.findMany({ orderBy: { computedAt: 'asc' } }),
    prisma.report.findMany({ orderBy: { createdAt: 'asc' } }),
  ]);

  const wardMap = new Map(wards.map((w) => [w.id, w]));

  interface Bucket {
    date: string;
    wardId: number;
    rain24hSum: number;
    weatherCount: number;
    rain1hMax: number;
    riskMax: number;
    riskLevelMax: string;
    reportsTotal: number;
    drainReports: number;
    waterloggingReports: number;
    severitySum: number;
  }

  const buckets = new Map<string, Bucket>();
  const getBucket = (date: string, wardId: number): Bucket => {
    const key = `${date}::${wardId}`;
    let b = buckets.get(key);
    if (!b) {
      b = {
        date,
        wardId,
        rain24hSum: 0,
        weatherCount: 0,
        rain1hMax: 0,
        riskMax: 0,
        riskLevelMax: 'low',
        reportsTotal: 0,
        drainReports: 0,
        waterloggingReports: 0,
        severitySum: 0,
      };
      buckets.set(key, b);
    }
    return b;
  };

  for (const wr of weatherReadings) {
    const b = getBucket(toDayKey(wr.fetchedAt), wr.wardId);
    b.rain24hSum += wr.rainMm24h;
    b.weatherCount += 1;
    b.rain1hMax = Math.max(b.rain1hMax, wr.rainMmNext1h);
  }

  for (const rs of riskScores) {
    const b = getBucket(toDayKey(rs.computedAt), rs.wardId);
    if (rs.score >= b.riskMax) {
      b.riskMax = rs.score;
      b.riskLevelMax = rs.level;
    }
  }

  for (const rep of reports) {
    const b = getBucket(toDayKey(rep.createdAt), rep.wardId);
    b.reportsTotal += 1;
    b.severitySum += rep.severity;
    if (rep.type === 'blocked_drain' || rep.type === 'waterlogging') {
      b.drainReports += 1;
    }
    if (rep.type === 'waterlogging') {
      b.waterloggingReports += 1;
    }
  }

  const headers = [
    'date',
    'ward_id',
    'ward_name',
    'elevation_m',
    'population',
    'rain_mm_24h_avg',
    'rain_mm_next_1h_max',
    'reports_total',
    'drain_waterlogging_reports',
    'avg_severity',
    'risk_score_max',
    'risk_level_max',
    'flood_reported',
  ];

  const rows = [...buckets.values()]
    .sort((a, b) => a.date.localeCompare(b.date) || a.wardId - b.wardId)
    .map((b) => {
      const ward = wardMap.get(b.wardId);
      const rainAvg = b.weatherCount ? (b.rain24hSum / b.weatherCount).toFixed(2) : '0.00';
      const avgSev = b.reportsTotal ? (b.severitySum / b.reportsTotal).toFixed(2) : '0.00';
      const floodReported = b.waterloggingReports > 0 ? 1 : 0;
      return [
        b.date,
        b.wardId,
        ward?.name ?? `Ward ${b.wardId}`,
        ward?.elevationM ?? 0,
        ward?.population ?? 0,
        rainAvg,
        b.rain1hMax.toFixed(2),
        b.reportsTotal,
        b.drainReports,
        avgSev,
        b.riskMax,
        b.riskLevelMax,
        floodReported,
      ]
        .map(escapeCsvCell)
        .join(',');
    });

  return {
    csv: [headers.join(','), ...rows].join('\n'),
    rowCount: rows.length,
  };
}

async function main() {
  const outArg = process.argv.find((a) => a.startsWith('--out='));
  const outPath = path.resolve(
    outArg ? outArg.slice('--out='.length) : path.join('exports', 'training-data.csv'),
  );
  const { csv, rowCount } = await generateTrainingCsv();
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await fs.writeFile(outPath, csv, 'utf8');
  console.log(`Exported ${rowCount} ward-day training rows to ${outPath}`);
}

const isCli = process.argv[1]?.includes('export-training-data');
if (isCli) {
  main()
    .catch((err) => {
      console.error('Training export failed:', err);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
