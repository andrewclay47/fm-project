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
