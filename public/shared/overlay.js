// Shared overlay client: websocket with auto-reconnect, club colours, layout boxes, helpers.
// Each overlay module calls Overlay.on(type, handler). Works in OBS browser sources and normal tabs.
(function () {
  'use strict';
  const handlers = {};
  const params = new URLSearchParams(location.search);
  const state = { config: null, connected: false };

  if (params.has('preview')) document.body.classList.add('preview');

  const conn = document.createElement('div');
  conn.className = 'conn';
  conn.textContent = 'Reconnecting to server…';
  document.body.appendChild(conn);

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function ord(n) {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  function applyConfig(config) {
    state.config = config;
    const c = (config.club && config.club.colours) || {};
    const root = document.documentElement.style;
    if (c.primary) root.setProperty('--primary', c.primary);
    if (c.secondary) root.setProperty('--secondary', c.secondary);
    if (c.accent) root.setProperty('--accent', c.accent);
    if (c.text) root.setProperty('--text', c.text);
    const layout = config.layout || {};
    for (const el of document.querySelectorAll('[data-region]')) {
      const box = layout[el.dataset.region];
      if (!box) continue;
      Object.assign(el.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` });
    }
    if (document.body.classList.contains('preview')) {
      document.querySelectorAll('.safe-zone').forEach((n) => n.remove());
      for (const z of layout.safeZones || []) {
        const d = document.createElement('div');
        d.className = 'safe-zone';
        Object.assign(d.style, { left: `${z.x}px`, top: `${z.y}px`, width: `${z.w}px`, height: `${z.h}px` });
        d.textContent = `${z.name || 'safe zone'} (kept clear)`;
        document.body.prepend(d);
      }
    }
  }

  function emit(type, msg) {
    for (const fn of handlers[type] || []) {
      try { fn(msg); } catch (e) { console.error(`[overlay] ${type} handler failed`, e); }
    }
  }

  let delay = 500;
  function connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => { delay = 500; state.connected = true; conn.classList.remove('down'); };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.type === 'hello' || msg.type === 'config') applyConfig(msg.config);
      emit(msg.type, msg);
    };
    ws.onclose = () => {
      state.connected = false;
      conn.classList.add('down');
      setTimeout(connect, delay);
      delay = Math.min(delay * 2, 8000);
    };
    ws.onerror = () => ws.close();
  }

  /** Shrink text until it fits its box (used by the ticker and long names). */
  function fit(el, { min = 16, max } = {}) {
    let size = max || parseFloat(getComputedStyle(el).fontSize);
    el.style.fontSize = `${size}px`;
    while ((el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) && size > min) {
      size -= 1;
      el.style.fontSize = `${size}px`;
    }
  }

  window.Overlay = {
    on(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    esc, ord, fit, state, params,
    start() { connect(); },
  };
})();
