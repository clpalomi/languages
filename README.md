# Languages
Language learning

## Legal
- License: [Business Source License 1.1](./LICENSE) (non-production). Production use requires a [Commercial License](./COMMERCIAL_LICENSE.md).

## Private sessions
- [Private-session design](./docs/private-sessions-redesign.md)
- For sentence practice, apply [the quota migration](./supabase/migrations/20261118000100_private_practice_quota.sql) before deploying the updated `generate-study-session` Edge Function. Each account gets five generation attempts per UTC day. Reviewing examples and entering answers run in the browser without additional model requests.

Apply the [private vocabulary migration](./supabase/migrations/20261118000200_private_vocabulary.sql) in one transaction after the base schema and quota migration. Redeploy `generate-study-session` and publish the updated session page together. The function now requires a lesson ID for practice and translation.

`language_words` holds one entry per language and normalized word. The migration copies existing words and a trigger keeps imported words available after lesson deletion. `material_words` tracks lesson occurrences. Deleting a private language cascades to its lessons, vocabulary and generated sessions. The separate study log and account-wide usage counters remain intact.

English translations supplied with lessons are reused. Missing English lines are translated in batches of up to 30, with a separate limit of 100 translation requests per account per UTC day. Generated translations stay in memory until the reader changes.

## Supabase block history table

The visualization now reads and writes `public.language_block_history` so every language session stores the exact block positions it added or removed. To create it, open the Supabase SQL editor and run the `language_block_history` section in [`supabase/private_sessions_schema.sql`](./supabase/private_sessions_schema.sql).

For historical `entries`, either let the app create missing rows the first time a language is saved or visualized, or generate a one-time seed SQL file with:

```bash
python3 scripts/generate_block_history_seed.py sessions.json > block_history_seed.sql
```

`sessions.json` should contain existing sessions with `user_id`, `language`, `date`, `minutes`, and optional `inserted_at`. Run the generated SQL once in Supabase so the random grid order is stored and future LIFO replays remain identical.
