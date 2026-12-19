'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const { parseScore, parseScorePair, parseClock, clockValue } = require('../src/ocr/parse');
const { ScoreReader } = require('../src/ocr/scoreState');
const { cleanRegions } = require('../src/ocr/service');

const ROOT = path.resolve(__dirname, '..');
const R = (score, clock, anchor = 0.95, conf = 0.8) => ({
  anchor,
  fields: { ...(score != null ? { score: { text: score, conf } } : {}), ...(clock != null ? { clock: { text: clock, conf } } : {}) },
});

test('ocr parse: scores, look-alike letters, clocks', () => {
  assert.equal(parseScore('1'), 1);
  assert.equal(parseScore('O'), 0);
  assert.equal(parseScore('l'), 1);
  assert.equal(parseScore('１'), 1, 'full-width digits from the recogniser');
  assert.equal(parseScore('ANDORRA'), null);
  assert.equal(parseScore('45'), null, 'scores above 30 are misreads');
  assert.deepEqual(parseScorePair('1 - 0'), [1, 0]);
  assert.deepEqual(parseScorePair('2-1'), [2, 1]);
  assert.deepEqual(parseScorePair('3:3'), [3, 3]);
  assert.deepEqual(parseScorePair('1 – O'), [1, 0]);
  assert.equal(parseScorePair('10'), null);
  assert.equal(parseScorePair('LEVANTE'), null);

  assert.deepEqual(parseClock('34:12'), { minute: 34, extra: 0, display: '34' });
  assert.deepEqual(parseClock('45+2'), { minute: 45, extra: 2, display: '45+2' });
  assert.deepEqual(parseClock('45:00 +2'), { minute: 45, extra: 2, display: '45+2' });
  assert.deepEqual(parseClock("67'"), { minute: 67, extra: 0, display: '67' });
  assert.equal(parseClock('HT').token, 'HT');
  assert.equal(parseClock('Full Time').token, 'FT');
  assert.equal(parseClock('34:75'), null);
  assert.equal(parseClock('banana'), null);
  assert.ok(clockValue(parseClock('45+2')) > clockValue(parseClock('45:30')));
  assert.ok(clockValue(parseClock('45+2')) < clockValue(parseClock('46:00')));
});

test('score reader: needs two matching reads, never goes down, ignores other screens', () => {
  const r = new ScoreReader({ confirmReads: 2, minConfidence: 0.4, anchorThreshold: 0.7 });
  assert.deepEqual(r.push(R('0 - 0', '10:00')).goals, { home: 0, away: 0 });
  let out = r.push(R('1 - 0', '23:00'));
  assert.deepEqual(out.goals, { home: 0, away: 0 }, 'one read is not enough');
  out = r.push(R('1 - 0', '23:20'));
  assert.deepEqual(out.goals, { home: 1, away: 0 });
  assert.deepEqual(out.score, { home: 1, away: 0 });
  assert.deepEqual(r.push(R('1 - 0', '24:00')).goals, { home: 0, away: 0 }, 'no double count');

  // A misread lower score is ignored, and so is a flicker that doesn't repeat.
  out = r.push(R('0 - 0', '25:00'));
  assert.match(out.notes[0], /lower/);
  r.push(R('1 - 8', '26:00'));
  assert.deepEqual(r.push(R('1 - 0', '26:30')).goals, { home: 0, away: 0 });
  assert.deepEqual(r.score, { home: 1, away: 0 });

  // Menus: anchor missing → nothing counts, even repeated.
  for (let i = 0; i < 4; i++) {
    out = r.push(R('5 - 3', '27:00', 0.2));
    assert.equal(out.onScreen, false);
  }
  assert.deepEqual(r.score, { home: 1, away: 0 });

  // Low confidence is ignored.
  r.push(R('1 - 1', '30:00', 0.95, 0.2));
  r.push(R('1 - 1', '30:10', 0.95, 0.2));
  assert.deepEqual(r.score, { home: 1, away: 0 });

  // A jump of two goals at once needs more reads.
  for (let i = 0; i < 3; i++) assert.deepEqual(r.push(R('2 - 1', '40:00')).goals, { home: 0, away: 0 });
  assert.deepEqual(r.push(R('2 - 1', '40:10')).goals, { home: 1, away: 1 });
});

test('score reader: clock moves forward, HT/FT tokens, big jumps need a second read, separate boxes', () => {
  const r = new ScoreReader();
  assert.equal(r.push(R(null, '10:00')).clock.display, '10');
  assert.equal(r.push(R(null, '09:00')).clock.display, '10', 'backwards ignored');
  assert.equal(r.push(R(null, '70:00')).clock.display, '10', 'big jump waits');
  assert.equal(r.push(R(null, '70:30')).clock.display, '70', 'second read agrees');
  assert.equal(r.push(R(null, 'HT')).clock.token, 'HT');
  assert.equal(r.push(R(null, '12:00')).clock.token, 'HT', 'first-half time after HT ignored');
  const out = r.push(R(null, '46:00'));
  assert.equal(out.clock.display, '46');
  assert.equal(out.clockChanged, true);

  const s = new ScoreReader();
  const two = (h, a) => ({ anchor: null, fields: { homeScore: { text: h, conf: 0.5 }, awayScore: { text: a, conf: 0.5 } } });
  s.push(two('0', '1'));
  assert.deepEqual(s.push(two('0', '1')).goals, { home: 0, away: 1 });
  s.setFloor(2, 1); // two goals logged by hand on the phone
  s.push(two('2', '1'));
  assert.deepEqual(s.push(two('2', '1')).goals, { home: 0, away: 0 }, 'hand-logged goals are not detected again');
});

test('calibration regions are checked', () => {
  assert.deepEqual(cleanRegions({ score: { x: 0.4, y: 0.02, w: 0.1, h: 0.05 }, junk: { x: 0, y: 0, w: 1, h: 1 } }), { score: { x: 0.4, y: 0.02, w: 0.1, h: 0.05 } });
  assert.throws(() => cleanRegions({ score: { x: 0.95, y: 0, w: 0.2, h: 0.1 } }), /off the frame/);
  assert.throws(() => cleanRegions({ clock: { x: 0.1, y: 0.1, w: 0, h: 0.1 } }), /too small/);
});

// ---------------------------------------------------------------- server flow

function tempRoot(configPatch = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-ocr-'));
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  for (const [k, v] of Object.entries(configPatch)) config[k] = { ...(config[k] || {}), ...v };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  fs.cpSync(path.join(ROOT, 'data'), path.join(dir, 'data'), {
    recursive: true,
    filter: (src) => !/[\\/]state[\\/](match|rotation|settings|edits|ocr|calibration|stream-data\.prev)\.json$/.test(src) && !/match-log\.json$/.test(src),
  });
  return dir;
}

async function boot(configPatch) {
  const { createServer } = require('../src/server');
  const { Store } = require('../src/store');
  const root = tempRoot(configPatch);
  const srv = createServer({ store: new Store({ root }), watch: false, log: { warn() {} } });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const messages = [];
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  ws.on('message', (d) => messages.push(JSON.parse(d)));
  await new Promise((r) => ws.on('open', r));
  const req = (method) => (p, body) => fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(async (r) => ({ status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) }));
  return {
    root, srv, base, messages, get: req('GET'), post: req('POST'), del: req('DELETE'),
    all: (type) => messages.filter((m) => m.type === type),
    async close() { ws.close(); await srv.close(); fs.rmSync(root, { recursive: true, force: true }); },
  };
}
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const CAL = { frame: { w: 1920, h: 1080 }, regions: { score: { x: 0.45, y: 0.02, w: 0.08, h: 0.05 }, clock: { x: 0.47, y: 0.08, w: 0.06, h: 0.03 } } };

test('ocr api: calibration, worker job, frames, test reads', async (t) => {
  const s = await boot();
  t.after(() => s.close());

  let st = (await s.get('/api/ocr/status')).body;
  assert.equal(st.worker.connected, false);
  assert.equal((await s.post('/api/ocr/grab')).status, 503, 'grab needs the worker');

  assert.equal((await s.post('/api/ocr/calibration', { frame: { w: 1920, h: 1080 }, regions: {} })).status, 400);
  assert.equal((await s.post('/api/ocr/calibration', { ...CAL, regions: { ...CAL.regions, anchor: { x: 0, y: 0.9, w: 0.1, h: 0.05 } } })).status, 400, 'anchor needs its image');
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const saved = await s.post('/api/ocr/calibration', { ...CAL, regions: { ...CAL.regions, anchor: { x: 0, y: 0.9, w: 0.1, h: 0.05 } }, anchor: png });
  assert.equal(saved.status, 200);
  assert.ok(fs.existsSync(path.join(s.root, 'data', 'state', 'calibration.json')));
  assert.equal((await s.get('/api/ocr/anchor.png')).body.length > 20, true);

  // The worker polls for its job: idle until a match starts.
  let job = (await s.get('/api/ocr/worker')).body;
  assert.equal(job.enabled, false);
  assert.ok(job.anchorVersion);
  await s.post('/api/match/start', { fixtureIndex: 0 });
  job = (await s.get('/api/ocr/worker')).body;
  assert.equal(job.enabled, true);
  assert.deepEqual(Object.keys(job.calibration.regions).sort(), ['anchor', 'clock', 'score']);

  // Grab a frame (worker connected now), then a test read.
  assert.equal((await s.post('/api/ocr/grab')).status, 200);
  assert.equal((await s.get('/api/ocr/worker')).body.wantFrame, true);
  const jpeg = Buffer.alloc(400, 1).toString('base64');
  await s.post('/api/ocr/frame', { image: jpeg, w: 1920, h: 1080, source: 'obs' });
  assert.equal((await s.get('/api/ocr/worker')).body.wantFrame, false);
  assert.equal((await s.get('/api/ocr/frame')).body.length, 400);
  assert.equal((await s.post('/api/ocr/test')).status, 200);
  assert.equal((await s.get('/api/ocr/worker')).body.testFrame, true);
  assert.equal((await s.get('/api/ocr/worker')).body.testFrame, false, 'a test read is handed out once');
  await s.post('/api/ocr/reading', { test: true, fields: { score: { text: '1 - 0', conf: 0.7 }, clock: { text: '23:10', conf: 0.7 } }, anchor: 0.98 });
  st = (await s.get('/api/ocr/status')).body;
  assert.deepEqual(st.test.parsed.score, [1, 0]);
  assert.equal(st.test.parsed.clock.display, '23');
  assert.equal((await s.get('/api/match')).body.homeScore, 0, 'test reads never touch the match');

  // Switching off.
  await s.post('/api/ocr/enabled', { enabled: false });
  assert.equal((await s.get('/api/ocr/worker')).body.enabled, false);
});

test('ocr api: a detected goal asks who scored, then celebrates with the name; goals against play at once', async (t) => {
  const s = await boot();
  t.after(() => s.close());
  await s.post('/api/ocr/calibration', CAL);
  await s.post('/api/match/start', { fixtureIndex: 0 }); // home game v Levante B
  const read = (score, clock, anchor = null) => s.post('/api/ocr/reading', { fields: { score: { text: score, conf: 0.7 }, clock: { text: clock, conf: 0.7 } }, anchor });

  await read('0 - 0', '22:40');
  await read('1 - 0', '23:10');
  assert.equal((await s.get('/api/match')).body.homeScore, 0, 'not yet confirmed');
  await read('1 - 0', '23:30');
  let m = (await s.get('/api/match')).body;
  assert.equal(m.homeScore, 1);
  assert.equal(m.clock, '23');
  await settle();
  const prompt = s.all('goalPrompt').at(-1);
  assert.equal(prompt.event.side, 'us');
  assert.equal(prompt.event.pending, true);
  assert.equal(prompt.event.minute, '23');
  assert.equal(s.all('alert').length, 0, 'celebration waits for the scorer');

  // Name the scorer from the phone → celebration with the name.
  const named = await s.post(`/api/match/event/${prompt.event.id}`, { playerId: 'luis-lima' });
  assert.equal(named.status, 200);
  assert.equal(named.body.event.scorer, 'Luis Lima');
  assert.equal(named.body.event.pending, false);
  await settle();
  assert.equal(s.all('alert').at(-1).alert.scorer, 'Luis Lima');

  // More reads of 1–0 don't add goals; a goal logged by hand isn't detected again.
  await read('1 - 0', '25:00');
  await s.post('/api/match/goal', { side: 'us', playerId: 'joan-arnal' });
  await read('2 - 0', '30:00');
  await read('2 - 0', '30:20');
  assert.equal((await s.get('/api/match')).body.homeScore, 2);
  const entry = (await s.get('/api/match/current')).body.entry;
  assert.equal(entry.events.length, 2);

  // Goal against: banner right away, no prompt.
  const alertsBefore = s.all('alert').length;
  await read('2 - 1', '38:00');
  await read('2 - 1', '38:20');
  await settle();
  assert.equal((await s.get('/api/match')).body.awayScore, 1);
  assert.equal(s.all('alert').length, alertsBefore + 1);
  assert.equal(s.all('alert').at(-1).alert.side, 'them');

  // Menus (anchor gone) change nothing; HT switches the period; FT asks for confirmation.
  await s.post('/api/ocr/calibration', { ...CAL, regions: { ...CAL.regions, anchor: { x: 0, y: 0.9, w: 0.1, h: 0.05 } }, anchor: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' });
  await read('5 - 5', '39:00', 0.1);
  await read('5 - 5', '39:00', 0.1);
  assert.equal((await s.get('/api/match')).body.homeScore, 2);
  await read('2 - 1', 'HT', 0.95);
  assert.equal((await s.get('/api/match')).body.period, 'HT');
  await read('2 - 1', '46:00', 0.95);
  assert.equal((await s.get('/api/match')).body.period, '2H');
  await read('2 - 1', 'FT', 0.95);
  await settle();
  assert.equal(s.all('ocrFullTime').length, 1);
  assert.equal((await s.get('/api/match')).body.period, '2H', 'full time waits for you to confirm');
});

test('ocr api: autoCelebrate plays straight away and updates in place when you name the scorer', async (t) => {
  const s = await boot({ match: { autoCelebrate: true } });
  t.after(() => s.close());
  await s.post('/api/ocr/calibration', CAL);
  await s.post('/api/match/start', { opponent: 'Test FC', venue: 'A' }); // away: our goals are the away score
  const read = (score) => s.post('/api/ocr/reading', { fields: { score: { text: score, conf: 0.7 } }, anchor: null });
  await read('0 - 1');
  await read('0 - 1');
  await settle();
  const first = s.all('alert').at(-1).alert;
  assert.equal(first.side, 'us');
  assert.equal(first.scorer, null);
  const prompt = s.all('goalPrompt').at(-1);
  await s.post(`/api/match/event/${prompt.event.id}`, { playerId: 'luis-lima', assistId: 'joan-arnal' });
  await settle();
  const second = s.all('alert').at(-1).alert;
  assert.equal(second.scorer, 'Luis Lima');
  assert.equal(second.replaces, first.id, 'the overlay swaps the names into the running celebration');

  // "Not a goal": undo removes it and the score drops back.
  await s.del(`/api/match/event/${prompt.event.id}`);
  assert.equal((await s.get('/api/match')).body.awayScore, 0);
});
