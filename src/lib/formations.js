'use strict';
// Formation slots on a normalised pitch: x 0 (left) → 1 (right), y 0 (attacking end) → 1 (own goal).

const SLOTS = {
  GK: [0.5, 0.92],
  DL: [0.12, 0.74], DCL: [0.32, 0.77], DC: [0.5, 0.78], DCR: [0.68, 0.77], DR: [0.88, 0.74],
  WBL: [0.1, 0.6], DMCL: [0.35, 0.63], DMC: [0.5, 0.64], DMCR: [0.65, 0.63], WBR: [0.9, 0.6],
  ML: [0.1, 0.45], MCL: [0.33, 0.47], MC: [0.5, 0.48], MCR: [0.67, 0.47], MR: [0.9, 0.45],
  AML: [0.13, 0.3], AMCL: [0.35, 0.31], AMC: [0.5, 0.32], AMCR: [0.65, 0.31], AMR: [0.87, 0.3],
  STCL: [0.36, 0.13], STC: [0.5, 0.12], STCR: [0.64, 0.13],
};

// Presets for the predicted-XI editor. Listed back to front, left to right.
const PRESETS = {
  '4-3-3': ['GK', 'DL', 'DCL', 'DCR', 'DR', 'MCL', 'MC', 'MCR', 'AML', 'STC', 'AMR'],
  '4-2-3-1': ['GK', 'DL', 'DCL', 'DCR', 'DR', 'DMCL', 'DMCR', 'AML', 'AMC', 'AMR', 'STC'],
  '4-4-2': ['GK', 'DL', 'DCL', 'DCR', 'DR', 'ML', 'MCL', 'MCR', 'MR', 'STCL', 'STCR'],
  '4-1-4-1': ['GK', 'DL', 'DCL', 'DCR', 'DR', 'DMC', 'ML', 'MCL', 'MCR', 'MR', 'STC'],
  '4-4-1-1': ['GK', 'DL', 'DCL', 'DCR', 'DR', 'ML', 'MCL', 'MCR', 'MR', 'AMC', 'STC'],
  '4-3-1-2': ['GK', 'DL', 'DCL', 'DCR', 'DR', 'MCL', 'MC', 'MCR', 'AMC', 'STCL', 'STCR'],
  '3-5-2': ['GK', 'DCL', 'DC', 'DCR', 'WBL', 'MCL', 'MC', 'MCR', 'WBR', 'STCL', 'STCR'],
  '3-4-3': ['GK', 'DCL', 'DC', 'DCR', 'ML', 'MCL', 'MCR', 'MR', 'AML', 'STC', 'AMR'],
  '3-4-1-2': ['GK', 'DCL', 'DC', 'DCR', 'WBL', 'DMC', 'MCR', 'WBR', 'AMCL', 'STCL', 'STCR'],
  '3-3-2-2': ['GK', 'DCL', 'DC', 'DCR', 'WBL', 'DMC', 'WBR', 'MCL', 'MCR', 'STCL', 'STCR'],
  '5-3-2': ['GK', 'WBL', 'DCL', 'DC', 'DCR', 'WBR', 'MCL', 'MC', 'MCR', 'STCL', 'STCR'],
  '5-2-3': ['GK', 'WBL', 'DCL', 'DC', 'DCR', 'WBR', 'MCL', 'MCR', 'AML', 'STC', 'AMR'],
};

const LINE = (slot) => (slot === 'GK' ? 'GK' : /^(DL|DCL|DC|DCR|DR)$/.test(slot) ? 'D'
  : /^(WBL|WBR|DMCL|DMC|DMCR)$/.test(slot) ? 'DM' : /^(ML|MCL|MC|MCR|MR)$/.test(slot) ? 'M'
    : /^AM/.test(slot) ? 'AM' : /^ST/.test(slot) ? 'ST' : '?');

/** "3-4-1-2"-style label: defenders, then wing-backs + DMs + mids, then AMs, then strikers. */
function formationLabel(slots) {
  const n = { D: 0, MID: 0, AM: 0, ST: 0 };
  for (const s of slots) {
    const l = LINE(s);
    if (l === 'D') n.D++;
    else if (l === 'DM' || l === 'M') n.MID++;
    else if (l === 'AM') n.AM++;
    else if (l === 'ST') n.ST++;
  }
  return [n.D, n.MID, n.AM, n.ST].filter((x) => x > 0).join('-');
}

/**
 * Assign slot names to pitch positions. With `allowed` (the slot buttons FM shows for the tactic),
 * each position gets the nearest unused allowed slot; otherwise the nearest of all slots.
 * Greedy on the globally closest pair, which is plenty for 11 well-separated players.
 */
function assignSlots(points, allowed = null) {
  const pool = (allowed && allowed.length ? allowed : Object.keys(SLOTS)).map((s) => s.toUpperCase()).filter((s) => SLOTS[s]);
  const result = new Array(points.length).fill(null);
  const pairs = [];
  points.forEach((p, i) => {
    if (typeof p.x !== 'number' || typeof p.y !== 'number') return;
    pool.forEach((s, j) => {
      const [sx, sy] = SLOTS[s];
      pairs.push({ i, j, d: (p.x - sx) ** 2 + (p.y - sy) ** 2 });
    });
  });
  pairs.sort((a, b) => a.d - b.d);
  const usedSlot = new Set();
  for (const { i, j } of pairs) {
    if (result[i] !== null || (usedSlot.has(j) && allowed)) continue;
    result[i] = pool[j];
    usedSlot.add(j);
  }
  return result.map((s) => s || '?');
}

module.exports = { SLOTS, PRESETS, formationLabel, assignSlots, LINE };
