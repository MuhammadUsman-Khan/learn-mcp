// Secrets are not in wrangler.jsonc, so `wrangler types` cannot know about them
// on a fresh clone with no .dev.vars.
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    // Seals confirmations (src/confirm.ts). At least 32 characters.
    CONFIRMATION_KEY: string;
    // Stripe test mode only (src/billing).
    STRIPE_SECRET_KEY?: string;
    STRIPE_WEBHOOK_SECRET?: string;
  }
}
// Set only by the tests ("test"). Never set it on a deployed Worker.
declare namespace Cloudflare {
  interface Env {
    EMBEDDER?: string;
  }
}
