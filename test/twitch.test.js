'use strict';
// Twitch chat: IRC parsing, player lookup, the commands (cooldowns, mods, switches), the chat
// client against a fake Twitch IRC server, and the commands end to end through the API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const { parseIrc, toMessage, TwitchClient, cleanChannel } = require('../src/twitch/irc');
const { createChat } = require('../src/twitch/commands');
const { findPlayer } = require('../src/lib/players');
const { createChants, starterChants } = require('../src/chants');
const { createServer } = require('../src/server');
const { Store } = require('../src/store');
const { fakeClock } = require('./helpers/fake-clock');

const ROOT = path.resolve(__dirname, '..');
const SNAP = require(path.join(ROOT, 'data', 'stream-data.json'));
const SQUAD = SNAP.squad;

test('parseIrc: tags, badges, escaped values, PING', () => {
  const line = '@badge-info=subscriber/12;badges=moderator/1,subscriber/12;color=#FF0000;display-name=Mod\\sPerson;mod=1;user-id=123 :modperson!modperson@modperson.tmi.twitch.tv PRIVMSG #elstricolors :!lima vamos';
  const m = parseIrc(line);
  assert.equal(m.command, 'PRIVMSG');
  assert.deepEqual(m.params, ['#elstricolors']);
  assert.equal(m.trailing, '!lima vamos');
  assert.equal(m.tags['display-name'], 'Mod Person');
  const msg = toMessage(m);
  assert.deepEqual(
    { user: msg.user, display: msg.display, userId: msg.userId, text: msg.text, mod: msg.mod, broadcaster: msg.broadcaster },
    { user: 'modperson', display: 'Mod Person', userId: '123', text: '!lima vamos', mod: true, broadcaster: false },
  );
  const owner = toMessage(parseIrc('@badges=broadcaster/1;display-name=Andrew;mod=0;user-id=1 :andrew!andrew@andrew.tmi.twitch.tv PRIVMSG #andrew :hi'));
  assert.equal(owner.mod, true, 'the broadcaster counts as a mod');
  const viewer = toMessage(parseIrc('@badges=;display-name=fan;mod=0;user-id=9 :fan!fan@fan.tmi.twitch.tv PRIVMSG #andrew :\u0001ACTION waves\u0001'));
  assert.deepEqual([viewer.mod, viewer.text], [false, 'waves']);
  assert.deepEqual([parseIrc('PING :tmi.twitch.tv').command, parseIrc('PING :tmi.twitch.tv').trailing], ['PING', 'tmi.twitch.tv']);
  assert.equal(cleanChannel('https://www.twitch.tv/ElsTricolors'), 'elstricolors');
  assert.equal(cleanChannel('#ElsTricolors'), 'elstricolors');
});

test('findPlayer: surname, full name, accents, typo, alias; ties are no match', () => {
  const id = (q, chants) => findPlayer(q, SQUAD, chants)?.player.id || null;
  assert.equal(id('lima'), 'luis-lima');
  assert.equal(id('Luis Lima'), 'luis-lima');
  assert.equal(id('saenz'), 'adrian-saenz');
  assert.equal(id('SÁENZ'), 'adrian-saenz');
  assert.equal(id('kombila'), 'stefield-kombilla', 'one typo');
  assert.equal(id('bakhtaoui'), 'morad-el-bakhtaoui');
  assert.equal(id('el bakhtaoui'), 'morad-el-bakhtaoui');
  assert.equal(id('andre'), 'andre');
  assert.equal(id('gabriel'), 'simon-gabriel', 'a surname beats a first name');
  assert.equal(id('lim'), null, 'short names need to be exact');
  assert.equal(id('messi'), null);
  assert.equal(id('profe', { 'kilian-olivar': { aliases: ['El Profe'] } }), null);
  assert.equal(id('el profe', { 'kilian-olivar': { aliases: ['El Profe'] } }), 'kilian-olivar');
  const twins = [{ id: 'a', name: 'Dani García' }, { id: 'b', name: 'Pablo García' }];
  assert.equal(findPlayer('garcia', twins), null, 'two Garcías: no guess');
  assert.equal(findPlayer('dani', twins).player.id, 'a');
});

test('chants: placeholders, no repeat in a row, starter entries for the squad', () => {
  const starter = starterChants(SQUAD);
  assert.equal(Object.keys(starter).length, SQUAD.length);
  assert.deepEqual(starter['luis-lima'].aliases, ['Lima']);
  const store = { snapshot: SNAP, config: { club: { nickname: 'Andorra' } }, chants: { 'luis-lima': { chants: ['{short}! {short}!', 'Oh {name}, {club} love you'] } } };
  let i = 0;
  const seq = [0.1, 0.1, 0.9];
  const chants = createChants({ store, rng: () => seq[i++ % seq.length] });
  assert.equal(chants.chantFor('luis-lima'), 'Lima! Lima!');
  assert.equal(chants.chantFor('luis-lima'), 'Oh Luis Lima, Andorra love you', 'never the same line twice in a row');
  assert.equal(chants.chantFor('andre'), null);
});

// ---- commands ----

function chatSetup({ settings = {}, hub = 'https://hub.example/', poll = false, reply = false } = {}) {
  const clock = fakeClock(1_000_000);
  const calls = [];
  const store = {
    snapshot: SNAP,
    chants: {},
    config: { cooldowns: { chantGlobalSec: 20, chantPerPlayerSec: 90, statsSec: 30, hubSec: 60 }, hub: { publicUrl: hub } },
    settings: () => ({ chatChants: true, chatStats: true, chatModCommands: true, chatPolls: true, ...settings }),
  };
  const actions = {
    pollOpen: () => poll,
    vote: (u, n) => { calls.push(['vote', u, n]); return true; },
    canReply: () => reply,
    say: (t) => calls.push(['say', t]),
    banner: (b) => calls.push(['banner', b.text]),
    chant: (id) => { calls.push(['chant', id]); return { ok: true }; },
    queuePlayer: (id, o) => { calls.push(['player', id, o.requestedBy || null]); return { ok: true }; },
    showFact: () => { calls.push(['fact']); return { ok: true }; },
    goal: (id) => { calls.push(['goal', id]); return { ok: true }; },
  };
  const chat = createChat({ store, actions, clock });
  const viewer = (text, user = 'fan') => chat.handle({ user, display: user, userId: user, text, mod: false });
  const mod = (text) => chat.handle({ user: 'mod', display: 'Mod', userId: 'mod', text, mod: true });
  return { chat, calls, clock, viewer, mod, store };
}

test('chants from chat: global and per-player cooldowns, mods skip them, unknown names stay quiet', () => {
  const s = chatSetup();
  assert.equal(s.viewer('!lima').outcome, 'ran');
  assert.equal(s.viewer('!sibo', 'fan2').outcome, 'cooldown', 'global chant cooldown');
  s.clock.advance(20000);
  assert.equal(s.viewer('!sibo what a player').outcome, 'ran', 'extra words after the name are fine');
  s.clock.advance(20000);
  assert.match(s.viewer('!lima').note, /\d+s cooldown/, 'per-player cooldown (90 s)');
  assert.equal(s.mod('!lima').outcome, 'ran', 'mods skip cooldowns');
  assert.equal(s.viewer('!so'), null, 'other bots\u2019 commands are ignored');
  assert.equal(s.viewer('lima'), null, 'needs the !');
  s.clock.advance(90000);
  assert.equal(s.viewer('!Luis Lima').outcome, 'ran');
  assert.deepEqual(s.calls.filter((c) => c[0] === 'chant').map((c) => c[1]), ['luis-lima', 'kwasi-sibo', 'luis-lima', 'luis-lima']);
  assert.equal(s.chat.recent()[0].text, '!Luis Lima');
});

test('!stats: player card with the requester, cooldowns; !hub: bot reply or banner', () => {
  const s = chatSetup();
  assert.equal(s.viewer('!stats lima').outcome, 'ran');
  assert.deepEqual(s.calls.at(-1), ['player', 'luis-lima', 'fan']);
  assert.equal(s.viewer('!stats sibo').outcome, 'cooldown');
  s.clock.advance(30000);
  assert.equal(s.viewer('!stats lima').outcome, 'cooldown', 'same player: double cooldown');
  assert.equal(s.viewer('!stats sibo').outcome, 'ran');
  assert.equal(s.viewer('!stats nobody').outcome, 'ignored');

  assert.equal(s.viewer('!hub').outcome, 'ran');
  assert.deepEqual(s.calls.at(-1), ['banner', 'https://hub.example/']);
  assert.equal(s.viewer('!hub').outcome, 'cooldown');
  const b = chatSetup({ reply: true });
  b.viewer('!hub');
  assert.deepEqual(b.calls.at(-1), ['say', 'Save hub: https://hub.example/']);
  const none = chatSetup({ hub: '' });
  assert.equal(none.viewer('!hub').outcome, 'ignored');
  assert.equal(none.calls.length, 0);
});

test('mod commands: !goal / !card / !fact for mods only, no cooldown; switches turn things off', () => {
  const s = chatSetup();
  assert.equal(s.viewer('!goal lima').note, 'Mods only');
  assert.equal(s.viewer('!card lima').outcome, 'ignored');
  assert.equal(s.viewer('!fact').outcome, 'ignored');
  assert.equal(s.mod('!goal lima').outcome, 'ran');
  assert.equal(s.mod('!goal').outcome, 'ran', 'no name: a goal without a scorer');
  assert.equal(s.mod('!goal nobody').outcome, 'ignored', 'a typo never logs a goal');
  assert.equal(s.mod('!card sibo').outcome, 'ran');
  assert.equal(s.mod('!fact').outcome, 'ran');
  assert.deepEqual(s.calls, [['goal', 'luis-lima'], ['goal', null], ['player', 'kwasi-sibo', null], ['fact']]);

  const off = chatSetup({ settings: { chatChants: false, chatStats: false, chatModCommands: false, chatPolls: false }, poll: true });
  assert.equal(off.viewer('!lima'), null);
  assert.equal(off.viewer('!stats lima').note, '!stats is off');
  assert.equal(off.mod('!goal').note, 'Mod commands are off');
  assert.equal(off.viewer('!1'), null);
  assert.equal(off.calls.length, 0);
});

test('poll votes: !n or a bare number, only while a poll is open, not listed as commands', () => {
  const closed = chatSetup();
  assert.equal(closed.viewer('!2'), null);
  const s = chatSetup({ poll: true });
  assert.deepEqual(s.viewer('!2'), { outcome: 'vote', option: 2 });
  assert.deepEqual(s.viewer('3', 'fan2'), { outcome: 'vote', option: 3 });
  assert.equal(s.viewer('!5'), null);
  assert.deepEqual(s.calls, [['vote', 'fan', 2], ['vote', 'fan2', 3]]);
  assert.equal(s.chat.recent().length, 0);
});

// ---- the chat client against a fake Twitch IRC server ----

async function fakeTwitch() {
  const wss = new WebSocket.Server({ port: 0 });
  const conns = [];
  wss.on('connection', (ws) => {
    const c = { ws, lines: [] };
    conns.push(c);
    ws.on('message', (d) => {
      for (const line of String(d).split('\r\n').filter(Boolean)) {
        c.lines.push(line);
        if (line.startsWith('PASS oauth:bad')) c.bad = true;
        if (line.startsWith('JOIN ')) {
          if (c.bad) { ws.send(':tmi.twitch.tv NOTICE * :Login authentication failed\r\n'); return; }
          const nick = (c.lines.find((l) => l.startsWith('NICK ')) || 'NICK x').slice(5);
          ws.send(`:${nick}!${nick}@${nick}.tmi.twitch.tv JOIN ${line.slice(5)}\r\n@room-id=1 :tmi.twitch.tv ROOMSTATE ${line.slice(5)}\r\n`);
        }
      }
    });
  });
  await new Promise((r) => wss.on('listening', r));
  return { wss, conns, url: `ws://127.0.0.1:${wss.address().port}`, close: () => new Promise((r) => { for (const c of wss.clients) c.terminate(); wss.close(r); }) };
}

const until = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('timed out');
};
const quickTimers = { setTimeout: (f, ms) => setTimeout(f, Math.min(ms, 40)), clearTimeout, now: () => Date.now() };

test('chat client: anonymous read, PING/PONG, messages, reconnect after a drop', async (t) => {
  const tw = await fakeTwitch();
  const client = new TwitchClient({ channel: 'ElsTricolors', url: tw.url, timers: quickTimers });
  t.after(async () => { client.stop(); await tw.close(); });
  const msgs = [];
  client.on('message', (m) => msgs.push(m));
  client.start();
  await until(() => client.state === 'connected');
  const first = tw.conns[0];
  assert.deepEqual(first.lines.slice(0, 2), ['CAP REQ :twitch.tv/tags twitch.tv/commands', 'PASS SCHMOOPIIE']);
  assert.match(first.lines[2], /^NICK justinfan\d+$/);
  assert.equal(first.lines[3], 'JOIN #elstricolors');
  assert.equal(client.status().replies, false);
  assert.equal(client.say('hello'), false, 'anonymous: no replies');

  first.ws.send('PING :tmi.twitch.tv\r\n@badges=;display-name=Fan;user-id=7 :fan!fan@fan.tmi.twitch.tv PRIVMSG #elstricolors :!lima\r\n');
  await until(() => msgs.length === 1);
  assert.ok(first.lines.includes('PONG :tmi.twitch.tv'));
  assert.deepEqual([msgs[0].display, msgs[0].text, msgs[0].mod], ['Fan', '!lima', false]);

  first.ws.terminate();
  await until(() => tw.conns.length === 2 && client.state === 'connected');
  tw.conns[1].ws.send(':fan!fan@fan.tmi.twitch.tv PRIVMSG #elstricolors :still here\r\n');
  await until(() => msgs.length === 2);
});

test('chat client: bot login replies (throttled); a refused token falls back to reading anonymously', async (t) => {
  const tw = await fakeTwitch();
  const bot = new TwitchClient({ channel: 'elstricolors', username: 'AndorraBot', oauth: 'oauth:good', url: tw.url, timers: quickTimers, limits: { gapMs: 60 } });
  t.after(async () => { bot.stop(); await tw.close(); });
  bot.start();
  await until(() => bot.state === 'connected');
  assert.ok(tw.conns[0].lines.includes('PASS oauth:good'));
  assert.ok(tw.conns[0].lines.includes('NICK andorrabot'));
  assert.equal(bot.status().replies, true);
  const times = [];
  tw.conns[0].ws.on('message', (d) => { if (String(d).startsWith('PRIVMSG')) times.push(Date.now()); });
  for (const n of [1, 2, 3]) bot.say(`reply ${n}`);
  await until(() => times.length === 3);
  assert.ok(times[2] - times[0] >= 100, 'replies are spaced out');
  assert.ok(tw.conns[0].lines.includes('PRIVMSG #elstricolors :reply 3'));

  const bad = new TwitchClient({ channel: 'elstricolors', username: 'bot', oauth: 'bad', url: tw.url, timers: quickTimers });
  t.after(() => bad.stop());
  let refused = 0;
  bad.on('authFailed', () => { refused += 1; });
  bad.start();
  await until(() => refused === 1 && bad.state === 'connected');
  assert.ok(tw.conns.at(-1).lines.includes('PASS SCHMOOPIIE'), 'reconnected anonymously');
  assert.deepEqual([bad.status().replies, bad.status().authFailed], [false, true]);
});

// ---- end to end through the API ----

function tempRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-twitch-'));
  fs.copyFileSync(path.join(ROOT, 'config.json'), path.join(dir, 'config.json'));
  fs.copyFileSync(path.join(ROOT, 'chants.json'), path.join(dir, 'chants.json'));
  fs.cpSync(path.join(ROOT, 'data'), path.join(dir, 'data'), {
    recursive: true,
    filter: (src) => !/[\\/]state[\\/](match|rotation|settings|edits|stream-data\.prev|calibration|ocr|table-scan|ft-before|poll|poll-log)\.json$/.test(src) && !/match-log\.json$/.test(src),
  });
  return dir;
}

async function boot() {
  const root = tempRoot();
  const store = new Store({ root });
  const srv = createServer({ store, watch: false, log: { warn() {}, log() {} } });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const messages = [];
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  ws.on('message', (d) => messages.push(JSON.parse(d)));
  await new Promise((r) => ws.on('open', r));
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  const get = (p) => fetch(base + p).then((r) => r.json());
  return {
    root, store, srv, messages, post, get,
    say: (text, as = 'viewer') => post('/api/twitch/test', { text, as }),
    last: (type, pred = () => true) => [...messages].reverse().find((m) => m.type === type && pred(m)),
    async close() { ws.close(); await srv.close(); fs.rmSync(root, { recursive: true, force: true }); },
  };
}
const settle = (ms = 60) => new Promise((r) => setTimeout(r, ms));

test('API: chant banner, goal alert with chant + season tally, !goal names the goal the reader saw', async (t) => {
  const s = await boot();
  t.after(() => s.close());
  const status = await s.get('/api/twitch/status');
  assert.equal(status.status.state, 'off');
  assert.equal(status.settings.chatChants, true);

  const r = await s.say('!lima');
  assert.equal(r.body.result.outcome, 'ran');
  await settle();
  const chant = s.last('alert').alert;
  assert.equal(chant.kind, 'chant');
  assert.equal(chant.player, 'Luis Lima');
  assert.ok(['Lima! Lima! Lima!', 'Sing it loud for Luis Lima!'].includes(chant.text));
  assert.equal((await s.say('!lima')).body.result.outcome, 'cooldown');
  assert.equal(s.last('chat').entry.outcome, 'cooldown');

  // No match on: !goal does nothing.
  assert.equal((await s.say('!goal lima', 'mod')).body.result.outcome, 'ignored');

  await s.post('/api/match/start', { fixtureIndex: 0 });
  // The score reader spots a goal; a mod names the scorer from chat. One goal, not two.
  s.srv.matchOps.goal({ side: 'us', source: 'ocr' });
  assert.equal((await s.say('!goal lima', 'viewer')).body.result.note, 'Mods only');
  assert.equal((await s.say('!goal lima', 'mod')).body.result.outcome, 'ran');
  let entry = s.srv.matchOps.current();
  assert.equal(entry.events.length, 1);
  assert.deepEqual([entry.events[0].scorerId, entry.events[0].pending], ['luis-lima', false]);
  await settle();
  const goal = s.last('alert', (m) => m.alert.kind === 'goal').alert;
  const lima = SQUAD.find((p) => p.id === 'luis-lima');
  assert.equal(goal.scorer, 'Luis Lima');
  assert.equal(goal.tally, `${lima.goals + 1}${['th', 'st', 'nd', 'rd'][((lima.goals + 1) % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][(lima.goals + 1) % 100] || 'th'} goal of the season`);
  assert.ok(goal.chant && /Lima/.test(goal.chant));

  // Nothing waiting: !goal adds a goal (logged as from chat).
  await s.say('!goal sibo', 'mod');
  entry = s.srv.matchOps.current();
  assert.deepEqual(entry.events.map((e) => [e.scorerId, e.source]), [['luis-lima', 'ocr'], ['kwasi-sibo', 'chat']]);
  assert.equal(s.srv.getMatch()[entry.venue === 'A' ? 'awayScore' : 'homeScore'], 2);
});

test('API: polls through the routes; votes from chat; the stage holds the poll', async (t) => {
  const s = await boot();
  t.after(() => s.close());
  assert.equal((await s.post('/api/twitch/poll', { question: 'Q?', options: ['only one'] })).status, 400);
  const started = await s.post('/api/twitch/poll', { question: 'Man of the match?', options: ['Lima', 'Sibo', 'Akman'] });
  assert.equal(started.status, 200);
  assert.equal(s.srv.rotation.held.type, 'poll');
  assert.equal((await s.post('/api/twitch/poll', { question: 'Two?', options: ['a', 'b'] })).status, 409);
  assert.deepEqual((await s.say('!2')).body.result, { outcome: 'vote', option: 2 });
  assert.deepEqual((await s.say('!3', 'mod')).body.result, { outcome: 'vote', option: 3 });
  assert.deepEqual((await s.say('!3')).body.result, { outcome: 'vote', option: 3 }, 'the viewer changes their vote');
  const ended = await s.post('/api/twitch/poll/stop');
  assert.equal(ended.status, 200);
  assert.deepEqual(ended.body.last.options.map((o) => o.votes), [0, 0, 2]);
  assert.equal(ended.body.last.options[2].winner, true);
  const st = await s.get('/api/twitch/status');
  assert.equal(st.last.question, 'Man of the match?');
  assert.equal((await s.post('/api/twitch/poll/stop')).status, 409);
  await s.post('/api/twitch/poll/cancel'); // clear the result off the stage
  assert.equal(s.srv.rotation.held, null);
  assert.ok(fs.existsSync(path.join(s.root, 'data', 'state', 'poll-log.json')));
});

test('API: the panel switches turn chat features off', async (t) => {
  const s = await boot();
  t.after(() => s.close());
  await s.post('/api/settings', { chatChants: false });
  assert.equal((await s.say('!lima')).body.result.outcome, 'none');
  await s.post('/api/settings', { chatChants: true });
  assert.equal((await s.say('!lima')).body.result.outcome, 'ran');
});
