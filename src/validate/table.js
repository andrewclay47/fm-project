'use strict';
// League table checks, shared by video snapshots and table scans.
// validateTable(rows, opts) → problems [{ pos, team, field, severity, message, value }]
//
// opts.size          expected number of teams (22 in the Second Division)
// opts.strict        table scans: every number must be readable and the row count must match (error)
// opts.knownTeams    canonical names: anything else is an unknown team (error)
// opts.previous      last confirmed table: a team's P or Pts may not go down

const NUMS = ['played', 'w', 'd', 'l', 'pts'];
const GOALS = ['gf', 'ga', 'gd'];

function validateTable(rows, { size = 22, strict = false, knownTeams = null, previous = null } = {}) {
  const out = [];
  const t = rows || [];
  const add = (r, field, message, value, severity = 'error') => out.push({ pos: r?.pos ?? null, team: r?.team ?? null, field, severity, message, value });
  const known = knownTeams ? new Set(knownTeams) : null;
  const seen = new Map();
  const prev = new Map((previous || []).map((r) => [r.team, r]));

  t.forEach((r, i) => {
    const need = strict ? [...NUMS, ...GOALS] : NUMS;
    const unreadable = need.filter((f) => typeof r[f] !== 'number' || !Number.isFinite(r[f]));
    if (known && !known.has(r.team)) add(r, 'team', `"${r.team || '?'}" is not a team in this league`, r.team);
    if (r.team && seen.has(r.team)) add(r, 'team', `${r.team} is in the table twice (rows ${seen.get(r.team)} and ${r.pos})`, r.team);
    if (r.team) seen.set(r.team, r.pos);
    if (unreadable.length) {
      if (strict) for (const f of unreadable) add(r, f, `${f.toUpperCase()} could not be read`, r[f] ?? null);
      else add(r, null, 'Table row has unreadable numbers', r);
      if (unreadable.some((f) => NUMS.includes(f))) return;
    }
    if (r.pts !== 3 * r.w + r.d) add(r, 'pts', `Points ${r.pts} ≠ 3×${r.w} + ${r.d} = ${3 * r.w + r.d} (deduction, or a misread?)`, { pts: r.pts, w: r.w, d: r.d });
    if (r.played !== r.w + r.d + r.l) add(r, 'played', `Played ${r.played} ≠ W+D+L ${r.w + r.d + r.l}`, { played: r.played, w: r.w, d: r.d, l: r.l });
    if (typeof r.gf === 'number' && typeof r.ga === 'number' && typeof r.gd === 'number' && r.gd !== r.gf - r.ga) add(r, 'gd', `GD ${r.gd} ≠ ${r.gf} − ${r.ga}`, r.gd);
    if (r.pos !== i + 1) add(r, 'pos', `Table positions are not 1..N without gaps (expected ${i + 1})`, r.pos);
    if (i > 0 && typeof t[i - 1].pts === 'number' && t[i - 1].pts < r.pts) add(r, 'pts', `Has more points than the team above (${t[i - 1].team}, ${t[i - 1].pts})`, r.pts);
    if (r.form && r.form.length > 6) add(r, 'form', 'Form has more than 6 entries', r.form, 'warn');
    const old = prev.get(r.team);
    if (old) {
      if (typeof old.played === 'number' && r.played < old.played) add(r, 'played', `Played went down from ${old.played} to ${r.played}`, { previous: old.played, now: r.played });
      if (typeof old.pts === 'number' && r.pts < old.pts) add(r, 'pts', `Points went down from ${old.pts} to ${r.pts}`, { previous: old.pts, now: r.pts });
    }
  });
  if (size && t.length && t.length !== size) {
    out.push({ pos: null, team: null, field: null, severity: strict ? 'error' : 'warn', message: `Expected ${size} teams in the table, read ${t.length}`, value: t.length });
  }
  if (known && strict) {
    const missing = [...known].filter((x) => !seen.has(x));
    if (missing.length && missing.length <= 5) out.push({ pos: null, team: null, field: null, severity: 'error', message: `Missing from the scan: ${missing.join(', ')}`, value: missing });
  }
  return out;
}

/** Flag path in the style of validateSnapshot: "table.10(F.C. Andorra).pts". */
function problemPath(p) {
  if (p.pos == null && p.team == null) return 'table';
  const at = `table.${p.pos}(${p.team})`;
  return p.field && p.field !== 'pos' ? `${at}.${p.field}` : at;
}

module.exports = { validateTable, problemPath };
