// The secret is not in wrangler.jsonc, so `wrangler types` cannot know about it
// on a fresh clone with no .dev.vars.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
  }
}
