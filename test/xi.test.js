'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { xiFromTactics, validateXi, changeFormation, normaliseXi } = require('../src/xi');
const snapshot = require('../data/stream-data.json');

const squad = snapshot.squad;

test('xi: the XI from the video is valid and resets from tactics', () => {
  const xi = xiFromTactics(snapshot);
  assert.equal(xi.source, 'video');
  assert.equal(xi.xi.length, 11);
  assert.deepEqual(validateXi(xi, squad), []);
  assert.equal(xiFromTactics({}), null);
});

test('xi: duplicates, players in XI and bench, unknown players, missing GK', () => {
  const xi = xiFromTactics(snapshot);
  const dup = structuredClone(xi);
  dup.xi[1].playerId = dup.xi[0].playerId;
  assert.ok(validateXi(dup, squad).some((p) => /picked twice/.test(p)));

  const bench = structuredClone(xi);
  bench.subs.push({ playerId: bench.xi[0].playerId });
  assert.ok(validateXi(bench, squad).some((p) => /picked twice/.test(p)));

  const unknown = structuredClone(xi);
  unknown.xi[2].playerId = 'not-a-player';
  assert.ok(validateXi(unknown, squad).some((p) => /not in the squad/.test(p)));

  const short = structuredClone(xi);
  short.xi.pop();
  assert.ok(validateXi(short, squad).some((p) => /needs 11/.test(p)));

  const noGk = structuredClone(xi);
  noGk.xi.find((r) => r.slot === 'GK').slot = 'DL';
  assert.ok(validateXi(noGk, squad).some((p) => /goalkeeper/.test(p)));
});

test('xi: changing formation keeps matching positions and nobody is dropped', () => {
  const xi = xiFromTactics(snapshot); // 3-4-1-2
  const next = changeFormation(xi, '3-5-2');
  assert.equal(next.formation, '3-5-2');
  assert.equal(next.xi.length, 11);
  const before = new Set(xi.xi.map((r) => r.playerId));
  assert.deepEqual(new Set(next.xi.map((r) => r.playerId)), before);
  const at = (x, slot) => x.xi.find((r) => r.slot === slot)?.playerId;
  for (const slot of ['GK', 'DCL', 'DC', 'DCR', 'WBL', 'WBR', 'MCR', 'STCL', 'STCR']) assert.equal(at(next, slot), at(xi, slot), slot);
  assert.deepEqual(validateXi(next, squad), []);
  assert.throws(() => changeFormation(xi, '9-0-1'), /Unknown formation/);
});

test('xi: normalise fills names from the squad and marks it edited', () => {
  const xi = normaliseXi({ formation: '4-4-2', xi: [{ slot: 'gk', playerId: 'federico-varese', name: 'x' }], subs: [{ playerId: null }, { playerId: 'andre' }] }, squad);
  assert.equal(xi.source, 'edited');
  assert.equal(xi.xi[0].slot, 'GK');
  assert.equal(xi.xi[0].name, squad.find((p) => p.id === 'federico-varese').name);
  assert.equal(xi.subs.length, 1);
});
