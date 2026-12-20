'use strict';
// The save hub: server-rendered pages built from the hub model (src/hub/model.js). Every link is
// relative, so exactly the same pages work at http://localhost:PORT/hub/ and in the static export
// (npm run export-hub). renderPath(model, path) → HTML or null; listPaths(model) → every page.
//
//   index.html, squad.html, table.html, fixtures.html, players/<id>.html   current season
//   seasons/<season>/…                                                     earlier seasons, same pages
//   matches/<id>.html, records.html, log.html                              all seasons

const { lineChart } = require('./charts');
const { matchSlug } = require('./model');
const { playerRanks, playerLines } = require('../insights');
const { ord, totalApps, fmtMoney, fmtMoneyRange, competitive, byDate } = require('../facts/util');
const { surname } = require('../lib/players');
const { fill } = require('../chants');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const dash = (v) => (v == null || v === '' ? '–' : esc(v));

function fmtDate(iso, { year = true, weekday = true } = {}) {
  if (!iso) return '';
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return esc(iso);
  return d.toLocaleDateString('en-GB', { ...(weekday ? { weekday: 'short' } : {}), day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
}
const fmtStamp = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
};

/** Relative link from one page to another (both paths from the hub root). */
function rel(from, to) {
  const depth = String(from).split('/').length - 1;
  return `${'../'.repeat(depth)}${to}`;
}

const base = (season) => (season.current ? '' : `seasons/${season.slug}/`);
const chips = (form = []) => `<span class="chips">${form.map((r) => `<span class="chip ${esc(r)}">${esc(r)}</span>`).join('')}</span>`;
const outcomeChip = (r) => (r.outcome ? `<span class="chip ${esc(r.outcome)}">${esc(r.outcome)}</span>` : '');

/** GK / DEF / MID / ATT from FM's best position (or the first listed one). */
function posGroup(p) {
  const first = String(p.bestPosition || p.position || '').toUpperCase().trim().split(/[\s,(/]/)[0];
  if (first === 'GK') return 'GK';
  if (first === 'D' || first === 'WB' || first === 'SW') return 'DEF';
  if (first === 'DM' || first === 'M') return 'MID';
  if (first === 'AM' || first === 'ST' || first === 'F') return 'ATT';
  return 'MID';
}

// ---------------------------------------------------------------- layout

function layout(model, { path, title, season, active, body, description }) {
  const s = season || model.current;
  const b = s ? base(s) : '';
  const nav = [
    ['home', 'Home', `${b}index.html`], ['squad', 'Squad', `${b}squad.html`], ['table', 'Table', `${b}table.html`],
    ['fixtures', 'Fixtures', `${b}fixtures.html`], ['records', 'Records', 'records.html'], ['log', 'Stream log', 'log.html'],
  ];
  const seasons = model.seasons.length > 1
    ? `<details class="seasons"><summary>Season ${esc(s ? s.label : '')}</summary><ul>${model.seasons.map((x) => `<li><a href="${rel(path, `${base(x)}index.html`)}"${x === s ? ' aria-current="true"' : ''}>${esc(x.label)}${x.current ? ' (now)' : ''}</a></li>`).join('')}</ul></details>`
    : (s ? `<span class="season-label">Season ${esc(s.label)}</span>` : '');
  const c = model.club.colours || {};
  const vars = [['--primary', c.primary], ['--secondary', c.secondary], ['--accent', c.accent]].filter(([, v]) => /^#[0-9a-f]{3,8}$/i.test(v || '')).map(([k, v]) => `${k}:${v}`).join(';');
  const latest = model.current?.latest?.meta;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="${esc(c.primary || '#0B1F4B')}">
<title>${esc(title ? `${title} · ` : '')}${esc(model.club.nickname)} save hub</title>
${description ? `<meta name="description" content="${esc(description)}">` : ''}
<link rel="stylesheet" href="${rel(path, 'assets/hub.css')}">
${vars ? `<style>:root{${vars}}</style>` : ''}
</head>
<body>
<header class="top">
  <div class="wrap top-row">
    <a class="brand" href="${rel(path, `${b}index.html`)}"><span class="crest">${esc(model.club.nickname.slice(0, 1))}</span><span>${esc(model.club.nickname)} <small>save hub</small></span></a>
    ${seasons}
  </div>
  <nav class="wrap nav">${nav.map(([k, label, href]) => `<a href="${rel(path, href)}"${k === active ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
</header>
<main class="wrap">
${body}
</main>
<footer class="wrap foot">
  ${latest ? `Data from the save on ${fmtDate(latest.inGameDate)} (in game), last updated ${fmtStamp(latest.updatedAt)}.` : ''}
  A fan-made record of a Football Manager save. Built ${fmtStamp(model.builtAt)}.
</footer>
<script src="${rel(path, 'assets/hub.js')}" defer></script>
</body>
</html>
`;
}

const empty = (text) => `<p class="empty">${esc(text)}</p>`;
const section = (title, inner, extra = '') => `<section class="card"><h2>${esc(title)}${extra}</h2>${inner}</section>`;

// ---------------------------------------------------------------- shared bits

function playerLink(path, season, p, text) {
  if (!p) return esc(text || '');
  return `<a href="${rel(path, `${base(season)}players/${encodeURIComponent(p.id)}.html`)}">${esc(text || p.name)}</a>`;
}
function playerByName(season, name) {
  return (season.latest?.squad || []).find((p) => p.name === name) || null;
}

function resultRow(path, r, { showComp = true } = {}) {
  const id = matchSlug(r);
  return `<tr>
    <td class="date">${fmtDate(r.date, { year: false })}</td>
    ${showComp ? `<td class="comp">${esc(r.competition || '')}</td>` : ''}
    <td class="ha">${esc(r.venue || '')}</td>
    <td class="grow"><a href="${rel(path, `matches/${encodeURIComponent(id)}.html`)}">${esc(r.opponent)}</a>${r.source === 'stream' ? ' <span class="tag">on stream</span>' : ''}</td>
    <td class="score">${r.score ? `${esc(r.score.us)}–${esc(r.score.them)}` : '–'}${r.note ? ` <small>${esc(r.note)}</small>` : ''}</td>
    <td>${outcomeChip(r)}</td>
  </tr>`;
}

function leaders(season, field, n = 5) {
  return (season.latest?.squad || []).filter((p) => (p[field] ?? 0) > 0)
    .sort((a, b) => b[field] - a[field] || totalApps(a) - totalApps(b) || a.name.localeCompare(b.name)).slice(0, n);
}

function leaderList(path, season, field, unit) {
  const rows = leaders(season, field);
  if (!rows.length) return empty(`No ${unit.toLowerCase()} yet.`);
  return `<ol class="leaders">${rows.map((p) => `<li><span class="grow">${playerLink(path, season, p)}</span><b>${p[field]}</b></li>`).join('')}</ol>`;
}

/** What changed between two snapshots, in short lines. */
function changeLines(prev, next) {
  if (!prev) return [];
  const out = [];
  const a = prev.club || {};
  const b = next.club || {};
  if (a.pos != null && b.pos != null) {
    out.push(a.pos === b.pos ? `Still ${ord(b.pos)}` : `${b.pos < a.pos ? 'Up' : 'Down'} from ${ord(a.pos)} to ${ord(b.pos)}`);
  }
  if (b.played != null && a.played != null && b.played > a.played) {
    const games = b.played - a.played;
    out.push(`${plural((b.pts ?? 0) - (a.pts ?? 0), 'point')} from ${plural(games, 'league game')} (W${(b.w ?? 0) - (a.w ?? 0)} D${(b.d ?? 0) - (a.d ?? 0)} L${(b.l ?? 0) - (a.l ?? 0)})`);
  }
  const before = new Map((prev.squad || []).map((p) => [p.id, p]));
  const scorers = (next.squad || []).map((p) => ({ p, g: (p.goals ?? 0) - (before.get(p.id)?.goals ?? 0) }))
    .filter((x) => x.g > 0 && before.has(x.p.id)).sort((x, y) => y.g - x.g).slice(0, 4);
  if (scorers.length) out.push(`Goals: ${scorers.map((x) => `${surname(x.p.name)} ${x.g}`).join(', ')}`);
  const newResults = (next.results || []).filter((r) => r.date && r.date > (prev.meta?.inGameDate || '')).sort(byDate);
  if (newResults.length) out.push(`Results: ${newResults.map((r) => `${r.score ? `${r.score.us}–${r.score.them}` : ''} ${r.venue === 'A' ? 'at' : 'v'} ${r.opponent}`).join('; ')}`);
  const arrivals = (next.squad || []).filter((p) => !before.has(p.id)).map((p) => p.name);
  const departures = (prev.squad || []).filter((p) => !(next.squad || []).some((q) => q.id === p.id)).map((p) => p.name);
  if (arrivals.length) out.push(`New in the squad: ${arrivals.join(', ')}`);
  if (departures.length) out.push(`Gone: ${departures.join(', ')}`);
  return out;
}

/** For the first update of a season: what the video gave us. */
function readLines(s) {
  const out = [];
  const n = (a) => (Array.isArray(a) ? a.length : 0);
  if (s.meta?.updatedAt) out.push(`Read from the walkthrough video on ${fmtStamp(s.meta.updatedAt)} (in game ${fmtDate(s.meta.inGameDate, { weekday: false })})`);
  const bits = [n(s.table) && `${n(s.table)}-team table`, n(s.results) && plural(n(s.results), 'result'), n(s.fixtures) && plural(n(s.fixtures), 'fixture'), n(s.squad) && plural(n(s.squad), 'player')].filter(Boolean);
  if (bits.length) out.push(`Read: ${bits.join(', ')}`);
  const cats = Object.keys(s.leaders || {}).length + Object.keys(s.teamRankings || {}).length;
  if (cats) out.push(`${cats} league stat categories checked for Andorra rankings`.replace('Andorra', s.club?.nickname || 'our'));
  if (s.tactics?.formation) out.push(`Tactic: ${s.tactics.formation}`);
  return out;
}

// ---------------------------------------------------------------- pages

function home(model, season, path) {
  const s = season.latest;
  const c = s.club || {};
  const teams = (s.table || []).length || null;
  const results = [...(s.results || [])].filter((r) => r.score).sort(byDate).slice(-5).reverse();
  const nf = season.current ? (c.nextFixture || (s.fixtures || [])[0]) : null;
  const prev = season.snapshots[season.snapshots.length - 2] || null;
  const changes = prev ? changeLines(prev, s) : readLines(s);
  const facts = season.current ? model.facts.slice(0, 8) : [];
  const provisional = s.tableStatus?.provisional;
  const streamMatches = [...season.matches].sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt))).slice(0, 4);

  const hero = `<section class="hero">
    <div class="hero-main">
      <div class="kicker">${esc(s.meta?.competition || '')} · ${esc(season.label)}</div>
      <h1>${esc(model.club.name)}</h1>
      ${c.pos != null ? `<div class="hero-pos"><b>${ord(c.pos)}</b>${teams ? ` <span>of ${teams}</span>` : ''}${provisional ? ' <span class="tag">provisional</span>' : ''}</div>` : ''}
      <div class="hero-line">${c.pts != null ? `${c.pts} pts` : ''}${c.played != null ? ` · ${plural(c.played, 'game')}` : ''}${c.w != null ? ` · W${c.w} D${c.d} L${c.l}` : ''}${c.gf != null ? ` · ${c.gf}–${c.ga}` : ''}</div>
      ${c.form?.length ? `<div class="hero-form"><span class="muted">Form</span> ${chips(c.form)}</div>` : ''}
    </div>
    ${nf ? `<div class="hero-next"><div class="kicker">Next up</div><div class="next-opp">${nf.venue === 'A' ? 'at ' : 'v '}${esc(nf.opponent)}</div><div class="muted">${fmtDate(nf.date)}${nf.time ? `, ${esc(nf.time)}` : ''}<br>${esc(nf.competition || '')}</div></div>` : ''}
  </section>`;

  const body = `${hero}
  <div class="grid">
    ${section(prev ? 'Since the last update' : 'Latest update', `${changes.length ? `<ul class="bullets">${changes.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : empty('Nothing changed.')}${prev ? '' : '<p class="muted small">First update of the season: from the next one, this shows what changed.</p>'}`)}
    ${section('Latest results', results.length ? `<table class="list">${results.map((r) => resultRow(path, r)).join('')}</table>` : empty('No results yet.'), ` <a class="more" href="${rel(path, `${base(season)}fixtures.html`)}">All fixtures</a>`)}
    ${section('Top scorers', leaderList(path, season, 'goals', 'Goals'))}
    ${section('Top assists', leaderList(path, season, 'assists', 'Assists'))}
    ${streamMatches.length ? section('Played on stream', `<table class="list">${streamMatches.map((m) => streamMatchRow(path, model, m)).join('')}</table>`) : ''}
    ${facts.length ? section('Did you know?', `<ul class="facts">${facts.map((f) => `<li><span class="badge">${esc(f.badge || f.category)}</span>${esc(f.text)}</li>`).join('')}</ul>`) : ''}
  </div>`;
  return layout(model, { path, title: season.current ? '' : season.label, season, active: 'home', body, description: `${model.club.name}: ${c.pos ? `${ord(c.pos)} in the ${s.meta?.competition || 'league'}` : ''}` });
}

function streamScore(m) {
  const s = { us: 0, them: 0 };
  for (const e of m.events || []) if (e.type === 'goal') s[e.side === 'them' ? 'them' : 'us'] += 1;
  return { us: Math.max(0, s.us + (m.adjust?.us || 0)), them: Math.max(0, s.them + (m.adjust?.them || 0)) };
}
function streamMatchRow(path, model, m) {
  const sc = m.final || streamScore(m);
  const outcome = sc.us > sc.them ? 'W' : sc.us < sc.them ? 'L' : 'D';
  return `<tr><td class="date">${fmtDate(m.date, { year: false })}</td><td class="ha">${esc(m.venue)}</td>
    <td class="grow"><a href="${rel(path, `matches/${encodeURIComponent(m.matchId)}.html`)}">${esc(m.opponent)}</a>${m.endedAt ? '' : ' <span class="tag">live</span>'}</td>
    <td class="score">${sc.us}–${sc.them}</td><td>${m.endedAt ? `<span class="chip ${outcome}">${outcome}</span>` : ''}</td></tr>`;
}

function squad(model, season, path) {
  const s = season.latest;
  const players = [...(s.squad || [])].sort((a, b) => totalApps(b) - totalApps(a) || a.name.localeCompare(b.name));
  const cols = [
    ['name', 'Player', 's'], ['pos', 'Pos', 's'], ['age', 'Age', 'n'], ['apps', 'Apps', 'n'], ['goals', 'G', 'n'], ['assists', 'A', 'n'],
    ['rating', 'Rating', 'n'], ['mins', 'Mins', 'n'], ['value', 'Value', 'n'], ['contract', 'Contract', 's'],
  ];
  const cells = (p) => {
    const rating = p.avgRating;
    return {
      name: [p.name, playerLink(path, season, p), 'grow'],
      pos: [p.position || '', dash(p.position), 'muted'],
      age: [p.age ?? '', dash(p.age)],
      apps: [totalApps(p), p.apps == null ? '–' : `${p.apps}${p.subApps ? ` <small>(${p.subApps})</small>` : ''}`],
      goals: [p.goals ?? '', dash(p.goals)],
      assists: [p.assists ?? '', dash(p.assists)],
      rating: [rating ?? '', rating != null ? rating.toFixed(2) : '–'],
      mins: [p.mins ?? '', p.mins != null ? p.mins.toLocaleString('en-GB') : '–'],
      value: [p.value?.min ?? '', dash(fmtMoneyRange(p.value)), 'nowrap'],
      contract: [p.contractEnd || '', p.contractEnd ? fmtDate(p.contractEnd, { weekday: false }) : '–', 'nowrap'],
    };
  };
  const all = players.map((p) => ({ p, c: cells(p) }));
  const shown = cols.filter(([k]) => k === 'name' || all.some(({ c }) => c[k][0] !== ''));
  const row = ({ p, c }) => `<tr data-group="${posGroup(p)}" data-name="${esc(String(p.name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase())}">
      ${shown.map(([k]) => `<td data-v="${esc(c[k][0])}"${c[k][2] ? ` class="${c[k][2]}"` : ''}>${c[k][1]}</td>`).join('')}
    </tr>`;
  const body = `<h1 class="page-title">Squad <small>${esc(season.label)}</small></h1>
  <div class="filters">
    <input type="search" placeholder="Search players" data-squad-search aria-label="Search players">
    <div class="chips-row" role="group" aria-label="Position">${['All', 'GK', 'DEF', 'MID', 'ATT'].map((g, i) => `<button type="button" data-group="${g}"${i ? '' : ' class="on"'}>${g === 'All' ? 'All' : g}</button>`).join('')}</div>
  </div>
  <div class="scroll"><table class="data sortable" data-squad>
    <thead><tr>${shown.map(([k, label, t]) => `<th data-key="${k}" data-type="${t}" scope="col"><button type="button">${label}</button></th>`).join('')}</tr></thead>
    <tbody>${all.map(row).join('')}</tbody>
  </table></div>
  <p class="muted small">${plural(players.length, 'player')}. Apps in brackets are off the bench. Tap a column to sort.</p>`;
  return layout(model, { path, title: `Squad ${season.current ? '' : season.label}`.trim(), season, active: 'squad', body });
}

function player(model, season, path, id) {
  const s = season.latest;
  const p = (s.squad || []).find((x) => x.id === id);
  if (!p) return null;
  const gk = posGroup(p) === 'GK';
  const tiles = [
    ['Apps', p.apps == null ? null : `${p.apps}${p.subApps ? ` (${p.subApps})` : ''}`],
    gk ? ['Clean sheets', p.cleanSheets] : ['Goals', p.goals],
    ['Assists', p.assists], ['Rating', p.avgRating != null ? p.avgRating.toFixed(2) : null],
    ['Minutes', p.mins != null ? p.mins.toLocaleString('en-GB') : null], ['Player of the match', p.pom],
  ].filter(([, v]) => v != null);
  const info = [
    ['Position', p.position], ['Best role', p.bestRole], ['Age', p.age], ['Nationality', p.nationality],
    ['Value', fmtMoneyRange(p.value)], ['Contract until', p.contractEnd ? fmtDate(p.contractEnd, { weekday: false }) : null],
  ].filter(([, v]) => v != null && v !== '');
  const lines = playerLines(s, p.id, { max: 4 }).filter((l) => !/^Valued at/.test(l));
  const ranks = playerRanks(s, p.id).slice(0, 8);
  const chantLines = ((model.chants[p.id] || {}).chants || []).filter((l) => typeof l === 'string' && l.trim())
    .map((l) => fill(l, p, model.club.nickname));

  // Goals and assists logged on stream, every season.
  const logged = [];
  for (const m of model.matches) {
    for (const e of m.events || []) {
      if (e.side !== 'us') continue;
      if (e.scorerId === p.id && !e.ownGoal) logged.push({ m, e, role: 'Goal' });
      else if (e.assisterId === p.id) logged.push({ m, e, role: 'Assist' });
    }
  }
  logged.sort((a, b) => String(b.m.date).localeCompare(String(a.m.date)));

  // Trend charts across this season's updates (stats reset each season; other seasons are below).
  const history = season.snapshots
    .map((snap) => ({ snap, q: (snap.squad || []).find((x) => x.id === p.id) })).filter((x) => x.q);
  let charts;
  if (history.length < 2) {
    charts = empty('Charts fill in as you record more updates: each video adds a point.');
  } else {
    const pts = (f, fmt = (v) => v) => history.map(({ snap, q }, i) => ({ x: i + 1, y: f(q), tip: `${fmtDate(snap.meta.inGameDate, { weekday: false })}: ${fmt(f(q))}` })).filter((d) => d.y != null);
    const block = (title, opts) => (opts.series.some((x) => x.points.length) ? `<div><h3>${esc(title)}</h3>${lineChart({ xTitle: 'Update', ...opts })}</div>` : '');
    const ratings = pts((q) => q.avgRating ?? null);
    const rv = ratings.map((d) => d.y);
    charts = `<div class="charts">
      ${block('Goals and assists', { series: [{ name: 'Goals', points: pts((q) => q.goals ?? null) }, { name: 'Assists', points: pts((q) => q.assists ?? null) }], yMin: 0, yFormat: (v) => String(Math.round(v)), label: `${p.name} goals and assists by update` })}
      ${block('Average rating', { series: [{ name: 'Rating', points: ratings }], ...(rv.length ? { yMin: Math.floor(Math.min(...rv) * 2 - 1) / 2, yMax: Math.ceil(Math.max(...rv) * 2 + 1) / 2 } : {}), yFormat: (v) => v.toFixed(1), label: `${p.name} average rating by update` })}
      ${block('Minutes', { series: [{ name: 'Minutes', points: pts((q) => q.mins ?? null) }], yMin: 0, yFormat: (v) => String(Math.round(v)), label: `${p.name} minutes by update` })}
      ${block('Appearances', { series: [{ name: 'Appearances', points: pts((q) => (q.apps == null ? null : totalApps(q))) }], yMin: 0, yFormat: (v) => String(Math.round(v)), label: `${p.name} appearances by update` })}
    </div>`;
  }

  const career = model.seasons.map((x) => ({ x, q: (x.latest.squad || []).find((y) => y.id === p.id) })).filter((r) => r.q);
  const body = `<section class="hero player-hero">
    <div class="hero-main"><div class="kicker">${esc(p.position || '')}</div><h1>${esc(p.name)}</h1>
    <div class="hero-line">${[p.age != null ? `${p.age} years old` : null, p.nationality].filter(Boolean).map(esc).join(' · ')}</div></div>
  </section>
  <div class="tiles">${tiles.map(([k, v]) => `<div class="tile"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join('')}</div>
  <div class="grid">
    ${section('Season so far', `${lines.length ? `<ul class="bullets">${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}<dl class="info">${info.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`)}
    ${section('League rankings', ranks.length ? `<ul class="ranks">${ranks.map((r) => `<li><b>${r.tied ? '=' : ''}${ord(r.rank)}</b><span class="grow">${esc(r.label)}</span><span>${esc(r.value)}</span></li>`).join('')}</ul>` : empty('Not in the league top lists yet.'))}
    ${section('Chant', chantLines.length ? `<ul class="chants">${chantLines.map((l) => `<li>♪ ${esc(l)}</li>`).join('')}</ul><p class="muted small">Type !${esc(surname(p.name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(' ').pop())} in chat to sing it on stream.</p>` : empty('No chant yet.'))}
    ${section('Logged on stream', logged.length ? `<table class="list">${logged.map(({ m, e, role }) => `<tr><td class="date">${fmtDate(m.date, { year: false })}</td><td class="grow"><a href="${rel(path, `matches/${encodeURIComponent(m.matchId)}.html`)}">${m.venue === 'A' ? 'at' : 'v'} ${esc(m.opponent)}</a></td><td>${esc(role)}</td><td class="score">${e.minute ? `${esc(e.minute)}'` : ''}</td></tr>`).join('')}</table>` : empty('No goals or assists logged on stream yet.'))}
  </div>
  ${section('Over time', charts)}
  ${career.length > 1 ? section('Seasons at the club', `<table class="data"><thead><tr><th>Season</th><th>Apps</th><th>G</th><th>A</th><th>Rating</th></tr></thead><tbody>${career.map(({ x, q }) => `<tr><td><a href="${rel(path, `${base(x)}players/${encodeURIComponent(p.id)}.html`)}">${esc(x.label)}</a></td><td>${totalApps(q)}</td><td>${dash(q.goals)}</td><td>${dash(q.assists)}</td><td>${q.avgRating != null ? q.avgRating.toFixed(2) : '–'}</td></tr>`).join('')}</tbody></table>`) : ''}`;
  return layout(model, { path, title: p.name, season, active: 'squad', body, description: `${p.name}: ${lines[0] || ''}` });
}

function table(model, season, path, zones) {
  const s = season.latest;
  const rows = s.table || [];
  const size = rows.length || 22;
  const z = zones || {};
  const zoneOf = (pos) => (pos <= (z.promotion || 0) ? 'promo' : z.playoff && pos >= z.playoff[0] && pos <= z.playoff[1] ? 'playoff' : z.relegation && pos > size - z.relegation ? 'releg' : '');
  const status = s.tableStatus;

  // Our position over the season: table log entries (video, full time, scans) + every update.
  const posPts = new Map();
  for (const snap of season.snapshots) if (snap.club?.pos != null && snap.club?.played != null) posPts.set(snap.club.played, { y: snap.club.pos, tip: `${ord(snap.club.pos)} after ${snap.club.played} games (update ${fmtDate(snap.meta.inGameDate, { weekday: false })})` });
  for (const e of season.tableLog) if (e.ourPos != null && e.played != null) posPts.set(e.played, { y: e.ourPos, tip: `${ord(e.ourPos)} after ${e.played} games${e.provisional ? ' (provisional)' : ''} · ${e.source === 'ft' ? 'full time on stream' : e.source === 'scan' ? 'table scan' : 'video'}` });
  const posSeries = [...posPts.entries()].map(([x, v]) => ({ x, ...v }));
  const bands = [];
  if (z.playoff) bands.push({ y: z.playoff[1] + 0.5, label: 'Play-off places', cls: 'good' });
  if (z.relegation) bands.push({ y: size - z.relegation + 0.5, label: 'Relegation', cls: 'bad' });
  const posChart = posSeries.length >= 2
    ? lineChart({ series: [{ name: 'Position', points: posSeries }], yMin: 1, yMax: size, invert: true, bands, xTitle: 'Games played', yTitle: 'Position', yFormat: (v) => String(Math.round(v)), label: 'League position over the season' })
    : `${posSeries.length ? `<p class="big-note">${ord(posSeries[0].y)} after ${posSeries[0].x} games.</p>` : ''}${empty('The position chart fills in as the season goes: each video update, full time on stream and table scan adds a point.')}`;

  // Points race from the league results read so far.
  const comp = s.meta?.competition;
  const league = competitive(s.results).filter((r) => !comp || r.competition === comp).sort(byDate);
  let acc = 0;
  const ptsSeries = league.map((r, i) => {
    acc += r.outcome === 'W' ? 3 : r.outcome === 'D' ? 1 : 0;
    return { x: i + 1, y: acc, tip: `Game ${i + 1}: ${r.score.us}–${r.score.them} ${r.venue === 'A' ? 'at' : 'v'} ${r.opponent} (${acc} pts)` };
  });
  const ptsChart = ptsSeries.length >= 2
    ? lineChart({ series: [{ name: 'Points', points: ptsSeries }, { name: 'Play-off pace (1.6 a game)', cls: 'pace', points: [{ x: 1, y: 1.6 }, { x: ptsSeries.length, y: +(ptsSeries.length * 1.6).toFixed(1) }] }], yMin: 0, xTitle: 'League game', yTitle: 'Points', label: 'Points over the season' })
    : empty('Not enough league results yet.');

  const body = `<h1 class="page-title">${esc(comp || 'League table')} <small>${esc(season.label)}</small>${status?.provisional ? ' <span class="tag">provisional</span>' : ''}</h1>
  ${status?.provisional ? `<p class="muted">Updated after full time on stream: other results this round aren't in yet.</p>` : ''}
  ${rows.length ? `<div class="scroll"><table class="data league">
    <thead><tr><th>#</th><th class="l">Team</th><th>P</th><th>W</th><th>D</th><th>L</th><th>GF</th><th>GA</th><th>GD</th><th>Pts</th><th class="hide-sm">Form</th></tr></thead>
    <tbody>${rows.map((r) => `<tr class="${r.ours ? 'ours' : ''} ${zoneOf(r.pos)}"><td class="pos">${r.pos}</td><td class="l grow">${esc(r.team)}</td><td>${dash(r.played)}</td><td>${dash(r.w)}</td><td>${dash(r.d)}</td><td>${dash(r.l)}</td><td>${dash(r.gf)}</td><td>${dash(r.ga)}</td><td>${r.gd > 0 ? '+' : ''}${dash(r.gd)}</td><td class="pts">${dash(r.pts)}</td><td class="hide-sm">${chips(r.form || [])}</td></tr>`).join('')}</tbody>
  </table></div>
  <p class="legend-row"><span class="key promo">Promotion</span><span class="key playoff">Play-offs</span><span class="key releg">Relegation</span></p>` : empty('No table read yet.')}
  <div class="grid">
    ${section('Our position', posChart)}
    ${section('Points race', ptsChart)}
  </div>`;
  return layout(model, { path, title: `Table ${season.current ? '' : season.label}`.trim(), season, active: 'table', body });
}

function fixtures(model, season, path) {
  const s = season.latest;
  const results = [...(s.results || [])].filter((r) => r.score).sort(byDate);
  const upcoming = season.current ? [...(s.fixtures || [])].sort(byDate) : [];
  const comps = [...new Set(results.map((r) => r.competition).filter(Boolean))];
  const summary = comps.map((c) => {
    const rs = results.filter((r) => r.competition === c);
    const w = rs.filter((r) => r.outcome === 'W').length;
    const d = rs.filter((r) => r.outcome === 'D').length;
    return `${esc(c)}: W${w} D${d} L${rs.length - w - d}`;
  }).join(' · ');
  const body = `<h1 class="page-title">Fixtures &amp; results <small>${esc(season.label)}</small></h1>
  ${summary ? `<p class="muted">${summary}</p>` : ''}
  ${section('Results', results.length ? `<div class="scroll"><table class="list">${results.map((r) => resultRow(path, r)).join('')}</table></div>` : empty('No results yet.'))}
  ${season.current ? section('Still to play', upcoming.length ? `<table class="list">${upcoming.map((f) => `<tr><td class="date">${fmtDate(f.date, { year: false })}</td><td class="comp">${esc(f.competition || '')}</td><td class="ha">${esc(f.venue)}</td><td class="grow">${esc(f.opponent)}</td><td class="score">${esc(f.time || '')}</td></tr>`).join('')}</table>` : empty('No fixtures read yet.')) : ''}`;
  return layout(model, { path, title: `Fixtures ${season.current ? '' : season.label}`.trim(), season, active: 'fixtures', body });
}

/** Every match with a page: results from each season's latest update plus the stream match log. */
function allMatches(model) {
  const map = new Map();
  for (const season of model.seasons) {
    for (const r of season.latest.results || []) {
      if (!r.score) continue;
      const id = matchSlug(r);
      if (!map.has(id)) map.set(id, { id, result: r, season, log: null });
    }
  }
  for (const m of model.matches) {
    const season = model.seasons.find((x) => x.matches.includes(m)) || model.current;
    const cur = map.get(m.matchId) || { id: m.matchId, result: null, season };
    map.set(m.matchId, { ...cur, log: m });
  }
  return map;
}

function match(model, path, id, matches) {
  const item = (matches || allMatches(model)).get(id);
  if (!item) return null;
  const { result: r, log: m, season } = item;
  const info = r || m;
  const score = r?.score || (m ? (m.final || streamScore(m)) : null);
  const us = model.club.nickname;
  const home = info.venue === 'A' ? info.opponent : us;
  const away = info.venue === 'A' ? us : info.opponent;
  const hs = score ? (info.venue === 'A' ? score.them : score.us) : null;
  const as = score ? (info.venue === 'A' ? score.us : score.them) : null;
  const outcome = score ? (score.us > score.them ? 'W' : score.us < score.them ? 'L' : 'D') : null;

  let goals = '';
  if (m && (m.events || []).length) {
    const evs = [...m.events].filter((e) => e.type === 'goal');
    goals = `<ul class="goals">${evs.map((e) => {
      if (e.side === 'them') return `<li class="them"><span class="min">${e.minute ? `${esc(e.minute)}'` : ''}</span><span>${esc(info.opponent)} goal</span></li>`;
      const p = (season?.latest?.squad || []).find((x) => x.id === e.scorerId);
      const a = (season?.latest?.squad || []).find((x) => x.id === e.assisterId);
      const who = e.ownGoal ? `Own goal${e.scorer ? ` (${esc(e.scorer)})` : ''}` : p ? playerLink(path, season, p) : esc(e.scorer || `${us} goal`);
      return `<li class="us"><span class="min">${e.minute ? `${esc(e.minute)}'` : ''}</span><span>${who}${a ? ` <small>assist ${playerLink(path, season, a, a.name)}</small>` : e.assister ? ` <small>assist ${esc(e.assister)}</small>` : ''}</span></li>`;
    }).join('')}</ul>`;
  } else if (r?.scorers?.length) {
    goals = `<ul class="goals">${r.scorers.map((g) => {
      const p = g.playerId ? (season?.latest?.squad || []).find((x) => x.id === g.playerId) : playerByName(season, g.name);
      return `<li class="us"><span class="min">${g.minute ? `${esc(g.minute)}'` : ''}</span><span>${p ? playerLink(path, season, p) : esc(g.name)}${g.ownGoal ? ' (og)' : ''}</span></li>`;
    }).join('')}</ul>`;
  }
  const source = m ? `Logged live on stream${m.startedAt ? ` on ${fmtStamp(m.startedAt)}` : ''}${m.endedAt ? '' : ' (still in progress)'}.`
    : 'Read from the save. Goals are only listed for matches played on stream.';
  const body = `<section class="scoreline">
    <div class="kicker">${esc(info.competition || '')} · ${fmtDate(info.date)}</div>
    <div class="sl"><span class="team ${info.venue === 'A' ? '' : 'us'}">${esc(home)}</span><span class="nums">${hs ?? '–'}<i>–</i>${as ?? '–'}</span><span class="team ${info.venue === 'A' ? 'us' : ''}">${esc(away)}</span></div>
    ${outcome ? `<div><span class="chip ${outcome}">${outcome === 'W' ? 'Win' : outcome === 'L' ? 'Defeat' : 'Draw'}</span>${r?.note ? ` <span class="muted">${esc(r.note)}</span>` : ''}</div>` : ''}
  </section>
  ${section('Goals', goals || empty(m ? 'No goals logged.' : 'No goal log for this match.'))}
  <p class="muted small">${esc(source)}</p>
  ${season ? `<p><a href="${rel(path, `${base(season)}fixtures.html`)}">← All fixtures ${esc(season.label)}</a></p>` : ''}`;
  return layout(model, { path, title: `${home} ${hs ?? ''}–${as ?? ''} ${away}`, season, active: 'fixtures', body });
}

// ---------------------------------------------------------------- records

const THRESHOLDS = { goals: [5, 10, 15, 20, 25, 30, 40, 50], apps: [10, 20, 30, 40, 50], assists: [5, 10, 15, 20] };

function milestones(model) {
  const out = [];
  for (const season of model.seasons) {
    for (let i = 1; i < season.snapshots.length; i++) {
      const prev = new Map((season.snapshots[i - 1].squad || []).map((p) => [p.id, p]));
      const snap = season.snapshots[i];
      for (const p of snap.squad || []) {
        const q = prev.get(p.id);
        if (!q) continue;
        for (const [field, list] of Object.entries(THRESHOLDS)) {
          const a = field === 'apps' ? totalApps(q) : q[field] ?? 0;
          const b = field === 'apps' ? totalApps(p) : p[field] ?? 0;
          for (const t of list) if (a < t && b >= t) out.push({ season, date: snap.meta.inGameDate, p, text: `${t} ${field === 'apps' ? 'appearances' : field} this season` });
        }
      }
    }
  }
  return out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

function records(model) {
  const path = 'records.html';
  const cur = model.current;
  // Season-by-season.
  const seasonRows = model.seasons.map((x) => {
    const c = x.latest.club || {};
    const top = leaders(x, 'goals', 1)[0];
    return `<tr><td><a href="${rel(path, `${base(x)}index.html`)}">${esc(x.label)}</a>${x.current ? ' <small>(so far)</small>' : ''}</td><td>${c.pos != null ? ord(c.pos) : '–'}</td><td>${dash(c.pts)}</td><td class="nowrap">${c.w != null ? `${c.w}-${c.d}-${c.l}` : '–'}</td><td class="nowrap">${c.gf != null ? `${c.gf}–${c.ga}` : '–'}</td><td>${top ? `${playerLink(path, x, top)} (${top.goals})` : '–'}</td></tr>`;
  }).join('');

  // All-time totals: each season's latest numbers, added up per player.
  const totals = new Map();
  for (const x of model.seasons) {
    for (const p of x.latest.squad || []) {
      const t = totals.get(p.id) || { id: p.id, name: p.name, goals: 0, assists: 0, apps: 0, seasons: 0, season: x };
      t.goals += p.goals ?? 0; t.assists += p.assists ?? 0; t.apps += totalApps(p); t.seasons += 1;
      if (x.current || !t.season.current) t.season = x;
      t.name = x.current ? p.name : t.name;
      totals.set(p.id, t);
    }
  }
  const top = (field) => [...totals.values()].filter((t) => t[field] > 0).sort((a, b) => b[field] - a[field] || a.name.localeCompare(b.name)).slice(0, 10);
  const totalList = (field) => {
    const rows = top(field);
    return rows.length ? `<ol class="leaders">${rows.map((t) => `<li><span class="grow">${playerLink(path, t.season, { id: t.id }, t.name)}${model.seasons.length > 1 ? ` <small>${plural(t.seasons, 'season')}</small>` : ''}</span><b>${t[field]}</b></li>`).join('')}</ol>` : empty('Nothing yet.');
  };

  // Biggest wins and heaviest defeats (competitive games, every season).
  const seen = new Set();
  const comp = [];
  for (const x of model.seasons) for (const r of competitive(x.latest.results || [])) { const id = matchSlug(r); if (!seen.has(id)) { seen.add(id); comp.push(r); } }
  const margin = (r) => r.score.us - r.score.them;
  const wins = comp.filter((r) => margin(r) > 0).sort((a, b) => margin(b) - margin(a) || b.score.us - a.score.us || byDate(b, a)).slice(0, 5);
  const losses = comp.filter((r) => margin(r) < 0).sort((a, b) => margin(a) - margin(b) || b.score.them - a.score.them || byDate(b, a)).slice(0, 5);

  // Transfers seen in any update.
  const tseen = new Set();
  const transfers = [];
  for (const x of model.seasons) for (const snap of x.snapshots) for (const t of snap.transfers || []) {
    const k = `${t.date}|${t.player}|${t.direction}`;
    if (!tseen.has(k)) { tseen.add(k); transfers.push(t); }
  }
  transfers.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const fee = (t) => (typeof t.fee === 'number' ? fmtMoney(t.fee) : t.fee?.min != null ? fmtMoneyRange(t.fee) : t.fee || '–');

  // Goals logged on stream.
  const streamGoals = new Map();
  for (const m of model.matches) for (const e of m.events || []) if (e.side === 'us' && !e.ownGoal && (e.scorerId || e.scorer)) {
    const k = e.scorerId || e.scorer;
    const t = streamGoals.get(k) || { id: e.scorerId, name: e.scorer || e.scorerId, n: 0 };
    t.n += 1;
    streamGoals.set(k, t);
  }
  const sg = [...streamGoals.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).slice(0, 10);
  const ms = milestones(model).slice(0, 15);
  const upcoming = model.facts.filter((f) => f.category === 'milestone').slice(0, 6);

  const body = `<h1 class="page-title">Records</h1>
  ${section('Season by season', `<div class="scroll"><table class="data"><thead><tr><th>Season</th><th>Pos</th><th>Pts</th><th>W-D-L</th><th>Goals</th><th class="l">Top scorer</th></tr></thead><tbody>${seasonRows}</tbody></table></div>`)}
  <div class="grid">
    ${section('Top scorers, all time', totalList('goals'))}
    ${section('Top assists, all time', totalList('assists'))}
    ${section('Most appearances, all time', totalList('apps'))}
    ${section('Goals logged on stream', sg.length ? `<ol class="leaders">${sg.map((t) => {
      const p = t.id && (cur?.latest?.squad || []).find((x) => x.id === t.id);
      return `<li><span class="grow">${p ? playerLink(path, cur, p) : esc(t.name)}</span><b>${t.n}</b></li>`;
    }).join('')}</ol>` : empty('No goals logged on stream yet.'))}
    ${section('Biggest wins', wins.length ? `<table class="list">${wins.map((r) => resultRow(path, r)).join('')}</table>` : empty('No wins yet.'))}
    ${section('Heaviest defeats', losses.length ? `<table class="list">${losses.map((r) => resultRow(path, r)).join('')}</table>` : empty('No defeats. Long may it last.'))}
    ${section('Milestones', `${ms.length ? `<ul class="bullets">${ms.map((x) => `<li>${playerLink(path, x.season, x.p)}: ${esc(x.text)} <small class="muted">(by ${fmtDate(x.date, { weekday: false })})</small></li>`).join('')}</ul>` : empty('Milestones reached between updates show here.')}${upcoming.length ? `<h3>Coming up</h3><ul class="bullets">${upcoming.map((f) => `<li>${esc(f.text)}</li>`).join('')}</ul>` : ''}`)}
    ${section('Transfers', transfers.length ? `<table class="list">${transfers.map((t) => `<tr><td class="date">${fmtDate(t.date, { weekday: false })}</td><td>${t.direction === 'out' ? '<span class="chip L">OUT</span>' : '<span class="chip W">IN</span>'}</td><td class="grow">${esc(t.player)} <small class="muted">${t.direction === 'out' ? 'to' : 'from'} ${esc(t.club || '')}</small></td><td class="score">${esc(fee(t))}</td></tr>`).join('')}</table>` : empty('No transfers recorded yet: they appear when a walkthrough video shows the transfers screen.'))}
  </div>`;
  return layout(model, { path, title: 'Records', active: 'records', body });
}

// ---------------------------------------------------------------- stream log

function streamLog(model) {
  const path = 'log.html';
  const entries = [];
  const allSnaps = model.seasons.slice().reverse().flatMap((x) => x.snapshots.map((snap) => ({ snap, season: x })));
  allSnaps.forEach(({ snap, season }, i) => {
    const prev = i ? allSnaps[i - 1].snap : null;
    const c = snap.club || {};
    entries.push({
      at: snap.meta.updatedAt || snap.meta.inGameDate,
      kind: 'update',
      html: `<h3>Video update <small>· in game ${fmtDate(snap.meta.inGameDate)}${season ? ` · ${esc(season.label)}` : ''}</small></h3>
        <p>${c.pos != null ? `${ord(c.pos)}, ${c.pts} pts from ${plural(c.played ?? 0, 'game')}` : ''}${c.form?.length ? ` · form ${chips(c.form)}` : ''}</p>
        ${prev ? `<ul class="bullets">${changeLines(prev, snap).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : '<p class="muted">First update in the hub.</p>'}`,
    });
  });
  for (const m of model.matches) {
    const sc = m.final || streamScore(m);
    const goals = (m.events || []).filter((e) => e.side === 'us' && e.type === 'goal').map((e) => `${e.ownGoal ? 'og' : surname(e.scorer || '') || 'goal'}${e.minute ? ` ${e.minute}'` : ''}`);
    entries.push({
      at: m.startedAt || m.date,
      kind: 'match',
      html: `<h3>Match: <a href="${rel(path, `matches/${encodeURIComponent(m.matchId)}.html`)}">${esc(model.club.nickname)} ${sc.us}–${sc.them} ${esc(m.opponent)}</a> <small>· ${esc(m.competition || '')} · in game ${fmtDate(m.date, { weekday: false })}</small></h3>
        ${goals.length ? `<p class="muted">${esc(goals.join(', '))}</p>` : ''}`,
    });
  }
  entries.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const groups = [];
  for (const e of entries) {
    const day = String(e.at).slice(0, 10);
    if (!groups.length || groups[groups.length - 1].day !== day) groups.push({ day, items: [] });
    groups[groups.length - 1].items.push(e);
  }
  const body = `<h1 class="page-title">Stream log</h1>
  <p class="muted">Every video update and every match played on stream, newest first.</p>
  ${groups.length ? groups.map((g) => `<section class="card log-day"><h2>${fmtDate(g.day)}</h2>${g.items.map((e) => `<div class="log-item ${e.kind}">${e.html}</div>`).join('')}</section>`).join('') : empty('Nothing logged yet.')}`;
  return layout(model, { path, title: 'Stream log', active: 'log', body });
}

// ---------------------------------------------------------------- routing

function seasonPages(season) {
  const b = base(season);
  return [`${b}index.html`, `${b}squad.html`, `${b}table.html`, `${b}fixtures.html`,
    ...(season.latest.squad || []).map((p) => `${b}players/${encodeURIComponent(p.id)}.html`)];
}

function listPaths(model) {
  if (!model.current) return ['index.html'];
  const paths = model.seasons.flatMap(seasonPages);
  for (const id of allMatches(model).keys()) paths.push(`matches/${encodeURIComponent(id)}.html`);
  paths.push('records.html', 'log.html');
  return paths;
}

function noData(model, path) {
  return layout(model, { path, title: 'No data yet', active: 'home', body: `<section class="card"><h1>No data yet</h1><p>Record a walkthrough video of your save and run <code>/update-from-video</code> in Claude Code. The hub builds itself from the result.</p></section>` });
}

/** HTML for a hub path ('' or 'index.html', 'squad.html', 'players/x.html', …), or null if there's no such page. */
function renderPath(model, rawPath, { zones } = {}) {
  let p = String(rawPath || '').replace(/^\/+/, '');
  if (p === '' || p.endsWith('/')) p += 'index.html';
  if (!/\.html$/.test(p)) return null;
  if (!model.current) return p === 'index.html' ? noData(model, p) : null;
  if (p === 'records.html') return records(model);
  if (p === 'log.html') return streamLog(model);
  let m = /^matches\/([^/]+)\.html$/.exec(p);
  if (m) return match(model, p, decodeURIComponent(m[1]));
  let season = model.current;
  let rest = p;
  m = /^seasons\/([^/]+)\/(.+)$/.exec(p);
  if (m) {
    season = model.seasons.find((x) => x.slug === m[1] && !x.current);
    if (!season) return null;
    rest = m[2];
  }
  if (rest === 'index.html') return home(model, season, p);
  if (rest === 'squad.html') return squad(model, season, p);
  if (rest === 'table.html') return table(model, season, p, zones);
  if (rest === 'fixtures.html') return fixtures(model, season, p);
  m = /^players\/([^/]+)\.html$/.exec(rest);
  if (m) return player(model, season, p, decodeURIComponent(m[1]));
  return null;
}

module.exports = { renderPath, listPaths, rel, allMatches, changeLines, milestones, posGroup };
