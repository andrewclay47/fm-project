'use strict';
// Human-readable "what changed" summary between two snapshots → data/changes.md

function ord(n) {
  if (n == null) return '?';
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function diffSnapshots(prev, cur) {
  const out = { club: [], results: [], players: [], table: [], squadIn: [], squadOut: [], news: [], firstRun: !prev, seasonChanged: false };
  if (!prev) return out;
  if (prev.meta?.season !== cur.meta?.season) out.seasonChanged = true;

  const pc = prev.club || {};
  const cc = cur.club || {};
  if (pc.pos != null && cc.pos != null && pc.pos !== cc.pos) out.club.push({ kind: 'pos', from: pc.pos, to: cc.pos });
  if (pc.pts != null && cc.pts != null && cc.pts !== pc.pts) out.club.push({ kind: 'pts', from: pc.pts, to: cc.pts });

  const seen = new Set((prev.results || []).map((r) => `${r.date}|${r.opponent}`));
  out.results = (cur.results || []).filter((r) => !seen.has(`${r.date}|${r.opponent}`));

  const prevById = new Map((prev.squad || []).map((p) => [p.id, p]));
  const curIds = new Set((cur.squad || []).map((p) => p.id));
  for (const p of cur.squad || []) {
    const o = prevById.get(p.id);
    if (!o) { out.squadIn.push(p); continue; }
    const d = {};
    for (const f of ['goals', 'assists', 'apps', 'subApps', 'mins', 'pom', 'cleanSheets']) {
      if (typeof p[f] === 'number' && typeof o[f] === 'number' && p[f] !== o[f]) d[f] = p[f] - o[f];
    }
    if (typeof p.avgRating === 'number' && typeof o.avgRating === 'number' && Math.abs(p.avgRating - o.avgRating) >= 0.01) d.avgRating = +(p.avgRating - o.avgRating).toFixed(2);
    if (Object.keys(d).length) out.players.push({ id: p.id, name: p.name, delta: d, now: p });
  }
  for (const p of prev.squad || []) if (!curIds.has(p.id)) out.squadOut.push(p);

  const prevPos = new Map((prev.table || []).map((r) => [r.team, r.pos]));
  for (const r of cur.table || []) {
    const was = prevPos.get(r.team);
    if (was != null && was !== r.pos) out.table.push({ team: r.team, from: was, to: r.pos, ours: r.ours });
  }
  const oldNews = new Set((prev.news || []).map((n) => n.headline));
  out.news = (cur.news || []).filter((n) => !oldNews.has(n.headline));
  return out;
}

function renderChanges(prev, cur, flags) {
  const d = diffSnapshots(prev, cur);
  const L = [];
  const m = cur.meta || {};
  L.push(`# Changes: ${m.inGameDate || '?'} (season ${m.season || '?'})`);
  L.push('');
  L.push(`Updated ${m.updatedAt ? m.updatedAt.replace('T', ' ').slice(0, 16) : '?'} from \`${m.videoFile || 'unknown video'}\`.`);
  if (prev) L.push(`Previous snapshot: ${prev.meta?.inGameDate || '?'} (season ${prev.meta?.season || '?'}).`);
  L.push('');

  const c = cur.club || {};
  L.push('## Club');
  L.push(`- ${c.name}: **${ord(c.pos)}**, ${c.pts ?? '?'} pts from ${c.played ?? '?'} (W${c.w ?? '?'} D${c.d ?? '?'} L${c.l ?? '?'}, ${c.gf ?? '?'}–${c.ga ?? '?'})`);
  if (c.form?.length) L.push(`- Form (last ${c.form.length}): ${c.form.join(' ')}`);
  if (c.nextFixture) L.push(`- Next: ${c.nextFixture.opponent} (${c.nextFixture.venue}) on ${c.nextFixture.date}, ${c.nextFixture.competition || ''}`);
  L.push('');

  if (d.firstRun) {
    L.push('_First snapshot: nothing to compare against yet._');
    L.push('');
  } else {
    if (d.seasonChanged) L.push(`**New season:** ${prev.meta.season} → ${cur.meta.season}. Season stats start from zero.\n`);
    L.push('## Since last update');
    for (const x of d.club) {
      if (x.kind === 'pos') L.push(`- League position ${ord(x.from)} → **${ord(x.to)}** (${x.to < x.from ? '▲' : '▼'}${Math.abs(x.to - x.from)})`);
      if (x.kind === 'pts') L.push(`- Points ${x.from} → ${x.to} (+${x.to - x.from})`);
    }
    if (d.results.length) {
      L.push(`- New results (${d.results.length}):`);
      for (const r of d.results) L.push(`  - ${r.date} ${r.venue === 'H' ? 'vs' : '@'} ${r.opponent}: **${r.outcome} ${r.score.us}–${r.score.them}** (${r.competition || ''})`);
    }
    const scorers = d.players.filter((p) => p.delta.goals > 0).sort((a, b) => b.delta.goals - a.delta.goals);
    if (scorers.length) L.push(`- Goals: ${scorers.map((p) => `${p.name} +${p.delta.goals} (${p.now.goals})`).join(', ')}`);
    const assisters = d.players.filter((p) => p.delta.assists > 0).sort((a, b) => b.delta.assists - a.delta.assists);
    if (assisters.length) L.push(`- Assists: ${assisters.map((p) => `${p.name} +${p.delta.assists} (${p.now.assists})`).join(', ')}`);
    if (d.squadIn.length) L.push(`- New in squad: ${d.squadIn.map((p) => p.name).join(', ')}`);
    if (d.squadOut.length) L.push(`- No longer in squad: ${d.squadOut.map((p) => p.name).join(', ')}`);
    const movers = d.table.filter((t) => !t.ours && Math.abs(t.to - t.from) >= 3);
    if (movers.length) L.push(`- Big table moves: ${movers.map((t) => `${t.team} ${ord(t.from)}→${ord(t.to)}`).join(', ')}`);
    if (d.news.length) L.push(`- New headlines: ${d.news.slice(0, 5).map((n) => `“${n.headline}”`).join('; ')}`);
    if (!d.club.length && !d.results.length && !d.players.length) L.push('- No stat changes detected.');
    L.push('');
  }

  const reads = m.screensRead || {};
  L.push('## Screens read');
  L.push(Object.entries(reads).map(([k, v]) => `${k} ×${v}`).join(', ') || 'none');
  const missing = ['squad', 'leagueTable', 'fixtures', 'playerStats', 'teamStats', 'tactics', 'portal', 'playerProfile', 'finances', 'transfers'].filter((k) => !reads[k]);
  if (missing.length) L.push(`\nNot in this video: ${missing.join(', ')}.`);
  L.push('');

  const errs = flags.filter((f) => f.severity === 'error');
  const warns = flags.filter((f) => f.severity === 'warn');
  const notes = flags.filter((f) => f.severity === 'info');
  const traces = flags.filter((f) => f.severity === 'trace');
  L.push(`## Flagged values (${errs.length} errors, ${warns.length} warnings, ${notes.length} notes)`);
  if (!flags.length) L.push('Nothing flagged.');
  const fmt = (f) => `- \`${f.path}\`: ${f.reason}${f.value != null ? `: \`${JSON.stringify(f.value).slice(0, 140)}\`` : ''}${f.frame ? ` _(${f.frame})_` : ''}`;
  if (errs.length) { L.push('\n### Errors (check before going live)'); errs.forEach((f) => L.push(fmt(f))); }
  if (warns.length) { L.push('\n### Warnings'); warns.forEach((f) => L.push(fmt(f))); }
  if (traces.length) L.push(`\n_${traces.length} low-level reader remarks (clipped rows, open menus) are in data/flags.json._`);
  if (notes.length) { L.push('\n### Notes'); notes.slice(0, 60).forEach((f) => L.push(fmt(f))); if (notes.length > 60) L.push(`- …and ${notes.length - 60} more in data/flags.json`); }
  L.push('');
  return L.join('\n');
}

module.exports = { diffSnapshots, renderChanges, ord };
