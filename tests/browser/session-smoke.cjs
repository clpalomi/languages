// Run with `node tests/browser/session-smoke.cjs` and Playwright available.
// Set CHROMIUM_PATH to use a system browser instead of Playwright's Chromium.
const assert = require("node:assert/strict");
const { existsSync } = require("node:fs");
const { chromium } = require("playwright");
const { mockStudy, serveStudy } = require("./fixture.cjs");

async function testAccess(browser, url) {
  for (const config of [{ signedIn: false }, { allowed: false }]) {
    const page = await browser.newPage();
    const db = await mockStudy(page, config);
    await page.goto(url);
    if (config.signedIn === false) await page.locator("#signin").waitFor();
    else await page.getByText(/approved accounts/).waitFor();
    assert.equal(await page.locator("#workspace").isVisible(), false);
    assert.equal(db.calls.length, 0);
    await page.close();
  }
}

async function testMobile(browser, url) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const db = await mockStudy(page);
  await page.goto(url);
  await page.locator("#toggle-words").click();
  const list = page.locator(".word button");
  const before = await list.count();
  await page.locator("#more-words").click();
  assert.ok(before > 0 && await list.count() > before);
  await page.locator("#search").fill("mercado");
  await list.filter({ hasText: "market" }).click();
  assert.equal(await page.locator("#definition").inputValue(), "market");
  await page.keyboard.press("Escape");
  await page.locator("[data-mode=sentences]").click();
  await page.locator("#practice-content .token.focus").first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(db.calls, []);
  await page.close();
}

async function testStudy(browser, url) {
  const page = await browser.newPage();
  const db = await mockStudy(page, { seed: false });
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  const word = key => db.study_words.find(row => row.normalized_word === key);
  const actions = () => db.calls.map(call => call.action);
  const mode = name => page.locator(`[data-mode="${name}"]`).click();
  const practice = page.locator("#practice-content");
  const token = text => practice.getByText(text, { exact: true }).first();
  const closeWord = () => page.locator("#word-dialog .close").click();

  await page.goto(url);
  await page.locator("#first-language").click();
  await page.locator("#new-language").fill("Spanish");
  await page.locator("#language-form button").click();
  await page.locator("#import").click();
  const text = "comprar\tto buy\nQuiero comprar pan.\tI want to buy bread.";
  await page.locator("#file").setInputFiles({
    name: "market.tsv", mimeType: "text/tab-separated-values", buffer: Buffer.from(text),
  });
  await page.waitForFunction(expected => document.querySelector("#material-text").value === expected, text);
  await page.locator("#material-title").fill("At the market");
  assert.equal(await page.locator("#translation-language").inputValue(), "English");
  await page.locator("#import-form button.primary").click();
  await page.locator("#reader-content").getByText("pan", { exact: true }).click();
  assert.equal(word("pan").definition, null);
  assert.equal(await page.locator("#definition").inputValue(), "");
  await page.locator("#definition").fill("bread");
  await page.locator("#save-word").click();
  await closeWord();
  assert.equal(word("pan").definition, "bread");
  assert.equal(word("comprar").definition, "to buy");
  assert.equal(word("comprar").frequency, 2);
  assert.equal(await page.getByRole("button", { name: "Donate" }).isDisabled(), true);
  assert.deepEqual(actions(), []);

  await page.locator("#define").click();
  await page.locator("#define").waitFor({ state: "hidden" });
  assert.equal(word("quiero").definition, "I want");
  await page.getByLabel("Practice comprar").click();
  await mode("sentences");
  assert.deepEqual(actions(), ["define"]);
  await page.locator("#generate").click();
  await practice.locator(".token.focus").first().waitFor();
  assert.deepEqual(db.calls.at(-1).wordIds, [word("comprar").id]);
  assert.equal(await practice.locator(".token.focus").count(), 5);
  assert.equal(await practice.locator(".token.focus").first().evaluate(el =>
    Number(getComputedStyle(el).fontWeight) >= 700 && getComputedStyle(el).color !== getComputedStyle(el.parentElement).color), true);
  await token("comprar").click();
  assert.equal(await page.locator("#definition").inputValue(), "to buy");
  await page.locator("#kind").selectOption("conjugation");
  assert.equal(await page.locator("#tenses").inputValue(), "Present");
  await page.locator("#tenses").fill("Present, Past");
  await page.locator("#tenses").press("Enter");
  assert.deepEqual(actions(), ["define", "sentences"]);
  await page.locator("#make-table").click();
  await page.locator("#table-result").getByText("compré", { exact: true }).waitFor();
  assert.deepEqual(db.study_grammar[0].options.tenses, ["Present", "Past"]);
  await closeWord();

  await token("fruta").click();
  await page.locator("#definition").fill("fruit");
  await page.locator("#save-word").click();
  await closeWord();
  assert.equal(word("fruta").definition, "fruit");
  await token("manzanas").click();
  await page.locator("#lookup").click();
  await page.waitForFunction(() => document.querySelector("#definition").value === "apples");
  await page.locator("#save-word").click();
  await closeWord();
  assert.equal(word("manzanas").definition, "apples");

  await page.reload();
  await mode("sentences");
  await token("comprar").click();
  await page.locator("#saved-tables button").first().click();
  await page.locator("#table-result").getByText("compré", { exact: true }).waitFor();
  await closeWord();
  assert.deepEqual(actions(), ["define", "sentences", "grammar", "lookup"]);

  await mode("questions");
  await page.locator("#generate").click();
  await practice.getByText(/How do you say/).waitFor();
  assert.equal(await token("comprar").isVisible(), false);
  await practice.locator("textarea").fill("comprar");
  await practice.getByText("Reveal answer").click();
  await practice.locator(".model-answer").filter({ hasText: "comprar" }).waitFor();
  await practice.getByText("Next question").click();
  await practice.getByText(/Complete the sentence/).waitFor();

  await mode("cards");
  assert.equal(await practice.locator(".back").isVisible(), false);
  await practice.getByText("Show answer").click();
  await practice.locator(".back").waitFor();
  assert.equal(await practice.locator(".rating button").count(), 5);
  await practice.locator(".rating button").last().click();
  await practice.locator(".rating button").last().waitFor({ state: "hidden" });
  const reviewed = db.study_words.find(row => row.difficulty === 5);
  assert.ok(reviewed?.reviewed_at);
  await page.reload();
  await page.getByLabel("Practice " + reviewed.source_word, { exact: true }).click();
  await mode("cards");
  await practice.getByText("Show answer").click();
  await practice.locator(".rating button").first().click();
  await practice.locator(".rating button").first().waitFor({ state: "hidden" });
  assert.equal(reviewed.difficulty, 1);

  // A second lesson can use a different definition language for the same word.
  // Fulfill the URL locally so that even this browser CORS check stays offline.
  const link = "https://lessons.example.test/market.txt";
  await page.route(link, route => route.fulfill({
    contentType: "text/plain", headers: { "Access-Control-Allow-Origin": "*" }, body: "comprar | acheter",
  }));
  await page.locator("#import").click();
  await page.locator("#material-title").fill("Le marché");
  await page.locator("#translation-language").fill("French");
  await page.locator("#open-link").click();
  await page.locator("#url").fill(link);
  await page.locator("#load-url").click();
  await page.locator("#url-box").waitFor({ state: "hidden" });
  await page.locator("#import-form button.primary").click();
  await page.locator(".word").filter({ hasText: "acheter" }).waitFor();
  assert.equal(await page.locator(".word").count(), 1);
  await page.locator("#lesson").selectOption(db.language_materials[0].id);
  await page.locator(".word").filter({ hasText: "to buy" }).waitFor();
  await page.locator(".word .score").filter({ hasText: "1/5" }).waitFor();

  // Switch projects and come back. A reload should preserve this tab's choice.
  await page.locator("#language").selectOption("add");
  await page.locator("#new-language").fill("Japanese");
  await page.locator("#language-form button").click();
  await page.locator("#language-label").filter({ hasText: "Japanese" }).waitFor();
  assert.equal(await page.locator(".word").count(), 0);
  await page.locator("#language").selectOption(db.user_languages[0].id);
  await page.locator("#reader-heading").filter({ hasText: "At the market" }).waitFor();
  await page.reload();
  await page.locator("#reader-heading").filter({ hasText: "At the market" }).waitFor();
  await page.locator(".word").filter({ hasText: "to buy" }).waitFor();
  assert.deepEqual(actions(), ["define", "sentences", "grammar", "lookup", "questions"]);
  assert.equal(Number((await page.locator("#session-token-count").textContent()).replace(/\D/g, "")), db.budget.used);
  assert.deepEqual(errors, []);
}

async function testLibrary(browser, url) {
  const page = await browser.newPage();
  const db = await mockStudy(page);
  db.material_sentences[1].translation_text = null;
  await page.goto(url);
  await page.locator(".translate").first().click();
  assert.equal(db.calls.length, 0);
  await page.locator("#translate-all").click();
  await page.locator(".line").nth(1).getByText("English line 1").waitFor();
  assert.deepEqual(db.calls[0].positions, [1]);
  await page.locator("#delete-lesson").click();
  await page.locator("#confirm-remove").click();
  await page.locator("#delete-lesson").waitFor({ state: "hidden" });
  await page.locator("#my-words").click();
  assert.equal(await page.locator("#library-content .row").count(), db.study_words.length);
  await page.locator("#library-toggle").click();
  const card = page.locator(".flip");
  const front = await card.textContent();
  await card.click();
  assert.notEqual(await card.textContent(), front);
  await page.locator("#library .close").click();
  await page.locator("#language").selectOption("delete");
  await page.locator("#confirm-remove").click();
  await page.getByText(/cannot be undone/).waitFor();
  assert.equal(db.user_languages.length, 1);
  await page.locator("#confirm-remove").click();
  await page.locator("#first-language").waitFor();
  assert.equal(db.user_languages.length, 0);
  await page.close();
}

async function run() {
  const executablePath = process.env.CHROMIUM_PATH || (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined);
  const browser = await chromium.launch({ executablePath });
  const server = await serveStudy();
  try {
    await testAccess(browser, server.url);
    await testMobile(browser, server.url);
    await testLibrary(browser, server.url);
    await testStudy(browser, server.url);
    console.log("Private study browser smoke test passed.");
  } finally {
    await browser.close();
    server.close();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
