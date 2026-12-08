import { randomBytes } from "node:crypto";
import pg, { type Client } from "pg";

export const APP_ROLE = "stockroom_app";

/**
 * Lets the connector role sign in, with a new random password, and returns its
 * connection string (the owner's address with the role and password swapped).
 * Running it again rotates the password.
 */
export async function setAppPassword(owner: Client, ownerUrl: string): Promise<string> {
  const password = randomBytes(32).toString("base64url");
  // ALTER ROLE takes no parameters, so the value is quoted by the driver.
  await owner.query(`ALTER ROLE ${APP_ROLE} LOGIN PASSWORD ${pg.escapeLiteral(password)}`);
  const url = new URL(ownerUrl);
  url.username = APP_ROLE;
  url.password = password;
  return url.href;
}
