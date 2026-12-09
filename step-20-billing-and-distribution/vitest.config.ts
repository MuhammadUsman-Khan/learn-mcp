import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run inside the Workers runtime, using the same config as the deploy,
// against a real Postgres made by test/global-setup.ts.
export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest(({ inject }) => {
        // Wrangler insists on a local address for each Hyperdrive binding. This
        // also overrides one in .env, so tests never touch a real database.
        process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = inject("appUrl");
        process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENT1 = inject("entAppUrl");
        return {
          // No Cloudflare login and no network: Workers AI is never called.
          remoteBindings: false,
          wrangler: { configPath: "./wrangler.jsonc" },
          // Set here so a local .dev.vars or the production URL cannot change the tests.
          miniflare: {
            bindings: {
              TEST_MIGRATIONS: migrations,
              EMBEDDER: "test",
              BETTER_AUTH_URL: "http://localhost:8787",
              BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
              CONFIRMATION_KEY: "test-confirmation-key-0123456789abcdef012345",
              // Made up. api.stripe.com is faked in test/billing.test.ts: nothing reaches Stripe.
              STRIPE_SECRET_KEY: "sk_test_made_up_for_tests",
              STRIPE_WEBHOOK_SECRET: "whsec_made_up_for_tests",
              TEST_APP_URL: inject("appUrl"),
              TEST_OWNER_URL: inject("ownerUrl"),
              TEST_ADMIN_URL: inject("adminUrl"),
              TEST_ENT_OWNER_URL: inject("entOwnerUrl"),
              TEST_ENT_ADMIN_URL: inject("entAdminUrl"),
              TEST_BYPASS: inject("bypass"),
            },
            hyperdrives: { HYPERDRIVE: inject("appUrl"), HYPERDRIVE_ENT1: inject("entAppUrl") },
          },
        };
      }),
    ],
    test: {
      // Password hashing and the first request take a few seconds.
      testTimeout: 60_000,
      hookTimeout: 60_000,
      globalSetup: ["./test/global-setup.ts"],
      setupFiles: ["./test/setup.ts"],
    },
  };
});
