'use strict';
// Match operations shared by the control panel routes and the OCR reader: start, goals, undo,
// periods, full time. Keeps the match log (data/match-log.json) and the scoreboard state in step,
// and plays the goal alerts.
//
// Goals spotted by OCR arrive without a scorer. The phone gets a "who scored?" prompt; the
// celebration plays once you pick (or straight away with config.match.autoCelebrate, or after
// config.match.promptSec seconds if nobody answers, so a goal is never left uncelebrated).

const log = require('./log');
const { ord } = require('../facts/util');
const { EMPTY } = require('./state');

const MATCH_LOG = 'match-log.json';

function createMatchOps({ store, getMatch, setMatch, alert, broadcast, onFullTime = null, chants = null, log: logger = console, timers = { setTimeout, clearTimeout } }) {
  const readLog = () => store.readDataFile(MATCH_LOG, log.EMPTY_LOG) || log.EMPTY_LOG;
  const writeLog = (l) => store.writeDataFile(MATCH_LOG, l);
  const squad = () => store.snapshot?.squad || [];
  const player = (id) => squad().find((p) => p.id === id) || null;
  const clubShort = () => store.config.club?.nickname || store.snapshot?.club?.nickname || store.config.club?.name || 'Andorra';
  const pendingTimers = new Map(); // eventId → timer for the fallback celebration
  const celebrated = new Map(); // eventId → { alertId, until }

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
    return { home: b.homeScore, away: b.awayScore, homeName: entry.venue === 'A' ? entry.opponent : us, awayName: entry.venue === 'A' ? us : entry.opponent };
  };
  const payload = () => ({ match: getMatch(), entry: current(), fullTime: lastFullTime });
  let lastFullTime = null;

  // Full time updates the table/results (Stage 5b). Changes to an ended match re-apply it.
  function fullTime(entry) {
    if (!onFullTime || !entry?.endedAt) return null;
    try {
      lastFullTime = { matchId: entry.matchId, ...onFullTime(entry) };
    } catch (e) {
      lastFullTime = { matchId: entry.matchId, applied: false, error: e.message };
      logger.warn?.(`[table] full time update failed: ${e.message}`);
    }
    return lastFullTime;
  }

  /** Season goals for a player: the snapshot's count plus goals logged on stream since it was taken. */
  function seasonGoals(playerId) {
    const p = player(playerId);
    if (!p || p.goals == null) return null;
    const since = store.snapshot?.meta?.inGameDate || null;
    let extra = 0;
    for (const m of readLog().matches || []) {
      if (since && !(m.date && m.date > since)) continue;
      for (const e of m.events || []) if (e.side === 'us' && !e.ownGoal && e.scorerId === playerId) extra += 1;
    }
    return p.goals + extra;
  }

  function celebrate(entry, event, { replace = false } = {}) {
    const who = event.ownGoal ? (event.scorer ? `${event.scorer} (OG)` : 'Own goal') : event.scorer;
    const prev = celebrated.get(event.id);
    const named = event.side === 'us' && !event.ownGoal && event.scorerId;
    const goals = named ? seasonGoals(event.scorerId) : null;
    const base = event.side === 'us'
      ? {
        kind: 'goal', side: 'us', scorer: who, assister: event.assister, minute: event.minute, score: scoreFor(entry),
        tally: goals ? `${ord(goals)} goal of the season` : null,
        chant: named && chants ? chants.chantFor(event.scorerId) : null,
      }
      : { kind: 'goal', side: 'them', team: entry.opponent, scorer: who, minute: event.minute, score: scoreFor(entry) };
    // Names picked while the generic celebration is still on screen: update it in place.
    const a = alert(replace && prev && prev.until > Date.now() ? { ...base, replaces: prev.alertId, durationMs: Math.max(3000, prev.until - Date.now() + 2500) } : base);
    celebrated.set(event.id, { alertId: a.id, until: Date.now() + a.durationMs });
    return a;
  }

  function clearPending(eventId) {
    const t = pendingTimers.get(eventId);
    if (t) timers.clearTimeout(t);
    pendingTimers.delete(eventId);
  }

  return {
    readLog, current, payload, scoreFor,

    start(body = {}) {
      const m = getMatch();
      const existing = current();
      if (m.active && existing && !existing.endedAt) {
        const e = new Error('A match is already in progress: end or clear it first');
        e.status = 409;
        throw e;
      }
      let fixture;
      if (Number.isInteger(body.fixtureIndex)) {
        fixture = (store.snapshot?.fixtures || [])[body.fixtureIndex];
        if (!fixture) { const e = new Error('That fixture is not in the list'); e.status = 404; throw e; }
      } else {
        if (!body.opponent || !String(body.opponent).trim()) throw new Error('Pick a fixture or type an opponent');
        fixture = { date: body.date || store.snapshot?.meta?.inGameDate || null, opponent: String(body.opponent).trim(), venue: body.venue === 'A' ? 'A' : 'H', competition: body.competition || null };
      }
      const reopened = !!log.getMatch(readLog(), fixture.matchId || log.matchIdFor(fixture));
      const { log: next, match: entry } = log.startMatch(readLog(), fixture);
      writeLog(next);
      // Re-opening a match (after a mistaken full time) carries on in the second half.
      toBoard(entry, { active: true, matchId: entry.matchId, opponent: entry.opponent, venue: entry.venue, competition: entry.competition, period: reopened ? '2H' : '1H', clock: null });
      return entry;
    },

    /** goal: { side, playerId?, assistId?, scorer?, ownGoal?, minute?, source? }; celebrate defaults to true */
    goal(body = {}, { celebrate: doCelebrate = true } = {}) {
      const id = requireMatch();
      const side = body.side === 'them' ? 'them' : 'us';
      const scorer = side === 'us' && body.playerId ? player(body.playerId) : null;
      if (body.playerId && side === 'us' && !scorer) { const e = new Error('That player is not in the squad'); e.status = 404; throw e; }
      const assister = side === 'us' && body.assistId ? player(body.assistId) : null;
      if (body.assistId && side === 'us' && !assister) { const e = new Error('The assister is not in the squad'); e.status = 404; throw e; }
      const fromOcr = body.source === 'ocr';
      const pending = fromOcr && side === 'us';
      const { log: next, match: entry, event } = log.addGoal(readLog(), id, {
        side, scorerId: scorer?.id || null, scorer: scorer?.name || (body.scorer ? String(body.scorer) : null),
        assisterId: assister?.id || null, assister: assister?.name || null, ownGoal: !!body.ownGoal, minute: body.minute,
        source: body.source, pending,
      });
      writeLog(next);
      toBoard(entry);
      let shown = null;
      if (pending) {
        broadcast('goalPrompt', { event, entry: { opponent: entry.opponent, venue: entry.venue } });
        const auto = !!store.config.match?.autoCelebrate;
        if (auto) shown = celebrate(entry, event);
        else {
          const sec = Math.max(3, Number(store.config.match?.promptSec) || 15);
          pendingTimers.set(event.id, timers.setTimeout(() => {
            pendingTimers.delete(event.id);
            const e = current();
            const ev = e && e.events.find((x) => x.id === event.id);
            if (ev && ev.pending) celebrate(e, ev);
          }, sec * 1000));
        }
      } else if (doCelebrate) shown = celebrate(entry, event);
      return { entry, event, alert: shown };
    },

    /** Fill in the scorer of a goal (OCR prompt) and celebrate if it hasn't been yet. */
    nameGoal(eventId, body = {}, { celebrate: doCelebrate = true } = {}) {
      const id = requireMatch();
      const scorer = body.playerId ? player(body.playerId) : null;
      if (body.playerId && !scorer) { const e = new Error('That player is not in the squad'); e.status = 404; throw e; }
      const assister = body.assistId ? player(body.assistId) : null;
      const patch = { pending: false };
      if (scorer || 'playerId' in body) { patch.scorerId = scorer?.id || null; patch.scorer = scorer?.name || null; }
      if (assister || 'assistId' in body) { patch.assisterId = assister?.id || null; patch.assister = assister?.name || null; }
      if ('ownGoal' in body) patch.ownGoal = !!body.ownGoal;
      if ('minute' in body) patch.minute = body.minute;
      const { log: next, match: entry, event } = log.updateEvent(readLog(), id, eventId, patch);
      writeLog(next);
      clearPending(eventId);
      broadcast('goalPrompt', { event, resolved: true });
      if (entry.endedAt) fullTime(entry);
      let shown = null;
      if (doCelebrate && !entry.endedAt) shown = celebrate(entry, event, { replace: celebrated.has(eventId) });
      return { entry, event, alert: shown };
    },

    removeGoal(eventId) {
      const { log: next, match: entry } = log.removeEvent(readLog(), requireMatch(), eventId);
      writeLog(next);
      clearPending(eventId);
      broadcast('goalPrompt', { event: { id: eventId }, resolved: true });
      toBoard(entry);
      fullTime(entry);
      return entry;
    },

    setScore(body) {
      const { log: next, match: entry } = log.setScore(readLog(), requireMatch(), body || {});
      writeLog(next);
      toBoard(entry);
      fullTime(entry);
      return entry;
    },

    period(period) {
      requireMatch();
      setMatch({ period });
    },

    clock(display) {
      requireMatch();
      setMatch({ clock: display });
    },

    end() {
      const { log: next, match: entry } = log.endMatch(readLog(), requireMatch());
      writeLog(next);
      for (const id of [...pendingTimers.keys()]) clearPending(id);
      toBoard(entry, { period: 'FT', clock: null });
      fullTime(entry);
      return entry;
    },

    clear() {
      lastFullTime = null;
      for (const id of [...pendingTimers.keys()]) clearPending(id);
      setMatch({ ...EMPTY }, { reset: true });
    },

    stop() {
      for (const id of [...pendingTimers.keys()]) clearPending(id);
    },
  };
}

module.exports = { createMatchOps, MATCH_LOG };
