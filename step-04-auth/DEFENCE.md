# Defence talking points (up to 5 minutes)

These are points to understand, not a script. Open each file, follow the code, and say it in your own words.

## 1. It works (under 1 minute)

In Claude, with the connector signed in: "Save a call note for Karachi Foods: they want a price list on Friday." Then "List my notes."

## 2. One tool, end to end: `create_note`

1. **Input.** `src/tools.ts` line 82: the tool takes customer, title, body and category. There is no company or user field.
2. **The gate.** `src/index.ts` line 85: `requireMcpAuth` checks the token is real, made for this server, not expired, and has the `notes` scope.
3. **Membership.** `src/index.ts` line 92: we ask D1 "is this user still in this company, and with what role?" This happens on every request.
4. **Identity.** `src/index.ts` line 99 passes user id, company id and role on. Line 16 checks their shape before any tool is registered.
5. **Write.** `src/tools.ts` line 98 calls `saveNote`. `src/notes.ts` lines 22 to 28 build the key `org:<orgId>:user:<userId>:note:<noteId>`.
6. **Answer.** `src/tools.ts` lines 100 and 101: a short sentence for the model, plus the note as structured data.

## 3. One tenant-isolation decision: the company comes from the token and is part of every key

- **Where the company comes from.** The user picks it when connecting. `src/auth.ts` line 133 (`consentReferenceId`) checks they belong to it. Line 145 puts it in the token as `org_id`, and checks again at every refresh.
- **What stops another company.** `src/notes.ts` line 22: every read, write, delete and list starts from the caller's own prefix. If Beta asks for Acme's note id, the key looked up is Beta's, so nothing is there. Line 49 checks the prefix again when listing, because the cursor comes from the model.
- **The test that proves it.** `test/tenancy.test.ts` line 58, "hides a note from another company": Beta's admin cannot list, read, delete or open Acme's note. Line 67 does the same for one person who is in both companies. Line 205 shows a removed member gets 401 and cannot refresh.
- **To show it live.** Run `npx vitest run test/tenancy.test.ts`.

## 4. One change you made

This must be your own. Say what you asked Claude to change, refused or fixed, and why. If you want to look at places where the first design was changed, read these and check you agree:

- The design reused a fixed id for personal companies. That could put a removed person back into one. Now the id is random (`src/identity.ts`, `ensureCompany`).
- Step 3's list-changed notification was shared by all callers, so it was removed (`src/index.ts`, line 22).
- Better Auth's extra endpoints are blocked, because a member could read invitation ids (`src/index.ts`, line 52).

## Questions you may be asked

- **Why is the role not in the token?** A token lives for an hour. Reading the role from D1 means a demotion works on the next call.
- **Why KV for notes and D1 for sign-in?** D1 holds only auth data. Notes stay in KV, as in steps 2 and 3.
- **What can an admin not do?** Read another person's notes.
- **What is weak here?** Emails are not verified, so an invitation link must be sent privately.
