// npm run eval:retrieval                      the real model (needs embed.env)
// $env:EMBEDDER="test"; npm run eval:retrieval   the test embedder, as CI runs it
//
// Loads the two demo companies into a throwaway database (the same splitting,
// storing and search code as the server), asks every question as the connector
// role, and fails if either number drops below evals/baseline.json.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadCompany } from "../db/load-policies.ts";
import { scriptEmbedder } from "../scripts/embedder.ts";
import { forTenant } from "../src/db.ts";
import { nearestPassages, THRESHOLDS } from "../src/search/store.ts";
import { startPostgres } from "../test/postgres.ts";

type Case = { company: string; question: string; expect: { document: string; line: number } | "abstain" };
const read = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));

const { values } = parseArgs({ options: { threshold: { type: "string" } } });
const embedder = scriptEmbedder();
const threshold = values.threshold ? Number(values.threshold) : THRESHOLDS[embedder.kind].policy;
const cases = read("./retrieval.json") as Case[];
const baselines = read("./baseline.json") as Record<string, { found: number; abstained: number } | null>;
const baseline = baselines[embedder.kind];

const postgres = await startPostgres();
let found = 0;
let abstained = 0;
const hitScores: number[] = [];
const offTopicScores: number[] = [];
try {
  for (const company of new Set(cases.map((c) => c.company))) {
    await loadCompany(postgres.url("stockroom_owner"), embedder, company, company);
  }
  const vectors = await embedder.embed(cases.map((c) => c.question));
  for (const [i, { company, question, expect }] of cases.entries()) {
    const nearest = await forTenant({ connectionString: postgres.appUrl, orgId: company }, (query) =>
      nearestPassages(query, company, vectors[i]!),
    );
    const kept = nearest.filter((p) => p.similarity >= threshold);
    let ok: boolean;
    if (expect === "abstain") {
      offTopicScores.push(nearest[0]?.similarity ?? 0);
      ok = kept.length === 0;
      if (ok) abstained++;
    } else {
      const same = (p: { document: string; line: number }) => p.document === expect.document && p.line === expect.line;
      const score = nearest.find(same)?.similarity;
      if (score !== undefined) hitScores.push(score);
      ok = kept.some(same);
      if (ok) found++;
    }
    if (!ok) {
      const got = nearest.map((p) => `${p.document}:${p.line} ${p.similarity.toFixed(3)}`).join(", ");
      console.log(`MISS ${company}: ${question}\n     wanted ${JSON.stringify(expect)}, nearest ${got}`);
    }
  }
} finally {
  postgres.stop();
}

const answerable = cases.filter((c) => c.expect !== "abstain").length;
console.log(`Embedder ${embedder.kind}, threshold ${threshold}`);
console.log(`Found in the top three: ${found}/${answerable}`);
console.log(`Correct abstentions:    ${abstained}/${cases.length - answerable}`);
console.log(`Lowest score of an expected rule in the top three: ${Math.min(...hitScores).toFixed(3)}`);
console.log(`Highest score for an off-topic question:           ${Math.max(...offTopicScores).toFixed(3)}`);
if (!baseline) {
  console.log(`No baseline for ${embedder.kind} yet: record these numbers in evals/baseline.json.`);
} else if (found < baseline.found || abstained < baseline.abstained) {
  console.error(`FAILED: below the baseline of ${baseline.found} found and ${baseline.abstained} abstentions.`);
  process.exit(1);
}
