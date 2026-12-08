// The databases for a test run (see postgres.ts). In "bypass" mode (npm run
// test:queries) the Worker gets the superuser instead, which skips every policy,
// so only the org_id filters in the queries keep companies apart.
import type { TestProject } from "vitest/node";
import { startPostgres } from "./postgres.ts";

declare module "vitest" {
  interface ProvidedContext {
    /** What the Worker's Hyperdrive binding connects to. */
    appUrl: string;
    /** The migration and seed role: owns the tables, obeys row-level security. */
    ownerUrl: string;
    /** The superuser, for checking what is really stored. */
    adminUrl: string;
    /** The same for the enterprise company's dedicated database. */
    entAppUrl: string;
    entOwnerUrl: string;
    entAdminUrl: string;
    bypass: boolean;
  }
}

export default async function setup(project: TestProject) {
  const { url, appUrl, stop } = await startPostgres();
  const entApp = new URL(appUrl);
  entApp.pathname = "/stockroom_ent1";
  const bypass = project.config.mode === "bypass";
  project.provide("appUrl", bypass ? url("postgres") : appUrl);
  project.provide("ownerUrl", url("stockroom_owner"));
  project.provide("adminUrl", url("postgres"));
  project.provide("entAppUrl", bypass ? url("postgres", "stockroom_ent1") : entApp.href);
  project.provide("entOwnerUrl", url("stockroom_owner", "stockroom_ent1"));
  project.provide("entAdminUrl", url("postgres", "stockroom_ent1"));
  project.provide("bypass", bypass);
  return stop;
}
