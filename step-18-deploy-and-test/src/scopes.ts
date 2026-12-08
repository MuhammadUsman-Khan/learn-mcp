// requireScopes covers tools. The custom methods (tasks, events) check here.
import { ProtocolError, type ServerContext } from "@modelcontextprotocol/server";
import { WRITE_SCOPE } from "./auth";

export function requireWriteScope(ctx: ServerContext): void {
  if (ctx.http?.authInfo?.scopes.includes(WRITE_SCOPE)) return;
  // The events extension's Forbidden code.
  throw new ProtocolError(-32024, "Forbidden", { reason: `This needs the ${WRITE_SCOPE} scope` });
}
