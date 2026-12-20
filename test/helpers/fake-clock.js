'use strict';
/** Deterministic timers: advance(ms) runs everything due, in order. */
function fakeClock(start = 0) {
  let now = start;
  let id = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms) { id += 1; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout(t) { timers.delete(t); },
    pending: () => timers.size,
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
  };
}

module.exports = { fakeClock };
