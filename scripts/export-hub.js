#!/usr/bin/env node
'use strict';
// npm run export-hub: writes a static, read-only copy of the save hub to ./public-hub, ready for
// Vercel (which runs this from vercel.json), Netlify, Cloudflare Pages or GitHub Pages. Same pages as
// http://localhost:PORT/hub/, relative links, no scripts that call home. It never copies the control
// panel, config, secrets or chat details, and it refuses to finish if any page mentions them.
//
//   node scripts/export-hub.js [--out <dir>] [--root <project dir>]

const fs = require('fs');
const path = require('path');
const { Store } = require('../src/store');
const { loadModel } = require('../src/hub/model');
const { renderPath, listPaths } = require('../src/hub/render');
const { ASSETS, FONTS, FONT_FILES } = require('../src/hub');

const SECRET_KEYS = ['anthropicApiKey', 'obsPassword', 'twitchBotOauth', 'twitchBotUsername'];

/** Strings that must never appear in the public copy. */
function forbiddenStrings({ root, config }) {
  const list = ['/api/', '/control', '/calibrate', '/overlay', 'obs-websocket', 'secrets.json', ...SECRET_KEYS];
  const add = (v) => { if (typeof v === 'string' && v.trim().length >= 4) list.push(v.trim()); };
  add(config?.twitch?.botUsername);
  const channel = String(config?.twitch?.channel || '').replace(/^#/, '').trim();
  if (channel) list.push(`twitch.tv/${channel}`, `#${channel}`);
  try {
    const secrets = JSON.parse(fs.readFileSync(path.join(root, 'secrets.json'), 'utf8'));
    for (const k of Object.keys(secrets)) add(secrets[k]);
  } catch { /* no secrets file: fine */ }
  return list;
}

function check(file, text, forbidden) {
  const hits = forbidden.filter((s) => text.includes(s));
  if (hits.length) throw new Error(`${file} contains something private (${hits.map((h) => (SECRET_KEYS.includes(h) || h.startsWith('/') ? h : `${h.slice(0, 2)}…`)).join(', ')}); export stopped`);
}

function exportHub({ root, out, store, log = () => {} } = {}) {
  root = root || path.join(__dirname, '..');
  out = path.resolve(out || path.join(root, 'public-hub'));
  if (out === path.resolve(root) || out === path.parse(out).root) throw new Error(`won't export into ${out}`);
  store = store || new Store({ root });
  const model = loadModel(store);
  const zones = store.config?.league?.zones;
  const forbidden = forbiddenStrings({ root, config: store.config });

  // Build everything in memory first, then swap the folder in.
  const files = new Map();
  for (const p of listPaths(model)) {
    const html = renderPath(model, p, { zones });
    if (html == null) throw new Error(`no page for ${p}`);
    check(p, html, forbidden);
    files.set(decodeURIComponent(p), html);
  }
  for (const f of fs.readdirSync(ASSETS)) {
    const text = fs.readFileSync(path.join(ASSETS, f), 'utf8');
    check(`assets/${f}`, text, forbidden);
    files.set(`assets/${f}`, text);
  }
  for (const f of FONT_FILES) files.set(`assets/fonts/${f}`, fs.readFileSync(path.join(FONTS, f)));
  files.set('404.html', renderPath(model, 'index.html', { zones }));
  files.set('.nojekyll', ''); // GitHub Pages: serve files as they are
  files.set('robots.txt', 'User-agent: *\nAllow: /\n');

  const tmp = `${out}.tmp-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  for (const [rel, body] of files) {
    const dest = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, body);
  }
  fs.rmSync(out, { recursive: true, force: true });
  fs.renameSync(tmp, out);
  const pages = [...files.keys()].filter((f) => f.endsWith('.html')).length;
  log(`Exported ${pages} pages to ${out}`);
  return { out, pages, files: [...files.keys()] };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  try {
    const { out } = exportHub({ out: opt('--out'), root: opt('--root') && path.resolve(opt('--root')), log: console.log });
    console.log('On Vercel, pushing to main rebuilds the site. Elsewhere, upload that folder (see README: "Publishing the hub").');
    console.log(`Preview it: open ${path.join(out, 'index.html')} in a browser.`);
  } catch (err) {
    console.error(`export-hub: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { exportHub, forbiddenStrings };
