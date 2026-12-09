import { requireMcpAuth } from "@better-auth/mcp";
import { oauthProviderAuthServerMetadata } from "@better-auth/oauth-provider";
import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { harden } from "./audit";
import { billingPage } from "./billing/pages";
import { registerBillingTools } from "./billing/tools";
import { stripeWebhook } from "./billing/webhook";
import { getAuth, issuerOf, ORG_CLAIM, resourceOf, SCOPE, WRITE_SCOPE } from "./auth";
import { registerCompanyTools } from "./company";
import { errorCode, traceDatabase } from "./db";
import { registerDashboardTool } from "./dashboard";
import { registerDraftTools } from "./drafts";
import { consumeEvents } from "./events/consumer";
import { registerEventMethods } from "./events/methods";
import { sweepOutbox } from "./events/sweep";
import { registerEventTools } from "./events/tools";
import { EVENTS_EXTENSION } from "./events/types";
import { consume } from "./imports/consumer";
import { registerImportTools } from "./imports/tools";
import { span } from "./observe";
import { companyData, servePage } from "./pages";
import { registerPlaybookTools } from "./playbook";
import { registerReportTasks, TASKS_EXTENSION } from "./reports/tasks";
import { registerReportTools } from "./reports/tools";
import { registerSearchTools } from "./search/tools";
import { workerEmbedder } from "./search/worker-embedder";
import { registerSkills } from "./skills";
import { registerWidgets } from "./widgets";
import { openTenant, resolveTenant, type Resolved } from "./tenant/context";
import { registerSalesTools } from "./tools";

// The runtime finds the Durable Object and Workflow classes among the Worker's exports.
export { CompanyUsage } from "./billing/usage";
export { SalesReport } from "./reports/workflow";
export { UserState } from "./user-state";

// Every transaction gets its own span. This holds no request data.
traceDatabase(span);

// The factory runs for every request, so no two callers ever share a server.
function createServer({ authInfo }: McpRequestContext): McpServer {
  // One tenant context for everything this request does. Throws if a request
  // ever got here without passing the gate below.
  const tenant = openTenant(env, authInfo?.extra);
  const server = new McpServer(
    { name: "learn-mcp-step-20", version: "1.0.0" },
    // The tool, screen and skill lists never change while the server runs, so nothing is announced.
    {
      capabilities: {
        // ChatGPT's docs look for this key, the specification for the extension below.
        ...({ events: {} } as object),
        tools: { listChanged: false },
        resources: { listChanged: false },
        extensions: { [TASKS_EXTENSION]: {}, [EVENTS_EXTENSION]: {} },
      },
    },
  );
  // First, so every tool registered below is covered.
  harden(server, tenant);
  registerSalesTools(server, tenant, tenant);
  registerBillingTools(server, tenant);
  const services = { db: env.DB, kv: env.CONFIG, auth: getAuth(env), url: env.BETTER_AUTH_URL };
  registerCompanyTools(server, services, tenant);
  registerSearchTools(server, tenant, workerEmbedder(env));
  registerWidgets(server);
  registerPlaybookTools(server, tenant);
  registerSkills(server, tenant);
  registerDraftTools(server, tenant);
  registerImportTools(server, tenant, env.IMPORTS);
  registerReportTools(server, tenant, env.SALES_REPORT);
  registerReportTasks(server, tenant, env.SALES_REPORT);
  registerEventTools(server, tenant);
  registerEventMethods(server, tenant);
  registerDashboardTool(server, tenant, env.SALES_REPORT);
  return server;
}

// The handler holds no request data, so it is safe to build once.
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

// A valid token whose user has left the company. 401 makes the client refresh,
// the refresh fails, and the user signs in again.
function notAMember(): Response {
  const metadata = `${env.BETTER_AUTH_URL}/.well-known/oauth-protected-resource/mcp`;
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: "No longer a member of this company" }, id: null },
    { status: 401, headers: { "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${metadata}"` } },
  );
}

// Without knowing where a company's data lives nothing may be touched, and
// guessing the shared database would be wrong for a dedicated company.
function unavailable(): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message: "The service is temporarily unavailable" }, id: null },
    { status: 503 },
  );
}

// Better Auth has many more endpoints than this server needs, and some would
// leak: listing invitations shows ids that are enough to join a company. Only
// these are reachable.
const AUTH_ENDPOINTS = new Set(
  [
    "GET oauth2/authorize",
    "POST oauth2/token",
    "POST oauth2/register",
    "POST oauth2/consent",
    "POST oauth2/continue",
    "POST oauth2/revoke",
    "GET oauth2/public-client",
    "GET jwks",
    "GET get-session",
    "POST sign-up/email",
    "POST sign-in/email",
    "POST sign-out",
    "GET organization/list",
    "POST organization/create",
    "POST organization/set-active",
    "POST organization/invite-member",
    "POST organization/accept-invitation",
    // Better Auth allows this to an admin of the invitation's own company only.
    "POST organization/cancel-invitation",
    "POST organization/remove-member",
    "POST organization/update-member-role",
  ].map((entry) => entry.replace(" ", " /api/auth/")),
);

export default {
  async fetch(request, _env, ctx) {
    const { pathname } = new URL(request.url);

    if (pathname === "/mcp") {
      // A CORS preflight carries no token.
      if (request.method === "OPTIONS") return mcpHandler(request, env, ctx);
      // Checks signature, issuer, audience, expiry and scope.
      return requireMcpAuth(
        getAuth(env),
        async (verified, claims) => {
          const userId = claims.sub;
          const orgId = claims[ORG_CLAIM];
          if (!userId || typeof orgId !== "string") return notAMember();
          // Membership, role and tier, read afresh on every request.
          let tenant: Resolved | null;
          try {
            tenant = await resolveTenant(env, userId, orgId);
          } catch (error) {
            console.error("tenant lookup failed:", errorCode(error));
            return unavailable();
          }
          if (!tenant) return notAMember();
          return mcpHandler.fetch(verified, {
            authInfo: {
              token: "", // tools never need it
              clientId: String(claims.azp),
              scopes: String(claims.scope).split(" "),
              extra: tenant,
            },
          });
        },
        {
          resource: resourceOf(env.BETTER_AUTH_URL),
          issuer: issuerOf(env.BETTER_AUTH_URL),
          requiredScopes: [SCOPE],
          // What a client is told to ask for when it connects.
          challengeScopes: [SCOPE, WRITE_SCOPE],
        },
      )(request);
    }

    // No token: Stripe signs the body instead.
    if (pathname === "/stripe/webhook" && request.method === "POST") return stripeWebhook(request);

    // Discovery documents.
    if (pathname.startsWith("/.well-known/oauth-authorization-server")) {
      return oauthProviderAuthServerMetadata(getAuth(env))(request);
    }
    if (pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return getAuth(env).handler(request);
    }

    if (AUTH_ENDPOINTS.has(`${request.method} ${pathname}`)) return getAuth(env).handler(request);

    if (request.method === "GET") {
      if (pathname === "/company/data") return companyData(request, getAuth(env), env.DB);
      const page = billingPage(pathname) ?? servePage(pathname);
      if (page) return page;
    }
    return new Response("Not found", { status: 404 });
  },

  // Events, and the imports with their dead-letter queue.
  queue: (batch, env) => (batch.queue.endsWith("-events") ? consumeEvents(batch, env) : consume(batch, env)),

  scheduled: (controller, env) => sweepOutbox(env, controller.scheduledTime),
} satisfies ExportedHandler<Env>;
