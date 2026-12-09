// One object per person per company: their draft order, their write counter and
// their event subscriptions (step 15).
//
// Every method is synchronous. With nothing awaited between a read and the write
// that depends on it, no other call can slip in, so two simultaneous calls never
// both take the last place. The object never talks to Neon: slow work in here
// would hold up this person's other calls.
import { DurableObject } from "cloudflare:workers";
import type { EventName } from "./events/types";
import type { Failure } from "./events/webhook";

export const WRITES_PER_MINUTE = 20;
export const READS_PER_MINUTE = 300;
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

export type Subscription = {
  id: string;
  name: EventName;
  /** The filter, as JSON. */
  args: string;
  url: string;
  secret: string;
  memberId: string;
  expiresAt: number;
};
const ROTATION_MS = 10 * 60_000;
const KEEP_SENT_MS = 7 * 24 * 60 * 60 * 1000;
type SubRow = {
  id: string; name: EventName; args: string; url: string; secret: string; old_secret: string | null;
  rotated_at: number; member_id: string; expires_at: number; last_delivery_at: number | null; last_error: Failure | null;
};
type ThresholdSent = { month: string; threshold: number } | null;

type Header = { id: string; customer: string; state: Draft["state"]; touched_at: number };

export class UserState extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS hits (at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS reads (at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS spent (id TEXT PRIMARY KEY, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS draft (
        id TEXT PRIMARY KEY, customer TEXT NOT NULL, state TEXT NOT NULL, touched_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS lines (product TEXT PRIMARY KEY, quantity INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS subscriptions (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, args TEXT NOT NULL, url TEXT NOT NULL, secret TEXT NOT NULL,
        old_secret TEXT, rotated_at INTEGER NOT NULL, member_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
        last_delivery_at INTEGER, last_error TEXT);
      CREATE TABLE IF NOT EXISTS verified (url TEXT PRIMARY KEY, until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sent (
        sub_id TEXT NOT NULL, event_id TEXT NOT NULL, webhook_id TEXT NOT NULL, done INTEGER NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (sub_id, event_id));
      CREATE TABLE IF NOT EXISTS thresholds_sent (
        sub_id TEXT NOT NULL, month TEXT NOT NULL, threshold REAL NOT NULL, PRIMARY KEY (sub_id, month));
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

  /** The same for read tools, with its own higher limit. */
  takeRead(): { ok: boolean } {
    const now = Date.now();
    this.sql.exec("DELETE FROM reads WHERE at <= ?", now - WINDOW_MS);
    if (this.sql.exec<{ n: number }>("SELECT count(*) AS n FROM reads").one().n >= READS_PER_MINUTE) return { ok: false };
    this.sql.exec("INSERT INTO reads (at) VALUES (?)", now);
    return { ok: true };
  }

  /** Marks a confirmation used. False if it already was, so one approval acts once. */
  spend(id: string, until: number): boolean {
    this.sql.exec("DELETE FROM spent WHERE until <= ?", Date.now());
    if (this.sql.exec("SELECT 1 FROM spent WHERE id = ?", id).toArray().length) return false;
    this.sql.exec("INSERT INTO spent VALUES (?, ?)", id, until);
    return true;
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

  // Event subscriptions. Expired ones are removed when next looked at.

  private live(): SubRow[] {
    this.sql.exec("DELETE FROM subscriptions WHERE expires_at <= ?", Date.now());
    return this.sql.exec<SubRow>("SELECT * FROM subscriptions").toArray();
  }

  hasRoom(id: string, max: number): boolean {
    const subs = this.live();
    return subs.length < max || subs.some((s) => s.id === id);
  }

  isVerified(url: string): boolean {
    return this.sql.exec("SELECT 1 FROM verified WHERE url = ? AND until > ?", url, Date.now()).toArray().length > 0;
  }

  verified(url: string, until: number): void {
    this.sql.exec("INSERT OR REPLACE INTO verified VALUES (?, ?)", url, until);
  }

  /** Creates or refreshes. For a refresh, returns how delivery has gone. */
  subscribe(sub: Subscription) {
    const old = this.live().find((s) => s.id === sub.id);
    const rotated = old && old.secret !== sub.secret;
    this.sql.exec(
      "INSERT OR REPLACE INTO subscriptions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      sub.id, sub.name, sub.args, sub.url, sub.secret,
      rotated ? old.secret : (old?.old_secret ?? null),
      rotated ? Date.now() : (old?.rotated_at ?? 0),
      sub.memberId, sub.expiresAt, old?.last_delivery_at ?? null, old?.last_error ?? null,
    );
    if (!old) return null;
    return {
      active: true,
      lastDeliveryAt: old.last_delivery_at ? new Date(old.last_delivery_at).toISOString() : null,
      lastError: old.last_error,
    };
  }

  unsubscribe(id: string): boolean {
    const found = this.live().some((s) => s.id === id);
    this.sql.exec("DELETE FROM subscriptions WHERE id = ?", id);
    return found;
  }

  subscriptionsFor(name: EventName): { id: string; args: string }[] {
    return this.live()
      .filter((s) => s.name === name)
      .map((s) => ({ id: s.id, args: s.args }));
  }

  subscription(id: string) {
    const s = this.live().find((row) => row.id === id);
    if (!s) return null;
    const rotating = s.old_secret && Date.now() - s.rotated_at < ROTATION_MS;
    return {
      id: s.id,
      name: s.name,
      url: s.url,
      memberId: s.member_id,
      secrets: rotating ? [s.secret, s.old_secret!] : [s.secret],
    };
  }

  /** Before sending: has this subscription had it, and under which webhook-id (kept across retries). */
  claim(subId: string, eventId: string, threshold: ThresholdSent): { done: boolean; webhookId: string } {
    this.sql.exec("DELETE FROM sent WHERE at <= ?", Date.now() - KEEP_SENT_MS);
    this.sql.exec(
      "INSERT OR IGNORE INTO sent VALUES (?, ?, ?, 0, ?)",
      subId, eventId, `msg_${crypto.randomUUID()}`, Date.now(),
    );
    const row = this.sql
      .exec<{ done: number; webhook_id: string }>("SELECT done, webhook_id FROM sent WHERE sub_id = ? AND event_id = ?", subId, eventId)
      .one();
    const hadThreshold =
      threshold !== null &&
      this.sql.exec(
        "SELECT 1 FROM thresholds_sent WHERE sub_id = ? AND month = ? AND threshold = ?",
        subId, threshold.month, threshold.threshold,
      ).toArray().length > 0;
    return { done: row.done === 1 || hadThreshold, webhookId: row.webhook_id };
  }

  delivered(subId: string, eventId: string, threshold: ThresholdSent): void {
    this.sql.exec("UPDATE sent SET done = 1 WHERE sub_id = ? AND event_id = ?", subId, eventId);
    if (threshold) {
      this.sql.exec("INSERT OR REPLACE INTO thresholds_sent VALUES (?, ?, ?)", subId, threshold.month, threshold.threshold);
    }
    this.sql.exec("UPDATE subscriptions SET last_delivery_at = ?, last_error = NULL WHERE id = ?", Date.now(), subId);
  }

  failed(subId: string, error: Failure): void {
    this.sql.exec("UPDATE subscriptions SET last_error = ? WHERE id = ?", error, subId);
  }

  private touch(): Promise<void> {
    const now = Date.now();
    this.sql.exec("UPDATE draft SET touched_at = ?", now);
    return this.ctx.storage.setAlarm(now + DRAFT_LIFETIME_MS);
  }
}
