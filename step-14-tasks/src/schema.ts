import { z } from "zod";
import type { Query } from "./db";

// The design only: columns, keys and links of the five business tables. No rows,
// so nothing here belongs to any company.
const TABLES = ["customers", "categories", "products", "orders", "order_items"];

export const Schema = z.object({
  tables: z.array(
    z.object({
      table: z.string(),
      columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
      primaryKey: z.string(),
      unique: z.array(z.string()),
      foreignKeys: z.array(z.string()),
      checks: z.array(z.string()),
    }),
  ),
  notes: z.array(z.string()),
});

const NOTES = [
  "org_id is the company that owns the row. It is part of every key, so no row can point at another company's row.",
  "order_items.unit_price is a copy on purpose: the price charged at the time. products.list_price is today's price.",
  "customers.city is the current city only.",
  "products.description is one sentence for find_products. It can be empty.",
  "orders.created_by is the user who recorded the order with create_order. It is empty for imported history.",
  "orders.source_key marks which draft submission made the order, so it is saved once. Usually empty.",
  "Row-level security limits every query to your own company.",
  "The original flat spreadsheet is kept in staging.flat_sales. compare_designs shows its problems.",
];

export async function describeSchema(query: Query): Promise<z.infer<typeof Schema>> {
  const columns = await query<{ table: string; name: string; type: string; nullable: boolean }>(
    `SELECT table_name AS table, column_name AS name, data_type AS type, is_nullable = 'YES' AS nullable
     FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ANY($1)
       AND column_name <> 'description_embedding'
     ORDER BY table_name, ordinal_position`,
    [TABLES],
  );
  const constraints = await query<{ table: string; kind: string; definition: string }>(
    `SELECT t.relname AS table, c.contype AS kind, pg_get_constraintdef(c.oid) AS definition
     FROM pg_constraint c
     JOIN pg_class t ON t.oid = c.conrelid
     JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'public' AND t.relname = ANY($1) ORDER BY t.relname, definition`,
    [TABLES],
  );
  return {
    tables: TABLES.map((table) => {
      const of = (kind: string) =>
        constraints.filter((c) => c.table === table && c.kind === kind).map((c) => c.definition);
      return {
        table,
        columns: columns.filter((c) => c.table === table).map(({ table: _, ...column }) => column),
        primaryKey: of("p")[0] ?? "",
        unique: of("u"),
        foreignKeys: of("f"),
        checks: of("c"),
      };
    }),
    notes: NOTES,
  };
}
