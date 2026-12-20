'use strict';
// A small Twitch chat client: IRC over WebSocket, built on the `ws` package.
// Reads chat anonymously (justinfanNNNN) unless a bot username + oauth token are given, in which
// case it can also reply. Reconnects with backoff. No Twitch API calls, no other dependencies.

const { EventEmitter } = require('events');
const WebSocketImpl = require('ws');

const TWITCH_URL = 'wss://irc-ws.chat.twitch.tv:443';

const unescapeTag = (v) => String(v).replace(/\\(.)/g, (_, c) => ({ s: ' ', ':': ';', '\\': '\\', r: '\r', n: '\n' }[c] ?? c)).replace(/\\$/, '');

/** One IRC line → { tags, prefix, nick, command, params, trailing }. Pure. */
function parseIrc(line) {
  let rest = String(line || '').replace(/\r?\n$/, '');
  const out = { tags: {}, prefix: null, nick: null, command: null, params: [], trailing: null };
  if (rest.startsWith('@')) {
    const sp = rest.indexOf(' ');
    for (const pair of rest.slice(1, sp).split(';')) {
      const eq = pair.indexOf('=');
      const k = eq === -1 ? pair : pair.slice(0, eq);
      out.tags[k] = eq === -1 ? '' : unescapeTag(pair.slice(eq + 1));
    }
    rest = rest.slice(sp + 1);
  }
  if (rest.startsWith(':')) {
    const sp = rest.indexOf(' ');
    out.prefix = rest.slice(1, sp);
    out.nick = out.prefix.split('!')[0];
    rest = rest.slice(sp + 1);
  }
  const t = rest.indexOf(' :');
  if (t !== -1) { out.trailing = rest.slice(t + 2); rest = rest.slice(0, t); }
  const parts = rest.split(' ').filter(Boolean);
  out.command = parts.shift() || null;
  out.params = parts;
  return out;
}

/** A PRIVMSG → the chat message our command handler reads. */
function toMessage(m) {
  const badges = String(m.tags.badges || '').split(',').map((b) => b.split('/')[0]).filter(Boolean);
  const user = m.nick || '';
  return {
    user: user.toLowerCase(),
    display: m.tags['display-name'] || user,
    userId: m.tags['user-id'] || user.toLowerCase(),
    text: (m.trailing || '').replace(/^\u0001ACTION (.*)\u0001$/, '$1'),
    broadcaster: badges.includes('broadcaster'),
    mod: m.tags.mod === '1' || badges.includes('moderator') || badges.includes('broadcaster'),
    vip: badges.includes('vip'),
    channel: (m.params[0] || '').replace(/^#/, ''),
  };
}

const cleanChannel = (c) => String(c || '').trim().replace(/^#/, '').replace(/^https?:\/\/(www\.)?twitch\.tv\//i, '').split(/[/?]/)[0].toLowerCase();
const cleanToken = (t) => String(t || '').trim().replace(/^oauth:/i, '');

class TwitchClient extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.channel
   * @param {string} [o.username]  bot account (with oauth) for replies
   * @param {string} [o.oauth]
   * @param {string} [o.url]
   * @param {Function} [o.WebSocket]
   * @param {object} [o.timers]
   * @param {object} [o.limits]   { gapMs, perWindow, windowMs } reply throttling
   */
  constructor({ channel, username = '', oauth = '', url = TWITCH_URL, WebSocket = WebSocketImpl, timers = { setTimeout, clearTimeout, now: () => Date.now() }, limits = {} }) {
    super();
    this.channel = cleanChannel(channel);
    this.username = String(username || '').trim().toLowerCase();
    this.oauth = cleanToken(oauth);
    this.url = url;
    this.WebSocket = WebSocket;
    this.timers = timers;
    this.limits = { gapMs: 1500, perWindow: 20, windowMs: 30000, ...limits };
    this.ws = null;
    this.state = 'off';
    this.detail = '';
    this.anonymous = !(this.username && this.oauth);
    this.authFailed = false;
    this.retry = 0;
    this.reconnectTimer = null;
    this.stopped = true;
    this.outbox = [];
    this.sent = [];
    this.sendTimer = null;
    this.on('error', () => {}); // never crash the server over chat
  }

  get canReply() { return this.state === 'connected' && !this.anonymous; }

  status() {
    return {
      state: this.state,
      detail: this.detail,
      channel: this.channel || null,
      replies: this.canReply,
      bot: this.anonymous ? null : this.username,
      authFailed: this.authFailed,
    };
  }

  _status(state, detail = '') {
    this.state = state;
    this.detail = detail;
    this.emit('status', this.status());
  }

  start() {
    if (!this.channel) { this._status('off', 'No channel set'); return this; }
    this.stopped = false;
    this._connect();
    return this;
  }

  stop() {
    this.stopped = true;
    if (this.reconnectTimer) this.timers.clearTimeout(this.reconnectTimer);
    if (this.sendTimer) this.timers.clearTimeout(this.sendTimer);
    this.reconnectTimer = null;
    this.sendTimer = null;
    this.outbox = [];
    const ws = this.ws;
    this.ws = null;
    if (ws) { try { ws.removeAllListeners(); ws.on('error', () => {}); ws.close(); } catch { /* already closed */ } }
    this._status('off', 'Stopped');
  }

  _raw(line) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(`${line}\r\n`);
  }

  _connect() {
    if (this.stopped) return;
    this._status('connecting', this.retry ? 'Reconnecting…' : 'Connecting…');
    let ws;
    try { ws = new this.WebSocket(this.url); } catch (e) { this._scheduleReconnect(e.message); return; }
    this.ws = ws;
    ws.on('open', () => {
      this._raw('CAP REQ :twitch.tv/tags twitch.tv/commands');
      if (this.anonymous) {
        this._raw('PASS SCHMOOPIIE');
        this._raw(`NICK justinfan${10000 + Math.floor(Math.random() * 80000)}`);
      } else {
        this._raw(`PASS oauth:${this.oauth}`);
        this._raw(`NICK ${this.username}`);
      }
      this._raw(`JOIN #${this.channel}`);
    });
    ws.on('message', (data) => {
      for (const line of String(data).split('\r\n')) if (line) this._line(line);
    });
    ws.on('error', (e) => { this.detail = e.message; });
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (!this.stopped) this._scheduleReconnect(this.detail || 'Connection closed');
    });
  }

  _scheduleReconnect(why) {
    if (this.stopped) return;
    const ms = Math.min(30000, 1000 * 2 ** this.retry);
    this.retry += 1;
    this._status('connecting', `Reconnecting in ${Math.round(ms / 1000)}s (${why})`);
    this.reconnectTimer = this.timers.setTimeout(() => { this.reconnectTimer = null; this._connect(); }, ms);
  }

  _line(line) {
    const m = parseIrc(line);
    switch (m.command) {
      case 'PING': this._raw(`PONG :${m.trailing || 'tmi.twitch.tv'}`); break;
      case 'RECONNECT': if (this.ws) this.ws.close(); break;
      case 'ROOMSTATE':
      case 'JOIN':
        if (this.state !== 'connected' && (m.command === 'ROOMSTATE' || (m.nick && m.nick.toLowerCase() !== this.channel))) {
          this.retry = 0;
          this._status('connected', `Reading #${this.channel}`);
        }
        break;
      case 'NOTICE': {
        const text = m.trailing || '';
        this.emit('notice', text);
        if (/login authentication failed|improperly formatted auth|invalid nick/i.test(text) && !this.anonymous) {
          // Bad bot token: carry on reading chat anonymously; replies go to the overlay instead.
          this.authFailed = true;
          this.anonymous = true;
          this.emit('authFailed', text);
          if (this.ws) this.ws.close();
          this.retry = 0;
        }
        break;
      }
      case 'PRIVMSG':
        if (m.params[0]?.replace(/^#/, '').toLowerCase() === this.channel) this.emit('message', toMessage(m));
        break;
      default: break;
    }
  }

  /** Reply in chat (bot only). Queued and throttled to stay inside Twitch's limits. */
  say(text) {
    if (this.anonymous) return false;
    const t = String(text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 450);
    if (!t) return false;
    this.outbox.push(t);
    this._pump();
    return true;
  }

  _pump() {
    if (this.sendTimer || !this.outbox.length) return;
    const now = this.timers.now();
    this.sent = this.sent.filter((t) => now - t < this.limits.windowMs);
    const last = this.sent[this.sent.length - 1] ?? -Infinity;
    let wait = Math.max(0, last + this.limits.gapMs - now);
    if (this.sent.length >= this.limits.perWindow) wait = Math.max(wait, this.sent[0] + this.limits.windowMs - now);
    if (wait > 0 || this.state !== 'connected') {
      this.sendTimer = this.timers.setTimeout(() => { this.sendTimer = null; this._pump(); }, Math.max(wait, 250));
      return;
    }
    this._raw(`PRIVMSG #${this.channel} :${this.outbox.shift()}`);
    this.sent.push(now);
    if (this.outbox.length) this._pump();
  }
}

module.exports = { TwitchClient, parseIrc, toMessage, cleanChannel, cleanToken, TWITCH_URL };
