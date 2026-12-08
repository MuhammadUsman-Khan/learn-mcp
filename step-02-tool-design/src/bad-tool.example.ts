// Deliberately badly designed, for DESIGN-COMPARISON.md. Never registered by the server.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadTool(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "process",
    { inputSchema: z.object({ data: z.string() }) },
    async ({ data }) => {
      await kv.put(data, data);
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
