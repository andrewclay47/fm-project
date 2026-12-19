'use strict';
// Predicted XI editing for the control panel: validation, formation changes, reset to the video.
// Stored in data/state/xi.json as { source, formation, tacticName, xi:[{slot, playerId, name}], subs:[{playerId, name}] }.

const { SLOTS, PRESETS, formationLabel } = require('./lib/formations');

const MAX_SUBS = 12;

/** XI from the tactics screen read off the video (the same shape commit-snapshot writes). */
function xiFromTactics(snapshot) {
  const t = snapshot?.tactics;
  if (!t || !Array.isArray(t.xi) || !t.xi.length) return null;
  return {
    source: 'video',
    formation: t.formation || formationLabel(t.xi.map((x) => x.slot)),
    tacticName: t.name || null,
    xi: t.xi.map(({ slot, playerId, name }) => ({ slot, playerId, name })),
    subs: (t.subs || []).map(({ playerId, name }) => ({ playerId, name })),
    updatedAt: snapshot.meta?.updatedAt || new Date().toISOString(),
  };
}

/** Returns a list of problems; empty means it can be saved. */
function validateXi(xi, squad = []) {
  const problems = [];
  const known = new Map(squad.map((p) => [p.id, p]));
  const rows = Array.isArray(xi?.xi) ? xi.xi : [];
  const subs = Array.isArray(xi?.subs) ? xi.subs : [];
  if (rows.length !== 11) problems.push(`The XI needs 11 players (has ${rows.length})`);
  const filled = rows.filter((r) => r.playerId);
  if (filled.length < rows.length) problems.push(`${rows.length - filled.length} position(s) still empty`);

  const slots = new Set();
  for (const r of rows) {
    if (!SLOTS[r.slot]) problems.push(`Unknown position ${r.slot}`);
    else if (slots.has(r.slot)) problems.push(`Position ${r.slot} is used twice`);
    slots.add(r.slot);
  }
  if (rows.length && !rows.some((r) => r.slot === 'GK')) problems.push('No goalkeeper position');

  const seen = new Set();
  for (const r of [...filled, ...subs.filter((s) => s.playerId)]) {
    if (!known.has(r.playerId)) problems.push(`${r.name || r.playerId} is not in the squad`);
    if (seen.has(r.playerId)) problems.push(`${known.get(r.playerId)?.name || r.playerId} is picked twice`);
    seen.add(r.playerId);
  }
  if (subs.length > MAX_SUBS) problems.push(`At most ${MAX_SUBS} subs (has ${subs.length})`);
  return [...new Set(problems)];
}

/**
 * Switch to a preset formation. Players whose position exists in the new shape stay put; the rest
 * fill the new positions in order, back to front, so nobody is dropped.
 */
function changeFormation(xi, formation) {
  const slots = PRESETS[formation];
  if (!slots) throw new Error(`Unknown formation ${formation}`);
  const rows = xi?.xi || [];
  const order = (slot) => (SLOTS[slot] ? -SLOTS[slot][1] * 10 + SLOTS[slot][0] : 0); // own goal first, then left to right
  const kept = new Map();
  const spare = [];
  for (const r of [...rows].sort((a, b) => order(a.slot) - order(b.slot))) {
    if (r.playerId && slots.includes(r.slot) && !kept.has(r.slot)) kept.set(r.slot, r);
    else if (r.playerId) spare.push(r);
  }
  const free = slots.filter((s) => !kept.has(s)).sort((a, b) => order(a) - order(b));
  const out = slots.map((slot) => {
    if (kept.has(slot)) return { slot, playerId: kept.get(slot).playerId, name: kept.get(slot).name };
    return { slot, playerId: null, name: null };
  });
  for (const slot of free) {
    const r = spare.shift();
    if (!r) break;
    const o = out.find((x) => x.slot === slot);
    o.playerId = r.playerId;
    o.name = r.name;
  }
  return { ...xi, formation, xi: out };
}

/** Clean up what the phone sent: names from the squad, only the fields we store. */
function normaliseXi(input, squad = []) {
  const byId = new Map(squad.map((p) => [p.id, p]));
  const row = (r) => ({ playerId: r?.playerId || null, name: byId.get(r?.playerId)?.name || r?.name || null });
  const xi = (input?.xi || []).map((r) => ({ slot: String(r?.slot || '').toUpperCase(), ...row(r) }));
  const subs = (input?.subs || []).filter((r) => r?.playerId).map(row);
  return {
    source: 'edited',
    formation: input?.formation || formationLabel(xi.map((r) => r.slot)),
    tacticName: input?.tacticName || null,
    xi,
    subs,
    updatedAt: new Date().toISOString(),
  };
}

module.exports = { xiFromTactics, validateXi, changeFormation, normaliseXi, MAX_SUBS, PRESETS };
