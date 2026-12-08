// The only way to a person's Durable Object. The name comes from the request's
// verified company and user, so no tool input can reach somebody else's.
import { env } from "cloudflare:workers";
import { failed } from "../reply";
import { WRITES_PER_MINUTE } from "../user-state";
import type { Tenant } from "./context";
import { tenantKey, tenantObjectName } from "./keys";

type Who = Pick<Tenant, "orgId" | "userId">;

export const userStateOf = (who: Who) => env.USER_STATE.getByName(tenantObjectName(who));

/**
 * Wraps every write tool: counts the call first, and runs the tool only if the
 * person is under their limit. If the count cannot be read, nothing runs.
 */
export const limited =
  <Input, Result, Rest extends unknown[]>(who: Who, handler: (input: Input, ...rest: Rest) => Promise<Result>) =>
  async (input: Input, ...rest: Rest) => {
    let taken;
    try {
      taken = await userStateOf(who).take();
    } catch (error) {
      console.error("rate limit unavailable:", tenantKey(who), (error as Error).name);
      return failed("The write limit could not be checked. Try again in a moment. Nothing was saved.");
    }
    if (!taken.ok) {
      const seconds = Math.max(1, Math.ceil((taken.retryAt - Date.now()) / 1000));
      return failed(
        `Limit of ${WRITES_PER_MINUTE} writes a minute reached. Try again after ${new Date(taken.retryAt).toISOString()} ` +
          `(in about ${seconds} seconds); retrying sooner will fail. Nothing was saved.`,
      );
    }
    return handler(input, ...rest);
  };
