import { Prisma } from '@prisma/client';
import PDFDocument from 'pdfkit';
import { prisma } from '../db/prisma.js';
import { escapeCsvCell } from '../utils/crypto.js';
import { formatIstShortLabel, getIstWeekBounds, toIstDateString } from '../utils/timezone.js';
import { writeAuditLog } from './audit.js';
import { sendEmail } from './mailer.js';

const REPORT_TYPES = [
  'overflowing_bin',
  'illegal_dumping',
  'blocked_drain',
  'waterlogging',
  'fallen_tree',
] as const;

export interface WeeklyReportSummary {
  weekStart: string;
  weekEnd: string;
  timezone: 'Asia/Kolkata';
  totals: {
    newReports: number;
    resolvedReports: number;
    openInWindow: number;
    inProgressInWindow: number;
    resolutionRatePct: number;
    avgFixTimeHours: number;
    alertsSent: number;
    manualAlerts: number;
    aiAutoAlerts: number;
    loggedActions: number;
  };
  daily: Array<{
    date: string;
    label: string;
    newReports: number;
    resolvedReports: number;
  }>;
  byType: Array<{
    type: string;
    label: string;
    count: number;
  }>;
  topWards: Array<{
    wardId: number;
    wardName: string;
    count: number;
  }>;
  peakRisk: {
    wardId: number | null;
    wardName: string;
    score: number;
    level: string;
    computedAt: string | null;
  };
  summaryText: string;
}

export async function generateWeeklyReport(options: {
  refDate?: Date | string;
  triggeredBy?: { userId: number | null; role: string; ip?: string };
  emailAdmins?: boolean;
} = {}) {
  const { weekStart, weekEnd, weekStartStr, weekEndStr } = getIstWeekBounds(options.refDate);

  const [wards, createdReports, resolvedReports, alerts, auditCount, peakRiskRow] =
    await Promise.all([
      prisma.ward.findMany({ orderBy: { id: 'asc' } }),
      prisma.report.findMany({
        where: { createdAt: { gte: weekStart, lte: weekEnd } },
        include: { ward: { select: { id: true, name: true } } },
      }),
      prisma.report.findMany({
        where: { resolvedAt: { gte: weekStart, lte: weekEnd } },
        select: { id: true, createdAt: true, resolvedAt: true },
      }),
      prisma.alert.findMany({
        where: { createdAt: { gte: weekStart, lte: weekEnd } },
        select: { id: true, source: true },
      }),
      prisma.auditLog.count({
        where: { createdAt: { gte: weekStart, lte: weekEnd } },
      }),
      prisma.riskScore.findFirst({
        where: { computedAt: { gte: weekStart, lte: weekEnd } },
        orderBy: [{ score: 'desc' }, { computedAt: 'desc' }],
        include: { ward: { select: { id: true, name: true } } },
      }),
    ]);

  // Fallback to latest risk score if none recorded strictly inside future/empty window
  const effectivePeak =
    peakRiskRow ??
    (await prisma.riskScore.findFirst({
      orderBy: [{ score: 'desc' }, { computedAt: 'desc' }],
      include: { ward: { select: { id: true, name: true } } },
    }));

  const dayMap = new Map<string, { newReports: number; resolvedReports: number }>();
  const dayDates: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(weekStart.getTime() + i * 86_400_000 + 12 * 3_600_000);
    const key = toIstDateString(d);
    dayDates.push(key);
    dayMap.set(key, { newReports: 0, resolvedReports: 0 });
  }

  for (const r of createdReports) {
    const key = toIstDateString(r.createdAt);
    const b = dayMap.get(key);
    if (b) b.newReports += 1;
  }

  let totalFixMs = 0;
  let fixedCount = 0;
  for (const r of resolvedReports) {
    if (r.resolvedAt) {
      const key = toIstDateString(r.resolvedAt);
      const b = dayMap.get(key);
      if (b) b.resolvedReports += 1;
      totalFixMs += Math.max(0, r.resolvedAt.getTime() - r.createdAt.getTime());
      fixedCount += 1;
    }
  }

  const daily = dayDates.map((date) => {
    const counts = dayMap.get(date) ?? { newReports: 0, resolvedReports: 0 };
    return {
      date,
      label: formatIstShortLabel(date),
      newReports: counts.newReports,
      resolvedReports: counts.resolvedReports,
    };
  });

  const typeCounts = new Map<string, number>();
  for (const t of REPORT_TYPES) typeCounts.set(t, 0);
  const wardCounts = new Map<number, { wardId: number; wardName: string; count: number }>();
  for (const w of wards) wardCounts.set(w.id, { wardId: w.id, wardName: w.name, count: 0 });

  let openInWindow = 0;
  let inProgressInWindow = 0;
  let resolvedFromCreated = 0;

  for (const r of createdReports) {
    typeCounts.set(r.type, (typeCounts.get(r.type) ?? 0) + 1);
    const wc = wardCounts.get(r.wardId);
    if (wc) wc.count += 1;
    if (r.status === 'open') openInWindow += 1;
    else if (r.status === 'in_progress') inProgressInWindow += 1;
    else if (r.status === 'resolved') resolvedFromCreated += 1;
  }

  const byType = REPORT_TYPES.map((type) => ({
    type,
    label: type.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()),
    count: typeCounts.get(type) ?? 0,
  }));

  const topWards = [...wardCounts.values()].sort((a, b) => b.count - a.count);

  const newReports = createdReports.length;
  const resolvedTotal = resolvedReports.length;
  const resolutionRatePct = newReports
    ? Math.round((resolvedFromCreated / newReports) * 100)
    : resolvedTotal > 0
      ? 100
      : 0;
  const avgFixTimeHours = fixedCount ? Number((totalFixMs / fixedCount / 3_600_000).toFixed(1)) : 0;
  const manualAlerts = alerts.filter((a) => a.source === 'manual').length;
  const aiAutoAlerts = alerts.filter((a) => a.source === 'ai_auto').length;

  const peakRisk = effectivePeak
    ? {
        wardId: effectivePeak.wardId,
        wardName: effectivePeak.ward.name,
        score: effectivePeak.score,
        level: effectivePeak.level,
        computedAt: effectivePeak.computedAt.toISOString(),
      }
    : {
        wardId: null,
        wardName: 'N/A',
        score: 0,
        level: 'low',
        computedAt: null,
      };

  const busiest = topWards[0];
  const summaryText =
    `CivicPulse Weekly Report (${weekStartStr} to ${weekEndStr}, IST): ` +
    `${newReports} new reports, ${resolvedTotal} resolved (${resolutionRatePct}% weekly resolution rate, ` +
    `avg fix time ${avgFixTimeHours} h). ${alerts.length} alerts sent (${manualAlerts} manual, ${aiAutoAlerts} AI auto). ` +
    `Busiest ward: ${busiest ? `${busiest.wardName} (${busiest.count})` : 'N/A'}. ` +
    `Peak flood risk: ${peakRisk.wardName} (${peakRisk.score}/100, ${peakRisk.level}).`;

  const summary: WeeklyReportSummary = {
    weekStart: weekStartStr,
    weekEnd: weekEndStr,
    timezone: 'Asia/Kolkata',
    totals: {
      newReports,
      resolvedReports: resolvedTotal,
      openInWindow,
      inProgressInWindow,
      resolutionRatePct,
      avgFixTimeHours,
      alertsSent: alerts.length,
      manualAlerts,
      aiAutoAlerts,
      loggedActions: auditCount,
    },
    daily,
    byType,
    topWards,
    peakRisk,
    summaryText,
  };

  const record = await prisma.weeklyReport.create({
    data: {
      weekStart,
      weekEnd,
      summaryJson: summary as unknown as Prisma.InputJsonValue,
    },
  });

  await writeAuditLog({
    userId: options.triggeredBy?.userId ?? null,
    role: options.triggeredBy?.role ?? 'SYSTEM',
    action: 'WEEKLY_REPORT_GENERATED',
    entity: 'weekly_report',
    entityId: record.id,
    metadata: {
      weekStart: weekStartStr,
      weekEnd: weekEndStr,
      newReports,
      resolvedReports: resolvedTotal,
    },
    ip: options.triggeredBy?.ip,
  });

  if (options.emailAdmins) {
    const admins = await prisma.user.findMany({
      where: { role: 'ADMIN', isActive: true },
      select: { email: true },
    });
    if (admins.length > 0) {
      const csv = buildWeeklyReportCsv(summary);
      const pdf = await buildWeeklyReportPdf(summary);
      await sendEmail({
        to: admins.map((a) => a.email),
        subject: `CivicPulse Weekly Report (${weekStartStr} to ${weekEndStr})`,
        text: summaryText,
        attachments: [
          {
            filename: `civicpulse-weekly-${weekStartStr}.csv`,
            content: csv,
            contentType: 'text/csv',
          },
          {
            filename: `civicpulse-weekly-${weekStartStr}.pdf`,
            content: pdf,
            contentType: 'application/pdf',
          },
        ],
      });
    }
  }

  return { record, summary };
}

export function buildWeeklyReportCsv(summary: WeeklyReportSummary): string {
  const lines: string[] = [];
  const row = (cells: unknown[]) => lines.push(cells.map(escapeCsvCell).join(','));

  row(['CivicPulse Weekly Operations & Flood Risk Report']);
  row(['Week Start (IST)', summary.weekStart, 'Week End (IST)', summary.weekEnd]);
  row([]);
  row(['KPI', 'Value']);
  row(['New Reports', summary.totals.newReports]);
  row(['Resolved Reports', summary.totals.resolvedReports]);
  row(['Resolution Rate (%)', summary.totals.resolutionRatePct]);
  row(['Average Fix Time (hours)', summary.totals.avgFixTimeHours]);
  row(['Alerts Sent', summary.totals.alertsSent]);
  row(['Manual Alerts', summary.totals.manualAlerts]);
  row(['AI Auto Alerts', summary.totals.aiAutoAlerts]);
  row(['Logged Actions', summary.totals.loggedActions]);
  row(['Peak Risk Ward', `${summary.peakRisk.wardName} (${summary.peakRisk.score}/100 - ${summary.peakRisk.level})`]);
  row([]);
  row(['Daily Breakdown', 'Label', 'New Reports', 'Resolved Reports']);
  for (const d of summary.daily) {
    row([d.date, d.label, d.newReports, d.resolvedReports]);
  }
  row([]);
  row(['Top Wards', 'Reports']);
  for (const w of summary.topWards) {
    row([w.wardName, w.count]);
  }
  row([]);
  row(['Issue Type', 'Reports']);
  for (const t of summary.byType) {
    row([t.label, t.count]);
  }
  return lines.join('\n');
}

export async function buildWeeklyReportPdf(summary: WeeklyReportSummary): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(20).fillColor('#0b4f56').text('CivicPulse Weekly Report');
    doc
      .fontSize(11)
      .fillColor('#4b5563')
      .text(`Mangaluru Urban Waste & Monsoon Flood Early Warning | ${summary.weekStart} to ${summary.weekEnd} (Asia/Kolkata)`);
    doc.moveDown();

    doc.fontSize(12).fillColor('#111827').text('Executive Summary', { underline: true });
    doc.moveDown(0.4);
    doc.fontSize(10.5).fillColor('#1f2937').text(summary.summaryText);
    doc.moveDown();

    doc.fontSize(12).fillColor('#111827').text('Key Metrics', { underline: true });
    doc.moveDown(0.4);
    const kpis = [
      `New reports: ${summary.totals.newReports}`,
      `Resolved reports: ${summary.totals.resolvedReports}`,
      `Resolution rate: ${summary.totals.resolutionRatePct}%`,
      `Average fix time: ${summary.totals.avgFixTimeHours} hours`,
      `Alerts sent: ${summary.totals.alertsSent} (Manual: ${summary.totals.manualAlerts}, AI Auto: ${summary.totals.aiAutoAlerts})`,
      `Logged audit events: ${summary.totals.loggedActions}`,
      `Peak flood risk: ${summary.peakRisk.wardName} — ${summary.peakRisk.score}/100 (${summary.peakRisk.level})`,
    ];
    for (const k of kpis) {
      doc.fontSize(10.5).text(`• ${k}`);
    }
    doc.moveDown();

    doc.fontSize(12).fillColor('#111827').text('Daily New vs Resolved', { underline: true });
    doc.moveDown(0.4);
    for (const d of summary.daily) {
      doc.fontSize(10).text(`${d.date} (${d.label}): ${d.newReports} new / ${d.resolvedReports} resolved`);
    }
    doc.moveDown();

    doc.fontSize(12).fillColor('#111827').text('Top Wards & Issue Types', { underline: true });
    doc.moveDown(0.4);
    for (const w of summary.topWards.slice(0, 5)) {
      doc.fontSize(10).text(`Ward — ${w.wardName}: ${w.count} reports`);
    }
    doc.moveDown(0.3);
    for (const t of summary.byType) {
      doc.fontSize(10).text(`Type — ${t.label}: ${t.count} reports`);
    }

    doc.end();
  });
}
