'use strict';
// Twitch chat + polls for the server: connects the chat client, runs the commands against the
// stage, alerts and match log, and exposes the /api/twitch routes for the Chat tab.

const fs = require('fs');
const path = require('path');
const express = require('express');
const { TwitchClient } = require('./irc');
const { createChat } = require('./commands');
const { createPolls } = require('./poll');

function readSecrets(root) {
  try { return JSON.parse(fs.readFileSync(path.join(root, 'secrets.json'), 'utf8')) || {}; } catch { return {}; }
}

function createTwitch({ store, rotation, alert, matchOps, getMatch, chants, broadcast, log = console, Client = TwitchClient, clientOptions = {}, clock, pollClock }) {
  let client = null;
  let connKey = null;
  let factIndex = 0;
  let warnedAuth = false;

  const status = () => (client ? client.status() : { state: 'off', detail: 'Add your channel to config.json (twitch.channel)', channel: null, replies: false, bot: null, authFailed: false });
  const canReply = () => !!client && client.canReply;
  const say = (text) => (canReply() ? client.say(text) : false);

  const polls = createPolls({ store, rotation, broadcast, say, ...(pollClock ? { clock: pollClock } : {}) });

  const actions = {
    pollOpen: () => polls.isOpen(),
    vote: (userId, n) => polls.vote(userId, n),
    canReply,
    say,
    banner: ({ label, text }) => alert({ kind: 'info', label, text }),
    chant(playerId, msg) {
      const p = (store.snapshot?.squad || []).find((x) => x.id === playerId);
      const line = chants.chantFor(playerId);
      if (!p || !line) return { ok: false, reason: 'No chant for this player in chants.json' };
      alert({ kind: 'chant', player: p.name, text: line, by: msg.display || msg.user });
      return { ok: true };
    },
    queuePlayer(playerId, { requestedBy } = {}) {
      const g = rotation.queueNow({ type: 'player', playerId, ...(requestedBy ? { requestedBy } : {}) });
      return g ? { ok: true } : { ok: false, reason: 'Nothing to show for that player' };
    },
    showFact() {
      const facts = store.facts();
      if (!facts.length) return { ok: false, reason: 'No facts yet' };
      const f = facts[factIndex % facts.length];
      factIndex += 1;
      rotation.queueNow({ type: 'fact', factId: f.id });
      return { ok: true, note: `Fact: ${f.badge || f.id}` };
    },
    goal(playerId) {
      const m = getMatch();
      const entry = matchOps.current();
      if (!m.active || !entry || entry.endedAt) return { ok: false, reason: 'No match in progress' };
      try {
        // The score reader saw a goal and is waiting for a name: name that one, don't add another.
        const waiting = [...(entry.events || [])].reverse().find((e) => e.side === 'us' && e.pending);
        if (waiting) matchOps.nameGoal(waiting.id, playerId ? { playerId } : {});
        else matchOps.goal({ side: 'us', playerId: playerId || undefined, source: 'chat' });
        return { ok: true };
      } catch (e) {
        return { ok: false, reason: e.message };
      }
    },
    onRecord: (entry) => broadcast('chat', { entry }),
  };

  const chat = createChat({ store, actions, ...(clock ? { clock } : {}) });

  function settingsKey() {
    const t = store.config.twitch || {};
    const secrets = readSecrets(store.root);
    const user = String(t.botUsername || secrets.twitchBotUsername || '').trim();
    const oauth = String(secrets.twitchBotOauth || '').trim();
    return { channel: String(t.channel || '').trim(), user, oauth, key: JSON.stringify([t.channel, user, oauth]) };
  }

  function connect() {
    const { channel, user, oauth, key } = settingsKey();
    if (key === connKey && client) return;
    disconnect();
    connKey = key;
    if (!channel) { broadcast('twitch', { status: status() }); return; }
    client = new Client({ channel, username: user, oauth, ...clientOptions });
    client.on('status', (s) => {
      broadcast('twitch', { status: s });
      if (s.state === 'connected') log.log?.(`[twitch] ${s.detail}${s.replies ? ` (replying as ${s.bot})` : ''}`);
    });
    client.on('message', (msg) => {
      try { chat.handle(msg); } catch (e) { log.warn?.(`[twitch] ${e.message}`); }
    });
    client.on('authFailed', () => {
      if (!warnedAuth) log.warn?.('[twitch] the bot login was refused (check twitchBotOauth in secrets.json); reading chat without replies');
      warnedAuth = true;
    });
    client.start();
  }

  function disconnect() {
    if (client) { client.removeAllListeners(); client.stop(); }
    client = null;
    connKey = null;
  }

  // ---- routes ----
  const r = express.Router();
  const fail = (res, e) => res.status(e.status || 400).json({ error: e.message });
  const fullStatus = () => ({
    status: status(),
    ...polls.status(),
    recent: chat.recent(),
    settings: store.settings(),
    cooldowns: store.config.cooldowns || {},
    hubUrl: !!String(store.config.hub?.publicUrl || '').trim(),
  });

  r.get('/twitch/status', (req, res) => res.json(fullStatus()));
  r.post('/twitch/poll', (req, res) => { try { res.json({ poll: polls.start(req.body || {}) }); } catch (e) { fail(res, e); } });
  r.post('/twitch/poll/stop', (req, res) => { try { res.json({ last: polls.stop() }); } catch (e) { fail(res, e); } });
  r.post('/twitch/poll/cancel', (req, res) => { try { polls.cancel(); res.json({ ok: true }); } catch (e) { fail(res, e); } });
  r.post('/twitch/reconnect', (req, res) => { connKey = null; connect(); res.json({ status: status() }); });
  // "Try a command" on the Chat tab: runs through exactly the same handler as real chat.
  r.post('/twitch/test', (req, res) => {
    const text = String(req.body?.text || '').trim().slice(0, 200);
    if (!text) return fail(res, new Error('Type a command, e.g. !stats Lima'));
    const mod = req.body?.as === 'mod';
    const result = chat.handle({ user: mod ? 'panel-mod' : 'panel-viewer', display: mod ? 'Test mod' : 'Test viewer', userId: mod ? 'panel-mod' : 'panel-viewer', text, mod, broadcaster: false, test: true });
    return res.json({ result: result || { outcome: 'none', note: 'Not a command, or no player by that name' }, recent: chat.recent() });
  });

  return {
    routes: r,
    chat,
    polls,
    status,
    start() { polls.restore(); connect(); },
    applyConfig: connect,
    stop() { polls.close(); disconnect(); },
  };
}

module.exports = { createTwitch, readSecrets };
