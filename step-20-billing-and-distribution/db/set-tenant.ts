import type { Client } from "pg";
import { SHARED, type DatabaseBinding } from "./databases.ts";

/**
 * Operator only: records which database a company lives in, in the shared
 * database. The Worker's role can read this table and never change it.
 *
 * Moving a company does not move its rows, so a move to a dedicated database is
 * refused while the company still has data in the shared one.
 */
export async function setTenant(shared: Client, orgId: string, binding: DatabaseBinding): Promise<void> {
  if (!/^[A-Za-z0-9_-]+$/.test(orgId) || orgId.startsWith("demo-")) {
    throw new Error("Give your own company's id, as stored in D1");
  }
  await shared.query("BEGIN");
  try {
    await shared.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    if (binding !== SHARED) {
      const data = await shared.query(
        `SELECT 1 FROM public.customers WHERE org_id = $1
         UNION ALL SELECT 1 FROM public.categories WHERE org_id = $1
         UNION ALL SELECT 1 FROM staging.flat_sales WHERE org_id = $1
         UNION ALL SELECT 1 FROM public.company_settings WHERE org_id = $1
         UNION ALL SELECT 1 FROM public.company_playbook WHERE org_id = $1
         UNION ALL SELECT 1 FROM public.policy_documents WHERE org_id = $1 LIMIT 1`,
        [orgId],
      );
      if (data.rowCount) {
        throw new Error(
          `Company ${orgId} already has data in the shared database. Copy or delete it first. Nothing was changed.`,
        );
      }
    }
    await shared.query(
      `INSERT INTO public.tenants (org_id, tier, db_binding) VALUES ($1, $2, $3)
       ON CONFLICT (org_id) DO UPDATE SET tier = $2, db_binding = $3`,
      [orgId, binding === SHARED ? "shared" : "enterprise", binding],
    );
    await shared.query("COMMIT");
  } catch (error) {
    await shared.query("ROLLBACK");
    throw error;
  }
}
