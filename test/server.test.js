'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { createServer } = require('../src/server');
const { Store } = require('../src/store');

/** A store with the real snapshot/facts but no writes to data/state. */
function testStore() {
  const store = new Store();
  const saved = {};
  store.saveState = (name, value) => { saved[name] = value; };
  store.readState = () => null;
  store.saved = saved;
  return store;
}

async function boot() {
  const srv = createServer({ store: testStore(), watch: false, log: { warn() {} } });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  srv.rotation.start();
  const messages = [];
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  ws.on('message', (d) => messages.push(JSON.parse(d)));
  await new Promise((r) => ws.on('open', r));
  const waitFor = async (pred, ms = 2000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const m = messages.find(pred);
      if (m) return m;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('timed out waiting for a websocket message');
  };
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json() }));
  const get = (p) => fetch(base + p).then(async (r) => ({ status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }));
  return { srv, base, ws, messages, waitFor, post, get, async close() { ws.close(); await srv.close(); } };
}

test('server: hello, queue a graphic, alerts, match state, rotation settings', async (t) => {
  const s = await boot();
  t.after(() => s.close());

  const hello = await s.waitFor((m) => m.type === 'hello');
  assert.ok(hello.config.layout.ticker, 'layout sent to overlays');
  assert.equal(hello.config.club.nickname, 'Andorra');

  const q = await s.post('/api/graphics/queue', { type: 'table' });
  assert.equal(q.status, 200);
  const shown = await s.waitFor((m) => m.type === 'graphic' && m.action === 'show');
  assert.equal(shown.graphic.type, 'table');
  assert.ok(shown.graphic.rows.some((r) => r.ours));

  assert.equal((await s.post('/api/graphics/queue', { type: 'player', playerId: 'nobody' })).status, 404);
  assert.equal((await s.post('/api/graphics/queue', { type: 'bogus' })).status, 400);

  const a = await s.post('/api/alert', { kind: 'goal', side: 'us', scorer: 'Luis Lima' });
  assert.equal(a.body.alert.durationMs, 9000);
  await s.waitFor((m) => m.type === 'alert' && m.alert.scorer === 'Luis Lima');
  await s.waitFor((m) => m.type === 'graphic' && m.action === 'hide');
  assert.equal(s.srv.rotation.state().phase, 'alert');
  assert.equal((await s.post('/api/alert', { kind: 'nope' })).status, 400);

  const m = await s.post('/api/match', { active: true, opponent: 'Levante B', venue: 'H', homeScore: '2', awayScore: -1, period: '2H', clock: 70 });
  assert.equal(m.body.homeScore, 2);
  assert.equal(m.body.awayScore, 0, 'bad values are rejected');
  assert.equal(m.body.clock, '70');
  await s.waitFor((x) => x.type === 'match' && x.match.active);
  assert.equal(s.srv.rotation.settings.mode, 'match', 'an active match switches the rotation to the match playlist');
  assert.equal(s.srv.store.saved.match.opponent, 'Levante B');

  const r = await s.post('/api/rotation', { showSec: 20, gapSec: 30, paused: true, evil: 1 });
  assert.equal(r.body.settings.showSec, 20);
  assert.equal(r.body.settings.evil, undefined);
  assert.equal(s.srv.store.saved.rotation.gapSec, 30);

  const facts = (await s.get('/api/facts')).body.facts;
  assert.ok(facts.length > 10);
  const shownFact = await s.post('/api/ticker/show', { factId: facts[3].id });
  assert.equal(shownFact.body.fact.id, facts[3].id);
  await s.waitFor((x) => x.type === 'ticker' && x.action === 'show' && x.fact.id === facts[3].id);
  assert.equal((await s.post('/api/ticker/show', { factId: 'nope' })).status, 404);
});

test('server: pages, fonts and state are served; no secrets in the public config', async (t) => {
  const s = await boot();
  t.after(() => s.close());
  for (const p of ['/overlay/stage', '/overlay/ticker', '/overlay/alerts', '/overlay/scoreboard', '/overlay/all', '/overlay/', '/shared/overlay.css', '/shared/overlay.js']) {
    assert.equal((await s.get(p)).status, 200, p);
  }
  const font = await fetch(`${s.base}/fonts/oswald-latin-600-normal.woff2`);
  assert.equal(font.status, 200);
  const state = (await s.get('/api/state')).body;
  assert.equal(state.meta.season, '2031/32');
  const text = JSON.stringify(state.config);
  assert.doesNotMatch(text, /twitch|oauth|apiKey|password|secret/i);
  const preview = await s.get('/api/graphics/preview/nextFixture');
  assert.equal(preview.body.fixture.opponent, 'Levante B');
});
