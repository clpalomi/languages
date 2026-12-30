import { authorize, generate, signOut, studyStore, tokenStatus, watchAccount } from "./study-store.js";
import { focusOffset, loadFile, loadUrl, normalizeWord, parseMaterial, tokenize } from "./study-material.js";
import { $, button, element, notify, openDialog, run } from "./study-ui.js";
import { wordEditor } from "./study-word.js";
import { reviewQueue } from "./study-review.js";

const PAGE_SIZE = 8;
const MAX_FOCUS = 5;
const selected = new Set();
let store, editWord, current, languages, account;
let mode = "read", visible = PAGE_SIZE;
let question, cards;

function showBudget(budget) {
  const format = n => n.toLocaleString();
  $("#tokens").hidden = false;
  const reserved = budget?.reserved || 0;
  const used = budget ? budget.used - reserved : 0;
  $("#session-token-count").textContent = budget ? format(used) : "—";
  $("#token-limit").textContent = budget ? " / " + format(budget.limit) : "";
  $("#token-progress").max = budget?.limit || 1;
  $("#token-progress").value = used;
  $("#budget-detail").textContent = budget
    ? `This session used ${format(used)} of ${format(budget.limit)} tokens, with ${format(reserved)} reserved. Across all sessions, ${format(budget.dailyUsed)} of ${format(budget.dailyLimit)} have been used or reserved today.`
    : "Usage is temporarily unavailable.";
}

function refreshBudget() {
  return tokenStatus().then(showBudget).catch(() => showBudget(null));
}

function request(action, params) {
  return generate({ action, userLanguageId: current.language.id, translationLanguage: current.translation, ...params }, showBudget);
}

function indexWords() {
  current.byKey = new Map(current.deck.map(w => [w.normalized_word, w]));
  current.byId = new Map(current.deck.map(w => [w.id, w]));
}

function savedWord(word) {
  const existing = current.byId.get(word.id);
  if (existing) Object.assign(existing, word);
  else {
    current.deck.unshift(word);
    if (current.keys.has(word.normalized_word)) current.words.unshift(word);
    $("#search").value = "";
  }
  indexWords();
  renderWords();
  cards = null;
  if (mode === "cards") startCards();
  else if (mode !== "read") practiceHeading();
}

async function loadLesson(language, materials, id) {
  const material = materials.find(row => row.id === id) || materials[0];
  const materialId = material?.id || null;
  const translation = material?.translation_language?.trim() || "English";
  // Swap the view only after all reads succeed. Do not mix languages on a failed load.
  const [lines, words, sentences, questions] = await Promise.all([
    materialId ? store.lines(materialId) : [],
    store.words(language.id, translation),
    store.latest("sentences", language.id, translation, materialId),
    store.latest("questions", language.id, translation, materialId),
  ]);
  const items = lines.map(row => ({
    source: row.source_text, position: row.position, translation: row.translation_text,
    english: row.english_text || (/^(en|english)$/i.test(translation) ? row.translation_text : null),
    parts: tokenize(row.source_text, language.language_name),
  }));
  const keys = new Map();
  for (const item of items) {
    for (const { key } of item.parts) {
      if (key && !keys.has(key)) keys.set(key, keys.size);
    }
  }
  const lessonWords = words.filter(w => keys.has(w.normalized_word))
    .sort((a, b) => keys.get(a.normalized_word) - keys.get(b.normalized_word));
  current = { language, materials, materialId, translation, items, keys, deck: words, words: lessonWords, sentences, questions };
  $("#delete-lesson").hidden = !material;
  $("#translate-all").hidden = !items.length;
  indexWords();
  selected.clear();
  visible = PAGE_SIZE;
  cards = null;
  question = { index: 0, answer: "", revealed: false };
  $("#search").value = "";
  $("#language-label").textContent = language.language_name;
  $("#language").replaceChildren(...languages.map(l => new Option(l.language_name, l.id)), new Option("+ Add language", "add"), new Option("Delete " + language.language_name + "…", "delete"));
  $("#language").value = language.id;
  $("#language-picker").hidden = false;
  $("#lesson").replaceChildren(...materials.map(m => new Option((m.title || "Private lesson") + " · " + m.translation_language, m.id)));
  $("#lesson").append(new Option("+ New lesson", "import"));
  $("#lesson").value = materialId || "";
  $("#lesson-label").textContent = materials.length ? "My lessons (" + materials.length + ")" : "Study material";
  $("#reader-heading").textContent = material?.title || (material ? "Private lesson" : "Start a lesson");
  const count = material?.source_word_count;
  $("#reader-meta").textContent = [
    language.language_name, material && `${count} ${count === 1 ? "word" : "words"}`, translation + " definitions",
  ].filter(Boolean).join(" · ");
  $("#read-help").textContent = material ? "Select a word to see its meaning and forms." : "Import a text or add words to start practicing.";
  $("#welcome").hidden = true;
  $("#workspace").hidden = false;
  setMode("read");
  // Keep only identifiers in this tab. Read content through RLS on every reload.
  try {
    sessionStorage.setItem("study-language-" + account, language.id);
    sessionStorage.setItem("study-lesson-" + language.id, materialId || "");
  } catch { /* The browser may disable session storage. */ }
}

function lastChoice(key) {
  try { return sessionStorage.getItem(key); }
  catch { return null; }
}

async function chooseLanguage(language) {
  await loadLesson(language, await store.materials(language.id), lastChoice("study-lesson-" + language.id));
}

$("#language").onchange = event => {
  const id = event.target.value;
  event.target.value = current.language.id;
  if (id === "delete") return confirmRemoval(true);
  if (id === "add") return openDialog("#language-dialog");
  run("Loading language…", () => chooseLanguage(languages.find(row => row.id === id)));
};
$("#first-language").onclick = () => openDialog("#language-dialog");
$("#language-form").onsubmit = event => {
  event.preventDefault();
  run("Opening language…", async () => {
    const name = $("#new-language").value.trim();
    if (!name) throw new Error("Enter a language name.");
    let row = languages.find(l => l.language_name.toLowerCase() === name.toLowerCase());
    if (!row) {
      row = await store.addLanguage(name);
      languages.unshift(row);
    }
    await chooseLanguage(row);
    $("#language-form").reset();
    $("#language-dialog").close();
  });
};
$("#lesson").onchange = event => {
  const id = event.target.value;
  event.target.value = current.materialId || "";
  if (id === "import") return $("#import").click();
  run("Loading lesson…", () => loadLesson(current.language, current.materials, id));
};

$("#import").onclick = () => {
  $("#import-form").reset();
  $("#translation-language").value = current.translation;
  $("#text-label").textContent = current.language.language_name + " text";
  $("#url-box").hidden = true;
  $("#open-link").setAttribute("aria-expanded", "false");
  openDialog("#import-dialog");
};
$("#open-link").onclick = () => {
  const box = $("#url-box");
  box.hidden = !box.hidden;
  $("#open-link").setAttribute("aria-expanded", String(!box.hidden));
  if (!box.hidden) $("#url").focus();
};
$("#load-url").onclick = () => run("Loading text…", async () => {
  $("#material-text").value = await loadUrl($("#url").value.trim());
  $("#open-link").click();
});
$("#url").onkeydown = event => {
  if (event.key === "Enter") {
    event.preventDefault();
    $("#load-url").click();
  }
};
$("#open-file").onclick = () => $("#file").click();
$("#file").onchange = event => {
  const file = event.target.files[0];
  if (!file) return;
  run("Reading file…", async () => {
    $("#material-text").value = await loadFile(file);
    if (!$("#material-title").value.trim()) $("#material-title").value = file.name.replace(/\.[^.]+$/, "").slice(0, 150);
  });
};
$("#import-form").onsubmit = event => {
  event.preventDefault();
  run("Saving lesson…", async () => {
    const text = $("#material-text").value;
    const parsed = parseMaterial(text, current.language.language_name);
    const title = $("#material-title").value.trim() || [...parsed.items[0].source].slice(0, 55).join("");
    const translation = $("#translation-language").value.trim() || "English";
    const id = await store.importLesson(current.language.id, title, translation, text, parsed);
    $("#import-dialog").close();
    $("#import-form").reset();
    await loadLesson(current.language, await store.materials(current.language.id), id);
    notify(`Lesson saved with ${parsed.words.length} unique words.`);
  });
};

function batch() {
  return current.words.filter(w => !w.definition && (!selected.size || selected.has(w.id))).slice(0, 20);
}

function renderWords() {
  const testing = mode === "questions" || mode === "cards";
  const search = normalizeWord($("#search").value, current.language.language_name);
  const found = current.words.filter(w => w.normalized_word.includes(search) ||
    (!testing && w.definition?.toLowerCase().includes(search)));
  $("#word-count").textContent = current.words.length;
  $("#selection-count").textContent = selected.size ? `${selected.size} of ${MAX_FOCUS} selected` : "Select up to 5 to practice";
  $("#clear-selection").hidden = !selected.size;
  const list = $("#word-list");
  const scroll = list.scrollTop;
  list.replaceChildren();
  for (const word of found.slice(0, visible)) {
    const row = element("div", null, "word");
    const checkbox = element("input");
    checkbox.type = "checkbox";
    checkbox.checked = selected.has(word.id);
    checkbox.disabled = !checkbox.checked && selected.size >= MAX_FOCUS;
    checkbox.setAttribute("aria-label", "Practice " + word.source_word);
    checkbox.onchange = () => {
      if (checkbox.checked) selected.add(word.id);
      else selected.delete(word.id);
      const index = [...list.children].indexOf(row);
      selectionChanged();
      list.children[index]?.querySelector("input").focus({ preventScroll: true });
    };
    const open = button("", () => editWord(word), "plain");
    const text = element("span");
    const name = element("b", word.source_word);
    name.dir = "auto";
    text.append(name);
    if (!testing) {
      const meaning = element("small", word.definition || "Add definition");
      meaning.dir = "auto";
      text.append(meaning);
    }
    open.append(text);
    if (word.difficulty) {
      const score = element("small", word.difficulty + "/5", "score");
      score.title = "Last difficulty";
      open.append(score);
    }
    row.append(checkbox, open);
    list.append(row);
  }
  if (!found.length) list.append(element("p", search ? "No matching words." : "New words will appear here.", "muted"));
  list.scrollTop = scroll;
  $("#more-words").hidden = found.length <= visible;
  const count = batch().length;
  $("#define").hidden = !count;
  $("#define span").textContent = "Generate " + count + (count === 1 ? " definition" : " definitions");
}

function selectionChanged() {
  renderWords();
  cards = null;
  if (mode === "read") {
    for (const token of $("#reader-content").querySelectorAll(".token")) {
      const key = normalizeWord(token.textContent, current.language.language_name);
      token.classList.toggle("focus", selected.has(current.byKey.get(key)?.id));
    }
  }
  else if (mode === "cards") startCards();
  else practiceHeading();
}

$("#search").oninput = () => {
  visible = PAGE_SIZE;
  renderWords();
};
$("#add-word").onclick = () => editWord(null);
$("#toggle-words").onclick = () => {
  const expanded = $("aside").classList.toggle("expanded");
  $("#toggle-words").textContent = expanded ? "Hide" : "Show";
  $("#toggle-words").setAttribute("aria-expanded", String(expanded));
};
$("#more-words").onclick = () => {
  visible += PAGE_SIZE;
  renderWords();
  $("#word-list").children[visible - PAGE_SIZE]?.scrollIntoView({ block: "nearest" });
};
$("#clear-selection").onclick = () => {
  selected.clear();
  selectionChanged();
};
$("#define").onclick = () => run("Generating definitions…", async () => {
  const wordIds = batch().map(w => w.id);
  const { defined } = await request("define", { wordIds, materialId: current.materialId });
  const refreshed = await store.words(current.language.id, current.translation);
  const updates = new Map(refreshed.map(w => [w.id, w]));
  for (const word of current.words) Object.assign(word, updates.get(word.id));
  renderWords();
  cards = null;
  if (mode === "cards") startCards();
  notify(`Added ${defined} ${defined === 1 ? "definition" : "definitions"} to My words.`);
});

function renderLines(container, items) {
  container.replaceChildren();
  items.forEach((item, index) => {
    const line = element("div", null, "line");
    const source = element("div", null, "source");
    source.dir = "auto";
    const parts = item.parts || tokenize(item.source, current.language.language_name);
    const start = focusOffset(item.source, item.focus, parts);
    let offset = 0;
    for (const { text, key } of parts) {
      const from = offset;
      const end = offset + text.length;
      const focus = start >= 0 && offset < start + item.focus.length && end > start;
      offset = end;
      if (!key) {
        source.append(text);
        continue;
      }
      const word = current.byKey.get(key);
      const highlighted = item.focus ? focus : selected.has(word?.id);
      const entry = focus ? current.byId.get(item.wordId) : word;
      const token = button(text, () => {
        const context = item.source.slice(Math.max(0, from - 90), end + 90);
        editWord(entry, text, context);
      }, highlighted ? "token focus" : "token");
      const neighbors = (item.source[from - 1] || "") + (item.source[end] || "");
      if (text.length < 3 && !/[\p{L}\p{M}\p{N}]/u.test(neighbors)) token.classList.add("short");
      source.append(token);
    }
    line.append(element("small", String(index + 1).padStart(2, "0")), source);
    if (container === $("#reader-content")) {
      if (item.translation && !/^(english|en)$/i.test(current.translation)) {
        line.append(element("p", item.translation, "translated"));
      }
      const toggle = button(item.shown ? "Hide translation" : "Translate sentence", () => {
        if (item.shown) {
          item.shown = false;
          renderReader();
        } else translate([item]);
      }, "plain translate");
      line.append(toggle);
      if (item.shown) line.append(element("p", item.english, "translated"));
    } else if (item.translation) {
      const translation = element("details");
      const meaning = element("p", item.translation);
      meaning.dir = "auto";
      translation.append(element("summary", "Translation"), meaning);
      line.append(translation);
    }
    container.append(line);
  });
}

function blank(container, icon, title, text, label, action) {
  const block = element("div", null, "blank");
  block.append($(`[data-mode="${icon}"] .ico`).cloneNode(true), element("h3", title), element("p", text, "muted"));
  if (label) block.append(button(label, action));
  container.replaceChildren(block);
}

function translate(items) {
  run("Translating into English…", async () => {
    const missing = items.filter(item => !item.english);
    for (const item of items) item.shown = Boolean(item.english);
    renderReader();
    while (missing.length) {
      const batch = missing.splice(0, 20);
      const { translations } = await request("translate", {
        materialId: current.materialId, translationLanguage: "English", positions: batch.map(item => item.position),
      });
      batch.forEach((item, index) => {
        item.english = translations[index];
        item.shown = true;
      });
      renderReader();
    }
  });
}
$("#translate-all").onclick = () => translate(current.items);

$("#my-words").onclick = () => run("Loading words…", async () => {
  const words = await store.library(current.language.id);
  $("#library-title").textContent = "My words · " + current.language.language_name;
  const content = $("#library-content");
  const toggle = $("#library-toggle");
  toggle.hidden = !words.length;
  let index = 0;
  const meaning = word => word.definition ? word.definition + " · " + word.translation_language : "No definition saved";
  function list() {
    toggle.textContent = "Flashcards";
    toggle.onclick = card;
    content.replaceChildren();
    if (!words.length) content.append(element("p", "No saved words yet."));
    for (const word of words) {
      const row = element("div", null, "row");
      row.append(element("strong", word.source_word), element("span", meaning(word)));
      content.append(row);
    }
  }
  function card() {
    toggle.textContent = "List";
    toggle.onclick = list;
    const word = words[index];
    let back = false;
    const flip = button(word.source_word, () => {
      back = !back;
      flip.textContent = back ? meaning(word) : word.source_word;
    }, "full flip");
    const nav = element("div", null, "row");
    nav.append(button("Previous", () => { index = (index + words.length - 1) % words.length; card(); }),
      element("span", (index + 1) + " / " + words.length),
      button("Next", () => { index = (index + 1) % words.length; card(); }));
    content.replaceChildren(flip, nav);
  }
  list();
  openDialog("#library");
});

$("#delete-lesson").onclick = () => confirmRemoval(false);
$("#cancel-remove").onclick = () => $("#remove-dialog").close();
function confirmRemoval(language) {
  const dialog = $("#remove-dialog");
  const name = language ? current.language.language_name : $("#reader-heading").textContent;
  const confirm = $("#confirm-remove");
  $("#remove-title").textContent = "Delete " + name + "?";
  $("#remove-message").textContent = language ? "Delete this language and its private study data?" : "Your saved words will stay in My words.";
  confirm.textContent = "Delete";
  let second = false;
  confirm.onclick = () => {
    if (language && !second) {
      second = true;
      $("#remove-message").textContent = "This permanently erases all private learning for " + name +
        " from Supabase, including lessons, vocabulary, grammar and practice. This cannot be undone.";
      confirm.textContent = "Delete permanently";
      $("#cancel-remove").focus();
      return;
    }
    run("Deleting…", async () => {
      if (language) await store.deleteLanguage(current.language.id);
      else await store.deleteLesson(current.materialId);
      location.reload();
    });
  };
  openDialog("#remove-dialog");
}

function renderReader() {
  const content = $("#reader-content");
  if (current.items.length) renderLines(content, current.items);
  else blank(content, "read", "Bring your own material", "Paste a passage, choose a file or load a text from a link.", "New lesson", () => $("#import").click());
}

const practice = $("#practice-content");
function focusIds() {
  if (selected.size) return [...selected];
  return current.words.slice(0, MAX_FOCUS).map(w => w.id);
}

function practiceHeading() {
  const count = focusIds().length;
  $("#practice-title").textContent = mode === "sentences" ? "Words in context" : "Retrieval questions";
  $("#practice-help").textContent = count
    ? `Generate a set of five using ${selected.size ? "the selected" : "the first " + count} ${count === 1 ? "word" : "words"}. Uses tokens.`
    : "Open a lesson with words to start practicing.";
  $("#generate span").textContent = "Generate " + mode;
  $("#generate").disabled = !count;
}

function setMode(next) {
  mode = next;
  practice.className = "";
  for (const tab of $("#activities").children) tab.setAttribute("aria-pressed", String(tab.dataset.mode === mode));
  $("#read").hidden = mode !== "read";
  $("#practice").hidden = mode === "read";
  $("#generate").hidden = mode === "cards";
  renderWords();
  if (mode === "read") return renderReader();
  if (mode === "cards") return cards ? renderCard() : startCards();
  practiceHeading();
  if (!current[mode].length) {
    const sentences = mode === "sentences";
    return blank(practice, mode, sentences ? "See your words in use" : "Practice recalling your words",
      sentences ? "Select up to five words. In each example, click any word to see or save its meaning."
        : "Answer a mix of short questions, fill in gaps and translate in both directions.");
  }
  if (mode === "questions") renderQuestion();
  else {
    practice.className = "lines";
    renderLines(practice, current.sentences);
  }
}

$("#activities").onclick = event => {
  const tab = event.target.closest("button");
  if (tab && tab.dataset.mode !== mode) setMode(tab.dataset.mode);
};
$("#generate").onclick = () => run("Generating " + mode + "…", async () => {
  const data = await request(mode, { wordIds: focusIds(), materialId: current.materialId });
  current[mode] = data.items;
  if (mode === "questions") question = { index: 0, answer: "", revealed: false };
  setMode(mode);
});

function reviewPanel(type, index, total) {
  const panel = element("div", null, "review");
  const progress = element("progress");
  progress.max = total;
  progress.value = index + 1;
  progress.setAttribute("aria-label", type + " progress");
  panel.append(element("div", `${type} ${index + 1} of ${total}`, "eyebrow"), progress);
  practice.replaceChildren(panel);
  return panel;
}

function renderQuestion() {
  const item = current.questions[question.index];
  if (!item) return blank(practice, "questions", "Set complete", "You’ve practiced all five prompts.", "Try again", () => {
    question = { index: 0, answer: "", revealed: false };
    renderQuestion();
  });
  const panel = reviewPanel("Question", question.index, current.questions.length);
  const prompt = element("h3", item.question);
  prompt.dir = "auto";
  const input = element("textarea");
  input.placeholder = "Type your answer or say it aloud";
  input.dir = "auto";
  input.setAttribute("aria-label", "Your answer");
  input.value = question.answer;
  input.oninput = () => { question.answer = input.value; };
  panel.append(prompt, input);
  if (!question.revealed) {
    panel.append(button("Reveal answer", () => {
      question.revealed = true;
      renderQuestion();
      $(".model-answer").focus();
    }, "primary"));
    return;
  }
  const answer = element("p", item.answer, "model-answer");
  answer.dir = "auto";
  answer.tabIndex = -1;
  panel.append(element("small", "Example answer"), answer,
    button(question.index + 1 === current.questions.length ? "Finish" : "Next question", () => {
      question = { index: question.index + 1, answer: "", revealed: false };
      renderQuestion();
      practice.querySelector("textarea,button")?.focus();
    }, "primary"));
}

function startCards() {
  cards = { ...reviewQueue(current.words, selected), index: 0, revealed: false };
  renderCard();
}

function renderCard() {
  $("#practice-title").textContent = "Flashcards";
  $("#practice-help").textContent = selected.size ? "Review your selection." :
    cards.due ? `${cards.due} due or new. Review up to 10 at a time.` : "Practice any time, even before your next review.";
  if (!cards.ids.length) return blank(practice, "cards", "Add a definition first",
    "Every word with a definition becomes a flashcard. Open a word to enter its meaning or generate missing definitions.");
  const word = current.byId.get(cards.ids[cards.index]);
  if (!word) return blank(practice, "cards", "Review complete", "Your ratings are saved. Harder cards come back sooner.", "Review again", startCards);
  const panel = reviewPanel("Card", cards.index, cards.ids.length);
  const face = element("h3", word.source_word, "front");
  face.dir = "auto";
  panel.append(face);
  if (!cards.revealed) {
    panel.append(button("Show answer", () => {
      cards.revealed = true;
      renderCard();
      $(".back").focus();
    }, "primary"));
    return;
  }
  const back = element("p", word.definition, "back");
  back.dir = "auto";
  back.tabIndex = -1;
  const choices = element("div", null, "rating");
  ["Easy", "Fairly easy", "Medium", "Hard", "Very hard"].forEach((label, i) => {
    const score = i + 1;
    const rate = button(score, () => run("Saving rating…", async () => {
      const updated = await store.updateWord(word.id, { difficulty: score, reviewed_at: new Date().toISOString() });
      Object.assign(word, updated);
      cards.index++;
      cards.revealed = false;
      renderWords();
      renderCard();
    }));
    rate.append(element("small", label));
    choices.append(rate);
  });
  panel.append(back, element("strong", "How difficult was it?"), choices);
  if (word.difficulty) panel.append(element("p", "Previous difficulty " + word.difficulty + " / 5", "muted"));
}

$("#tokens").onclick = () => {
  openDialog("#usage-dialog");
  refreshBudget();
};
$("#study-log").href = window.APP_CONFIG?.COMEBACK_URL || "./app.html";
$("#signout").onclick = () => run("Signing out…", signOut);
$("#retry").onclick = () => location.reload();

async function init() {
  const user = await authorize();
  if (!user) {
    $("#welcome-title").textContent = "Sign in to study";
    $("#welcome-text").textContent = "Access your lessons, saved words and flashcards with an approved account.";
    $("#signin").hidden = false;
    $("#study-log").hidden = true;
    return;
  }
  account = user;
  watchAccount(user);
  window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
  store = studyStore(user);
  editWord = wordEditor({ store, lesson: () => current, request, onSaved: savedWord });
  $("#signout").hidden = false;
  languages = await store.languages();
  refreshBudget();
  const lastLanguage = lastChoice("study-language-" + user);
  if (languages.length) await chooseLanguage(languages.find(l => l.id === lastLanguage) || languages[0]);
  else {
    $("#welcome-title").textContent = "Choose your first language";
    $("#welcome-text").textContent = "Turn a text or lesson into a word list, practice sentences and flashcards.";
    $("#first-language").hidden = false;
  }
}

init().catch(error => {
  $("#welcome-title").textContent = "Couldn’t open private study";
  $("#welcome-text").textContent = error.message;
  $("#retry").hidden = false;
});
