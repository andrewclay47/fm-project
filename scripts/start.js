#!/usr/bin/env node
'use strict';
// npm start: runs the local server, starts the OCR worker (restarted if it crashes) and prints the
// addresses for OBS and your phone. Pass --no-ocr to run without the score reader.

const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { createServer } = require('../src/server');
const { loadConfig } = require('../src/lib/config');

const config = loadConfig();
const port = Number(process.env.PORT) || config.port || 3030;
const srv = createServer();

function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
}

srv.server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${port} is already in use. Is the server already running? Change "port" in config.json to use another.`);
  else console.error(e);
  process.exit(1);
});

srv.server.listen(port, '0.0.0.0', () => {
  const local = `http://localhost:${port}`;
  const lan = lanAddresses().map((ip) => `http://${ip}:${port}`);
  console.log('\nEls Tricolors stream server is running.\n');
  console.log('OBS browser sources (1920x1080):');
  for (const p of ['stage', 'alerts', 'scoreboard', 'ticker']) console.log(`  ${local}/overlay/${p}`);
  console.log(`  ${local}/overlay/all  (everything in one source, if you prefer)`);
  if (lan.length) {
    console.log('\nFrom your phone (same Wi-Fi):');
    for (const u of lan) console.log(`  ${u}/control`);
  }
  if (!srv.store.snapshot) console.log('\nNo data yet: record a walkthrough and run /update-from-video in Claude Code.');
  if (srv.store.snapshot) {
    const m = srv.store.snapshot.meta || {};
    console.log(`\nData: ${m.inGameDate} (${m.season}), ${srv.store.facts().length} facts.`);
  }
  for (const w of require('../src/graphics/layout').computeLayout(config.layout).warnings) console.log(`Layout warning: ${w}`);
  console.log(`\nSave hub: ${local}/hub${lan[0] ? `  (phone: ${lan[0]}/hub)` : ''}`);
  console.log(`Score reader calibration (on this PC): ${local}/calibrate`);
  const channel = String(config.twitch?.channel || '').trim();
  console.log(channel ? `Twitch chat: reading #${channel.replace(/^#/, '').toLowerCase()} (status on the Chat tab)` : 'Twitch chat: off (add your channel to config.json → twitch.channel)');
  console.log('\nPress Ctrl+C to stop.\n');
  srv.start();
  startWorker(port);
});

// ---- OCR worker (Python) ----
const ROOT = path.resolve(__dirname, '..');
let worker = null;
let stopping = false;
let quickExits = 0;

function venvPython() {
  const p = process.platform === 'win32' ? path.join(ROOT, '.venv', 'Scripts', 'python.exe') : path.join(ROOT, '.venv', 'bin', 'python');
  return fs.existsSync(p) ? p : null;
}

function startWorker(port) {
  if (process.argv.includes('--no-ocr')) return;
  const py = venvPython();
  if (!py) {
    console.log('[ocr] Score reader not started: the Python environment (.venv) is missing. Run "npm run setup".');
    return;
  }
  const started = Date.now();
  worker = spawn(py, ['-u', path.join('ocr', 'worker.py'), '--server', `http://127.0.0.1:${port}`], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  const relay = (stream) => {
    let buf = '';
    stream.on('data', (d) => {
      buf += d;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const l of lines) if (l.trim()) console.log(l.startsWith('[ocr]') ? l : `[ocr] ${l}`);
    });
  };
  relay(worker.stdout);
  relay(worker.stderr);
  worker.on('exit', (code) => {
    worker = null;
    if (stopping) return;
    quickExits = Date.now() - started < 10000 ? quickExits + 1 : 0;
    if (quickExits >= 5) {
      console.log('[ocr] The score reader keeps stopping, so it is switched off for now. Run "npm run setup" to repair the Python packages, then restart.');
      return;
    }
    const wait = Math.min(30000, 2000 * 2 ** quickExits);
    console.log(`[ocr] Score reader stopped (exit ${code}); restarting in ${Math.round(wait / 1000)}s.`);
    setTimeout(() => startWorker(port), wait);
  });
}

const shutdown = () => {
  stopping = true;
  if (worker) worker.kill();
  srv.close().finally(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
