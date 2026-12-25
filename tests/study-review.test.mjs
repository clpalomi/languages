import test from "node:test";
import assert from "node:assert/strict";
import { dueAt, reviewQueue } from "../js/study-review.js";

const now = Date.UTC(2026, 11, 2);
const reviewed = (difficulty, minutesAgo) => ({
  id: String(difficulty), definition: "meaning", difficulty,
  reviewed_at: new Date(now - minutesAgo * 60_000).toISOString(),
});

test("each increase in difficulty shortens the next review interval", () => {
  const dates = [1, 2, 3, 4, 5].map(score => dueAt(reviewed(score, 0)));
  assert.ok(dates.every((date, i) => i === 0 || date < dates[i - 1]));
  assert.equal(dates[4], now + 600_000);
});

test("prioritize overdue cards, omit undefined words and limit automatic sets to ten", () => {
  const words = Array.from({ length: 15 }, (_, i) => ({ id: "new" + i, definition: "new" }));
  words.push(reviewed(1, 30), reviewed(5, 20), { id: "missing", definition: null });
  const { ids, due } = reviewQueue(words, new Set(), now);
  assert.equal(due, 16);
  assert.equal(ids.length, 10);
  assert.equal(ids[0], "5");
  assert.ok(!ids.includes("1") && !ids.includes("missing"));
});

test("allow chosen words to be re-rated early and exclude missing definitions", () => {
  const words = [reviewed(1, 1), reviewed(5, 20), { id: "missing", definition: null }];
  assert.deepEqual(reviewQueue(words, new Set(["1", "missing"]), now), { ids: ["1"], due: 0 });
  assert.deepEqual(reviewQueue([words[0]], new Set(), now), { ids: ["1"], due: 0 });
});
