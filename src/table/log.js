'use strict';
// data/history/table-log.json: every league table we've had, oldest first, never rewritten.
// One entry per video update, full time and accepted scan; the hub's position chart reads it.

const fs = require('fs');
const path = require('path');
const { readJson, writeJson } = require('../lib/config');
const { ourLine } = require('./provisional');

const FILE = path.join('history', 'table-log.json');

function tableEntry(snapshot, { source, provisional = false, overridden, matchId, at = new Date() } = {}) {
  return {
    at: at.toISOString(),
    inGameDate: snapshot?.meta?.inGameDate || null,
    source,
    provisional: !!provisional,
    ...(overridden ? { overridden: true } : {}),
    ...(matchId ? { matchId } : {}),
    ...ourLine(snapshot),
    table: (snapshot?.table || []).map(({ pos, team, played, w, d, l, gf, ga, gd, pts, ours }) => ({ pos, team, played, w, d, l, gf, ga, gd, pts, ...(ours ? { ours: true } : {}) })),
  };
}

function readTableLog(dataDir) {
  const doc = readJson(path.join(dataDir, FILE), null);
  return Array.isArray(doc?.entries) ? doc.entries : [];
}

function appendTableLog(dataDir, entry) {
  const entries = readTableLog(dataDir);
  entries.push(entry);
  writeJson(path.join(dataDir, FILE), { entries });
  return entries.length;
}

/** Start the log from the current snapshot if it doesn't exist yet. */
function seedTableLog(dataDir, snapshot) {
  if (!snapshot?.table?.length || fs.existsSync(path.join(dataDir, FILE))) return false;
  const at = snapshot.meta?.updatedAt ? new Date(snapshot.meta.updatedAt) : new Date();
  appendTableLog(dataDir, tableEntry(snapshot, { source: snapshot.tableStatus?.source || 'video', provisional: !!snapshot.tableStatus?.provisional, at }));
  return true;
}

module.exports = { tableEntry, readTableLog, appendTableLog, seedTableLog, FILE };
