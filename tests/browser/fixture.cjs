// A fresh, loopback-only page for each run. Never serve the real Supabase client or keys.
const http = require("node:http");
const path = require("node:path");
const { readFile } = require("node:fs/promises");

async function serveStudy() {
  const server = http.createServer(async (req, res) => {
    const file = new URL(req.url, "http://localhost").pathname;
    if (!/^\/(session\.html|css\/session\.css|js\/(?:session-page|study-[\w-]+)\.js|images\/[\w-]+\.(?:png|svg))$/.test(file)) {
      return res.writeHead(404).end();
    }
    const types = { html: "text/html", css: "text/css", js: "text/javascript", png: "image/png", svg: "image/svg+xml" };
    try {
      const data = await readFile(path.join(__dirname, "../..", file));
      res.writeHead(200, { "Content-Type": types[file.split(".").pop()] }).end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}/session.html`, close: () => server.close() };
}

// Run inside the browser in place of js/client.js. Keep study-store.js and all
// page logic intact. Send query parameters back to the in-memory test fixture.
function client() {
  return {
    auth: {
      getSession: () => window.mockQuery("session"),
      onAuthStateChange() {},
    },
    rpc: (name, args) => window.mockQuery(name, args),
    functions: { invoke: (name, { body }) => window.mockQuery(name, body) },
    from(name) {
      const query = { filters: [], order: [] };
      return {
        select(fields) { query.fields = fields; return this; },
        delete() { query.remove = true; return this; },
        insert(row) { query.insert = row; return this; },
        update(row) { query.update = row; return this; },
        eq(key, value) { query.filters.push([key, value]); return this; },
        is(key, value) { return this.eq(key, value); },
        order(key, { ascending = true } = {}) { query.order.push([key, ascending]); return this; },
        range(start, end) { query.range = [start, end + 1]; return this; },
        limit(n) { query.range = [0, n]; return this; },
        single() { query.single = true; return this; },
        then(resolve, reject) { window.mockQuery(name, query).then(resolve, reject); },
      };
    },
  };
}

const examples = [
  ["Quiero comprar fruta fresca.", "I want to buy fresh fruit."],
  ["Voy a comprar pan para todos.", "I'm going to buy bread for everyone."],
  ["¿Puedes comprar dos manzanas?", "Can you buy two apples?"],
  ["Prefiero comprar en el mercado.", "I prefer to shop at the market."],
  ["Necesito comprar más café.", "I need to buy more coffee."],
];
const questions = [
  ["How do you say “to buy” in Spanish?", "comprar"],
  ["Complete the sentence. Quiero ___ fruta.", "comprar"],
  ["Translate “I need to buy bread.”", "Necesito comprar pan."],
  ["What does “Voy a comprar café” mean?", "I am going to buy coffee."],
  ["Ask a friend to buy apples.", "¿Puedes comprar manzanas?"],
];
const glossary = {
  comprar: "to buy", mercado: "market", pan: "bread", manzanas: "apples", fruta: "fruit",
  mañana: "morning", fresco: "fresh", café: "coffee", flores: "flowers", casa: "home",
  quiero: "I want", voy: "I go", al: "to the", cada: "each", y: "and", para: "for",
  la: "the", dos: "two", el: "the", después: "afterwards", vuelvo: "I return", a: "to",
};

async function mockStudy(page, { seed = true, signedIn = true, allowed = true } = {}) {
  page.setDefaultTimeout(8000);
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (!["127.0.0.1", "localhost"].includes(url.hostname)) return route.abort();
    if (url.pathname === "/js/client.js") {
      return route.fulfill({ contentType: "text/javascript", body: `export const supabase = (${client})();` });
    }
    return route.continue();
  });
  const uuid = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
  const user = { id: uuid(0) };
  const db = {
    calls: [], user_languages: [], language_materials: [], material_sentences: [],
    study_words: [], study_grammar: [], generated_study_sessions: [],
    budget: { used: 0, limit: 30000, dailyUsed: 0, dailyLimit: 60000 },
  };
  let serial = 0;
  function add(table, values) {
    const row = { id: uuid(++serial), user_id: user.id, created_at: serial, ...values };
    db[table].push(row);
    return row;
  }

  function importLesson(p) {
    const deck = { user_language_id: p.p_language_id, translation_language: p.p_translation_language };
    const { id } = add("language_materials", {
      ...deck, title: p.p_title, source_word_count: p.p_words.reduce((sum, word) => sum + word.frequency, 0),
    });
    p.p_items.forEach(({ source, translation }, position) => add("material_sentences", {
      material_id: id, source_text: source, translation_text: translation, position,
    }));
    const created_at = serial;
    for (const word of p.p_words) {
      const match = db.study_words.find(row => row.user_language_id === deck.user_language_id &&
        row.translation_language === deck.translation_language && row.normalized_word === word.normalized_word);
      if (match) match.definition ??= word.definition;
      else add("study_words", { ...deck, ...word, created_at });
    }
    return id;
  }

  function generate(p) {
    const { action, userLanguageId, materialId, translationLanguage, wordIds, kind, options } = p;
    if (action === "translate") return { translations: p.positions.map(n => "English line " + n) };
    if (action === "lookup") return { definition: glossary[p.word.toLowerCase()], part_of_speech: "noun" };
    const words = wordIds.map(id => db.study_words.find(row => row.id === id));
    if (action === "define") {
      const missing = words.filter(row => !row.definition);
      for (const row of missing) row.definition = glossary[row.normalized_word];
      return { defined: missing.length };
    }
    if (action === "grammar") {
      const table = {
        columns: ["Person", "Present", "Past"].slice(0, 1 + options.tenses.length),
        rows: [["yo", "compro", "compré"], ["tú", "compras", "compraste"], ["él / ella", "compra", "compró"]]
          .map(row => row.slice(0, 1 + options.tenses.length)),
      };
      add("study_grammar", { word_id: words[0].id, kind, options, content_json: table });
      return { table, cached: false };
    }
    const items = action === "sentences"
      ? examples.map(([source, translation]) => ({ source, translation, focus: "comprar", wordId: words[0].id }))
      : questions.map(([question, answer]) => ({ question, answer }));
    const content_json = { action, translationLanguage, materialId, items };
    add("generated_study_sessions", { user_language_id: userLanguageId, content_json });
    return content_json;
  }

  if (seed) {
    const { id } = add("user_languages", { language_name: "Spanish" });
    const materialId = importLesson({
      p_language_id: id, p_title: "Una mañana en el mercado", p_translation_language: "English",
      p_items: [
        { source: "Cada mañana voy al mercado.", translation: "Every morning I go to the market." },
        { source: "Quiero comprar pan fresco y dos manzanas.", translation: "I want to buy fresh bread and two apples." },
        { source: "Voy a comprar fruta y flores para la casa.", translation: "I'm going to buy fruit and flowers for the house." },
        { source: "Después vuelvo a casa para el café.", translation: "Afterwards I go home for coffee." },
      ],
      p_words: Object.entries(glossary).map(([source_word, definition]) => ({
        source_word, normalized_word: source_word, definition, frequency: 1,
        part_of_speech: source_word === "comprar" ? "verb" : null,
      })),
    });
    for (const action of ["sentences", "questions"]) {
      generate({ action, userLanguageId: id, wordIds: [db.study_words[0].id], materialId, translationLanguage: "English" });
    }
    db.budget.used = db.budget.dailyUsed = 1240;
  }

  function run(name, query) {
    switch (name) {
      case "session": return { session: signedIn ? { user } : null };
      case "has_private_session_access": return allowed;
      case "study_token_status": return db.budget;
      case "import_study_material": return importLesson(query);
      case "generate-study-session":
        db.calls.push(query);
        db.budget.used += 240;
        db.budget.dailyUsed += 240;
        return { ...generate(query), budget: db.budget };
    }
    if (query.insert) add(name, query.insert);
    const fields = query.fields.split(",");
    let rows = db[name].filter(row => query.filters.every(([field, value]) => {
      const [key, child] = field.split("->>");
      return ((child ? row[key][child] : row[key]) ?? null) === value;
    }));
    if (query.insert) rows = rows.slice(-1);
    for (const [field, ascending] of query.order.reverse()) {
      rows.sort((a, b) => (a[field] > b[field] ? 1 : a[field] < b[field] ? -1 : 0) * (ascending ? 1 : -1));
    }
    if (query.range) rows = rows.slice(...query.range);
    if (query.remove) db[name] = db[name].filter(row => !rows.includes(row));
    if (query.update) rows.forEach(row => Object.assign(row, query.update));
    const data = rows.map(row => Object.fromEntries(fields.map(key => [key, row[key] ?? null])));
    return query.single ? data[0] : data;
  }

  await page.exposeFunction("mockQuery", (name, query) => ({ data: run(name, query), error: null }));
  return db;
}

module.exports = { mockStudy, serveStudy };
