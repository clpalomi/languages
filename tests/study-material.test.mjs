import test from "node:test";
import assert from "node:assert/strict";
import { File } from "node:buffer";
import {
  MAX_BYTES, MAX_WORDS, focusOffset, loadFile, loadUrl, normalizeWord, parseMaterial, tokenize,
} from "../js/study-material.js";

test("keep sentence translations separate and use explicit word definitions even when supplied later", () => {
  const material = parseMaterial("¿Dónde está el café? | Where's the coffee?\r\n\r\nCafe\u0301\tcoffee\nCAFÉ! => café");
  assert.deepEqual(material.items[0], { source: "¿Dónde está el café?", translation: "Where's the coffee?" });
  assert.deepEqual(material.words, [
    { source_word: "Dónde", normalized_word: "dónde", frequency: 1, definition: null },
    { source_word: "está", normalized_word: "está", frequency: 1, definition: null },
    { source_word: "el", normalized_word: "el", frequency: 1, definition: null },
    { source_word: "café", normalized_word: "café", frequency: 3, definition: "coffee" },
  ]);
});

test("support the original line pair separators and monolingual text", () => {
  const { items, words } = parseMaterial("წყალი | water\nპური => bread\nრძე\tmilk\nვაშლი — apple\nმარილი - salt\nწვენი", "Georgian");
  assert.deepEqual(items.map(item => item.translation), ["water", "bread", "milk", "apple", "salt", ""]);
  assert.equal(words[5].definition, null);
});

test("render all characters unchanged, merge hyphenated words, and normalize only the lookup keys", () => {
  const text = "  «L’été, peut‑être…» 🍎  ";
  const tokens = tokenize(text, "French");
  assert.equal(tokens.map(token => token.text).join(""), text);
  assert.deepEqual(tokens.map(token => token.key).filter(Boolean), ["l'été", "peut-être"]);
  assert.equal(normalizeWord(" İSTANBUL! ", "Turkish"), "istanbul");
  assert.equal(normalizeWord("I", "Türkçe"), "ı");
  assert.equal(normalizeWord("I", "English"), "i");
});

test("split texts without spaces and preserve combining marks and punctuation", () => {
  for (const text of ["日本語を勉強します。", "今天学习汉语。", "مرحبا، كيف حالك؟", "आज मैं पढ़ रहा हूँ।"]) {
    const tokens = tokenize(text);
    assert.equal(tokens.map(token => token.text).join(""), text);
    assert.ok(tokens.filter(token => token.key).length >= 2);
    assert.ok(parseMaterial(text + " | sentence").words.every(word => word.definition === null));
  }
});

test("enforce UTF-8 byte, line, word and field limits for pasted text", () => {
  assert.throws(() => parseMaterial("क".repeat(MAX_BYTES / 3 + 1)), /48 KiB/);
  assert.throws(() => parseMaterial("a\n".repeat(MAX_WORDS + 1)), /lines/);
  assert.throws(() => parseMaterial("a ".repeat(MAX_WORDS + 1)), /target words/);
  assert.equal(parseMaterial("a ".repeat(MAX_WORDS)).words[0].frequency, MAX_WORDS);
  assert.throws(() => parseMaterial("a".repeat(129)), /128/);
  assert.throws(() => parseMaterial("word | " + "b".repeat(501)), /500/);
  assert.throws(() => parseMaterial("  🍎 , … !  "), /at least one word/);
});

test("local files must be bounded UTF-8 text", async () => {
  for (const name of ["lesson.TXT", "lesson.md", "lesson.tsv"]) {
    assert.equal(await loadFile(new File(["\ufeffკარგად"], name)), "კარგად");
  }
  await assert.rejects(loadFile(new File(["a"], "a.pdf")), /UTF-8/);
  await assert.rejects(loadFile(new File([Uint8Array.of(0xff)], "a.txt")), /UTF-8/);
  await assert.rejects(loadFile(new File(["abc\0"], "a.txt")), /UTF-8/);
  await assert.rejects(loadFile({ name: "a.txt", size: MAX_BYTES + 1 }), /48 KiB/);
});

test("fetch only direct HTTPS links, in the browser, with no credentials or referrer", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response("café"));
  for (const url of ["invalid", "http://example.org", "https://name:pass@example.org", "file:///hello.txt"]) {
    await assert.rejects(loadUrl(url), /HTTPS/);
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(await loadUrl("https://example.org/lesson.txt"), "café");
  const options = fetch.mock.calls[0].arguments[1];
  assert.equal(options.credentials, "omit");
  assert.equal(options.mode, "cors");
  assert.equal(options.redirect, "error");
  assert.equal(options.referrerPolicy, "no-referrer");
});

test("reject HTML, non-success responses, and oversized streams even with misleading headers", async t => {
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(MAX_BYTES));
      controller.enqueue(Uint8Array.of(1));
    },
    cancel() { cancelled = true; },
  });
  const responses = [
    new Response("bad", { status: 404 }),
    new Response("web page", { headers: { "Content-Type": "text/html" } }),
    new Response("<!DOCTYPE html><html>web page</html>"),
    new Response(stream, { headers: { "Content-Type": "text/plain", "Content-Length": "1" } }),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  for (const message of [/Could not load/, /UTF-8/, /UTF-8/, /48 KiB/]) {
    await assert.rejects(loadUrl("https://example.org/lesson.txt"), message);
  }
  assert.equal(cancelled, true);
});

test("prefer a complete focus word and handle multi-segment inflections", () => {
  for (const [source, focus, start] of [
    ["Vamos a comer.", "a", 6], ["Je peux le lire.", "le", 8], ["毎日勉強します。", "勉強します", 2],
  ]) {
    assert.equal(focusOffset(source, focus, tokenize(source)), start);
  }
});
