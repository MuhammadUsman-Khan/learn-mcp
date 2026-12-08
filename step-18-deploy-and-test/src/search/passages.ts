// Splits a policy document into one passage per numbered rule.
// Node runs this file too (scripts/), so it imports nothing from the Worker.

/** Documents one company may keep, so no admin can fill the database or the embedding bill. */
export const MOST_DOCUMENTS = 50;

export const LIMITS = { characters: 20_000, rules: 40, rule: 1_000 };
export const DOCUMENT_NAME = /^[a-z0-9-]{1,60}\.md$/;

export type Passage = { line: number; content: string };

const RULE = /^\s*\d+[.)]\s+(.*\S)\s*$/;

/**
 * `line` is the line in the source text, counted from 1, so a person can check a
 * citation. Anything that is not a rule, a heading or blank is refused: skipping
 * it would silently lose part of the policy.
 */
export function splitRules(text: string): Passage[] | { refused: string } {
  if (text.length > LIMITS.characters) {
    return { refused: `The document is too large: ${text.length} characters, the limit is ${LIMITS.characters}.` };
  }
  const passages: Passage[] = [];
  for (const [index, raw] of text.split(/\r\n|\r|\n/).entries()) {
    const line = index + 1;
    if (!raw.trim() || /^\s*#/.test(raw)) continue;
    const rule = RULE.exec(raw)?.[1];
    if (!rule) {
      return { refused: `Line ${line} is not a numbered rule. Put each rule on one line, such as "1. ...".` };
    }
    if (rule.length > LIMITS.rule) return { refused: `The rule on line ${line} is over ${LIMITS.rule} characters.` };
    passages.push({ line, content: rule });
  }
  if (!passages.length) return { refused: "The document has no numbered rules." };
  if (passages.length > LIMITS.rules) {
    return { refused: `The document has ${passages.length} rules, the limit is ${LIMITS.rules}. Split it.` };
  }
  return passages;
}

// The document's name goes into the embedded text, so a short rule keeps its topic.
export const passageText = (document: string, content: string) =>
  `${document.replace(/\.md$/, "").replace(/-/g, " ")}: ${content}`;

export const productText = (name: string, description: string) => `${name}: ${description}`;
