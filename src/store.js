'use strict';
// Loads data/ into memory and watches it. Emits 'change' with the list of things that changed:
// 'snapshot', 'facts', 'xi', 'config', 'settings', 'chants'. Writes go through writeJson (atomic temp + rename).
// Tests pass { root, dataDir } to work on a temp copy and never touch the real data folder.

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const chokidar = require('chokidar');
const { ROOT, DATA, readJson, writeJson, writeText } = require('./lib/config');

function filesFor(root, dataDir) {
  return {
    snapshot: path.join(dataDir, 'stream-data.json'),
    facts: path.join(dataDir, 'facts.json'),
    xi: path.join(dataDir, 'state', 'xi.json'),
    settings: path.join(dataDir, 'state', 'settings.json'),
    config: path.join(root, 'config.json'),
    chants: path.join(root, 'chants.json'),
  };
}

const FILES = filesFor(ROOT, DATA);

// Settings the control panel may change. They live in data/state/settings.json and win over
// config.json, so the panel never rewrites your config file.
const SETTING_KEYS = {
  flavour: (v) => !!v,
  tickerSec: (v) => Math.max(4, Math.min(120, Math.round(Number(v) || 15))),
  // Twitch chat switches (Chat tab)
  chatChants: (v) => !!v,
  chatStats: (v) => !!v,
  chatModCommands: (v) => !!v,
  chatPolls: (v) => !!v,
};

class Store extends EventEmitter {
  constructor({ root = ROOT, dataDir = null } = {}) {
    super();
    this.root = root;
    this.dataDir = dataDir || (root === ROOT ? DATA : path.join(root, 'data'));
    this.files = filesFor(this.root, this.dataDir);
    this.snapshot = null;
    this.factsDoc = { facts: [] };
    this.xi = null;
    this.config = {};
    this.chants = {};
    this.settingsDoc = {};
    this.watcher = null;
    this.pending = new Set();
    this.timer = null;
    this.loadAll();
  }

  path(...parts) {
    return path.join(this.dataDir, ...parts);
  }

  loadAll() {
    for (const k of Object.keys(this.files)) this.load(k);
  }

  load(kind) {
    const f = this.files[kind];
    try {
      if (kind === 'snapshot') this.snapshot = readJson(f);
      if (kind === 'facts') this.factsDoc = readJson(f, { facts: [] }) || { facts: [] };
      if (kind === 'xi') this.xi = readJson(f);
      if (kind === 'config') this.config = readJson(f, {}) || {};
      if (kind === 'settings') this.settingsDoc = readJson(f, {}) || {};
      if (kind === 'chants') this.chants = readJson(f, {}) || {};
      return true;
    } catch (e) {
      // A half-edited file by hand: keep the last good copy and say so.
      this.emit('error', new Error(`${path.basename(f)}: ${e.message}`));
      return false;
    }
  }

  /** Effective panel settings: settings.json over config.json over defaults. */
  settings() {
    const s = this.settingsDoc || {};
    return {
      flavour: 'flavour' in s ? !!s.flavour : this.config?.facts?.flavour !== false,
      tickerSec: SETTING_KEYS.tickerSec(s.tickerSec ?? this.config?.facts?.tickerSec ?? 15),
      chatChants: s.chatChants !== false,
      chatStats: s.chatStats !== false,
      chatModCommands: s.chatModCommands !== false,
      chatPolls: s.chatPolls !== false,
    };
  }

  /** Save a partial settings change; unknown keys are ignored. Returns the effective settings. */
  saveSettings(patch = {}) {
    const next = { ...(this.settingsDoc || {}) };
    for (const [k, clean] of Object.entries(SETTING_KEYS)) if (k in patch) next[k] = clean(patch[k]);
    this.settingsDoc = next;
    writeJson(this.files.settings, next);
    return this.settings();
  }

  /** Facts to show, honouring the flavour setting (Claude's flavour lines can be switched off). */
  facts() {
    const flavourOn = this.settings().flavour;
    return (this.factsDoc.facts || []).filter((f) => flavourOn || f.source !== 'claude-flavour');
  }

  /** Write a data file and update memory straight away (the watcher's echo is harmless). */
  writeData(kind, value) {
    writeJson(this.files[kind], value);
    if (kind === 'snapshot') this.snapshot = value;
    if (kind === 'facts') this.factsDoc = value;
    if (kind === 'xi') this.xi = value;
  }

  watch() {
    const byFile = new Map(Object.entries(this.files).map(([k, f]) => [path.resolve(f), k]));
    this.watcher = chokidar.watch(Object.values(this.files), { ignoreInitial: true, awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 } });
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
    writeJson(this.path('state', `${name}.json`), value);
  }

  readState(name, fallback = null) {
    return readJson(this.path('state', `${name}.json`), fallback);
  }

  readDataFile(name, fallback = null) {
    return readJson(this.path(name), fallback);
  }

  writeDataFile(name, value) {
    writeJson(this.path(name), value);
  }

  readText(name) {
    try { return fs.readFileSync(this.path(name), 'utf8'); } catch { return null; }
  }

  writeText(name, text) {
    writeText(this.path(name), text);
  }

  close() {
    clearTimeout(this.timer);
    return this.watcher ? this.watcher.close() : Promise.resolve();
  }
}

module.exports = { Store, FILES, SETTING_KEYS };
