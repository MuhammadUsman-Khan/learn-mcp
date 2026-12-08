// An order built over several calls. The draft lives in the caller's own Durable
// Object, and becomes a business record in Neon only through submit_draft.
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ConfirmationToken, needsConfirmation } from "./confirm";
import { findCustomer, findProduct, Refused, saveOrder, today, orderLine } from "./orders";
import { failed, READ_ONLY, text, UNAVAILABLE, withDatabase } from "./reply";
import { SavedOrder } from "./shapes";
import type { Tenant } from "./tenant/context";
import { limited, userStateOf } from "./tenant/user-state";
import type { Draft } from "./user-state";

const name = z.string().trim().min(1).max(120);

const DraftView = z.object({
  customer: z.string().nullable(),
  items: z.array(z.object({ product: z.string(), quantity: z.number() })),
  state: z.enum(["empty", "open", "submitting"]),
  expiresAt: z.string().nullable(),
});

function reply(draft: Draft | null, ...before: string[]) {
  const view: z.infer<typeof DraftView> = draft
    ? {
        customer: draft.customer,
        items: draft.items,
        state: draft.state,
        expiresAt: new Date(draft.expiresAt).toISOString(),
      }
    : { customer: null, items: [], state: "empty", expiresAt: null };
  const lines = draft
    ? [
        `Draft order for ${draft.customer} (not saved as an order yet):`,
        ...draft.items.map((i) => `- ${i.quantity} x ${i.product}`),
        draft.state === "submitting"
          ? "A submission was not confirmed. Call submit_draft again: it cannot record the order twice."
          : `It is deleted if left unchanged until ${view.expiresAt}.`,
      ]
    : ["The draft is empty."];
  return { content: [text(...before, ...lines)], structuredContent: view };
}

export function registerDraftTools(server: McpServer, tenant: Tenant): void {
  // Looked up on each use. The company and user are the request's own.
  const state = () => userStateOf(tenant);

  server.registerTool(
    "add_to_draft",
    {
      title: "Add to the draft order",
      description:
        "Put one product in your draft order, for building an order over several messages. Nothing is recorded until submit_draft. The draft is yours alone, one per company, and the same in all your chats. For a product already in the draft the quantity given replaces the old one. Give the customer on the first product. To record a complete order at once, use create_order instead.",
      inputSchema: z.object({
        customer: z
          .union([name, z.literal("")])
          .optional()
          .describe("The existing customer's exact name or email. Needed for the first product"),
        product: name.describe("The exact product name"),
        quantity: z.number().int().min(1).max(10_000),
      }),
      outputSchema: DraftView,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    limited(tenant, async ({ customer, product, quantity }) => {
      const current = await state().view();
      const wanted = customer || current?.customer;
      if (!wanted) return failed("Say which customer the order is for. Nothing was added.");
      // Checked now, in the caller's company, so a mistake shows before submitting.
      let refusal = "";
      const found = await withDatabase(tenant, async (query) => {
        try {
          return {
            customer: await findCustomer(query, tenant.orgId, wanted),
            product: await findProduct(query, tenant.orgId, product),
          };
        } catch (error) {
          if (error instanceof Refused) refusal = error.message;
          throw error;
        }
      });
      if (refusal) return failed(`${refusal} Nothing was added.`);
      if (!found) return failed(UNAVAILABLE);
      const draft = await state().add(found.customer.email, { product: found.product, quantity });
      if ("refused" in draft) return failed(`${draft.refused} Nothing was added.`);
      return reply(draft);
    }),
  );

  server.registerTool(
    "view_draft",
    {
      title: "View the draft order",
      description:
        "Show your draft order: the customer, products and quantities not yet recorded. Use before submit_draft, or when the user asks what is in the draft. Drafts are not orders: list_orders does not show them.",
      inputSchema: z.object({}),
      outputSchema: DraftView,
      annotations: READ_ONLY,
    },
    async () => reply(await state().view()),
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Throw away the draft order",
      description:
        "Delete your whole draft order. Use only when the user asks to discard or start over; they must confirm. It does not cancel an order that was already recorded.",
      inputSchema: z.object({ confirmation_token: ConfirmationToken }),
      outputSchema: DraftView,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    limited(tenant, async ({ confirmation_token }, extra: ServerContext) => {
      const draft = await state().view();
      // An empty draft loses nothing, so nothing is asked.
      if (draft) {
        const ask = await needsConfirmation(tenant, extra, {
          tool: "clear_draft",
          // This draft only: a later one needs its own approval.
          args: { draft: draft.id },
          summary: `This throws away your draft order for ${draft.customer} (${draft.items.length} product(s)).`,
          word: "CLEAR",
          token: confirmation_token,
        });
        if (ask) return ask;
      }
      const gone = await state().clear();
      return gone?.state === "submitting"
        ? reply(null, "Draft discarded. Its submission was never confirmed, so check list_orders: the order may exist.")
        : reply(null);
    }),
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Record the draft as an order",
      description:
        "Record your draft order in the sales database, dated today, at the product list's prices, then empty the draft. Show the user the draft (view_draft) and get their agreement first. After an unclear reply it is safe to call again: one draft is never recorded twice.",
      inputSchema: z.object({}),
      outputSchema: SavedOrder,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    limited(tenant, async () => {
      const draft = await state().beginSubmit();
      if (!draft) return failed("There is no draft to submit. Check list_orders if you just submitted one.");
      const saved = await saveOrder(
        tenant,
        { customer: draft.customer, order_date: today(), items: draft.items },
        `draft:${tenant.userId}:${draft.id}`,
      );
      if ("refused" in saved) {
        await state().releaseSubmit(draft.id);
        return failed(`${saved.refused} Nothing was saved, and the draft is kept. Clear it to change a product.`);
      }
      if ("unclear" in saved) {
        return failed("The order could not be confirmed. Call submit_draft again: it cannot record the order twice.");
      }
      // Only now that the order is saved. If this fails, a retry finds the order.
      await state().finishSubmit(draft.id);
      return {
        content: [text("Order saved. The draft is now empty. Amounts in PKR.", orderLine(saved.order))],
        structuredContent: { order: saved.order, currency: "PKR" as const },
      };
    }),
  );
}
