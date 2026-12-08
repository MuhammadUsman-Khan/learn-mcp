// The shapes every sales tool replies with.
import { errorCode, forTenant, type Query, type TenantContext } from "./db";

export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

export const failed = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

// Some clients show the model only the text, so it carries the rows too, compactly.
export const text = (...lines: string[]) => ({ type: "text" as const, text: lines.join("\n") });
export const rowLines = (rows: Record<string, string | number | null>[]) =>
  rows.length
    ? rows.map((row) => "- " + Object.entries(row).map(([k, v]) => `${k}: ${v ?? "none"}`).join(", "))
    : ["- no rows"];

export const NO_DATA =
  "Your company has no sales data yet. Ask the person who runs this server to load it for your company. Do not invent figures.";

export const UNAVAILABLE = "The sales database could not be reached. Try again in a moment.";

/** forTenant, but a failure becomes null: the model gets a short message, never database detail. */
export async function withDatabase<T>(
  tenant: TenantContext,
  work: (query: Query) => Promise<T>,
  mode: "read" | "write" = "read",
): Promise<T | null> {
  try {
    return await forTenant(tenant, work, mode);
  } catch (error) {
    console.error("database error:", errorCode(error));
    return null;
  }
}
