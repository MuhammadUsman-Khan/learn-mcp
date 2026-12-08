import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { registerNotePrompts } from "./prompts";
import { registerNoteResources } from "./resources";
import { registerNoteTools } from "./tools";

// The factory runs for every request, so no two callers ever share a server.
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "1.0.0" });
  // Arrow function, because mcpHandler is created below and only used at call time.
  registerNoteTools(server, env.NOTES, () => mcpHandler.notify.resourcesChanged());
  registerNoteResources(server, env.NOTES);
  registerNotePrompts(server);
  return server;
}

// The handler holds no request data, so it is safe to build once.
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
