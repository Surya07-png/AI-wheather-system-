const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Returns YYYY-MM-DD in Asia/Kolkata (UTC+05:30, no DST).
 */
export function toIstDateString(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return shifted.toISOString().slice(0, 10);
}

/**
 * Returns UTC Date bounds [start, end] for a given YYYY-MM-DD in Asia/Kolkata.
 */
export function getIstDayBounds(dateStr?: string): { date: string; start: Date; end: Date } {
  const dayStr = dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : toIstDateString();
  const start = new Date(`${dayStr}T00:00:00.000+05:30`);
  const end = new Date(`${dayStr}T23:59:59.999+05:30`);
  return { date: dayStr, start, end };
}

/**
 * Returns Monday 00:00:00 IST .. Sunday 23:59:59.999 IST bounds for the week containing refDate.
 */
export function getIstWeekBounds(refDate: Date | string = new Date()): {
  weekStart: Date;
  weekEnd: Date;
  weekStartStr: string;
  weekEndStr: string;
} {
  const dateStr =
    typeof refDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(refDate)
      ? refDate
      : toIstDateString(typeof refDate === 'string' ? new Date(refDate) : refDate);

  const noonUtc = new Date(`${dateStr}T12:00:00.000+05:30`);
  const shifted = new Date(noonUtc.getTime() + IST_OFFSET_MS);
  const dow = shifted.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = dow === 0 ? -6 : 1 - dow;

  const mondayShifted = new Date(shifted.getTime() + diffToMonday * 86_400_000);
  const sundayShifted = new Date(mondayShifted.getTime() + 6 * 86_400_000);

  const weekStartStr = mondayShifted.toISOString().slice(0, 10);
  const weekEndStr = sundayShifted.toISOString().slice(0, 10);

  return {
    weekStart: new Date(`${weekStartStr}T00:00:00.000+05:30`),
    weekEnd: new Date(`${weekEndStr}T23:59:59.999+05:30`),
    weekStartStr,
    weekEndStr,
  };
}

export function formatIstShortLabel(dateStr: string): string {
  const d = new Date(`${dateStr}T12:00:00.000+05:30`);
  return d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
  });
}
