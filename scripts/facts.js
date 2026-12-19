#!/usr/bin/env node
'use strict';
// Regenerate data/facts.json from the current snapshot and history, without reading a new video.
// Keeps any Claude flavour lines already in facts.json. Usage: npm run facts [-- --print]

const path = require('path');
const { DATA, readJson, writeJson } = require('../src/lib/config');
const { generateFacts } = require('../src/facts');
const { loadHistory } = require('../src/lib/history');

const snapshot = readJson(path.join(DATA, 'stream-data.json'));
if (!snapshot) {
  console.error('No data/stream-data.json yet. Run /update-from-video first.');
  process.exit(1);
}
const file = path.join(DATA, 'facts.json');
const flavour = (readJson(file, { facts: [] }).facts || []).filter((f) => f.source === 'claude-flavour');
const facts = generateFacts(snapshot, loadHistory());
writeJson(file, { generatedAt: new Date().toISOString(), inGameDate: snapshot.meta?.inGameDate || null, facts: [...facts, ...flavour] });

const counts = {};
for (const f of facts) counts[f.badge] = (counts[f.badge] || 0) + 1;
console.log(`Wrote ${facts.length} facts${flavour.length ? ` + ${flavour.length} flavour` : ''} to data/facts.json`);
console.log(Object.entries(counts).map(([b, n]) => `  ${b}: ${n}`).join('\n'));
if (process.argv.includes('--print')) for (const f of facts) console.log(`${String(f.priority).padStart(3)}  ${f.badge.padEnd(17)} ${f.text}`);
