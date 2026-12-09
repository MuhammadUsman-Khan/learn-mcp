// A company's own settings: Postgres is the truth, KV a short-lived copy under a
// company-scoped key.
import { z } from "zod";
import { withDatabase } from "./reply";
import type { Tenant } from "./tenant/context";
import { tenantKey } from "./tenant/keys";

export const Settings = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  approvalLimit: z.number().min(0),
});
export type Settings = z.infer<typeof Settings>;

const DEFAULTS: Settings = { currency: "USD", approvalLimit: 0 };

const COLUMNS = `currency, approval_limit::float8 AS "approvalLimit"`;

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
           (org_id, currency, approval_limit, updated_by)
         VALUES ($1, coalesce($2, $4), coalesce($3::numeric, $5::numeric), $6)
         ON CONFLICT (org_id) DO UPDATE SET
           currency = coalesce($2, s.currency),
           approval_limit = coalesce($3::numeric, s.approval_limit),
           updated_by = $6, updated_at = now()
         RETURNING ${COLUMNS}`,
        [
          ctx.orgId,
          changes.currency ?? null,
          changes.approvalLimit ?? null,
          DEFAULTS.currency,
          DEFAULTS.approvalLimit,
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
