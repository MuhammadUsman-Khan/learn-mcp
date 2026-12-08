import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Tests run inside the Workers runtime, using the same config as the deploy,
// against a real Postgres made by test/global-setup.ts.
export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest(({ inject }) => ({
        wrangler: { configPath: "./wrangler.jsonc" },
        // Set here so a local .dev.vars or the production URL cannot change the tests.
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            BETTER_AUTH_URL: "http://localhost:8787",
            BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
            DATABASE_URL: inject("databaseUrl"),
          },
        },
      })),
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
