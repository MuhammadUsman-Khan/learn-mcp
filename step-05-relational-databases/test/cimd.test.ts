import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadata, isAllowedClientUrl } from "../src/cimd-fetch";

const ALLOWED = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const answer = (status: number) =>
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () =>
      new Response(status === 200 ? "{}" : null, {
        status,
        headers: { location: "https://evil.example/" },
      }),
  );

afterEach(() => vi.restoreAllMocks());

describe("client metadata fetcher", () => {
  it.each([301, 302, 303, 307, 308])("refuses a %i redirect", async (status) => {
    answer(status);
    await expect(fetchClientMetadata(ALLOWED)).rejects.toThrow("redirect");
  });

  it.each([200, 304])("lets %i through", async (status) => {
    answer(status);
    expect((await fetchClientMetadata(ALLOWED)).status).toBe(status);
  });

  it("fetches nothing but https on the allowed hosts", async () => {
    const spy = answer(200);
    for (const url of [
      "http://claude.ai/x",
      "https://evil.example/x",
      "https://claude.ai.evil.example/x",
      "https://claude.ai:8443/x",
      "https://user:pass@claude.ai/x",
      "https://127.0.0.1/x",
      "https://[::1]/x",
    ]) {
      expect(isAllowedClientUrl(url), url).toBe(false);
      await expect(fetchClientMetadata(url), url).rejects.toThrow();
    }
    expect(spy).not.toHaveBeenCalled();
    expect(isAllowedClientUrl("https://chatgpt.com/oauth/client.json")).toBe(true);
  });
});
