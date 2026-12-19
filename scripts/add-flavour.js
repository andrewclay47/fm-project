#!/usr/bin/env node
'use strict';
// Add up to 3 Claude-written "flavour" lines to data/facts.json, clearly marked so they can be
// switched off (config.json → facts.flavour = false). Replaces any previous flavour lines.
// Usage: node scripts/add-flavour.js "line one" ["line two"] ["line three"]

const path = require('path');
const { DATA, readJson, writeJson } = require('../src/lib/config');

const lines = process.argv.slice(2).map((s) => s.trim()).filter(Boolean);
if (!lines.length) {
  console.error('Usage: node scripts/add-flavour.js "line one" ["line two"] ["line three"]');
  process.exit(2);
}
if (lines.length > 3) {
  console.error('At most 3 flavour lines.');
  process.exit(2);
}
const file = path.join(DATA, 'facts.json');
const doc = readJson(file, { facts: [] });
doc.facts = (doc.facts || []).filter((f) => f.source !== 'claude-flavour');
lines.forEach((text, i) => doc.facts.push({
  id: `flavour-${i + 1}`, category: 'flavour', priority: 40, text, source: 'claude-flavour', subjects: [],
}));
writeJson(file, doc);
console.log(`Added ${lines.length} flavour line(s), marked source "claude-flavour".`);
