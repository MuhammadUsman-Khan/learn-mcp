import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadata, isAllowedClientUrl } from "./cimd-fetch";
import { cancelInvitations, companyCount, ensureCompany, isAdmin, membershipRole, revokeConnections } from "./identity";

// No "cloudflare:workers" import here, so the schema CLI can load this file in Node.

export type AuthEnv = { DB: D1Database; BETTER_AUTH_URL: string; BETTER_AUTH_SECRET: string };

export const issuerOf = (url: string) => `${url}/api/auth`;
export const resourceOf = (url: string) => `${url}/mcp`;
export const ORG_CLAIM = "org_id";
export const SCOPE = "sales";
// Needed by every tool that changes something, and to subscribe to events.
export const WRITE_SCOPE = "sales:write";

const ROLES = new Set(["member", "admin"]);

function badRequest(message: string): never {
  throw new APIError("BAD_REQUEST", { message });
}

// Names are shown to other people and returned to the model, so keep them short.
function checkName(name: unknown): void {
  if (typeof name !== "string" || !name.trim() || name.length > 80 || /[\r\n]/.test(name)) {
    badRequest("The name must be one line of 1 to 80 characters");
  }
}

// A person's name appears beside their email as "name <email>: role", so it may
// not hold the characters that would let it imitate another entry.
function checkDisplayName(name: unknown): void {
  checkName(name);
  if (/[<>:]/.test(name as string)) badRequest("The name may not contain <, > or :");
}

export function authOptions(env: AuthEnv) {
  return {
    // Fixed, never taken from the request's Host header.
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: env.DB, // D1 is detected natively
    emailAndPassword: { enabled: true },
    // The jwt plugin's /token signs session JWTs with the same key. Not needed.
    disabledPaths: ["/token"],
    // In the database, because Worker isolates do not share memory.
    rateLimit: { enabled: true, storage: "database" },
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      // CSRF protection. Set explicitly: Better Auth turns it off under test runners.
      disableOriginCheck: false,
      disableCSRFCheck: false,
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Open registration must not hand the server URLs to call later (SSRF).
        if (ctx.path === "/oauth2/register") {
          for (const field of ["jwks", "jwks_uri", "backchannel_logout_uri"]) {
            if (ctx.body?.[field] !== undefined) badRequest(`${field} is not accepted`);
          }
        }
      }),
    },
    databaseHooks: {
      user: { create: { before: async (user) => checkDisplayName(user.name) } },
      // Every way of signing in creates a session, so every user gets a company.
      session: {
        create: {
          before: async (session) => {
            const orgId = await ensureCompany(env.DB, session.userId);
            return { data: { ...session, activeOrganizationId: orgId } };
          },
        },
      },
    },
    plugins: [
      organization({
        creatorRole: "admin",
        organizationLimit: 10,
        invitationLimit: 20,
        disableOrganizationDeletion: true,
        // This server sends no email, so an address is verified only by the
        // operator (see TENANCY.md). Without this, anyone who signed up with
        // the invited address and got the link could join.
        requireEmailVerificationOnInvitation: true,
        // The plugin also knows "owner". This server has only member and admin.
        organizationHooks: {
          // The create endpoint also takes a logo, metadata and any slug, of any
          // size. This server uses none of the first two.
          beforeCreateOrganization: async ({ organization }) => {
            checkName(organization.name);
            if (organization.logo !== undefined || organization.metadata !== undefined) {
              badRequest("A logo and metadata are not accepted");
            }
            if (!/^[a-z0-9-]{1,64}$/.test(organization.slug ?? "")) {
              badRequest("The slug must be 1 to 64 lowercase letters, digits or hyphens");
            }
          },
          // Without this, an old refresh token would work again after a new invitation.
          // A second invitation still pending would let them straight back in.
          afterRemoveMember: async ({ member, user }) => {
            await revokeConnections(env.DB, member.userId, member.organizationId);
            await cancelInvitations(env.DB, member.organizationId, user.email);
          },
          beforeCreateInvitation: async ({ invitation }) => {
            if (!ROLES.has(invitation.role)) badRequest("The role must be member or admin");
          },
          // An admin who has since been removed or demoted must not be able to
          // let anyone in (or get back in) with a link made earlier.
          beforeAcceptInvitation: async ({ invitation, user }) => {
            if (!user.emailVerified) badRequest("Your email address is not verified yet");
            const role = await membershipRole(env.DB, invitation.inviterId, invitation.organizationId);
            if (!role || !isAdmin(role)) badRequest("This invitation is no longer valid");
          },
          beforeUpdateMemberRole: async ({ newRole }) => {
            if (!ROLES.has(newRole)) badRequest("The role must be member or admin");
          },
        },
      }),
      jwt({ disableSettingJwtHeader: true }),
      mcp({
        resource: resourceOf(env.BETTER_AUTH_URL), // tokens are only valid for /mcp
        loginPage: "/sign-in",
        consentPage: "/consent",
        grantTypes: ["authorization_code", "refresh_token"], // no machine-only tokens
        scopes: ["offline_access", SCOPE, WRITE_SCOPE],
        // Fallback for clients without CIMD (such as the MCP Inspector).
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
        clientRegistrationDefaultScopes: [SCOPE, WRITE_SCOPE, "offline_access"],
        postLogin: {
          page: "/select-company",
          // Show the picker when there is a real choice, or the remembered one is stale.
          shouldRedirect: async ({ user, session, isContinuation }) => {
            if (isContinuation) return false; // consentReferenceId still checks membership
            const active = session.activeOrganizationId as string | undefined;
            const stale = !active || !(await membershipRole(env.DB, user.id, active));
            return stale || (await companyCount(env.DB, user.id)) > 1;
          },
          // Binds the consent, the code and the refresh token to one company.
          consentReferenceId: async ({ user, session }) => {
            const orgId = session.activeOrganizationId as string | undefined;
            if (!orgId || !(await membershipRole(env.DB, user.id, orgId))) {
              throw new APIError("BAD_REQUEST", {
                error: "invalid_request",
                error_description: "Choose a company you belong to",
              });
            }
            return orgId;
          },
        },
        // Runs at every issue and refresh, so a removed member cannot refresh.
        customAccessTokenClaims: async ({ user, referenceId }) => {
          if (!user || !referenceId || !(await membershipRole(env.DB, user.id, referenceId))) {
            throw new APIError("BAD_REQUEST", {
              error: "invalid_grant",
              error_description: "No longer a member of this company",
            });
          }
          return { [ORG_CLAIM]: referenceId };
        },
      }),
      cimd({
        fetchClientMetadataResource: fetchClientMetadata,
        isMetadataDocumentUrlAllowed: isAllowedClientUrl,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  } satisfies BetterAuthOptions;
}

const createAuth = (env: AuthEnv) => betterAuth(authOptions(env));
let instance: ReturnType<typeof createAuth> | undefined;

// Configuration only, no request data, so one copy per isolate is safe.
export function getAuth(env: AuthEnv) {
  // Without this, Better Auth can fall back to a publicly known default secret.
  const secret = env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32 || secret.startsWith("replace-")) {
    throw new Error("Set BETTER_AUTH_SECRET to a random value of at least 32 characters");
  }
  return (instance ??= createAuth(env));
}
