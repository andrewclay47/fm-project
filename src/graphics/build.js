'use strict';
// Turns the snapshot into graphic payloads for the stage overlay. Pure: buildGraphic(type, ctx, opts).
// ctx = { snapshot, facts, xi, config }. Returns null when there isn't enough data for that graphic.

const { SLOTS } = require('../lib/formations');
const { playerLines, playerRanks } = require('../insights');
const { ord, totalApps, competitive, byDate, makeShortNames, clubLabel, fmtMoneyRange, statLabel, fmtStat, meaningless } = require('../facts/util');

function shortTeam(name) {
  return String(name || '').replace(/^(F\.?C\.?|C\.?D\.?|S\.?D\.?|U\.?D\.?|R\.?C\.?D\.?|C\.?F\.?)\s+/i, '').trim();
}

function player(ctx, opts) {
  const { playerId } = opts;
  const s = ctx.snapshot;
  const p = (s?.squad || []).find((x) => x.id === playerId);
  if (!p) return null;
  const xiEntry = (ctx.xi?.xi || s.tactics?.xi || []).find((x) => x.playerId === p.id);
  const tacticEntry = (s.tactics?.xi || []).find((x) => x.playerId === p.id);
  return {
    key: `player:${p.id}`,
    title: p.name,
    playerId: p.id,
    player: {
      name: p.name,
      position: p.position || p.bestPosition || null,
      age: p.age ?? null,
      nationality: p.nationality || null,
      number: tacticEntry?.number ?? null,
      role: tacticEntry?.role || p.bestRole || null,
      inXi: !!xiEntry,
    },
    stats: [
      { label: 'Apps', value: p.apps == null ? null : totalApps(p) },
      /GK/.test(`${p.position} ${p.bestPosition}`) ? { label: 'Clean sheets', value: p.cleanSheets ?? null } : { label: 'Goals', value: p.goals ?? null },
      { label: 'Assists', value: p.assists ?? null },
      { label: 'Rating', value: p.avgRating != null ? p.avgRating.toFixed(2) : null },
    ].filter((x) => x.value != null),
    lines: playerLines(s, p.id, { max: 3 }).slice(1),
    value: fmtMoneyRange(p.value),
    requestedBy: opts.requestedBy ? String(opts.requestedBy).slice(0, 25) : null,
  };
}

function team(ctx) {
  const s = ctx.snapshot;
  const c = s?.club;
  if (!c || c.pos == null) return null;
  const teams = (s.table || []).length || 22;
  const extremes = Object.values(s.teamRankings || {})
    .map((l) => ({ l, row: (l.rows || []).find((r) => r.ours) }))
    .filter(({ row }) => row && row.rank != null && row.value != null && !meaningless(row))
    .filter(({ l }) => !/points per game|league pos|in a row|without/i.test(l.title))
    .map(({ l, row }) => ({ title: statLabel(l.title), rank: row.rank, value: fmtStat(row.value, l.valueColumn), extreme: Math.min(row.rank, teams + 1 - row.rank) }))
    .sort((a, b) => a.extreme - b.extreme || a.title.localeCompare(b.title))
    .slice(0, 3)
    .map((x) => `${x.rank === teams ? 'Bottom' : ord(x.rank)} for ${x.title} (${x.value})`);
  return {
    key: 'team',
    title: clubLabel(s, ctx.config),
    club: { name: clubLabel(s, ctx.config), pos: c.pos, teams, pts: c.pts, played: c.played, w: c.w, d: c.d, l: c.l, gf: c.gf, ga: c.ga, form: c.form || [] },
    lines: extremes,
  };
}

function leaderboard(ctx, field, title) {
  const s = ctx.snapshot;
  const short = makeShortNames(s?.squad || []);
  const rows = (s?.squad || []).filter((p) => (p[field] ?? 0) > 0)
    .sort((a, b) => b[field] - a[field] || totalApps(a) - totalApps(b) || a.name.localeCompare(b.name))
    .slice(0, 5)
    .map((p) => ({ playerId: p.id, name: p.name, short: short(p.name), value: p[field], apps: totalApps(p) }));
  if (rows.length < 2) return null;
  const leagueList = s.leaders?.[field === 'goals' ? 'goals' : 'assists'];
  const leagueTop = (leagueList?.rows || []).find((r) => r.rank === 1);
  const ourBest = (leagueList?.rows || []).filter((r) => r.ours).sort((a, b) => a.rank - b.rank)[0];
  return {
    key: field === 'goals' ? 'topScorers' : 'topAssisters',
    title,
    unit: field === 'goals' ? 'Goals' : 'Assists',
    rows,
    footer: leagueTop ? `League leader: ${leagueTop.player} (${shortTeam(leagueTop.team)}) ${leagueTop.value}` : null,
    ourLeagueRank: ourBest ? { name: ourBest.player, rank: ourBest.rank } : null,
  };
}

function form(ctx) {
  const s = ctx.snapshot;
  const games = competitive(s?.results).sort(byDate).slice(-5);
  if (games.length < 3) return null;
  const pts = games.reduce((n, r) => n + (r.outcome === 'W' ? 3 : r.outcome === 'D' ? 1 : 0), 0);
  return {
    key: 'form',
    title: 'Recent form',
    games: games.map((r) => ({ date: r.date, opponent: r.opponent, venue: r.venue, us: r.score.us, them: r.score.them, outcome: r.outcome, competition: r.competition, note: r.note })),
    summary: `${pts} points from the last ${games.length}`,
  };
}

function xi(ctx) {
  const s = ctx.snapshot;
  const src = ctx.xi && ctx.xi.xi?.length ? ctx.xi : s?.tactics;
  if (!src || !src.xi || src.xi.length < 11) return null;
  const short = makeShortNames(s?.squad || []);
  const numbers = new Map((s?.tactics?.xi || []).map((x) => [x.playerId, x.number]));
  return {
    key: 'xi',
    title: ctx.xi?.source === 'edited' ? 'Predicted XI' : 'Starting XI',
    formation: src.formation || null,
    players: src.xi.map((x) => {
      const [px, py] = x.coords || SLOTS[x.slot] || [0.5, 0.5];
      return { slot: x.slot, playerId: x.playerId, name: x.name, short: short(x.name || ''), number: numbers.get(x.playerId) ?? null, x: px, y: py };
    }),
    subs: (src.subs || []).map((x) => short(x.name || '')).filter(Boolean).slice(0, 9),
  };
}

function table(ctx) {
  const s = ctx.snapshot;
  const rows = s?.table || [];
  const i = rows.findIndex((t) => t.ours);
  if (i < 0) return null;
  const size = 7;
  const start = Math.max(0, Math.min(rows.length - size, i - Math.floor(size / 2)));
  const zones = { promotion: 2, playoff: [3, 6], relegation: 4, ...(ctx.config?.league?.zones || {}) };
  const zoneOf = (pos) => (pos <= zones.promotion ? 'promotion' : pos >= zones.playoff[0] && pos <= zones.playoff[1] ? 'playoff'
    : pos > rows.length - zones.relegation ? 'relegation' : null);
  return {
    key: 'table',
    title: s.meta?.competition || 'League table',
    provisional: !!s.tableStatus?.provisional,
    rows: rows.slice(start, start + size).map((t) => ({
      pos: t.pos, team: t.ours ? clubLabel(s, ctx.config) : shortTeam(t.team), played: t.played, gd: t.gd, pts: t.pts, ours: !!t.ours, zone: zoneOf(t.pos),
    })),
  };
}

function fact(ctx, { factId }) {
  const facts = ctx.facts || [];
  const f = factId ? facts.find((x) => x.id === factId) : facts[0];
  if (!f) return null;
  return { key: `fact:${f.id}`, title: f.badge, fact: { id: f.id, text: f.text, badge: f.badge, category: f.category } };
}

function nextFixture(ctx) {
  const s = ctx.snapshot;
  const fx = s?.club?.nextFixture || (s?.fixtures || [])[0];
  if (!fx) return null;
  const opp = (s.table || []).find((t) => t.team === fx.opponent);
  const us = (s.table || []).find((t) => t.ours);
  const last = competitive(s.results).filter((r) => r.opponent === fx.opponent).sort(byDate).pop();
  const nxt = s.nextOpponent && s.nextOpponent.name === fx.opponent ? s.nextOpponent : null;
  return {
    key: 'nextFixture',
    title: 'Next up',
    fixture: { date: fx.date, time: fx.time || null, opponent: fx.opponent, venue: fx.venue, competition: fx.competition },
    home: fx.venue === 'H' ? clubLabel(s, ctx.config) : shortTeam(fx.opponent),
    away: fx.venue === 'H' ? shortTeam(fx.opponent) : clubLabel(s, ctx.config),
    us: us ? { pos: us.pos, pts: us.pts, form: s.club?.form || [] } : null,
    them: opp ? { pos: opp.pos, pts: opp.pts, form: nxt?.form ? nxt.form.split('') : (opp.form || []) } : null,
    lastMeeting: last ? { date: last.date, us: last.score.us, them: last.score.them, venue: last.venue, outcome: last.outcome } : null,
    formation: nxt?.formation || null,
  };
}

function tableUpdate(ctx, opts) {
  const base = table(ctx);
  if (!base) return null;
  const change = opts.change || ctx.snapshot?.tableStatus?.change || null;
  return { ...base, key: 'tableUpdate', change };
}

const BUILDERS = {
  player,
  team,
  topScorers: (ctx) => leaderboard(ctx, 'goals', 'Top scorers'),
  topAssisters: (ctx) => leaderboard(ctx, 'assists', 'Top assists'),
  form,
  xi,
  table,
  fact,
  nextFixture,
  tableUpdate,
};

function buildGraphic(type, ctx, opts = {}) {
  const fn = BUILDERS[type];
  if (!fn || !ctx?.snapshot) return null;
  try {
    return fn(ctx, opts);
  } catch (e) {
    return null;
  }
}

/** Players the rotation may show, weighted by interest (players with no games are left out). */
function rotationPlayers(snapshot, interestFn) {
  return (snapshot?.squad || [])
    .filter((p) => totalApps(p) > 0)
    .map((p) => ({ id: p.id, weight: Math.max(1, interestFn(snapshot, p)) }));
}

module.exports = { buildGraphic, rotationPlayers, shortTeam, BUILDERS, playerRanks };
