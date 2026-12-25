import { normalizeWord } from "./study-material.js";
import { $, button, element, notify, openDialog, run } from "./study-ui.js";

const kinds = { conjugation: "Conjugation", declension: "Declension", forms: "Word forms", usage: "Usage" };

function showTable({ columns, rows }) {
  const table = element("table");
  const heading = table.createTHead().insertRow();
  for (const label of columns) {
    const cell = element("th", label);
    cell.scope = "col";
    cell.dir = "auto";
    heading.append(cell);
  }
  const body = table.createTBody();
  for (const values of rows) {
    const row = body.insertRow();
    for (const value of values) {
      const cell = row.insertCell();
      cell.dir = "auto";
      cell.textContent = value;
    }
  }
  $("#table-result").replaceChildren(table);
  table.scrollIntoView({ block: "nearest" });
}

function options() {
  const kind = $("#kind").value;
  const tenses = kind === "conjugation"
    ? [...new Set($("#tenses").value.split(",").map(item => item.trim()).filter(Boolean))] : [];
  if (kind === "conjugation" && !tenses.length) tenses.push("Present");
  return { kind, options: { tenses, detail: $("#detail").value.trim() } };
}

export function wordEditor({ store, lesson, request, onSaved }) {
  let word, context, part, tables;

  function matchingTable() {
    const { kind, options: current } = options();
    return tables.find(t => t.kind === kind && t.options.detail === current.detail &&
      JSON.stringify(t.options.tenses) === JSON.stringify(current.tenses));
  }

  function syncOptions() {
    $("#tense-label").hidden = $("#kind").value !== "conjugation";
    $("#make-table span").textContent = matchingTable() ? "Open saved table" : "Generate table";
    $("#table-result").replaceChildren();
  }

  function renderTables() {
    $("#saved-tables").replaceChildren(...tables.map(t => {
      const label = [kinds[t.kind] || t.kind, ...(t.options.tenses || []), t.options.detail].filter(Boolean).join(" · ");
      return button(label, () => {
        $("#kind").value = t.kind;
        $("#detail").value = t.options.detail || "";
        $("#tenses").value = (t.options.tenses || []).join(", ") || "Present";
        syncOptions();
        showTable(t.content_json);
      });
    }));
    syncOptions();
  }

  function updateFields() {
    $("#word-heading").textContent = word?.source_word || "Add word";
    $("#new-word-label").hidden = !!word;
    $("#new-word").required = !word;
    $("#save-word").textContent = word ? "Save changes" : "Add word";
    $("#grammar").hidden = !word;
    $("#save-hint").hidden = !!word;
    $("#definition-label").textContent = [lesson().translation + " definition", part].filter(Boolean).join(" · ");
    $("#lookup").hidden = Boolean(word?.definition);
  }

  function open(entry, text = "", source = "") {
    const { language, byKey } = lesson();
    const key = normalizeWord(text, language.language_name);
    word = byKey.get(key) || entry;
    context = source;
    part = word?.part_of_speech || null;
    tables = [];
    $("#new-word").value = word ? "" : text;
    $("#definition").value = word?.definition || "";
    $("#grammar-form").reset();
    $("#kind").value = /^(noun|adjective|pronoun)$/i.test(part) ? "declension" : "conjugation";
    $("#surface").hidden = !word || !text || word.normalized_word === key;
    $("#surface").textContent = "Add “" + text + "” as a separate word";
    $("#surface").onclick = () => open(null, text, source);
    updateFields();
    renderTables();
    openDialog("#word-dialog");
    if (word) {
      run("", async () => {
        tables = await store.tables(word.id);
        renderTables();
      });
    } else if (!text) $("#new-word").focus();
    else $("#definition").focus();
  }

  function values() {
    const { language, byKey } = lesson();
    const source_word = word?.source_word || $("#new-word").value.trim();
    const normalized_word = normalizeWord(source_word, language.language_name);
    if (!/\p{L}/u.test(normalized_word) || source_word.length > 128 || normalized_word.length > 128) {
      throw new Error("Enter a word up to 128 characters long.");
    }
    if (!word && byKey.has(normalized_word)) throw new Error("Already saved. Open this word from My words.");
    return { source_word, normalized_word };
  }

  $("#new-word").oninput = () => {
    // A manually changed spelling may no longer match the original sentence.
    context = "";
    part = null;
    updateFields();
  };

  $("#lookup").onclick = () => run("Generating definition…", async () => {
    const { source_word } = values();
    const result = await request("lookup", { word: source_word, context: context.slice(0, 2000) });
    $("#definition").value = result.definition;
    part = result.part_of_speech;
    $("#kind").value = /^(noun|adjective|pronoun)$/i.test(part) ? "declension" : "conjugation";
    syncOptions();
    updateFields();
    notify("Check the definition, then save it to your words.");
  });

  $("#word-form").onsubmit = event => {
    event.preventDefault();
    run("Saving word…", async () => {
      const { language, translation } = lesson();
      const fields = { definition: $("#definition").value.trim() || null, part_of_speech: part };
      word = word ? await store.updateWord(word.id, fields)
        : await store.addWord(language.id, translation, { ...values(), ...fields });
      onSaved(word);
      updateFields();
      notify(word.definition ? "Saved to My words and flashcards." : "Saved. Add a definition to use this card.");
    });
  };

  $("#grammar-form").oninput = syncOptions;
  $("#grammar-form").onsubmit = event => event.preventDefault();
  $("#make-table").onclick = () => {
    const cached = matchingTable();
    if (cached) return showTable(cached.content_json);
    run("Generating table…", async () => {
      const params = options();
      const { tenses } = params.options;
      if (tenses.length > 6 || tenses.some(t => t.length > 40)) throw new Error("Use up to six tenses of 40 characters each.");
      const result = await request("grammar", { wordIds: [word.id], ...params });
      tables.unshift({ ...params, content_json: result.table });
      renderTables();
      notify(result.cached ? "Opened a saved table." : "Table saved for this word.");
      showTable(result.table);
    });
  };
  return open;
}
