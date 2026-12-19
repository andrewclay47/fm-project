'use strict';
// Player insights shared by the facts engine and the graphics: short blurb lines for a player card
// and an "interest" score that weights how often the rotation picks a player. Pure functions.

const { ord, plural, totalApps, statLabel, fmtStat, fmtMoneyRange, meaningless } = require('../facts/util');

const RANK_SKIP = /appearances|minutes played|^games$/i;

/** League-list ranks for one player, best first: [{ rank, tied, title, label, value, slug }]. */
function playerRanks(snapshot, playerId) {
  const out = [];
  for (const [slugKey, list] of Object.entries(snapshot?.leaders || {})) {
    if (!list || RANK_SKIP.test(list.title)) continue;
    const row = (list.rows || []).find((r) => r.playerId === playerId && r.rank != null);
    if (!row || row.value == null || meaningless(row)) continue;
    out.push({ rank: row.rank, tied: !!row.tied, title: list.title, label: statLabel(list.title), value: fmtStat(row.value, list.valueColumn), slug: slugKey });
  }
  return out.sort((a, b) => a.rank - b.rank || a.title.localeCompare(b.title));
}

/** Up to `max` short lines for a player card, most telling first. */
function playerLines(snapshot, playerId, { max = 4 } = {}) {
  const p = (snapshot?.squad || []).find((x) => x.id === playerId);
  if (!p) return [];
  const lines = [];
  const apps = totalApps(p);
  const isGk = /GK/.test(`${p.position || ''} ${p.bestPosition || ''}`);

  if (p.apps != null) {
    const sub = p.subApps ? ` (${p.subApps} off the bench)` : '';
    if (isGk && p.cleanSheets != null) lines.push(`${plural(p.cleanSheets, 'clean sheet')} in ${plural(apps, 'game')}`);
    else if ((p.goals ?? 0) + (p.assists ?? 0) > 0) lines.push(`${plural(p.goals ?? 0, 'goal')}, ${plural(p.assists ?? 0, 'assist')} in ${plural(apps, 'game')}`);
    else lines.push(`${plural(apps, 'appearance')} this season${sub}`);
  }
  const best = playerRanks(snapshot, playerId)[0];
  if (best && best.rank <= 10) {
    lines.push(best.rank === 1 ? `${best.tied ? 'Joint top' : 'Top'} of the league for ${best.label} (${best.value})`
      : `${best.tied ? 'Joint ' : ''}${ord(best.rank)} in the league for ${best.label} (${best.value})`);
  }
  if (p.avgRating != null && apps >= 3) lines.push(`${p.avgRating.toFixed(2)} average rating`);
  if (typeof p.extra?.xG === 'number' && apps >= 5 && !isGk) {
    lines.push(`${p.extra.xG.toFixed(2)} xG${typeof p.extra?.xA === 'number' ? `, ${p.extra.xA.toFixed(2)} xA` : ''}`);
  }
  if (p.pom) lines.push(`${plural(p.pom, 'player of the match award')}`);
  const value = fmtMoneyRange(p.value);
  if (value) lines.push(`Valued at ${value}`);
  return lines.slice(0, max);
}

/** How interesting a player is to show right now. Higher = picked more often. */
function interest(snapshot, player) {
  if (!player) return 0;
  const apps = totalApps(player);
  let score = 1 + apps * 0.3 + (player.goals ?? 0) * 3 + (player.assists ?? 0) * 2 + (player.pom ?? 0) * 2;
  if (player.avgRating != null && apps >= 3) score += Math.max(0, (player.avgRating - 6.5) * 10);
  const ranks = playerRanks(snapshot, player.id).filter((r) => r.rank <= 10);
  score += ranks.reduce((s, r) => s + (11 - r.rank) * 0.6, 0);
  if ((snapshot?.tactics?.xi || []).some((x) => x.playerId === player.id)) score += 5;
  if (apps === 0) score *= 0.3;
  return Math.round(score * 10) / 10;
}

/** Squad sorted by interest, highest first: [{ player, score }]. */
function rankedPlayers(snapshot) {
  return (snapshot?.squad || [])
    .map((player) => ({ player, score: interest(snapshot, player) }))
    .sort((a, b) => b.score - a.score || a.player.name.localeCompare(b.player.name));
}

module.exports = { playerRanks, playerLines, interest, rankedPlayers };
