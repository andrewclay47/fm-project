'use strict';
// Server side of table updates: full time (provisional) and accepted table scans. Both write
// through the snapshot saver (so "Revert last edit" undoes them), add a table-log entry and show
// the table-update graphic.

const { applyFullTime, CLUB_SYNC } = require('./provisional');
const { tableEntry, appendTableLog, readTableLog, seedTableLog } = require('./log');

const KEEP_BEFORE = 5;
const SECTIONS = ['table', 'club', 'results', 'fixtures', 'tableStatus'];

function createTableOps({ store, saveSnapshot, queueGraphic, broadcast, clock = () => new Date() }) {
  const showGraphic = () => store.config.tableScan?.showGraphic !== false;
  const pick = (snap) => Object.fromEntries(SECTIONS.map((k) => [k, snap?.[k] ?? null]));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  function status() {
    const s = store.snapshot;
    const entries = readTableLog(store.path());
    const ours = (s?.table || []).find((t) => t.ours) || null;
    return {
      tableStatus: s?.tableStatus || { provisional: false, source: 'video' },
      ours: ours ? { pos: ours.pos, pts: ours.pts, played: ours.played } : null,
      inGameDate: s?.meta?.inGameDate || null,
      videoDate: s?.meta?.updatedAt || null,
      logEntries: entries.length,
    };
  }

  function finish(before, after, { edit, log, graphicChange }) {
    saveSnapshot(before, after, edit);
    if (log) appendTableLog(store.path(), tableEntry(after, { ...log, at: clock() }));
    if (graphicChange !== undefined && showGraphic()) {
      try { queueGraphic({ type: 'tableUpdate', change: graphicChange }); } catch (e) { /* nothing to show */ }
    }
    broadcast('table', { status: status() });
  }

  /**
   * Full time for a match-log entry. Safe to call again after a score correction: it re-applies
   * from the copy saved at the first full time, unless a scan or video has replaced the table
   * since (then only the result row changes).
   */
  function fullTime(entry) {
    const current = store.snapshot;
    if (!current || !entry?.matchId) return { applied: false, reason: 'No data yet' };
    const befores = store.readState('ft-before', {}) || {};
    let saved = befores[entry.matchId];
    if (!saved) {
      saved = pick(current);
      const next = { ...befores, [entry.matchId]: saved };
      const keys = Object.keys(next);
      for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_BEFORE))) delete next[k];
      store.saveState('ft-before', next);
    }
    const ts = current.tableStatus;
    const ownTable = !ts || (ts.source === 'ft' && ts.matchId === entry.matchId) || same(current.table, saved.table);
    const base = ownTable ? { ...current, ...saved } : current;
    if (ownTable && !saved.tableStatus) delete base.tableStatus;
    const { snapshot: after, league, change } = applyFullTime(base, entry, { config: store.config, now: clock(), table: ownTable });
    const tableKept = league && !ownTable;
    if (same(after, current)) return { applied: false, league, change, tableKept, reason: 'Already up to date' };

    const score = `${entry.final?.us ?? 0}–${entry.final?.them ?? 0}`;
    const summary = `Full time v ${entry.opponent} ${score}: ${change ? `table ${change.from === change.to ? `still ${change.to}` : `${change.from} → ${change.to}`} (provisional)` : tableKept ? 'result updated (table already confirmed by a scan, scan again)' : 'result added'}`;
    finish(current, after, {
      edit: { section: 'fulltime', key: entry.matchId, summary },
      log: change ? { source: 'ft', provisional: true, matchId: entry.matchId } : null,
      graphicChange: change || undefined,
    });
    return { applied: true, league, change, tableKept, summary };
  }

  /** Replace the table with an accepted scan. rows: canonical team names, all numbers known. */
  function applyScan(rows, { engine, overridden = false } = {}) {
    const current = store.snapshot;
    if (!current) throw new Error('No data yet: run /update-from-video first');
    const old = new Map((current.table || []).map((t) => [t.team, t]));
    const ourTeam = (current.table || []).find((t) => t.ours)?.team;
    const table = rows.map((r, i) => {
      const prev = old.get(r.team) || {};
      const row = {
        pos: r.pos ?? i + 1, team: r.team, played: r.played, w: r.w, d: r.d, l: r.l, gf: r.gf, ga: r.ga,
        gd: r.gd ?? r.gf - r.ga, pts: r.pts,
      };
      if (prev.form) row.form = prev.form;
      if (r.team === ourTeam) row.ours = true;
      return row;
    });
    const after = structuredClone(current);
    after.table = table;
    const before = (current.table || []).find((t) => t.ours);
    const now = table.find((t) => t.ours);
    if (now) for (const k of CLUB_SYNC) after.club[k] = now[k];
    const change = before && now ? { from: before.pos, to: now.pos, pts: now.pts, ptsBefore: before.pts, played: now.played } : null;
    after.tableStatus = { provisional: false, source: 'scan', engine, updatedAt: clock().toISOString(), ...(overridden ? { overridden: true } : {}), change };
    const summary = `Table scan (${engine === 'claude' ? 'Claude' : 'local reader'})${overridden ? ', approved despite failed checks' : ''}: ${change ? (change.from === change.to ? `still ${change.to}` : `${change.from} → ${change.to}`) : 'table replaced'}`;
    finish(current, after, {
      edit: { section: 'tablescan', key: null, summary },
      log: { source: 'scan', provisional: false, overridden },
      graphicChange: change,
    });
    return { change, summary };
  }

  return { fullTime, applyScan, status, seed: () => seedTableLog(store.path(), store.snapshot) };
}

module.exports = { createTableOps };
