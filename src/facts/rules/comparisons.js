'use strict';
// Comparisons and club story: home vs away, goal shares, xG, youth, values, table gaps, next opponent.

const { ord, plural, totalApps, leagueResults, fmtMoney, fmtMoneyRange } = require('../util');

const DEFAULT_ZONES = { promotion: 2, playoff: [3, 6], relegation: 4 };

function record(games) {
  const w = games.filter((r) => r.outcome === 'W').length;
  const d = games.filter((r) => r.outcome === 'D').length;
  return { w, d, l: games.length - w - d, pts: w * 3 + d, n: games.length };
}

module.exports = function comparisons(ctx) {
  const { cur, fact, club, short, config } = ctx;
  const out = [];
  const C = (key, priority, text, extra = {}) => out.push(fact('comparison', key, priority, text, { subjects: ['club'], ...extra }));
  const S = (key, priority, text, extra = {}) => out.push(fact('story', key, priority, text, { subjects: ['club'], ...extra }));
  const squad = cur.squad || [];

  // Home vs away (league)
  const league = leagueResults(cur);
  const home = record(league.filter((r) => r.venue === 'H'));
  const away = record(league.filter((r) => r.venue === 'A'));
  if (home.n >= 3 && away.n >= 3) {
    const diff = Math.abs(home.pts / home.n - away.pts / away.n);
    C('cmp:home-away', diff > 0.5 ? 64 : 48,
      `League form: W${home.w} D${home.d} L${home.l} at home, W${away.w} D${away.d} L${away.l} away`);
  }

  // Goal shares
  const totalGoals = squad.reduce((s, p) => s + (p.goals || 0), 0);
  const scorers = squad.filter((p) => p.goals > 0).sort((a, b) => b.goals - a.goals);
  if (totalGoals >= 5 && scorers.length >= 2) {
    const [a, b] = scorers;
    const share = Math.round(((a.goals + b.goals) / totalGoals) * 100);
    C('cmp:goal-share', share >= 40 ? 60 : 46,
      `${short(a.name)} and ${short(b.name)} have ${a.goals + b.goals} of ${club}'s ${totalGoals} goals (${share}%)`,
      { subjects: [a.id, b.id] });
    C('cmp:scorer-count', 40, `${plural(scorers.length, 'different player')} ${scorers.length === 1 ? 'has' : 'have'} scored for ${club} this season`);
  }

  // Goals vs xG (needs an xG column from a squad view)
  const xg = squad
    .filter((p) => typeof p.extra?.xG === 'number' && totalApps(p) >= 8 && p.goals != null)
    .map((p) => ({ p, diff: p.goals - p.extra.xG }))
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  for (const { p, diff } of xg.slice(0, 2)) {
    if (Math.abs(diff) < 1.5) continue;
    const text = diff > 0
      ? `${short(p.name)} is beating the xG: ${p.goals} goals from ${p.extra.xG.toFixed(2)} xG`
      : `${short(p.name)} is behind the xG: ${p.goals} goals from ${p.extra.xG.toFixed(2)} xG`;
    C(`cmp:xg:${p.id}`, 58, text, { subjects: [p.id] });
  }

  // Youth
  const kids = squad.filter((p) => p.age != null && p.age <= 21 && totalApps(p) >= 10);
  if (kids.length >= 2) {
    C('cmp:youth', 50, `${plural(kids.length, 'player')} aged 21 or under ${kids.length === 1 ? 'has' : 'have'} played 10+ games this season`, { subjects: kids.map((p) => p.id) });
  }
  const youngest = squad.filter((p) => p.age != null && totalApps(p) >= 1).sort((a, b) => a.age - b.age)[0];
  if (youngest && youngest.age <= 19) {
    C('cmp:youngest', 44, `Youngest to play this season: ${short(youngest.name)}, ${youngest.age}`, { subjects: [youngest.id] });
  }

  // Locals
  const locals = squad.filter((p) => p.nationality === 'AND');
  if (locals.length) C('story:locals', 42, `${plural(locals.length, 'Andorran')} in the senior squad`, { subjects: locals.map((p) => p.id) });

  // Values and wages
  const mid = (m) => (m?.min == null ? null : (m.min + (m.max ?? m.min)) / 2);
  const valued = squad.filter((p) => mid(p.value) != null).sort((a, b) => mid(b.value) - mid(a.value));
  if (valued.length) {
    C('cmp:most-valuable', 52, `Most valuable player: ${short(valued[0].name)} (${fmtMoneyRange(valued[0].value)})`, { subjects: [valued[0].id] });
  }
  const paid = squad.filter((p) => p.salary?.min != null).sort((a, b) => b.salary.min - a.salary.min);
  if (paid.length) {
    C('cmp:top-earner', 46, `Top earner: ${short(paid[0].name)} on ${fmtMoney(paid[0].salary.min)} a year`, { subjects: [paid[0].id] });
  }

  // Table gaps and pace
  const table = cur.table || [];
  const us = table.find((t) => t.ours);
  if (us && table.length >= 8) {
    const z = { ...DEFAULT_ZONES, ...(config?.league?.zones || {}) };
    const at = (pos) => table.find((t) => t.pos === pos);
    const [poLow, poHigh] = z.playoff;
    const leader = at(1);
    if (us.pos > 1 && leader) S('story:gap-top', 50, `${leader.pts - us.pts} points behind leaders ${leader.team}`);
    if (us.pos > poHigh && at(poHigh)) {
      const gap = at(poHigh).pts - us.pts;
      S('story:gap-playoff', 70, gap === 0 ? `Level on points with the play-off places (${ord(poHigh)})` : `${plural(gap, 'point')} off the play-off places`);
    } else if (us.pos >= poLow && us.pos <= poHigh) {
      S('story:in-playoff', 72, `${club} are in the play-off places`);
    } else if (us.pos <= z.promotion) {
      S('story:in-promotion', 80, `${club} are in the automatic promotion places`);
    }
    const dropPos = table.length - z.relegation + 1;
    const firstDrop = at(dropPos);
    if (firstDrop && us.pos < dropPos) {
      const gap = us.pts - firstDrop.pts;
      S('story:gap-drop', gap <= 5 ? 70 : 48, `${plural(gap, 'point')} clear of the relegation zone`);
    } else if (us.pos >= dropPos) {
      const safe = at(dropPos - 1);
      S('story:in-drop', 80, `${club} are in the relegation zone, ${plural(safe ? safe.pts - us.pts : 0, 'point')} from safety`);
    }
    if (us.played >= 5) {
      const games = 2 * (table.length - 1);
      const pace = Math.round((us.pts / us.played) * games);
      S('story:pace', 46, `On course for ${pace} points over ${games} games`);
    }
  }

  // Next opponent
  const nxt = cur.nextOpponent || null;
  const fixture = cur.club?.nextFixture;
  if (fixture) {
    const opp = table.find((t) => t.team === fixture.opponent);
    const bits = [`Next up: ${fixture.opponent} (${fixture.venue === 'H' ? 'home' : 'away'})`];
    if (opp) bits.push(`${ord(opp.pos)} on ${opp.pts} pts`);
    if (nxt?.form && /^[WDL]{3,}$/.test(nxt.form)) {
      const losses = [...nxt.form].filter((c) => c === 'L').length;
      if (losses >= 3) bits.push(`lost ${losses} of their last ${nxt.form.length}`);
      else bits.push(`form ${nxt.form.split('').join('')}`);
    }
    S('story:next', 66, bits.join(', '), { sourcePaths: ['club.nextFixture', 'nextOpponent'] });
  }

  // Pre-season prediction
  const pred = cur.predictions?.preseasonPos;
  if (pred && cur.club?.pos) {
    const d = pred - cur.club.pos;
    S('story:prediction', 62, d > 0 ? `Tipped for ${ord(pred)} in pre-season, now ${ord(cur.club.pos)}`
      : d < 0 ? `Tipped for ${ord(pred)} in pre-season, now ${ord(cur.club.pos)}` : `Right on the pre-season prediction: ${ord(pred)}`);
  }

  // Transfer budget
  const tb = cur.finances?.transferBudget?.min;
  if (tb != null) S('story:budget', 38, `Transfer budget left: ${fmtMoney(tb)}`, { sourcePaths: ['finances.transferBudget'] });

  return out;
};
