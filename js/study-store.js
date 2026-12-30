import { supabase } from "./client.js";

async function result(request) {
  const { data, error } = await request;
  if (error) {
    if (error.code === "23505") throw new Error("This entry already exists. Open it to make changes.");
    if (["42P01", "PGRST202", "PGRST205"].includes(error.code)) {
      throw new Error("Private study needs the latest database migration. Please contact the site owner.");
    }
    throw new Error(error.code === "22023" ? error.message : "Could not access your study data. Check your connection and try again.");
  }
  return data;
}

// A single lesson can exceed PostgREST's default 1,000-row response limit.
async function pages(query) {
  const rows = [];
  const size = 500;
  for (;;) {
    const page = await result(query().range(rows.length, rows.length + size - 1));
    rows.push(...page);
    if (page.length < size) return rows;
  }
}

export async function authorize() {
  const { session } = await result(supabase.auth.getSession());
  if (!session) return null;
  if (!await result(supabase.rpc("has_private_session_access"))) {
    throw new Error("Private study is limited to approved accounts.");
  }
  return session.user.id;
}

export function watchAccount(userId) {
  supabase.auth.onAuthStateChange((_event, session) => {
    if (session?.user.id !== userId) location.replace("./session.html");
  });
}

export async function signOut() {
  await result(supabase.auth.signOut());
  localStorage.setItem("signed_out", "1");
  location.replace("./index.html");
}

export const tokenStatus = () => result(supabase.rpc("study_token_status"));

const WORD_FIELDS = "id,source_word,normalized_word,definition,part_of_speech,difficulty,reviewed_at";
export function studyStore(userId) {
  const owned = (table, fields) => supabase.from(table).select(fields).eq("user_id", userId);
  return {
    languages: () => result(owned("user_languages", "id,language_name").order("created_at", { ascending: false })),

    addLanguage: (language_name) => result(supabase.from("user_languages")
      .insert({ user_id: userId, language_name }).select("id,language_name").single()),

    deleteLanguage: id => result(supabase.from("user_languages").delete()
      .eq("user_id", userId).eq("id", id).select("id").single()),
    deleteLesson: id => result(supabase.from("language_materials").delete()
      .eq("user_id", userId).eq("id", id).select("id").single()),
    library: languageId => pages(() => owned("study_words", "source_word,definition,translation_language")
      .eq("user_language_id", languageId).order("normalized_word").order("id")),

    materials: (languageId) => pages(() => owned("language_materials", "id,title,translation_language,source_word_count")
      .eq("user_language_id", languageId).order("created_at", { ascending: false }).order("id")),

    importLesson: (languageId, title, translationLanguage, text, { items, words }) =>
      result(supabase.rpc("import_study_material", {
        p_language_id: languageId, p_title: title, p_translation_language: translationLanguage,
        p_text: text, p_items: items, p_words: words,
      })),

    lines: (materialId) => pages(() => owned("material_sentences", "source_text,translation_text,english_text,position")
      .eq("material_id", materialId).order("position")),

    words: (languageId, translationLanguage) => pages(() => owned("study_words", WORD_FIELDS)
      .eq("user_language_id", languageId).eq("translation_language", translationLanguage)
      .order("created_at", { ascending: false }).order("id")),

    addWord: (languageId, translationLanguage, word) => result(supabase.from("study_words")
      .insert({ user_id: userId, user_language_id: languageId, translation_language: translationLanguage, ...word })
      .select(WORD_FIELDS).single()),

    updateWord: (wordId, changes) => result(supabase.from("study_words").update(changes)
      .eq("id", wordId).eq("user_id", userId).select(WORD_FIELDS).single()),

    tables: (wordId) => result(owned("study_grammar", "kind,options,content_json")
      .eq("word_id", wordId).order("created_at", { ascending: false })),

    async latest(action, languageId, translationLanguage, materialId) {
      let query = owned("generated_study_sessions", "content_json")
        .eq("user_language_id", languageId).eq("content_json->>action", action)
        .eq("content_json->>translationLanguage", translationLanguage);
      query = materialId ? query.eq("content_json->>materialId", materialId) : query.is("content_json->>materialId", null);
      const rows = await result(query.order("created_at", { ascending: false }).limit(1));
      return rows[0]?.content_json?.items || [];
    },
  };
}

// This is the only path to a paid request. The caller must be a Generate or Translate button.
export async function generate(body, showBudget) {
  const { data, error } = await supabase.functions.invoke("generate-study-session", { body });
  const response = error?.context;
  const payload = response instanceof Response ? await response.json().catch(() => null) : data;
  if (payload?.budget) showBudget(payload.budget);
  else await tokenStatus().then(showBudget).catch(() => showBudget(null));
  if (error || payload?.error) throw new Error(payload?.error || "Generation failed. Check your connection and try again.");
  return data;
}
