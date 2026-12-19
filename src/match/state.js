'use strict';
// Live match state shown by the scoreboard overlay. Stage 4 (control panel) and Stage 5 (OCR) drive it;
// this module only holds and sanitises it. Persisted to data/state/match.json so a restart mid-match keeps it.

const PERIODS = ['pre', '1H', 'HT', '2H', 'ET', 'PENS', 'FT'];

const EMPTY = {
  active: false, matchId: null, opponent: null, venue: 'H', competition: null,
  homeScore: 0, awayScore: 0, clock: null, period: 'pre', updatedAt: null,
};

const int = (v, d = 0) => (Number.isFinite(+v) && +v >= 0 ? Math.floor(+v) : d);

function sanitise(patch = {}, prev = EMPTY) {
  const out = { ...prev };
  if ('active' in patch) out.active = !!patch.active;
  if ('matchId' in patch) out.matchId = patch.matchId ? String(patch.matchId).slice(0, 80) : null;
  if ('opponent' in patch) out.opponent = patch.opponent ? String(patch.opponent).slice(0, 60) : null;
  if ('venue' in patch) out.venue = patch.venue === 'A' ? 'A' : 'H';
  if ('competition' in patch) out.competition = patch.competition ? String(patch.competition).slice(0, 60) : null;
  if ('homeScore' in patch) out.homeScore = int(patch.homeScore, prev.homeScore);
  if ('awayScore' in patch) out.awayScore = int(patch.awayScore, prev.awayScore);
  if ('clock' in patch) out.clock = patch.clock == null ? null : String(patch.clock).slice(0, 10);
  if ('period' in patch) out.period = PERIODS.includes(patch.period) ? patch.period : prev.period;
  out.updatedAt = new Date().toISOString();
  return out;
}

/** Our score and theirs, whichever side we're on. */
function ours(m) {
  return m.venue === 'H' ? { us: m.homeScore, them: m.awayScore } : { us: m.awayScore, them: m.homeScore };
}

module.exports = { sanitise, ours, EMPTY, PERIODS };
