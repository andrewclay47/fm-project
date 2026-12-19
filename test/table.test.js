'use strict';
// Table checks, team-name matching and the full-time (provisional) update. Pure functions.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { validateTable } = require('../src/validate/table');
const { validateSnapshot } = require('../src/validate');
const { matchTeam, normaliseTeam, similarity } = require('../src/lib/fuzzy');
const { applyFullTime, sortTable, isLeague } = require('../src/table/provisional');
const { tableEntry } = require('../src/table/log');

const snapshot = require(path.join(__dirname, '..', 'data', 'stream-data.json'));
const TEAMS = snapshot.table.map((t) => t.team);
const clone = (x) => structuredClone(x);
const entryFor = (us, them, extra = {}) => ({
  matchId: '2032-01-24-levante-b', date: '2032-01-24', opponent: 'Levante B', venue: 'H', competition: 'Second Division',
  endedAt: '2026-12-19T20:00:00Z', final: { us, them },
  events: [
    ...Array.from({ length: us }, (_, i) => ({ id: `g${i + 1}`, type: 'goal', side: 'us', scorer: i === 0 ? 'Luis Lima' : null, scorerId: i === 0 ? 'luis-lima' : null, minute: 20 + i })),
    ...Array.from({ length: them }, (_, i) => ({ id: `t${i + 1}`, type: 'goal', side: 'them', minute: 60 + i })),
  ],
  ...extra,
});

// ------------------------------------------------------------------ fuzzy names
test('fuzzy: accents, prefixes, abbreviations, unknown teams', () => {
  assert.equal(normaliseTeam('F.C. Andorra'), 'andorra');
  assert.equal(normaliseTeam('Córdoba'), 'cordoba');
  assert.equal(matchTeam('Cordoba', TEAMS).team, 'Córdoba');
  assert.equal(matchTeam('FC Andorra', TEAMS).team, 'F.C. Andorra');
  assert.equal(matchTeam('F.C.Andorra', TEAMS).team, 'F.C. Andorra');
  assert.equal(matchTeam('Sporting Gijón', TEAMS).team, 'S. Gijón');
  assert.equal(matchTeam('Real Madrid B', TEAMS).team, 'R. Madrid B');
  assert.equal(matchTeam('Athletic Bilbao B', TEAMS).team, 'A. Bilbao B');
  assert.equal(matchTeam('LevanteB', TEAMS).team, 'Levante B');
  assert.equal(matchTeam('QA.Bilbao B', TEAMS).team, 'A. Bilbao B', 'a club badge read as a letter');
  assert.equal(matchTeam('Almeira', TEAMS).team, 'Almería', 'two letters swapped');
  assert.equal(matchTeam('Racing Santander', TEAMS), null);
  assert.equal(matchTeam('Barcelona', ['Barcelona B', 'Barcelona C']), null, 'two equally close teams: no guess');
  assert.ok(similarity('Leganés', 'Leganes') === 1);
});

// ------------------------------------------------------------------ validateTable
test('validateTable: the real table passes; each check fires', () => {
  assert.deepEqual(validateTable(snapshot.table, { strict: true, knownTeams: TEAMS }), []);

  const t = clone(snapshot.table);
  t[0].pts = 50; // 3×17 + 2 = 53
  t[1].played = 23;
  t[2].gd = 99;
  t[3].team = 'Racing Santander';
  t[4].w = null;
  const p = validateTable(t, { strict: true, knownTeams: TEAMS });
  const has = (team, field, re) => p.some((x) => x.team === team && x.field === field && re.test(x.message));
  assert.ok(has('Cartagena', 'pts', /Points 50/));
  assert.ok(has('Vigo', 'played', /Played 23/));
  assert.ok(has('Elche', 'gd', /GD 99/));
  assert.ok(has('Racing Santander', 'team', /not a team/));
  assert.ok(has('Huelva', 'w', /could not be read/));
  assert.ok(p.some((x) => /Missing from the scan: Espanyol/.test(x.message)));

  const dup = clone(snapshot.table);
  dup[5].team = 'Vigo';
  assert.ok(validateTable(dup, { knownTeams: TEAMS }).some((x) => /twice/.test(x.message)));

  const short = clone(snapshot.table).slice(0, 20);
  assert.ok(validateTable(short, { strict: true }).some((x) => /Expected 22 teams/.test(x.message) && x.severity === 'error'));

  const gap = clone(snapshot.table);
  gap[7].pos = 9;
  assert.ok(validateTable(gap).some((x) => x.field === 'pos'));
});

test('validateTable: played and points never go down against the confirmed table', () => {
  const now = clone(snapshot.table);
  const prev = clone(snapshot.table);
  prev[9].played = 25; // Andorra had played more before?
  prev[0].pts = 56;
  const p = validateTable(now, { previous: prev });
  assert.ok(p.some((x) => x.team === 'F.C. Andorra' && /Played went down from 25 to 24/.test(x.message)));
  assert.ok(p.some((x) => x.team === 'Cartagena' && /Points went down from 56 to 53/.test(x.message)));
});

test('validateSnapshot keeps its table flag wording', () => {
  const s = clone(snapshot);
  s.table[0].pts = 50;
  s.table = s.table.slice(0, 21);
  const flags = [];
  validateSnapshot(s, null, (p, value, reason, frame, severity = 'warn') => flags.push({ p, reason, severity }));
  assert.ok(flags.some((f) => f.p === 'table.1(Cartagena).pts' && /Points 50 ≠ 3×17 \+ 2 = 53/.test(f.reason) && f.severity === 'error'));
  assert.ok(flags.some((f) => f.p === 'table' && /Expected 22 teams in the Second Division table, read 21/.test(f.reason) && f.severity === 'warn'));
});

// ------------------------------------------------------------------ sorting and full time
test('sortTable: points, goal difference, goals for, name', () => {
  const rows = sortTable([
    { team: 'B', pts: 10, gd: 2, gf: 5 }, { team: 'A', pts: 10, gd: 2, gf: 5 },
    { team: 'C', pts: 10, gd: 3, gf: 1 }, { team: 'D', pts: 12, gd: -5, gf: 1 }, { team: 'E', pts: 10, gd: 2, gf: 9 },
  ]);
  assert.deepEqual(rows.map((r) => r.team), ['D', 'C', 'E', 'A', 'B']);
  assert.deepEqual(rows.map((r) => r.pos), [1, 2, 3, 4, 5]);
});

test('full time: a win moves us up, updates both rows, the result, fixtures and club', () => {
  const { snapshot: s, league, change } = applyFullTime(snapshot, entryFor(2, 0), { now: new Date('2026-12-19T20:00:00Z') });
  assert.equal(league, true);
  const us = s.table.find((t) => t.ours);
  assert.deepEqual([us.played, us.w, us.d, us.l, us.gf, us.ga, us.gd, us.pts], [25, 10, 7, 8, 30, 30, 0, 37]);
  assert.equal(us.pos, 9, '37 pts, GD 0: behind Granada (37, +4) on goal difference, ahead of Vallecano (36)');
  assert.deepEqual(change, { from: 10, to: 9, pts: 37, ptsBefore: 34, played: 25, result: 'W', score: '2–0', opponent: 'Levante B' });
  const lev = s.table.find((t) => t.team === 'Levante B');
  assert.deepEqual([lev.played, lev.l, lev.ga, lev.pts], [25, 14, 41, 19]);
  assert.deepEqual(validateTable(s.table, { strict: true, knownTeams: TEAMS }), [], 'still a valid table');
  assert.equal(s.tableStatus.provisional, true);
  assert.equal(s.tableStatus.source, 'ft');

  const r = s.results.at(-1);
  assert.equal(r.opponent, 'Levante B');
  assert.deepEqual(r.score, { us: 2, them: 0 });
  assert.equal(r.outcome, 'W');
  assert.equal(r.scorers[0].name, 'Luis Lima');
  assert.equal(r.scorers.length, 2);
  assert.equal(r.matchId, '2032-01-24-levante-b');
  assert.equal(s.fixtures[0].opponent, 'R. Madrid B', 'played fixture removed');
  assert.equal(s.club.nextFixture.opponent, 'R. Madrid B');
  assert.deepEqual([s.club.pos, s.club.pts, s.club.played, s.club.w, s.club.gf], [9, 37, 25, 10, 30]);
  assert.deepEqual(s.club.form, ['D', 'L', 'W', 'W', 'W']);

  const flags = [];
  validateSnapshot(s, snapshot, (p, v, reason, f, sev = 'warn') => { if (sev === 'error') flags.push(`${p}: ${reason}`); });
  assert.deepEqual(flags, [], 'the updated snapshot passes the video checks too');
  assert.equal(snapshot.table[9].played, 24, 'input untouched');
});

test('full time: draw and loss; staying put; tie-breaks', () => {
  const draw = applyFullTime(snapshot, entryFor(1, 1));
  const us = draw.snapshot.table.find((t) => t.ours);
  assert.deepEqual([us.d, us.pts, us.pos], [8, 35, 10]);
  assert.equal(draw.change.from, 10);
  assert.equal(draw.change.to, 10);

  const loss = applyFullTime(snapshot, entryFor(0, 3));
  const l = loss.snapshot.table.find((t) => t.ours);
  assert.deepEqual([l.l, l.pts, l.gd], [9, 34, -5]);
  assert.equal(l.pos, 10, 'Barcelona B (33) cannot pass on the same night in our data');
  assert.deepEqual(loss.snapshot.club.form.slice(-1), ['L']);

  // Level on points with a team above: goal difference decides.
  const s2 = clone(snapshot);
  s2.table.find((t) => t.team === 'Vallecano').gd = -3; // 36 pts, GD -3
  const tie = applyFullTime(s2, entryFor(1, 0, { final: { us: 1, them: 0 } }));
  // Andorra 37 pts > Vallecano 36: just ahead on points.
  assert.ok(tie.snapshot.table.findIndex((t) => t.ours) < tie.snapshot.table.findIndex((t) => t.team === 'Vallecano'));
});

test('full time: a cup match keeps the table but adds the result and moves the fixture on', () => {
  const s = clone(snapshot);
  s.fixtures.unshift({ date: '2032-01-21', opponent: 'Real Betis', venue: 'H', competition: 'Copa del Rey' });
  const res = applyFullTime(s, { ...entryFor(1, 2), matchId: '2032-01-21-real-betis', date: '2032-01-21', opponent: 'Real Betis', competition: 'Copa del Rey' });
  assert.equal(res.league, false);
  assert.equal(res.change, null);
  assert.deepEqual(res.snapshot.table, s.table);
  assert.equal(res.snapshot.tableStatus, undefined);
  assert.equal(res.snapshot.results.at(-1).opponent, 'Real Betis');
  assert.equal(res.snapshot.fixtures[0].opponent, 'Levante B');
  assert.equal(isLeague(null, snapshot, {}, 'Elche'), true, 'typed opponent from our table counts as league');
  assert.equal(isLeague(null, snapshot, {}, 'Celtic'), false);
});

test('full time: re-applying from the pre-match copy replaces the earlier result', () => {
  const first = applyFullTime(snapshot, entryFor(1, 0));
  const again = applyFullTime(snapshot, entryFor(1, 1));
  assert.equal(again.snapshot.results.filter((r) => r.matchId === '2032-01-24-levante-b').length, 1);
  assert.equal(again.snapshot.table.find((t) => t.ours).pts, 35);
  // Applying on top of an already-updated snapshot (results only) keeps one copy of the result.
  const resultsOnly = applyFullTime(first.snapshot, entryFor(2, 0), { table: false });
  assert.equal(resultsOnly.snapshot.results.filter((r) => r.matchId === '2032-01-24-levante-b').length, 1);
  assert.deepEqual(resultsOnly.snapshot.results.at(-1).score, { us: 2, them: 0 });
  assert.deepEqual(resultsOnly.snapshot.table, first.snapshot.table, 'table left alone');
});

test('table log entry carries our line and a slim table', () => {
  const e = tableEntry(snapshot, { source: 'video', at: new Date('2026-12-19T00:00:00Z') });
  assert.equal(e.source, 'video');
  assert.equal(e.provisional, false);
  assert.deepEqual([e.ourPos, e.ourPts, e.played], [10, 34, 24]);
  assert.equal(e.table.length, 22);
  assert.equal(e.table[9].ours, true);
  assert.equal(e.table[0].form, undefined);
});
