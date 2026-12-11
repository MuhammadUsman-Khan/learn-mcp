Live MCP URL: https://learn-mcp-step-04.muhammadusman-khan.workers.dev/mcp

# Step 04: Authorization with Better Auth and D1

The notes server from step 3, now behind sign-in. The URL above works only after the resources are created and the Worker is deployed.

Project defence video: https://youtu.be/NQJP9KLKDNk

- Every user belongs to a company with the role `member` or `admin`. A first sign-in creates a personal company.
- Notes are in KV under `org:<orgId>:user:<userId>:note:<noteId>`. Each person sees only their own.
- `list_company_members` is for admins. A member gets a "403 Forbidden" tool error.
- The company and user come only from the verified token. Membership and role are read from D1 on every request.

## Run and test

```bash
npm install
cp .dev.vars.example .dev.vars     # then put a random secret in it
npm run db:migrate:local
npm run typecheck
npm test
npm run dev                        # http://localhost:8787/mcp (MCP Inspector works here)
```

`npm run dev` needs port 8787 free, because `BETTER_AUTH_URL` in `.dev.vars` names it.

## Deploy

```bash
npx wrangler kv namespace create learn-mcp-step-04-notes   # put the id in wrangler.jsonc
npx wrangler d1 create learn-mcp-step-04-auth              # put the database_id in wrangler.jsonc
npm run db:migrate                                         # applies migrations to the remote D1
npm run deploy
npx wrangler secret put BETTER_AUTH_SECRET                 # a new random value, not the local one
```

Make a secret with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. The server refuses to start sign-in without one.

## Companies and members

1. Open `/company` on the deployed site and create an account. You get a company called "Personal".
2. Under "New company", create for example "Stockroom North". You are its admin.
3. Under "Invite someone", enter the second person's email and role. Copy the link and send it yourself: no email is sent. Until it is accepted or expires, it is listed under "Pending invitations", where an admin can cancel it.
4. The second person opens the link in a private window, creates an account with that email, and presses "Accept invitation".
5. Connect the connector. With more than one company, you choose which one. To switch, disconnect and connect again.

## Choices

- **One Worker is both the OAuth server and the MCP server**, using `mcp()` from `@better-auth/mcp`.
- **Client registration.** Claude and ChatGPT identify themselves with a Client ID Metadata Document (CIMD). Dynamic Client Registration stays on only for other clients, such as the MCP Inspector.
- **The company is chosen when connecting** and is written into the token as `org_id`. The role is never in the token.
- **Zod alias.** `wrangler.jsonc` maps `zod/v4` to `zod`, so the bundle has one copy of Zod. This is smaller than adding the Vite plugin.
- **Only the Better Auth endpoints that are used are reachable** (`src/index.ts`). Others would, for example, let any member read pending invitation ids and use them to join as admin.
- **CIMD documents are fetched only from `claude.ai` and `chatgpt.com`**, with no redirects. Workers cannot pin DNS, so a short host list is the protection against server-side request forgery.
- **The list-changed notification from step 3 is removed.** It used one notification bus shared by every caller, so one company could learn when another wrote a note. The server now says `listChanged: false`. Clients see new notes when they list again.
- **A new company id for every personal company**, so a removed person is never put back into an old one.
- **An invitation stops working if the admin who made it is removed or demoted.** An admin can also cancel a pending one.
- **Removing a member deletes their refresh tokens and consent for that company**, so a new invitation means connecting again.
- **A new company takes a name and a slug of up to 64 characters.** A logo or metadata is refused.
- **Blank optional values** (`tag`, `category`, `cursor` as `""`) count as not given.

## Security review

| Area | What protects it |
| --- | --- |
| Token | Signature, issuer, audience (`/mcp` only), expiry, scope, then membership in D1 |
| Redirects | Exact match with the client's registered redirect URI; PKCE S256 required |
| Consent | Shows app name, redirect host, account and company; warns for anything but Claude or ChatGPT; the request is signed by the server |
| CSRF | Better Auth's Origin check, set on explicitly (it is off by default under test runners) |
| Pages | Fixed HTML, values added with `textContent`, no inline script, cannot be framed |
| Registration | No `jwks_uri` or logout URL accepted, so the server is not told to call other addresses |
| CORS | `/mcp` allows any origin but takes only a bearer token, never a cookie. The sign-in endpoints send no CORS headers |
| Secrets | `BETTER_AUTH_SECRET` is a Wrangler secret; `.dev.vars` is not committed |

## Known limits

- **Email addresses are not verified.** Anyone who has an invitation link and signs up with the invited email can join. Send links privately. A real client needs email verification or SSO.
- **Anyone can create an account**, and anyone can register an app with any name. Rate limits are per IP address, and the consent page is the defence against a fake app.
- **No password reset.**
- An access token lasts one hour. Signing out does not end it sooner, but removal from a company does (if the person is invited back within that hour, it works again).
- KV can take up to a minute to show a change in another location.
- **Password hashing uses more CPU than the free plan's 10 ms limit.** If sign-in fails with error 1102, the options are Workers Paid or a social sign-in such as GitHub. Do not weaken the hash.
- Single sign-on (the optional prompt 9) is not built.

## Reflection

- What I learned: I learned how sign-in and companies keep each user's data separate.
- What was hard and how I got past it: Making two companies and testing them in different browser windows was confusing, so I used a private window for the second one.
- What I will learn next on my own: I want to understand how the token tells the server which company I am in.
