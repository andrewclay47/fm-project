'use strict';
// Chants from chants.json (keyed by player id): a random line for chat's !<player> and for the goal
// celebration. Placeholders: {name} full name, {short} surname, {club} club nickname.

const { surname } = require('./lib/players');

function fill(line, player, club) {
  return String(line)
    .replace(/\{name\}/g, player.name)
    .replace(/\{short\}/g, surname(player.name))
    .replace(/\{club\}/g, club);
}

/** Starter entries for a squad: aliases from the surname, two placeholder lines to overwrite. */
function starterChants(squad) {
  const out = {};
  for (const p of squad || []) {
    if (!p?.id || !p.name) continue;
    const short = surname(p.name);
    out[p.id] = {
      name: p.name,
      aliases: short !== p.name ? [short] : [],
      chants: ['{short}! {short}! {short}!', 'Sing it loud for {name}!'],
    };
  }
  return out;
}

function createChants({ store, rng = Math.random }) {
  const last = new Map(); // playerId → last line index, so the same line doesn't come twice in a row
  const club = () => store.config?.club?.nickname || store.config?.club?.name || 'Andorra';

  return {
    all: () => store.chants || {},
    /** A chant line for the player, or null if they have none. */
    chantFor(playerId) {
      const p = (store.snapshot?.squad || []).find((x) => x.id === playerId);
      const lines = ((store.chants || {})[playerId]?.chants || []).filter((l) => typeof l === 'string' && l.trim());
      if (!p || !lines.length) return null;
      let i = Math.floor(rng() * lines.length);
      if (lines.length > 1 && i === last.get(playerId)) i = (i + 1) % lines.length;
      last.set(playerId, i);
      return fill(lines[i], p, club());
    },
  };
}

module.exports = { createChants, starterChants, fill };
