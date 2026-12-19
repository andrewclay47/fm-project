'use strict';
// One way to change data/stream-data.json while the server runs (panel fixes, full time, table
// scans): keep the previous copy for "Revert last edit", log the change, refresh the facts, and tell
// the overlays.

const { generateFacts } = require('./facts');
const { loadHistory } = require('./lib/history');

const EDIT_LOG_MAX = 200;

/** Regenerate facts.json from the current snapshot, keeping Claude's flavour lines. */
function regenerateFacts(store) {
  const facts = generateFacts(store.snapshot, loadHistory(store.path('history')), { config: store.config });
  const flavour = (store.factsDoc.facts || []).filter((f) => f.source === 'claude-flavour');
  store.writeData('facts', {
    generatedAt: new Date().toISOString(),
    inGameDate: store.snapshot?.meta?.inGameDate || null,
    facts: [...facts, ...flavour],
  });
  return facts.length;
}

function logEdit(store, entry) {
  const edits = store.readState('edits', []) || [];
  edits.push({ at: new Date().toISOString(), ...entry });
  store.saveState('edits', edits.slice(-EDIT_LOG_MAX));
}

function createSnapshotSaver({ store, ticker, broadcast }) {
  return function saveSnapshot(before, after, entry) {
    store.saveState('stream-data.prev', before);
    store.writeData('snapshot', after);
    logEdit(store, entry);
    let factCount = null;
    try { factCount = regenerateFacts(store); } catch (e) { /* facts are a bonus; the change still stands */ }
    ticker?.refresh();
    broadcast('data', { changed: ['snapshot', 'facts'] });
    return factCount;
  };
}

module.exports = { createSnapshotSaver, regenerateFacts, logEdit, EDIT_LOG_MAX };
