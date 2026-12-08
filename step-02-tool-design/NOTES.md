Live MCP URL: https://learn-mcp-step-02.muhammadusman-khan.workers.dev/mcp

# Step 02: Designing Good Tools

Four tools for sales account notes (`list_notes`, `get_note`, `create_note`, `delete_note`), stored in Workers KV.

## Run, test, deploy

```bash
npm install
npm run typecheck
npm test
npm run dev
npx wrangler kv namespace create learn-mcp-step-02-notes   # put the id in wrangler.jsonc
npm run deploy
```

## Choices

- Notes live in KV, because a Worker's memory is not shared between copies and can vanish.
- KV is eventually consistent: a new note can take up to a minute to appear elsewhere.
- No sign-in yet (step 4 adds it), so anyone with the URL can read and delete notes. Use made-up data only.

## Reflection

- What I learned: I learned that a clear tool name and description help the AI pick the right tool.
- What was hard and how I got past it: At first Claude saved my note in its own memory, so I changed my settings and tried again until it used my server.
- What I will learn next on my own: I want to learn how notes are stored in Cloudflare KV.
