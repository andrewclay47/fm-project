'use strict';
// Fixes to data/stream-data.json from the control panel's Review tab. Only a fixed list of fields can
// be changed; derived values are recomputed; the result must pass the same checks as a video update.
//
// applyEdit(snapshot, { section, key, changes, remove }) → new snapshot (throws EditError on bad input)
// checkEdit(before, after) → problems introduced by the edit (existing problems don't block a save)

const { validateSnapshot } = require('./validate');
const { parseMoney } = require('./lib/parse');

class EditError extends Error {
  constructor(message, problems = []) {
    super(message);
    this.problems = problems;
  }
}

// ---- field cleaners: '' means "not known" (null) ----
const blank = (v) => v == null || (typeof v === 'string' && v.trim() === '');
const int = (v) => {
  if (blank(v)) return null;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new EditError(`"${v}" is not a whole number`);
  return n;
};
const num = (v) => {
  if (blank(v)) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new EditError(`"${v}" is not a number`);
  return n;
};
const str = (max = 80) => (v) => (blank(v) ? null : String(v).trim().slice(0, max));
const reqStr = (max = 80) => (v) => {
  if (blank(v)) throw new EditError('A name is required');
  return String(v).trim().slice(0, max);
};
const date = (v) => {
  if (blank(v)) return null;
  const t = String(v).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new EditError(`Dates are YYYY-MM-DD ("${t}")`);
  return t;
};
const venue = (v) => {
  const t = String(v || '').toUpperCase();
  if (!['H', 'A', 'N'].includes(t)) throw new EditError('Venue is H, A or N');
  return t;
};
const form = (v) => {
  const arr = Array.isArray(v) ? v : String(v || '').toUpperCase().replace(/[^WDL]/g, '').split('');
  if (arr.some((x) => !['W', 'D', 'L'].includes(x))) throw new EditError('Form is a list of W, D and L');
  return arr.slice(-6);
};
const money = (v) => (blank(v) ? null : parseMoney(String(v)));

const FIELDS = {
  club: { pos: int, played: int, w: int, d: int, l: int, gf: int, ga: int, pts: int, form },
  table: { pos: int, team: reqStr(60), played: int, w: int, d: int, l: int, gf: int, ga: int, pts: int },
  fixtures: { date, time: str(10), opponent: reqStr(60), venue, competition: str(60) },
  results: { date, opponent: reqStr(60), venue, competition: str(60), us: int, them: int, note: str(120) },
  squad: {
    name: reqStr(80), position: str(40), age: int, nationality: str(20), shirt: int,
    apps: int, subApps: int, goals: int, assists: int, avgRating: num, cleanSheets: int, mins: int, pom: int,
    value: money, salary: money, contractEnd: date,
  },
};

const CLUB_SYNC = ['pos', 'played', 'w', 'd', 'l', 'gf', 'ga', 'pts'];

function clean(section, changes) {
  const spec = FIELDS[section];
  if (!spec) throw new EditError(`"${section}" can't be edited here`);
  const out = {};
  for (const [k, v] of Object.entries(changes || {})) {
    if (!spec[k]) throw new EditError(`"${k}" can't be edited in ${section}`);
    out[k] = spec[k](v);
  }
  return out;
}

const byDate = (a, b) => String(a.date || '').localeCompare(String(b.date || ''));
const outcomeOf = (s) => (s.us > s.them ? 'W' : s.us < s.them ? 'L' : 'D');

function applyEdit(snapshot, { section, key, changes, remove = false } = {}) {
  if (!snapshot) throw new EditError('No data yet: run /update-from-video first');
  const s = structuredClone(snapshot);
  const c = remove ? {} : clean(section, changes);

  if (section === 'club') {
    s.club = { ...s.club, ...c };
    // Keep our table row in step with the club summary.
    const row = (s.table || []).find((r) => r.ours);
    if (row) for (const k of CLUB_SYNC) if (k in c && c[k] != null) row[k] = c[k];
    if (row && ('gf' in c || 'ga' in c)) row.gd = row.gf - row.ga;
  } else if (section === 'table') {
    const row = (s.table || []).find((r) => r.team === key);
    if (!row) throw new EditError(`${key} is not in the table`);
    Object.assign(row, c);
    if (typeof row.gf === 'number' && typeof row.ga === 'number') row.gd = row.gf - row.ga;
    s.table.sort((a, b) => (a.pos ?? 99) - (b.pos ?? 99));
    if (row.ours) for (const k of CLUB_SYNC) if (k in c) s.club[k] = row[k];
  } else if (section === 'fixtures' || section === 'results') {
    const list = s[section] || (s[section] = []);
    const isNew = key == null || key === '' || key === 'new';
    const i = isNew ? -1 : Number(key);
    if (!isNew && !(Number.isInteger(i) && list[i])) throw new EditError(`No ${section.slice(0, -1)} at row ${key}`);
    if (remove) {
      if (isNew) throw new EditError('Pick a row to remove');
      list.splice(i, 1);
    } else {
      const base = isNew ? (section === 'results' ? { score: { us: 0, them: 0 }, scorers: [] } : {}) : list[i];
      const { us, them, ...rest } = c;
      const row = { ...base, ...rest };
      if (section === 'results') {
        row.score = { us: us ?? row.score?.us ?? 0, them: them ?? row.score?.them ?? 0 };
        if (row.score.us == null || row.score.them == null) throw new EditError('A result needs both scores');
        row.outcome = outcomeOf(row.score);
      }
      if (isNew && (!row.opponent || !row.venue)) throw new EditError('A new row needs an opponent and a venue');
      if (isNew) list.push(row);
      else list[i] = row;
      list.sort(byDate);
    }
    if (section === 'fixtures') s.club = { ...s.club, nextFixture: list[0] || null };
  } else if (section === 'squad') {
    const p = (s.squad || []).find((x) => x.id === key);
    if (!p) throw new EditError(`No player with id ${key}`);
    Object.assign(p, c);
  } else {
    throw new EditError(`"${section}" can't be edited here`);
  }
  return s;
}

/** Problems in `after` that weren't already in `before` (so an old problem never blocks a fix). */
function checkEdit(before, after) {
  const collect = (snap) => {
    const out = [];
    validateSnapshot(snap, null, (p, value, reason, frame, severity = 'warn') => {
      // "table.10(F.C. Andorra).pts" → "F.C. Andorra", "squad.luis-lima.goals" → "luis-lima.goals"
      const where = String(p).replace(/^table\.\d+\((.*)\)(\.\w+)?$/, '$1').replace(/^squad\./, '');
      if (severity === 'error') out.push(`${where}: ${reason}`);
    });
    return out;
  };
  const old = new Set(before ? collect(before) : []);
  return collect(after).filter((x) => !old.has(x));
}

/** One-line summary of what changed, for the edit log. */
function describeEdit({ section, key, changes, remove }, before, after) {
  const what = section === 'club' ? 'Club' : section === 'squad'
    ? (after.squad.find((p) => p.id === key)?.name || key)
    : section === 'table' ? key : `${section} row ${key ?? 'new'}`;
  if (remove) return `${what}: removed`;
  return `${what}: ${Object.entries(changes || {}).map(([k, v]) => `${k} → ${Array.isArray(v) ? v.join('') : (v === '' ? '—' : v)}`).join(', ')}`;
}

module.exports = { applyEdit, checkEdit, describeEdit, EditError, FIELDS };
