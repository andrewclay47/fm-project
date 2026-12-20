'use strict';
// Graphics rotation engine. Runs on the server so every overlay instance shows the same thing.
//
// Cycle: gap (gapSec) → pick a graphic → show it (showSec) → hide → gap → …
//  - weighted playlists per mode (general / match)
//  - never the same type twice in a row (when there's any other choice)
//  - player cards cycle through every eligible player before any repeats, weighted by interest
//  - "queue now" jumps the line (cutting the current graphic short), then rotation resumes
//  - alerts pause everything; rotation resumes after
//  - pausing stops automatic picks only: queued graphics still show
//
// Time and randomness are injected so tests can drive it.

const { EventEmitter } = require('events');

const TYPES = ['player', 'team', 'topScorers', 'topAssisters', 'form', 'xi', 'table', 'fact', 'nextFixture', 'tableUpdate'];

const DEFAULT_SETTINGS = {
  mode: 'general',
  paused: false,
  showSec: 12,
  gapSec: 45,
  playlists: {
    // "fact" lives in the ticker now; it stays queueable on demand.
    general: { player: 4, team: 1, topScorers: 1, topAssisters: 1, form: 1, xi: 1, table: 1, nextFixture: 1, fact: 0 },
    match: { player: 3, team: 1, topScorers: 1, topAssisters: 1, form: 1, xi: 1, table: 1, nextFixture: 0, fact: 0 },
  },
};

const QUEUED_GAP_MS = 1200; // breathing room between a cut-short graphic and the queued one
const START_DELAY_MS = 5000;
const AFTER_ALERT_MS = 2500;

const realClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (t) => clearTimeout(t) };

function mergeSettings(base, patch = {}) {
  const out = { ...base, ...patch, playlists: { ...base.playlists } };
  for (const [mode, list] of Object.entries(patch.playlists || {})) out.playlists[mode] = { ...(base.playlists[mode] || {}), ...list };
  out.showSec = Math.max(3, Math.min(120, Number(out.showSec) || base.showSec));
  out.gapSec = Math.max(0, Math.min(600, Number(out.gapSec ?? base.gapSec)));
  if (!out.playlists[out.mode]) out.mode = 'general';
  return out;
}

class Rotation extends EventEmitter {
  /**
   * @param {object} o
   * @param {(type: string, opts: object) => object|null} o.build  makes a graphic payload, or null if there's no data
   * @param {() => {id: string, weight: number}[]} o.players       eligible players with interest weights
   * @param {object} [o.settings]
   * @param {() => number} [o.rng]
   * @param {object} [o.clock]
   */
  constructor({ build, players = () => [], settings = {}, rng = Math.random, clock = realClock }) {
    super();
    this.build = build;
    this.players = players;
    this.rng = rng;
    this.clock = clock;
    this.settings = mergeSettings(DEFAULT_SETTINGS, settings);
    this.queue = [];
    this.current = null;
    this.lastType = null;
    this.shownPlayers = new Set();
    this.alertUntil = 0;
    this.timer = null;
    this.phase = 'stopped'; // stopped | gap | showing | alert | held
    this.seq = 0;
    this.held = null; // a graphic pinned on screen with no timer (a poll), until release()
  }

  start() {
    if (this.phase !== 'stopped') return;
    this.phase = 'gap';
    this._schedule(START_DELAY_MS, () => this._next());
    this._state();
  }

  stop() {
    this._clear();
    if (this.current) this._hide(false);
    this.phase = 'stopped';
    this._state();
  }

  /** Show something now: { type, playerId?, factId? }. Cuts the current graphic short. */
  queueNow(req) {
    if (!req || !TYPES.includes(req.type)) throw new Error(`Unknown graphic type: ${req && req.type}`);
    const graphic = this._make(req.type, req);
    if (!graphic) return null;
    if (this.held) { this.queue.push(graphic); this._state(); return graphic; } // waits for the poll to end
    this.queue.unshift(graphic);
    if (this.phase === 'alert' || this.phase === 'stopped') { this._state(); return graphic; }
    this._clear();
    if (this.current) {
      this._hide(false);
      this._schedule(QUEUED_GAP_MS, () => this._next());
    } else {
      this._schedule(0, () => this._next());
    }
    this._state();
    return graphic;
  }

  /** Clear whatever is on screen now (and anything queued). */
  hideNow() {
    this.queue = [];
    if (this.held) { this._state(); return; } // a poll stays up until it's ended
    this._clear();
    if (this.current) this._hide(true);
    else if (this.phase === 'gap') this._schedule(this.settings.gapSec * 1000, () => this._next());
    this._state();
  }

  /** An alert (goal, chant) is taking over the screen for `ms`. */
  pauseFor(ms, { banner = false } = {}) {
    const until = this.clock.now() + ms;
    // Only banners (chant/info) pausing the stage? A poll can take over without waiting.
    this.bannerOnly = (this.phase !== 'alert' || this.bannerOnly) && banner;
    this.alertUntil = Math.max(this.alertUntil, until);
    if (this.phase === 'stopped') return;
    this._clear();
    if (this.current) {
      // Put the interrupted graphic back at the front so it isn't lost.
      const cut = this.current;
      this._hide(false);
      if (cut.queued && !cut.held) this.queue.unshift(cut); // a held graphic comes back by itself
    }
    this.phase = 'alert';
    this._schedule(this.alertUntil - this.clock.now(), () => {
      this.phase = 'gap';
      this._schedule(AFTER_ALERT_MS, () => this._next());
      this._state();
    });
    this._state();
  }

  /** Pin a graphic on screen with no timer (a poll). The rotation waits until release(). */
  hold(graphic) {
    this.seq += 1;
    const prev = this.held;
    this.held = { ...graphic, id: `${graphic.type}-${this.seq}`, held: true, queued: true };
    if (this.phase === 'alert' && this.bannerOnly) { this.alertUntil = 0; this.phase = 'gap'; } // banners sit top centre
    if (this.phase === 'alert' || this.phase === 'stopped') { this._state(); return this.held; }
    this._clear();
    if (this.current && (!prev || this.current.id !== prev.id)) {
      const cut = this.current;
      this._hide(false);
      if (cut.queued) this.queue.unshift(cut);
    }
    this._showHeld();
    return this.held;
  }

  /** New contents for the pinned graphic (live poll bars): updates in place, no re-entry. */
  updateHeld(graphic) {
    if (!this.held) return null;
    this.held = { ...graphic, id: this.held.id, held: true, queued: true };
    if (this.current && this.current.id === this.held.id) {
      this.current = { ...this.held, shownAt: this.current.shownAt, until: null };
      this.emit('update', this.current);
    }
    return this.held;
  }

  /** Unpin: hide the held graphic and carry on with the rotation (queued graphics first). */
  release() {
    const h = this.held;
    if (!h) return;
    this.held = null;
    if (this.current && this.current.id === h.id) {
      this._clear();
      this._hide(false);
    }
    if (this.phase === 'gap') {
      this._schedule(this.queue.length ? QUEUED_GAP_MS : this.settings.gapSec * 1000, () => this._next());
    }
    this._state();
  }

  _showHeld() {
    this.current = { ...this.held, shownAt: this.clock.now(), until: null };
    this.phase = 'held';
    this.emit('show', this.current);
    this._state();
  }

  update(patch = {}) {
    const before = this.settings;
    this.settings = mergeSettings(before, patch);
    if (before.mode !== this.settings.mode) this.shownPlayers.clear();
    // Resuming from a pause with nothing on screen: pick the next graphic after the normal gap.
    if (before.paused && !this.settings.paused && this.phase === 'gap' && !this.timer) {
      this._schedule(this.settings.gapSec * 1000, () => this._next());
    }
    this._state();
    return this.settings;
  }

  state() {
    return {
      phase: this.phase,
      settings: this.settings,
      current: this.current,
      queue: this.queue.map((g) => ({ type: g.type, key: g.key, title: g.title })),
      lastType: this.lastType,
      playersShown: this.shownPlayers.size,
      held: this.held ? { type: this.held.type, key: this.held.key, title: this.held.title } : null,
    };
  }

  // ---- internals ----

  _next() {
    this.timer = null;
    if (this.phase === 'alert' || this.phase === 'stopped') return;
    if (this.held) { this._showHeld(); return; }
    let graphic = this.queue.shift() || null;
    if (!graphic) {
      if (this.settings.paused) { this.phase = 'gap'; this._state(); return; }
      graphic = this._pick();
    }
    if (!graphic) {
      // Nothing buildable right now (no data yet). Try again after a gap.
      this.phase = 'gap';
      this._schedule(Math.max(5, this.settings.gapSec) * 1000, () => this._next());
      this._state();
      return;
    }
    this._show(graphic);
  }

  _show(graphic) {
    this.current = { ...graphic, shownAt: this.clock.now(), until: this.clock.now() + this.settings.showSec * 1000 };
    this.phase = 'showing';
    if (graphic.type === 'player' && graphic.playerId) this.shownPlayers.add(graphic.playerId);
    this.emit('show', this.current);
    this._schedule(this.settings.showSec * 1000, () => {
      this._hide(true);
    });
    this._state();
  }

  _hide(scheduleNext) {
    const was = this.current;
    this.current = null;
    if (was) {
      this.lastType = was.type;
      this.emit('hide', was);
    }
    this.phase = this.phase === 'alert' ? 'alert' : 'gap';
    if (scheduleNext && this.held) { this._clear(); this._schedule(QUEUED_GAP_MS, () => this._next()); this._state(); return; }
    if (scheduleNext) {
      this._clear();
      const wait = this.queue.length ? QUEUED_GAP_MS : this.settings.gapSec * 1000;
      this._schedule(wait, () => this._next());
    }
    this._state();
  }

  _pick() {
    const list = this.settings.playlists[this.settings.mode] || {};
    let candidates = Object.entries(list).filter(([t, w]) => TYPES.includes(t) && w > 0);
    for (let tries = 0; tries < 12 && candidates.length; tries += 1) {
      const pool = candidates.length > 1 ? candidates.filter(([t]) => t !== this.lastType) : candidates;
      const type = this._weighted(pool.map(([t, w]) => ({ item: t, weight: w })));
      const g = this._make(type, {});
      if (g) return { ...g, queued: false };
      candidates = candidates.filter(([t]) => t !== type); // no data for this type right now
    }
    return null;
  }

  _make(type, req) {
    const opts = { ...req };
    if (type === 'player' && !opts.playerId) {
      opts.playerId = this._nextPlayer();
      if (!opts.playerId) return null;
    }
    const g = this.build(type, opts);
    if (!g) return null;
    this.seq += 1;
    return { ...g, type, playerId: opts.playerId || g.playerId || null, id: `${type}-${this.seq}`, queued: !!req.type };
  }

  /** Weighted pick among players not yet shown this cycle; a new cycle starts once everyone has been. */
  _nextPlayer() {
    const players = (this.players() || []).filter((p) => p && p.id && p.weight > 0);
    if (!players.length) return null;
    let pool = players.filter((p) => !this.shownPlayers.has(p.id));
    if (!pool.length) {
      this.shownPlayers.clear();
      pool = players;
    }
    return this._weighted(pool.map((p) => ({ item: p.id, weight: p.weight })));
  }

  _weighted(entries) {
    const total = entries.reduce((s, e) => s + e.weight, 0);
    let r = this.rng() * total;
    for (const e of entries) {
      r -= e.weight;
      if (r < 0) return e.item;
    }
    return entries[entries.length - 1].item;
  }

  _schedule(ms, fn) {
    this._clear();
    this.timer = this.clock.setTimeout(() => { this.timer = null; fn(); }, Math.max(0, ms));
  }

  _clear() {
    if (this.timer) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  _state() {
    this.emit('state', this.state());
  }
}

module.exports = { Rotation, DEFAULT_SETTINGS, TYPES, mergeSettings };
