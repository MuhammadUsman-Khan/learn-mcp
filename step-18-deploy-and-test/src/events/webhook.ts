// Outbound webhooks. The URL is chosen by the caller, so every request to it is
// guarded against SSRF, at subscribe time and again at every delivery: https on
// the standard port, a host name (no IP literals or local names), every address
// it resolves to must be public, and redirects are not followed.
//
// One gap: a Worker's fetch cannot be pinned to the address that was checked, so
// a name could change in between (DNS rebinding). The global_fetch_strictly_public
// compatibility flag is the second guard.

const DNS = "https://cloudflare-dns.com/dns-query";
const TIMEOUT_MS = 5000;
const MAX_REPLY = 4096;

/** The only error detail ever shown to a caller, so it cannot be used to probe hosts. */
export type Failure = "connection_refused" | "timeout" | "tls_error" | "http_4xx" | "http_5xx" | "challenge_failed";

/** Why the URL is not acceptable on its face, or null. */
export function urlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "delivery.url is not a URL";
  }
  if (url.protocol !== "https:") return "delivery.url must use https";
  if (url.username || url.password) return "delivery.url must not carry a user name or password";
  if (url.port) return "delivery.url must use the standard https port";
  const host = url.hostname.replace(/\.$/, "");
  // URL turns every spelling of an IPv4 address (hex, octal, one number) into dotted form.
  if (host.startsWith("[") || /^[\d.]+$/.test(host)) return "delivery.url must name a host, not an IP address";
  if (!host.includes(".") || /(^|\.)(localhost|local|internal|lan|home\.arpa)$/.test(host)) {
    return "delivery.url must be a public host";
  }
  return null;
}

const BLOCKED_V4: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.31.196.0", 24], ["192.52.193.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["192.175.48.0", 24], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3],
];
const v4 = (ip: string) => ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
const block = (ip: string, bits: number) => Math.floor(v4(ip) / 2 ** (32 - bits));

export function isPublicAddress(ip: string): boolean {
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) return !BLOCKED_V4.some(([base, bits]) => block(ip, bits) === block(base, bits));
  // IPv6: only global unicast (2000::/3), which leaves out loopback, link-local,
  // unique-local, IPv4-mapped and NAT64. Then the special blocks inside it.
  const [first = "", second = ""] = ip.toLowerCase().split(":");
  const a = parseInt(first, 16);
  const b = parseInt(second || "0", 16);
  if (!(a >= 0x2000 && a <= 0x3fff)) return false;
  if (a === 0x2001 && (b < 0x0200 || b === 0x0db8)) return false;
  return a !== 0x2002 && !(a === 0x3fff && b < 0x1000);
}

async function addresses(host: string): Promise<string[]> {
  const found = await Promise.all(
    (["A", "AAAA"] as const).map(async (type) => {
      const response = await fetch(`${DNS}?name=${encodeURIComponent(host)}&type=${type}`, {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error("DNS lookup failed");
      const { Answer = [] } = (await response.json()) as { Answer?: { type: number; data: string }[] };
      // 1 is A, 28 is AAAA. CNAME entries in the chain are skipped.
      return Answer.filter((r) => r.type === 1 || r.type === 28).map((r) => r.data);
    }),
  );
  return found.flat();
}

const decode = (secret: string) => Uint8Array.from(atob(secret.slice("whsec_".length)), (c) => c.charCodeAt(0));

/** whsec_ followed by base64 of 24 to 64 bytes. */
export function isSecret(value: string): boolean {
  if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  try {
    const { length } = decode(value);
    return length >= 24 && length <= 64;
  } catch {
    return false;
  }
}

/** Standard Webhooks: HMAC-SHA256 over id.timestamp.body. */
export async function sign(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", decode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
}

/** A reply larger than a challenge echo is thrown away unread. */
async function shortReply(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  let text = "";
  const decoder = new TextDecoder();
  while (text.length <= MAX_REPLY) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += decoder.decode(value, { stream: true });
  }
  await reader.cancel();
  return "";
}

export type Sent = { ok: true; reply: string } | { ok: false; error: Failure; status?: number };

/** One signed POST. `secrets` holds two during a rotation. */
export async function post(url: string, secrets: string[], id: string, subscriptionId: string, body: string): Promise<Sent> {
  if (urlProblem(url)) return { ok: false, error: "connection_refused" };
  try {
    const found = await addresses(new URL(url).hostname);
    if (!found.length || !found.every(isPublicAddress)) return { ok: false, error: "connection_refused" };
    const timestamp = Math.floor(Date.now() / 1000);
    const signatures = await Promise.all(secrets.map((s) => sign(s, id, timestamp, body)));
    const response = await fetch(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        "webhook-id": id,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": signatures.join(" "),
        "x-mcp-subscription-id": subscriptionId,
      },
      body,
    });
    if (response.status >= 200 && response.status < 300) return { ok: true, reply: await shortReply(response) };
    await response.body?.cancel();
    // A redirect counts as a failure: it is never followed.
    return { ok: false, error: response.status >= 500 ? "http_5xx" : "http_4xx", status: response.status };
  } catch (error) {
    return { ok: false, error: (error as Error).name === "TimeoutError" ? "timeout" : "connection_refused" };
  }
}

/** Proves the endpoint wants these deliveries: it must echo a fresh challenge. */
export async function verifyEndpoint(url: string, secret: string, subscriptionId: string): Promise<Failure | null> {
  const challenge = crypto.randomUUID();
  const body = JSON.stringify({ type: "verification", challenge });
  const sent = await post(url, [secret], `msg_verification_${crypto.randomUUID()}`, subscriptionId, body);
  if (!sent.ok) return sent.error;
  let echoed: unknown;
  try {
    echoed = (JSON.parse(sent.reply) as { challenge?: unknown }).challenge;
  } catch {
    return "challenge_failed";
  }
  // Compared in constant time.
  const given = String(echoed);
  let differs = given.length ^ challenge.length;
  for (let i = 0; i < challenge.length; i++) differs |= given.charCodeAt(i) ^ challenge.charCodeAt(i);
  return differs === 0 ? null : "challenge_failed";
}
