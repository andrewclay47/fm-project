'use strict';
// Save hub: model, charts, every page, relative links, the /hub routes and the public export.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildModel, seasonSlug } = require('../src/hub/model');
const { lineChart, niceStep } = require('../src/hub/charts');
const { renderPath, listPaths, changeLines, milestones, posGroup } = require('../src/hub/render');
const { matchIdFor } = require('../src/match/log');
const { exportHub } = require('../scripts/export-hub');
const { createServer } = require('../src/server');
const { Store } = require('../src/store');

const ROOT = path.resolve(__dirname, '..');
const real = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'stream-data.json'), 'utf8'));
const chants = JSON.parse(fs.readFileSync(path.join(ROOT, 'chants.json'), 'utf8'));
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const clone = (o) => JSON.parse(JSON.stringify(o));
const ZONES = config.league.zones;

/** Two snapshots this season, one last season, and a match played on stream. */
function scenario() {
  const last = clone(real);
  last.meta = { ...last.meta, season: '2030/31', inGameDate: '2031-05-20', updatedAt: '2026-06-01T18:00:00Z' };
  last.club = { ...last.club, pos: 4, pts: 70, played: 42 };
  for (const p of last.squad) { p.goals = Math.max(0, (p.goals ?? 0) - 1); }
  last.results = [{ date: '2031-05-10', opponent: 'Eibar', venue: 'H', competition: 'Second Division', score: { us: 6, them: 0 }, outcome: 'W', scorers: [] }];

  const earlier = clone(real);
  earlier.meta = { ...earlier.meta, inGameDate: '2031-12-20', updatedAt: '2026-12-12T18:00:00Z' };
  earlier.club = { ...earlier.club, pos: 13, pts: 24, played: 19, w: 6, d: 6, l: 7 };
  const lima = earlier.squad.find((p) => p.id === 'luis-lima');
  lima.goals = 4; lima.avgRating = 6.8;
  earlier.results = earlier.results.filter((r) => r.date <= '2031-12-20');

  const espanyol = real.results.find((r) => r.opponent === 'Espanyol' && r.date === '2032-01-18');
  const matchLog = {
    matches: [{
      matchId: matchIdFor(espanyol), date: espanyol.date, opponent: 'Espanyol', venue: 'A', competition: 'Second Division',
      startedAt: '2026-12-19T19:00:00Z', endedAt: '2026-12-19T19:45:00Z',
      events: [
        { id: 'e1', type: 'goal', side: 'us', scorerId: 'luis-lima', scorer: 'Luis Lima', assisterId: 'quentin-ndjantou', assister: 'Quentin Ndjantou', minute: 23, source: 'chat' },
        { id: 'e2', type: 'goal', side: 'them', minute: 40, source: 'ocr' },
      ],
      adjust: { us: 2, them: 2 },
    }],
  };
  const tableLog = [
    { at: '2026-12-12T18:00:00Z', inGameDate: '2031-12-20', source: 'video', played: 19, ourPos: 13, ourPts: 24 },
    { at: '2026-12-19T18:00:00Z', inGameDate: '2032-01-18', source: 'video', played: 24, ourPos: 10, ourPts: 34 },
  ];
  return buildModel({
    snapshot: real, history: [last, earlier], matchLog, tableLog, chants, config,
    facts: [{ id: 'f1', category: 'league-rank', badge: 'League rank', text: 'Andorra top the league for blocks' }],
    builtAt: new Date('2026-12-20T10:00:00Z'),
  });
}

test('model: seasons newest first, current marked, matches and table log per season', () => {
  const m = scenario();
  assert.deepEqual(m.seasons.map((s) => s.label), ['2031/32', '2030/31']);
  assert.equal(m.current.label, '2031/32');
  assert.equal(m.current.snapshots.length, 2);
  assert.equal(m.current.latest, real);
  assert.equal(m.current.matches.length, 1);
  assert.equal(m.current.tableLog.length, 2);
  assert.equal(m.seasons[1].matches.length, 0);
  assert.equal(seasonSlug('2030/31'), '2030-31');
  assert.equal(m.club.nickname, 'Andorra');
});

test('model: no data at all still renders a home page', () => {
  const m = buildModel({ snapshot: null, config });
  assert.equal(m.current, null);
  assert.deepEqual(listPaths(m), ['index.html']);
  assert.match(renderPath(m, 'index.html'), /No data yet/);
  assert.equal(renderPath(m, 'squad.html'), null);
});

test('charts: inverted position chart, empty input, nice steps', () => {
  assert.equal(lineChart({ series: [{ name: 'x', points: [] }] }), '');
  const svg = lineChart({ series: [{ name: 'Pos', points: [{ x: 1, y: 1 }, { x: 2, y: 22 }] }], yMin: 1, yMax: 22, invert: true, bands: [{ y: 6.5, label: 'Play-offs', cls: 'good' }] });
  const ys = [...svg.matchAll(/<circle[^>]*cy="([\d.]+)"/g)].map((x) => Number(x[1]));
  assert.ok(ys[0] < ys[1], '1st place is drawn above 22nd');
  assert.match(svg, /Play-offs/);
  assert.match(svg, /<title>Pos: 1<\/title>/);
  assert.equal(niceStep(22, 5), 5);
  assert.equal(niceStep(3, 5), 1);
  const two = lineChart({ series: [{ name: 'Goals', points: [{ x: 1, y: 1 }] }, { name: 'Assists', points: [{ x: 1, y: 2 }] }] });
  assert.match(two, /class="legend"/);
});

test('render: every page renders and every relative link resolves', () => {
  const m = scenario();
  const paths = listPaths(m);
  const set = new Set(paths.map(decodeURIComponent));
  const assets = new Set(['assets/hub.css', 'assets/hub.js']);
  assert.ok(paths.includes('seasons/2030-31/index.html'));
  assert.ok(paths.includes('seasons/2030-31/players/luis-lima.html'));
  assert.ok(paths.includes(`matches/${matchIdFor({ date: '2032-01-18', opponent: 'Espanyol' })}.html`));
  for (const p of paths) {
    const html = renderPath(m, p, { zones: ZONES });
    assert.ok(html && html.startsWith('<!DOCTYPE html>'), `${p} renders`);
    assert.doesNotMatch(html, /undefined|NaN|\[object Object\]/, `${p} has no broken values`);
    for (const [, href] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
      assert.ok(!/^(https?:)?\/\//.test(href) && !href.startsWith('/'), `${p}: ${href} is relative`);
      const target = decodeURIComponent(path.posix.normalize(path.posix.join(path.posix.dirname(p), href)));
      assert.ok(set.has(target) || assets.has(target), `${p}: link ${href} → ${target} exists`);
    }
  }
  assert.equal(renderPath(m, 'players/nobody.html'), null);
  assert.equal(renderPath(m, 'seasons/1999-00/index.html'), null);
  assert.equal(renderPath(m, 'config.json'), null);
});

test('render: home shows position, form, next fixture and what changed since the last update', () => {
  const html = renderPath(scenario(), 'index.html', { zones: ZONES });
  assert.match(html, /<b>10th<\/b>/);
  assert.match(html, /Levante B/);
  assert.match(html, /Since the last update/);
  assert.match(html, /Up from 13th to 10th/);
  assert.match(html, /Lima 1/);
  assert.match(html, /Played on stream/);
  assert.match(html, /top the league for blocks/);
});

test('render: player page has trend charts, logged goals, chant and other seasons', () => {
  const html = renderPath(scenario(), 'players/luis-lima.html', { zones: ZONES });
  assert.match(html, /<h1>Luis Lima<\/h1>/);
  assert.match(html, /Goals and assists/);
  assert.match(html, /<svg/);
  assert.match(html, /Logged on stream/);
  assert.match(html, /23'/);
  assert.match(html, /Lima! Lima! Lima!/);
  assert.match(html, /Type !lima in chat/);
  assert.match(html, /Seasons at the club/);
  // One snapshot only: a note, no chart.
  const single = buildModel({ snapshot: real, chants, config });
  assert.match(renderPath(single, 'players/luis-lima.html'), /Charts fill in as you record more updates/);
});

test('render: match page merges the stream log; a result without a log says so', () => {
  const m = scenario();
  const id = matchIdFor({ date: '2032-01-18', opponent: 'Espanyol' });
  const html = renderPath(m, `matches/${id}.html`);
  assert.match(html, /Espanyol/);
  assert.match(html, /4<i>–<\/i>3|3<i>–<\/i>4/);
  assert.match(html, /Luis Lima/);
  assert.match(html, /assist/);
  assert.match(html, /Logged live on stream/);
  const other = real.results.find((r) => r.opponent === 'Huelva');
  assert.match(renderPath(m, `matches/${matchIdFor(other)}.html`), /No goal log for this match/);
});

test('render: table has zones, provisional tag, position and points charts', () => {
  const m = scenario();
  const html = renderPath(m, 'table.html', { zones: ZONES });
  assert.match(html, /class="ours/);
  assert.match(html, /promo/);
  assert.match(html, /releg/);
  assert.match(html, /League position over the season/);
  assert.match(html, /Points over the season/);
  m.current.latest = { ...real, tableStatus: { provisional: true, source: 'ft' } };
  assert.match(renderPath(m, 'table.html', { zones: ZONES }), /provisional/);
});

test('render: records, milestones and stream log', () => {
  const m = scenario();
  const rec = renderPath(m, 'records.html');
  assert.match(rec, /Season by season/);
  assert.match(rec, /2030\/31/);
  assert.match(rec, /Biggest wins/);
  assert.match(rec, /Eibar/); // last season's 6-0
  assert.match(rec, /No transfers recorded yet/);
  const ms = milestones(m);
  assert.ok(ms.some((x) => x.p.id === 'luis-lima' && /5 goals/.test(x.text)), 'Lima reached 5 goals between updates');
  const log = renderPath(m, 'log.html');
  assert.match(log, /Video update/);
  assert.match(log, /Match:/);
  assert.ok(log.indexOf('Match:') < log.indexOf('First update in the hub'), 'newest first');
});

test('changeLines and position groups', () => {
  const a = clone(real);
  a.club = { ...a.club, pos: 8, played: 23, pts: 34, w: 9, d: 7, l: 7 };
  const lines = changeLines(a, real);
  assert.ok(lines.some((l) => /Down from 8th to 10th/.test(l)));
  assert.deepEqual(changeLines(null, real), []);
  assert.equal(posGroup({ bestPosition: 'AM (L)', position: 'D/WB/M/AM (L)' }), 'ATT');
  assert.equal(posGroup({ bestPosition: 'WB (L)', position: 'D/WB/M (L)' }), 'DEF');
  assert.equal(posGroup({ bestPosition: 'DM', position: 'DM, M (C)' }), 'MID');
  assert.equal(posGroup({ position: 'GK' }), 'GK');
});

// ---- export and routes on a temp copy of the project

function tempRoot({ secrets } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-hub-'));
  const cfg = clone(config);
  cfg.twitch = { channel: 'hubtestchannel', botUsername: 'hubtestbot' };
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
  fs.copyFileSync(path.join(ROOT, 'chants.json'), path.join(dir, 'chants.json'));
  fs.cpSync(path.join(ROOT, 'data'), path.join(dir, 'data'), { recursive: true, filter: (src) => !/[\\/]state[\\/]/.test(src) || /[\\/]state$/.test(src) });
  if (secrets) fs.writeFileSync(path.join(dir, 'secrets.json'), JSON.stringify(secrets));
  return dir;
}

const SECRETS = { anthropicApiKey: 'sk-ant-hubtest-0123456789', obsPassword: 'obs-hubtest-pass', twitchBotOauth: 'oauth:hubtesttoken99' };

test('export-hub: static copy with relative links, assets and fonts, nothing private', () => {
  const root = tempRoot({ secrets: SECRETS });
  try {
    const out = path.join(root, 'public-hub');
    const res = exportHub({ root, out });
    assert.ok(res.pages > 30);
    for (const f of ['index.html', 'squad.html', 'table.html', 'fixtures.html', 'records.html', 'log.html', 'players/luis-lima.html',
      'assets/hub.css', 'assets/hub.js', 'assets/fonts/oswald-latin-600-normal.woff2', '.nojekyll', '404.html']) {
      assert.ok(fs.existsSync(path.join(out, f)), `${f} exported`);
    }
    const all = res.files.filter((f) => !f.endsWith('.woff2')).map((f) => fs.readFileSync(path.join(out, f), 'utf8')).join('\n');
    for (const bad of [...Object.values(SECRETS), ...Object.keys(SECRETS), 'hubtestbot', 'twitch.tv/hubtestchannel', '/api/', '/control', 'secrets.json']) {
      assert.ok(!all.includes(bad), `export contains ${bad}`);
    }
    assert.ok(!fs.existsSync(path.join(out, 'config.json')));
    assert.ok(!fs.existsSync(path.join(out, 'control')));
    // Re-running replaces the folder cleanly.
    fs.writeFileSync(path.join(out, 'stale.html'), 'old');
    exportHub({ root, out });
    assert.ok(!fs.existsSync(path.join(out, 'stale.html')));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('export-hub: refuses to publish a page that contains a secret, and leaves the old copy alone', () => {
  const root = tempRoot({ secrets: SECRETS });
  try {
    const out = path.join(root, 'public-hub');
    exportHub({ root, out });
    const facts = JSON.parse(fs.readFileSync(path.join(root, 'data', 'facts.json'), 'utf8'));
    const list = Array.isArray(facts) ? facts : facts.facts;
    list.unshift({ id: 'leak', category: 'news', priority: 100, text: `oops ${SECRETS.anthropicApiKey}`, badge: 'News' });
    fs.writeFileSync(path.join(root, 'data', 'facts.json'), JSON.stringify(facts));
    assert.throws(() => exportHub({ root, out }), /private.*export stopped/);
    assert.ok(fs.existsSync(path.join(out, 'index.html')), 'previous export kept');
    assert.ok(!fs.readFileSync(path.join(out, 'index.html'), 'utf8').includes(SECRETS.anthropicApiKey));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('/hub routes: redirect, pages, assets, fonts, 404s', async () => {
  const root = tempRoot();
  const store = new Store({ root });
  const srv = createServer({ store, watch: false, log: { warn() {}, log() {} } });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  try {
    const r0 = await fetch(`${base}/hub`, { redirect: 'manual' });
    assert.equal(r0.status, 301);
    assert.equal(r0.headers.get('location'), '/hub/');
    const home = await fetch(`${base}/hub/`);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /html/);
    assert.match(await home.text(), /10th/);
    for (const p of ['/hub/squad.html', '/hub/players/luis-lima.html', '/hub/table.html', '/hub/records.html', '/hub/log.html', '/hub/assets/hub.css', '/hub/assets/hub.js', '/hub/assets/fonts/oswald-latin-400-normal.woff2']) {
      const r = await fetch(base + p);
      assert.equal(r.status, 200, p);
      await r.arrayBuffer();
    }
    for (const p of ['/hub/players/nobody.html', '/hub/nope.html', '/hub/seasons/1999-00/index.html']) {
      const r = await fetch(base + p);
      assert.equal(r.status, 404, p);
      await r.arrayBuffer();
    }
  } finally {
    await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('vercel: builds the static hub only, and the files it skips are ones the export never reads', () => {
  const v = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.equal(v.framework, null, 'not detected as an Express app (that would publish the control panel)');
  assert.equal(v.buildCommand, 'npm run export-hub');
  assert.equal(v.outputDirectory, 'public-hub');
  const ignored = fs.readFileSync(path.join(ROOT, '.vercelignore'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  assert.ok(ignored.includes('secrets.json'));
  const needed = ['data/', 'src/', 'scripts/', 'public/', 'config.json', 'chants.json', 'package.json', 'package-lock.json'];
  for (const n of needed) assert.ok(!ignored.some((i) => n.startsWith(i)), `${n} is uploaded`);
  // The export's own code never reaches into the skipped folders.
  const src = ['scripts/export-hub.js', 'src/hub/index.js', 'src/hub/model.js', 'src/hub/render.js', 'src/store.js'].map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
  for (const dir of ['videos', 'ocr', 'test', 'docs']) assert.doesNotMatch(src, new RegExp(`require\\([^)]*['/]${dir}/`), `export code requires ${dir}/`);
});
