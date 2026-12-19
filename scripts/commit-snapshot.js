#!/usr/bin/env node
'use strict';
// Step 4 of /update-from-video: archive the old snapshot, write the new one, regenerate facts,
// write changes.md, and refresh the default XI (unless you've edited it on the phone).
// Usage: node scripts/commit-snapshot.js <frames dir>

const fs = require('fs');
const path = require('path');
const { DATA, readJson, writeJson, writeText } = require('../src/lib/config');
const { migrate, validate } = require('../src/schema');
const { renderChanges } = require('../src/update/changes');

const dir = process.argv[2];
if (!dir) {
  console.error('Usage: node scripts/commit-snapshot.js <frames dir>');
  process.exit(2);
}
const draft = readJson(path.join(dir, 'draft.json'));
const flags = readJson(path.join(dir, 'flags.json'), []);
if (!draft) {
  console.error(`No draft.json in ${dir}; run scripts/merge-validate.js first.`);
  process.exit(2);
}
const schemaErrors = validate(draft);
if (schemaErrors.length) {
  console.error('Draft does not match the schema; not writing it:\n  ' + schemaErrors.join('\n  '));
  process.exit(1);
}

const current = path.join(DATA, 'stream-data.json');
const previous = migrate(readJson(current));

// 1. Archive the previous snapshot as data/history/<YYYY-MM-DD>[-n].json (date of that update).
if (previous) {
  const day = (previous.meta?.updatedAt || new Date().toISOString()).slice(0, 10);
  const histDir = path.join(DATA, 'history');
  fs.mkdirSync(histDir, { recursive: true });
  let name = `${day}.json`;
  for (let n = 2; fs.existsSync(path.join(histDir, name)); n++) name = `${day}-${n}.json`;
  writeJson(path.join(histDir, name), previous);
  console.log(`Archived previous snapshot → data/history/${name}`);
}

// 2. Write the new snapshot + flags. A video's table is confirmed (not provisional).
draft.tableStatus = { provisional: false, source: 'video', updatedAt: draft.meta.updatedAt };
writeJson(current, draft);
try {
  const { appendTableLog, tableEntry } = require('../src/table/log');
  appendTableLog(DATA, tableEntry(draft, { source: 'video', at: new Date(draft.meta.updatedAt || Date.now()) }));
  console.log('Added the table to data/history/table-log.json');
} catch (e) {
  console.log(`Could not add to the table log: ${e.message}`);
}
writeJson(path.join(DATA, 'flags.json'), flags);

// 3. Default XI: refresh from the video unless the phone editor saved a custom one.
const xiFile = path.join(DATA, 'state', 'xi.json');
const xi = readJson(xiFile);
if (draft.tactics && (!xi || xi.source !== 'edited')) {
  writeJson(xiFile, {
    source: 'video', formation: draft.tactics.formation, tacticName: draft.tactics.name,
    xi: draft.tactics.xi.map(({ slot, playerId, name }) => ({ slot, playerId, name })),
    subs: draft.tactics.subs.map(({ playerId, name }) => ({ playerId, name })), updatedAt: draft.meta.updatedAt,
  });
  console.log('Predicted XI refreshed from the tactics screen.');
} else if (xi?.source === 'edited') {
  console.log('Kept your edited predicted XI (tap "Reset XI to video" on the control panel to replace it).');
}

// 4. Fun facts (deterministic) — keeps any Claude flavour lines only if re-added afterwards.
try {
  const { generateFacts } = require('../src/facts');
  const history = require('../src/lib/history').loadHistory();
  const facts = generateFacts(draft, history);
  writeJson(path.join(DATA, 'facts.json'), { generatedAt: new Date().toISOString(), inGameDate: draft.meta.inGameDate, facts });
  console.log(`Generated ${facts.length} fun facts.`);
} catch (e) {
  if (e.code === 'MODULE_NOT_FOUND' && /src[\\/](facts|lib[\\/]history)/.test(e.message)) console.log('Fun-facts engine not installed yet; skipped.');
  else throw e;
}

// 5. changes.md
writeText(path.join(DATA, 'changes.md'), renderChanges(previous, draft, flags));
console.log('Wrote data/changes.md');
