// Extra: a purchase order built over several messages. The draft lives in the
// caller's own Durable Object and becomes a business record in Neon only through
// submit_po_draft.
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ConfirmationToken, needsConfirmation } from "./confirm";
import { forTenant } from "./db";
import { findProduct, findSupplier, Refused, savePurchaseOrder } from "./inventory";
import { failed, READ_ONLY, text } from "./reply";
import { attempt } from "./run";
import { DraftView, PurchaseOrder, SavedPo } from "./shapes";
import type { Tenant } from "./tenant/context";
import { limited, userStateOf } from "./tenant/user-state";
import { poLine } from "./tools";
import type { Draft } from "./user-state";

const name = z.string().trim().min(1).max(120);

function reply(draft: Draft | null, ...before: string[]) {
  const view: z.infer<typeof DraftView> = draft
    ? { supplier: draft.supplier, lines: draft.lines, state: draft.state, expiresAt: new Date(draft.expiresAt).toISOString() }
    : { supplier: null, lines: [], state: "empty", expiresAt: null };
  const lines = draft
    ? [
        `Draft purchase order for ${draft.supplier} (not saved as an order yet):`,
        ...draft.lines.map((l) => `- ${l.quantity} x ${l.sku}`),
        draft.state === "submitting"
          ? "A submission was not confirmed. Call submit_po_draft again: it cannot create the order twice."
          : `It is deleted if left unchanged until ${view.expiresAt}.`,
      ]
    : ["The draft is empty."];
  return { content: [text(...before, ...lines)], structuredContent: view };
}

export function registerDraftTools(server: McpServer, tenant: Tenant): void {
  // Looked up on each use. The company and user are the request's own.
  const state = () => userStateOf(tenant);

  server.registerTool(
    "add_to_po_draft",
    {
      title: "Add to the purchase order draft",
      description:
        "Put one product in your draft purchase order, for building an order over several messages. Nothing is ordered until submit_po_draft. The draft is yours alone, for one supplier, the same in all your chats. For a product already in the draft the quantity given replaces the old one. Give the supplier on the first product. To create a complete order at once, use create_purchase_order.",
      inputSchema: z.object({
        supplier: z.union([name, z.literal("")]).optional().describe("The supplier's exact name. Needed for the first product"),
        product: name.describe("The SKU or exact product name"),
        quantity: z.number().int().min(1).max(100_000),
      }),
      outputSchema: DraftView,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    limited(tenant, async ({ supplier, product, quantity }) => {
      const current = await state().view();
      const wanted = supplier || current?.supplier;
      if (!wanted) return failed("Say which supplier the order is for. Nothing was added.");
      // Checked now, in the caller's company, so a mistake shows before submitting.
      const found = await attempt(
        tenant,
        () =>
          forTenant(tenant, async (query) => {
            const s = await findSupplier(query, tenant.orgId, wanted);
            const p = await findProduct(query, tenant.orgId, product);
            const [sells] = await query(
              "SELECT 1 FROM supplier_products WHERE org_id = $1 AND supplier_id = $2 AND product_id = $3",
              [tenant.orgId, s.supplier_id, p.product_id],
            );
            if (!sells) throw new Refused(`${s.name} does not supply ${p.sku}.`);
            return { supplier: s.name, sku: p.sku };
          }),
        true,
      );
      if (!found.ok) return found.reply;
      const draft = await state().add(found.value.supplier, { sku: found.value.sku, quantity });
      if ("refused" in draft) return failed(`${draft.refused} Nothing was added.`);
      return reply(draft);
    }),
  );

  server.registerTool(
    "view_po_draft",
    {
      title: "View the purchase order draft",
      description:
        "Show your draft purchase order: the supplier, products and quantities not yet ordered. Use before submit_po_draft, or when the user asks what is in the draft. Drafts are not orders: list_purchase_orders does not show them.",
      inputSchema: z.object({}),
      outputSchema: DraftView,
      annotations: READ_ONLY,
    },
    async () => reply(await state().view()),
  );

  server.registerTool(
    "clear_po_draft",
    {
      title: "Throw away the purchase order draft",
      description:
        "Delete your whole draft purchase order. Use only when the user asks to discard or start over; they must confirm. It does not cancel an order that was already created.",
      inputSchema: z.object({ confirmation_token: ConfirmationToken }),
      outputSchema: DraftView,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    limited(tenant, async ({ confirmation_token }, extra: ServerContext) => {
      const draft = await state().view();
      // An empty draft loses nothing, so nothing is asked.
      if (draft) {
        const ask = await needsConfirmation(tenant, extra, {
          tool: "clear_po_draft",
          // This draft only: a later one needs its own approval.
          args: { draft: draft.id },
          summary: `This throws away your draft purchase order for ${draft.supplier} (${draft.lines.length} product(s)).`,
          word: "CLEAR",
          token: confirmation_token,
        });
        if (ask) return ask;
      }
      const gone = await state().clear();
      return gone?.state === "submitting"
        ? reply(null, "Draft discarded. Its submission was never confirmed, so check list_purchase_orders: the order may exist.")
        : reply(null);
    }),
  );

  server.registerTool(
    "submit_po_draft",
    {
      title: "Create the purchase order from the draft",
      description:
        "Create a purchase order, waiting for approval, from your draft at the supplier's current prices, then empty the draft. Show the user the draft (view_po_draft) and get their agreement first. After an unclear reply it is safe to call again: one draft is never created twice.",
      inputSchema: z.object({}),
      outputSchema: SavedPo,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    limited(tenant, async () => {
      const draft = await state().beginSubmit();
      if (!draft) return failed("There is no draft to submit. Check list_purchase_orders if you just submitted one.");
      const saved = await attempt(
        tenant,
        () => savePurchaseOrder(tenant, { supplier: draft.supplier, lines: draft.lines, note: "" }, `draft:${tenant.userId}:${draft.id}`),
        true,
      );
      if (!saved.ok) {
        // A refusal means nothing was saved, so the draft can be edited. An unclear failure is retried with the same key.
        if (saved.reply.content[0]!.text.includes("could not be reached")) return failed("The order could not be confirmed. Call submit_po_draft again: it cannot create the order twice.");
        await state().releaseSubmit(draft.id);
        return failed(`${saved.reply.content[0]!.text} The draft is kept. Clear it to change a product.`);
      }
      // Only now that the order is saved. If this fails, a retry finds the order.
      await state().finishSubmit(draft.id);
      return {
        content: [text("Purchase order created from the draft, waiting for approval. The draft is now empty.", poLine(PurchaseOrder.parse(saved.value.order)))],
        structuredContent: { created: saved.value.created, order: PurchaseOrder.parse(saved.value.order) },
      };
    }),
  );
}
