// The skills this server offers, built for one request's tenant. The SDK's
// extension handles skills/list, skills/get and the skill:// reads; this file
// decides what each caller gets. Add or change a skill in this folder.
import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { skillEntry, SkillsExtension, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import { readPlaybook } from "../playbook";
import { UNAVAILABLE } from "../reply";
import type { Tenant } from "../tenant/context";
import { renderPlaybook } from "./company-playbook/render";
import monthlySalesReview from "./monthly-sales-review/SKILL.md";

// No company id in a URI: the token alone decides whose playbook is served, so
// there is no other company's address to guess.
export const SKILL_URIS = {
  "monthly-sales-review": "skill://monthly-sales-review/SKILL.md",
  "company-playbook": "skill://company-playbook/SKILL.md",
} as const;
type SkillName = keyof typeof SKILL_URIS;
const NAMES = Object.keys(SKILL_URIS) as SkillName[];

function skillsFor(tenant: Tenant): SkillSource {
  async function markdown(name: SkillName): Promise<string> {
    if (name === "monthly-sales-review") return monthlySalesReview;
    // Straight from Postgres, never a cache: list, get and read are separate
    // requests, and a stale copy on one would not match another's digest.
    const playbook = await readPlaybook(tenant);
    // An error, never an empty playbook that would look like the company's own.
    if (!playbook) throw new ProtocolError(ProtocolErrorCode.InternalError, UNAVAILABLE);
    return renderPlaybook(playbook);
  }
  // The digest and size are computed from the very bytes a read returns.
  const entry = async (name: SkillName) => skillEntry(name, { "SKILL.md": await markdown(name) });
  const named = (uri: string) => NAMES.find((name) => SKILL_URIS[name] === uri);

  return {
    list: async () => ({ skills: await Promise.all(NAMES.map(entry)) }),
    get: async (uri) => {
      const name = named(uri);
      return name && entry(name);
    },
    read: async (uri) => {
      const name = named(uri);
      return name && { text: await markdown(name), mimeType: "text/markdown" };
    },
  };
}

export function registerSkills(server: McpServer, tenant: Tenant): void {
  new SkillsExtension({
    source: skillsFor(tenant),
    // Private for every skill, so no shared cache can hand one company's answer
    // to another. ttl 0: an admin's change is seen on the next request.
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  }).attach(server);
}
