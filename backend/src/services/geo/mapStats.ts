import { REPORT_STATUSES, REPORT_TYPES } from '../../modules/reports/reports.schemas.js';
import { prisma } from '../../db/prisma.js';
import { listOfficialWards } from './mccWards.js';

type TypeCounts = Record<(typeof REPORT_TYPES)[number], number>;

function emptyCounts() {
  const byType = Object.fromEntries(REPORT_TYPES.map((type) => [type, 0])) as TypeCounts;
  return {
    total: 0,
    open: 0,
    inProgress: 0,
    resolved: 0,
    maxSeverity: 0,
    byType,
  };
}

/** Aggregated, non-personal complaint counts for public/citizen ward maps. */
export async function getPublicWardMapStats() {
  const official = listOfficialWards();
  const wards = await prisma.ward.findMany({
    where: { isOfficial: true },
    select: { id: true, kgisWardNo: true, name: true, officialName: true },
  });
  const dbByWardNo = new Map(
    wards.filter((w) => w.kgisWardNo !== null).map((w) => [w.kgisWardNo as number, w]),
  );

  const grouped = await prisma.report.groupBy({
    by: ['wardId', 'type', 'status', 'severity'],
    _count: { _all: true },
  });

  const items = official.map((ward) => ({
    wardNo: ward.wardNo,
    wardName: ward.wardName,
    wardId: dbByWardNo.get(ward.wardNo)?.id ?? null,
    counts: emptyCounts(),
  }));
  const byWardId = new Map(items.filter((i) => i.wardId !== null).map((i) => [i.wardId as number, i]));
  const totals = emptyCounts();

  for (const row of grouped) {
    const item = byWardId.get(row.wardId);
    const count = row._count._all;
    for (const target of item ? [item.counts, totals] : [totals]) {
      target.total += count;
      target.maxSeverity = Math.max(target.maxSeverity, row.severity);
      if (row.type in target.byType) {
        target.byType[row.type as keyof TypeCounts] += count;
      }
      if (row.status === 'open') target.open += count;
      if (row.status === 'in_progress') target.inProgress += count;
      if (row.status === 'resolved') target.resolved += count;
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    statuses: REPORT_STATUSES,
    types: REPORT_TYPES,
    totals,
    items,
  };
}
