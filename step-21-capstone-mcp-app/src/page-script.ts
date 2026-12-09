// The script for the sign-in pages, served at /app.js. It runs in the browser.
// String.raw keeps backslashes as written. Do not use backticks inside it.
export const APP_JS = String.raw`
"use strict";
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
// Present while an app is connecting. The server signed it, so it goes back unchanged.
const oauthQuery = params.has("sig") ? location.search.slice(1) : undefined;
const invite = params.get("invite");

const say = (text) => { $("message").textContent = text; };

async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error((data && (data.message || data.error_description || data.error)) || "Request failed (" + response.status + ")");
    error.status = response.status;
    throw error;
  }
  return data;
}
const auth = (path, body) => api("/api/auth/" + path, body);

function follow(url) {
  if (/^\s*(javascript|data|vbscript):/i.test(url)) throw new Error("Unsafe redirect refused");
  location.assign(url);
}

const run = (task) => async (event) => {
  if (event) event.preventDefault();
  say("");
  try { await task(event); } catch (error) { say(error.message); }
};

function option(select, company) {
  const item = document.createElement("option");
  item.value = company.id;
  // The id fragment tells apart two companies with the same name.
  item.textContent = company.name + (company.role ? " (" + company.role + ")" : "") + " - " + company.id.slice(0, 6);
  select.append(item);
}

const withInvite = (path) => path + (invite ? "?invite=" + encodeURIComponent(invite) : "");

const pages = {
  "sign-in": () => {
    $("form").addEventListener("submit", run(async (event) => {
      const form = new FormData(event.target, event.submitter);
      const action = form.get("action") === "sign-up" ? "sign-up" : "sign-in";
      const body = { email: form.get("email"), password: form.get("password"), oauth_query: oauthQuery };
      if (action === "sign-up") body.name = String(form.get("name")).trim() || String(body.email).split("@")[0].slice(0, 80);
      const result = await auth(action + "/email", body);
      follow(result && result.url ? result.url : withInvite("/company"));
    }));
  },

  "select-company": run(async () => {
    const select = $("companies");
    for (const company of await auth("organization/list")) option(select, company);
    $("continue").addEventListener("click", run(async () => {
      await auth("organization/set-active", { organizationId: select.value });
      const result = await auth("oauth2/continue", { postLogin: true, oauth_query: oauthQuery });
      follow(result.url);
    }));
  }),

  consent: run(async () => {
    $("deny").addEventListener("click", run(async () => {
      follow((await auth("oauth2/consent", { accept: false, oauth_query: oauthQuery })).url);
    }));
    $("sign-out").addEventListener("click", run(async () => {
      await auth("sign-out", {});
      follow("/sign-in" + location.search);
    }));

    const clientId = params.get("client_id") || "";
    const redirect = new URL(params.get("redirect_uri"));
    const [client, session, companies] = await Promise.all([
      auth("oauth2/public-client?client_id=" + encodeURIComponent(clientId)),
      auth("get-session"),
      auth("organization/list"),
    ]);
    const company = companies.find((c) => c.id === session.session.activeOrganizationId);
    $("client").textContent = client.client_name || clientId;
    $("redirect").textContent = redirect.host || redirect.protocol;
    $("account").textContent = session.user.email;
    $("company").textContent = company ? company.name + " - " + company.id.slice(0, 6) : "none";
    $("scopes").textContent = (params.get("scope") || "").split(" ").map((scope) =>
      scope === "stock" ? "read your company's stock, suppliers and purchase orders (and, if you are an admin, list members)"
      : scope === "stock:write" ? "record stock movements, raise and receive purchase orders and make changes (and, if you are an admin, invite and remove members and change settings)"
      : scope === "offline_access" ? "stay connected until you disconnect it" : scope).join("; ");

    const host = redirect.hostname;
    const known = redirect.protocol === "https:" && (host === "claude.ai" || host === "chatgpt.com");
    if (!known) {
      $("warning").hidden = false;
      $("warning").textContent = ["localhost", "127.0.0.1", "[::1]"].includes(host)
        ? "This gives access to a program on this computer. Allow only if you just started it."
        : "This is not Claude or ChatGPT. An app can give itself any name. Allow only if you started this connection and trust the address below.";
    }
    if (!company) return say("Choose a company first: connect again.");
    $("allow").disabled = false;
    $("allow").addEventListener("click", run(async () => {
      // Another tab may have changed the active company since this page was drawn.
      await auth("organization/set-active", { organizationId: company.id });
      follow((await auth("oauth2/consent", { accept: true, oauth_query: oauthQuery })).url);
    }));
  }),

  company: run(async () => {
    const select = $("companies");
    async function load(orgId) {
      let data;
      try {
        data = await api("/company/data" + (orgId ? "?org=" + encodeURIComponent(orgId) : ""));
      } catch (error) {
        if (error.status === 401) return follow(withInvite("/sign-in"));
        throw error;
      }
      $("account").textContent = "Signed in as " + data.email;
      if (!data.selected && data.companies.length) return load(data.companies[0].id);
      select.replaceChildren();
      for (const company of data.companies) option(select, company);
      if (data.selected) select.value = data.selected;
      $("link").hidden = true;
      $("admin").hidden = !data.members;
      $("members").replaceChildren();
      for (const member of data.members || []) {
        const item = document.createElement("li");
        item.append(member.name + " <" + member.email + ">: " + member.role + " ");
        const change = document.createElement("button");
        const next = member.role === "admin" ? "member" : "admin";
        change.textContent = "Make " + next;
        change.addEventListener("click", run(async () => {
          await auth("organization/update-member-role", { memberId: member.id, role: next, organizationId: select.value });
          await load(select.value);
        }));
        const remove = document.createElement("button");
        remove.textContent = "Remove";
        remove.addEventListener("click", run(async () => {
          if (!confirm("Remove " + member.email + " from this company?")) return;
          await auth("organization/remove-member", { memberIdOrEmail: member.id, organizationId: select.value });
          await load(select.value);
        }));
        item.append(change, " ", remove);
        $("members").append(item);
      }
      $("invitations").replaceChildren();
      for (const invitation of data.invitations || []) {
        const item = document.createElement("li");
        const cancel = document.createElement("button");
        cancel.textContent = "Cancel";
        cancel.addEventListener("click", run(async () => {
          await auth("organization/cancel-invitation", { invitationId: invitation.id });
          await load(select.value);
        }));
        item.append(invitation.email + ": " + invitation.role + " ", cancel);
        $("invitations").append(item);
      }
    }

    select.addEventListener("change", run(() => load(select.value)));
    $("invite").addEventListener("submit", run(async (event) => {
      const form = new FormData(event.target);
      const made = await auth("organization/invite-member", { email: form.get("email"), role: form.get("role"), organizationId: select.value });
      $("link").value = location.origin + "/company?invite=" + encodeURIComponent(made.id);
      await load(select.value);
      $("link").hidden = false;
      say("Send this link to that person yourself. It works once, for that email, for 48 hours.");
    }));
    $("create").addEventListener("submit", run(async (event) => {
      const made = await auth("organization/create", { name: new FormData(event.target).get("name"), slug: crypto.randomUUID() });
      event.target.reset();
      await load(made.id);
    }));
    $("sign-out").addEventListener("click", run(async () => {
      await auth("sign-out", {});
      follow("/sign-in");
    }));
    // Joining takes a click, so opening a link alone never changes anything.
    if (invite) {
      $("invitation").hidden = false;
      $("accept").addEventListener("click", run(async () => {
        const result = await auth("organization/accept-invitation", { invitationId: invite });
        $("invitation").hidden = true;
        history.replaceState(null, "", "/company");
        await load(result.member.organizationId);
        say("You joined. Disconnect and reconnect the connector to choose this company.");
      }));
    }
    await load();
  }),

  error: () => { say("Error: " + (params.get("error") || "unknown")); },
};

pages[document.body.dataset.page]();
`;
