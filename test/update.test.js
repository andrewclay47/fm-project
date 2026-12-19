'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../src/lib/parse');
const { merge, mapHeader, parseScore } = require('../src/update/merge');
const { assignSlots, formationLabel } = require('../src/lib/formations');

const config = { club: { name: 'F.C. Andorra', aliases: ['FC Andorra', 'Andorra'], competition: 'Second Division', dateOrder: 'MDY' } };

test('parsers', () => {
  assert.equal(P.parseDate('1/18/2032'), '2032-01-18');
  assert.equal(P.parseDate('Sun 9 Nov 2031'), '2031-11-09');
  assert.equal(P.parseDate('Saturday January 24th 2032'), '2032-01-24');
  assert.equal(P.parseDate('1/24/32'), '2032-01-24');
  assert.equal(P.parseDate('6/30/20…'), null);
  assert.equal(P.seasonFor('2032-01-18'), '2031/32');
  assert.equal(P.seasonFor('2031-08-20'), '2031/32');
  assert.deepEqual(P.parseApps('16 (3)'), { apps: 16, subApps: 3 });
  assert.deepEqual(P.parseApps('-'), { apps: null, subApps: null });
  assert.deepEqual(P.parseMoney('$6M - $7.2M'), { raw: '$6M - $7.2M', min: 6e6, max: 7.2e6, per: null, truncated: false });
  assert.equal(P.parseMoney('$375K - $65…').max, null);
  assert.equal(P.parseMoney('$90K p/a').per, 'year');
  assert.equal(P.parseMoney('-'), null);
  assert.equal(P.slug('Adrián Sáenz'), 'adrian-saenz');
  assert.equal(P.parseRank('='), null);
  assert.equal(P.parseRank('19th'), 19);
});

test('header mapping copes with truncated headers', () => {
  assert.equal(mapHeader('Average R…'), 'avgRating');
  assert.equal(mapHeader('Shut...'), 'cleanSheets');
  assert.equal(mapHeader('Gls'), 'goals');
  assert.equal(mapHeader('Tck C'), null);
});

test('scores are home-first; pens noted', () => {
  assert.deepEqual(parseScore('2-2 p'), { home: 2, away: 2, note: 'pens' });
  assert.deepEqual(parseScore('3 - 4'), { home: 3, away: 4, note: null });
});

test('formation slots and labels', () => {
  const pts = [[0.47, 0.92], [0.28, 0.75], [0.47, 0.77], [0.65, 0.75], [0.1, 0.55], [0.37, 0.6], [0.88, 0.56], [0.66, 0.5], [0.27, 0.27], [0.3, 0.1], [0.6, 0.12]]
    .map(([x, y]) => ({ x, y }));
  const buttons = ['GK', 'DCR', 'DC', 'DCL', 'WBR', 'DMC', 'WBL', 'MCR', 'AMCL', 'STCR', 'STCL'];
  const slots = assignSlots(pts, buttons);
  assert.deepEqual(slots, ['GK', 'DCL', 'DC', 'DCR', 'WBL', 'DMC', 'WBR', 'MCR', 'AMCL', 'STCL', 'STCR']);
  assert.equal(formationLabel(slots), '3-4-1-2');
});

function sample() {
  const table = [
    { pos: 1, team: 'Cartagena', pld: 24, w: 17, d: 2, l: 5, gf: 51, ga: 29, gd: 22, pts: 53 },
    { pos: 2, team: 'F.C. Andorra', pld: 24, w: 9, d: 7, l: 8, gf: 28, ga: 30, gd: -2, pts: 34 },
  ];
  return {
    manifest: { videoFile: 'test.mp4', frames: [{ file: 'a.png', inGameDate: 'SUN 1/18/2032' }] },
    extractions: [
      { file: 'a.png', screen: 'leagueTable', inGameDate: 'SUN 1/18/2032', data: { rows: table, predicted: [{ pos: 1, team: 'Vigo' }] } },
      { file: 'b.png', screen: 'squad', data: { view: 'General', rows: [
        { Player: 'Luis Lima', Age: 20, Apps: '25 (1)', Goals: 5, Assists: 6, 'Average R…': 6.92, 'Transfer Value': '$6M - $8.2M', Expires: '6/30/20…' },
        { Player: 'Jairo Cruz', Age: 20, Apps: '24 (2)', Goals: 2, Assists: 1, 'Average R…': 6.82 },
      ] } },
      { file: 'c.png', screen: 'squad', data: { view: 'obs 1', rows: [
        { Player: 'Luis Lima', Apps: '25 (1)', Goals: 5, xG: 8.77, Expires: '6/30/2033', Salary: '$275K p…' },
        { Player: 'Jairo Cruz', Apps: '24 (2)', Goals: 2, xG: 1.1, Expires: '6/30/2035' },
      ] } },
      { file: 'd.png', screen: 'fixtures', data: { season: 'Season 2031/32', rows: [
        { date: 'Sat 10 Jan 2032', opponent: 'Huelva', venue: 'A', result: '0-1', resultIcon: 'win', competition: 'Second Division' },
        { date: 'Sun 18 Jan 2032', opponent: 'Espanyol', venue: 'A', result: '3-4', resultIcon: 'win', competition: 'Second Division' },
        { date: 'Wed 3 Dec 2031', opponent: 'Espanyol', venue: 'A', result: '2-2 p', resultIcon: 'win', competition: 'Spanish Cup Second Round' },
      ] } },
      { file: 'e.png', screen: 'portal', data: { fixtures: [{ date: '1/24/32', club: 'Levante B', venue: 'H', result: null, competition: 'SD2' }],
        transferBudget: { available: '$3.21M', spent: '$2.88M' }, news: [{ headline: 'F.C. Andorra lose Ndjantou through injury' }] } },
      { file: 'f.png', screen: 'playerStats', data: { category: 'Goals', columns: ['Pos', 'Player', 'Team', 'Nation', 'Gls', 'Apps'], rows: [
        { rank: '1st', player: 'Oscar Albiol', team: 'Cartagena', values: { Gls: 14, Apps: 21 } },
        { rank: '2nd', player: 'Roberto Fernández', team: 'Espanyol', values: { Gls: 13, Apps: 22 } },
        { rank: '=', player: 'Luis Lima', team: 'F.C. Andorra', values: { Gls: 13, Apps: 25 } },
      ], sidebar: [{ category: 'High Intensity Sprints/90 Minutes', leader: 'Stefield Kombilla, F.C. Andorra', value: '16.70' }] } },
    ],
    config,
  };
}

test('merge builds a valid snapshot', () => {
  const { snapshot: s, flags } = merge({ ...sample(), previous: null });
  assert.equal(s.meta.inGameDate, '2032-01-18');
  assert.equal(s.meta.season, '2031/32');
  assert.equal(s.club.pos, 2);
  assert.equal(s.table[1].ours, true);
  const lima = s.squad.find((p) => p.id === 'luis-lima');
  assert.equal(lima.apps, 25);
  assert.equal(lima.subApps, 1);
  assert.equal(lima.contractEnd, '2033-06-30', 'full date from the second view wins over the truncated one');
  assert.equal(lima.extra.xG, 8.77);
  assert.equal(lima.salary.truncated, false, 'only the p/a suffix was cut; the amount is complete');
  assert.equal(lima.salary.min, 275000);
  // Away 3-4 win: we scored 4.
  const esp = s.results.find((r) => r.date === '2032-01-18');
  assert.deepEqual(esp.score, { us: 4, them: 3 });
  assert.equal(esp.outcome, 'W');
  const cup = s.results.find((r) => r.note === 'pens');
  assert.equal(cup.outcome, 'W', 'shoot-out winner comes from the icon');
  assert.equal(s.fixtures[0].opponent, 'Levante B');
  assert.equal(s.fixtures[0].competition, 'Second Division');
  assert.equal(s.club.nextFixture.opponent, 'Levante B');
  assert.equal(s.finances.transferBudget.min, 3210000);
  const goals = s.leaders.goals;
  assert.equal(goals.rows[2].rank, 2);
  assert.equal(goals.rows[2].tied, true);
  assert.equal(goals.rows[2].playerId, 'luis-lima');
  assert.equal(goals.valueColumn, 'Gls');
  const sprint = s.leaders['high-intensity-sprints-90-minutes'];
  assert.equal(sprint.fromSidebar, true);
  assert.equal(sprint.rows[0].ours, true);
  assert.equal(flags.filter((f) => f.severity === 'error').length, 0, JSON.stringify(flags.filter((f) => f.severity === 'error')));
});

test('validation flags bad table maths and stats that went down', () => {
  const input = sample();
  input.extractions[0].data.rows[0].pts = 52;
  const first = merge({ ...sample(), previous: null }).snapshot;
  const prev = JSON.parse(JSON.stringify(first));
  prev.squad.find((p) => p.id === 'luis-lima').goals = 7;
  const { flags } = merge({ ...input, previous: prev });
  assert.ok(flags.some((f) => /Points 52/.test(f.reason)));
  assert.ok(flags.some((f) => f.path === 'squad.luis-lima.goals' && /went down/.test(f.reason)));
});

test('result icon contradicting the score is an error', () => {
  const input = sample();
  input.extractions[3].data.rows[0].resultIcon = 'loss';
  const { flags } = merge({ ...input, previous: null });
  assert.ok(flags.some((f) => f.severity === 'error' && /icon disagrees/.test(f.reason)));
});

test('previous results are carried over within a season', () => {
  const first = merge({ ...sample(), previous: null }).snapshot;
  const prev = JSON.parse(JSON.stringify(first));
  prev.results.unshift({ date: '2031-08-20', opponent: 'Levante B', venue: 'A', competition: 'Second Division', score: { us: 0, them: 2 }, outcome: 'L', scorers: [] });
  const { snapshot } = merge({ ...sample(), previous: prev });
  assert.equal(snapshot.results[0].date, '2031-08-20');
  assert.equal(snapshot.results[0].carried, true);
});
