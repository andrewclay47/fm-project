'use strict';
// Everything the save hub shows, gathered once per render from the data folder: snapshots grouped
// by season (archived history + the current one), the on-stream match log, the table log, facts
// and chants. Pure: buildModel(inputs) → model. loadModel(store) reads the files.

const path = require('path');
const { loadHistory } = require('../lib/history');
const { seasonFor } = require('../lib/parse');
const { matchIdFor } = require('../match/log');
const { readTableLog } = require('../table/log');

const seasonSlug = (label) => String(label || 'unknown').replace(/\//g, '-');
const seasonOf = (snap) => snap?.meta?.season || seasonFor(snap?.meta?.inGameDate) || 'unknown';

/** The match page id for a result or fixture: the same id the match log uses. */
const matchSlug = (r) => r.matchId || matchIdFor({ date: r.date, opponent: r.opponent });

function buildModel({ snapshot = null, history = [], matchLog = { matches: [] }, tableLog = [], facts = [], chants = {}, config = {}, builtAt = new Date() }) {
  const snaps = [...history, ...(snapshot ? [snapshot] : [])].filter((s) => s && s.meta);
  const bySeason = new Map();
  for (const s of snaps) {
    const label = seasonOf(s);
    if (!bySeason.has(label)) bySeason.set(label, []);
    bySeason.get(label).push(s);
  }
  const currentLabel = snapshot ? seasonOf(snapshot) : [...bySeason.keys()].sort().pop() || null;
  const matches = (matchLog?.matches || []).filter((m) => m && m.matchId);
  const seasons = [...bySeason.entries()]
    .sort(([a], [b]) => b.localeCompare(a)) // newest first
    .map(([label, list]) => {
      const latest = list[list.length - 1];
      return {
        label,
        slug: seasonSlug(label),
        current: label === currentLabel,
        snapshots: list,
        latest,
        matches: matches.filter((m) => seasonFor(m.date) === label),
        tableLog: tableLog.filter((e) => seasonFor(e.inGameDate) === label),
      };
    });

  return {
    builtAt: builtAt.toISOString(),
    club: {
      name: snapshot?.club?.name || config.club?.name || 'F.C. Andorra',
      nickname: config.club?.nickname || snapshot?.club?.nickname || 'Andorra',
      colours: config.club?.colours || {},
    },
    seasons,
    current: seasons.find((s) => s.current) || seasons[0] || null,
    matches,
    facts,
    chants: chants || {},
  };
}

function loadModel(store) {
  const dataDir = store.dataDir;
  let tableLog = [];
  try { tableLog = readTableLog(dataDir); } catch { tableLog = []; }
  return buildModel({
    snapshot: store.snapshot,
    history: loadHistory(path.join(dataDir, 'history')),
    matchLog: store.readDataFile('match-log.json', { matches: [] }) || { matches: [] },
    tableLog: Array.isArray(tableLog) ? tableLog : (tableLog?.entries || []),
    facts: store.facts(),
    chants: store.chants,
    config: store.config,
  });
}

module.exports = { buildModel, loadModel, seasonSlug, seasonOf, matchSlug };
