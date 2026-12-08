// "Last quarter" is worked out here, from the server's date, so the model never
// does date arithmetic. Calendar periods, in UTC.
export const PERIODS = [
  "all",
  "this_month",
  "last_month",
  "this_quarter",
  "last_quarter",
  "this_year",
  "last_year",
  "custom",
] as const;
export type Period = (typeof PERIODS)[number];
export type Range = { from: string | null; to: string | null };

const iso = (date: Date) => date.toISOString().slice(0, 10);
/** The first day of the month `offset` months from the date's month. */
const monthStart = (date: Date, offset: number) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1));
const monthEnd = (date: Date, offset: number) => new Date(monthStart(date, offset + 1).getTime() - 86_400_000);

const MONTHS: Partial<Record<Period, number>> = {
  this_month: 1,
  last_month: 1,
  this_quarter: 3,
  last_quarter: 3,
  this_year: 12,
  last_year: 12,
};

export function rangeFor(period: Period, today: string, from?: string, to?: string): Range {
  if (period === "custom") return { from: from || null, to: to || null };
  const length = MONTHS[period];
  if (!length) return { from: null, to: null };
  const now = new Date(`${today}T00:00:00Z`);
  const current = -(now.getUTCMonth() % length); // first month of the running period
  if (period.startsWith("this_")) return { from: iso(monthStart(now, current)), to: today };
  return { from: iso(monthStart(now, current - length)), to: iso(monthEnd(now, current - 1)) };
}

/**
 * What a figure is compared with: the same stretch one period earlier, or for a
 * custom range the same number of days just before it. Null when open-ended.
 */
export function previousOf(period: Period, range: Range): { from: string; to: string } | null {
  if (!range.from || !range.to) return null;
  const from = new Date(`${range.from}T00:00:00Z`);
  const to = new Date(`${range.to}T00:00:00Z`);
  const length = MONTHS[period];
  if (!length) {
    const days = to.getTime() - from.getTime() + 86_400_000;
    return { from: iso(new Date(from.getTime() - days)), to: iso(new Date(from.getTime() - 86_400_000)) };
  }
  // A whole month stays a whole month; a part month stops at the same day.
  const last = monthEnd(to, -length);
  const whole = iso(to) === iso(monthEnd(to, 0));
  const day = whole ? last.getUTCDate() : Math.min(to.getUTCDate(), last.getUTCDate());
  return { from: iso(monthStart(from, -length)), to: `${iso(last).slice(0, 8)}${String(day).padStart(2, "0")}` };
}
