// One object per company: the units it has used this month. take() awaits
// nothing between reading and writing, so calls arriving together are counted
// one at a time and can never pass the limit between them.
import { DurableObject } from "cloudflare:workers";

export class CompanyUsage extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS usage (month TEXT PRIMARY KEY, units INTEGER NOT NULL)");
  }

  used(month: string): number {
    return this.ctx.storage.sql.exec<{ units: number }>("SELECT units FROM usage WHERE month = ?", month).toArray()[0]?.units ?? 0;
  }

  /** Counts the units if they still fit under the limit. A refusal counts nothing. */
  take(month: string, units: number, limit: number): { ok: boolean; used: number } {
    const used = this.used(month);
    if (used + units > limit) return { ok: false, used };
    this.ctx.storage.sql.exec(
      "INSERT INTO usage (month, units) VALUES (?, ?) ON CONFLICT (month) DO UPDATE SET units = units + excluded.units",
      month,
      units,
    );
    return { ok: true, used: used + units };
  }
}
