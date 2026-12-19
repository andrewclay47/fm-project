'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { applyEdit, checkEdit, describeEdit, EditError } = require('../src/edit');
const snapshot = require('../data/stream-data.json');

const ours = (s) => s.table.find((r) => r.ours);

test('edit: allowed fields only', () => {
  assert.throws(() => applyEdit(snapshot, { section: 'meta', changes: { season: 'x' } }), EditError);
  assert.throws(() => applyEdit(snapshot, { section: 'squad', key: 'luis-lima', changes: { id: 'hack' } }), /can't be edited/);
  assert.throws(() => applyEdit(snapshot, { section: 'squad', key: 'nobody', changes: { goals: 1 } }), /No player/);
  assert.throws(() => applyEdit(snapshot, { section: 'squad', key: 'luis-lima', changes: { goals: '2.5' } }), /whole number/);
  assert.throws(() => applyEdit(snapshot, { section: 'fixtures', key: 0, changes: { date: '24/01/2032' } }), /YYYY-MM-DD/);
});

test('edit: squad fix passes the checks and does not change the original', () => {
  const after = applyEdit(snapshot, { section: 'squad', key: 'luis-lima', changes: { goals: 6, value: '$6M - $9M', age: '' } });
  const p = after.squad.find((x) => x.id === 'luis-lima');
  assert.equal(p.goals, 6);
  assert.equal(p.value.max, 9000000);
  assert.equal(p.age, null);
  assert.notEqual(snapshot.squad.find((x) => x.id === 'luis-lima').goals, 6);
  assert.deepEqual(checkEdit(snapshot, after), []);
  assert.match(describeEdit({ section: 'squad', key: 'luis-lima', changes: { goals: 6 } }, snapshot, after), /Luis Lima: goals → 6/);
});

test('edit: table rows recompute GD and sync the club summary; bad arithmetic is refused', () => {
  const row = ours(snapshot);
  // A consistent change: one more win (3 pts) and two more goals.
  const after = applyEdit(snapshot, { section: 'table', key: row.team, changes: { w: row.w + 1, played: row.played + 1, pts: row.pts + 3, gf: row.gf + 2 } });
  assert.equal(ours(after).gd, row.gf + 2 - row.ga);
  assert.equal(after.club.pts, row.pts + 3);
  assert.equal(after.club.gf, row.gf + 2);

  // Points that don't add up are an error the edit introduced.
  const broken = applyEdit(snapshot, { section: 'table', key: row.team, changes: { pts: row.pts + 1 } });
  const problems = checkEdit(snapshot, broken);
  assert.ok(problems.some((p) => /Points/.test(p)), problems.join('\n'));

  // Club edits flow into our table row too.
  const club = applyEdit(snapshot, { section: 'club', changes: { form: 'wwdl' } });
  assert.deepEqual(club.club.form, ['W', 'W', 'D', 'L']);
});

test('edit: fixtures and results rows can be added, changed and removed', () => {
  const added = applyEdit(snapshot, { section: 'results', key: 'new', changes: { date: '2032-01-20', opponent: 'Test FC', venue: 'H', competition: 'Friendly', us: 2, them: 2 } });
  const r = added.results.find((x) => x.opponent === 'Test FC');
  assert.equal(r.outcome, 'D');
  assert.deepEqual(r.score, { us: 2, them: 2 });
  assert.throws(() => applyEdit(snapshot, { section: 'results', key: 'new', changes: { date: '2032-01-20' } }), /required|opponent/);

  const moved = applyEdit(snapshot, { section: 'fixtures', key: 0, changes: { time: '20:00' } });
  assert.equal(moved.fixtures[0].time, '20:00');
  assert.equal(moved.club.nextFixture.time, '20:00');

  const removed = applyEdit(snapshot, { section: 'fixtures', key: 0, remove: true });
  assert.equal(removed.fixtures.length, snapshot.fixtures.length - 1);
  assert.equal(removed.club.nextFixture.opponent, snapshot.fixtures[1].opponent);
});
