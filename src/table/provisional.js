'use strict';
// Full time: put our result into the snapshot before the next video confirms it.
// Pure: applyFullTime(snapshot, matchEntry, opts) → { snapshot, league, change }.
//
// - League matches update our row and the opponent's (we know their result too), re-sort the table
//   and mark it provisional: other results that round aren't known, and head-to-head tie-breaks
//   can't be worked out.
// - Every match adds a result (with scorers from the goal log), removes the fixture and moves
//   "next fixture" on.
// Call it on the snapshot as it was before full time; that's what makes re-applying after a score
// correction safe.

const { scoreFromEvents, outcome } = require('../match/log');
const { matchTeam } = require('../lib/fuzzy');

const CLUB_SYNC = ['pos', 'played', 'w', 'd', 'l', 'gf', 'ga', 'pts'];
const collator = new Intl.Collator('en', { sensitivity: 'base' });

/** Points, then goal difference, then goals scored, then name. Renumbers positions. */
function sortTable(rows) {
  return [...rows]
    .map((r) => ({ ...r }))
    .sort((a, b) => b.pts - a.pts || b.gd - a.gd || b.gf - a.gf || collator.compare(a.team, b.team))
    .map((r, i) => ({ ...r, pos: i + 1 }));
}

function isLeague(competition, snapshot, config, opponent) {
  const names = [snapshot?.meta?.competition, config?.club?.competition, config?.league?.name].filter(Boolean).map((x) => x.toLowerCase());
  if (competition) return names.includes(String(competition).toLowerCase()) || /second division|segunda|laliga 2|liga hypermotion/i.test(competition);
  // Typed opponent with no competition: count it as league if they're in our table.
  return !!matchTeam(opponent, (snapshot?.table || []).map((t) => t.team));
}

function addResult(row, us, them) {
  const r = { ...row };
  r.played += 1;
  r.gf += us;
  r.ga += them;
  r.gd = r.gf - r.ga;
  if (us > them) { r.w += 1; r.pts += 3; } else if (us === them) { r.d += 1; r.pts += 1; } else { r.l += 1; }
  return r;
}

function scorersOf(entry) {
  return (entry.events || [])
    .filter((e) => e.type === 'goal' && e.side === 'us')
    .map((e) => ({ name: e.scorer || null, playerId: e.scorerId || null, minute: e.minute ?? null, ownGoal: !!e.ownGoal, assist: e.assister || null }));
}

/**
 * @param {object} snapshot  stream data as it was before this full time
 * @param {object} entry     match-log entry (ended)
 * @param {object} [opts]  table: false updates the result and fixtures only (the table was confirmed since)
 * @returns {{ snapshot: object, league: boolean, change: object|null }}
 */
function applyFullTime(snapshot, entry, { config = {}, now = new Date(), table = true } = {}) {
  if (!snapshot) throw new Error('No data yet: run /update-from-video first');
  const s = structuredClone(snapshot);
  const final = entry.final || scoreFromEvents(entry);
  const res = outcome(final);
  const date = entry.date || s.meta?.inGameDate || null;

  // Result (replaces an earlier copy of the same match).
  s.results = (s.results || []).filter((r) => r.matchId !== entry.matchId);
  s.results.push({
    date, opponent: entry.opponent, venue: entry.venue || 'H', competition: entry.competition || null, round: null,
    score: { us: final.us, them: final.them }, outcome: res, note: null,
    scorers: scorersOf(entry), matchId: entry.matchId, source: 'stream',
  });
  s.results.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

  // Fixture: the one we just played (same date and opponent, else the first against them).
  const fx = s.fixtures || [];
  let i = fx.findIndex((f) => f.date === date && f.opponent === entry.opponent);
  if (i === -1) i = fx.findIndex((f) => f.opponent === entry.opponent);
  if (i !== -1) fx.splice(i, 1);
  s.fixtures = fx;
  s.club = { ...(s.club || {}), nextFixture: fx[0] || null };

  const league = isLeague(entry.competition, snapshot, config, entry.opponent);
  let change = null;
  const ourRow = (s.table || []).find((t) => t.ours);
  if (table && league && ourRow && [ourRow.played, ourRow.w, ourRow.d, ourRow.l, ourRow.gf, ourRow.ga, ourRow.pts].every((v) => typeof v === 'number')) {
    const oppName = matchTeam(entry.opponent, s.table.filter((t) => !t.ours).map((t) => t.team))?.team || null;
    const rows = s.table.map((t) => {
      if (t.ours) return addResult(t, final.us, final.them);
      if (oppName && t.team === oppName && typeof t.played === 'number') return addResult(t, final.them, final.us);
      return t;
    });
    s.table = sortTable(rows);
    const after = s.table.find((t) => t.ours);
    change = { from: ourRow.pos, to: after.pos, pts: after.pts, ptsBefore: ourRow.pts, played: after.played, result: res, score: `${final.us}–${final.them}`, opponent: entry.opponent };
    for (const k of CLUB_SYNC) s.club[k] = after[k];
    const form = Array.isArray(s.club.form) ? s.club.form : [];
    s.club.form = [...form, res].slice(-Math.max(5, form.length));
    if (Array.isArray(after.form)) after.form = [...after.form, res].slice(-Math.max(5, after.form.length));
    s.tableStatus = { provisional: true, source: 'ft', matchId: entry.matchId, updatedAt: now.toISOString(), change };
  }
  return { snapshot: s, league, change };
}

/** Our position and points, for the table log. */
function ourLine(snapshot) {
  const row = (snapshot?.table || []).find((t) => t.ours);
  return { ourPos: row?.pos ?? null, ourPts: row?.pts ?? null, played: row?.played ?? null };
}

module.exports = { applyFullTime, sortTable, isLeague, ourLine, CLUB_SYNC };
