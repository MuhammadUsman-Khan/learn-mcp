import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { registerNoteTools } from "./tools";

// The factory runs for every request, so no two callers ever share a server.
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });
  registerNoteTools(server, env.NOTES);
  return server;
}

// The handler holds no request data, so it is safe to build once.
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
