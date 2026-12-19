'use strict';
// What changed between the previous snapshot (last stream) and this one.

const { ord, plural, competitive, byDate, totalApps } = require('../util');

module.exports = function sinceLastStream(ctx) {
  const { cur, prev, fact, club, short } = ctx;
  if (!prev) return [];
  const out = [];
  const F = (key, priority, text, extra) => out.push(fact('since-last-stream', key, priority, text, extra));

  if (prev.meta?.season && cur.meta?.season && prev.meta.season !== cur.meta.season) {
    F('since:new-season', 90, `New season: ${club} start ${cur.meta.season}`, { subjects: ['club'] });
    return out;
  }

  // Table movement
  const from = prev.club?.pos;
  const to = cur.club?.pos;
  if (from != null && to != null) {
    const d = from - to;
    const text = d > 0 ? `Up ${plural(d, 'place')} since last stream: ${ord(from)} → ${ord(to)}`
      : d < 0 ? `Down ${plural(-d, 'place')} since last stream: ${ord(from)} → ${ord(to)}`
        : `Still ${ord(to)} since last stream`;
    F('since:table', d === 0 ? 62 : Math.min(95, 80 + Math.abs(d) * 2), text, { subjects: ['club'], sourcePaths: ['club.pos'] });
  }

  // Results played since the last snapshot's in-game date
  const since = competitive(cur.results)
    .filter((r) => r.date > (prev.meta?.inGameDate || ''))
    .sort(byDate);
  if (since.length) {
    const w = since.filter((r) => r.outcome === 'W').length;
    const dr = since.filter((r) => r.outcome === 'D').length;
    const l = since.filter((r) => r.outcome === 'L').length;
    const gf = since.reduce((s, r) => s + r.score.us, 0);
    const ga = since.reduce((s, r) => s + r.score.them, 0);
    F('since:record', 84, `Since last stream: W${w} D${dr} L${l}, ${gf} scored, ${ga} conceded`, { subjects: ['club'], sourcePaths: ['results'] });
    if (cur.club?.pts != null && prev.club?.pts != null && cur.club.pts > prev.club.pts) {
      F('since:points', 70, `${plural(cur.club.pts - prev.club.pts, 'league point')} banked since last stream`, { subjects: ['club'] });
    }
  }

  // Player gains
  const before = new Map((prev.squad || []).map((p) => [p.id, p]));
  const gains = [];
  for (const p of cur.squad || []) {
    const b = before.get(p.id);
    if (!b) continue;
    for (const [metric, one] of [['goals', 'goal'], ['assists', 'assist']]) {
      const delta = (p[metric] ?? 0) - (b[metric] ?? 0);
      if (delta > 0) gains.push({ p, metric, one, delta });
    }
    if (totalApps(b) === 0 && totalApps(p) > 0) {
      F(`since:debut:${p.id}`, 76, `${short(p.name)} has made a debut since last stream`, { subjects: [p.id] });
    }
  }
  gains.sort((a, b) => b.delta - a.delta || a.p.name.localeCompare(b.p.name));
  for (const g of gains.slice(0, 4)) {
    F(`since:${g.p.id}:${g.metric}`, Math.min(92, 70 + g.delta * 6),
      `${short(g.p.name)}: +${plural(g.delta, g.one)} since last stream (${g.p[g.metric]} now)`,
      { subjects: [g.p.id], sourcePaths: [`squad.${g.p.id}.${g.metric}`] });
  }

  // New top scorer
  const top = (squad) => [...(squad || [])].filter((p) => p.goals > 0).sort((a, b) => b.goals - a.goals)[0];
  const tNow = top(cur.squad);
  const tThen = top(prev.squad);
  if (tNow && tThen && tNow.id !== tThen.id && tNow.goals > tThen.goals) {
    F('since:top-scorer', 86, `New club top scorer: ${short(tNow.name)} with ${tNow.goals}`, { subjects: [tNow.id] });
  }

  // Squad arrivals and departures
  const nowIds = new Set((cur.squad || []).map((p) => p.id));
  for (const p of cur.squad || []) if (!before.has(p.id)) F(`since:arrival:${p.id}`, 74, `New face in the squad: ${p.name}`, { subjects: [p.id] });
  for (const p of prev.squad || []) if (!nowIds.has(p.id)) F(`since:departure:${p.id}`, 66, `${p.name} has left the squad since last stream`, { subjects: [p.id] });

  return out;
};
