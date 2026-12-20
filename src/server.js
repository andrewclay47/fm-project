'use strict';
// Local server: serves the overlays, the control panel and the save hub, a small JSON API, and a
// websocket that pushes graphics, ticker facts, alerts and match state to every connected page.
// No auth: it's meant for your PC and phone on your home network only.

const http = require('http');
const path = require('path');
const express = require('express');
const { WebSocketServer } = require('ws');
const { ROOT } = require('./lib/config');
const { Store } = require('./store');
const { Rotation, TYPES } = require('./graphics/rotation');
const { Ticker } = require('./graphics/ticker');
const { buildGraphic, rotationPlayers } = require('./graphics/build');
const { computeLayout } = require('./graphics/layout');
const { interest } = require('./insights');
const match = require('./match/state');
const { controlRoutes } = require('./control');
const { createMatchOps } = require('./match/ops');
const { createOcr } = require('./ocr/service');
const { createSnapshotSaver } = require('./snapshotSaver');
const { createTableOps } = require('./table/ops');
const { createTableScan } = require('./table/scan');
const { createChants } = require('./chants');
const { createTwitch } = require('./twitch');
const { mountHub } = require('./hub');

const ALERT_MS = { goal: 9000, chant: 6000, info: 5000 };

/** Colours, layout and other non-secret settings the overlay pages need. */
function publicConfig(config) {
  return {
    club: { name: config.club?.name, nickname: config.club?.nickname, colours: config.club?.colours || {} },
    layout: computeLayout(config.layout),
    tickerSec: config.facts?.tickerSec ?? 15,
  };
}

function createServer({ store = new Store(), rng, clock, watch = true, log = console, claude, twitch: twitchOpts = {} } = {}) {
  const app = express();
  // Frames and calibration images from the OCR worker / calibration page are bigger than the rest.
  app.use(['/api/ocr/frame', '/api/ocr/calibration', '/api/table/scan'], express.json({ limit: '25mb' }));
  app.use(express.json({ limit: '1mb' }));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  const ctx = () => ({ snapshot: store.snapshot, facts: store.facts(), xi: store.xi, config: store.config });
  const rotation = new Rotation({
    build: (type, opts) => buildGraphic(type, ctx(), opts),
    players: () => rotationPlayers(store.snapshot, interest),
    settings: { ...(store.config.graphics || {}), ...(store.readState('rotation', {}) || {}) },
    ...(rng ? { rng } : {}),
    ...(clock ? { clock } : {}),
  });
  const ticker = new Ticker({ facts: () => store.facts(), tickerSec: store.settings().tickerSec, ...(rng ? { rng } : {}), ...(clock ? { clock } : {}) });
  let matchState = match.sanitise(store.readState('match', {}) || {}, match.EMPTY);

  // ---- websocket fan-out ----
  const send = (ws, type, payload) => { if (ws.readyState === 1) ws.send(JSON.stringify({ type, ...payload })); };
  const broadcast = (type, payload = {}) => { for (const ws of wss.clients) send(ws, type, payload); };

  wss.on('connection', (ws) => {
    send(ws, 'hello', {
      config: publicConfig(store.config),
      graphic: rotation.current,
      fact: ticker.current,
      match: matchState,
      rotation: rotation.state(),
      settings: store.settings(),
    });
    ws.on('error', () => {});
  });

  rotation.on('show', (graphic) => broadcast('graphic', { action: 'show', graphic }));
  rotation.on('hide', (graphic) => broadcast('graphic', { action: 'hide', graphic }));
  rotation.on('update', (graphic) => broadcast('graphic', { action: 'update', graphic }));
  rotation.on('state', (state) => broadcast('rotation', { state }));
  ticker.on('fact', (fact) => broadcast('ticker', { action: 'show', fact }));
  ticker.on('hide', () => broadcast('ticker', { action: 'hide' }));

  store.on('change', (changed) => {
    if (changed.includes('facts') || changed.includes('config') || changed.includes('settings')) ticker.refresh();
    if (changed.includes('config') || changed.includes('settings')) ticker.setInterval(store.settings().tickerSec);
    if (changed.includes('config')) broadcast('config', { config: publicConfig(store.config) });
    if (changed.includes('config')) ocr.applyConfig();
    if (changed.includes('config')) twitch.applyConfig();
    broadcast('data', { changed });
  });
  store.on('error', (e) => log.warn(`[data] ${e.message} (kept the last good copy)`));

  // ---- alerts ----
  function alert(payload) {
    const kind = ALERT_MS[payload.kind] ? payload.kind : 'info';
    const ms = Math.max(2000, Math.min(30000, Number(payload.durationMs) || ALERT_MS[kind]));
    // Banners (chant/info) sit top centre, so a poll held on the stage stays up under them.
    if (!(rotation.held && kind !== 'goal')) rotation.pauseFor(ms, { banner: kind !== 'goal' });
    ticker.hold(ms);
    const a = { ...payload, kind, durationMs: ms, id: `${kind}-${Date.now()}` };
    broadcast('alert', { alert: a });
    return a;
  }

  // ---- API ----
  const api = express.Router();
  const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

  api.get('/state', (req, res) => res.json({
    config: publicConfig(store.config),
    meta: store.snapshot?.meta || null,
    club: store.snapshot?.club || null,
    rotation: rotation.state(),
    ticker: ticker.state(),
    match: matchState,
    settings: store.settings(),
  }));
  api.get('/data', (req, res) => (store.snapshot ? res.json(store.snapshot) : bad(res, 'No data yet: run /update-from-video', 404)));
  api.get('/facts', (req, res) => res.json({ facts: store.facts() }));
  api.get('/layout', (req, res) => res.json(computeLayout(store.config.layout)));
  api.get('/graphics/types', (req, res) => res.json({ types: TYPES }));
  api.get('/graphics/preview/:type', (req, res) => {
    const g = buildGraphic(req.params.type, ctx(), req.query);
    return g ? res.json(g) : bad(res, 'Nothing to show for that graphic yet', 404);
  });

  api.post('/graphics/queue', (req, res) => {
    try {
      const g = rotation.queueNow(req.body || {});
      return g ? res.json({ ok: true, graphic: g }) : bad(res, 'Nothing to show for that graphic yet', 404);
    } catch (e) { return bad(res, e.message); }
  });
  api.post('/graphics/hide', (req, res) => { rotation.hideNow(); res.json({ ok: true }); });

  api.get('/rotation', (req, res) => res.json(rotation.state()));
  api.post('/rotation', (req, res) => {
    const allowed = ['mode', 'paused', 'showSec', 'gapSec', 'playlists'];
    const patch = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)));
    const settings = rotation.update(patch);
    store.saveState('rotation', settings);
    res.json(rotation.state());
  });

  api.post('/ticker/show', (req, res) => {
    const f = ticker.show(req.body?.factId);
    return f ? res.json({ ok: true, fact: f }) : bad(res, 'Unknown fact', 404);
  });
  api.post('/ticker', (req, res) => {
    if ('paused' in (req.body || {})) ticker.setPaused(req.body.paused);
    res.json(ticker.state());
  });

  api.post('/alert', (req, res) => {
    const body = req.body || {};
    if (!['goal', 'chant', 'info'].includes(body.kind)) return bad(res, 'kind must be goal, chant or info');
    return res.json({ ok: true, alert: alert(body) });
  });

  // Scoreboard state. The control panel's match routes (src/control.js) and, later, OCR drive it.
  function setMatch(patch, { reset = false } = {}) {
    matchState = match.sanitise(patch, reset ? match.EMPTY : matchState);
    store.saveState('match', matchState);
    rotation.update({ mode: matchState.active ? 'match' : 'general' });
    broadcast('match', { match: matchState });
    return matchState;
  }

  api.get('/match', (req, res) => res.json(matchState));
  api.post('/match', (req, res) => res.json(setMatch(req.body || {})));

  const saveSnapshot = createSnapshotSaver({ store, ticker, broadcast });
  const tableOps = createTableOps({ store, saveSnapshot, queueGraphic: (req) => rotation.queueNow(req), broadcast });
  const chants = createChants({ store, ...(rng ? { rng } : {}) });
  const matchOps = createMatchOps({ store, getMatch: () => matchState, setMatch, alert, broadcast, log, chants, onFullTime: (entry) => tableOps.fullTime(entry) });
  api.use(controlRoutes({ store, ticker, broadcast, matchOps }));
  const ocr = createOcr({ store, getMatch: () => matchState, matchOps, broadcast, log, ...(clock ? { clock } : {}) });
  api.use(ocr.routes);
  const tableScan = createTableScan({ store, ocr, tableOps, broadcast, log, ...(claude !== undefined ? { claude } : {}) });
  api.use(tableScan.routes);
  const twitch = createTwitch({ store, rotation, alert, matchOps, getMatch: () => matchState, chants, broadcast, log, ...twitchOpts });
  api.use(twitch.routes);

  app.use('/api', api);

  // ---- pages ----
  app.use('/fonts', express.static(path.join(ROOT, 'node_modules', '@fontsource', 'oswald', 'files'), { maxAge: '7d' }));
  mountHub(app, { store, log: (m) => log.warn(`[hub] ${m}`) });
  app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'] }));
  app.get('/', (req, res) => res.redirect('/overlay/'));

  if (watch) store.watch();

  return {
    app, server, wss, store, rotation, ticker, alert, setMatch, getMatch: () => matchState, matchOps, ocr, tableOps, tableScan, twitch, chants,
    start() {
      try { if (tableOps.seed()) log.log?.('[table] started data/history/table-log.json from the current table'); } catch (e) { log.warn(`[table] ${e.message}`); }
      rotation.start(); ticker.start();
      try { twitch.start(); } catch (e) { log.warn(`[twitch] ${e.message}`); }
    },
    async close() {
      rotation.stop();
      matchOps.stop();
      tableScan.stop();
      twitch.stop();
      ticker.stop();
      for (const ws of wss.clients) ws.terminate();
      await new Promise((r) => wss.close(r));
      await new Promise((r) => server.close(r));
      await store.close();
    },
  };
}

module.exports = { createServer, publicConfig };
