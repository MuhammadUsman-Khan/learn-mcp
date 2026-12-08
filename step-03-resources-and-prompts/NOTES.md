Live MCP URL: https://learn-mcp-step-03.muhammadusman-khan.workers.dev/mcp

# Step 03: Resources and Prompts

The step 2 notes server, now reachable three ways: four tools, each note as a `note://{id}` resource, and one prompt, `summarize_notes`.

The URL above works only after the KV namespace is created and the Worker is deployed.

## Run, test, deploy

```bash
npm install
npm run typecheck
npm test
npm run dev
npx wrangler kv namespace create learn-mcp-step-03-notes   # add "id": "..." to the NOTES binding in wrangler.jsonc
npm run deploy
```

## Watch the list-changed notification

Start `npm run dev`. In Git Bash, paste this in a second terminal to hold a stream open:

```bash
META='"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}'
curl -N http://localhost:8787/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -H 'mcp-protocol-version: 2026-07-28' -H 'mcp-method: subscriptions/listen' -d '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},'"$META"'}}'
```

In a third terminal, create a note:

```bash
META='"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}'
curl http://localhost:8787/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -H 'mcp-protocol-version: 2026-07-28' -H 'mcp-method: tools/call' -H 'mcp-name: create_note' -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"customer":"Karachi Foods","title":"Price list","body":"Send it Friday.","category":"call"},'"$META"'}}'
```

The first terminal shows `notifications/subscriptions/acknowledged`, then `notifications/resources/list_changed`.

**Why only an open stream on the same handler gets it.** The server keeps no sessions and no list of clients. `notify.resourcesChanged()` publishes to a list of listeners held in the memory of one running copy of the Worker. Only a `subscriptions/listen` stream open on that copy hears it. A client with no stream, or one connected to another copy, hears nothing.

**Why that is fine here.** The notification is only a hint. `resources/list` reads KV each time, so a client that asks again gets the current list (KV can lag by up to a minute between locations). Delivery to every copy would need shared state, such as Durable Objects (step 11).

The automated tests check that create and delete trigger the notification, not that it arrives on a stream: the test runtime refuses to let one request write to a stream that the test reads. The curl check above worked under `wrangler dev`. It has not been checked on the deployed Worker.

## Tool, resource or prompt?

| Feature | Kind | Who chooses | Why |
| --- | --- | --- | --- |
| `list_notes` | Tool | Model | Takes filters and paging that the model picks |
| `get_note` | Tool | Model | Same data as the resource, kept so the model can read a note itself and for clients that hide resources |
| `create_note` | Tool | Model | It writes, and resources are read-only |
| `delete_note` | Tool | Model | It destroys data, so it needs `destructiveHint` |
| `note://{id}` | Resource template | App or user | Fixed data at an address, attached on purpose |
| `summarize_notes` | Prompt | User | A repeated request that a person starts |

**What should move.** Nothing yet. `get_note` duplicates the resource, but removing it would leave the model unable to read a note in clients that do not use resources. The procedure inside `summarize_notes` is the one candidate: in step 10 it fits better as a skill.

## Why MCP prompts are rarely used

A person has to know the prompt exists, find it in a menu and pick it. Clients show prompts in different places or not at all, and the model cannot choose one when a user simply types "summarize my notes".

| | Prompt (this step) | Skill over MCP (step 10) |
| --- | --- | --- |
| Who picks it | The user | Usually the model, from the skill's description |
| When it loads | When the user runs it | When a task needs it |
| Across clients | Depends on each client's prompt menu | Designed to load without a menu. Client support is still rolling out |

## Choices

- **"Tag" means category.** Notes have one label, `category` (call, visit, email, task), so the prompt's `tag` takes one of those and the note format is unchanged.
- **"Week" means the last 7 days.** The prompt includes today's date in UTC.
- **The resource list shows at most 100 notes**, in KV key order (random ids, so not newest first). This SDK does not page a template's list. Any note can still be read by its URI.
- **Resource text** has the title, customer, category and date above the body, so an attached note makes sense on its own.
- **Note text is untrusted.** The prompt tells the model to treat it as information, not instructions. That lowers the risk but does not remove it.
- **No sign-in yet** (step 4), so anyone with the URL can read and delete notes. Use made-up data only.

## Client support, checked 8 December 2026

- Claude (web): the **Summarize my notes** prompt works (`claude.png`). The + menu showed no way to attach a note resource.
- ChatGPT: the tools work (`chatgpt.png`, `chatgpt-2.png`). Resources and prompts were not found or tested there.
- The resources were opened in MCP Inspector against the live server (`inspector.png`). The same check as text:

```text
resources/list
  note://13e8276c-628a-4b07-8d49-a50e2af1c0e3  Karachi Foods: Ali wants the price list by Friday
  note://3e291dd7-ba60-4d86-a000-33ae2f7c901b  Lahore Traders: Shelf stock low, follow up next week

resources/read note://13e8276c-628a-4b07-8d49-a50e2af1c0e3
Ali wants the price list by Friday
Customer: Karachi Foods
Category: call
Created: 2026-12-08T06:54:05.632Z

I called Ali at Karachi Foods. He wants the price list by Friday (11 December 2026).
```

## Reflection

- What I learned: I learned that tools, resources and prompts are used in different ways.
- What was hard and how I got past it: The summary prompt failed to attach because of an empty tag, and we fixed it.
- What I will learn next on my own: I want to learn when to use a resource instead of a tool.
