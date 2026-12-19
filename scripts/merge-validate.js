#!/usr/bin/env node
'use strict';
// Step 3 of /update-from-video: merge <frames dir>/extract/*.json into a draft snapshot + flags.
// Usage: node scripts/merge-validate.js <frames dir>
// Writes <frames dir>/draft.json and <frames dir>/flags.json and prints a short report.

const fs = require('fs');
const path = require('path');
const { DATA, readJson, writeJson, loadConfig } = require('../src/lib/config');
const { migrate } = require('../src/schema');
const { merge } = require('../src/update/merge');

const dir = process.argv[2];
if (!dir) {
  console.error('Usage: node scripts/merge-validate.js <frames dir>');
  process.exit(2);
}
const manifest = readJson(path.join(dir, 'manifest.json'));
if (!manifest) {
  console.error(`No manifest.json in ${dir}`);
  process.exit(2);
}
const exDir = path.join(dir, 'extract');
const files = fs.existsSync(exDir) ? fs.readdirSync(exDir).filter((f) => f.endsWith('.json')).sort() : [];
if (!files.length) {
  console.error(`No extraction files in ${exDir}`);
  process.exit(2);
}
const extractions = [];
for (const f of files) {
  const doc = readJson(path.join(exDir, f));
  for (const fr of doc.frames || []) extractions.push(fr);
}

const previous = migrate(readJson(path.join(DATA, 'stream-data.json')));
const { snapshot, flags } = merge({ manifest, extractions, config: loadConfig(), previous });
writeJson(path.join(dir, 'draft.json'), snapshot);
writeJson(path.join(dir, 'flags.json'), flags);

const by = (sev) => flags.filter((f) => f.severity === sev).length;
const s = snapshot;
console.log(`Merged ${extractions.length} frame extractions from ${files.length} batch files.`);
console.log(`  In-game date ${s.meta.inGameDate}, season ${s.meta.season}`);
console.log(`  Table ${s.table.length} teams; ${s.club.name} ${s.club.pos ?? '?'}th, ${s.club.pts ?? '?'} pts`);
console.log(`  Squad ${s.squad.length} players; results ${s.results.length}; fixtures ${s.fixtures.length}`);
console.log(`  Player stat categories ${Object.keys(s.leaders).length}; team stat categories ${Object.keys(s.teamRankings).length}`);
console.log(`  Tactics: ${s.tactics ? `${s.tactics.formation} (${s.tactics.xi.length} in XI)` : 'not read'}`);
console.log(`Flags: ${by('error')} errors, ${by('warn')} warnings, ${by('info')} notes, ${by('trace')} reader remarks`);
for (const f of flags.filter((x) => x.severity === 'error')) console.log(`  ✗ ${f.path}: ${f.reason}`);
for (const f of flags.filter((x) => x.severity === 'warn')) console.log(`  ! ${f.path}: ${f.reason}`);
