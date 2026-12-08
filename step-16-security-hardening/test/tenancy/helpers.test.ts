import { describe, expect, it } from "vitest";
import { envelopeOf, TenantEnvelope, tenantKey, tenantObjectName } from "../../src/tenant/keys";

const ctx = { orgId: "org-a", userId: "user-1", requestId: "req-1" };

describe("tenant-scoped names", () => {
  it("starts every name with the company", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:org-a:settings");
    expect(tenantKey(ctx, "cache", "top")).toBe("org:org-a:cache:top");
    expect(tenantObjectName(ctx)).toBe("org:org-a:user:user-1");
  });

  it("refuses a part that could land in another company's names", () => {
    expect(() => tenantKey(ctx, "x:org:org-b")).toThrow();
    expect(() => tenantKey(ctx, "")).toThrow();
    expect(() => tenantKey({ orgId: "org-a:settings" })).toThrow();
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow();
  });

  it("carries exactly the company, user and request in an envelope", () => {
    const envelope = envelopeOf({ ...ctx, role: "admin" } as typeof ctx);
    expect(envelope).toEqual(ctx);
    expect(TenantEnvelope.parse(envelope)).toEqual(ctx);
    // A role captured earlier must not travel: it is checked again when handled.
    expect(TenantEnvelope.safeParse({ ...ctx, role: "admin" }).success).toBe(false);
    expect(TenantEnvelope.safeParse({ orgId: "org-a", userId: "user-1" }).success).toBe(false);
  });
});

// Source files, read at build time.
const sources = import.meta.glob("../../src/**/*.ts", { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;

describe("the boundaries", () => {
  const outside = Object.entries(sources).filter(([path]) => !path.includes("/tenant/"));

  it("lets only the tenant module reach a database binding or care about the tier", () => {
    expect(outside.length).toBeGreaterThan(5);
    for (const [path, code] of outside) {
      expect(code, path).not.toMatch(/env\.HYPERDRIVE|\.tier\b/);
    }
  });
});
