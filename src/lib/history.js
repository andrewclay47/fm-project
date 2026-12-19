'use strict';
// Load archived snapshots from data/history/*.json, oldest first.
const fs = require('fs');
const path = require('path');
const { DATA, readJson } = require('./config');
const { migrate } = require('../schema');

function loadHistory(dir = path.join(DATA, 'history')) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}(-\d+)?\.json$/.test(f))
    .map((f) => ({ file: f, snap: migrate(readJson(path.join(dir, f))) }))
    .filter((x) => x.snap && x.snap.meta)
    .sort((a, b) => (a.snap.meta.inGameDate || '').localeCompare(b.snap.meta.inGameDate || '')
      || (a.snap.meta.updatedAt || '').localeCompare(b.snap.meta.updatedAt || ''))
    .map((x) => x.snap);
}

module.exports = { loadHistory };
