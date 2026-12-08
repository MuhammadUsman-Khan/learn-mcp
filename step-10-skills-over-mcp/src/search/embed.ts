// Text to vectors. Passages and questions must come from the same model: two
// models place the same meaning at unrelated points, even at the same length.
// Node runs this file too (scripts/), so it imports nothing from the Worker.

export const MODEL = "@cf/baai/bge-m3";
export const DIMENSIONS = 1024;
const BATCH = 50;

export type Embedder = {
  kind: "bge-m3" | "test";
  embed: (texts: string[]) => Promise<number[][]>;
};

/** Calls the model once. Returns whatever it said: it is checked below. */
export type RunModel = (texts: string[]) => Promise<unknown>;

/** The EMBEDDER variable: unset means the real model, "test" the fake one. Anything else is a mistake. */
export function chooseEmbedder(setting: string | undefined, run: RunModel): Embedder {
  if (!setting) return { kind: "bge-m3", embed: (texts) => checked(texts, run) };
  if (setting === "test") return { kind: "test", embed: async (texts) => texts.map(testVector) };
  throw new Error(`Unknown EMBEDDER "${setting}": leave it unset, or use "test"`);
}

/** Fails loudly unless every text got exactly one vector of 1,024 finite numbers. */
async function checked(texts: string[], run: RunModel): Promise<number[][]> {
  const vectors: number[][] = [];
  for (let at = 0; at < texts.length; at += BATCH) {
    const batch = texts.slice(at, at + BATCH);
    const data = ((await run(batch)) as { data?: unknown } | null)?.data;
    if (!Array.isArray(data) || data.length !== batch.length) {
      throw new Error("The embeddings model did not return one vector per text");
    }
    for (const vector of data) {
      if (!Array.isArray(vector) || vector.length !== DIMENSIONS || !vector.every(Number.isFinite)) {
        throw new Error(`The embeddings model did not return ${DIMENSIONS} numbers`);
      }
      vectors.push(vector as number[]);
    }
  }
  return vectors;
}

const STOP = new Set(
  ("a an and any are as at be by can do does for from get has have how i if in is it its me my of on or our " +
    "per should that the their them there they this to us we what when which who will with you your").split(" "),
);

/**
 * For tests and CI: no network, the same answer every time. It counts shared
 * WORDS, not meaning, so it says nothing about how good the real model is.
 */
export function testVector(text: string): number[] {
  const vector = new Array<number>(DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (STOP.has(word)) continue;
    // Plurals count as the same word. FNV-1a picks the position.
    let hash = 0x811c9dc5;
    for (const letter of word.replace(/(?<=...)s$/, "")) hash = Math.imul(hash ^ letter.charCodeAt(0), 0x01000193);
    vector[(hash >>> 0) % DIMENSIONS]! += 1;
  }
  const length = Math.hypot(...vector);
  // Cosine distance is undefined for a zero vector.
  if (!length) vector[0] = 1;
  return length ? vector.map((v) => v / length) : vector;
}
