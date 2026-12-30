# Private study

## Study a lesson

1. Open **Start Private Session** in the study log. Choose a language at the top or add one by name. Use **My lessons** to revisit an import. The tab remembers the last language and lesson IDs when session storage is available.
2. Use **New lesson** to paste text, open a local file or load a direct HTTPS link. Review the text and choose the definition language. English is the starting default.
3. Open a word in the reader or in **Lesson words**. Type a definition or choose **Generate definition**, check it and save. Each defined word becomes a flashcard. The Generate button below the list fills up to 20 missing definitions in one batch. Selecting words limits that batch to the selection.
4. Check up to five words for **Sentences** or **Questions**. With no selection, the app uses the first five words in the lesson. Choose **Generate** for a fresh set. Returning to a lesson reopens its latest sets for free.
5. Click any word in a sentence. The focus word appears in bold purple. An inflection can open its original card and you can save the displayed form separately. Open a saved word to see its grammar tables. Conjugation starts with the present tense and accepts up to six comma-separated tenses. Use **Declension** for cases, **Word forms** for alternatives such as readings, or **Usage and patterns** for classifiers and register. Add a short instruction when needed.
6. In **Questions**, try to recall the answer before revealing an example. You can type or answer aloud. Each set mixes short answers, a gap to fill and translation in both directions. Your typed answers stay in the page.
7. In **Flashcards**, recall the meaning, reveal it and rate difficulty from 1 (easy) to 5 (very hard). Choosing a word lets you revisit and rerate it early. With no selection, reviews prioritize overdue and new cards in groups of up to ten. If none are due, you can still review.

Open **My words** for the full language list or flip through its flashcards. The × beside **My lessons** deletes the selected lesson and keeps the vocabulary. The language menu offers permanent deletion after two confirmations.

The simple schedule uses the last rating and review time. Ratings 1 through 5 correspond to 14 days, 7 days, 3 days, 1 day and 10 minutes respectively. It takes inspiration from the Anki manual on [active recall and spacing](https://docs.ankiweb.net/background.html) and [showing the answer before rating](https://docs.ankiweb.net/studying.html). The interface follows W3C guidance on [visible focus](https://www.w3.org/WAI/WCAG22/Understanding/focus-visible.html) and [target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html).

## Text and privacy

Use UTF-8 plain text, Markdown treated as text, or TSV. Each lesson may contain up to 48 KiB, 1,200 nonempty lines and 1,200 target words. Browser imports require an HTTPS text response with CORS permission and no redirects. A website that prevents browser access can still be used by pasting its text. The browser omits cookies and referrers when fetching a document. The external host receives the browser request. Supabase stores the lesson text.

Each line can be plain text or a pair. Use a pipe, a tab or `=>` as a separator. The old em dash and spaced hyphen separators also work.

```text
წყალი | water
პური => bread
წყალი მინდა. | I want water.
```

A sentence translation stays with that line. Only standalone word translations supply definitions directly. The browser uses Unicode word segmentation when available. Some languages and compounds may need manual corrections.

**Translate sentence** and **Translate whole lesson** send lines missing English translations to OpenAI. **Generate** actions also contact OpenAI. These can send the selected words, meanings, requested table options and short excerpts for definitions. The Edge Function uses the Responses API with `store: false`. Review the provider’s [data controls](https://platform.openai.com/docs/guides/your-data) before using sensitive text. Check generated meanings and grammar for errors.

The disabled donation box has no link, payment SDK, tracking, collection form or tax claims. Before enabling donations, review the applicable license, local fundraising and tax obligations, disclosures, privacy terms and payment provider requirements.

## Rollout

The migration changes write permissions. Coordinate these updates so older clients do not keep trying to write imports directly.

1. On a fresh project, run [the base schema](../supabase/private_sessions_schema.sql) in Supabase SQL Editor and then apply the migrations in filename order. On an existing installation with the base schema, apply [20261118000200_private_study.sql](../supabase/migrations/20261118000200_private_study.sql) once, followed by [lesson deletion](../supabase/migrations/20261118000300_private_lesson_delete.sql). The old attempt quota may stay in place. This version uses token limits instead.
2. Check that `private_session_access` has only the intended tester active. Use the account’s verified sign-in email. Keep access checks and row-level security enabled.
3. Set `OPENAI_API_KEY` in Supabase Edge Function secrets. Supabase provides `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`. Only the public URL and browser key belong in `js/constants.js`. The default is [GPT-5.4 mini](https://developers.openai.com/api/docs/models/gpt-5.4-mini). Remove an old `OPENAI_MODEL` override or set it to the intended Responses model with Structured Outputs support. An optional integer `OPENAI_MAX_TOKENS` of at least 16 can lower the per-response cap. A low value may truncate entire sets.
4. Deploy from the repository root with a linked Supabase project.

   ```sh
   supabase functions deploy generate-study-session
   ```

5. Publish the static site, including `session.html`, `app.html`, `css/session.css`, `images/study-landscape.svg` and the JavaScript modules. Verify approved access, import a small paired text and reopen it. The counter should still be unchanged. A live generation check consumes tokens.

## Storage and limits

- `language_materials`, `material_sentences` and `material_words` preserve imports. The authenticated `import_study_material` RPC validates ownership and saves all rows in one transaction.
- `study_words` has one entry per user, study language, definition language and normalized word. Reimports fill missing meanings and preserve edits and ratings. The migration keeps existing lessons and copies unambiguous standalone definitions. It leaves ambiguous meanings blank for review.
- `study_grammar` holds JSONB options and table content keyed by word, kind and options. Existing configurations reopen without a model call. New configurations create separate rows.
- `generated_study_sessions` holds sentence and question sets with the lesson ID and definition language. The browser reads the latest set of each kind.
- `study_token_reservations` accounts for requests across tabs. Server-side caps are **30,000 tokens per verified Supabase sign-in session** and **60,000 per account** each UTC day. Refreshing the page preserves the session. Signing in again still counts against the daily cap. Adjust both constants in `study_token_totals` via a new migration to change the policy.
- The server reserves a conservative input allowance plus the maximum output before making a request. It serializes reservations per account and settles with reported total usage, including incomplete responses. An unconfirmed request retains its reservation. Open the token counter to see the reserved amount separately from confirmed usage. A request can be refused with some tokens left if its full reservation would exceed a limit. Smaller selections reduce the reservation.

## Local checks

From the repository root, with Node 24, Playwright and Chromium for browser checks, and Deno 2 for the function, run the following commands. The browser fixture and Edge tests use simulated service responses.

```sh
node --test tests/*.test.mjs
node tests/browser/session-smoke.cjs
deno check supabase/functions/generate-study-session/index.ts
deno lint supabase/functions/generate-study-session
deno test supabase/functions/generate-study-session/study_test.ts
```

Run [the SQL tests](../supabase/tests/private_study.sql) on a disposable local database after the base schema and migrations. The test uses auth fixtures, switches roles and rolls back its data.
