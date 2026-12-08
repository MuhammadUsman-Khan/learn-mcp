// Approval for anything destructive or irreversible.
//
// A client that can show a form gets input_required with a form-mode
// elicitation (the user types a word) and a sealed requestState. Any other
// client gets two calls: the first returns a summary and a sealed token, the
// second sends the token back. Either way the seal is bound to the company, the
// user, the tool and its arguments, lasts a few minutes and works once.
import {
  createRequestStateCodec,
  inputRequired,
  inputResponse,
  type CallToolResult,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { failed } from "./reply";
import type { Tenant } from "./tenant/context";
import { userStateOf } from "./tenant/user-state";

export const CONFIRM_TTL_SECONDS = 300;
const KEY = "confirm";
const CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";

/** The extra input of every confirmed tool. */
export const ConfirmationToken = z
  .string()
  .max(1000)
  .optional()
  .describe("Only for the second call: the token the first call returned, after the user agreed. Never invent one.");

// Key order must not change the seal.
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v,
  );

/** Everything the codec binds. It binds only what is returned here. */
export const binding = (who: Pick<Tenant, "orgId" | "userId">, tool: string, args: unknown) =>
  canonical([who.orgId, who.userId, tool, args]);

function showsForms(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const elicitation = (envelope?.[CAPABILITIES] as { elicitation?: { form?: unknown; url?: unknown } } | undefined)
    ?.elicitation;
  // An empty elicitation object means form mode.
  return Boolean(elicitation && (elicitation.form || !elicitation.url));
}

const refused = (why: string) => failed(`Confirmation refused: ${why} Nothing was changed.`);

export type Question = {
  tool: string;
  /** What the approval covers. A retry with anything else is refused. */
  args: unknown;
  /** Exactly what will happen. */
  summary: string;
  /** What the user types in the form. */
  word: string;
  token: string | undefined;
};

/** Null once the user has approved exactly this; otherwise the reply to send instead of acting. */
export async function needsConfirmation(who: Tenant, ctx: ServerContext, question: Question) {
  const secret = env.CONFIRMATION_KEY;
  if (!secret || secret.length < 32 || secret.startsWith("replace-")) {
    console.error("CONFIRMATION_KEY is not set");
    return failed("This action cannot be confirmed right now. Nothing was changed.");
  }
  const { tool, args, summary, word, token } = question;
  const codec = createRequestStateCodec<{ id: string }>({
    key: secret,
    ttlSeconds: CONFIRM_TTL_SECONDS,
    bind: () => binding(who, tool, args),
  });
  const mint = () => codec.mint({ id: crypto.randomUUID() }, ctx);
  const form = showsForms(ctx);
  const sealed = form ? ctx.mcpReq.requestState<string>() : token;
  const answer = inputResponse(ctx.mcpReq.inputResponses, KEY);

  if (!sealed) {
    if (form) {
      // An answer without the state it belongs to proves nothing.
      if (answer.kind !== "missing") return refused("the request state is missing.");
      return inputRequired({
        inputRequests: {
          [KEY]: inputRequired.elicit({
            message: `${summary} Type ${word} to confirm.`,
            requestedSchema: {
              type: "object",
              properties: { typed: { type: "string", title: `Type ${word}`, maxLength: 254 } },
              required: ["typed"],
            },
          }),
        },
        requestState: await mint(),
      }) as unknown as CallToolResult;
    }
    return failed(
      `Confirmation needed. Nothing was changed. ${summary} Tell the user exactly this, and only if they agree, ` +
        `call ${tool} again with the same arguments and confirmation_token: ${await mint()}`,
    );
  }

  let state: { id: string };
  try {
    state = await codec.verify(sealed, ctx);
  } catch {
    return refused("it is expired, changed, or was made for another action, user or company. Ask again.");
  }
  if (form) {
    if (answer.kind !== "elicit" || answer.action !== "accept") return refused("the user did not approve.");
    const typed = answer.content?.typed;
    if (typeof typed !== "string" || typed.trim().toLowerCase() !== word.toLowerCase()) {
      return refused(`the user had to type ${word}.`);
    }
  }
  if (!(await userStateOf(who).spend(state.id, Date.now() + CONFIRM_TTL_SECONDS * 1000))) {
    return refused("it was already used. Ask again.");
  }
  return null;
}
