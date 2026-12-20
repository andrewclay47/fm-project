'use strict';
// Chat commands. createChat() takes the message events from the Twitch client (or the panel's
// "Try a command" box) and calls the actions the server hands it. No I/O of its own, so it is
// tested with fake actions and a fake clock.
//
//   !1 … !4           poll vote (latest vote counts)
//   !goal [player]    mods: our goal (names a goal the score reader is waiting on)
//   !card <player>    mods: player card now
//   !fact             mods: a fact card now
//   !stats <player>   player card with "Requested by", cooldown
//   !hub              save hub link (bot reply, or a banner), cooldown
//   !<player>         that player's chant, cooldowns

const { findPlayer, normaliseName } = require('../lib/players');

const MOD_COMMANDS = new Set(['goal', 'card', 'fact']);
const RECENT_MAX = 40;

function createChat({ store, actions, clock = { now: () => Date.now() } }) {
  const until = new Map(); // cooldown key → time it ends
  const recent = [];
  const settings = () => store.settings();
  const cd = () => store.config.cooldowns || {};
  const squad = () => store.snapshot?.squad || [];
  const find = (q) => findPlayer(q, squad(), store.chants || {})?.player || null;

  function cooling(keys) {
    const now = clock.now();
    const left = Math.max(0, ...keys.map((k) => (until.get(k) || 0) - now));
    return left > 0 ? Math.ceil(left / 1000) : 0;
  }
  function startCooldowns(pairs) {
    const now = clock.now();
    for (const [k, sec] of pairs) if (sec > 0) until.set(k, now + sec * 1000);
  }

  function record(msg, outcome, note) {
    const entry = { at: new Date(clock.now()).toISOString(), user: msg.display || msg.user, mod: !!msg.mod, text: String(msg.text).slice(0, 120), outcome, note: note || null, test: !!msg.test };
    recent.unshift(entry);
    recent.length = Math.min(recent.length, RECENT_MAX);
    actions.onRecord?.(entry);
    return entry;
  }

  /** Cooldown-guarded command. Mods and the broadcaster skip cooldowns. */
  function guarded(msg, pairs, run) {
    if (!msg.mod) {
      const left = cooling(pairs.map(([k]) => k));
      if (left) return record(msg, 'cooldown', `${left}s cooldown`);
    }
    const res = run();
    if (res && res.ok === false) return record(msg, 'ignored', res.reason);
    if (!msg.mod) startCooldowns(pairs);
    return record(msg, 'ran', res?.note);
  }

  function handle(msg) {
    const text = String(msg?.text || '').trim();
    if (!text) return null;

    // Poll votes: "!2" or a bare "2". Not listed in recent commands (there can be hundreds).
    const vote = /^!?\s*([1-4])$/.exec(text);
    if (vote) {
      if (!settings().chatPolls || !actions.pollOpen?.()) return null;
      const ok = actions.vote(msg.userId || msg.user, Number(vote[1]));
      return ok ? { outcome: 'vote', option: Number(vote[1]) } : null;
    }
    if (!text.startsWith('!')) return null;

    const body = text.slice(1).trim();
    const [word = '', ...restWords] = body.split(/\s+/);
    const cmd = normaliseName(word);
    const arg = restWords.join(' ').trim();
    if (!cmd) return null;

    if (MOD_COMMANDS.has(cmd)) {
      if (!msg.mod) return record(msg, 'ignored', 'Mods only');
      if (!settings().chatModCommands) return record(msg, 'ignored', 'Mod commands are off');
      if (cmd === 'goal') {
        const p = arg ? find(arg) : null;
        if (arg && !p) return record(msg, 'ignored', `No player matches "${arg}"`);
        const res = actions.goal(p?.id || null, msg);
        return res?.ok === false ? record(msg, 'ignored', res.reason) : record(msg, 'ran', p ? `Goal: ${p.name}` : 'Goal');
      }
      if (cmd === 'card') {
        const p = arg && find(arg);
        if (!p) return record(msg, 'ignored', arg ? `No player matches "${arg}"` : 'Say which player');
        const res = actions.queuePlayer(p.id, {});
        return res?.ok === false ? record(msg, 'ignored', res.reason) : record(msg, 'ran', `Card: ${p.name}`);
      }
      const res = actions.showFact();
      return res?.ok === false ? record(msg, 'ignored', res.reason) : record(msg, 'ran', res?.note || 'Fact');
    }

    if (cmd === 'stats') {
      if (!settings().chatStats) return record(msg, 'ignored', '!stats is off');
      const p = arg && find(arg);
      if (!p) return record(msg, 'ignored', arg ? `No player matches "${arg}"` : 'Say which player');
      const sec = Number(cd().statsSec ?? 30);
      return guarded(msg, [['stats', sec], [`stats:${p.id}`, sec * 2]], () => {
        const res = actions.queuePlayer(p.id, { requestedBy: msg.display || msg.user });
        return res?.ok === false ? res : { note: `Stats: ${p.name}` };
      });
    }

    if (cmd === 'hub') {
      const url = String(store.config.hub?.publicUrl || '').trim();
      if (!url) return record(msg, 'ignored', 'No hub link in config.json yet');
      return guarded(msg, [['hub', Number(cd().hubSec ?? 60)]], () => {
        if (actions.canReply?.()) { actions.say(`Save hub: ${url}`); return { note: 'Posted the link in chat' }; }
        actions.banner({ label: 'Save hub', text: url });
        return { note: 'Shown on the overlay' };
      });
    }

    // Anything else: a player's chant. "!lima" or "!luis lima" or "!lima what a goal".
    if (!settings().chatChants) return null;
    const p = find(body) || (restWords.length ? find(word) : null);
    if (!p) return null; // most "!something" messages are other bots' commands: stay quiet
    return guarded(msg, [['chant', Number(cd().chantGlobalSec ?? 20)], [`chant:${p.id}`, Number(cd().chantPerPlayerSec ?? 90)]], () => {
      const res = actions.chant(p.id, msg);
      return res?.ok === false ? res : { note: `Chant: ${p.name}` };
    });
  }

  return {
    handle,
    recent: () => recent.slice(),
    resetCooldowns: () => until.clear(),
  };
}

module.exports = { createChat, MOD_COMMANDS };
