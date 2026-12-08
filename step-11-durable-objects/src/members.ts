// Inviting and removing people from a tool call.
//
// The organization plugin's endpoints expect a browser session, not the
// connector's OAuth token, so these write through Better Auth's database
// adapter. That skips the endpoints' checks and hooks, so the rules are here:
// the company is always the caller's, the caller's admin role is checked by the
// tool, roles are member or admin, and a removal also revokes app connections.
import type { getAuth } from "./auth";
import { revokeConnections } from "./identity";

type Auth = ReturnType<typeof getAuth>;
type Invitation = { id: string; email: string; role: string; inviterId: string; expiresAt: Date | string };
type Member = { id: string; userId: string; role: string };
type Admin = { orgId: string; userId: string };

const INVITATION_HOURS = 48; // as the plugin's own default
const MAX_PENDING = 20;

const equals = (fields: Record<string, string>) =>
  Object.entries(fields).map(([field, value]) => ({ field, value }));

async function memberByEmail(auth: Auth, orgId: string, email: string): Promise<Member | null> {
  const { adapter } = await auth.$context;
  const user = await adapter.findOne<{ id: string }>({ model: "user", where: equals({ email }) });
  if (!user) return null;
  return adapter.findOne<Member>({ model: "member", where: equals({ organizationId: orgId, userId: user.id }) });
}

/** The invitation's id, or why none was made. Asking again returns the same one. */
export async function invite(
  auth: Auth,
  admin: Admin,
  email: string,
  role: "member" | "admin",
): Promise<{ id: string } | { refused: string }> {
  if (await memberByEmail(auth, admin.orgId, email)) {
    return { refused: "That person is already a member of your company." };
  }
  const { adapter } = await auth.$context;
  const pending = (
    await adapter.findMany<Invitation>({
      model: "invitation",
      where: equals({ organizationId: admin.orgId, status: "pending" }),
      limit: 1000,
    })
  ).filter((i) => new Date(i.expiresAt).getTime() > Date.now());

  // Only the caller's own: another inviter may have lost the admin role since,
  // and then that link can no longer be accepted.
  const existing = pending.find((i) => i.email === email && i.inviterId === admin.userId);
  if (existing) {
    return existing.role === role
      ? { id: existing.id }
      : { refused: `There is already a pending invitation as ${existing.role}. Cancel it on the /company page first.` };
  }
  if (pending.length >= MAX_PENDING) {
    return { refused: "Your company has too many pending invitations. Cancel some on the /company page." };
  }
  const created = await adapter.create<Record<string, unknown>, Invitation>({
    model: "invitation",
    data: {
      organizationId: admin.orgId,
      email,
      role,
      status: "pending",
      inviterId: admin.userId,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + INVITATION_HOURS * 3_600_000),
    },
  });
  return { id: created.id };
}

/** Finds the member to remove. Removing yourself is refused, so an admin remains. */
export async function findRemovable(auth: Auth, admin: Admin, email: string): Promise<Member | { refused: string }> {
  const member = await memberByEmail(auth, admin.orgId, email);
  // The same answer for a stranger and for another company's member.
  if (!member) return { refused: "Nobody with that email is a member of your company." };
  if (member.userId === admin.userId) {
    return { refused: "You cannot remove yourself. Ask another admin of your company." };
  }
  return member;
}

export async function remove(auth: Auth, db: D1Database, orgId: string, member: Member, email: string): Promise<void> {
  const { adapter } = await auth.$context;
  // Membership first: from here on, every call with their token is refused.
  await adapter.delete({ model: "member", where: equals({ id: member.id }) });
  await revokeConnections(db, member.userId, orgId);
  await adapter.updateMany({
    model: "invitation",
    where: equals({ organizationId: orgId, email, status: "pending" }),
    update: { status: "canceled" },
  });
}
