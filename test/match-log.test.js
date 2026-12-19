'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/match/log');

const fixture = { date: '2032-01-24', opponent: 'Levante B', venue: 'H', competition: 'Second Division' };
const awayFixture = { date: '2032-02-01', opponent: 'R. Madrid B', venue: 'A', competition: 'Second Division' };

test('match log: start from a fixture, goals map to home/away for the scoreboard', () => {
  let { log, match } = L.startMatch(L.EMPTY_LOG, fixture);
  assert.equal(match.matchId, '2032-01-24-levante-b');
  assert.deepEqual(L.boardScore(match), { homeScore: 0, awayScore: 0 });

  ({ log, match } = L.addGoal(log, match.matchId, { side: 'us', scorerId: 'luis-lima', scorer: 'Luis Lima', minute: "23'" }));
  ({ log, match } = L.addGoal(log, match.matchId, { side: 'them', minute: '45+2' }));
  ({ log, match } = L.addGoal(log, match.matchId, { side: 'us', scorer: 'Joan Arnal', minute: 'abc' }));
  assert.deepEqual(L.scoreFromEvents(match), { us: 2, them: 1 });
  assert.deepEqual(L.boardScore(match), { homeScore: 2, awayScore: 1 });
  assert.equal(match.events[0].minute, '23');
  assert.equal(match.events[1].minute, '45+2');
  assert.equal(match.events[2].minute, null, 'junk minutes are dropped');
  assert.deepEqual(match.events.map((e) => e.id), ['g1', 'g2', 'g3']);

  // Away game: our goals are the away score.
  let away = L.startMatch(log, awayFixture);
  away = L.addGoal(away.log, away.match.matchId, { side: 'us' });
  assert.deepEqual(L.boardScore(away.match), { homeScore: 0, awayScore: 1 });
  assert.equal(away.log.matches.length, 2);
});

test('match log: undo a goal, own goals, manual correction', () => {
  let { log, match } = L.startMatch(L.EMPTY_LOG, fixture);
  ({ log, match } = L.addGoal(log, match.matchId, { side: 'us', scorer: 'Luis Lima' }));
  ({ log, match } = L.addGoal(log, match.matchId, { side: 'us', ownGoal: true }));
  assert.equal(match.events[1].ownGoal, true);
  ({ log, match } = L.removeEvent(log, match.matchId, 'g1'));
  assert.deepEqual(L.scoreFromEvents(match), { us: 1, them: 0 });
  assert.throws(() => L.removeEvent(log, match.matchId, 'g9'), /not in the log/);

  // Correct to 3–1 without logging goals; a later logged goal adds on top.
  ({ log, match } = L.setScore(log, match.matchId, { us: 3, them: 1 }));
  assert.deepEqual(L.scoreFromEvents(match), { us: 3, them: 1 });
  ({ log, match } = L.addGoal(log, match.matchId, { side: 'them' }));
  assert.deepEqual(L.scoreFromEvents(match), { us: 3, them: 2 });
  // New ids never reuse an undone one.
  assert.equal(match.events.at(-1).id, 'g3');
});

test('match log: full time is idempotent, re-opening keeps the goals', () => {
  let { log, match } = L.startMatch(L.EMPTY_LOG, fixture);
  ({ log, match } = L.addGoal(log, match.matchId, { side: 'us' }));
  const t1 = new Date('2026-12-20T20:00:00Z');
  ({ log, match } = L.endMatch(log, match.matchId, t1));
  assert.deepEqual(match.final, { us: 1, them: 0 });
  assert.equal(L.outcome(match.final), 'W');
  ({ log, match } = L.endMatch(log, match.matchId, new Date('2026-12-20T21:00:00Z')));
  assert.equal(match.endedAt, t1.toISOString(), 'second FT keeps the first time');
  assert.equal(log.matches.length, 1);

  // Fix a mistake after FT: the final score follows.
  ({ log, match } = L.addGoal(log, match.matchId, { side: 'them' }));
  assert.deepEqual(match.final, { us: 1, them: 1 });

  // Starting the same fixture again carries on with it instead of duplicating it.
  const again = L.startMatch(log, fixture);
  assert.equal(again.log.matches.length, 1);
  assert.equal(again.match.events.length, 2);
  assert.equal(again.match.endedAt, null);
  assert.throws(() => L.startMatch(log, { venue: 'H' }), /opponent/);
  assert.throws(() => L.addGoal(log, 'nope', { side: 'us' }), /No match/);
});
