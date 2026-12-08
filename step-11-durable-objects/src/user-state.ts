// One object per person per company: their draft order and their write counter.
//
// Every method is synchronous. With nothing awaited between a read and the write
// that depends on it, no other call can slip in, so two simultaneous calls never
// both take the last place. The object never talks to Neon: slow work in here
// would hold up this person's other calls.
import { DurableObject } from "cloudflare:workers";

export const WRITES_PER_MINUTE = 20;
export const DRAFT_LINES = 20; // as create_order
export const DRAFT_LIFETIME_MS = 24 * 60 * 60 * 1000;
const WINDOW_MS = 60_000;

export type DraftLine = { product: string; quantity: number };
export type Draft = {
  id: string;
  customer: string;
  items: DraftLine[];
  /** "submitting": a save was started and its outcome may be unknown, so no edits. */
  state: "open" | "submitting";
  expiresAt: number;
};

type Header = { id: string; customer: string; state: Draft["state"]; touched_at: number };

export class UserState extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS hits (at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS draft (
        id TEXT PRIMARY KEY, customer TEXT NOT NULL, state TEXT NOT NULL, touched_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS lines (product TEXT PRIMARY KEY, quantity INTEGER NOT NULL);
    `);
  }

  /** Counts one write, over a sliding minute. A refused call is not counted. */
  take(): { ok: true } | { ok: false; retryAt: number } {
    const now = Date.now();
    this.sql.exec("DELETE FROM hits WHERE at <= ?", now - WINDOW_MS);
    const { n, oldest } = this.sql
      .exec<{ n: number; oldest: number | null }>("SELECT count(*) AS n, min(at) AS oldest FROM hits")
      .one();
    if (n >= WRITES_PER_MINUTE) return { ok: false, retryAt: oldest! + WINDOW_MS };
    this.sql.exec("INSERT INTO hits (at) VALUES (?)", now);
    return { ok: true };
  }

  view(): Draft | null {
    const header = this.sql.exec<Header>("SELECT * FROM draft").toArray()[0];
    if (!header) return null;
    return {
      id: header.id,
      customer: header.customer,
      state: header.state,
      items: this.sql.exec<DraftLine>("SELECT product, quantity FROM lines ORDER BY rowid").toArray(),
      expiresAt: header.touched_at + DRAFT_LIFETIME_MS,
    };
  }

  /** Puts a product in the draft, or changes its quantity if it is already there. */
  async add(customer: string, line: DraftLine): Promise<Draft | { refused: string }> {
    const draft = this.view();
    if (draft?.state === "submitting") {
      return { refused: "This draft is being submitted. Call submit_draft again to finish it." };
    }
    if (draft && draft.customer !== customer) {
      return { refused: `The draft is for ${draft.customer}. Submit or clear it before starting another customer's order.` };
    }
    const listed = draft?.items.some((i) => i.product === line.product);
    if (!listed && (draft?.items.length ?? 0) >= DRAFT_LINES) {
      return { refused: `A draft holds at most ${DRAFT_LINES} products.` };
    }
    if (!draft) {
      this.sql.exec("INSERT INTO draft VALUES (?, ?, 'open', 0)", crypto.randomUUID(), customer);
    }
    this.sql.exec(
      "INSERT INTO lines VALUES (?, ?) ON CONFLICT (product) DO UPDATE SET quantity = excluded.quantity",
      line.product,
      line.quantity,
    );
    const alarm = this.touch();
    const result = this.view()!;
    await alarm;
    return result;
  }

  /** The draft to save, locked against edits. Asking again returns the same one, for a retry. */
  async beginSubmit(): Promise<Draft | null> {
    if (!this.view()) return null;
    this.sql.exec("UPDATE draft SET state = 'submitting'");
    const alarm = this.touch();
    const result = this.view();
    await alarm;
    return result;
  }

  /** Nothing was saved, so the draft can be edited again. */
  releaseSubmit(id: string): void {
    this.sql.exec("UPDATE draft SET state = 'open' WHERE id = ?", id);
  }

  /** The order is saved. The id keeps a late reply from removing a newer draft. */
  async finishSubmit(id: string): Promise<void> {
    if (this.view()?.id === id) await this.clear();
  }

  /** Returns what was thrown away. */
  async clear(): Promise<Draft | null> {
    const draft = this.view();
    this.sql.exec("DELETE FROM draft; DELETE FROM lines;");
    await this.ctx.storage.deleteAlarm();
    return draft;
  }

  /** Runs even if nobody ever calls again: the runtime wakes the object for it. */
  override async alarm(): Promise<void> {
    const draft = this.view();
    if (!draft) return;
    if (Date.now() >= draft.expiresAt) await this.clear();
    else await this.ctx.storage.setAlarm(draft.expiresAt);
  }

  private touch(): Promise<void> {
    const now = Date.now();
    this.sql.exec("UPDATE draft SET touched_at = ?", now);
    return this.ctx.storage.setAlarm(now + DRAFT_LIFETIME_MS);
  }
}
