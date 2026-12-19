'use strict';
// Milestones (reached or close) and season records: biggest win, streaks, clean sheets, club leaders.

const { plural, totalApps, competitive, byDate, resultPhrase } = require('../util');

const THRESHOLDS = [5, 10, 25, 50, 100, 150, 200, 250, 300];
const METRICS = [
  { field: 'goals', one: 'goal', near: 1, min: 5, get: (p) => p.goals },
  { field: 'assists', one: 'assist', near: 1, min: 5, get: (p) => p.assists },
  { field: 'apps', one: 'appearance', near: 2, min: 25, get: (p) => (p.apps == null ? null : totalApps(p)) },
  { field: 'cleanSheets', one: 'clean sheet', near: 1, min: 5, get: (p) => p.cleanSheets },
];

function milestones(ctx) {
  const { cur, prev, fact, short } = ctx;
  const out = [];
  const before = new Map((prev?.squad || []).map((p) => [p.id, p]));
  for (const p of cur.squad || []) {
    for (const m of METRICS) {
      const v = m.get(p);
      if (v == null || v <= 0) continue;
      if (m.field === 'cleanSheets' && !/GK/.test(`${p.position || ''} ${p.bestPosition || ''}`)) continue;
      const was = before.has(p.id) ? m.get(before.get(p.id)) : null;
      const steps = THRESHOLDS.filter((t) => t >= m.min);
      const reached = steps.filter((t) => v >= t && (was == null ? v === t : was < t)).pop();
      const next = steps.find((t) => t > v);
      const who = short(p.name);
      if (reached) {
        out.push(fact('milestone', `milestone:${p.id}:${m.field}`, was == null ? 62 : 86,
          `${who} has reached ${reached} ${m.one}s this season`, { subjects: [p.id], sourcePaths: [`squad.${p.id}.${m.field}`] }));
      } else if (next && next - v <= m.near) {
        const gap = next - v;
        out.push(fact('milestone', `milestone:${p.id}:${m.field}`, 66,
          `${who} is ${plural(gap, m.one)} away from ${next} this season`, { subjects: [p.id], sourcePaths: [`squad.${p.id}.${m.field}`] }));
      }
    }
  }
  return out;
}

function records(ctx) {
  const { cur, fact, club, short } = ctx;
  const out = [];
  const R = (key, priority, text, extra = {}) => out.push(fact('record', key, priority, text, { subjects: ['club'], ...extra }));
  const games = competitive(cur.results).sort(byDate);

  if (games.length) {
    const margin = (r) => r.score.us - r.score.them;
    const wins = games.filter((r) => r.outcome === 'W' && margin(r) > 0);
    const losses = games.filter((r) => r.outcome === 'L' && margin(r) < 0);
    if (wins.length) {
      const best = [...wins].sort((a, b) => margin(b) - margin(a) || b.score.us - a.score.us || byDate(a, b))[0];
      R('record:biggest-win', 58, `Biggest win this season: ${resultPhrase(best)}`, { sourcePaths: ['results'] });
    }
    if (losses.length) {
      const worst = [...losses].sort((a, b) => margin(a) - margin(b) || b.score.them - a.score.them || byDate(a, b))[0];
      R('record:heaviest-defeat', 54, `Heaviest defeat this season: ${resultPhrase(worst)}`, { sourcePaths: ['results'] });
    }
    const wild = [...games].sort((a, b) => (b.score.us + b.score.them) - (a.score.us + a.score.them) || byDate(a, b))[0];
    if (wild.score.us + wild.score.them >= 5) {
      R('record:most-goals-game', 52, `Wildest game this season: ${resultPhrase(wild)} (${wild.score.us + wild.score.them} goals)`);
    }
    const cs = games.filter((r) => r.score.them === 0).length;
    if (cs) R('record:clean-sheets', 46, `${club} have kept ${plural(cs, 'clean sheet')} in ${plural(games.length, 'competitive game')}`);

    // Current run (latest game backwards)
    const last = games[games.length - 1];
    R('story:last-result', 64, `Last time out: ${resultPhrase(last)}`, { sourcePaths: ['results'] });
    const runOf = (pred) => { let n = 0; for (let i = games.length - 1; i >= 0 && pred(games[i]); i -= 1) n += 1; return n; };
    const wRun = runOf((r) => r.outcome === 'W');
    const unbeaten = runOf((r) => r.outcome !== 'L');
    const winless = runOf((r) => r.outcome !== 'W');
    const lRun = runOf((r) => r.outcome === 'L');
    if (wRun >= 3) R('record:run', 60 + Math.min(25, wRun * 4), `${club} have won ${wRun} in a row`);
    else if (unbeaten >= 4) R('record:run', 56 + Math.min(25, unbeaten * 3), `${club} are unbeaten in ${unbeaten}`);
    else if (lRun >= 3) R('record:run', 60 + Math.min(25, lRun * 4), `${club} have lost ${lRun} in a row`);
    else if (winless >= 4) R('record:run', 56 + Math.min(25, winless * 3), `${club} are without a win in ${winless}`);
    else if (wRun === 2) R('record:run', 50, `Back-to-back wins for ${club}`);

    // Longest win streak this season (only if longer than the current one)
    let best = 0; let run = 0;
    for (const r of games) { run = r.outcome === 'W' ? run + 1 : 0; best = Math.max(best, run); }
    if (best >= 3 && best > wRun) R('record:best-win-run', 44, `Longest winning run this season: ${best} games`);
  }

  // Club leaders within the squad
  const squad = cur.squad || [];
  const lead = (field, one, min = 1) => {
    const ranked = squad.filter((p) => (p[field] ?? 0) >= min).sort((a, b) => b[field] - a[field]);
    if (!ranked.length) return;
    const top = ranked.filter((p) => p[field] === ranked[0][field]);
    const names = top.slice(0, 3).map((p) => short(p.name));
    const text = top.length === 1
      ? `Club top ${one}: ${names[0]} with ${top[0][field]}`
      : `Joint club top ${one}s: ${names.join(' and ')} with ${top[0][field]} each`;
    R(`record:club-top-${field}`, 62, text, { subjects: top.map((p) => p.id) });
  };
  lead('goals', 'scorer');
  lead('assists', 'assister');
  lead('pom', 'player-of-the-match winner');
  const rated = squad.filter((p) => p.avgRating != null && totalApps(p) >= 8).sort((a, b) => b.avgRating - a.avgRating);
  if (rated.length) {
    R('record:best-rating', 58, `Best average rating in the squad: ${short(rated[0].name)}, ${rated[0].avgRating.toFixed(2)}`, { subjects: [rated[0].id] });
  }
  return out;
}

module.exports = (ctx) => [...milestones(ctx), ...records(ctx)];
module.exports.THRESHOLDS = THRESHOLDS;
