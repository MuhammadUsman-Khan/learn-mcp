// Search by meaning: splitting, embedding, citing, abstaining and, above all,
// that one company's search never returns another company's passage or product.
// The test embedder matches words, so nothing here measures the real model.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db";
import { chooseEmbedder, DIMENSIONS, testVector } from "../src/search/embed";
import { LIMITS, productText, splitRules } from "../src/search/passages";
import { vectorValue } from "../src/search/store";
import { seed, sql, urls } from "./database";
import { Browser, callOnce, callTool, mockClientMetadata, type Tokens } from "./helpers";

describe("splitting", () => {
  it("keeps the line each rule is on, with headings, blanks and CRLF", () => {
    expect(splitRules("# Title\r\n\r\n1. First rule.\r\n## Part\r\n2) Second rule.  ")).toEqual([
      { line: 3, content: "First rule." },
      { line: 5, content: "Second rule." },
    ]);
  });

  it("refuses anything it would have to drop, and anything too large", () => {
    for (const text of [
      "# Only a heading",
      "1. A rule\nthat runs on",
      "Intro\n1. A rule",
      `1. ${"x".repeat(LIMITS.rule + 1)}`,
      Array.from({ length: LIMITS.rules + 1 }, (_, i) => `${i + 1}. Rule`).join("\n"),
      "x".repeat(LIMITS.characters + 1),
    ]) {
      expect(splitRules(text), text.slice(0, 30)).toHaveProperty("refused");
    }
  });
});

describe("embedding", () => {
  const good = () => new Array(DIMENSIONS).fill(0.1);

  it("fails loudly on a wrong count, length or number", async () => {
    for (const data of [[], [good(), good()], [good().slice(1)], [[...good().slice(1), NaN]], undefined]) {
      await expect(chooseEmbedder(undefined, async () => ({ data })).embed(["a"])).rejects.toThrow();
    }
  });

  it("sends at most 50 texts at a time, and knows only two settings", async () => {
    const sizes: number[] = [];
    const real = chooseEmbedder(undefined, async (texts) => {
      sizes.push(texts.length);
      return { data: texts.map(good) };
    });
    expect(await real.embed(new Array(120).fill("a"))).toHaveLength(120);
    expect(sizes).toEqual([50, 50, 20]);
    expect(() => chooseEmbedder("tset", async () => null)).toThrow();
  });
});

// Acme and Gamma share a database (the enterprise company is in tenancy/isolation). Each has one word of its own.
const rules = (word: string, percent: number) =>
  `# Discounts\n\n1. The ${word} discount limit on an order is ${percent} percent.\n2. ${word} customers pay within 15 days.\n3. ${word} goods may be returned within 7 days.\n4. ${word} sugar is never discounted.`;

let alice: Browser, mia: Browser, gwen: Browser;
let acme: string, gamma: string;
let a: Tokens, m: Tokens, g: Tokens;

const search = async (who: Tokens, question: string) =>
  (await callTool(who, "search_sales_policy", { question })).result;
// A replacement is confirmed, as a user who agrees would.
const add = async (who: Tokens, name: string, text: string) =>
  (await callTool(who, "add_policy_document", { name, text })).result;

beforeAll(async () => {
  mockClientMetadata();
  alice = await new Browser("search-alice").signUp();
  mia = await new Browser("search-mia").signUp();
  gwen = await new Browser("search-gwen").signUp();
  acme = await alice.createCompany("Acme");
  gamma = await gwen.createCompany("Gamma");
  await mia.addTo(alice, acme);
  await seed("demo-karachi", acme);
  await seed("demo-lahore", gamma);
  // What `npm run embed` does for the products.
  for (const orgId of [acme, gamma]) {
    for (const p of await sql("SELECT product_id, name, description FROM products WHERE org_id = $1", [orgId])) {
      expect(p.description, p.name).toBeTruthy();
      await sql("UPDATE products SET description_embedding = $3 WHERE org_id = $1 AND product_id = $2", [
        orgId,
        p.product_id,
        vectorValue(testVector(productText(p.name, p.description))),
      ]);
    }
  }
  a = await alice.connect(acme);
  m = await mia.connect(acme);
  g = await gwen.connect(gamma);
  for (const [who, word, percent] of [
    [a, "Alpha", 10],
    [g, "Gamma", 15],
  ] as const) {
    expect((await add(who, "discounts.md", rules(word, percent))).structuredContent.saved).toBe(true);
  }
});

describe("search_sales_policy", () => {
  it("cites document and line, three at most, each company its own rule", async () => {
    for (const [who, word] of [
      [a, "Alpha"],
      [g, "Gamma"],
    ] as const) {
      const reply = await search(who, "What is the discount limit on an order?");
      const { abstained, passages } = reply.structuredContent;
      expect(abstained).toBe(false);
      expect(passages.length).toBeLessThanOrEqual(3);
      expect(passages[0]).toMatchObject({ document: "discounts.md", line: 3 });
      expect(passages[0].content).toContain(word);
      expect(reply.content[0].text).toContain("[discounts.md:3]");
    }
  });

  it("abstains with no passage when nothing is close enough", async () => {
    const { structuredContent } = await search(a, "Which cricket team won yesterday?");
    expect(structuredContent).toMatchObject({ abstained: true, passages: [] });
    expect(structuredContent.message).toContain("don't cover");
  });

  it("never returns another company's passage, even asked with its exact words", async () => {
    for (const question of ["The Gamma discount limit on an order is 15 percent.", "Gamma sugar is never discounted."]) {
      const reply = JSON.stringify(await search(a, question));
      expect(reply).not.toContain("Gamma");
    }
    expect(JSON.stringify(await search(g, "Alpha sugar is never discounted."))).not.toContain("Alpha");
  });
});

describe("find_products", () => {
  const find = async (who: Tokens, description: string) =>
    (await callTool(who, "find_products", { description })).result.structuredContent;

  it("finds the company's own products only, or abstains", async () => {
    const found = await find(g, "fastens sheets of paper together with metal pins");
    expect(found.products[0]).toMatchObject({ product: "Stapler", category: "Desk Supplies" });
    expect(found.products.length).toBeLessThanOrEqual(5);
    const theirs = await find(a, "Stapler: Hand tool that fastens sheets of paper together with metal pins.");
    expect(JSON.stringify(theirs)).not.toContain("Stapler");
    expect(await find(a, "helicopter spare rotor")).toMatchObject({ abstained: true, products: [] });
  });
});

describe("add_policy_document", () => {
  const stored = async () =>
    (await sql("SELECT content FROM policy_passages WHERE org_id = $1 ORDER BY line", [acme])).map((r) => r.content);

  it("refuses a member, and refuses bad or oversized text, changing nothing", async () => {
    const before = await stored();
    const member = await add(m, "extra.md", "1. Members decide.");
    expect(member.isError).toBe(true);
    expect(member.content[0].text).toContain("403");
    for (const text of ["no rules here", `1. ${"x".repeat(30_000)}`]) {
      const reply = await add(a, "extra.md", text);
      expect(reply.isError).toBe(true);
      expect(reply.content[0].text).toContain("Nothing was changed");
    }
    expect(await stored()).toEqual(before);
  });

  it("asks before replacing, then removes the old rules", async () => {
    await add(a, "returns.md", "1. Old rule one.\n2. Old rule two.");
    const asked = (await callOnce(a, "add_policy_document", { name: "returns.md", text: "1. New rule." })).result;
    expect(asked.content[0].text).toContain("replaces all 2 rules");
    expect(await stored()).toContain("Old rule two.");
    expect((await add(a, "returns.md", "1. New rule.")).structuredContent.saved).toBe(true);
    expect(await stored()).toContain("New rule.");
    expect((await stored()).join()).not.toContain("Old rule");
    expect(await sql("SELECT 1 FROM policy_documents WHERE org_id = $1 AND name = 'returns.md'", [acme])).toHaveLength(1);
  });

  it("keeps at most 50 documents per company, even when two arrive at once", async () => {
    const boss = await new Browser("search-cap").signUp();
    const org = await boss.createCompany("Full");
    const tokens = await boss.connect(org);
    await sql(
      "INSERT INTO policy_documents (org_id, name) SELECT $1, 'doc-' || n || '.md' FROM generate_series(1, 49) n",
      [org],
    );
    const both = await Promise.all(["x.md", "y.md"].map((name) => add(tokens, name, "1. A rule.")));
    expect(both.filter((r) => r.isError)).toHaveLength(1);
    expect((await add(tokens, "z.md", "1. A rule.")).content[0].text).toContain("the most allowed");
    expect(await sql("SELECT 1 FROM policy_documents WHERE org_id = $1", [org])).toHaveLength(50);
    // Replacing still works, and the other companies are not affected.
    expect((await add(tokens, "doc-1.md", "1. A rule.")).structuredContent.saved).toBe(true);
    expect((await add(a, "another.md", "1. A rule.")).structuredContent.saved).toBe(true);
  });

  it("refuses a demoted admin on the next call", async () => {
    const dina = await new Browser("search-dina").signUp();
    await dina.addTo(alice, acme, "admin");
    const tokens = await dina.connect(acme);
    await env.DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?").bind(dina.userId).run();
    expect((await add(tokens, "dina.md", "1. Mine.")).isError).toBe(true);
  });

  it("keeps the old version, and never abstains, when the model fails", async () => {
    const before = await stored();
    const run = vi.spyOn(env.AI, "run").mockRejectedValue(new Error("quota"));
    env.EMBEDDER = "";
    try {
      const reply = await add(a, "discounts.md", "1. Replacement.");
      expect(reply.isError).toBe(true);
      const asked = await search(a, "discount limit");
      expect(asked.isError).toBe(true);
      expect(asked.content[0].text).toContain("unavailable");
      expect(run).toHaveBeenCalled();
    } finally {
      env.EMBEDDER = "test";
      run.mockRestore();
    }
    expect(await stored()).toEqual(before);
  });
});

// The database's own rules. In the bypass run the app address is the superuser.
describe.skipIf(urls.TEST_BYPASS)("row-level security on the new tables", () => {
  const asAcme = <T extends object>(text: string, params: unknown[] = []) =>
    forTenant({ connectionString: urls.TEST_APP_URL, orgId: acme }, (query) => query<T>(text, params), "write");

  it("is enabled and forced, and the connector cannot bypass it", async () => {
    const tables = await sql(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
       WHERE relname IN ('policy_documents', 'policy_passages', 'products') AND relkind = 'r'
         AND relnamespace = 'public'::regnamespace`,
    );
    expect(tables).toHaveLength(3);
    for (const t of tables) expect(t.relrowsecurity && t.relforcerowsecurity, t.relname).toBe(true);
    expect(await sql("SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'stockroom_app'")).toEqual([
      { rolbypassrls: false, rolsuper: false },
    ]);
  });

  it("shows one company only, even with no org_id filter, and none with no company", async () => {
    for (const table of ["policy_documents", "policy_passages"]) {
      const seen = await asAcme<{ org_id: string }>(`SELECT DISTINCT org_id FROM ${table}`);
      expect(seen).toEqual([{ org_id: acme }]);
      const none = await forTenant({ connectionString: urls.TEST_APP_URL, orgId: "" }, (query) =>
        query(`SELECT 1 FROM ${table}`),
      );
      expect(none).toEqual([]);
    }
  });

  it("refuses to store a row for another company", async () => {
    await expect(
      asAcme("INSERT INTO policy_documents (org_id, name) VALUES ($1, 'planted.md')", [gamma]),
    ).rejects.toThrow(/row-level security/);
  });
});
