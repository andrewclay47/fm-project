'use strict';
// Sanity checks for a merged snapshot. Each problem becomes a flag; nothing is "fixed" here.

const { validate: schemaValidate } = require('../schema');

const COUNTING = ['goals', 'assists', 'apps', 'subApps', 'mins', 'pom', 'cleanSheets'];
const CLUB_COUNTING = ['played', 'w', 'd', 'l', 'gf', 'ga'];

function validateSnapshot(s, previous, flag) {
  for (const err of schemaValidate(s)) flag('schema', err, 'Snapshot does not match the schema', null, 'error');

  // League table arithmetic and ordering.
  const t = s.table || [];
  t.forEach((r, i) => {
    const at = `table.${r.pos}(${r.team})`;
    if ([r.w, r.d, r.l, r.pts, r.played].some((v) => typeof v !== 'number')) {
      flag(at, r, 'Table row has unreadable numbers', null, 'error');
      return;
    }
    if (r.pts !== 3 * r.w + r.d) flag(`${at}.pts`, { pts: r.pts, w: r.w, d: r.d }, `Points ${r.pts} ≠ 3×${r.w} + ${r.d} = ${3 * r.w + r.d} (deduction, or a misread?)`, null, 'error');
    if (r.played !== r.w + r.d + r.l) flag(`${at}.played`, { played: r.played, w: r.w, d: r.d, l: r.l }, `Played ${r.played} ≠ W+D+L ${r.w + r.d + r.l}`, null, 'error');
    if (typeof r.gf === 'number' && typeof r.ga === 'number' && typeof r.gd === 'number' && r.gd !== r.gf - r.ga) flag(`${at}.gd`, r.gd, `GD ${r.gd} ≠ ${r.gf} − ${r.ga}`, null, 'error');
    if (r.pos !== i + 1) flag(at, r.pos, `Table positions are not 1..N without gaps (expected ${i + 1})`, null, 'error');
    if (i > 0 && t[i - 1].pts < r.pts) flag(at, r.pts, `Has more points than the team above (${t[i - 1].team}, ${t[i - 1].pts})`, null, 'error');
    if (r.form && r.form.length > 6) flag(`${at}.form`, r.form, 'Form has more than 6 entries', null);
  });
  if (t.length && t.length !== 22) flag('table', t.length, `Expected 22 teams in the Second Division table, read ${t.length}`, null, 'warn');

  // Squad: no negative stats, plausible ranges.
  for (const p of s.squad || []) {
    for (const f of [...COUNTING, 'age']) {
      if (typeof p[f] === 'number' && p[f] < 0) flag(`squad.${p.id}.${f}`, p[f], 'Negative stat', null, 'error');
    }
    if (typeof p.avgRating === 'number' && (p.avgRating < 1 || p.avgRating > 10)) flag(`squad.${p.id}.avgRating`, p.avgRating, 'Average rating outside 1–10', null, 'error');
    if (typeof p.age === 'number' && (p.age < 14 || p.age > 45)) flag(`squad.${p.id}.age`, p.age, 'Implausible age', null);
    if (p.goals == null && p.apps == null) flag(`squad.${p.id}`, p.name, 'No apps/goals read for this player', null, 'info');
  }

  // Our league record vs league results.
  const club = s.club || {};
  const league = (s.results || []).filter((r) => r.competition && /second division|sd2|liga/i.test(r.competition) && /^\d{4}-/.test(r.date));
  if (typeof club.played === 'number' && league.length) {
    if (league.length === club.played) {
      const w = league.filter((r) => r.outcome === 'W').length;
      const d = league.filter((r) => r.outcome === 'D').length;
      const gf = league.reduce((a, r) => a + r.score.us, 0);
      const ga = league.reduce((a, r) => a + r.score.them, 0);
      if (w !== club.w || d !== club.d) flag('results', { w, d, table: { w: club.w, d: club.d } }, 'League results on the fixtures screen do not add up to our table record', null, 'error');
      if (gf !== club.gf || ga !== club.ga) flag('results', { gf, ga, table: { gf: club.gf, ga: club.ga } }, 'League result goals do not match our table GF/GA', null, 'error');
    } else if (league.length > club.played) {
      flag('results', { results: league.length, played: club.played }, 'More league results than games played in the table', null, 'error');
    }
  }

  // Squad goals can't exceed team goals (all competitions may exceed league GF, so only a soft check).
  const squadGoals = (s.squad || []).reduce((a, p) => a + (p.goals || 0), 0);
  const allGoals = (s.results || []).filter((r) => !/friendly/i.test(r.competition || '')).reduce((a, r) => a + r.score.us, 0);
  if (allGoals && squadGoals > allGoals) flag('squad', { squadGoals, resultGoals: allGoals }, 'Players have more goals than the team scored in competitive results', null, 'warn');

  // Compared with the previous snapshot (same season only): counting stats never go down.
  if (previous && previous.meta?.season === s.meta?.season) {
    if (previous.meta?.inGameDate && s.meta?.inGameDate && s.meta.inGameDate < previous.meta.inGameDate) {
      flag('meta.inGameDate', { previous: previous.meta.inGameDate, now: s.meta.inGameDate }, 'In-game date went backwards (older save loaded?)', null, 'error');
    }
    const prevSquad = new Map((previous.squad || []).map((p) => [p.id, p]));
    for (const p of s.squad || []) {
      const old = prevSquad.get(p.id);
      if (!old) continue;
      for (const f of COUNTING) {
        if (f === 'subApps') continue; // a sub appearance can become a start in FM's split, check the total instead
        if (typeof p[f] === 'number' && typeof old[f] === 'number' && p[f] < old[f]) {
          flag(`squad.${p.id}.${f}`, { previous: old[f], now: p[f] }, `${f} went down since the last update`, null, 'error');
        }
      }
      const tot = (x) => (x.apps ?? 0) + (x.subApps ?? 0);
      if (p.apps != null && old.apps != null && tot(p) < tot(old)) flag(`squad.${p.id}.apps`, { previous: tot(old), now: tot(p) }, 'Total appearances went down since the last update', null, 'error');
    }
    for (const f of CLUB_COUNTING) {
      const a = previous.club?.[f];
      const b = s.club?.[f];
      if (typeof a === 'number' && typeof b === 'number' && b < a) flag(`club.${f}`, { previous: a, now: b }, `Club ${f} went down since the last update`, null, 'error');
    }
    const newKeys = new Set((s.results || []).map((r) => `${r.date}|${r.opponent}`));
    for (const r of previous.results || []) {
      if (!newKeys.has(`${r.date}|${r.opponent}`) && (s.results || []).some((x) => x.date < r.date)) {
        flag('results', r, 'A result from the last snapshot is missing now (not scrolled past in the video?)', null, 'info');
      }
    }
  }
}

module.exports = { validateSnapshot };
