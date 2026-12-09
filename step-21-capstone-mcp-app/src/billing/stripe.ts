// The two things this server needs from Stripe: making a hosted page to pay on,
// and checking that a webhook really came from Stripe. Plain fetch and WebCrypto,
// no SDK. Test mode only: a live key or a live event is refused.
import { env } from "cloudflare:workers";
import { z } from "zod";

const API = "https://api.stripe.com/v1";
export const TOLERANCE_SECONDS = 300;

const testKey = () => {
  const key = env.STRIPE_SECRET_KEY;
  return key && /^(sk|rk)_test_/.test(key) ? key : null;
};

const priceOf = (plan: "pro" | "team"): string | undefined =>
  plan === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_TEAM;

export const planOfPrice = (price: string | undefined) =>
  !price ? null : price === env.STRIPE_PRICE_PRO ? ("pro" as const) : price === env.STRIPE_PRICE_TEAM ? ("team" as const) : null;

export const configured = (plan: "pro" | "team") => Boolean(testKey() && priceOf(plan));

async function post(path: string, fields: Record<string, string>) {
  const key = testKey();
  if (!key) throw new Error("No Stripe test key is set");
  const response = await fetch(API + path, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
  // The status only: an error body can quote what was sent.
  if (!response.ok) throw new Error(`Stripe answered ${response.status}`);
  return z.object({ id: z.string(), url: z.url() }).parse(await response.json());
}

export const createCheckoutSession = (plan: "pro" | "team") =>
  post("/checkout/sessions", {
    mode: "subscription",
    "line_items[0][price]": priceOf(plan)!,
    "line_items[0][quantity]": "1",
    success_url: `${env.BETTER_AUTH_URL}/billing/done`,
    cancel_url: `${env.BETTER_AUTH_URL}/billing/cancelled`,
  });

/** Stripe's own page for changing or cancelling a subscription that exists. */
export const createPortalSession = (customer: string) =>
  post("/billing_portal/sessions", { customer, return_url: `${env.BETTER_AUTH_URL}/billing/done` });

/** The Stripe-Signature header: t=<seconds>,v1=<HMAC-SHA256 of "t.body">. */
export async function verifySignature(body: string, header: string | null, secret: string, now = Date.now()): Promise<boolean> {
  const parts = (header ?? "").split(",").map((part) => part.split("=") as [string, string | undefined]);
  const t = parts.find(([name]) => name === "t")?.[1];
  if (!t || !/^\d+$/.test(t) || Math.abs(now / 1000 - Number(t)) > TOLERANCE_SECONDS) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  for (const [name, value] of parts) {
    if (name !== "v1" || !value || !/^[0-9a-f]{64}$/.test(value)) continue;
    const signature = Uint8Array.from(value.match(/../g)!, (hex) => parseInt(hex, 16));
    // verify compares in constant time.
    if (await crypto.subtle.verify("HMAC", key, signature, encoder.encode(`${t}.${body}`))) return true;
  }
  return false;
}
