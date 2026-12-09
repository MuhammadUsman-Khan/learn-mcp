import { z } from "zod";

// Who is calling. Built by the /mcp gate from the verified token and the member
// table, never from anything the model sends.

// Letters, digits, - and _ only: so an id is safe to use in keys and logs.
const Id = z.string().regex(/^[A-Za-z0-9_-]+$/);

export const Identity = z.object({ userId: Id, orgId: Id, role: z.string() });
export type Identity = z.infer<typeof Identity>;

export const isAdmin = (role: string) => role.split(",").includes("admin");

/** The user's role in this company right now, or null if they are not in it. */
export async function membershipRole(db: D1Database, userId: string, orgId: string) {
  const row = await db
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, orgId)
    .first<{ role: string }>();
  return row?.role ?? null;
}

export async function companyCount(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare("SELECT count(*) AS n FROM member WHERE userId = ?")
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** A company the user belongs to, creating a personal one if they have none. */
export async function ensureCompany(db: D1Database, userId: string): Promise<string> {
  const found = await db
    .prepare("SELECT organizationId AS id FROM member WHERE userId = ? ORDER BY createdAt LIMIT 1")
    .bind(userId)
    .first<{ id: string }>();
  if (found) return found.id;

  // Always a fresh random id. A fixed id per user would put someone who was
  // removed from their old personal company straight back into it.
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await db.batch([
    db
      .prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?, 'Personal', ?, ?)")
      .bind(id, `personal-${id}`, now),
    db
      .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)")
      .bind(crypto.randomUUID(), id, userId, now),
  ]);
  return id;
}

/** So that no link made earlier lets a removed person back in. */
export async function cancelInvitations(db: D1Database, orgId: string, email: string): Promise<void> {
  await db
    .prepare(
      `UPDATE invitation SET status = 'canceled'
       WHERE organizationId = ? AND lower(email) = lower(?) AND status = 'pending'`,
    )
    .bind(orgId, email)
    .run();
}

/** Forgets every app this user connected to this company, so each must be allowed again. */
export async function revokeConnections(db: D1Database, userId: string, orgId: string): Promise<void> {
  // Access token rows first: they point at refresh token rows.
  await db.batch(
    ["oauthAccessToken", "oauthRefreshToken", "oauthConsent"].map((table) =>
      db.prepare(`DELETE FROM "${table}" WHERE userId = ? AND referenceId = ?`).bind(userId, orgId),
    ),
  );
}

/** A manager is a company admin or owner. Everyone else in the company is staff. */
export const isManager = (role: string) => role.split(",").some((r) => r === "admin" || r === "owner");
