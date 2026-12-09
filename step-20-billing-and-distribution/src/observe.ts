// Logs and spans. A log line here is an object, so Workers Logs indexes each
// field. It carries ids, names and numbers only: never arguments, results,
// tokens or anything a person typed.
import { tracing } from "cloudflare:workers";

/** The SQLSTATE or error class. Never the message: it can quote row values. */
export const errorType = (error: unknown): string =>
  (error as { code?: string })?.code ?? (error as Error)?.name ?? "unknown";

/** One step of a request as its own span in the trace. A failure is marked and rethrown. */
export function span<T>(name: string, attributes: Record<string, string | number>, work: () => Promise<T>): Promise<T> {
  return tracing.enterSpan(name, async (current) => {
    current.setAttributes(attributes);
    try {
      return await work();
    } catch (error) {
      current.setAttribute("error.type", errorType(error));
      throw error;
    }
  });
}

export type ToolCall = {
  org: string;
  userId: string;
  requestId: string;
  tool: string;
  outcome: "ok" | "refused" | "confirmation_asked" | "rate_limited" | "error";
  errorType: string | null;
  ms: number;
};

export function logToolCall(call: ToolCall): void {
  const line = { event: "tool_call", ...call };
  if (call.outcome === "error") console.error(line);
  else console.log(line);
}
