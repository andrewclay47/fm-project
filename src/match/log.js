'use strict';
// The match log (data/match-log.json): one entry per match you play on stream, with every goal you
// log from the control panel. Pure functions: each takes the log and returns a new one.
// The score is always worked out from the goals (+ any manual correction), so undoing a goal fixes it.

const EMPTY_LOG = { matches: [] };

const slug = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'match';

function matchIdFor({ date, opponent }) {
  return `${date || 'nodate'}-${slug(opponent)}`;
}

const clone = (log) => ({ ...(log || EMPTY_LOG), matches: [...((log || EMPTY_LOG).matches || [])] });
const findIndex = (log, matchId) => (log.matches || []).findIndex((m) => m.matchId === matchId);

function getMatch(log, matchId) {
  return (log?.matches || []).find((m) => m.matchId === matchId) || null;
}

function replace(log, match) {
  const next = clone(log);
  const i = findIndex(next, match.matchId);
  if (i === -1) next.matches.push(match);
  else next.matches[i] = match;
  return next;
}

/**
 * Start (or re-open) a match. Starting a match that's already in the log carries on with it,
 * keeping its goals, so a restart or a mistaken FT doesn't lose anything.
 */
function startMatch(log, fixture, now = new Date()) {
  if (!fixture?.opponent) throw new Error('Pick an opponent first');
  const matchId = fixture.matchId || matchIdFor(fixture);
  const existing = getMatch(log, matchId);
  const match = existing
    ? { ...existing, endedAt: null }
    : {
      matchId,
      date: fixture.date || null,
      opponent: String(fixture.opponent).slice(0, 60),
      venue: fixture.venue === 'A' ? 'A' : 'H',
      competition: fixture.competition || null,
      startedAt: now.toISOString(),
      endedAt: null,
      events: [],
      adjust: { us: 0, them: 0 },
      final: null,
    };
  return { log: replace(log, match), match };
}

function scoreFromEvents(match) {
  const s = { us: 0, them: 0 };
  for (const e of match?.events || []) if (e.type === 'goal') s[e.side === 'them' ? 'them' : 'us']++;
  s.us = Math.max(0, s.us + (match?.adjust?.us || 0));
  s.them = Math.max(0, s.them + (match?.adjust?.them || 0));
  return s;
}

/** Home/away score for the scoreboard. */
function boardScore(match) {
  const s = scoreFromEvents(match);
  return match.venue === 'A' ? { homeScore: s.them, awayScore: s.us } : { homeScore: s.us, awayScore: s.them };
}

const cleanMinute = (m) => {
  if (m == null || m === '') return null;
  const t = String(m).trim().replace(/['’]/g, '');
  return /^\d{1,3}(\+\d{1,2})?$/.test(t) ? t : null;
};

function addGoal(log, matchId, goal = {}, now = new Date()) {
  const match = getMatch(log, matchId);
  if (!match) throw new Error('No match in progress');
  const n = (match.events || []).reduce((a, e) => Math.max(a, Number(String(e.id).slice(1)) || 0), 0) + 1;
  const event = {
    id: `g${n}`,
    type: 'goal',
    side: goal.side === 'them' ? 'them' : 'us',
    scorerId: goal.scorerId || null,
    scorer: goal.scorer ? String(goal.scorer).slice(0, 60) : null,
    assisterId: goal.assisterId || null,
    assister: goal.assister ? String(goal.assister).slice(0, 60) : null,
    ownGoal: !!goal.ownGoal,
    minute: cleanMinute(goal.minute),
    source: ['ocr', 'chat'].includes(goal.source) ? goal.source : 'panel',
    pending: !!goal.pending,
    at: now.toISOString(),
  };
  const next = { ...match, events: [...(match.events || []), event] };
  if (next.endedAt) next.final = scoreFromEvents(next);
  return { log: replace(log, next), match: next, event };
}

function removeEvent(log, matchId, eventId) {
  const match = getMatch(log, matchId);
  if (!match) throw new Error('No match in progress');
  const event = (match.events || []).find((e) => e.id === eventId);
  if (!event) throw new Error('That goal is not in the log');
  const next = { ...match, events: match.events.filter((e) => e.id !== eventId) };
  if (next.endedAt) next.final = scoreFromEvents(next);
  return { log: replace(log, next), match: next, event };
}

/** Fill in or change a logged goal (e.g. the scorer for a goal OCR spotted). */
function updateEvent(log, matchId, eventId, patch = {}) {
  const match = getMatch(log, matchId);
  if (!match) throw new Error('No match in progress');
  const i = (match.events || []).findIndex((e) => e.id === eventId);
  if (i === -1) throw new Error('That goal is not in the log');
  const event = { ...match.events[i] };
  for (const k of ['scorerId', 'scorer', 'assisterId', 'assister']) if (k in patch) event[k] = patch[k] ? String(patch[k]).slice(0, 60) : null;
  if ('ownGoal' in patch) event.ownGoal = !!patch.ownGoal;
  if ('minute' in patch) event.minute = cleanMinute(patch.minute);
  if ('pending' in patch) event.pending = !!patch.pending;
  const events = [...match.events];
  events[i] = event;
  const next = { ...match, events };
  return { log: replace(log, next), match: next, event };
}

/** Manual correction: set the score shown, keeping the logged goals. */
function setScore(log, matchId, { us, them }) {
  const match = getMatch(log, matchId);
  if (!match) throw new Error('No match in progress');
  const fromGoals = scoreFromEvents({ ...match, adjust: { us: 0, them: 0 } });
  const want = { us: Math.max(0, Math.floor(+us || 0)), them: Math.max(0, Math.floor(+them || 0)) };
  const next = { ...match, adjust: { us: want.us - fromGoals.us, them: want.them - fromGoals.them } };
  if (next.endedAt) next.final = scoreFromEvents(next);
  return { log: replace(log, next), match: next };
}

/** Full time. Idempotent: ending again only refreshes the final score. */
function endMatch(log, matchId, now = new Date()) {
  const match = getMatch(log, matchId);
  if (!match) throw new Error('No match in progress');
  const next = { ...match, endedAt: match.endedAt || now.toISOString(), final: scoreFromEvents(match) };
  return { log: replace(log, next), match: next };
}

function outcome(final) {
  if (!final) return null;
  return final.us > final.them ? 'W' : final.us < final.them ? 'L' : 'D';
}

module.exports = {
  EMPTY_LOG, matchIdFor, getMatch, startMatch, addGoal, removeEvent, updateEvent, setScore, endMatch,
  scoreFromEvents, boardScore, outcome, cleanMinute,
};
