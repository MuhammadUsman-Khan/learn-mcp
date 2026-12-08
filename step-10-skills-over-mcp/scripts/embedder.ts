// The embedder for scripts on your machine: Workers AI over its REST API, with
// the token from the git-ignored embed.env, or the test embedder (EMBEDDER=test).
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { chooseEmbedder, MODEL, type Embedder } from "../src/search/embed.ts";

export function scriptEmbedder(): Embedder {
  return chooseEmbedder(process.env.EMBEDDER, async (texts) => {
    let values: NodeJS.Dict<string>;
    try {
      values = parseEnv(readFileSync("embed.env", "utf8"));
    } catch {
      throw new Error("Cannot read embed.env. Copy embed.env.example to embed.env and fill it in.");
    }
    const { WORKERS_AI_API_TOKEN: token, WORKERS_AI_ACCOUNT_ID: account } = values;
    if (!token || !account) throw new Error("Set WORKERS_AI_API_TOKEN and WORKERS_AI_ACCOUNT_ID in embed.env");
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${MODEL}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text: texts }),
    });
    if (!response.ok) throw new Error(`Workers AI answered ${response.status}`);
    return ((await response.json()) as { result?: unknown }).result;
  });
}
