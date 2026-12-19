'use strict';
// Merge raw per-frame extractions (see scripts/extract-spec.md) into one stream-data snapshot.
// Nothing here guesses: when frames disagree or a value can't be parsed, the value is left out
// (or the majority value is used) and a flag explains why.

const P = require('../lib/parse');
const { assignSlots, formationLabel } = require('../lib/formations');

function makeFlagger() {
  const flags = [];
  const flag = (path, value, reason, frame = null, severity = 'warn') =>
    flags.push({ path, value: value === undefined ? null : value, reason, frame, severity });
  return { flags, flag };
}

function isOurs(team, cfg) {
  const t = P.plain(team);
  if (!t) return false;
  const aliases = [cfg.name, ...(cfg.aliases || [])].map(P.plain);
  return aliases.includes(t) || t.replace(/^f ?c /, '') === 'andorra';
}

/** Most common non-null value. Returns { value, conflict, values }. */
const isCut = (v) => typeof v === 'string' && /…|\.\.\.$/.test(v);

function majority(entries) {
  const counts = new Map();
  const full = entries.filter((e) => e.value !== null && e.value !== undefined && !isCut(e.value));
  if (full.length && full.length < entries.filter((e) => e.value != null).length) entries = full;
  for (const { value } of entries) {
    if (value === null || value === undefined || value === '') continue;
    const key = JSON.stringify(value);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  if (!counts.size) return { value: null, conflict: false, values: [] };
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const tie = sorted.length > 1 && sorted[0][1] === sorted[1][1];
  return { value: JSON.parse(sorted[0][0]), conflict: sorted.length > 1, tie, values: sorted.map(([k, n]) => ({ value: JSON.parse(k), n })) };
}

// ---------------------------------------------------------------------------- squad

const SQUAD_HEADERS = [
  ['player', 'name'], ['name', 'name'], ['age', 'age'], ['best pos', 'bestPosition'], ['best r', 'bestRole'],
  ['transfer value', 'value'], ['value', 'value'], ['apps', 'apps'], ['appearances', 'apps'], ['goals', 'goals'], ['gls', 'goals'],
  ['assists', 'assists'], ['ast', 'assists'], ['average rating', 'avgRating'], ['av rat', 'avgRating'], ['avg rating', 'avgRating'],
  ['salary', 'salary'], ['wage', 'salary'], ['expires', 'contractEnd'], ['contract expires', 'contractEnd'], ['nation', 'nationality'],
  ['nat', 'nationality'], ['position', 'position'], ['mins', 'mins'], ['minutes', 'mins'], ['pom', 'pom'],
  ['player of the match', 'pom'], ['shutouts', 'cleanSheets'], ['clean sheets', 'cleanSheets'], ['inf', 'status'],
  ['selection', 'selection'], ['number', 'shirt'], ['no', 'shirt'],
];

function mapHeader(h) {
  const p = P.plain(h);
  if (!p) return null;
  const exact = SQUAD_HEADERS.find(([k]) => k === p);
  if (exact) return exact[1];
  // Truncated headers ("Average R…", "Shut…"): accept a unique prefix match of at least 3 chars.
  if (p.length >= 3) {
    const pre = SQUAD_HEADERS.filter(([k]) => k.startsWith(p));
    if (pre.length && new Set(pre.map(([, f]) => f)).size === 1) return pre[0][1];
  }
  return null;
}

function squadField(field, raw, opts) {
  switch (field) {
    case 'age': case 'goals': case 'assists': case 'mins': case 'pom': case 'cleanSheets': case 'shirt':
      return P.parseNum(raw) === null ? null : Math.round(P.parseNum(raw));
    case 'avgRating': return P.parseNum(raw);
    case 'value': case 'salary': return P.parseMoney(raw);
    case 'contractEnd': return P.parseDate(raw, opts);
    default: return raw === undefined ? null : raw;
  }
}

function mergeSquad(frames, cfg, flag) {
  const skipped = [];
  const players = new Map(); // plainName -> { name, fields: {field: [{value, frame}]}, extra: {} }
  for (const fr of frames) {
    for (const row of fr.data.rows || []) {
      const nameKey = Object.keys(row).find((k) => mapHeader(k) === 'name');
      const name = nameKey ? row[nameKey] : null;
      if (!name || /…|\.\.\./.test(name)) {
        if (name) skipped.push({ name, frame: fr.file });
        continue;
      }
      const key = P.plain(name);
      if (!players.has(key)) players.set(key, { name, fields: {}, extra: {} });
      const p = players.get(key);
      for (const [header, raw] of Object.entries(row)) {
        const field = mapHeader(header);
        if (field === 'name') continue;
        if (field === 'apps') {
          const a = P.parseApps(raw);
          (p.fields.apps ||= []).push({ value: a.apps, frame: fr.file });
          (p.fields.subApps ||= []).push({ value: a.subApps, frame: fr.file });
          continue;
        }
        if (field) {
          const value = squadField(field, raw, cfg);
          if (field === 'contractEnd' && raw && value === null) continue; // "6/30/20…" — another view usually has it
          if ((field === 'value' || field === 'salary') && value?.truncated) {
            (p.fields[`${field}Truncated`] ||= []).push({ value, frame: fr.file });
            continue;
          }
          (p.fields[field] ||= []).push({ value, frame: fr.file });
        } else if (raw !== null && raw !== undefined && raw !== '') {
          const num = P.parseNum(raw);
          (p.extra[header] ||= []).push({ value: num !== null && /^[\d.,%\s-]+$/.test(String(raw)) ? num : raw, frame: fr.file });
        }
      }
    }
  }

  const squad = [];
  for (const [, p] of players) {
    const out = { id: P.slug(p.name), name: p.name };
    for (const [field, entries] of Object.entries(p.fields)) {
      if (field.endsWith('Truncated')) continue;
      const m = majority(entries);
      out[field] = m.value;
      if (m.conflict) flag(`squad.${out.id}.${field}`, m.values, `Frames disagree; ${m.tie ? 'no clear majority, value left empty' : 'used the most common value'}`, entries[0].frame);
      if (m.tie) out[field] = null;
    }
    for (const [f, v] of Object.entries(out)) {
      if (isCut(v)) {
        flag(`squad.${out.id}.${f}`, v, 'Only seen cut off on screen; left empty', null, 'info');
        out[f] = null;
      }
    }
    for (const f of ['value', 'salary']) {
      if (!out[f] && p.fields[`${f}Truncated`]) {
        out[f] = majority(p.fields[`${f}Truncated`]).value;
        flag(`squad.${out.id}.${f}`, out[f].raw, 'Value cut off on screen; only the lower bound is reliable', p.fields[`${f}Truncated`][0].frame, 'info');
      }
    }
    if (out.contractEnd === undefined || out.contractEnd === null) {
      if (p.fields.contractEnd === undefined) out.contractEnd = null;
    }
    const extra = {};
    for (const [h, entries] of Object.entries(p.extra)) extra[h] = majority(entries).value;
    if (Object.keys(extra).length) out.extra = extra;
    squad.push(out);
  }
  squad.sort((a, b) => a.name.localeCompare(b.name));
  // Rows skipped for a cut-off name only matter if that player wasn't read in full elsewhere.
  const resolve = makeResolver(squad);
  for (const { name, frame } of skipped) {
    const hit = resolve(name);
    const prefix = P.plain(name.replace(/…|\.\.\./g, ''));
    const anyMatch = !hit && prefix && squad.some((p) => P.plain(p.name).startsWith(prefix) || P.plain(p.name).endsWith(prefix));
    if (anyMatch) { flag(`squad.${name}`, name, 'Name cut off in one frame (matches more than one player; those players were read in full elsewhere)', frame, 'trace'); continue; }
    flag(`squad.${hit ? hit.id : name}`, name, hit ? `Name cut off in one frame (read in full elsewhere as ${hit.name})` : 'Player name cut off on screen and not read in full anywhere; row skipped', frame, hit ? 'trace' : 'warn');
  }
  return squad;
}

// ---------------------------------------------------------------------------- player lookup

function makeResolver(squad) {
  const byFull = new Map(squad.map((p) => [P.plain(p.name), p]));
  return function resolve(name, positions = null) {
    if (!name) return null;
    const raw = String(name).trim();
    const n = P.plain(raw.replace(/…|\.\.\./g, ''));
    if (byFull.has(n)) return byFull.get(n);
    const toks = n.split(' ');
    const last = toks[toks.length - 1];
    const lead = /^(…|\.\.\.)/.test(raw); // "…uur Rommens": start cut off
    const truncated = !lead && /…|\.\.\./.test(raw);
    if (lead) {
      const c = squad.filter((p) => P.plain(p.name).endsWith(n));
      return c.length === 1 ? c[0] : null;
    }
    if (truncated && toks.length === 1) {
      // "Fue…": a single cut-off word; match the start of any name word
      const c = squad.filter((p) => P.plain(p.name).split(' ').some((t) => t.startsWith(n)));
      if (c.length === 1) return c[0];
      if (c.length > 1 && toks[0].length >= 2) {
        const sur = c.filter((p) => P.plain(p.name).split(' ').slice(1).some((t) => t.startsWith(n)));
        if (sur.length === 1) return sur[0];
      }
    }
    let cands = squad.filter((p) => {
      const pt = P.plain(p.name).split(' ');
      if (truncated) {
        // "F. Vare…" → initial F, surname starts with "vare"; "Quentin Ndjanto…" → name starts with it
        const [ini, ...rest] = toks;
        const sur = rest.join(' ');
        if (ini.length === 1) return pt[0].startsWith(ini) && pt.slice(1).join(' ').startsWith(sur);
        return pt.join(' ').startsWith(n);
      }
      if (toks.length === 1) return pt[pt.length - 1] === last || pt.includes(last) || pt[0] === last;
      if (toks[0].length === 1) return pt[0].startsWith(toks[0]) && pt.slice(1).join(' ') === toks.slice(1).join(' ');
      return pt.join(' ').endsWith(toks.join(' '));
    });
    if (cands.length === 1) return cands[0];
    if (cands.length > 1 && positions) {
      // "Gabriel" + "D (C)" → Simon Gabriel, not the keeper Gabriel Prieto
      const want = P.plain(positions).split(' ')[0];
      const byPos = cands.filter((p) => P.plain(p.position || p.bestPosition || '').split(' ').includes(want));
      if (byPos.length === 1) return byPos[0];
      const bySurname = cands.filter((p) => P.plain(p.name).split(' ').slice(-1)[0] === last);
      if (bySurname.length === 1) return bySurname[0];
    }
    if (!cands.length && toks.length === 1) {
      cands = squad.filter((p) => P.plain(p.name).split(' ').some((t) => t.startsWith(last) && last.length >= 4));
      if (cands.length === 1) return cands[0];
    }
    return null;
  };
}

// ---------------------------------------------------------------------------- league table

function mergeTable(frames, cfg, flag) {
  const byPos = new Map();
  for (const fr of frames) {
    for (const r of fr.data.rows || []) {
      const pos = P.parseRank(r.pos);
      if (!pos) continue;
      if (!byPos.has(pos)) byPos.set(pos, {});
      const acc = byPos.get(pos);
      for (const [k, src] of [['team', 'team'], ['played', 'pld'], ['w', 'w'], ['d', 'd'], ['l', 'l'], ['gf', 'gf'], ['ga', 'ga'], ['gd', 'gd'], ['pts', 'pts'], ['form', 'form'], ['move', 'move']]) {
        const v = k === 'team' || k === 'form' || k === 'move' ? r[src] ?? null : P.parseNum(r[src]);
        (acc[k] ||= []).push({ value: v, frame: fr.file });
      }
    }
  }
  const table = [];
  for (const pos of [...byPos.keys()].sort((a, b) => a - b)) {
    const acc = byPos.get(pos);
    const row = { pos };
    for (const [k, entries] of Object.entries(acc)) {
      const m = majority(entries);
      row[k] = m.value;
      if (m.conflict) flag(`table.${pos}.${k}`, m.values, 'Frames disagree on this table cell', entries[0].frame);
    }
    row.ours = isOurs(row.team, cfg);
    if (row.form && typeof row.form === 'string') row.form = row.form.toUpperCase().replace(/[^WDL]/g, '').split('');
    table.push(row);
  }
  return table;
}

// ---------------------------------------------------------------------------- fixtures & results

function parseScore(s) {
  if (!s) return null;
  const m = String(s).match(/(\d+)\s*[-–:]\s*(\d+)\s*(.*)$/);
  if (!m) return null;
  const suffix = m[3].trim().toLowerCase();
  return { home: +m[1], away: +m[2], note: /p/.test(suffix) ? 'pens' : /aet|a\.e\.t/.test(suffix) ? 'aet' : suffix || null };
}

const ICON = { win: 'W', draw: 'D', loss: 'L', w: 'W', d: 'D', l: 'L' };

function mergeFixtures(frames, portalFrames, cfg, flag, inGameDate) {
  const games = new Map(); // date|opponent -> entries
  const add = (g, frame) => {
    let key = `${g.date}|${P.plain(g.opponent)}`;
    if (!games.has(key)) {
      // "Real Hispa…" on the portal is the same game as "Real Hispalis" on the fixtures list.
      const opp = P.plain(g.opponent);
      const twin = [...games.keys()].find((k) => {
        const [d, o] = k.split('|');
        return d === g.date && (o.startsWith(opp) || opp.startsWith(o));
      });
      if (twin) key = twin;
    }
    if (!games.has(key)) games.set(key, []);
    games.get(key).push({ ...g, frame });
  };
  for (const fr of frames) {
    for (const r of fr.data.rows || []) {
      const date = P.parseDate(r.date, cfg);
      if (!date || !r.opponent) { flag('fixtures', r, 'Could not read the date or opponent of a fixture row', fr.file); continue; }
      add({ date, time: r.time || null, opponent: r.opponent, venue: r.venue || null, competition: r.competition || null,
        result: r.result || null, icon: r.resultIcon ? ICON[String(r.resultIcon).toLowerCase()] || null : null }, fr.file);
    }
  }
  for (const fr of portalFrames) {
    for (const r of fr.data.fixtures || []) {
      const date = P.parseDate(r.date, cfg);
      if (!date || !r.club) continue;
      add({ date, time: null, opponent: r.club, venue: r.venue || null, competition: r.competition || null,
        result: r.result || null, icon: null, short: true }, fr.file);
    }
  }

  const results = [];
  const fixtures = [];
  for (const [, entries] of games) {
    const full = entries.filter((e) => !e.short);
    const pick = (k) => majority((full.length ? full : entries).map((e) => ({ value: e[k] }))).value;
    const g = { date: entries[0].date, opponent: pick('opponent'), venue: pick('venue'), competition: pick('competition'), time: pick('time') };
    if (g.competition && /^sd2$/i.test(g.competition)) g.competition = cfg.competition || 'Second Division';
    if (g.competition && /^sc$/i.test(g.competition)) g.competition = 'Spanish Cup';
    const round = g.competition && g.competition.match(/^(.*?)\s+((?:First|Second|Third|Fourth|Fifth|Final|Semi|Quarter|Last|Round)\b.*)$/i);
    if (round && !/^(round)/i.test(round[1])) { g.round = round[2]; g.competition = round[1]; }
    const resultRaw = majority(entries.map((e) => ({ value: e.result }))).value;
    const sc = parseScore(resultRaw);
    if (sc) {
      if (!g.venue || g.venue === 'N') flag(`results.${g.date}`, resultRaw, 'Unknown venue: cannot tell which score is ours (assumed home-first as listed)', entries[0].frame);
      const us = g.venue === 'A' ? sc.away : sc.home;
      const them = g.venue === 'A' ? sc.home : sc.away;
      const computed = us > them ? 'W' : us < them ? 'L' : 'D';
      const icon = majority(entries.map((e) => ({ value: e.icon }))).value;
      let outcome = computed;
      if (sc.note === 'pens' && icon) outcome = icon; // shoot-out winner only shown by the icon
      else if (icon && icon !== computed) {
        flag(`results.${g.date}.${P.slug(g.opponent)}`, { score: resultRaw, venue: g.venue, icon }, 'Result icon disagrees with the score; check venue/score order', entries[0].frame, 'error');
      }
      results.push({ date: g.date, opponent: g.opponent, venue: g.venue, competition: g.competition,
        round: g.round || null, score: { us, them }, outcome, note: sc.note, scorers: [] });
    } else if (!inGameDate || g.date >= inGameDate) {
      fixtures.push({ date: g.date, time: g.time, opponent: g.opponent, venue: g.venue, competition: g.competition });
    } else {
      flag(`fixtures.${g.date}`, g.opponent, 'Fixture before the in-game date has no result on screen', entries[0].frame, 'info');
    }
  }
  results.sort((a, b) => a.date.localeCompare(b.date));
  fixtures.sort((a, b) => a.date.localeCompare(b.date));
  return { results, fixtures };
}

// ---------------------------------------------------------------------------- stat rankings

const NON_VALUE_COLS = new Set(['pos', 'player', 'team', 'nation', 'apps', 'gms', 'games', 'mins', 'minutes', 'league pos', 'club', 'pld']);

function mergeRankings(frames, kind, cfg, resolve, flag) {
  const cats = new Map(); // slug -> { title, group, columns:Set, rows: Map(key -> row) }
  const sidebar = new Map();
  for (const fr of frames) {
    const d = fr.data;
    for (const card of d.sidebar || []) {
      if (!card.category) continue;
      sidebar.set(P.slug(card.category), { ...card, frame: fr.file });
    }
    if (!d.category) { flag(`${kind}`, null, 'Stats frame without a category heading', fr.file); continue; }
    const slugKey = P.slug(d.category);
    if (!cats.has(slugKey)) cats.set(slugKey, { title: d.category, group: d.group || null, columns: [], rows: new Map() });
    const cat = cats.get(slugKey);
    if (d.group && !cat.group) cat.group = d.group;
    for (const c of d.columns || []) if (!cat.columns.includes(c)) cat.columns.push(c);
    let lastRank = null;
    for (const r of d.rows || []) {
      let rank = P.parseRank(r.rank);
      const tied = rank === null && lastRank !== null;
      if (rank === null) rank = lastRank;
      lastRank = rank;
      const key = kind === 'leaders' ? `${P.plain(r.player)}|${P.plain(r.team)}` : P.plain(r.team);
      if (!key.replace('|', '') || rank === null) continue;
      const values = {};
      for (const [k, v] of Object.entries(r.values || {})) {
        const n = P.parseNum(v);
        values[k] = n !== null && /^[-\d.,%\s]+$/.test(String(v)) ? n : v;
      }
      const prev = cat.rows.get(key);
      const row = { rank, tied: tied || (prev?.tied ?? false), team: r.team || null, values };
      if (kind === 'leaders') { row.player = r.player || null; row.nation = r.nation || null; }
      if (prev && JSON.stringify(prev.values) !== JSON.stringify(values)) {
        flag(`${kind}.${slugKey}.${key}`, [prev.values, values], 'Same row read differently in two frames; kept the first', fr.file);
        continue;
      }
      cat.rows.set(key, prev ? { ...prev, tied: prev.tied || tied } : row);
    }
  }

  const out = {};
  for (const [slugKey, cat] of cats) {
    const valueCol = cat.columns.find((c) => !NON_VALUE_COLS.has(P.plain(c))) || null;
    const rows = [...cat.rows.values()].sort((a, b) => a.rank - b.rank);
    for (const r of rows) {
      r.value = valueCol ? r.values[valueCol] ?? null : null;
      r.ours = isOurs(r.team, cfg);
      if (kind === 'leaders' && r.ours) r.playerId = resolve(r.player)?.id || null;
    }
    // Ranks must be 1..N in order with ties allowed; a gap means rows were missed (or a scroll jump).
    let expected = 1;
    for (let i = 0; i < rows.length; i++) {
      const sameAsPrev = i > 0 && rows[i].rank === rows[i - 1].rank;
      if (!sameAsPrev && rows[i].rank !== expected && rows[i].rank > expected) {
        flag(`${kind}.${slugKey}`, { expected, got: rows[i].rank }, 'Rows missing between ranks (not all of the list was on screen)', null, 'info');
        break;
      }
      expected = i + 2;
    }
    out[slugKey] = { title: cat.title, group: cat.group, columns: cat.columns, valueColumn: valueCol,
      complete: kind === 'teamRankings' ? rows.length >= 20 : false, rows };
  }
  // Sidebar cards give the leader of categories that were never opened.
  for (const [slugKey, card] of sidebar) {
    if (out[slugKey]) continue;
    const leader = String(card.leader || '');
    if (/^\d+\s+(players|teams)$/i.test(leader)) {
      out[slugKey] = { title: card.category, group: null, columns: [], complete: false, fromSidebar: true,
        rows: [], sharedBy: leader, topValue: P.parseNum(card.value) };
      continue;
    }
    const [who, team] = kind === 'leaders' ? leader.split(/,\s*(?=[^,]+$)/) : [null, leader];
    const row = { rank: 1, tied: false, team: team || null, value: P.parseNum(card.value) ?? card.value ?? null, values: {} };
    if (kind === 'leaders') row.player = who || null;
    row.ours = isOurs(row.team, cfg);
    if (kind === 'leaders' && row.ours) row.playerId = resolve(row.player)?.id || null;
    out[slugKey] = { title: card.category, group: null, columns: [], complete: false, fromSidebar: true, rows: [row] };
  }
  return out;
}

// ---------------------------------------------------------------------------- tactics

function mergeTactics(frames, squad, resolve, flag, buttonFrames = []) {
  if (!frames.length) return null;
  // Prefer the frame with the most pitch entries.
  const fr = frames.slice().sort((a, b) => (b.data.pitch?.length || 0) - (a.data.pitch?.length || 0))[0];
  const d = fr.data;
  const buttons = [...frames, ...buttonFrames].map((f) => f.data.positionButtons).find((b) => b && b.length >= 11) || null;
  if (!buttons) flag('tactics.xi', null, 'Formation slot buttons not visible; slots guessed from pitch positions', fr.file, 'info');
  const pitch = (d.pitch || []).map((p) => ({ ...p, player: resolve(p.name) }));
  for (const p of pitch) if (!p.player) flag(`tactics.xi.${p.name}`, p.name, 'Could not match pitch name to a squad player', fr.file);
  const slots = assignSlots(pitch.map((p) => ({ x: p.x, y: p.y })), buttons);
  const xi = pitch.map((p, i) => ({ slot: slots[i], playerId: p.player?.id || null, name: p.player?.name || p.name,
    role: (p.roles || []).join('/') || null, number: p.number ?? null }));
  const subs = (d.subs || []).map((s) => {
    const p = resolve(s.name, s.positions);
    return { slot: s.slot, playerId: p?.id || null, name: p?.name || s.name, positions: s.positions || null };
  });
  for (const s of subs) if (!s.playerId) flag(`tactics.subs.${s.name}`, s.name, 'Could not match substitute to a squad player', fr.file, 'info');
  if (xi.length !== 11) flag('tactics.xi', xi.length, `Expected 11 players on the pitch, read ${xi.length}`, fr.file);
  return { name: d.tacticName || null, style: d.style || null, mentality: d.mentality || null,
    formation: formationLabel(xi.map((x) => x.slot)), xi, subs, frame: fr.file };
}

// ---------------------------------------------------------------------------- main

function merge({ manifest, extractions, config, previous }) {
  const cfg = { ...(config.club || {}) };
  const { flags, flag } = makeFlagger();
  const byScreen = {};
  for (const ex of extractions) {
    // Reader remarks (clipped rows, open menus…) are usually covered by another frame, so they're kept
    // as low-level "trace" entries; merge-level problems are flagged separately below.
    for (const u of ex.uncertain || []) flag(`${ex.screen}.${u.field}`, u.value ?? null, u.reason || 'Marked uncertain while reading', ex.file, 'trace');
    (byScreen[ex.screen] ||= []).push(ex);
  }
  const get = (s) => byScreen[s] || [];

  // In-game date: majority of what the top bar showed.
  const dates = [...extractions.map((e) => e.inGameDate), ...(manifest.frames || []).map((f) => f.inGameDate)]
    .map((d) => P.parseDate(d, cfg)).filter(Boolean);
  const dateM = majority(dates.map((value) => ({ value })));
  const inGameDate = dateM.value;
  if (!inGameDate) flag('meta.inGameDate', null, 'In-game date not found in any frame', null, 'error');
  if (dateM.conflict) flag('meta.inGameDate', dateM.values, 'More than one in-game date seen in the video (was time advanced while recording?)', null, 'error');

  const fixtureSeason = get('fixtures').map((f) => (String(f.data.season || '').match(/(\d{4}\/\d{2})/) || [])[1]).find(Boolean);
  const season = fixtureSeason || P.seasonFor(inGameDate);

  const squad = mergeSquad(get('squad'), cfg, flag);
  const resolve = makeResolver(squad);
  const table = mergeTable(get('leagueTable'), cfg, flag);
  const { results, fixtures } = mergeFixtures(get('fixtures'), get('portal'), cfg, flag, inGameDate);
  const leaders = mergeRankings(get('playerStats'), 'leaders', cfg, resolve, flag);
  const teamRankings = mergeRankings(get('teamStats'), 'teamRankings', cfg, resolve, flag);
  const tactics = mergeTactics(get('tactics'), squad, resolve, flag, get('squad'));

  // Portal: budgets, news, inbox, next opponent.
  const portal = get('portal');
  const pickPortal = (k) => portal.map((f) => f.data[k]).find((v) => v !== undefined && v !== null) ?? null;
  const tb = pickPortal('transferBudget');
  const pb = pickPortal('payrollBudget');
  const finances = tb || pb ? {
    transferBudget: tb ? P.parseMoney(tb.available) : null,
    transferSpent: tb ? P.parseMoney(tb.spent) : null,
    wageBudget: pb ? P.parseMoney(pb.available) : null,
    wageBill: pb ? P.parseMoney(pb.spending) : null,
    balance: null,
  } : null;
  for (const fin of get('finances')) Object.assign(finances || {}, fin.data);

  const dedupeBy = (arr, keyFn) => { const seen = new Set(); return arr.filter((x) => { const k = keyFn(x); if (seen.has(k)) return false; seen.add(k); return true; }); };
  const news = dedupeBy(portal.flatMap((f) => f.data.news || []), (n) => P.plain(n.headline)).map((n) => ({ headline: n.headline, summary: n.summary || null, when: n.when || null, tag: n.tag || null }));
  const inbox = dedupeBy(portal.flatMap((f) => f.data.messages || []), (m) => P.plain(m.subject) + m.time).map((m) => ({ subject: m.subject, from: m.from || null, tag: m.tag || null, time: m.time || null }));
  const nextOpponent = pickPortal('nextOpponent');

  // Predicted table (season preview panel).
  const predicted = dedupeBy(get('leagueTable').flatMap((f) => f.data.predicted || []), (r) => r.pos)
    .map((r) => ({ pos: P.parseRank(r.pos), team: r.team })).filter((r) => r.pos && r.team).sort((a, b) => a.pos - b.pos);
  const ourPred = predicted.find((r) => isOurs(r.team, cfg));
  const predictions = predicted.length ? { table: predicted, preseasonPos: ourPred ? ourPred.pos : null, complete: false } : null;

  // Club summary.
  const ours = table.find((r) => r.ours);
  if (table.length && !ours) flag('club', cfg.name, 'Club not found in the league table', null, 'error');
  const form = results.filter((r) => !/friendly/i.test(r.competition || '')).slice(-5).map((r) => r.outcome);
  const club = {
    name: cfg.name || 'F.C. Andorra', nickname: cfg.nickname || null,
    pos: ours?.pos ?? null, played: ours?.played ?? null, pts: ours?.pts ?? null,
    w: ours?.w ?? null, d: ours?.d ?? null, l: ours?.l ?? null, gf: ours?.gf ?? null, ga: ours?.ga ?? null,
    form, nextFixture: fixtures[0] || null,
  };

  const screensRead = {};
  for (const ex of extractions) screensRead[ex.screen] = (screensRead[ex.screen] || 0) + 1;

  const snapshot = {
    schemaVersion: 1,
    meta: { inGameDate, season, competition: cfg.competition || 'Second Division', videoFile: manifest.videoFile || null,
      updatedAt: new Date().toISOString(), screensRead, currency: cfg.currency || 'USD' },
    club, table, results, fixtures, squad, tactics, leaders, teamRankings,
    finances, transfers: get('transfers').flatMap((f) => f.data.rows || []) || null,
    news, inbox, predictions, nextOpponent,
  };
  if (!get('transfers').length) snapshot.transfers = null;

  // Results the video didn't scroll back to are carried over from the previous snapshot (same season).
  if (previous && previous.meta?.season === season) {
    const have = new Set(results.map((r) => `${r.date}|${P.plain(r.opponent)}`));
    const carried = (previous.results || []).filter((r) => !have.has(`${r.date}|${P.plain(r.opponent)}`));
    if (carried.length) {
      snapshot.results = [...carried.map((r) => ({ ...r, carried: true })), ...results].sort((a, b) => a.date.localeCompare(b.date));
      snapshot.club.form = snapshot.results.filter((r) => !/friendly/i.test(r.competition || '')).slice(-5).map((r) => r.outcome);
    }
    // Same for squad stats of players who weren't visible this time (kept, marked stale).
    const ids = new Set(squad.map((p) => p.id));
    for (const p of previous.squad || []) {
      if (!ids.has(p.id)) flag(`squad.${p.id}`, p.name, 'Player from the last snapshot not seen in this video (left the club, or not scrolled to?)', null, 'info');
    }
  }

  const { validateSnapshot } = require('../validate');
  validateSnapshot(snapshot, previous, flag);
  return { snapshot, flags };
}

module.exports = { merge, isOurs, majority, mapHeader, parseScore, makeResolver };
