#!/usr/bin/env node
'use strict';
// npm start: runs the local server and prints the addresses for OBS and your phone.
// (Stage 5 adds the OCR worker here, restarted automatically if it crashes.)

const os = require('os');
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
  console.log('\nPress Ctrl+C to stop.\n');
  srv.start();
});

const shutdown = () => { srv.close().finally(() => process.exit(0)); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
