// Short, predictable intervals for self-rated recall, indexed from easy to hard.
const intervals = [14 * 1440, 7 * 1440, 3 * 1440, 1440, 10];

export function dueAt(word) {
  if (!word.reviewed_at || !word.difficulty) return 0;
  return Date.parse(word.reviewed_at) + intervals[word.difficulty - 1] * 60000;
}

export function reviewQueue(words, selected, now = Date.now()) {
  const cards = words.filter(word => word.definition && (!selected.size || selected.has(word.id)));
  const due = cards.filter(word => dueAt(word) <= now);
  // Give previously missed cards a turn even in decks with many new words.
  const queue = !selected.size && due.length ? due : cards;
  queue.sort((a, b) => (dueAt(a) || now) - (dueAt(b) || now));
  return { ids: queue.slice(0, 10).map(word => word.id), due: due.length };
}
