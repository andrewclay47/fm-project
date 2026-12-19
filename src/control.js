'use strict';
// API routes for the /control phone page: match flow and goal log, predicted XI, panel settings,
// data review and fixes. Mounted on the /api router by server.js.

const express = require('express');
const { PERIODS } = require('./match/state');
const { xiFromTactics, validateXi, changeFormation, normaliseXi, PRESETS } = require('./xi');
const { SLOTS } = require('./lib/formations');
const { applyEdit, checkEdit, describeEdit, EditError } = require('./edit');
const { generateFacts } = require('./facts');
const { makeShortNames } = require('./facts/util');
const { loadHistory } = require('./lib/history');

const EDIT_LOG_MAX = 200;

/** Regenerate facts.json from the current snapshot, keeping Claude's flavour lines. */
function regenerateFacts(store) {
  const facts = generateFacts(store.snapshot, loadHistory(store.path('history')), { config: store.config });
  const flavour = (store.factsDoc.facts || []).filter((f) => f.source === 'claude-flavour');
  store.writeData('facts', {
    generatedAt: new Date().toISOString(),
    inGameDate: store.snapshot?.meta?.inGameDate || null,
    facts: [...facts, ...flavour],
  });
  return facts.length;
}

/**
 * @param {object} d
 * @param {import('./store').Store} d.store
 * @param {object} d.ticker
 * @param {(type:string, payload:object)=>void} d.broadcast
 * @param {ReturnType<import('./match/ops').createMatchOps>} d.matchOps
 */
function controlRoutes({ store, ticker, broadcast, matchOps }) {
  const r = express.Router();
  const bad = (res, msg, code = 400, extra = {}) => res.status(code).json({ error: msg, ...extra });
  const wrap = (fn) => (req, res) => {
    try { return fn(req, res); } catch (e) {
      if (e instanceof EditError) return bad(res, e.message, 422, { problems: e.problems });
      return bad(res, e.message);
    }
  };

  // ---- helpers ----
  const squad = () => store.snapshot?.squad || [];
  const ops = matchOps;
  const run = (fn) => wrap((req, res) => {
    try { return fn(req, res); } catch (e) {
      if (e.status) return bad(res, e.message, e.status);
      throw e;
    }
  });

  // ---- squad list for pickers: XI first, then subs, then everyone else ----
  r.get('/squad', (req, res) => {
    const xi = store.xi?.xi?.length ? store.xi : xiFromTactics(store.snapshot) || { xi: [], subs: [] };
    const numbers = new Map((store.snapshot?.tactics?.xi || []).map((x) => [x.playerId, x.number]));
    const inXi = new Map(xi.xi.map((x, i) => [x.playerId, i]));
    const onBench = new Map((xi.subs || []).map((x, i) => [x.playerId, i]));
    const short = makeShortNames(squad());
    const rank = (p) => (inXi.has(p.id) ? inXi.get(p.id) : onBench.has(p.id) ? 100 + onBench.get(p.id) : 1000);
    const players = squad().map((p) => ({
      id: p.id, name: p.name, short: short(p.name), position: p.position || p.bestPosition || null,
      number: p.shirt ?? numbers.get(p.id) ?? null, age: p.age ?? null,
      apps: p.apps ?? null, subApps: p.subApps ?? null, goals: p.goals ?? null, assists: p.assists ?? null,
      group: inXi.has(p.id) ? 'xi' : onBench.has(p.id) ? 'bench' : 'squad',
    })).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    res.json({ players });
  });

  // ---- match ----
  r.get('/match/fixtures', (req, res) => res.json({
    fixtures: (store.snapshot?.fixtures || []).slice(0, 12),
    inGameDate: store.snapshot?.meta?.inGameDate || null,
  }));
  r.get('/match/current', (req, res) => res.json(ops.payload()));
  r.get('/match/log', (req, res) => res.json({ matches: ops.readLog().matches.slice(-20).reverse() }));

  r.post('/match/start', run((req, res) => { ops.start(req.body || {}); res.json(ops.payload()); }));

  r.post('/match/goal', run((req, res) => {
    const b = req.body || {};
    const { event, alert: shown } = ops.goal({ ...b, source: 'panel' }, { celebrate: b.celebrate !== false });
    res.json({ ...ops.payload(), event, alert: shown });
  }));

  // Name the scorer of a goal (the "who scored?" prompt after OCR spots a goal).
  r.post('/match/event/:id', run((req, res) => {
    const b = req.body || {};
    const { event, alert: shown } = ops.nameGoal(req.params.id, b, { celebrate: b.celebrate !== false });
    res.json({ ...ops.payload(), event, alert: shown });
  }));

  r.delete('/match/event/:id', run((req, res) => { ops.removeGoal(req.params.id); res.json(ops.payload()); }));
  r.post('/match/score', run((req, res) => { ops.setScore(req.body || {}); res.json(ops.payload()); }));

  r.post('/match/period', run((req, res) => {
    const period = req.body?.period;
    if (!PERIODS.includes(period) || period === 'FT') return bad(res, `period must be one of ${PERIODS.filter((p) => p !== 'FT').join(', ')} (use full time for FT)`);
    ops.period(period);
    return res.json(ops.payload());
  }));

  r.post('/match/end', run((req, res) => { ops.end(); res.json(ops.payload()); }));
  r.post('/match/clear', run((req, res) => { ops.clear(); res.json(ops.payload()); }));

  // ---- panel settings (ticker interval, flavour lines) ----
  r.get('/settings', (req, res) => res.json(store.settings()));
  r.post('/settings', (req, res) => {
    const s = store.saveSettings(req.body || {});
    ticker.setInterval(s.tickerSec);
    ticker.refresh();
    broadcast('settings', { settings: s });
    res.json(s);
  });

  // ---- predicted XI ----
  const xiNow = () => (store.xi?.xi?.length ? store.xi : xiFromTactics(store.snapshot));
  r.get('/xi', (req, res) => {
    const xi = xiNow();
    res.json({ xi, problems: xi ? validateXi(xi, squad()) : ['No XI yet'], presets: PRESETS, slots: SLOTS, hasVideoXi: !!xiFromTactics(store.snapshot) });
  });
  r.post('/xi/formation', wrap((req, res) => {
    const base = req.body?.xi ? normaliseXi(req.body.xi, squad()) : xiNow();
    const xi = changeFormation(base || { xi: [], subs: [] }, req.body?.formation);
    res.json({ xi, problems: validateXi(xi, squad()) });
  }));
  r.post('/xi', wrap((req, res) => {
    const xi = normaliseXi(req.body || {}, squad());
    const problems = validateXi(xi, squad());
    if (problems.length) return bad(res, problems[0], 422, { problems });
    store.writeData('xi', xi);
    broadcast('data', { changed: ['xi'] });
    res.json({ ok: true, xi, problems: [] });
  }));
  r.post('/xi/reset', wrap((req, res) => {
    const xi = xiFromTactics(store.snapshot);
    if (!xi) return bad(res, 'The last video had no tactics screen to reset to', 404);
    store.writeData('xi', xi);
    broadcast('data', { changed: ['xi'] });
    res.json({ ok: true, xi, problems: validateXi(xi, squad()) });
  }));

  // ---- review and fixes ----
  r.get('/review', (req, res) => {
    const flags = store.readDataFile('flags.json', []) || [];
    const groups = { error: [], warn: [], info: [] };
    let trace = 0;
    for (const f of flags) {
      if (f.severity === 'trace') trace++;
      else (groups[f.severity] || groups.info).push(f);
    }
    res.json({
      changes: store.readText('changes.md'),
      flags: groups,
      traceCount: trace,
      edits: (store.readState('edits', []) || []).slice(-50).reverse(),
      canRevert: !!store.readState('stream-data.prev', null),
      meta: store.snapshot?.meta || null,
    });
  });

  const saveSnapshot = (before, after, entry) => {
    store.saveState('stream-data.prev', before);
    store.writeData('snapshot', after);
    const edits = store.readState('edits', []) || [];
    edits.push({ at: new Date().toISOString(), ...entry });
    store.saveState('edits', edits.slice(-EDIT_LOG_MAX));
    let factCount = null;
    try { factCount = regenerateFacts(store); } catch (e) { /* facts are a bonus; the edit still stands */ }
    ticker.refresh();
    broadcast('data', { changed: ['snapshot', 'facts'] });
    return factCount;
  };

  r.post('/data/edit', wrap((req, res) => {
    const edit = req.body || {};
    const before = store.snapshot;
    const after = applyEdit(before, edit);
    const problems = checkEdit(before, after);
    if (problems.length) return bad(res, 'That change fails the data checks', 422, { problems });
    const summary = describeEdit(edit, before, after);
    const facts = saveSnapshot(before, after, { section: edit.section, key: edit.key ?? null, summary });
    res.json({ ok: true, summary, facts });
  }));

  r.post('/data/revert', wrap((req, res) => {
    const prev = store.readState('stream-data.prev', null);
    if (!prev) return bad(res, 'Nothing to revert', 404);
    const before = store.snapshot;
    store.writeData('snapshot', prev);
    store.saveState('stream-data.prev', null);
    const edits = store.readState('edits', []) || [];
    edits.push({ at: new Date().toISOString(), section: 'revert', key: null, summary: 'Reverted the last edit' });
    store.saveState('edits', edits.slice(-EDIT_LOG_MAX));
    try { regenerateFacts(store); } catch (e) { /* keep going */ }
    ticker.refresh();
    broadcast('data', { changed: ['snapshot', 'facts'] });
    res.json({ ok: true, reverted: !!before });
  }));

  return r;
}

module.exports = { controlRoutes, regenerateFacts };
