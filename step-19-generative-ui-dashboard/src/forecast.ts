// A straight line through recent months, continued. Deliberately simple, and
// always labelled as a projection: it knows nothing about seasons or deals.
export const HISTORY_MONTHS = 6;
const NEEDED = 3;

type Month = { month: string; revenue: number };

const monthName = (today: string, offset: number) => {
  const date = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
};

/** `sales` holds the months that had any. Only complete months before today's count. */
export function forecast(sales: Month[], today: string, ahead: number) {
  const found = new Map(sales.map((s) => [s.month, s.revenue]));
  const all = Array.from({ length: HISTORY_MONTHS }, (_, i) => monthName(today, i - HISTORY_MONTHS)).map((month) => ({
    month,
    revenue: found.get(month) ?? 0,
  }));
  // Months before the first sale are not zero sales, they are no history.
  const first = all.findIndex((m) => m.revenue > 0);
  const history = first < 0 ? [] : all.slice(first);
  if (history.length < NEEDED) {
    return {
      history,
      projected: [],
      note: `No projection: it needs at least ${NEEDED} complete months of recent sales. Do not estimate one yourself.`,
    };
  }
  const n = history.length;
  const meanX = (n - 1) / 2;
  const meanY = history.reduce((sum, m) => sum + m.revenue, 0) / n;
  const slope =
    history.reduce((sum, m, x) => sum + (x - meanX) * (m.revenue - meanY), 0) /
    history.reduce((sum, _, x) => sum + (x - meanX) ** 2, 0);
  // The running month is the first one projected, because it is not finished.
  const projected = Array.from({ length: ahead }, (_, i) => ({
    month: monthName(today, i),
    revenue: Math.max(0, Math.round(meanY + slope * (n + i - meanX))),
  }));
  return {
    history,
    projected,
    note: `A straight-line trend through ${n} complete months. A projection, not a promise: it ignores seasons.`,
  };
}
