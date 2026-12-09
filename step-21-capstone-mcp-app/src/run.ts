// Runs database work for a tool. A refusal the user can act on (unknown SKU,
// order in the wrong state) becomes a clear message; anything else becomes the
// short "unavailable" message, never database detail.
import { errorCode } from "./db";
import { Refused } from "./inventory";
import { failed, UNAVAILABLE } from "./reply";
import type { Tenant } from "./tenant/context";
import { tenantKey } from "./tenant/keys";

export async function attempt<T>(
  tenant: Tenant,
  work: () => Promise<T>,
  writes = false,
): Promise<{ ok: true; value: T } | { ok: false; reply: ReturnType<typeof failed> }> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    if (error instanceof Refused) {
      return { ok: false, reply: failed(writes ? `${error.message} Nothing was changed.` : error.message) };
    }
    console.error("database error:", tenantKey(tenant), tenant.requestId, errorCode(error));
    return { ok: false, reply: failed(writes ? `${UNAVAILABLE} Nothing was changed, or check before retrying.` : UNAVAILABLE) };
  }
}
