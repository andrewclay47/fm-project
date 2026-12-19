#!/usr/bin/env node
'use strict';
// Run a Python script with the project's virtualenv on Windows or Linux/macOS.
// Usage: node scripts/py.js scripts/frames.py --classify
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
function pythonPath() {
  const candidates = process.platform === 'win32'
    ? [path.join(ROOT, '.venv', 'Scripts', 'python.exe')]
    : [path.join(ROOT, '.venv', 'bin', 'python')];
  const found = candidates.find((p) => fs.existsSync(p));
  if (found) return found;
  console.error('Python virtualenv not found (.venv). Run "npm run setup" (or start.bat) first.');
  process.exit(1);
}

if (require.main === module) {
  const r = spawnSync(pythonPath(), process.argv.slice(2), { stdio: 'inherit', cwd: ROOT });
  process.exit(r.status ?? 1);
}
module.exports = { pythonPath };
