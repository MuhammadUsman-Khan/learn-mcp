// The public pages: where Stripe sends the browser back to, and the privacy
// policy and terms a directory listing needs. Static text, no company data.
const page = (title: string, ...paragraphs: string[]) =>
  new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><h1>${title}</h1>${paragraphs.map((p) => `<p>${p}</p>`).join("")}`,
    { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'" } },
  );

const DRAFT = "Draft for a training project. Not legal advice. It must be reviewed and completed before any real use.";

export function billingPage(pathname: string): Response | null {
  if (pathname === "/billing/done") {
    return page("Thank you", "Return to your chat and ask for your plan. It changes once Stripe confirms the payment.");
  }
  if (pathname === "/billing/cancelled") return page("No payment made", "Nothing was changed. You can close this page.");
  if (pathname === "/privacy") {
    return page(
      "Privacy policy",
      DRAFT,
      "Stockroom stores your name, email address, password hash and company membership to sign you in, and the stock, supplier and purchase-order records your company loads or creates.",
      "It keeps an audit log of which tool was called, by whom, when and with what outcome (no arguments or results), and counts your company's monthly usage.",
      "Data is processed by Cloudflare (hosting and AI embeddings), Neon (database) and Stripe (payments; card details go to Stripe only and never reach this server).",
      "Each company's data is kept separate from every other company's. Data is not sold or used to train models. To have it exported or deleted, contact the operator.",
      "The AI client you connect (such as Claude or ChatGPT) receives the answers to your requests under its own privacy policy.",
      "Retention: account, stock, billing and audit records are kept until your company asks for them to be deleted. Monthly usage counts are kept with the company.",
      "Contact: not yet set. The operator must add a support address here before listing.",
    );
  }
  if (pathname === "/terms") {
    return page(
      "Terms of service",
      DRAFT,
      "Stockroom Inventory is a stock and purchasing assistant used through an AI client. Your company is responsible for the data it loads and for who it invites.",
      "Each plan includes a number of units a month. Work over the limit is refused until the next month or an upgrade. Subscriptions renew monthly until cancelled.",
      "AI answers can be wrong: check figures before acting on them. The service is provided as is, without warranty.",
    );
  }
  return null;
}
