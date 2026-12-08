// The CSV a bulk import accepts. Only the shape of the file is checked here; each
// row's values are checked by the consumer, which reports them row by row.
export const HEADER = ["customer", "order_date", "product", "quantity"] as const;
export const MAX_ROWS = 500;
export const MAX_BYTES = 64 * 1024;
/** Longer than any value a row may hold, so it still fails as a row. */
export const MAX_CELL = 200;

export type CsvRow = { n: number } & Record<(typeof HEADER)[number], string>;

/** Commas, quoted fields with "" inside them, and either line ending. Null for an unclosed or misplaced quote. */
function records(text: string): string[][] | null {
  const all: string[][] = [];
  let record: string[] = [];
  const field = /("(?:[^"]|"")*"|[^",\r\n]*)(,|\r?\n|$)/y;
  while (field.lastIndex < text.length) {
    const match = field.exec(text);
    if (!match) return null;
    const [, raw, end] = match as unknown as [string, string, string];
    record.push((raw.startsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') : raw).trim());
    if (end !== ",") {
      all.push(record);
      record = [];
    } else if (field.lastIndex === text.length) {
      all.push([...record, ""]);
    }
  }
  return all;
}

/** The rows, numbered from 1 below the header with blank lines left out, or why the file is refused. */
export function parseCsv(text: string): { rows: CsvRow[] } | { refused: string } {
  if (new TextEncoder().encode(text).length > MAX_BYTES) {
    return { refused: `The CSV is larger than ${MAX_BYTES / 1024} KB. Split it into smaller imports.` };
  }
  // Control characters and broken Unicode cannot be stored.
  if (!text.isWellFormed() || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) {
    return { refused: "The CSV has characters that are not plain text." };
  }
  const all = records(text.replace(/^﻿/, ""));
  if (!all) return { refused: 'The CSV has a misplaced or unclosed quote. Put a field with a comma in "double quotes".' };
  const [header, ...body] = all.filter((r) => r.some((cell) => cell !== ""));
  if (header?.join(",").toLowerCase() !== HEADER.join(",")) {
    return { refused: `The first line must be exactly: ${HEADER.join(",")}` };
  }
  if (!body.length) return { refused: "The CSV has a header but no rows." };
  if (body.length > MAX_ROWS) {
    return { refused: `The CSV has ${body.length} rows. The most in one import is ${MAX_ROWS}: split it.` };
  }
  const wrong = body.findIndex((r) => r.length !== HEADER.length);
  if (wrong >= 0) return { refused: `Row ${wrong + 1} does not have exactly ${HEADER.length} fields.` };
  return {
    rows: body.map((r, index) => {
      const [customer, order_date, product, quantity] = r.map((cell) => cell.slice(0, MAX_CELL)) as [string, string, string, string];
      return { n: index + 1, customer, order_date, product, quantity };
    }),
  };
}
