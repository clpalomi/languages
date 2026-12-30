import { supabase } from "./client.js";

window.APP_CONFIG = Object.assign({ COMEBACK_URL: "./app.html" }, window.APP_CONFIG || {});

document.addEventListener("DOMContentLoaded", () => {
  const menuBtn = document.querySelector("#menu-btn");
  const drawer = document.querySelector("#lesson-drawer");
  const lessonsList = document.querySelector("#lessons-list");
  const titleEl = document.querySelector("#reader-heading");
  const metaEl = document.querySelector("#reader-meta");
  const contentEl = document.querySelector("#reader-content");
  const statusEl = document.querySelector("#private-session-status");
  const modeNewBtn = document.querySelector("#mode-new-language");
  const modeExistingBtn = document.querySelector("#mode-existing-language");
  const newPanel = document.querySelector("#panel-new-language");
  const existingPanel = document.querySelector("#panel-existing-language");
  const newLanguageNameEl = document.querySelector("#new-language-name");
  const existingLanguageSelectEl = document.querySelector("#existing-language-select");
  const materialTitleEl = document.querySelector("#material-title");
  const translationLanguageEl = document.querySelector("#translation-language");
  const materialTypeEl = document.querySelector("#material-type");
  const materialTextEl = document.querySelector("#material-text");
  const loadMaterialBtn = document.querySelector("#load-material");
  const startExistingLessonBtn = document.querySelector("#start-existing-lesson");
  const wordSelectionEl = document.querySelector("#word-selection");
  const wordSelectionListEl = document.querySelector("#word-selection-list");
  const wordCountEl = document.querySelector("#practice-word-count");
  const remainingEl = document.querySelector("#practice-remaining");
  const clearWordsBtn = document.querySelector("#clear-words");
  const generateSessionBtn = document.querySelector("#generate-session");
  const menuComeback = document.querySelector("#menu-comeback");
  const menuSignout = document.querySelector("#menu-signout");
  const tokenCountEl = document.querySelector("#session-token-count");
  
  const MAX_INGEST_WORDS = 1200;
  const MAX_PRACTICE_WORDS = 5;
  let currentUser = null;
  let userLanguages = [];
  let wordTranslations = new Map();
  let wordMetadata = new Map();
  let activeBubble = null;
  let activeBubbleToken = null;
  let sessionTokensSpent = 0;
  let generating = false;
  let currentMaterialId = null;
  let materialRevision = 0;
  let remainingAttempts = null;
  let currentTranslationLanguage = "English";
  let currentLanguageId = null;
  let currentLanguageName = "";
  
  const controls = [modeNewBtn, modeExistingBtn, newLanguageNameEl, existingLanguageSelectEl, materialTitleEl, translationLanguageEl, materialTypeEl, materialTextEl, loadMaterialBtn, startExistingLessonBtn, clearWordsBtn, generateSessionBtn];

  const setStatus = (message) => { if (statusEl) statusEl.textContent = message; };
  const escapeHtml = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;");
  const normalizeWord = (value) => String(value ?? "").toLocaleLowerCase().normalize("NFKC").replace(/^\p{P}+|\p{P}+$/gu, "");
  const countWords = (text) => (text || "").trim().split(/\s+/).filter(Boolean).length;

  function addTokenUsage(usage) {
    const spent = Number(usage?.total_tokens || 0);
    if (!Number.isFinite(spent) || spent <= 0) return;
    sessionTokensSpent += spent;
    if (tokenCountEl) tokenCountEl.textContent = sessionTokensSpent.toLocaleString();
  }
  
  function toggleDrawer(open) {
    const isOpen = open ?? !drawer.classList.contains("open");
    drawer?.classList.toggle("open", isOpen);
    menuBtn?.setAttribute("aria-expanded", String(isOpen));
  }
  menuBtn?.addEventListener("click", () => toggleDrawer());

  function setPrivateSessionControlsDisabled(disabled) {
    controls.forEach((control) => { if (control) control.disabled = !!disabled; });
  }

  async function currentUserCanUsePrivateSession() {
    const email = (currentUser?.email || "").trim();
    if (!email) return false;
    const { data, error } = await supabase.from("private_session_access").select("id").eq("email", email).eq("active", true).limit(1);
    if (error) throw error;
    return (data || []).length > 0;
  }

  function openMode(mode) {
    const isNew = mode === "new";
    newPanel.hidden = !isNew;
    existingPanel.hidden = isNew;
    modeNewBtn?.classList.toggle("active", isNew);
    modeNewBtn?.setAttribute("aria-pressed", String(isNew));
    modeExistingBtn?.setAttribute("aria-pressed", String(!isNew));
    modeExistingBtn?.classList.toggle("active", !isNew);
  }
  modeNewBtn?.addEventListener("click", () => openMode("new"));
  modeExistingBtn?.addEventListener("click", () => openMode("existing"));

  function setBars({ title, language, level }) {
    if (titleEl) titleEl.textContent = title || "Study material";
    if (metaEl) metaEl.textContent = [language, level].filter(Boolean).join(" • ") || "Private lesson";
  }

  function parseMaterial(text) {
    const lines = (text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const pairs = [];
    for (const line of lines) {
      const parts = line.split(/\s*(?:\||\t|=>|—| - )\s*/).filter(Boolean);
      if (parts.length >= 2) pairs.push({ source: parts[0].trim(), translation: parts.slice(1).join(" - ").trim() });
      else pairs.push({ source: line, translation: "" });
    }
    return pairs;
  }

  function tokenize(text) {
    return String(text || "").split(/(\s+)/).map((part) => {
      if (/^\s+$/.test(part)) return part;
      const normalized = normalizeWord(part);
      if (!normalized) return escapeHtml(part);
      return `<span class="word-token" role="button" tabindex="0" data-word="${escapeHtml(normalized)}">${escapeHtml(part)}</span>`;
    }).join("");
  }

  function renderStudyMaterial({ title, language, translationLanguage, items, words = [] }) {
    materialRevision += 1;
    wordTranslations = new Map();
    wordMetadata = new Map();
    words.forEach((word) => {
      const key = normalizeWord(word.normalized_word || word.source_word);
      if (!key) return;
      if (word.translation_text || word.english_text) wordTranslations.set(key, word.translation_text || word.english_text);
      wordMetadata.set(key, word);
    });
    closeTransientBubble();
    currentTranslationLanguage = translationLanguage || "English";
    setBars({ title, language, level: `translation: ${translationLanguage || "English"}` });
    const english = /^(english|en)$/i.test(currentTranslationLanguage);
    contentEl.innerHTML = `<button class="btn" id="translate-all">Translate whole lesson</button>
      <div class="study-reader">${items.map((item, index) => `
      <section class="study-line">
        <div class="line-number">${index + 1}</div>
        <p>${tokenize(item.source)}</p>
        ${item.translation && !english ? `<p class="translation-line">${escapeHtml(item.translation)}</p>` : ""}
        <button class="translate">Translate sentence</button>
        <p class="translation-line" hidden></p>
      </section>`).join("")}</div>`;
    const all = contentEl.querySelector("#translate-all");
    const buttons = [...contentEl.querySelectorAll(".translate")];
    const revision = materialRevision;
    async function translate(indices) {
      all.disabled = true;
      buttons.forEach(button => button.disabled = true);
      const missing = indices.filter(i => !items[i].english);
      try {
        while (missing.length) {
          const batch = missing.splice(0, 30);
          const { data, error } = await supabase.functions.invoke("generate-study-session", {
            body: { action: "translate", userLanguageId: currentLanguageId, materialId: currentMaterialId,
              positions: batch.map(i => items[i].position) },
          });
          if (revision !== materialRevision || !all.isConnected) return;
          if (error) throw new Error((await error.context?.json?.().catch(() => null))?.error || "Could not translate. Try again.");
          addTokenUsage(data.usage);
          batch.forEach((i, j) => items[i].english = data.translations[j]);
        }
        indices.forEach(i => {
          const output = buttons[i].nextElementSibling;
          output.textContent = items[i].english;
          output.hidden = false;
          buttons[i].textContent = "Hide translation";
        });
      } catch (error) { setStatus(error.message); }
      finally {
        buttons.forEach(button => button.disabled = false);
        all.disabled = false;
        all.textContent = "Translate whole lesson";
      }
    }
    buttons.forEach((button, i) => {
      items[i].english ||= english ? items[i].translation : "";
      button.onclick = () => {
        if (button.nextElementSibling.hidden) {
          button.textContent = "Translating…";
          translate([i]).finally(() => {
            if (button.nextElementSibling.hidden) button.textContent = "Translate sentence";
          });
        } else {
          button.nextElementSibling.hidden = true;
          button.textContent = "Translate sentence";
        }
      };
    });
    all.onclick = () => {
      all.textContent = "Translating…";
      translate(items.map((_, i) => i));
    };
  }

  function closeTransientBubble() {
    activeBubble?.remove();
    activeBubble = null;
    activeBubbleToken = null;
  }

  function showBubble(token) {
    if (activeBubbleToken === token && activeBubble) return;
    closeTransientBubble();
    const word = token.dataset.word;
    const translation = wordTranslations.get(word) || "Translation not loaded yet.";
    const bubble = document.createElement("div");
    bubble.className = "word-bubble";
    const meta = wordMetadata.get(word) || {};
    const actions = [];
    if (meta.part_of_speech === "verb" || meta.conjugation_table) actions.push(`<button type="button" data-kind="verb">Conjugation</button>`);
    if (["noun", "pronoun", "adjective"].includes(meta.part_of_speech) || meta.declension_table) actions.push(`<button type="button" data-kind="noun">Declension</button>`);
    bubble.innerHTML = `<strong>${escapeHtml(token.textContent)}</strong><span>${escapeHtml(translation)}</span>${actions.length ? `<div class="bubble-actions">${actions.join("")}</div>` : ""}`;
    token.appendChild(bubble);
    activeBubble = bubble;
    activeBubbleToken = token;
  }

  function showGrammarBox(button) {
    const token = button.closest(".word-token");
    const word = token?.dataset.word || normalizeWord(token?.textContent || "word");
    const meta = wordMetadata.get(word) || {};
    const isVerb = button.dataset.kind === "verb";
    const details = isVerb ? meta.conjugation_table : meta.declension_table;
    document.querySelectorAll(".grammar-box").forEach((node) => node.remove());
    const box = document.createElement("div");
    box.className = "grammar-box";
    const heading = isVerb ? "Conjugation" : "Declension / forms";
    const fallback = `${heading} details are not available yet. Generate a study session to enrich this word.`;
    box.innerHTML = `<button type="button" class="grammar-close" aria-label="Close grammar details">×</button><strong>${escapeHtml(heading)} for ${escapeHtml(token?.textContent || word)}</strong><pre>${escapeHtml(details || fallback)}</pre>`;
    token?.appendChild(box);
    closeTransientBubble();
  }

  contentEl?.addEventListener("pointerover", (event) => {
    const token = event.target.closest(".word-token");
    if (token) showBubble(token);
  });
  contentEl?.addEventListener("pointerout", (event) => {
    if (!activeBubbleToken) return;
    const next = event.relatedTarget;
    if (next?.closest?.(".word-token") === activeBubbleToken || next?.closest?.(".word-bubble")) return;
    if (event.target.closest(".study-line") && !next?.closest?.(".study-line")) closeTransientBubble();
  });
  contentEl?.addEventListener("click", (event) => {
    const close = event.target.closest(".grammar-close");
    if (close) { close.closest(".grammar-box")?.remove(); return; }
    const grammar = event.target.closest("[data-kind]");
    if (grammar) { event.preventDefault(); event.stopPropagation(); showGrammarBox(grammar); return; }
    const word = event.target.closest(".word-token");
    if (word) showBubble(word);
  });
  contentEl.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeTransientBubble();
    if (event.target.matches(".word-token") && ["Enter", " "].includes(event.key)) {
      event.preventDefault();
      showBubble(event.target);
    }
  });

  function renderPractice({ title, grammar, translationLanguage, items, words }, language) {
    closeTransientBubble();
    setBars({ title, language, level: `Practice in ${language} and ${translationLanguage}` });
    const [example, ...exercises] = items;
    contentEl.innerHTML = `
      <section class="practice-prep" aria-labelledby="grammar-heading">
        <h3 id="grammar-heading">Grammar focus</h3>
        <p>${escapeHtml(grammar)}</p>
        <h3>Focus words</h3>
        <dl class="focus-words">${words.map((word) => `
          <div><dt>${escapeHtml(word.source_word)}</dt><dd>${escapeHtml(word.translation_text)}</dd></div>`).join("")}</dl>
        <h3>Worked example</h3>
        <p><strong>${escapeHtml(example.source)}</strong><br>${escapeHtml(example.translation)}</p>
      </section>
      <section class="practice-exercises" aria-labelledby="practice-heading">
        <h3 id="practice-heading">Your turn</h3>
        <p class="muted">Write your answer, then reveal an example to compare. Other answers may also be correct.</p>
        <ol class="practice-list">${exercises.map((item, index) => {
          const production = index % 2 === 1;
          const target = production ? language : translationLanguage;
          const prompt = production ? item.translation : item.source;
          const answer = production ? item.source : item.translation;
          return `<li class="practice-exercise">
            <h4>${production ? "Write" : "Translate"} in ${escapeHtml(target)}</h4>
            <p id="practice-prompt-${index}">${escapeHtml(prompt)}</p>
            <label for="practice-answer-${index}">Your answer</label>
            <textarea id="practice-answer-${index}" rows="2" aria-describedby="practice-prompt-${index}"></textarea>
            <details><summary>Reveal example answer</summary><p>${escapeHtml(answer)}</p></details>
          </li>`;
        }).join("")}</ol>
      </section>`;
    titleEl.focus();
  }

  function updatePracticeControls() {
    const count = selectedWords().length;
    wordCountEl.textContent = `${count} of ${MAX_PRACTICE_WORDS} selected`;
    wordSelectionListEl.querySelectorAll("input").forEach((input) => {
      input.disabled = generating || (!input.checked && count >= MAX_PRACTICE_WORDS);
    });
    clearWordsBtn.disabled = generating || count === 0;
    generateSessionBtn.disabled = generating;
    generateSessionBtn.textContent = generating ? "Generating…" : "Generate practice";
    if (remainingAttempts !== null) remainingEl.textContent = `${remainingAttempts} of 5 attempts remaining today (UTC)`;
  }

  async function ensureUserLanguage(languageName) {
    const normalized = languageName.trim();
    if (!normalized) throw new Error("Enter a language name first.");
    const { data, error } = await supabase.from("user_languages").upsert([{ user_id: currentUser.id, language_name: normalized }], { onConflict: "user_id,language_name" }).select("id, language_name").single();
    if (error) throw error;
    return data;
  }

  async function loadUserLanguages() {
    const { data, error } = await supabase.from("user_languages").select("id, language_name").eq("user_id", currentUser.id).order("language_name", { ascending: true });
    if (error) throw error;
    userLanguages = data || [];
    existingLanguageSelectEl.innerHTML = `<option value="">Select a language</option>` + userLanguages.map((row) => `<option value="${row.id}">${escapeHtml(row.language_name)}</option>`).join("");
  }

  function showLessonWords(data) {
    const unique = new Map();
    for (const row of data || []) {
      if (row.normalized_word?.length <= 128 && row.source_word?.length <= 128 && !unique.has(row.normalized_word)) {
        unique.set(row.normalized_word, row);
      }
    }
    wordSelectionListEl.innerHTML = [...unique.values()].map((row) => `<label class="word-choice"><input type="checkbox" value="${escapeHtml(row.normalized_word)}"><span>${escapeHtml(row.source_word)}</span><small>${escapeHtml(row.translation_text || row.english_text || "")}</small></label>`).join("");
    wordSelectionEl.hidden = unique.size === 0;
    updatePracticeControls();
  }

  function selectedWords() {
    return [...(wordSelectionListEl?.querySelectorAll("input:checked") || [])].map((input) => input.value);
  }

  async function generateStudySession() {
    if (generating) return;
    if (!currentLanguageId) throw new Error("Select or load a language first.");
    const languageId = currentLanguageId;
    const revision = materialRevision;
    const language = currentLanguageName;
    const translationLanguage = currentTranslationLanguage;
    generating = true;
    updatePracticeControls();
    setStatus("Generating sentence practice…");
    try {
      const { data, error } = await supabase.functions.invoke("generate-study-session", {
        body: { materialId: currentMaterialId, userLanguageId: languageId, selectedWords: selectedWords(), translationLanguage },
      });
      if (error) {
        const response = error.context;
        const problem = response instanceof Response ? await response.json().catch(() => null) : null;
        if (Number.isInteger(problem?.remaining)) remainingAttempts = problem.remaining;
        addTokenUsage(problem?.usage);
        throw new Error(problem?.error || "Could not generate practice. Try again later.");
      }
      if (Number.isInteger(data.remaining)) remainingAttempts = data.remaining;
      addTokenUsage(data.usage);
      if (!data.grammar) throw new Error("This version of sentence practice requires an updated study-session service.");
      if (revision !== materialRevision || languageId !== currentLanguageId) return;
      renderPractice(data, language);
      setStatus("Practice ready. Review the example, then try four sentences.");
    } finally {
      generating = false;
      updatePracticeControls();
    }
  }

  async function loadLesson(languageId, lessonId) {
    let query = supabase.from("language_materials").select("id,title,translation_language,user_languages(language_name)")
      .eq("user_id", currentUser.id).eq("user_language_id", languageId);
    if (lessonId) query = query.eq("id", lessonId);
    const { data: material, error } = await query.order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    if (!material) throw new Error("No lessons yet. Create a new lesson first.");
    const [sentences, words] = await Promise.all([
      allRows(supabase.from("material_sentences").select("source_text,translation_text,english_text,position")
        .eq("material_id", material.id).order("position")),
      allRows(supabase.from("material_words").select("*").eq("material_id", material.id).order("normalized_word")),
    ]);
    currentMaterialId = material.id;
    currentLanguageId = languageId;
    currentLanguageName = material.user_languages.language_name;
    openMode("existing");
    existingLanguageSelectEl.value = languageId;
    // Older imports copied a whole sentence meaning onto each individual token.
    const sentenceMeanings = new Set(sentences.filter(row => /\s/.test(row.source_text)).map(row => row.translation_text));
    for (const word of words) {
      if (sentenceMeanings.has(word.translation_text)) word.translation_text = null;
    }
    const items = sentences.map(row => ({ source: row.source_text, translation: row.translation_text, english: row.english_text, position: row.position }));
    renderStudyMaterial({ title: material.title, language: currentLanguageName, translationLanguage: material.translation_language, items, words });
    showLessonWords(words);
    setStatus("Lesson loaded.");
  }

  async function ingestMaterialForLanguage(languageRow) {
    const raw = (materialTextEl.value || "").trim();
    if (!raw) throw new Error("Paste material to load.");
    const wordCount = countWords(raw);
    if (wordCount > MAX_INGEST_WORDS) throw new Error(`Text too long: ${wordCount} words. Limit is ${MAX_INGEST_WORDS}.`);
    const items = parseMaterial(raw);
    const { data: material, error: materialError } = await supabase.from("language_materials").insert([{ user_id: currentUser.id, user_language_id: languageRow.id, title: (materialTitleEl.value || "").trim() || "Private lesson", material_type: materialTypeEl.value, translation_language: (translationLanguageEl.value || "English").trim(), source_text: raw, source_word_count: wordCount }]).select("id").single();
    if (materialError) throw materialError;
    const sentenceRows = items.map((item, position) => ({ user_id: currentUser.id, material_id: material.id, position, source_text: item.source, translation_text: item.translation || null }));
    if (sentenceRows.length) { const { error } = await supabase.from("material_sentences").insert(sentenceRows); if (error) throw error; }
    const wordMap = new Map();
    items.forEach((item, position) => {
      item.position = position;
      const tokens = item.source.split(/\s+/);
      for (const token of tokens) {
        const key = normalizeWord(token);
        if (!key) continue;
        const row = wordMap.get(key) || { source_word: token.replace(/^\p{P}+|\p{P}+$/gu, ""), translation_text: null, frequency: 0 };
        if (tokens.length === 1 && item.translation) row.translation_text = item.translation;
        row.frequency++;
        wordMap.set(key, row);
      }
    });
    const wordRows = [...wordMap.entries()].map(([normalized_word, row]) => ({ user_id: currentUser.id, user_language_id: languageRow.id, material_id: material.id, source_word: row.source_word, normalized_word, translation_text: row.translation_text, frequency: row.frequency }));
    if (wordRows.length) { const { error } = await supabase.from("material_words").insert(wordRows); if (error) throw error; }
    currentMaterialId = material.id;
    currentLanguageId = languageRow.id; currentLanguageName = languageRow.language_name;
    renderStudyMaterial({ title: materialTitleEl.value || "Private lesson", language: languageRow.language_name, translationLanguage: translationLanguageEl.value || "English", items, words: wordRows });
    showLessonWords(wordRows);
    setStatus(`Loaded ${items.length} line(s) and ${wordRows.length} unique word(s).`);
  }

  const dialog = document.querySelector("#library-dialog");

  function showDialog(title, body) {
    dialog.innerHTML = `<div class="library-row"><strong id="dialog-title">${escapeHtml(title)}</strong>
      <button class="remove" aria-label="Close">×</button></div>${body}`;
    dialog.querySelector(".remove").onclick = () => dialog.close();
    if (!dialog.open) dialog.showModal();
  }

  async function allRows(query) {
    const rows = [];
    while (true) {
      const { data, error } = await query.range(rows.length, rows.length + 499);
      if (error) throw error;
      rows.push(...data);
      if (data.length < 500) return rows;
    }
  }

  async function showWords(lang) {
    const words = await allRows(supabase.from("language_words").select("source_word,translation_text")
      .eq("user_id", currentUser.id).eq("user_language_id", lang.id).order("normalized_word"));
    showDialog(`My words · ${lang.language_name}`, words.length
      ? '<button class="btn">Flashcards</button><div id="review"></div>'
      : '<p>Add a lesson to save words here.</p>');
    if (!words.length) return;
    const review = dialog.querySelector("#review");
    const toggle = dialog.querySelector(".btn");
    let index = 0;
    const meaning = word => word.translation_text || "No translation saved";
    function card() {
      const word = words[index];
      review.innerHTML = `<button class="btn flash" title="Flip card"></button>
        <div class="library-row"><button class="btn">Previous</button>${index + 1} / ${words.length}<button class="btn">Next</button></div>`;
      const [flip, previous, next] = review.querySelectorAll("button");
      let back = false;
      flip.textContent = word.source_word;
      flip.onclick = () => {
        back = !back;
        flip.textContent = back ? meaning(word) : word.source_word;
      };
      previous.onclick = () => { index = (index + words.length - 1) % words.length; card(); };
      next.onclick = () => { index = (index + 1) % words.length; card(); };
      toggle.textContent = "List";
      toggle.onclick = list;
    }
    function list() {
      review.innerHTML = `<ol>${words.map(w => `<li><strong>${escapeHtml(w.source_word)}</strong> · ${escapeHtml(meaning(w))}</li>`).join("")}</ol>`;
      toggle.textContent = "Flashcards";
      toggle.onclick = card;
    }
    list();
  }

  function confirmRemoval(lang, lesson, final = false) {
    const name = lesson ? lesson.title || "Private lesson" : lang.language_name;
    const message = lesson ? "Your saved words will stay in My words."
      : final ? `This permanently erases all your learning for ${name}, including lessons, saved words and generated practice from Supabase. This cannot be undone.`
      : "Delete this language and its private study data?";
    showDialog(`Delete ${name}?`, `<p>${escapeHtml(message)}</p><div class="row">
      <button class="btn">Cancel</button><button class="btn danger">${final ? "Delete permanently" : "Delete"}</button></div>`);
    dialog.querySelector(".btn").onclick = () => dialog.close();
    dialog.querySelector(".danger").onclick = async event => {
      if (!lesson && !final) return confirmRemoval(lang, null, true);
      event.currentTarget.disabled = true;
      try {
        const { error } = await supabase.from(lesson ? "language_materials" : "user_languages")
          .delete().eq("user_id", currentUser.id).eq("id", lesson?.id || lang.id).select("id").single();
        if (error) throw error;
        if (lesson ? currentMaterialId === lesson.id : currentLanguageId === lang.id) {
          materialRevision++;
          currentLanguageId = currentMaterialId = null;
          wordSelectionEl.hidden = true;
          wordSelectionListEl.replaceChildren();
          contentEl.replaceChildren();
          wordMetadata.clear();
          wordTranslations.clear();
          setBars({ title: "Choose a lesson" });
        }
        if (!lesson) {
          await loadUserLanguages();
          if (!userLanguages.length) openMode("new");
        }
        await renderUserLessonButtons();
        setStatus(lesson ? "Lesson deleted. Your words are saved." : "Language deleted.");
      } catch (error) { setStatus(error.message); }
      finally { dialog.close(); }
    };
  }

  async function renderUserLessonButtons() {
    const lessons = await allRows(supabase.from("language_materials").select("id,title,user_language_id")
      .eq("user_id", currentUser.id).order("created_at", { ascending: false }).order("id"));
    lessonsList.querySelectorAll("[data-library]").forEach(node => node.remove());
    const separator = lessonsList.querySelector(".sep");
    function line(html) {
      const row = document.createElement("div");
      row.dataset.library = "";
      row.className = "library-row";
      row.innerHTML = html;
      lessonsList.insertBefore(row, separator);
      return row;
    }
    for (const lang of userLanguages) {
      const name = escapeHtml(lang.language_name);
      line(`<strong>${name}</strong><button class="remove" title="Delete language" aria-label="Delete ${name}">×</button>`)
        .querySelector("button").onclick = () => confirmRemoval(lang);
      const actions = line('<button class="btn">New lesson</button><button class="btn">My words</button>');
      actions.firstChild.onclick = () => {
        openMode("existing");
        existingLanguageSelectEl.value = lang.id;
        toggleDrawer(false);
        materialTitleEl.focus();
      };
      actions.lastChild.onclick = () => showWords(lang).catch(error => setStatus(error.message));
      for (const lesson of lessons.filter(item => item.user_language_id === lang.id)) {
        const title = escapeHtml(lesson.title || "Private lesson");
        const row = line(`<button class="lesson">${title}</button><button class="remove" title="Delete lesson" aria-label="Delete lesson ${title}">×</button>`);
        row.firstChild.onclick = async () => {
          try {
            await loadLesson(lang.id, lesson.id);
            toggleDrawer(false);
            titleEl.focus();
          } catch (error) { setStatus(error.message); }
        };
        row.lastChild.onclick = () => confirmRemoval(lang, lesson);
      }
    }
  }

  loadMaterialBtn?.addEventListener("click", async () => {
    try {
      loadMaterialBtn.disabled = true;
      setStatus("Saving lesson…");
      const language = newPanel.hidden ? userLanguages.find((item) => String(item.id) === String(existingLanguageSelectEl.value)) : await ensureUserLanguage(newLanguageNameEl.value || "");
      if (!language) throw new Error("Choose or create a language first.");
      await ingestMaterialForLanguage(language);
      await loadUserLanguages(); await renderUserLessonButtons();
      openMode("existing"); existingLanguageSelectEl.value = language.id; materialTextEl.value = ""; materialTitleEl.value = "";
    } catch (error) { setStatus(error.message || "Failed to save lesson."); }
    finally { loadMaterialBtn.disabled = false; }
  });

  startExistingLessonBtn?.addEventListener("click", async () => { try { if (!existingLanguageSelectEl.value) throw new Error("Select an existing language."); await loadLesson(existingLanguageSelectEl.value); setStatus("Material loaded. Choose focus words or let the app pick."); } catch (error) { setStatus(error.message || "Could not start lesson."); } });
  wordSelectionListEl.addEventListener("change", updatePracticeControls);
  clearWordsBtn.addEventListener("click", () => {
    wordSelectionListEl.querySelectorAll("input:checked").forEach((input) => { input.checked = false; });
    updatePracticeControls();
  });
  generateSessionBtn?.addEventListener("click", () => generateStudySession().catch((error) => setStatus(error.message || "Could not generate study session.")));

  async function initPrivateSession() {
    const { data: sessionData } = await supabase.auth.getSession();
    currentUser = sessionData?.session?.user || null;
    if (!currentUser) { setStatus("Please sign in to manage private sessions."); setPrivateSessionControlsDisabled(true); return; }
    if (!(await currentUserCanUsePrivateSession())) { setStatus("Private sessions are currently limited to approved accounts. Ask the app owner to add your email."); setPrivateSessionControlsDisabled(true); return; }
    setPrivateSessionControlsDisabled(false); await loadUserLanguages(); await renderUserLessonButtons(); openMode("new"); setStatus("Create a language or study an existing one.");
  }

 menuComeback?.addEventListener("click", () => { localStorage.removeItem("signed_out"); drawer?.classList.remove("open"); if (window.APP_CONFIG.COMEBACK_URL) window.location.href = window.APP_CONFIG.COMEBACK_URL; });
  menuSignout?.addEventListener("click", async () => { await supabase.auth.signOut(); localStorage.setItem("signed_out", "1"); drawer?.classList.remove("open"); document.body.classList.add("signed-out"); alert("Signed out. Your study history stays on this device."); });
  setPrivateSessionControlsDisabled(true);
  initPrivateSession().catch((error) => { console.error(error); setStatus(`Could not initialize private sessions: ${error.message}`); });
});
