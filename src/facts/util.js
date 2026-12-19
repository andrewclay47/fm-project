'use strict';
// Small helpers shared by the fact rules and insights. All pure.

const { plain, slug } = require('../lib/parse');

function ord(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const PARTICLES = new Set(['el', 'de', 'da', 'di', 'del', 'dos', 'das', 'van', 'von', 'der', 'le', 'la', 'ben', 'al', 'bin', 'mac', 'st']);

/** "Morad El Bakhtaoui" → "El Bakhtaoui", "Luis Lima" → "Lima". Falls back to the full name on clashes. */
function makeShortNames(squad = []) {
  const short = (name) => {
    const parts = String(name).trim().split(/\s+/);
    if (parts.length < 2) return name;
    let i = parts.length - 1;
    while (i > 1 && PARTICLES.has(plain(parts[i - 1]))) i -= 1;
    return parts.slice(i).join(' ');
  };
  const counts = new Map();
  for (const p of squad) counts.set(short(p.name), (counts.get(short(p.name)) || 0) + 1);
  return (name) => {
    const s = short(name);
    return counts.get(s) > 1 ? name : s;
  };
}

/** Club display name: the nickname from config ("Andorra"), else the snapshot's club name. */
function clubLabel(snapshot, config) {
  return config?.club?.nickname || snapshot?.club?.nickname || snapshot?.club?.name || 'Andorra';
}

/** Replace the club's full name and aliases in a headline with the display name. */
function renameClub(text, snapshot, config) {
  const label = clubLabel(snapshot, config);
  const names = [snapshot?.club?.name, ...(config?.club?.aliases || [])].filter(Boolean)
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const n of names) {
    if (n === label) continue;
    out = out.split(n).join(label);
  }
  return out;
}

const totalApps = (p) => (p.apps ?? 0) + (p.subApps ?? 0);

function fmtMoney(n) {
  if (n == null) return null;
  if (n >= 1e6) return `$${+(n / 1e6).toFixed(n >= 1e7 ? 1 : 2)}M`.replace(/\.0+M$/, 'M');
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${n}`;
}

/** Money object → "$6M–$7.2M" or "$275K". */
function fmtMoneyRange(m) {
  if (!m || m.min == null) return null;
  if (m.max == null || m.max === m.min) return fmtMoney(m.min) + (m.max == null ? '+' : '');
  return `${fmtMoney(m.min)}–${fmtMoney(m.max)}`;
}

/** "Expected Goals Prevented/90 Minutes" → "expected goals prevented per 90". Keeps xG-style words. */
function statLabel(title) {
  return String(title)
    .replace(/\s*\/\s*90 Minutes/i, ' per 90')
    .replace(/\s*\(%\)/, ' %')
    .split(/\s+/)
    .map((w) => (/[A-Z]/.test(w.slice(1)) || /^[A-Z]{2,}$/.test(w) ? w : w.toLowerCase()))
    .join(' ')
    .trim();
}

/** A ranking value with its unit: 56 in a "%" column → "56%". */
function fmtStat(value, column = '') {
  if (value == null) return null;
  if (typeof value === 'number' && /%/.test(column)) return `${value}%`;
  return String(value);
}

const competitive = (results = []) => results.filter((r) => r.competition && !/friendly/i.test(r.competition) && r.score);

function leagueResults(snapshot) {
  const comp = snapshot?.meta?.competition || snapshot?.club?.nextFixture?.competition;
  return competitive(snapshot?.results).filter((r) => !comp || r.competition === comp);
}

const byDate = (a, b) => String(a.date).localeCompare(String(b.date));

function scoreText(r) {
  return `${r.score.us}-${r.score.them}`;
}

/** "4-3 win at Espanyol", "0-2 defeat v Elche", "1-1 draw at Huesca" */
function resultPhrase(r) {
  const word = r.outcome === 'W' ? 'win' : r.outcome === 'L' ? 'defeat' : 'draw';
  const where = r.venue === 'A' ? 'at' : 'v';
  const pens = r.note === 'pens' ? ' (pens)' : r.note === 'aet' ? ' (aet)' : '';
  return `${scoreText(r)} ${word} ${where} ${r.opponent}${pens}`;
}

/** Ranks on tiny counts ("joint top for penalties saved: 1") or cut-off values say nothing. */
function meaningless(row) {
  const v = row.value;
  if (typeof v === 'string' && /…|\.\.\./.test(v)) return true;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^\d.-]/g, ''));
  if (Number.isFinite(n) && n === 0) return true;
  if (row.tied && Number.isFinite(n) && Math.abs(n) <= 2 && Number.isInteger(n)) return true;
  if (row.tied && /^100%?$/.test(String(v).trim())) return true;
  return false;
}

const keyOf = (...parts) => parts.map((p) => slug(String(p))).join(':');

module.exports = {
  ord, plural, makeShortNames, clubLabel, renameClub, totalApps, fmtMoney, fmtMoneyRange,
  statLabel, fmtStat, meaningless, competitive, leagueResults, byDate, scoreText, resultPhrase, keyOf,
};
