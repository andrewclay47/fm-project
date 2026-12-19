'use strict';
// Loads data/ into memory and watches it. Emits 'change' with the list of things that changed:
// 'snapshot', 'facts', 'xi', 'config'. Writes go through writeJson (atomic temp + rename).

const path = require('path');
const { EventEmitter } = require('events');
const chokidar = require('chokidar');
const { ROOT, DATA, readJson, writeJson } = require('./lib/config');

const FILES = {
  snapshot: path.join(DATA, 'stream-data.json'),
  facts: path.join(DATA, 'facts.json'),
  xi: path.join(DATA, 'state', 'xi.json'),
  config: path.join(ROOT, 'config.json'),
};

class Store extends EventEmitter {
  constructor() {
    super();
    this.snapshot = null;
    this.factsDoc = { facts: [] };
    this.xi = null;
    this.config = {};
    this.watcher = null;
    this.pending = new Set();
    this.timer = null;
    this.loadAll();
  }

  loadAll() {
    for (const k of Object.keys(FILES)) this.load(k);
  }

  load(kind) {
    try {
      if (kind === 'snapshot') this.snapshot = readJson(FILES.snapshot);
      if (kind === 'facts') this.factsDoc = readJson(FILES.facts, { facts: [] }) || { facts: [] };
      if (kind === 'xi') this.xi = readJson(FILES.xi);
      if (kind === 'config') this.config = readJson(FILES.config, {}) || {};
      return true;
    } catch (e) {
      // A half-edited file by hand: keep the last good copy and say so.
      this.emit('error', new Error(`${path.basename(FILES[kind])}: ${e.message}`));
      return false;
    }
  }

  /** Facts to show, honouring config.facts.flavour (Claude's flavour lines can be switched off). */
  facts() {
    const flavourOn = this.config?.facts?.flavour !== false;
    return (this.factsDoc.facts || []).filter((f) => flavourOn || f.source !== 'claude-flavour');
  }

  watch() {
    const byFile = new Map(Object.entries(FILES).map(([k, f]) => [path.resolve(f), k]));
    this.watcher = chokidar.watch(Object.values(FILES), { ignoreInitial: true, awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 } });
    const onEvent = (file) => {
      const kind = byFile.get(path.resolve(file));
      if (!kind) return;
      this.pending.add(kind);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.flush(), 120);
    };
    this.watcher.on('add', onEvent).on('change', onEvent).on('unlink', onEvent);
    return this;
  }

  flush() {
    const changed = [...this.pending].filter((k) => this.load(k));
    this.pending.clear();
    if (changed.length) this.emit('change', changed);
  }

  saveState(name, value) {
    writeJson(path.join(DATA, 'state', `${name}.json`), value);
  }

  readState(name, fallback = null) {
    return readJson(path.join(DATA, 'state', `${name}.json`), fallback);
  }

  close() {
    clearTimeout(this.timer);
    return this.watcher ? this.watcher.close() : Promise.resolve();
  }
}

module.exports = { Store, FILES };
