export const MAX_BYTES = 48 * 1024;
export const MAX_WORDS = 1200;
const SIZE_ERROR = "Choose a shorter text. The limit is 48 KiB.";
const TEXT_ERROR = "Use a UTF-8 text, Markdown or TSV document.";

export function normalizeWord(text, languageName = "") {
  const word = text.trim().normalize("NFKC")
    .replace(/^\p{P}+|\p{P}+$/gu, "")
    .replace(/[’‘]/g, "'").replace(/[‐‑]/g, "-");
  // Dotted and dotless I must follow the study language, not the browser locale.
  return /^(tr|az|turkish|türkçe|azeri|azerbaijani|azərbaycan dili)(-|$)/iu.test(languageName)
    ? word.toLocaleLowerCase("tr") : word.toLowerCase();
}

// Intl uses script-specific dictionaries even when the learner supplies a
// free-form language name rather than a BCP 47 code.
const segmenter = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter("en", { granularity: "word" }) : null;

function* wordRanges(text) {
  if (segmenter) {
    for (const { segment, index, isWordLike } of segmenter.segment(text)) {
      if (isWordLike && /\p{L}/u.test(segment)) yield [index, index + segment.length];
    }
  } else {
    for (const match of text.matchAll(/\p{L}[\p{L}\p{M}\p{N}]*(?:['’]\p{L}[\p{L}\p{M}\p{N}]*)*/gu)) {
      yield [match.index, match.index + match[0].length];
    }
  }
}

// Preserve the original text for display. Only word segments get lookup keys.
export function tokenize(text, languageName) {
  const tokens = [];
  let cursor = 0;
  let start = 0;
  function appendWord() {
    const word = text.slice(start, cursor);
    if (word) tokens.push({ text: word, key: normalizeWord(word, languageName) });
  }
  for (const [from, to] of wordRanges(text)) {
    const gap = text.slice(cursor, from);
    if (!cursor || !/^[-‐‑]$/u.test(gap)) {
      appendWord();
      if (gap) tokens.push({ text: gap, key: "" });
      start = from;
    }
    cursor = to;
  }
  appendWord();
  if (cursor < text.length) tokens.push({ text: text.slice(cursor), key: "" });
  return tokens;
}

// A focus such as “a” can also occur inside an earlier word in the same line.
// Prefer complete segments. One inflected form can span multiple segments.
export function focusOffset(source, focus, parts) {
  if (!focus) return -1;
  const boundaries = new Set([0]);
  let cursor = 0;
  for (const part of parts) {
    cursor += part.text.length;
    boundaries.add(cursor);
  }
  for (const start of boundaries) {
    if (source.startsWith(focus, start) && boundaries.has(start + focus.length)) return start;
  }
  return source.indexOf(focus);
}

function checkText(raw) {
  if (raw.length > MAX_BYTES || new TextEncoder().encode(raw).length > MAX_BYTES) throw new Error(SIZE_ERROR);
  if (!raw.trim()) throw new Error("Add some lesson text first.");
  if (/[\x00-\x08\x0E-\x1F]|^\s*<(?:!doctype|html|head|body|script)\b/iu.test(raw)) throw new Error(TEXT_ERROR);
  return raw;
}

function parseLine(line) {
  const separator = line.match(/\||\t|=>/) || line.match(/—| - /);
  if (separator?.index) {
    const translation = line.slice(separator.index + separator[0].length).trim();
    if (translation) return { source: line.slice(0, separator.index).trim(), translation };
  }
  return { source: line, translation: "" };
}

export function parseMaterial(raw, languageName) {
  const lines = checkText(raw).split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length > MAX_WORDS) throw new Error("Use at most 1,200 lines per lesson.");
  const items = lines.map(parseLine);
  const words = new Map();
  let count = 0;
  for (const { source, translation } of items) {
    const parts = tokenize(source, languageName).filter(token => token.key);
    count += parts.length;
    if (count > MAX_WORDS) throw new Error("Use at most 1,200 target words per lesson.");
    // A sentence translation belongs to the line, never to its individual words.
    const definition = parts.length === 1 && translation ? translation : null;
    if (definition?.length > 500) throw new Error("Keep each word definition to 500 characters or fewer.");
    for (const { text, key } of parts) {
      if (text.length > 128 || key.length > 128) throw new Error("Each word can contain up to 128 characters.");
      const word = words.get(key) ?? { source_word: text, normalized_word: key, definition: null, frequency: 0 };
      word.frequency++;
      word.definition ??= definition;
      words.set(key, word);
    }
  }
  if (!words.size) throw new Error("Include at least one word in your study language.");
  return { items, words: [...words.values()] };
}

function decode(bytes) {
  let raw;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(TEXT_ERROR);
  }
  return checkText(raw);
}

export async function loadFile(file) {
  if (!/\.(txt|md|tsv)$/i.test(file.name)) throw new Error(TEXT_ERROR);
  if (file.size > MAX_BYTES) throw new Error(SIZE_ERROR);
  return decode(await file.arrayBuffer());
}

export async function loadUrl(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Enter a complete HTTPS link.");
  }
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Use an HTTPS link without credentials.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, {
      mode: "cors", credentials: "omit", referrerPolicy: "no-referrer",
      redirect: "error", cache: "no-store", signal: controller.signal,
    });
    if (!response.ok || !response.body) throw new Error("Could not load this document. Try pasting its text.");
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (!["text/plain", "text/markdown", "text/x-markdown", "text/tab-separated-values", "text/tsv"].includes(type)) {
      throw new Error(TEXT_ERROR);
    }
    if (Number(response.headers.get("content-length")) > MAX_BYTES) throw new Error(SIZE_ERROR);
    // Content-Length may be missing or refer to compressed bytes.
    const reader = response.body.getReader();
    const buffer = new Uint8Array(MAX_BYTES);
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.length > MAX_BYTES) {
        reader.cancel().catch(() => {});
        throw new Error(SIZE_ERROR);
      }
      buffer.set(value, size);
      size += value.length;
    }
    return decode(buffer.subarray(0, size));
  } catch (error) {
    if (controller.signal.aborted) throw new Error("The download timed out. Try pasting the text.");
    if (error instanceof TypeError) throw new Error("Use a direct link that allows browser access, or paste the text.");
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
