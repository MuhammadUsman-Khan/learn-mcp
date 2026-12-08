Live MCP URL: https://learn-mcp-step-01.muhammadusman-khan.workers.dev/mcp

# Step 01: Hello World

A stateless remote MCP server on Cloudflare Workers with two read-only tools: `greet` and `get_time`.

## Run, test, deploy

```bash
npm install
npm run typecheck
npm test
npm run dev       # http://localhost:8787/mcp
npx wrangler login
npm run deploy
```

## Choices

- A new `McpServer` is built for every request, so callers never share state.
- `get_time` answers an unknown time zone with a tool error that says how to fix it.

## Reflection

- What I learned: I learned how to put a small MCP server online and use it from Claude and ChatGPT.
- What was hard and how I got past it: My web address was confusing at first, so I changed my Cloudflare subdomain to my GitHub username.
- What I will learn next on my own: I want to understand how the code of a tool works, starting with `greet`.
