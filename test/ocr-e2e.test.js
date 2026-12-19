'use strict';
// The real Python worker replays a short synthetic match (ocr/fixtures.py) against the server:
// kick-off → our goal → a menu detour → their goal → half time. Skipped without the .venv.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PY = process.platform === 'win32' ? path.join(ROOT, '.venv', 'Scripts', 'python.exe') : path.join(ROOT, '.venv', 'bin', 'python');

test('ocr e2e: worker replaying a match drives the scoreboard', { skip: !fs.existsSync(PY) && 'no .venv', timeout: 90000 }, async (t) => {
  const { createServer } = require('../src/server');
  const { Store } = require('../src/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-ocr-e2e-'));
  const frames = path.join(dir, 'frames');
  const gen = spawnSync(PY, [path.join(ROOT, 'ocr', 'fixtures.py'), frames], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(gen.status, 0, gen.stderr);

  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  config.ocr = { ...config.ocr, intervalMs: 300 };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  fs.cpSync(path.join(ROOT, 'data'), path.join(dir, 'data'), {
    recursive: true,
    filter: (src) => !/[\\/]state[\\/](match|rotation|settings|edits|ocr|calibration)\.json$/.test(src) && !/match-log\.json$/.test(src),
  });

  const srv = createServer({ store: new Store({ root: dir }), watch: false, log: { warn() {} } });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
  const get = (p) => fetch(base + p).then((r) => r.json());

  const events = [];
  const cal = JSON.parse(fs.readFileSync(path.join(frames, 'calibration.json'), 'utf8'));
  fs.unlinkSync(path.join(frames, 'calibration.json'));
  assert.ok((await post('/api/ocr/calibration', cal)).ok);
  await post('/api/match/start', { fixtureIndex: 0 });

  let log = '';
  const worker = spawn(PY, ['-u', path.join('ocr', 'worker.py'), '--server', base, '--frames', frames], { cwd: ROOT });
  worker.stdout.on('data', (d) => { log += d; });
  worker.stderr.on('data', (d) => { log += d; });
  t.after(async () => {
    worker.kill();
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const end = Date.now() + 60000;
  let m;
  while (Date.now() < end) {
    m = await get('/api/match');
    if (m.period === 'HT' && m.awayScore === 1) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  events.push(...(await get('/api/match/current')).entry.events);
  assert.equal(m.homeScore, 1, `home score (worker log:\n${log})`);
  assert.equal(m.awayScore, 1, 'away score');
  assert.equal(m.period, 'HT');
  assert.equal(events.length, 2, 'the menu detour (random scores) added nothing');
  assert.equal(events[0].side, 'us');
  assert.equal(events[0].source, 'ocr');
  assert.equal(events[0].pending, true, 'waiting for you to name the scorer');
  assert.ok(['23', '24'].includes(events[0].minute), `goal minute ${events[0].minute}`);
  assert.equal(events[1].side, 'them');
  const st = await get('/api/ocr/status');
  assert.equal(st.worker.connected, true);
  assert.match(st.worker.label || '', /replaying/);
});

test('table scan e2e: the real worker crops the table box from a frame and reads it locally', { skip: !fs.existsSync(PY) && 'no .venv', timeout: 90000 }, async (t) => {
  const { createServer } = require('../src/server');
  const { Store } = require('../src/store');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-table-e2e-'));
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  config.ocr = { ...config.ocr, intervalMs: 300 };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  fs.cpSync(path.join(ROOT, 'data'), path.join(dir, 'data'), {
    recursive: true,
    filter: (src) => !/[\\/]state[\\/](match|rotation|settings|edits|ocr|calibration|table-scan|ft-before)\.json$/.test(src) && !/match-log\.json$/.test(src),
  });
  const truth = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'stream-data.json'), 'utf8')).table;

  const srv = createServer({ store: new Store({ root: dir }), watch: false, log: { warn() {}, log() {} }, claude: null });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const get = (p) => fetch(base + p).then((r) => r.json());

  // Table box as drawn on /calibrate over the sample video's league table (1920x1080).
  const box = { x: 40 / 1920, y: 195 / 1080, w: 1460 / 1920, h: 627 / 1080 };
  assert.equal((await post('/api/ocr/calibration', { frame: { w: 1920, h: 1080 }, regions: { table: box } })).status, 200);

  let log = '';
  const worker = spawn(PY, ['-u', path.join('ocr', 'worker.py'), '--server', base, '--frames', path.join(ROOT, 'test', 'fixtures', 'table-frame.jpg')], { cwd: ROOT });
  worker.stdout.on('data', (d) => { log += d; });
  worker.stderr.on('data', (d) => { log += d; });
  t.after(async () => {
    worker.kill();
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  let started;
  const until = Date.now() + 30000;
  while (Date.now() < until) {
    started = await post('/api/table/scan', { trigger: 'test' });
    if (started.status === 200) break;
    await new Promise((r) => setTimeout(r, 300)); // worker still starting
  }
  assert.equal(started.status, 200, JSON.stringify(started.body));

  let scan;
  const end = Date.now() + 45000;
  while (Date.now() < end) {
    scan = (await get('/api/table/scan')).scan;
    if (!['capturing', 'reading'].includes(scan.status)) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  assert.equal(scan.status, 'review', `scan ${JSON.stringify(scan)}\nworker log:\n${log}`);
  assert.equal(scan.engine, 'local');
  assert.equal(scan.rows.length, 22);
  const F = ['pos', 'played', 'w', 'd', 'l', 'gf', 'ga', 'gd', 'pts'];
  const right = scan.rows.filter((r, i) => r.team === truth[i].team && F.every((f) => r[f] === truth[i][f])).length;
  assert.ok(right >= 21, `${right}/22 rows exactly right`);
  assert.ok(scan.hasImage);
  const img = await fetch(`${base}/api/table/scan/image`);
  assert.equal(img.headers.get('content-type'), 'image/png');
});
