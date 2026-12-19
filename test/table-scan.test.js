'use strict';
// Table updates through the API on a temp copy of data/: full time (provisional), and table scans
// with a fake worker and a mocked Claude.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const { createServer } = require('../src/server');
const { Store } = require('../src/store');
const { createClaudeReader } = require('../src/table/claude');

const ROOT = path.resolve(__dirname, '..');
const TRUTH = require(path.join(ROOT, 'data', 'stream-data.json')).table;
const IMG = `data:image/png;base64,${Buffer.alloc(300, 7).toString('base64')}`;
const TABLE_BOX = { regions: { table: { x: 0.02, y: 0.18, w: 0.76, h: 0.58 } }, frame: { w: 1920, h: 1080 } };
const rowsOf = (t) => t.map(({ pos, team, played, w, d, l, gf, ga, gd, pts }) => ({ pos, team, played, w, d, l, gf, ga, gd, pts }));

function tempRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-table-'));
  fs.copyFileSync(path.join(ROOT, 'config.json'), path.join(dir, 'config.json'));
  fs.cpSync(path.join(ROOT, 'data'), path.join(dir, 'data'), {
    recursive: true,
    filter: (src) => !/[\\/]state[\\/](match|rotation|settings|edits|stream-data\.prev|calibration|ocr|table-scan|ft-before)\.json$/.test(src) && !/match-log\.json$/.test(src),
  });
  return dir;
}

async function boot({ claude = null } = {}) {
  const root = tempRoot();
  const store = new Store({ root });
  const srv = createServer({ store, watch: false, log: { warn() {}, log() {} }, claude });
  srv.tableOps.seed();
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const messages = [];
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  ws.on('message', (d) => messages.push(JSON.parse(d)));
  await new Promise((r) => ws.on('open', r));
  const req = (method) => (p, body) => fetch(base + p, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  return {
    root, store, srv, messages,
    get: req('GET'), post: req('POST'), del: req('DELETE'),
    last: (type, pred = () => true) => [...messages].reverse().find((m) => m.type === type && pred(m)),
    log: () => JSON.parse(fs.readFileSync(path.join(root, 'data', 'history', 'table-log.json'), 'utf8')).entries,
    async close() { ws.close(); await srv.close(); fs.rmSync(root, { recursive: true, force: true }); },
  };
}

const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const calibrate = (s) => s.store.saveState('calibration', { ...TABLE_BOX, savedAt: new Date().toISOString() });

/** Pretend to be the worker: poll the job, then send the crop and the local rows. */
async function workerSends(s, localRows, extra = {}) {
  const job = (await s.get('/api/ocr/worker')).body;
  assert.ok(job.tableScan, 'the worker job carries the scan');
  const body = job.tableScan.mode === 'capture' ? { image: IMG, local: { rows: localRows }, ...extra } : { local: { rows: localRows }, ...extra };
  const res = await s.post(`/api/table/scan/${job.tableScan.id}/frame`, body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  await settle();
  return job.tableScan;
}

test('full time through the panel: provisional table, result, next fixture, log, graphic; correction re-applies', async (t) => {
  const s = await boot();
  t.after(() => s.close());
  assert.equal(s.log().length, 1, 'seeded from the video');

  await s.post('/api/match/start', { fixtureIndex: 0 });
  await s.post('/api/match/goal', { side: 'us', playerId: 'luis-lima', minute: 30 });
  await s.post('/api/match/goal', { side: 'us', minute: 70 });
  const ft = await s.post('/api/match/end');
  assert.equal(ft.status, 200);
  assert.equal(ft.body.fullTime.applied, true);
  assert.deepEqual([ft.body.fullTime.change.from, ft.body.fullTime.change.to], [10, 9]);

  let snap = s.store.snapshot;
  assert.equal(snap.tableStatus.provisional, true);
  assert.equal(snap.table.find((r) => r.ours).pts, 37);
  assert.equal(snap.results.at(-1).opponent, 'Levante B');
  assert.equal(snap.results.at(-1).scorers[0].name, 'Luis Lima');
  assert.equal(snap.club.nextFixture.opponent, 'R. Madrid B');
  assert.equal(s.log().length, 2);
  assert.equal(s.log()[1].source, 'ft');
  assert.equal(s.log()[1].provisional, true);
  assert.equal(s.srv.rotation.queue[0]?.key, 'tableUpdate', 'table-update graphic queued');
  assert.equal(s.srv.rotation.queue[0].change.to, 9);
  assert.match(s.store.readState('edits').at(-1).summary, /Full time v Levante B 2–0: table 10 → 9 \(provisional\)/);

  // Undo a goal after full time: re-applied from the pre-match copy, not on top.
  const entry = (await s.get('/api/match/current')).body.entry;
  const del = await s.del(`/api/match/event/${entry.events[1].id}`);
  assert.equal(del.status, 200);
  snap = s.store.snapshot;
  const us = snap.table.find((r) => r.ours);
  assert.deepEqual([us.played, us.w, us.pts, us.gf], [25, 10, 37, 29]);
  assert.equal(snap.results.filter((r) => r.opponent === 'Levante B' && r.date === '2032-01-24').length, 1);
  assert.deepEqual(snap.results.at(-1).score, { us: 1, them: 0 });

  // Score correction to a draw.
  await s.post('/api/match/score', { us: 1, them: 1 });
  assert.equal(s.store.snapshot.table.find((r) => r.ours).pts, 35);
  assert.equal(s.store.snapshot.table.find((r) => r.ours).d, 8);

  // Revert last edit undoes the latest table change.
  assert.equal((await s.post('/api/data/revert')).status, 200);
  assert.equal(s.store.snapshot.table.find((r) => r.ours).pts, 37);
});

test('scan with Claude: a clean read applies straight away', async (t) => {
  const after = rowsOf(TRUTH).map((r) => (r.team === 'Cartagena' ? { ...r, played: 25, w: 18, gf: 53, gd: 24, pts: 56 } : r));
  let asked = null;
  const s = await boot({ claude: async (input) => { asked = input; return { rows: after.map((r) => (r.team === 'Córdoba' ? { ...r, team: 'Cordoba' } : r)), complete: true }; } });
  t.after(() => s.close());
  calibrate(s);

  assert.equal((await s.post('/api/table/scan')).status, 503, 'no worker yet');
  await s.get('/api/ocr/worker'); // worker shows up
  const started = await s.post('/api/table/scan', { trigger: 'hotkey' });
  assert.equal(started.status, 200);
  assert.equal(started.body.scan.status, 'capturing');
  assert.equal(started.body.scan.engine, 'claude');
  assert.equal((await s.post('/api/table/scan')).status, 409, 'one scan at a time');

  await workerSends(s, []);
  assert.ok(asked.teams.includes('S. Gijón'), 'Claude gets the known team names');
  assert.equal(asked.mediaType, 'image/png');
  const scan = (await s.get('/api/table/scan')).body.scan;
  assert.equal(scan.status, 'applied', JSON.stringify(scan.problems));
  assert.equal(s.store.snapshot.table[0].pts, 56);
  assert.equal(s.store.snapshot.table.find((r) => r.team === 'Córdoba').pos, 12, 'name snapped to the canonical spelling');
  assert.equal(s.store.snapshot.tableStatus.source, 'scan');
  assert.equal(s.store.snapshot.tableStatus.provisional, false);
  assert.equal(s.log().at(-1).source, 'scan');
  assert.ok(s.last('tableScan', (m) => m.scan.status === 'applied'));
  assert.equal(s.srv.rotation.queue[0]?.key, 'tableUpdate');
  assert.equal((await s.get('/api/table/scan/image')).status, 200);
});

test('scan review: failed checks → edit → re-check → approve (overridden); reject leaves the table', async (t) => {
  const bad = rowsOf(TRUTH).map((r) => (r.team === 'Vigo' ? { ...r, pts: 41 } : r.team === 'Leganés' ? { ...r, team: 'Lagunes FC' } : r));
  const s = await boot({ claude: async () => ({ rows: bad, complete: true }) });
  t.after(() => s.close());
  calibrate(s);
  await s.get('/api/ocr/worker');
  await s.post('/api/table/scan');
  const job = await workerSends(s, []);
  let scan = (await s.get('/api/table/scan')).body.scan;
  assert.equal(scan.status, 'review');
  assert.ok(scan.problems.some((p) => p.team === 'Vigo' && p.field === 'pts'));
  assert.ok(scan.problems.some((p) => p.field === 'team' && p.blocking));
  assert.equal(scan.current.length, 22);
  assert.ok(fs.existsSync(path.join(s.root, 'data', 'state', 'table-scan.json')), 'kept for after a restart');
  assert.equal(s.store.snapshot.table[1].pts, 47, 'nothing applied yet');

  // Approving with an unknown team is refused.
  const refused = await s.post(`/api/table/scan/${job.id}/approve`, {});
  assert.equal(refused.status, 422);
  assert.match(refused.body.error, /not a team/);

  // Fix the name; Vigo's points still fail, which can be overridden.
  const rows = scan.rows.map((r) => (r.team === 'Lagunes FC' ? { ...r, team: 'Leganes' } : r));
  const chk = await s.post(`/api/table/scan/${job.id}/check`, { rows });
  assert.equal(chk.status, 200);
  assert.equal(chk.body.rows.find((r) => r.pos === 13).team, 'Leganés');
  assert.deepEqual(chk.body.problems.map((p) => p.team).sort(), ['Elche', 'Vigo', 'Vigo'], 'Vigo (3W+D, points dropped) and Elche now above them on points');
  assert.ok(chk.body.problems.every((p) => !p.blocking));
  const ok = await s.post(`/api/table/scan/${job.id}/approve`, { rows });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.scan.status, 'applied');
  assert.equal(ok.body.scan.overridden, true);
  assert.equal(s.store.snapshot.table[1].pts, 41);
  assert.equal(s.log().at(-1).overridden, true);
  assert.equal(fs.existsSync(path.join(s.root, 'data', 'state', 'table-scan.json')), true);
  assert.equal(s.store.readState('table-scan'), null, 'review cleared');

  // A second scan, rejected.
  await s.post('/api/table/scan');
  const job2 = await workerSends(s, []);
  assert.equal((await s.get('/api/table/scan')).body.scan.status, 'review');
  const before = JSON.stringify(s.store.snapshot.table);
  assert.equal((await s.post(`/api/table/scan/${job2.id}/reject`)).body.scan.status, 'rejected');
  assert.equal(JSON.stringify(s.store.snapshot.table), before);
  assert.equal((await s.post(`/api/table/scan/${job2.id}/approve`)).status, 404);
});

test('scan without a key: the local read always goes to review, even when it adds up', async (t) => {
  const s = await boot({ claude: null });
  t.after(() => s.close());
  assert.equal((await s.post('/api/table/scan')).status, 409, 'no table box yet');
  calibrate(s);
  await s.get('/api/ocr/worker');
  const st = await s.get('/api/table/status');
  assert.equal(st.body.claude, false);
  assert.equal(st.body.tableBox, true);
  const started = await s.post('/api/table/scan');
  assert.equal(started.body.scan.engine, 'local');
  await workerSends(s, rowsOf(TRUTH).map((r) => ({ ...r, team: r.team.replace('F.C. ', 'F.C.') })));
  const scan = (await s.get('/api/table/scan')).body.scan;
  assert.equal(scan.status, 'review');
  assert.equal(scan.engine, 'local');
  assert.deepEqual(scan.problems, []);
  assert.equal((await s.post(`/api/table/scan/${scan.id}/approve`)).body.scan.overridden, false);
});

test('scan: a Claude failure falls back to the local read, with a note', async (t) => {
  const s = await boot({ claude: async () => { throw new Error('Claude rejected the API key in secrets.json (anthropicApiKey)'); } });
  t.after(() => s.close());
  calibrate(s);
  await s.get('/api/ocr/worker');
  await s.post('/api/table/scan');
  await workerSends(s, rowsOf(TRUTH));
  const scan = (await s.get('/api/table/scan')).body.scan;
  assert.equal(scan.status, 'review');
  assert.equal(scan.engine, 'local');
  assert.match(scan.note, /rejected the API key/);
});

test('scan: an uploaded screenshot is read by the worker when there is no key', async (t) => {
  const s = await boot({ claude: null });
  t.after(() => s.close());
  await s.get('/api/ocr/worker');
  const started = await s.post('/api/table/scan', { image: IMG });
  assert.equal(started.status, 200);
  assert.equal(started.body.scan.status, 'reading');
  const job = (await s.get('/api/ocr/worker')).body.tableScan;
  assert.deepEqual(job.mode, 'read');
  assert.equal((await s.get('/api/table/scan/image')).status, 200);
  await s.post(`/api/table/scan/${job.id}/frame`, { local: { rows: rowsOf(TRUTH) } });
  assert.equal((await s.get('/api/table/scan')).body.scan.status, 'review');
});

test('scan: worker errors end the scan', async (t) => {
  const s = await boot({ claude: null });
  t.after(() => s.close());
  calibrate(s);
  await s.get('/api/ocr/worker');
  await s.post('/api/table/scan');
  const job = (await s.get('/api/ocr/worker')).body.tableScan;
  await s.post(`/api/table/scan/${job.id}/frame`, { error: 'no capture available (is OBS running?)' });
  const scan = (await s.get('/api/table/scan')).body.scan;
  assert.equal(scan.status, 'error');
  assert.match(scan.error, /OBS/);
  assert.equal((await s.get('/api/ocr/worker')).body.tableScan, undefined);
});

test('Claude reader: request shape, refusal and parse errors', async () => {
  const calls = [];
  const fake = (reply) => ({ beta: { messages: { create: async (p) => { calls.push(p); return reply; } } } });
  const ok = createClaudeReader({ client: fake({ stop_reason: 'end_turn', model: 'claude-opus-5-5', content: [{ type: 'text', text: JSON.stringify({ rows: rowsOf(TRUTH), complete: true }) }] }) });
  const res = await ok({ image: 'AAAA', mediaType: 'image/png', teams: ['Vigo'] });
  assert.equal(res.rows.length, 22);
  const p = calls[0];
  assert.equal(p.model, 'claude-opus-5-5');
  assert.deepEqual(p.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(p.fallbacks, 'default');
  assert.equal(p.output_config.effort, 'low');
  assert.equal(p.output_config.format.type, 'json_schema');
  assert.equal(p.messages[0].content[0].type, 'image');
  assert.match(p.messages[0].content[1].text, /Vigo/);
  assert.equal(p.thinking, undefined);

  await assert.rejects(createClaudeReader({ client: fake({ stop_reason: 'refusal', content: [] }) })({ image: 'A' }), /declined/);
  await assert.rejects(createClaudeReader({ client: fake({ stop_reason: 'max_tokens', content: [] }) })({ image: 'A' }), /ran out of room/);
  await assert.rejects(createClaudeReader({ client: fake({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'nope' }] }) })({ image: 'A' }), /not a table/);
});
