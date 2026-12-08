import type { getAuth } from "./auth";
import { isAdmin, membershipRole } from "./identity";
import { APP_JS } from "./page-script";

// The few web pages sign-in needs. The HTML is fixed text: nothing from a user,
// a client or the URL is ever put into it. The script adds values with
// textContent only, so they cannot become markup.

const SECURITY_HEADERS = {
  // No inline script or style, nothing from other sites, and no framing (clickjacking).
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "cache-control": "no-store",
};

const CSS = `body{font-family:system-ui,sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem;line-height:1.5}
input,select,button{font:inherit;padding:.4rem;margin:.2rem 0;box-sizing:border-box}
input,select{width:100%}
dt{font-weight:600}dd{margin:0 0 .5rem;overflow-wrap:anywhere}
#message{color:#b00020}#warning{border:2px solid #b00020;padding:.5rem}`;

const PAGES: Record<string, { name: string; title: string; body: string }> = {
  "/sign-in": {
    name: "sign-in",
    title: "Sign in",
    body: `<form id="form" method="post">
<label>Name (new accounts only)<input name="name" autocomplete="name" maxlength="80"></label>
<label>Email<input name="email" type="email" autocomplete="email" required></label>
<label>Password (8 characters or more)<input name="password" type="password" autocomplete="current-password" minlength="8" required></label>
<button name="action" value="sign-in">Sign in</button>
<button name="action" value="sign-up">Create account</button>
</form>`,
  },
  "/select-company": {
    name: "select-company",
    title: "Choose a company",
    body: `<p>The app will only reach the sales data of the company you choose.</p>
<select id="companies" aria-label="Company"></select>
<button id="continue">Continue</button>`,
  },
  "/consent": {
    name: "consent",
    title: "Allow access?",
    body: `<p id="warning" hidden></p>
<dl><dt>App (the name it gave itself)</dt><dd id="client"></dd>
<dt>You will be sent back to</dt><dd id="redirect"></dd>
<dt>Your account</dt><dd id="account"></dd>
<dt>Company</dt><dd id="company"></dd>
<dt>It may</dt><dd id="scopes"></dd></dl>
<button id="allow" disabled>Allow</button> <button id="deny">Deny</button>
<p><button id="sign-out">Use a different account</button></p>`,
  },
  "/company": {
    name: "company",
    title: "My companies",
    body: `<p id="account"></p>
<p id="invitation" hidden>You opened an invitation. Accept it only if you expected it. The person who runs this server must have verified your email address first.
<button id="accept">Accept invitation</button></p>
<h2>Company</h2><select id="companies" aria-label="Company"></select>
<section id="admin" hidden>
<h2>Members</h2><ul id="members"></ul>
<h2>Pending invitations</h2><ul id="invitations"></ul>
<h2>Invite someone</h2>
<form id="invite" method="post"><label>Their email<input name="email" type="email" required></label>
<label>Role<select name="role"><option>member</option><option>admin</option></select></label>
<button>Create invitation link</button></form>
<p><input id="link" readonly hidden aria-label="Invitation link"></p>
</section>
<h2>New company</h2>
<form id="create" method="post"><label>Name<input name="name" maxlength="80" required></label><button>Create</button></form>
<p><button id="sign-out">Sign out</button></p>`,
  },
  // Better Auth sends authorization errors here.
  "/api/auth/error": { name: "error", title: "Sign-in problem", body: `<p>Close this page and connect again.</p>` },
};

function respond(body: string, type: string): Response {
  return new Response(body, { headers: { ...SECURITY_HEADERS, "content-type": `${type}; charset=utf-8` } });
}

export function servePage(pathname: string): Response | null {
  if (pathname === "/app.js") return respond(APP_JS, "text/javascript");
  if (pathname === "/app.css") return respond(CSS, "text/css");
  const page = Object.hasOwn(PAGES, pathname) ? PAGES[pathname] : undefined;
  if (!page) return null;
  return respond(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${page.title}</title>
<link rel="stylesheet" href="/app.css"><script src="/app.js" defer></script></head>
<body data-page="${page.name}"><h1>${page.title}</h1>${page.body}<p id="message" role="alert"></p></body></html>`,
    "text/html",
  );
}

/**
 * Data for /company: the signed-in user's companies, and the members and pending
 * invitations of one of them if the user is its admin. The id in the query only picks among companies,
 * and membership is checked here before anything about it is returned.
 */
export async function companyData(
  request: Request,
  auth: ReturnType<typeof getAuth>,
  db: D1Database,
): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return Response.json({ error: "Not signed in" }, { status: 401, headers });

  const { results: companies } = await db
    .prepare(
      `SELECT o.id, o.name, m.role FROM member m JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ? ORDER BY m.createdAt`,
    )
    .bind(session.user.id)
    .all<{ id: string; name: string; role: string }>();

  const wanted = new URL(request.url).searchParams.get("org") ?? session.session.activeOrganizationId;
  const role = wanted ? await membershipRole(db, session.user.id, wanted) : null;
  let members: unknown[] | null = null;
  let invitations: unknown[] | null = null;
  if (wanted && role && isAdmin(role)) {
    const found = await db
      .prepare(
        `SELECT m.id, u.name, u.email, m.role FROM member m JOIN "user" u ON u.id = m.userId
         WHERE m.organizationId = ? ORDER BY m.createdAt LIMIT 100`,
      )
      .bind(wanted)
      .all();
    members = found.results;
    // Expired links cannot be used, so only live ones are listed.
    const pending = await db
      .prepare(
        `SELECT id, email, role FROM invitation
         WHERE organizationId = ? AND status = 'pending' AND datetime(expiresAt) > datetime('now')
         ORDER BY createdAt LIMIT 100`,
      )
      .bind(wanted)
      .all();
    invitations = pending.results;
  }

  return Response.json(
    { email: session.user.email, companies, selected: role ? wanted : null, members, invitations },
    { headers },
  );
}
