'use strict';
// Finds a squad player from what someone typed in chat: "!lima", "!Luis Lima", "!sáenz",
// "!saenz", "!kombila" (one typo), or an alias from chants.json. Two players matching equally
// well is no match, so chat never pops the wrong player's chant.

const { levenshtein } = require('./fuzzy');

function normaliseName(s) {
  return String(s || '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[._'’\-]/g, ' ')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "Luis Lima" → "Lima", "Morad El Bakhtaoui" → "El Bakhtaoui", "André" → "André". */
function surname(name) {
  const words = String(name || '').trim().split(/\s+/);
  return words.length > 1 ? words.slice(1).join(' ') : words[0] || '';
}

/** Every way chat might name this player, best first: [{ key, score }]. */
function keysFor(p, entry) {
  const keys = [];
  const add = (text, score) => {
    const key = normaliseName(text);
    if (key && !keys.some((k) => k.key === key)) keys.push({ key, score });
  };
  add(p.name, 1);
  for (const a of entry?.aliases || []) add(a, 1);
  add(surname(p.name), 1);
  const words = normaliseName(p.name).split(' ');
  if (words.length > 2) add(words[words.length - 1], 0.95); // "bakhtaoui"
  if (words.length > 1) add(words[0], 0.9); // first names lose to surnames
  return keys;
}

/**
 * Best squad player for `query`, or null (no match, or a tie). chants is the chants.json object
 * (keyed by player id) for aliases. Returns { player, score }.
 */
function findPlayer(query, squad, chants = {}) {
  const q = normaliseName(query);
  if (!q) return null;
  const scored = [];
  for (const p of squad || []) {
    if (!p?.id || !p.name) continue;
    let best = 0;
    for (const { key, score } of keysFor(p, chants[p.id])) {
      if (key === q) best = Math.max(best, score);
      else if (q.length >= 5 && key.length >= 5 && levenshtein(q, key) === 1) best = Math.max(best, score * 0.8);
    }
    if (best > 0) scored.push({ player: p, score: best });
  }
  scored.sort((a, b) => b.score - a.score);
  const [top, next] = scored;
  if (!top) return null;
  if (next && next.score === top.score) return null;
  return top;
}

module.exports = { findPlayer, normaliseName, surname };
