// Secrets are not in wrangler.jsonc, so `wrangler types` cannot know about them
// on a fresh clone with no .dev.vars.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    DATABASE_URL: string;
  }
}
