'use strict';
// API routes for the /control phone page: match flow and goal log, predicted XI, panel settings,
// data review and fixes. Mounted on the /api router by server.js.

const express = require('express');
const log = require('./match/log');
const { EMPTY, PERIODS } = require('./match/state');
const { xiFromTactics, validateXi, changeFormation, normaliseXi, PRESETS } = require('./xi');
const { SLOTS } = require('./lib/formations');
const { applyEdit, checkEdit, describeEdit, EditError } = require('./edit');
const { generateFacts } = require('./facts');
const { makeShortNames } = require('./facts/util');
const { loadHistory } = require('./lib/history');

const MATCH_LOG = 'match-log.json';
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
 * @param {object} d.rotation
 * @param {object} d.ticker
 * @param {(payload:object)=>object} d.alert
 * @param {(type:string, payload:object)=>void} d.broadcast
 * @param {()=>object} d.getMatch   current scoreboard state
 * @param {(patch:object, opts?:{reset?:boolean})=>object} d.setMatch
 */
function controlRoutes({ store, rotation, ticker, alert, broadcast, getMatch, setMatch }) {
  const r = express.Router();
  const bad = (res, msg, code = 400, extra = {}) => res.status(code).json({ error: msg, ...extra });
  const wrap = (fn) => (req, res) => {
    try { return fn(req, res); } catch (e) {
      if (e instanceof EditError) return bad(res, e.message, 422, { problems: e.problems });
      return bad(res, e.message);
    }
  };

  // ---- helpers ----
  const readLog = () => store.readDataFile(MATCH_LOG, log.EMPTY_LOG) || log.EMPTY_LOG;
  const writeLog = (l) => store.writeDataFile(MATCH_LOG, l);
  const squad = () => store.snapshot?.squad || [];
  const player = (id) => squad().find((p) => p.id === id) || null;
  const clubShort = () => store.config.club?.nickname || store.snapshot?.club?.nickname || store.config.club?.name || 'Andorra';
  const current = () => {
    const m = getMatch();
    return m.matchId ? log.getMatch(readLog(), m.matchId) : null;
  };
  const requireMatch = () => {
    const m = getMatch();
    if (!m.matchId) throw new Error('No match in progress: kick off first');
    return m.matchId;
  };
  const toBoard = (entry, extra = {}) => setMatch({ ...log.boardScore(entry), ...extra });
  const scoreFor = (entry) => {
    const b = log.boardScore(entry);
    const us = clubShort();
    return {
      home: b.homeScore, away: b.awayScore,
      homeName: entry.venue === 'A' ? entry.opponent : us,
      awayName: entry.venue === 'A' ? us : entry.opponent,
    };
  };
  const matchPayload = () => ({ match: getMatch(), entry: current() });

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
  r.get('/match/current', (req, res) => res.json(matchPayload()));
  r.get('/match/log', (req, res) => res.json({ matches: readLog().matches.slice(-20).reverse() }));

  r.post('/match/start', wrap((req, res) => {
    const b = req.body || {};
    const m = getMatch();
    const existing = current();
    if (m.active && existing && !existing.endedAt) return bad(res, 'A match is already in progress: end or clear it first', 409);
    let fixture;
    if (Number.isInteger(b.fixtureIndex)) {
      fixture = (store.snapshot?.fixtures || [])[b.fixtureIndex];
      if (!fixture) return bad(res, 'That fixture is not in the list', 404);
    } else {
      if (!b.opponent || !String(b.opponent).trim()) return bad(res, 'Pick a fixture or type an opponent');
      fixture = {
        date: b.date || store.snapshot?.meta?.inGameDate || null,
        opponent: String(b.opponent).trim(),
        venue: b.venue === 'A' ? 'A' : 'H',
        competition: b.competition || null,
      };
    }
    const reopened = !!log.getMatch(readLog(), fixture.matchId || log.matchIdFor(fixture));
    const { log: next, match: entry } = log.startMatch(readLog(), fixture);
    writeLog(next);
    // Re-opening a match (after a mistaken full time) carries on in the second half.
    toBoard(entry, {
      active: true, matchId: entry.matchId, opponent: entry.opponent, venue: entry.venue,
      competition: entry.competition, period: reopened ? '2H' : '1H', clock: null,
    });
    res.json(matchPayload());
  }));

  r.post('/match/goal', wrap((req, res) => {
    const b = req.body || {};
    const id = requireMatch();
    const side = b.side === 'them' ? 'them' : 'us';
    const scorer = side === 'us' && b.playerId ? player(b.playerId) : null;
    if (b.playerId && side === 'us' && !scorer) return bad(res, 'That player is not in the squad', 404);
    const assister = side === 'us' && b.assistId ? player(b.assistId) : null;
    if (b.assistId && side === 'us' && !assister) return bad(res, 'The assister is not in the squad', 404);
    const goal = {
      side,
      scorerId: scorer?.id || null,
      scorer: scorer?.name || (b.scorer ? String(b.scorer) : null),
      assisterId: assister?.id || null,
      assister: assister?.name || null,
      ownGoal: !!b.ownGoal,
      minute: b.minute,
    };
    const { log: next, match: entry, event } = log.addGoal(readLog(), id, goal);
    writeLog(next);
    toBoard(entry);
    let shown = null;
    if (b.celebrate !== false) {
      const who = event.ownGoal ? (event.scorer ? `${event.scorer} (OG)` : 'Own goal') : event.scorer;
      shown = side === 'us'
        ? alert({ kind: 'goal', side: 'us', scorer: who, assister: event.assister, minute: event.minute, score: scoreFor(entry) })
        : alert({ kind: 'goal', side: 'them', team: entry.opponent, scorer: who, minute: event.minute, score: scoreFor(entry) });
    }
    res.json({ ...matchPayload(), event, alert: shown });
  }));

  r.delete('/match/event/:id', wrap((req, res) => {
    const { log: next, match: entry } = log.removeEvent(readLog(), requireMatch(), req.params.id);
    writeLog(next);
    toBoard(entry);
    res.json(matchPayload());
  }));

  r.post('/match/score', wrap((req, res) => {
    const { log: next, match: entry } = log.setScore(readLog(), requireMatch(), req.body || {});
    writeLog(next);
    toBoard(entry);
    res.json(matchPayload());
  }));

  r.post('/match/period', wrap((req, res) => {
    const period = req.body?.period;
    if (!PERIODS.includes(period) || period === 'FT') return bad(res, `period must be one of ${PERIODS.filter((p) => p !== 'FT').join(', ')} (use full time for FT)`);
    requireMatch();
    setMatch({ period });
    res.json(matchPayload());
  }));

  r.post('/match/end', wrap((req, res) => {
    const { log: next, match: entry } = log.endMatch(readLog(), requireMatch());
    writeLog(next);
    toBoard(entry, { period: 'FT', clock: null });
    // Stage 5b hooks in here: apply the result to the league table (provisional).
    res.json(matchPayload());
  }));

  r.post('/match/clear', wrap((req, res) => {
    setMatch({ ...EMPTY }, { reset: true });
    res.json(matchPayload());
  }));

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
