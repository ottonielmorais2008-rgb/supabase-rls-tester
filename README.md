# Supabase RLS Tester

**Live demo:** https://supabase-rls-tester.vercel.app
[![CI](https://github.com/ottonielmorais2008-rgb/supabase-rls-tester/actions/workflows/ci.yml/badge.svg)](https://github.com/ottonielmorais2008-rgb/supabase-rls-tester/actions/workflows/ci.yml)

![The Supabase RLS Tester: a pass/fail matrix for a leaky table, Gemini's explanation and suggested fix, and an all-green owner-only table](docs/screenshot.png)

A small app that checks whether Supabase Row Level Security (RLS) really keeps users out of each other's data. It signs in as an **anonymous visitor**, as **user A** (the owner of a note) and as **user B** (another user), tries to **read, insert, update and delete** user A's note, and shows a pass/fail matrix of expected versus actual access. For every failure, Gemini explains in plain English what went wrong and suggests the SQL policy that fixes it.

It runs only against its own demo Supabase project, with two demo tables:

| Table | RLS setup | Result |
| --- | --- | --- |
| `broken_notes` | RLS is enabled, but a single policy uses `using (true) with check (true)` for every role | 8 of 12 checks fail: anonymous visitors and user B can read, create, change and delete user A's note |
| `fixed_notes` | One policy per operation, for signed-in users only, each comparing `owner_id` with `auth.uid()` | 12 of 12 checks pass |

## Why

"RLS is on" is easy to check and easy to get wrong: a table with RLS enabled and a permissive policy is as open as a table without RLS. The only way to know is to try the request as someone who should be refused.

Two posts on X make this point:

- [@WasimShips](https://x.com/WasimShips/status/2127802497465024706), in a checklist for shipping vibe-coded apps: "Never put a Supabase service_role key in client code" and "Test Row Level Security as a different user, not just yourself".
- [@Akshad_exe](https://x.com/Akshad_exe/status/2125983281216626857) writes that "Security audits of thousands of vibe-coded apps (Lovable, Bolt, etc.) found nearly 60% had critical flaws and 400+ leaked secrets", and the first item on the checklist is to turn on Supabase RLS and test every table logged out and as another user.

This app automates exactly that check for a demo schema.

## How it works

1. **Run the tests** calls `POST /api/run`, a Vercel serverless function.
2. The function signs in the two demo accounts with Supabase Auth (sessions are cached while the function stays warm) and uses the public anon key for the anonymous role.
3. For each table, role and operation it creates a fresh fixture note **as user A**, makes the attempt as the role under test through the PostgREST API, and then checks the effect **as user A**: is the new note there, did the text change, is the note gone? Reading the result instead of trusting the status code matters because PostgREST answers an update or delete blocked by RLS with a normal success and zero affected rows.
4. Every note created during the run is deleted at the end, so the demo tables stay empty.
5. The browser compares each result with the owner-only expectation (only user A may touch user A's note) and draws the matrix. Each cell also shows the raw HTTP evidence, such as `HTTP 403 (42501)` or `HTTP 200, 0 rows`.
6. **Explain with AI** sends the failed checks to `POST /api/explain`. The function adds the table's real policy SQL, asks Gemini (`gemini-3.5-flash-lite`, free tier) for JSON, validates it with Zod and keeps only explanations for the failures that were sent. If Gemini is busy it retries, and if it still has no usable answer the app shows a clearly labelled built-in explanation instead.

### Secrets

- The demo accounts are throwaway test users seeded only in the demo project. Their credentials, the anon key and the Gemini key are Vercel environment variables, read only by the serverless functions. Nothing secret is in this repository or in the browser bundle.
- No service role key is used anywhere. User A creates, verifies and cleans up the fixtures with its own permissions.
- The suggested SQL is displayed, never executed.

## Tech

- React 19, TypeScript, Vite
- Supabase (Postgres, Auth, PostgREST) with the schema and policies in [`supabase/migrations`](supabase/migrations)
- Vercel serverless functions, Google Gemini (free tier), Zod
- Vitest unit tests for the expectation and matrix logic, the probe runner against an in-memory fake of Supabase, cleanup, the policy SQL staying in sync with the migration, and the Gemini handling (valid reply, wrong shape, retry after 503, fallback, key sent in a header) with mocked responses
- GitHub Actions: lint, typecheck, test and build on every push and pull request

```
src/lib/matrix.ts      Roles, operations, owner-only expectation, pass/fail, summaries
src/lib/probe.ts       Demo sign-in, PostgREST calls, fixtures, verification and cleanup
src/lib/explain.ts     Gemini prompt, Zod validation, built-in fallback explanation
src/lib/policies.ts    The demo tables' policy SQL and the owner-only fix template
src/lib/api.ts         /api/run and /api/explain handlers with rate limits
server/                Vercel function entry points (bundled into api/ by esbuild)
supabase/migrations/   Tables and RLS policies of the demo project
tests/                 Vitest tests
```

## Limits

- It tests one fixed demo schema, not your project. To use the idea elsewhere, point the probe at your own tables and accounts in a test project.
- The expectation is owner-only. Tables that are meant to be public or shared need different rules.
- Verification relies on user A being able to read and delete its own notes. If the owner is blocked, the cells say so as errors instead of guessing.
- AI explanations can be wrong. Read the suggested SQL before running it anywhere.

## Running it yourself

Requires Node.js 20.9+ and a Supabase project.

1. Apply `supabase/migrations/*.sql` to the project.
2. Create two test users in Supabase Auth.
3. Copy `.env.example` to `.env` and fill in the project URL, anon key and the two test accounts. `GEMINI_API_KEY` is optional; without it the app uses the built-in explanations.

```bash
npm install
npm test
npm run dev
```

## License

[MIT](LICENSE)
