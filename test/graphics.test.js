'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Rotation, mergeSettings, DEFAULT_SETTINGS } = require('../src/graphics/rotation');
const { Ticker } = require('../src/graphics/ticker');
const { computeLayout, intersects } = require('../src/graphics/layout');
const { buildGraphic, rotationPlayers } = require('../src/graphics/build');

/** Deterministic timers: advance(ms) runs everything due, in order. */
function fakeClock() {
  let now = 0;
  let id = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms) { id += 1; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout(t) { timers.delete(t); },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
  };
}

/** Seeded RNG (mulberry32). */
function rng(seed = 1) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PLAYERS = [{ id: 'a', weight: 10 }, { id: 'b', weight: 5 }, { id: 'c', weight: 1 }, { id: 'd', weight: 1 }];

function makeRotation(opts = {}) {
  const clock = fakeClock();
  const shown = [];
  const r = new Rotation({
    build: opts.build || ((type, o) => ({ key: `${type}:${o.playerId || ''}`, title: type })),
    players: () => opts.players || PLAYERS,
    settings: { showSec: 10, gapSec: 20, ...(opts.settings || {}) },
    rng: rng(opts.seed || 7),
    clock,
  });
  r.on('show', (g) => shown.push(g));
  return { r, clock, shown };
}

test('rotation shows, hides and waits the gap between graphics', () => {
  const { r, clock, shown } = makeRotation();
  const hidden = [];
  r.on('hide', (g) => hidden.push(g));
  r.start();
  clock.advance(5000); // start delay
  assert.equal(shown.length, 1);
  assert.equal(r.state().phase, 'showing');
  clock.advance(10000);
  assert.equal(hidden.length, 1);
  assert.equal(r.state().phase, 'gap');
  clock.advance(19999);
  assert.equal(shown.length, 1, 'still in the gap');
  clock.advance(1);
  assert.equal(shown.length, 2);
});

test('never the same type twice in a row', () => {
  const { r, clock, shown } = makeRotation({ settings: { showSec: 3, gapSec: 0 } });
  r.start();
  clock.advance(5000 + 200 * 3000);
  assert.ok(shown.length > 150);
  for (let i = 1; i < shown.length; i += 1) assert.notEqual(shown[i].type, shown[i - 1].type, `repeat at ${i}`);
  const types = new Set(shown.map((g) => g.type));
  assert.ok(!types.has('fact'), 'fact has weight 0 in the default playlist');
  assert.ok(types.has('player') && types.has('table') && types.has('xi'));
});

test('player cards cycle through every player before repeating, favouring interesting ones', () => {
  const only = { player: 1, team: 1, topScorers: 0, topAssisters: 0, form: 0, xi: 0, table: 0, nextFixture: 0 };
  const { r, clock, shown } = makeRotation({ settings: { showSec: 3, gapSec: 0, playlists: { general: only } } });
  r.start();
  clock.advance(5000 + 400 * 3000);
  const players = shown.filter((g) => g.type === 'player').map((g) => g.playerId);
  assert.ok(players.length >= 40);
  for (let i = 0; i + 4 <= players.length; i += 4) {
    assert.deepEqual([...players.slice(i, i + 4)].sort(), ['a', 'b', 'c', 'd'], `cycle starting at ${i}`);
  }
  // Within each cycle, the high-interest player tends to come first.
  const firsts = [];
  for (let i = 0; i + 4 <= players.length; i += 4) firsts.push(players[i]);
  assert.ok(firsts.filter((p) => p === 'a').length > firsts.length / 2);
});

test('queue now cuts the current graphic short, then rotation resumes', () => {
  const { r, clock, shown } = makeRotation();
  r.start();
  clock.advance(6000);
  assert.equal(shown.length, 1);
  r.queueNow({ type: 'table' });
  clock.advance(1199);
  assert.equal(shown.length, 1, 'short pause while the old card slides out');
  clock.advance(1);
  assert.equal(shown.length, 2);
  assert.equal(shown[1].type, 'table');
  assert.equal(shown[1].queued, true);
  clock.advance(10000 + 20000);
  assert.equal(shown.length, 3, 'back to the normal cycle');
  assert.notEqual(shown[2].type, 'table');
});

test('queue a specific player card', () => {
  const { r, clock, shown } = makeRotation();
  r.start();
  clock.advance(1000);
  r.queueNow({ type: 'player', playerId: 'd' });
  clock.advance(0);
  assert.equal(shown[0].playerId, 'd');
  assert.throws(() => r.queueNow({ type: 'nope' }), /Unknown graphic type/);
});

test('alerts pause rotation and it resumes after', () => {
  const { r, clock, shown } = makeRotation();
  const hidden = [];
  r.on('hide', (g) => hidden.push(g));
  r.start();
  clock.advance(6000);
  r.pauseFor(9000);
  assert.equal(hidden.length, 1, 'current graphic hidden for the alert');
  assert.equal(r.state().phase, 'alert');
  r.queueNow({ type: 'form' });
  clock.advance(9000);
  assert.equal(shown.length, 1, 'nothing during the alert');
  clock.advance(2500);
  assert.equal(shown.length, 2);
  assert.equal(shown[1].type, 'form', 'queued graphic waits for the alert to finish');
});

test('pause stops automatic picks but queued graphics still show', () => {
  const { r, clock, shown } = makeRotation();
  r.start();
  r.update({ paused: true });
  clock.advance(120000);
  assert.equal(shown.length, 0);
  r.queueNow({ type: 'xi' });
  clock.advance(0);
  assert.equal(shown.length, 1);
  clock.advance(120000);
  assert.equal(shown.length, 1);
  r.update({ paused: false });
  clock.advance(20000);
  assert.equal(shown.length, 2);
});

test('types with no data are skipped; no data at all keeps retrying quietly', () => {
  const only = makeRotation({ build: (type) => (type === 'form' ? { key: 'form', title: 'Form' } : null), settings: { showSec: 3, gapSec: 1 } });
  only.r.start();
  only.clock.advance(5000 + 60000);
  assert.ok(only.shown.length > 5);
  assert.ok(only.shown.every((g) => g.type === 'form'), 'the one type with data is allowed to repeat');

  const none = makeRotation({ build: () => null });
  none.r.start();
  none.clock.advance(300000);
  assert.equal(none.shown.length, 0);
  assert.equal(none.r.state().phase, 'gap');
});

test('match mode uses the match playlist', () => {
  const { r, clock, shown } = makeRotation({ settings: { showSec: 3, gapSec: 0, playlists: { match: { player: 0, team: 0, topScorers: 0, topAssisters: 0, form: 0, table: 1, xi: 1 } } } });
  r.update({ mode: 'match' });
  r.start();
  clock.advance(5000 + 30 * 3000);
  assert.ok(shown.every((g) => g.type === 'table' || g.type === 'xi'));
});

test('settings are clamped and merged', () => {
  const s = mergeSettings(DEFAULT_SETTINGS, { showSec: 1, gapSec: -5, mode: 'nope', playlists: { general: { player: 9 } } });
  assert.equal(s.showSec, 3);
  assert.equal(s.gapSec, 0);
  assert.equal(s.mode, 'general');
  assert.equal(s.playlists.general.player, 9);
  assert.equal(s.playlists.general.table, 1, 'other weights kept');
});

// ---- ticker ----

const FACTS = [
  { id: 'n1', category: 'news', priority: 70, text: 'A' },
  { id: 'n2', category: 'news', priority: 60, text: 'B' },
  { id: 'r1', category: 'league-rank', priority: 80, text: 'C' },
  { id: 'm1', category: 'milestone', priority: 40, text: 'D' },
  { id: 's1', category: 'story', priority: 30, text: 'E' },
];

test('ticker shows every fact once per loop, one every tickerSec', () => {
  const clock = fakeClock();
  const seen = [];
  const t = new Ticker({ facts: () => FACTS, tickerSec: 15, rng: rng(3), clock });
  t.on('fact', (f) => seen.push(f.id));
  t.start();
  assert.equal(seen.length, 1);
  clock.advance(15000 * 4);
  assert.equal(seen.length, 5);
  assert.deepEqual([...seen].sort(), ['m1', 'n1', 'n2', 'r1', 's1']);
  for (let i = 1; i < seen.length; i += 1) {
    const cat = (id) => FACTS.find((f) => f.id === id).category;
    assert.ok(!(cat(seen[i]) === 'news' && cat(seen[i - 1]) === 'news'), 'no two news badges in a row');
  }
});

test('ticker: a requested fact shows now and stays up longer; alerts hold it', () => {
  const clock = fakeClock();
  const seen = [];
  let hides = 0;
  const t = new Ticker({ facts: () => FACTS, tickerSec: 10, rng: rng(5), clock });
  t.on('fact', (f) => seen.push(f));
  t.on('hide', () => { hides += 1; });
  t.start();
  clock.advance(3000);
  assert.equal(t.show('m1').id, 'm1');
  assert.equal(seen[seen.length - 1].requested, true);
  clock.advance(14999);
  assert.equal(seen[seen.length - 1].id, 'm1');
  clock.advance(1);
  assert.notEqual(seen[seen.length - 1].id, 'm1');
  const before = seen.length;
  t.hold(9000);
  assert.equal(hides, 1);
  clock.advance(8999);
  assert.equal(seen.length, before);
  clock.advance(1);
  assert.equal(seen.length, before + 1);
  assert.equal(t.show('missing'), null);
});

// ---- layout ----

test('layout: ticker bottom-right, stage above it, all clear of the webcam safe zone', () => {
  const L = computeLayout({});
  assert.deepEqual(L.warnings, []);
  assert.equal(L.ticker.x + L.ticker.w, 1920 - 40);
  assert.equal(L.ticker.y + L.ticker.h, 1080 - 40);
  assert.ok(L.stage.y + L.stage.h <= L.ticker.y, 'stage sits above the ticker');
  assert.equal(L.stage.x + L.stage.w, L.ticker.x + L.ticker.w, 'right edges line up');
  for (const box of [L.ticker, L.stage, L.scoreboard]) for (const z of L.safeZones) assert.ok(!intersects(box, z));
});

test('layout moves a box out of a safe zone and says so', () => {
  const L = computeLayout({ safeZones: [{ name: 'cam', x: 1500, y: 900, w: 420, h: 180 }] });
  assert.ok(!intersects(L.ticker, L.safeZones[0]));
  assert.ok(L.ticker.y + L.ticker.h <= 900);
  assert.ok(L.warnings.some((w) => /ticker moved/.test(w)));
});

// ---- builders ----

test('graphic builders return null without data and payloads with it', () => {
  assert.equal(buildGraphic('table', { snapshot: null }), null);
  assert.equal(buildGraphic('nope', { snapshot: {} }), null);
  const snapshot = {
    meta: { competition: 'Second Division' },
    club: { name: 'F.C. Andorra', pos: 2, pts: 9, played: 3, w: 3, d: 0, l: 0, gf: 6, ga: 1, form: ['W', 'W', 'W'],
      nextFixture: { date: '2032-01-24', opponent: 'Elche', venue: 'A', competition: 'Second Division' } },
    table: [
      { pos: 1, team: 'Elche', played: 3, gd: 6, pts: 9 }, { pos: 2, team: 'F.C. Andorra', played: 3, gd: 5, pts: 9, ours: true },
      { pos: 3, team: 'C.D. Leganés', played: 3, gd: 1, pts: 6 },
    ],
    results: [
      { date: '2031-08-01', opponent: 'Elche', venue: 'H', competition: 'Second Division', score: { us: 2, them: 0 }, outcome: 'W' },
      { date: '2031-08-08', opponent: 'X', venue: 'A', competition: 'Second Division', score: { us: 1, them: 0 }, outcome: 'W' },
      { date: '2031-08-15', opponent: 'Y', venue: 'H', competition: 'Second Division', score: { us: 3, them: 1 }, outcome: 'W' },
    ],
    squad: [
      { id: 'p1', name: 'Ana Pérez', apps: 3, subApps: 0, goals: 3, assists: 1, avgRating: 7.4, position: 'ST (C)' },
      { id: 'p2', name: 'Bo Li', apps: 3, subApps: 0, goals: 2, assists: 2, avgRating: 7.1, position: 'AM (C)' },
      { id: 'p3', name: 'Cy Ode', apps: 0, subApps: 0, goals: 0, assists: 0, position: 'GK' },
    ],
  };
  const ctx = { snapshot, facts: [{ id: 'f1', text: 'Hi', badge: 'NEWS', category: 'news' }], config: { club: { nickname: 'Andorra' } } };
  const t = buildGraphic('table', ctx);
  assert.equal(t.rows.find((r) => r.ours).team, 'Andorra');
  assert.equal(t.rows.find((r) => r.pos === 3).team, 'Leganés', 'club prefixes trimmed');
  assert.equal(t.rows[0].zone, 'promotion');
  assert.equal(buildGraphic('nextFixture', ctx).lastMeeting.us, 2);
  assert.equal(buildGraphic('nextFixture', ctx).home, 'Elche');
  assert.equal(buildGraphic('topScorers', ctx).rows[0].name, 'Ana Pérez');
  assert.equal(buildGraphic('form', ctx).summary, '9 points from the last 3');
  assert.equal(buildGraphic('xi', ctx), null, 'no tactics, no XI');
  assert.equal(buildGraphic('player', ctx, { playerId: 'p1' }).stats[1].value, 3);
  assert.equal(buildGraphic('player', ctx, { playerId: 'zzz' }), null);
  assert.equal(buildGraphic('fact', ctx).fact.text, 'Hi');
  assert.deepEqual(rotationPlayers(snapshot, () => 5).map((p) => p.id), ['p1', 'p2'], 'players without games left out');
});
