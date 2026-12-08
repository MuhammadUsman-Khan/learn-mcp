// Only for `npm run db:generate`: the Worker's own options on a throwaway SQLite.
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { authOptions } from "./src/auth";

export const auth = betterAuth({
  ...authOptions({
    DB: undefined as never,
    BETTER_AUTH_URL: "http://localhost:8787",
    BETTER_AUTH_SECRET: "only-for-schema-generation-0123456789abcdef",
  }),
  database: new DatabaseSync(":memory:"),
});
