'use strict';
// Decides which OCR readings to believe. Pure: feed it readings, it returns what's confirmed.
//
//  - Nothing counts unless the anchor (a fixed part of FM's match screen) is visible, so menus,
//    replays and the tactics screen can't produce fake goals.
//  - A score must be read the same way `confirmReads` times in a row (more for a jump of 2+ goals).
//  - Scores never go down within a match: a lower reading is a misread (or you went back a screen).
//  - The clock only moves forward, except for HT/FT; a big jump needs two reads that agree.

const { parseScore, parseScorePair, parseClock, clockValue } = require('./parse');

const DEFAULTS = { confirmReads: 2, minConfidence: 0.4, anchorThreshold: 0.7, bigClockJump: 15 };

class ScoreReader {
  constructor(opts = {}) {
    this.opts = { ...DEFAULTS, ...opts };
    this.reset();
  }

  /** New match: forget everything. `start` lets you seed the score the board already shows. */
  reset(start = { home: 0, away: 0 }) {
    this.score = { home: start.home ?? 0, away: start.away ?? 0 };
    this.candidate = null;
    this.clock = null;
    this.clockCandidate = null;
    this.last = null;
  }

  /** Raise the floor when goals are logged by hand, so OCR never "re-detects" them. */
  setFloor(home, away) {
    this.score.home = Math.max(this.score.home, home);
    this.score.away = Math.max(this.score.away, away);
  }

  /**
   * @param {{fields:object, anchor:number|null}} reading
   * @returns {{onScreen:boolean, reason?:string, score:{home,away}, goals:{home:number, away:number},
   *            clock:object|null, clockChanged:boolean, read:{score?:number[], clock?:object}}}
   */
  push(reading) {
    const o = this.opts;
    const out = { onScreen: true, score: { ...this.score }, goals: { home: 0, away: 0 }, clock: this.clock, clockChanged: false, read: {}, notes: [] };
    const anchor = reading?.anchor;
    if (anchor != null && anchor < o.anchorThreshold) {
      out.onScreen = false;
      out.reason = `match screen not visible (anchor ${anchor.toFixed(2)})`;
      this.candidate = null;
      this.last = out;
      return out;
    }
    const f = reading?.fields || {};
    const ok = (x) => x && typeof x.text === 'string' && (x.conf ?? 0) >= o.minConfidence;

    // ---- score ----
    let pair = null;
    if (ok(f.score)) pair = parseScorePair(f.score.text);
    if (!pair && ok(f.homeScore) && ok(f.awayScore)) {
      const h = parseScore(f.homeScore.text);
      const a = parseScore(f.awayScore.text);
      if (h != null && a != null) pair = [h, a];
    }
    if (pair) {
      out.read.score = pair;
      const [h, a] = pair;
      if (h < this.score.home || a < this.score.away) {
        out.notes.push(`read ${h}–${a}, lower than ${this.score.home}–${this.score.away}: ignored`);
        this.candidate = null;
      } else if (h === this.score.home && a === this.score.away) {
        this.candidate = null;
      } else {
        const key = `${h}-${a}`;
        this.candidate = this.candidate && this.candidate.key === key ? { key, h, a, n: this.candidate.n + 1 } : { key, h, a, n: 1 };
        const jump = (h - this.score.home) + (a - this.score.away);
        const need = o.confirmReads + (jump > 1 ? 2 : 0);
        if (this.candidate.n >= need) {
          out.goals = { home: h - this.score.home, away: a - this.score.away };
          this.score = { home: h, away: a };
          out.score = { ...this.score };
          this.candidate = null;
        }
      }
    }

    // ---- clock ----
    if (ok(f.clock)) {
      const c = parseClock(f.clock.text);
      if (c) {
        out.read.clock = c;
        const accept = () => { out.clockChanged = !this.clock || this.clock.display !== c.display; this.clock = c; this.clockCandidate = null; };
        if (c.token) {
          accept();
        } else {
          const now = clockValue(c);
          const prev = clockValue(this.clock);
          if (prev == null || this.clock?.token) {
            // First reading, or coming out of HT: only a jump into the 2nd half (or a fresh start) is fine.
            if (this.clock?.token === 'HT' && now < 45) { out.notes.push(`clock ${c.display} after HT: ignored`); } else accept();
          } else if (now < prev) {
            out.notes.push(`clock ${c.display} went backwards from ${this.clock.display}: ignored`);
          } else if (now - prev > o.bigClockJump) {
            const cand = this.clockCandidate;
            if (cand && Math.abs(clockValue(cand) - now) <= 2) accept();
            else { this.clockCandidate = c; out.notes.push(`clock jumped to ${c.display}: waiting for a second read`); }
          } else accept();
        }
      }
    }
    out.clock = this.clock;
    this.last = out;
    return out;
  }
}

module.exports = { ScoreReader, DEFAULTS };
