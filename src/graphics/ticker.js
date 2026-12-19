'use strict';
// Fact ticker: one fact badge at a time in the bottom-right corner, every tickerSec seconds.
// Each loop shows every fact once, in a priority-weighted shuffle that avoids two of the same
// category back to back. A requested fact jumps in straight away; alerts hold the ticker.

const { EventEmitter } = require('events');

const realClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (t) => clearTimeout(t) };

class Ticker extends EventEmitter {
  /**
   * @param {object} o
   * @param {() => object[]} o.facts  current facts (already filtered for flavour on/off)
   * @param {number} [o.tickerSec]
   */
  constructor({ facts, tickerSec = 15, rng = Math.random, clock = realClock }) {
    super();
    this.facts = facts;
    this.tickerSec = tickerSec;
    this.rng = rng;
    this.clock = clock;
    this.order = [];
    this.current = null;
    this.timer = null;
    this.running = false;
    this.held = false;
    this.paused = false;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this._advance();
  }

  stop() {
    this.running = false;
    this._clear();
  }

  setInterval(sec) {
    this.tickerSec = Math.max(4, Math.min(120, Number(sec) || 15));
  }

  /** Show a specific fact now, then carry on. Returns the fact, or null if unknown. */
  show(factId) {
    const fact = (this.facts() || []).find((f) => f.id === factId);
    if (!fact) return null;
    this.order = this.order.filter((f) => f.id !== factId);
    this._display(fact, true);
    return fact;
  }

  /** Hide the ticker while an alert plays. */
  hold(ms) {
    this.held = true;
    this._clear();
    this.emit('hide');
    this.timer = this.clock.setTimeout(() => {
      this.held = false;
      if (this.running && !this.paused) this._advance();
    }, ms);
  }

  setPaused(paused) {
    this.paused = !!paused;
    if (this.paused) { this._clear(); this.emit('hide'); this.current = null; } else if (this.running && !this.held) this._advance();
  }

  /** Facts changed: start a fresh loop next time round. */
  refresh() {
    this.order = [];
  }

  state() {
    return { current: this.current, tickerSec: this.tickerSec, paused: this.paused, held: this.held, remaining: this.order.length };
  }

  _advance() {
    this._clear();
    if (!this.running || this.held || this.paused) return;
    if (!this.order.length) this.order = this._shuffle(this.facts() || []);
    const next = this.order.shift();
    if (!next) {
      this.current = null;
      this.emit('hide');
      this.timer = this.clock.setTimeout(() => this._advance(), this.tickerSec * 1000);
      return;
    }
    this._display(next, false);
  }

  _display(fact, requested) {
    this._clear();
    this.current = { ...fact, requested, shownAt: this.clock.now() };
    this.emit('fact', this.current);
    // A requested fact stays up a little longer.
    const ms = this.tickerSec * 1000 * (requested ? 1.5 : 1);
    if (!this.held && !this.paused) this.timer = this.clock.setTimeout(() => this._advance(), ms);
  }

  /** Priority-weighted shuffle (Efraimidis–Spirakis keys), then nudge apart same-category neighbours. */
  _shuffle(facts) {
    const keyed = facts.map((f) => ({ f, k: this.rng() ** (1 / Math.max(1, f.priority || 1)) }))
      .sort((a, b) => b.k - a.k)
      .map((x) => x.f);
    for (let i = 1; i < keyed.length; i += 1) {
      if (keyed[i].category !== keyed[i - 1].category) continue;
      const j = keyed.findIndex((f, idx) => idx > i && f.category !== keyed[i - 1].category);
      if (j > 0) [keyed[i], keyed[j]] = [keyed[j], keyed[i]];
    }
    return keyed;
  }

  _clear() {
    if (this.timer) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }
}

module.exports = { Ticker };
