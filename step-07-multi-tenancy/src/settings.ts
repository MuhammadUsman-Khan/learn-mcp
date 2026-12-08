// A company's own settings: Postgres is the truth, KV a short-lived copy under a
// company-scoped key.
import { z } from "zod";
import { withDatabase } from "./reply";
import type { Tenant } from "./tenant/context";
import { tenantKey } from "./tenant/keys";

export const Settings = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  fiscalYearStartMonth: z.number().int().min(1).max(12),
  salesThreshold: z.number().min(0),
});
export type Settings = z.infer<typeof Settings>;

const DEFAULTS: Settings = { currency: "PKR", fiscalYearStartMonth: 1, salesThreshold: 0 };

const COLUMNS = `currency, fiscal_year_start_month AS "fiscalYearStartMonth",
  sales_threshold::float8 AS "salesThreshold"`;

// Bounds how long a copy can be wrong if clearing it ever fails.
const TTL_SECONDS = 300;

// The cache is optional: a KV problem must not stop the tool.
const noCache = () => {
  console.error("settings cache unavailable");
  return null;
};

export async function readSettings(kv: KVNamespace, ctx: Tenant): Promise<Settings | null> {
  const key = tenantKey(ctx, "settings");
  const cached = Settings.safeParse(await kv.get(key, "json").catch(noCache));
  if (cached.success) return cached.data;

  const rows = await withDatabase(ctx, (query) =>
    query<Settings>(`SELECT ${COLUMNS} FROM company_settings WHERE org_id = $1`, [ctx.orgId]),
  );
  if (!rows) return null;
  const settings = Settings.parse(rows[0] ?? DEFAULTS);
  await kv.put(key, JSON.stringify(settings), { expirationTtl: TTL_SECONDS }).catch(noCache);
  return settings;
}

/** Changes the fields given and keeps the rest. */
export async function saveSettings(kv: KVNamespace, ctx: Tenant, changes: Partial<Settings>): Promise<Settings | null> {
  const rows = await withDatabase(
    ctx,
    (query) =>
      query<Settings>(
        `INSERT INTO company_settings AS s
           (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
         VALUES ($1, coalesce($2, $5), coalesce($3::int, $6::int), coalesce($4::numeric, $7::numeric), $8)
         ON CONFLICT (org_id) DO UPDATE SET
           currency = coalesce($2, s.currency),
           fiscal_year_start_month = coalesce($3::int, s.fiscal_year_start_month),
           sales_threshold = coalesce($4::numeric, s.sales_threshold),
           updated_by = $8, updated_at = now()
         RETURNING ${COLUMNS}`,
        [
          ctx.orgId,
          changes.currency ?? null,
          changes.fiscalYearStartMonth ?? null,
          changes.salesThreshold ?? null,
          DEFAULTS.currency,
          DEFAULTS.fiscalYearStartMonth,
          DEFAULTS.salesThreshold,
          ctx.userId,
        ],
      ),
    "write",
  );
  if (!rows) return null;
  // After the commit, so the next read cannot cache the old values again.
  await kv.delete(tenantKey(ctx, "settings")).catch(noCache);
  return Settings.parse(rows[0]);
}
