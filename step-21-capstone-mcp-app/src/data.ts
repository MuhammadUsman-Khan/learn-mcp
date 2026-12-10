// Text people typed, quoted as JSON that cannot break out of its block.
// JSON.stringify already escapes newlines and quotes. These are escaped too:
// backticks could close a fence, "<" could open a tag, and invisible characters
// could hide text from the person reading it.
const RISKY = /[`<\u2028\u2029\p{Cf}]/gu;
const escape = (found: string) =>
  Array.from({ length: found.length }, (_, i) => "\\u" + found.charCodeAt(i).toString(16).padStart(4, "0")).join("");

export const asData = (value: unknown) => JSON.stringify(value, null, 2).replace(RISKY, escape);
