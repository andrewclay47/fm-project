'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { generateFacts, previousSnapshot, dedupe } = require('../src/facts');
const { makeShortNames, statLabel } = require('../src/facts/util');
const { playerLines, interest, rankedPlayers } = require('../src/insights');

const config = { club: { name: 'F.C. Andorra', nickname: 'Andorra', aliases: ['FC Andorra', 'F.C. Andorra', 'Andorra'] } };

function team(pos, name, pts, extra = {}) {
  return { pos, team: name, played: 20, w: 0, d: 0, l: 0, gf: 0, ga: 0, gd: 0, pts, ...extra };
}

function result(date, opponent, us, them, venue = 'H', competition = 'Second Division') {
  return { date, opponent, venue, competition, score: { us, them }, outcome: us > them ? 'W' : us < them ? 'L' : 'D', note: null, scorers: [] };
}

/** A small but complete snapshot. Override any part with `over`. */
function snap(over = {}) {
  const table = Array.from({ length: 22 }, (_, i) => team(i + 1, `Team ${i + 1}`, 60 - i * 2));
  table[9] = team(10, 'F.C. Andorra', 34, { ours: true, played: 24 });
  table[2] = team(3, 'Levante B', 56);
  const base = {
    schemaVersion: 1,
    meta: { inGameDate: '2032-01-18', season: '2031/32', competition: 'Second Division', updatedAt: '2026-12-19T20:00:00Z' },
    club: { name: 'F.C. Andorra', nickname: 'Andorra', pos: 10, played: 24, pts: 34, w: 9, d: 7, l: 8, gf: 28, ga: 30, form: ['W', 'W'],
      nextFixture: { date: '2032-01-24', opponent: 'Levante B', venue: 'H', competition: 'Second Division' } },
    table,
    results: [
      result('2031-07-20', 'Friendly FC', 9, 0, 'H', 'Friendly'),
      result('2031-08-10', 'Team 1', 0, 3, 'A'),
      result('2031-09-01', 'Team 2', 5, 0, 'H'),
      result('2031-10-01', 'Team 3', 1, 1, 'A'),
      result('2031-11-01', 'Team 4', 2, 1, 'H'),
      result('2032-01-10', 'Team 5', 1, 0, 'A'),
      result('2032-01-18', 'Espanyol', 4, 3, 'A'),
    ],
    fixtures: [],
    squad: [
      { id: 'luis-lima', name: 'Luis Lima', age: 20, apps: 24, subApps: 1, goals: 9, assists: 6, avgRating: 6.92, pom: 1, position: 'ST (C)', nationality: 'GUA', extra: { xG: 5.1 } },
      { id: 'quentin-ndjantou', name: 'Quentin Ndjantou', age: 24, apps: 23, subApps: 0, goals: 4, assists: 4, avgRating: 6.9, pom: 2, position: 'AM (L)', nationality: 'FRA', value: { raw: '$26M - $32M', min: 26e6, max: 32e6, per: null, truncated: false } },
      { id: 'morad-el-bakhtaoui', name: 'Morad El Bakhtaoui', age: 21, apps: 24, subApps: 0, goals: 1, assists: 3, avgRating: 6.84, position: 'WB (R)', nationality: null },
      { id: 'federico-varese', name: 'Federico Varese', age: 30, apps: 25, subApps: 0, goals: 0, assists: 0, cleanSheets: 4, avgRating: 6.76, pom: 3, position: 'GK', nationality: 'ARG' },
      { id: 'kilian-olivar', name: 'Kilian Olivar', age: 18, apps: 0, subApps: 0, goals: 0, assists: 0, position: 'GK', nationality: 'AND' },
    ],
    leaders: {
      goals: { title: 'Goals', valueColumn: 'Gls', rows: [
        { rank: 1, player: 'Oscar Albiol', team: 'Cartagena', value: 14, ours: false },
        { rank: 4, player: 'Luis Lima', playerId: 'luis-lima', team: 'F.C. Andorra', value: 9, ours: true },
      ] },
      fouls: { title: 'Fouls', valueColumn: 'Fouls', rows: [{ rank: 1, player: 'Morad El Bakhtaoui', playerId: 'morad-el-bakhtaoui', value: 54, ours: true }] },
      'penalties-saved': { title: 'Penalties Saved', valueColumn: 'Pens S', rows: [{ rank: 2, tied: true, player: 'Federico Varese', playerId: 'federico-varese', value: 1, ours: true }] },
    },
    teamRankings: {
      blocks: { title: 'Blocks', valueColumn: 'Blk', rows: [{ rank: 1, team: 'F.C. Andorra', value: 276, ours: true }] },
      'headers-won-ratio': { title: 'Headers Won Ratio (%)', valueColumn: 'Hdr %', rows: [{ rank: 22, team: 'F.C. Andorra', value: 41, ours: true }] },
      'red-cards': { title: 'Red Cards', valueColumn: 'Red', rows: [{ rank: 1, tied: true, team: 'F.C. Andorra', value: 0, ours: true }] },
      'mid-table-stat': { title: 'Shots', valueColumn: 'Shots', rows: [{ rank: 11, team: 'F.C. Andorra', value: 200, ours: true }] },
      'points-per-game': { title: 'Points per Game', valueColumn: 'PPG', rows: [{ rank: 10, team: 'F.C. Andorra', value: 1.42, ours: true }] },
    },
    news: [
      { headline: 'F.C. Andorra lose Ndjantou through injury', tag: 'Injuries' },
      { headline: 'Víctor Manuel Lima injured', tag: 'Injuries' },
      { headline: 'Suárez dazzles Cartagonova crowd', tag: 'Second Division' },
    ],
    inbox: [
      { subject: 'Quentin Ndjantou injured', tag: 'Injuries' },
      { subject: 'Match Preparation: Levante B', tag: 'Match' },
    ],
    nextOpponent: { name: 'Levante B', form: 'LWLLL' },
    predictions: { preseasonPos: 16 },
    finances: { transferBudget: { raw: '$3.21M', min: 3210000, max: 3210000 } },
    tactics: { xi: [{ slot: 'STC', playerId: 'luis-lima' }] },
  };
  return { ...base, ...over };
}

const gen = (s, history = [], opts = {}) => generateFacts(s, history, { config, strict: true, ...opts });
const byKey = (facts, key) => facts.find((f) => f.key === key);
const texts = (facts) => facts.map((f) => f.text);

test('every fact is well formed: priority 1–100, unique ids, badge, short text', () => {
  const facts = gen(snap());
  assert.ok(facts.length > 15, `expected a decent set, got ${facts.length}`);
  const ids = new Set();
  for (const f of facts) {
    assert.ok(f.priority >= 1 && f.priority <= 100, f.id);
    assert.ok(f.text.length <= 90, `too long for the ticker: ${f.text}`);
    assert.ok(f.badge && f.category && f.key);
    assert.ok(!ids.has(f.id), `duplicate id ${f.id}`);
    ids.add(f.id);
  }
  for (let i = 1; i < facts.length; i += 1) assert.ok(facts[i - 1].priority >= facts[i].priority, 'sorted by priority');
});

test('deterministic: same input, same output', () => {
  assert.deepEqual(gen(snap()), gen(snap()));
});

test('uses the "Andorra" nickname and no gendered pronouns', () => {
  const all = texts(gen(snap())).join('\n');
  assert.doesNotMatch(all, /F\.C\. Andorra/);
  assert.match(all, /\bAndorra\b/);
  assert.doesNotMatch(all, /\b(he|his|him|she|her|hers)\b/i);
});

test('first run with no history has no since-last-stream facts', () => {
  const facts = gen(snap());
  assert.equal(facts.filter((f) => f.category === 'since-last-stream').length, 0);
});

test('since last stream: table move, results since, player gains, debut, arrival', () => {
  const prev = snap({
    meta: { inGameDate: '2032-01-05', season: '2031/32', competition: 'Second Division', updatedAt: '2026-12-12T20:00:00Z' },
    club: { ...snap().club, pos: 13, pts: 28 },
  });
  prev.squad = prev.squad.map((p) => (p.id === 'luis-lima' ? { ...p, goals: 7 } : p.id === 'kilian-olivar' ? p : p))
    .filter((p) => p.id !== 'morad-el-bakhtaoui');
  const cur = snap();
  cur.squad = cur.squad.map((p) => (p.id === 'kilian-olivar' ? { ...p, apps: 1 } : p));
  const facts = gen(cur, [prev]);
  assert.equal(byKey(facts, 'since:table').text, 'Up 3 places since last stream: 13th → 10th');
  assert.equal(byKey(facts, 'since:record').text, 'Since last stream: W2 D0 L0, 5 scored, 3 conceded');
  assert.match(byKey(facts, 'since:luis-lima:goals').text, /^Lima: \+2 goals since last stream \(9 now\)$/);
  assert.match(byKey(facts, 'since:debut:kilian-olivar').text, /Olivar has made a debut/);
  assert.match(byKey(facts, 'since:arrival:morad-el-bakhtaoui').text, /New face in the squad: Morad El Bakhtaoui/);
  assert.ok(facts[0].priority >= 80, 'big changes rank near the top');
});

test('season rollover: only a new-season fact, no stat deltas', () => {
  const prev = snap({ meta: { inGameDate: '2031-05-30', season: '2030/31', updatedAt: '2026-11-01T00:00:00Z' } });
  prev.squad = prev.squad.map((p) => ({ ...p, goals: 20 }));
  const facts = gen(snap(), [prev]).filter((f) => f.category === 'since-last-stream');
  assert.deepEqual(facts.map((f) => f.key), ['since:new-season']);
});

test('previousSnapshot ignores this snapshot and later ones', () => {
  const cur = snap();
  const same = snap();
  const older = snap({ meta: { ...cur.meta, inGameDate: '2031-12-01', updatedAt: '2026-12-01T00:00:00Z' } });
  const newer = snap({ meta: { ...cur.meta, inGameDate: '2032-03-01', updatedAt: '2026-12-25T00:00:00Z' } });
  assert.equal(previousSnapshot(cur, [older, same, newer]), older);
  assert.equal(previousSnapshot(cur, []), null);
});

test('league ranks: extremes only, good and bad worded neutrally, tiny counts skipped', () => {
  const facts = gen(snap());
  assert.equal(byKey(facts, 'rank:club:blocks').text, 'Andorra top the league for blocks: 276');
  assert.equal(byKey(facts, 'rank:club:headers-won-ratio').text, 'Andorra are bottom of the league for headers won ratio %: 41%');
  assert.equal(byKey(facts, 'rank:club:headers-won-ratio').priority, byKey(facts, 'rank:club:blocks').priority, 'bad news ranks the same as good');
  assert.equal(byKey(facts, 'rank:club:mid-table-stat'), undefined, '11th of 22 is not interesting');
  assert.equal(byKey(facts, 'rank:club:red-cards'), undefined, 'joint top on 0 says nothing');
  assert.equal(byKey(facts, 'rank:club:points-per-game'), undefined, 'repeats the table');
  assert.equal(byKey(facts, 'rank:federico-varese:penalties-saved'), undefined, 'joint 2nd on 1 says nothing');
  assert.equal(byKey(facts, 'rank:morad-el-bakhtaoui:fouls').text, 'El Bakhtaoui leads the league for fouls: 54');
  assert.equal(byKey(facts, 'rank:luis-lima:goals').text, 'Lima is 4th in the league for goals: 9');
});

test('news: club name swapped, admin mail dropped, same story merged, other Limas ignored', () => {
  const facts = gen(snap()).filter((f) => f.category === 'news');
  const t = texts(facts);
  assert.ok(t.includes('Andorra lose Ndjantou through injury'));
  assert.ok(!t.includes('Quentin Ndjantou injured'), 'same injury story is merged');
  assert.ok(!t.some((x) => /Match Preparation/.test(x)));
  const otherLima = facts.find((f) => /Víctor Manuel Lima/.test(f.text));
  assert.ok(otherLima, 'league news still shown');
  assert.deepEqual(otherLima.subjects, [], 'not our Luis Lima');
  const ours = facts.find((f) => /Ndjantou/.test(f.text));
  assert.deepEqual(ours.subjects, ['quentin-ndjantou']);
  assert.ok(ours.priority > otherLima.priority);
});

test('milestones and records', () => {
  const facts = gen(snap());
  assert.equal(byKey(facts, 'milestone:luis-lima:goals').text, 'Lima is 1 goal away from 10 this season');
  assert.equal(byKey(facts, 'milestone:federico-varese:apps').text, 'Varese has reached 25 appearances this season');
  assert.equal(byKey(facts, 'milestone:quentin-ndjantou:goals').text, 'Ndjantou is 1 goal away from 5 this season');
  assert.equal(byKey(facts, 'milestone:morad-el-bakhtaoui:goals'), undefined, '1 goal is nowhere near a milestone');
  assert.equal(byKey(facts, 'milestone:luis-lima:apps').text, 'Lima has reached 25 appearances this season', 'starts and sub apps both count');
  assert.equal(byKey(facts, 'milestone:kilian-olivar:apps'), undefined);
  assert.equal(byKey(facts, 'record:biggest-win').text, 'Biggest win this season: 5-0 win v Team 2', 'friendlies do not count');
  assert.equal(byKey(facts, 'record:heaviest-defeat').text, 'Heaviest defeat this season: 0-3 defeat at Team 1');
  assert.equal(byKey(facts, 'record:run').text, 'Andorra have won 3 in a row', 'a win run beats the longer unbeaten run');
  assert.equal(byKey(facts, 'story:last-result').text, 'Last time out: 4-3 win at Espanyol');
  assert.equal(byKey(facts, 'record:club-top-goals').text, 'Club top scorer: Lima with 9');
});

test('milestone reached since last stream ranks higher than one already standing', () => {
  const prev = snap({ meta: { inGameDate: '2032-01-01', season: '2031/32', updatedAt: '2026-12-01T00:00:00Z' } });
  const cur = snap();
  cur.squad = cur.squad.map((p) => (p.id === 'luis-lima' ? { ...p, goals: 10 } : p));
  const f = byKey(gen(cur, [prev]), 'milestone:luis-lima:goals');
  assert.equal(f.text, 'Lima has reached 10 goals this season');
  assert.ok(f.priority >= 80);
});

test('comparisons and story: gaps, pace, next opponent, prediction, xG', () => {
  const facts = gen(snap());
  assert.equal(byKey(facts, 'story:gap-playoff').text, `${50 - 34} points off the play-off places`);
  assert.match(byKey(facts, 'story:gap-drop').text, /points clear of the relegation zone/);
  assert.equal(byKey(facts, 'story:pace').text, 'On course for 60 points over 42 games');
  assert.equal(byKey(facts, 'story:next').text, 'Next up: Levante B (home), 3rd on 56 pts, lost 4 of their last 5');
  assert.equal(byKey(facts, 'story:prediction').text, 'Tipped for 16th in pre-season, now 10th');
  assert.equal(byKey(facts, 'cmp:xg:luis-lima').text, 'Lima is beating the xG: 9 goals from 5.10 xG');
});

test('missing fields never crash and just produce fewer facts', () => {
  const bare = { schemaVersion: 1, meta: { inGameDate: '2032-01-18', season: '2031/32' }, club: null, table: [], results: [], fixtures: [], squad: [] };
  assert.deepEqual(gen(bare), []);
  const partial = snap({ leaders: null, teamRankings: undefined, news: null, inbox: undefined, predictions: null, finances: null, nextOpponent: null });
  assert.ok(gen(partial).length > 5);
  assert.deepEqual(generateFacts(null), []);
});

test('dedupe keeps the higher-priority fact per key and drops near-identical wording', () => {
  const mk = (key, priority, text) => ({ id: key + priority, key, priority, text, category: 'x' });
  const out = dedupe([mk('a', 50, 'Lima has 9 goals this season'), mk('a', 70, 'Lima: 9 goals'), mk('b', 60, 'Lima has 9 goals this season!')]);
  assert.deepEqual(out.map((f) => f.priority), [70, 60]);
  const near = dedupe([mk('a', 50, 'Andorra top the league for blocks'), mk('b', 40, 'Andorra top the league for blocks made')]);
  assert.equal(near.length, 1);
});

test('short names handle particles and clashes', () => {
  const short = makeShortNames([{ name: 'Morad El Bakhtaoui' }, { name: 'Luis Lima' }, { name: 'Javi Hernández' }, { name: 'Víctor Hernández' }]);
  assert.equal(short('Morad El Bakhtaoui'), 'El Bakhtaoui');
  assert.equal(short('Luis Lima'), 'Lima');
  assert.equal(short('Javi Hernández'), 'Javi Hernández');
  assert.equal(statLabel('Expected Goals Prevented/90 Minutes'), 'expected goals prevented per 90');
  assert.equal(statLabel('Headers Won Ratio (%)'), 'headers won ratio %');
});

test('insights: card lines and interest ordering', () => {
  const s = snap();
  const lines = playerLines(s, 'luis-lima');
  assert.equal(lines[0], '9 goals, 6 assists in 25 games');
  assert.equal(lines[1], '4th in the league for goals (9)');
  assert.ok(lines.length <= 4);
  assert.equal(playerLines(s, 'federico-varese')[0], '4 clean sheets in 25 games');
  assert.deepEqual(playerLines(s, 'nobody'), []);
  const ranked = rankedPlayers(s).map((x) => x.player.id);
  assert.equal(ranked[0], 'luis-lima');
  assert.equal(ranked[ranked.length - 1], 'kilian-olivar');
  assert.ok(interest(s, s.squad[0]) > interest(s, s.squad[4]));
});
