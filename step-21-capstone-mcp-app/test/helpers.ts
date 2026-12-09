// Drives the Worker the way a browser and an MCP client do: real sign-up, real
// OAuth with PKCE, real tokens. Only the client metadata download is faked.
import { env, exports } from "cloudflare:workers";
import { expect, vi } from "vitest";
import { seed, setPlan } from "./database";

export const BASE = "http://localhost:8787";
export const CLIENT = "https://claude.ai/oauth/mcp-oauth-client-metadata";
export const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const VERSION = "2026-07-28";

export function mockClientMetadata(): void {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new Request(input).url;
    if (url !== CLIENT) throw new Error(`Unexpected outbound fetch: ${url}`);
    return Response.json({
      client_id: CLIENT,
      client_name: "Claude",
      redirect_uris: [REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });
}

let people = 0;
const base64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");

export type Tokens = { access_token: string; refresh_token: string };

/** One person's browser: its own cookies and its own IP (rate limits are per IP). */
export class Browser {
  private jar = new Map<string, string>();
  private ip = `203.0.113.${++people}`;
  readonly email: string;
  userId = "";

  constructor(name: string) {
    this.email = `${name}-${people}@example.com`;
  }

  async call(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("host", "localhost:8787");
    headers.set("cf-connecting-ip", this.ip);
    if (this.jar.size) headers.set("cookie", [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "));
    if (init.method === "POST" && !headers.has("origin")) headers.set("origin", BASE);
    const response = await exports.default.fetch(
      new Request(BASE + path, { ...init, headers, redirect: "manual" }),
    );
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0]!;
      const at = pair.indexOf("=");
      this.jar.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  }

  post(path: string, body: unknown, headers: Record<string, string> = {}) {
    return this.call(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  }

  async signUp(): Promise<this> {
    const response = await this.post("/api/auth/sign-up/email", {
      email: this.email,
      password: "password-1234",
      name: this.email.split("@")[0],
    });
    expect(response.status).toBe(200);
    this.userId = ((await response.json()) as { user: { id: string } }).user.id;
    return this;
  }

  async companies(): Promise<{ id: string; name: string }[]> {
    return (await this.call("/api/auth/organization/list")).json();
  }

  async createCompany(name: string): Promise<string> {
    const response = await this.post("/api/auth/organization/create", {
      name,
      slug: crypto.randomUUID(),
    });
    expect(response.status).toBe(200);
    const { id } = (await response.json()) as { id: string };
    // So the older tests never meet a plan limit. billing.test.ts sets its own plans.
    await setPlan(id, "team");
    return id;
  }

  invite(organizationId: string, email: string, role = "member") {
    return this.post("/api/auth/organization/invite-member", { organizationId, email, role });
  }

  /** What the operator does by hand, because the server sends no email. */
  async verifyEmail(): Promise<void> {
    await env.DB.prepare('UPDATE "user" SET emailVerified = 1 WHERE email = ?').bind(this.email).run();
  }

  /** The admin invites this person, who accepts once their email is verified. */
  async addTo(admin: Browser, organizationId: string, role = "member"): Promise<void> {
    const invited = await admin.invite(organizationId, this.email, role);
    expect(invited.status).toBe(200);
    const { id } = (await invited.json()) as { id: string };
    await this.verifyEmail();
    const accepted = await this.post("/api/auth/organization/accept-invitation", { invitationId: id });
    expect(accepted.status).toBe(200);
  }

  async authorize(params: Record<string, string> = {}) {
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = base64url(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    );
    const query = new URLSearchParams({
      response_type: "code",
      client_id: CLIENT,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "state-1",
      scope: "stock stock:write offline_access",
      resource: `${BASE}/mcp`,
      ...params,
    });
    const response = await this.call(`/api/auth/oauth2/authorize?${query}`, {
      headers: { accept: "text/html", "sec-fetch-mode": "navigate" },
    });
    return { response, location: response.headers.get("location") ?? "", verifier };
  }

  /** The whole connect flow, choosing `orgId` if the picker appears. */
  async connect(orgId?: string): Promise<Tokens> {
    let { location, verifier } = await this.authorize();
    if (location.startsWith("/select-company")) {
      const oauth_query = location.split("?")[1];
      const chosen = await this.post("/api/auth/organization/set-active", { organizationId: orgId });
      expect(chosen.status).toBe(200);
      const next = await this.post("/api/auth/oauth2/continue", { postLogin: true, oauth_query });
      location = ((await next.json()) as { url: string }).url;
    }
    if (location.startsWith("/consent")) {
      const next = await this.post("/api/auth/oauth2/consent", {
        accept: true,
        oauth_query: location.split("?")[1],
      });
      location = ((await next.json()) as { url: string }).url;
    }
    const code = new URL(location).searchParams.get("code")!;
    const response = await this.token({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    });
    expect(response.status).toBe(200);
    return response.json();
  }

  token(fields: Record<string, string>) {
    return this.call("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: CLIENT, resource: `${BASE}/mcp`, ...fields }).toString(),
    });
  }

  refresh(tokens: Tokens) {
    return this.token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token });
  }
}

export const claimsOf = (token: string): Record<string, unknown> =>
  JSON.parse(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));

/** One MCP request with a token and no cookies. */
export function mcpRequest(
  token: string | undefined,
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
  capabilities: Record<string, unknown> = {},
): Promise<Response> {
  return exports.default.fetch(
    new Request(`${BASE}/mcp`, {
      method: "POST",
      headers: {
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": VERSION,
        "mcp-method": method,
        ...(name ? { "mcp-name": name } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": VERSION,
            "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
            "io.modelcontextprotocol/clientCapabilities": capabilities,
          },
        },
      }),
    }),
  );
}

// any: the reply is untyped JSON that the tests read field by field.
export async function rpc(
  tokens: Tokens,
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
  capabilities: Record<string, unknown> = {},
): Promise<any> {
  const response = await mcpRequest(tokens.access_token, method, params, name, capabilities);
  const text = await response.text();
  const json = text.startsWith("{") ? text : text.split("data: ")[1];
  if (!json) throw new Error(`Unexpected reply ${response.status}: ${text}`);
  return JSON.parse(json);
}

/** One tools/call, exactly as sent. */
export const callOnce = (tokens: Tokens, name: string, args: Record<string, unknown> = {}) =>
  rpc(tokens, "tools/call", { name, arguments: args }, name);

export const tokenIn = (reply: any): string | undefined =>
  /confirmation_token: (\S+)/.exec(reply.result?.content?.[0]?.text ?? "")?.[1];

/** A call as a user who agrees: a request for confirmation is answered with the second call. */
export async function callTool(tokens: Tokens, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const reply = await callOnce(tokens, name, args);
  const token = tokenIn(reply);
  return token ? callOnce(tokens, name, { ...args, confirmation_token: token }) : reply;
}


export type Company = { admin: Browser; org: string; tokens: Tokens };

/** A new company with its own admin (a manager), sample data and a connected token. */
export async function makeCompany(name: string, dataset: "hardware" | "grocery" = "hardware"): Promise<Company> {
  const admin = await new Browser(name).signUp();
  const org = await admin.createCompany(name);
  await seed(dataset, org);
  return { admin, org, tokens: await admin.connect(org) };
}

/** A new member (staff) of the company, connected to it. */
export async function addStaff(company: Company, name: string, role = "member"): Promise<{ browser: Browser; tokens: Tokens }> {
  const browser = await new Browser(name).signUp();
  await browser.addTo(company.admin, company.org, role);
  return { browser, tokens: await browser.connect(company.org) };
}

/** One call, the way a user who agrees would make it. Returns the tool result. */
export const call = async (tokens: Tokens, name: string, args: Record<string, unknown> = {}) =>
  (await callTool(tokens, name, args)).result;

/** One call, exactly once, so a request for confirmation stays visible. */
export const once = async (tokens: Tokens, name: string, args: Record<string, unknown> = {}) =>
  (await callOnce(tokens, name, args)).result;
