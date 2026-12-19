#!/usr/bin/env node
'use strict';
// Split the classified frames into batches for subagents: one screen type per batch,
// at most N frames each (default 12). Writes <dir>/batches.json and prints a table.
// Usage: node scripts/batches.js <frames dir> [maxPerBatch]

const path = require('path');
const { readJson, writeJson } = require('../src/lib/config');

const dir = process.argv[2];
const max = Number(process.argv[3]) || 12;
if (!dir) {
  console.error('Usage: node scripts/batches.js <frames dir> [maxPerBatch]');
  process.exit(2);
}
const manifest = readJson(path.join(dir, 'manifest.json'));
const order = ['squad', 'leagueTable', 'fixtures', 'tactics', 'portal', 'playerStats', 'teamStats', 'clubOverview', 'unknown'];
const byType = {};
for (const f of manifest.frames) (byType[f.screen] ||= []).push(f.file);

const batches = [];
for (const type of [...order, ...Object.keys(byType).filter((t) => !order.includes(t))]) {
  const files = byType[type];
  if (!files) continue;
  // Split evenly: 13 frames with max 12 → 7 + 6, not 12 + 1.
  const size = Math.ceil(files.length / Math.ceil(files.length / max));
  for (let i = 0; i < files.length; i += size) {
    const n = String(batches.length + 1).padStart(2, '0');
    batches.push({ id: `${n}-${type}`, screen: type, files: files.slice(i, i + size),
      output: path.join(dir, 'extract', `${n}-${type}.json`) });
  }
}
writeJson(path.join(dir, 'batches.json'), batches);
for (const b of batches) console.log(`${b.id.padEnd(18)} ${String(b.files.length).padStart(3)} frames → ${path.relative(process.cwd(), b.output)}`);
console.log(`${batches.length} batches, ${manifest.frames.length} frames.`);
