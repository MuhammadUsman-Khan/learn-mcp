// How the server downloads a client's metadata document (CIMD). The client_id
// is a URL chosen by the caller, so an open fetch here would let anyone make
// the Worker request any address (SSRF).
//
// @better-auth/cimd/node protects against this by pinning DNS, which Workers
// cannot do. So only the hosts of the clients this step targets are allowed.
const ALLOWED_HOSTS = new Set(["claude.ai", "chatgpt.com"]);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export function isAllowedClientUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    ALLOWED_HOSTS.has(url.hostname) &&
    url.port === "" &&
    url.username === "" &&
    url.password === ""
  );
}

export async function fetchClientMetadata(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const request = new Request(input, { ...init, redirect: "manual" });
  if (!isAllowedClientUrl(request.url)) throw new TypeError("Client metadata host is not allowed");
  const response = await fetch(request);
  // A redirect could leave the allowed hosts. 304 is not a redirect: the plugin
  // uses it to revalidate its cached copy with If-None-Match.
  if (REDIRECTS.has(response.status)) throw new TypeError("Client metadata must not redirect");
  return response;
}
