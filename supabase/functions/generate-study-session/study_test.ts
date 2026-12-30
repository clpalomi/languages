import assert from "node:assert/strict";
import { handleStudyRequest } from "./study.ts";

const userId = crypto.randomUUID();
const userLanguageId = crypto.randomUUID();
const materialId = crypto.randomUUID();
const sessionId = crypto.randomUUID();
const jwt = "test." + btoa(JSON.stringify({ session_id: sessionId })) + ".signature";
const saved = { id: crypto.randomUUID(), source_word: "ser", definition: "to be", part_of_speech: "verb" };
const missing = { id: crypto.randomUUID(), source_word: "casa", definition: null, part_of_speech: null };
const wordIds = [saved.id];
const definition = { definition: "house", part_of_speech: "noun" };
const grammar = { action: "grammar", wordIds, kind: "conjugation" };
const table = { columns: ["Person", "Present"], rows: [["yo", "soy"]] };
const budget = { used: 145, limit: 30000, dailyUsed: 145, dailyLimit: 60000 };

const env = new Map([
  ["SUPABASE_URL", "https://test.supabase.co"],
  ["SUPABASE_ANON_KEY", "anon"],
  ["SUPABASE_SERVICE_ROLE_KEY", "service"],
  ["OPENAI_API_KEY", "api-key"],
]);

// Exercise the real Supabase client and Edge handler against an in-memory transport.
async function run(body: object, options: {
  output?: unknown;
  cached?: boolean;
  allowed?: boolean;
  quota?: boolean;
  authorized?: boolean;
  badAuth?: boolean;
  noMaterial?: boolean;
  outsideLesson?: boolean;
  incomplete?: boolean;
  apiFailure?: boolean;
} = {}) {
  const calls: { path: string; payload: Record<string, unknown>; url: URL; auth: string | null }[] = [];
  const respond = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname.split("/").at(-1)!;
    const auth = new Headers(init?.headers).get("authorization");
    const payload = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ path, payload, url, auth });
    switch (path) {
      case "user":
        return options.badAuth
          ? Response.json({ message: "Invalid JWT" }, { status: 401 })
          : Response.json({ id: userId });
      case "has_private_session_access":
        return Response.json(options.allowed !== false);
      case "user_languages":
        return Response.json({ language_name: "Spanish" });
      case "language_materials":
        return Response.json(options.noMaterial ? null : { source_text: "Mi casa es nueva." });
      case "material_sentences":
        return Response.json([{ position: 0, source_text: "Mi casa es nueva." }]);
      case "material_words":
        return Response.json(options.outsideLesson ? [] : [{ normalized_word: "ser" }, { normalized_word: "casa" }]);
      case "study_words": {
        const ids = url.searchParams.get("id") || "";
        return Response.json([saved, missing].filter((w) => ids.includes(w.id)).map(w => ({ ...w, normalized_word: w.source_word })));
      }
      case "study_grammar":
        if (init?.method === "POST") return new Response(null, { status: 201 });
        return Response.json(options.cached ? [{ content_json: table }] : []);
      case "generated_study_sessions":
        return new Response(null, { status: 201 });
      case "study_token_status":
        return Response.json(budget);
      case "reserve_study_tokens":
        return Response.json(options.quota === false ? null : "reservation");
      case "settle_study_tokens":
        return new Response(null, { status: 204 });
      case "save_study_definitions":
        return Response.json(1);
      case "responses":
        if (options.apiFailure) return new Response("Private upstream error", { status: 500 });
        return Response.json({
          usage: { total_tokens: 145 },
          status: options.incomplete ? "incomplete" : "completed",
          output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(options.output) }] }],
        });
      default:
        return new Response(null, { status: 400 });
    }
  };
  const request = new Request("https://test.supabase.co/functions/v1/generate-study-session", {
    method: "POST",
    headers: options.authorized === false ? {} : { Authorization: "Bearer " + jwt },
    body: JSON.stringify({ userLanguageId, ...body }),
  });
  const send: typeof fetch = (input, init) => Promise.resolve(respond(input, init));
  const response = await handleStudyRequest(request, env, send);
  return {
    status: response.status,
    data: await response.json(),
    calls,
    byPath: (path: string) => calls.filter((call) => call.path === path),
  };
}

Deno.test("rejects missing/invalid credentials and non-allow-listed users", async () => {
  for (
    const [options, status] of [[{ authorized: false }, 401], [{ badAuth: true }, 401], [
      { allowed: false },
      403,
    ]] as const
  ) {
    const result = await run(grammar, options);
    assert.equal(result.status, status);
    assert.equal(result.byPath("reserve_study_tokens").length, 0);
  }
});

Deno.test("bounds study data and rejects unknown words and lessons before any charge", async () => {
  for (
    const input of [
      { action: "lookup", word: "x".repeat(129) },
      { action: "define", wordIds: Array.from({ length: 21 }, () => crypto.randomUUID()) },
      { action: "questions", wordIds: [saved.id, saved.id] },
      { action: "sentences", wordIds: [crypto.randomUUID()] },
      { action: "questions", wordIds, materialId },
      { ...grammar, options: { detail: "x".repeat(101) } },
    ]
  ) {
    const result = await run(input, { noMaterial: true });
    assert.equal(result.status, 400);
    assert.equal(result.byPath("reserve_study_tokens").length, 0);
  }
  assert.equal((await run({ ...grammar, extra: "a".repeat(17000) })).status, 413);
});

Deno.test("lookup reserves for the authenticated session, charges once, and never saves", async () => {
  const result = await run({ action: "lookup", word: "casa", sessionId: crypto.randomUUID() }, { output: definition });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.deepEqual(result.data, { ...definition, budget });
  assert.deepEqual(result.calls.map((call) => call.path), [
    "user",
    "has_private_session_access",
    "user_languages",
    "reserve_study_tokens",
    "responses",
    "settle_study_tokens",
    "study_token_status",
  ]);
  const [reservation] = result.byPath("reserve_study_tokens");
  const [model] = result.byPath("responses");
  assert.equal(reservation.auth, "Bearer service");
  assert.equal(reservation.payload.p_session_id, sessionId);
  assert.equal(reservation.payload.p_user_id, userId);
  assert.ok(Number(reservation.payload.p_tokens) > Number(model.payload.max_output_tokens));
  assert.deepEqual(result.byPath("settle_study_tokens")[0].payload, { p_reservation_id: "reservation", p_tokens: 145 });
  assert.equal(model.payload.model, "gpt-5.4-mini");
  assert.equal(model.payload.store, false);
  assert.equal(model.url.href, "https://api.openai.com/v1/responses");
  assert.equal(model.auth, "Bearer api-key");
});

Deno.test("quota denials block the API and ambiguous failures retain the reservation", async () => {
  const blocked = await run(grammar, { quota: false });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.byPath("responses").length, 0);
  assert.deepEqual(blocked.data.budget, budget);
  const failed = await run(grammar, { apiFailure: true });
  assert.equal(failed.status, 502);
  assert.equal(failed.byPath("responses").length, 1);
  assert.equal(failed.byPath("settle_study_tokens").length, 0);
  assert.doesNotMatch(failed.data.error, /Private upstream/);
});

Deno.test("definition generation skips existing definitions and uses the owned lesson", async () => {
  const skipped = await run({ action: "define", wordIds });
  assert.equal(skipped.data.defined, 0);
  assert.equal(skipped.byPath("responses").length, 0);
  const result = await run({ action: "define", wordIds: [saved.id, missing.id], materialId }, {
    output: { items: [{ index: 1, ...definition }] },
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.defined, 1);
  assert.deepEqual(result.byPath("save_study_definitions")[0].payload, {
    p_user_id: userId,
    p_language_id: userLanguageId,
    p_translation_language: "English",
    p_words: [{ id: missing.id, ...definition }],
  });
  const input = JSON.parse(String(result.byPath("responses")[0].payload.input));
  assert.deepEqual(input.words, [{ index: 1, word: "casa", context: "Mi casa es nueva." }]);
  assert.equal(result.byPath("language_materials")[0].url.searchParams.get("user_id"), "eq." + userId);
});

Deno.test("grammar uses the same normalized options for reads and writes, and cache hits are free", async () => {
  const cached = await run(grammar, { cached: true });
  assert.deepEqual(cached.data, { table, cached: true, budget });
  assert.equal(cached.byPath("reserve_study_tokens").length, 0);
  const generated = await run({ ...grammar, options: { tenses: ["Present", " Present "] } }, { output: table });
  assert.deepEqual(generated.data, { table, cached: false, budget });
  const [read, write] = generated.byPath("study_grammar");
  assert.deepEqual(write.payload, {
    user_id: userId,
    word_id: saved.id,
    kind: "conjugation",
    options: { tenses: ["Present"], detail: "" },
    content_json: table,
  });
  assert.equal(read.url.searchParams.get("options"), "eq." + JSON.stringify(write.payload.options));
});

Deno.test("accounts for usage even when outputs are incomplete or invalid, with no write", async () => {
  for (const options of [{ incomplete: true, output: table }, { output: { ...table, rows: [["x", "y", "z"]] } }]) {
    const result = await run(grammar, options);
    assert.equal(result.status, 502);
    assert.equal(result.byPath("settle_study_tokens").length, 1);
    assert.equal(result.byPath("study_grammar").length, 1);
    assert.deepEqual(result.data.budget, budget);
  }
});

Deno.test("saves five contextual examples or retrieval questions scoped to the lesson", async () => {
  for (const action of ["sentences", "questions"]) {
    const items = Array.from(
      { length: 5 },
      (_, i) =>
        action === "sentences"
          ? { index: 1, source: "Soy el número " + i, focus: "Soy", translation: "I'm number " + i }
          : { question: "¿Quién es el número " + i + "?", answer: "Soy yo." },
    );
    const output = action === "questions"
      ? {
        shortAnswer: items[0],
        fillInTheBlank: items[1],
        toStudyLanguage: items[2],
        fromStudyLanguage: items[3],
        extra: items[4],
      }
      : { items };
    const result = await run({ action, wordIds, materialId }, { output });
    assert.equal(result.status, 200);
    const expected = action === "sentences"
      ? items.map(({ source, focus, translation }) => ({ source, focus, translation, wordId: saved.id }))
      : items;
    assert.deepEqual(result.byPath("generated_study_sessions")[0].payload.content_json, {
      action,
      materialId,
      translationLanguage: "English",
      items: expected,
    });
    assert.deepEqual(result.data.items, expected);
  }
});

Deno.test("invalid focus or omitted words never reach the saved practice set", async () => {
  const sentence = { index: 1, source: "Soy yo.", translation: "It's me.", focus: "Soy" };
  for (
    const options of [
      { ids: wordIds, item: { ...sentence, focus: "absent" } },
      { ids: [saved.id, missing.id], item: sentence },
    ]
  ) {
    const result = await run({ action: "sentences", materialId, wordIds: options.ids }, {
      output: { items: Array(5).fill(options.item) },
    });
    assert.equal(result.status, 502);
    assert.equal(result.byPath("generated_study_sessions").length, 0);
    assert.equal(result.byPath("settle_study_tokens").length, 1);
  }
});

Deno.test("translates stored lines and rejects invalid positions before charging", async () => {
  const input = { action: "translate", materialId, positions: [0] };
  const output = { translations: ["My house is new."] };
  const result = await run(input, { output });
  assert.deepEqual(result.data.translations, output.translations);
  const invalid = await run({ ...input, positions: [2] });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.byPath("reserve_study_tokens").length, 0);
});

Deno.test("words outside the current lesson cannot generate sentences", async () => {
  const result = await run({ action: "sentences", materialId, wordIds }, { outsideLesson: true });
  assert.equal(result.status, 400);
  assert.equal(result.byPath("reserve_study_tokens").length, 0);
});
