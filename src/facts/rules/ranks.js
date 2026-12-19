'use strict';
// League stat ranks: where Andorra and our players sit in the league-wide stat lists.
// Good and bad ranks are treated the same; only how extreme the rank is matters.

const { ord, statLabel, fmtStat, meaningless } = require('../util');

// Lists that only repeat the league table, or say nothing on their own.
const SKIP = /points per game|league pos|appearances|^games$|minutes played|in a row|without losing|without winning/i;

function teamRankFacts(ctx) {
  const { cur, fact, club } = ctx;
  const teams = (cur.table || []).length || 22;
  const out = [];
  for (const [slugKey, list] of Object.entries(cur.teamRankings || {})) {
    if (!list || SKIP.test(list.title)) continue;
    const row = (list.rows || []).find((r) => r.ours);
    if (!row || row.rank == null || row.value == null || meaningless(row)) continue;
    const fromBottom = teams + 1 - row.rank;
    const extreme = Math.min(row.rank, fromBottom);
    if (extreme > 3) continue;
    const label = statLabel(list.title);
    const value = fmtStat(row.value, list.valueColumn);
    let text;
    if (row.rank === 1) text = `${club} top the league for ${label}: ${value}`;
    else if (row.rank === teams) text = `${club} are bottom of the league for ${label}: ${value}`;
    else if (row.rank <= 3) text = `${club} are ${ord(row.rank)} in the league for ${label}: ${value}`;
    else text = `${club} are ${ord(row.rank)} of ${teams} for ${label}: ${value}`;
    if (row.tied) {
      text = row.rank === 1 ? `${club} are joint top of the league for ${label}: ${value}`
        : text.replace(/ are /, ' are joint ');
    }
    const priority = { 1: 74, 2: 64, 3: 56 }[extreme];
    out.push(fact('league-rank', `rank:club:${slugKey}`, priority, text, {
      subjects: ['club'], sourcePaths: [`teamRankings.${slugKey}`],
    }));
  }
  return out;
}

const PER_PLAYER = 2;

function playerRankFacts(ctx) {
  const { cur, fact, short } = ctx;
  const out = [];
  for (const [slugKey, list] of Object.entries(cur.leaders || {})) {
    if (!list || SKIP.test(list.title)) continue;
    for (const row of (list.rows || []).filter((r) => r.ours && r.rank != null && r.rank <= 10 && r.value != null && !meaningless(r))) {
      const label = statLabel(list.title);
      const value = fmtStat(row.value, list.valueColumn);
      const who = short(row.player);
      const joint = row.tied ? 'joint ' : '';
      const text = row.rank === 1
        ? `${who} ${row.tied ? 'is joint top' : 'leads the league'} for ${label}: ${value}`
        : `${who} is ${joint}${ord(row.rank)} in the league for ${label}: ${value}`;
      const priority = row.rank === 1 ? 80 : row.rank <= 3 ? 68 : row.rank <= 5 ? 56 : 44;
      out.push(fact('league-rank', `rank:${row.playerId || who}:${slugKey}`, priority, text, {
        subjects: [row.playerId || who], sourcePaths: [`leaders.${slugKey}`],
      }));
    }
  }
  // Keep each player's best few so one busy player doesn't fill the ticker.
  const perPlayer = new Map();
  return out.sort((a, b) => b.priority - a.priority || a.key.localeCompare(b.key)).filter((f) => {
    const n = perPlayer.get(f.subjects[0]) || 0;
    perPlayer.set(f.subjects[0], n + 1);
    return n < PER_PLAYER;
  });
}

function tablePosition(ctx) {
  const { cur, fact, club } = ctx;
  const c = cur.club;
  if (!c || c.pos == null) return [];
  const teams = (cur.table || []).length || 22;
  const text = `${club} sit ${ord(c.pos)} of ${teams} on ${c.pts} points after ${c.played} games`;
  return [fact('league-rank', 'table:position', 60, text, { subjects: ['club'], sourcePaths: ['club.pos'] })];
}

module.exports = (ctx) => [...tablePosition(ctx), ...teamRankFacts(ctx), ...playerRankFacts(ctx)];
