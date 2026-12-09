// Where a company's billing lives: its rows in the shared database, and its usage
// counter, one Durable Object named org:<orgId>. Both come from a company id the
// server already trusts, never from a request body.
import { env } from "cloudflare:workers";
import { SHARED } from "../../db/databases";
import { companyOfStripeRef, type TenantContext } from "../db";
import { tenantKey } from "./keys";
import { connectionStringFor } from "./router";

export const billingContext = (orgId: string): TenantContext => ({
  orgId,
  connectionString: connectionStringFor(env, SHARED),
});

export const usageOf = (who: { orgId: string }) => env.COMPANY_USAGE.getByName(tenantKey(who));

export const companyOfRef = (ref: string) => companyOfStripeRef(connectionStringFor(env, SHARED), ref);
