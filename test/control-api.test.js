'use strict';
// End-to-end control panel API on a temp copy of data/, so the real files are never touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const { createServer } = require('../src/server');
const { Store } = require('../src/store');

const ROOT = path.resolve(__dirname, '..');

function tempRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-control-'));
  fs.copyFileSync(path.join(ROOT, 'config.json'), path.join(dir, 'config.json'));
  fs.cpSync(path.join(ROOT, 'data'), path.join(dir, 'data'), {
    recursive: true,
    filter: (src) => !/[\\/]state[\\/](match|rotation|settings|edits|stream-data\.prev)\.json$/.test(src) && !/match-log\.json$/.test(src),
  });
  return dir;
}

async function boot() {
  const root = tempRoot();
  const store = new Store({ root });
  const srv = createServer({ store, watch: false, log: { warn() {} } });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const messages = [];
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  ws.on('message', (d) => messages.push(JSON.parse(d)));
  await new Promise((r) => ws.on('open', r));
  const req = (method) => (p, body) => fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
  return {
    root, store, srv, messages,
    get: req('GET'), post: req('POST'), del: req('DELETE'),
    last: (type, pred = () => true) => [...messages].reverse().find((m) => m.type === type && pred(m)),
    async close() { ws.close(); await srv.close(); fs.rmSync(root, { recursive: true, force: true }); },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 60));

test('control: kick off, goals with scorer, undo, correction, full time, clear', async (t) => {
  const s = await boot();
  t.after(() => s.close());

  const fx = await s.get('/api/match/fixtures');
  assert.equal(fx.body.fixtures[0].opponent, 'Levante B');

  assert.equal((await s.post('/api/match/goal', { side: 'us' })).status, 400, 'no goal before kick-off');
  const ko = await s.post('/api/match/start', { fixtureIndex: 0 });
  assert.equal(ko.status, 200);
  assert.equal(ko.body.match.active, true);
  assert.equal(ko.body.match.period, '1H');
  assert.equal(s.srv.rotation.state().settings.mode, 'match');
  assert.equal((await s.post('/api/match/start', { fixtureIndex: 1 })).status, 409, 'one match at a time');

  const g1 = await s.post('/api/match/goal', { side: 'us', playerId: 'luis-lima', assistId: 'joan-arnal', minute: '23' });
  assert.equal(g1.status, 200);
  assert.equal(g1.body.match.homeScore, 1);
  await settle();
  const alert = s.last('alert');
  assert.equal(alert.alert.kind, 'goal');
  assert.equal(alert.alert.scorer, 'Luis Lima');
  assert.equal(alert.alert.assister, 'Joan Arnal');
  assert.equal(alert.alert.score.homeName, 'Andorra');
  assert.equal(alert.alert.score.awayName, 'Levante B');
  assert.equal(s.last('match').match.homeScore, 1);

  assert.equal((await s.post('/api/match/goal', { side: 'us', playerId: 'nobody' })).status, 404);

  const g2 = await s.post('/api/match/goal', { side: 'them', minute: '40' });
  assert.equal(g2.body.match.awayScore, 1);
  await settle();
  assert.equal(s.last('alert').alert.side, 'them');

  // Undo our goal, then correct the score by hand.
  const undo = await s.del(`/api/match/event/${g1.body.event.id}`);
  assert.equal(undo.body.match.homeScore, 0);
  const fix = await s.post('/api/match/score', { us: 2, them: 1 });
  assert.equal(fix.body.match.homeScore, 2);

  assert.equal((await s.post('/api/match/period', { period: 'HT' })).body.match.period, 'HT');
  assert.equal((await s.post('/api/match/period', { period: 'XX' })).status, 400);

  const ft = await s.post('/api/match/end');
  assert.equal(ft.body.match.period, 'FT');
  assert.deepEqual(ft.body.entry.final, { us: 2, them: 1 });
  const logged = JSON.parse(fs.readFileSync(path.join(s.root, 'data', 'match-log.json'), 'utf8'));
  assert.equal(logged.matches.length, 1);
  assert.equal(logged.matches[0].events.length, 1, 'the undone goal is gone, the goal against stays');

  const clear = await s.post('/api/match/clear');
  assert.equal(clear.body.match.active, false);
  assert.equal(s.srv.rotation.state().settings.mode, 'general');

  // A typed-in opponent works too.
  const custom = await s.post('/api/match/start', { opponent: 'Friendly XI', venue: 'A' });
  assert.equal(custom.body.match.opponent, 'Friendly XI');
  assert.equal(custom.body.match.venue, 'A');
});

test('control: squad list, XI save/validate/reset, formation preview', async (t) => {
  const s = await boot();
  t.after(() => s.close());

  const squad = (await s.get('/api/squad')).body.players;
  assert.equal(squad[0].group, 'xi');
  assert.ok(squad.some((p) => p.group === 'bench'));

  const { xi } = (await s.get('/api/xi')).body;
  const preview = await s.post('/api/xi/formation', { formation: '4-4-2', xi });
  assert.equal(preview.body.xi.formation, '4-4-2');
  assert.equal(preview.body.xi.xi.length, 11);

  const bad = structuredClone(xi);
  bad.xi[1].playerId = bad.xi[0].playerId;
  const refused = await s.post('/api/xi', bad);
  assert.equal(refused.status, 422);
  assert.ok(refused.body.problems.length);

  const saved = await s.post('/api/xi', preview.body.xi);
  assert.equal(saved.status, 200);
  assert.equal(s.store.xi.source, 'edited');
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.root, 'data', 'state', 'xi.json'), 'utf8')).formation, '4-4-2');

  const q = await s.post('/api/graphics/queue', { type: 'xi' });
  assert.equal(q.body.graphic.title, 'Predicted XI');

  const reset = await s.post('/api/xi/reset');
  assert.equal(reset.body.xi.source, 'video');
});

test('control: data edit regenerates facts, bad edits are refused, revert', async (t) => {
  const s = await boot();
  t.after(() => s.close());

  const before = s.store.snapshot.squad.find((p) => p.id === 'luis-lima').goals;
  const ok = await s.post('/api/data/edit', { section: 'squad', key: 'luis-lima', changes: { goals: before + 10 } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.ok(ok.body.facts > 0);
  const onDisk = JSON.parse(fs.readFileSync(path.join(s.root, 'data', 'stream-data.json'), 'utf8'));
  assert.equal(onDisk.squad.find((p) => p.id === 'luis-lima').goals, before + 10);
  assert.ok(s.store.facts().some((f) => /Lima/.test(f.text)));

  const row = s.store.snapshot.table.find((r) => r.ours);
  const refused = await s.post('/api/data/edit', { section: 'table', key: row.team, changes: { pts: row.pts + 1 } });
  assert.equal(refused.status, 422);
  assert.ok(refused.body.problems.some((p) => /Points/.test(p)));
  assert.equal((await s.post('/api/data/edit', { section: 'meta', changes: {} })).status, 422);

  const review = await s.get('/api/review');
  assert.match(review.body.changes, /Changes/);
  assert.ok(review.body.traceCount > 0);
  assert.equal(review.body.edits[0].summary, `Luis Lima: goals → ${before + 10}`);
  assert.equal(review.body.canRevert, true);

  const rev = await s.post('/api/data/revert');
  assert.equal(rev.status, 200);
  assert.equal(s.store.snapshot.squad.find((p) => p.id === 'luis-lima').goals, before);
  assert.equal((await s.post('/api/data/revert')).status, 404);
});

test('control: settings turn flavour lines off and change the ticker interval', async (t) => {
  const s = await boot();
  t.after(() => s.close());
  // Add a flavour line to this temp copy.
  s.store.factsDoc = { facts: [...s.store.factsDoc.facts, { id: 'flav', text: 'Flavour line', source: 'claude-flavour', category: 'flavour', priority: 50 }] };
  assert.ok(s.store.facts().some((f) => f.id === 'flav'));
  const r = await s.post('/api/settings', { flavour: false, tickerSec: 9, bogus: 1 });
  assert.deepEqual(r.body, { flavour: false, tickerSec: 9, chatChants: true, chatStats: true, chatModCommands: true, chatPolls: true });
  assert.ok(!s.store.facts().some((f) => f.id === 'flav'));
  assert.equal(s.srv.ticker.state().tickerSec, 9);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.root, 'data', 'state', 'settings.json'), 'utf8')), { flavour: false, tickerSec: 9 });
});
