'use strict';
// Fun-facts engine. Pure and deterministic: generateFacts(snapshot, history) → facts[].
// Each fact: { id, category, badge, priority (1–100), text, subjects, key, sourcePaths, source }.
// Good and bad news are ranked the same way: priority reflects how interesting a fact is, nothing else.

const { slug } = require('../lib/parse');
const { loadConfig } = require('../lib/config');
const { makeShortNames, clubLabel } = require('./util');

const RULES = [
  require('./rules/sinceLastStream'),
  require('./rules/news'),
  require('./rules/ranks'),
  require('./rules/milestones'),
  require('./rules/comparisons'),
];

const BADGES = {
  'since-last-stream': 'SINCE LAST STREAM',
  news: 'NEWS',
  'league-rank': 'LEAGUE RANK',
  milestone: 'MILESTONE',
  record: 'SEASON RECORD',
  comparison: 'BY THE NUMBERS',
  story: 'THE STORY',
  flavour: 'EXTRA',
};

const MAX_LEN = 90;
// Most facts any one category may contribute, so the ticker stays varied.
const CATEGORY_CAPS = { 'league-rank': 15, news: 8, milestone: 8 };

/** The snapshot to compare against: the latest archived one that isn't this snapshot. */
function previousSnapshot(current, history) {
  const prior = (history || []).filter((h) => h && h.meta
    && !(h.meta.updatedAt && h.meta.updatedAt === current.meta?.updatedAt)
    && (h.meta.inGameDate || '') <= (current.meta?.inGameDate || '\uffff'));
  return prior.length ? prior[prior.length - 1] : null;
}

const words = (t) => new Set(String(t).toLowerCase().replace(/[^a-z0-9áéíóúñçàèïü ]/g, ' ').split(/\s+/).filter((w) => w.length > 2));
function similar(a, b) {
  const A = words(a); const B = words(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter += 1;
  return inter / (A.size + B.size - inter);
}

/** Keep the higher-priority fact per key, then drop near-duplicate wording. */
function dedupe(facts) {
  const byKey = new Map();
  for (const f of facts) {
    const have = byKey.get(f.key);
    if (!have || f.priority > have.priority || (f.priority === have.priority && f.text.length > have.text.length)) byKey.set(f.key, f);
  }
  const sorted = [...byKey.values()].sort(order);
  const kept = [];
  const perCategory = {};
  for (const f of sorted) {
    if (kept.some((k) => similar(k.text, f.text) >= 0.75)) continue;
    const n = perCategory[f.category] || 0;
    if (CATEGORY_CAPS[f.category] != null && n >= CATEGORY_CAPS[f.category]) continue;
    perCategory[f.category] = n + 1;
    kept.push(f);
  }
  return kept;
}

function order(a, b) {
  return b.priority - a.priority || a.category.localeCompare(b.category) || a.id.localeCompare(b.id);
}

function generateFacts(current, history = [], opts = {}) {
  if (!current) return [];
  const config = opts.config || loadConfig();
  const prev = opts.previous !== undefined ? opts.previous : previousSnapshot(current, history);
  const ctx = {
    cur: current,
    prev,
    history,
    config,
    club: clubLabel(current, config),
    short: makeShortNames(current.squad || []),
    fact(category, key, priority, text, extra = {}) {
      let t = String(text).replace(/\s+/g, ' ').trim();
      if (t.length > MAX_LEN) t = `${t.slice(0, MAX_LEN - 1).replace(/[\s,:;]+\S*$/, '')}…`;
      return {
        id: slug(key).slice(0, 80),
        category,
        badge: BADGES[category] || category.toUpperCase(),
        priority: Math.max(1, Math.min(100, Math.round(priority))),
        text: t,
        subjects: extra.subjects || [],
        key,
        sourcePaths: extra.sourcePaths || [],
        source: 'engine',
      };
    },
  };
  const all = [];
  for (const rule of RULES) {
    try {
      all.push(...rule(ctx));
    } catch (e) {
      // One broken rule (odd data) shouldn't cost the whole set.
      if (opts.strict) throw e;
      all.push(ctx.fact('story', `error:${rule.name}`, 1, `(fact rule ${rule.name} failed: ${e.message})`));
    }
  }
  const facts = dedupe(all.filter((f) => !f.key.startsWith('error:')));
  // Unique ids
  const seen = new Map();
  for (const f of facts) {
    const n = seen.get(f.id) || 0;
    seen.set(f.id, n + 1);
    if (n) f.id = `${f.id}-${n + 1}`;
  }
  return facts;
}

module.exports = { generateFacts, previousSnapshot, dedupe, similar, BADGES, CATEGORY_CAPS };
