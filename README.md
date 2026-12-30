# Languages
Language learning

## Legal
- License: [Business Source License 1.1](./LICENSE) (non-production). Production use requires a [Commercial License](./COMMERCIAL_LICENSE.md).

## Private sessions

The [private study guide](./docs/private-sessions-redesign.md) covers lesson formats, vocabulary, grammar, recall practice, token budgets and testing.

For an existing installation, apply [the private study migration](./supabase/migrations/20261118000200_private_study.sql) followed by [lesson deletion](./supabase/migrations/20261118000300_private_lesson_delete.sql), deploy the updated `generate-study-session` Edge Function, then publish the static files together. Fresh installations also need the base schema first. Keep the OpenAI key and Supabase service role in the Edge Function environment.

My words combines all definition languages for the current language. Deleting a lesson preserves study words and review history. Deleting a private language removes its lessons, vocabulary, grammar and practice records. The separate study log and account-wide token usage remain intact.

Translation reuses supplied English lines. Missing translations use the existing token budget in batches of up to 20 lines and remain available until the lesson changes.

## Supabase block history table

The visualization now reads and writes `public.language_block_history` so every language session stores the exact block positions it added or removed. To create it, open the Supabase SQL editor and run the `language_block_history` section in [`supabase/private_sessions_schema.sql`](./supabase/private_sessions_schema.sql).

For historical `entries`, either let the app create missing rows the first time a language is saved or visualized, or generate a one-time seed SQL file with:

```bash
python3 scripts/generate_block_history_seed.py sessions.json > block_history_seed.sql
```

`sessions.json` should contain existing sessions with `user_id`, `language`, `date`, `minutes`, and optional `inserted_at`. Run the generated SQL once in Supabase so the random grid order is stored and future LIFO replays remain identical.
