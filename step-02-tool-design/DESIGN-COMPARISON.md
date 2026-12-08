# A bad tool and a good one

`src/bad-tool.example.ts` against `create_note` in `src/tools.ts`.

| | `process` (bad) | `create_note` (good) |
| --- | --- | --- |
| Name | Says nothing, so a search for "note" never finds it | Uses the user's own word |
| Description | None: the model has to guess | Says what it does and when to use it |
| Input | One unlimited string | Named fields with length limits and a category enum |
| Storage | Caller's text becomes the key, so it can overwrite anything | Server creates the id and key |
| Result | "ok" | The saved note and its id, ready for the next call |
| Hints | None | States that it writes but destroys nothing |
