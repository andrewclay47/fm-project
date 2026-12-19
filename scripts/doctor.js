#!/usr/bin/env node
'use strict';
// Checks that Node, Python and ffmpeg are installed and offers the winget command for anything missing.
// With --setup it also creates the Python virtualenv (.venv) and installs ocr/requirements.txt.
//   npm run doctor        check only
//   npm run setup         check + create/refresh .venv + npm install
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WIN = process.platform === 'win32';
const setup = process.argv.includes('--setup');

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', shell: WIN, cwd: ROOT, ...opts });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}
function version(cmd, args = ['--version']) {
  const r = run(cmd, args);
  return r.ok ? r.out.split('\n')[0] : null;
}

const checks = [];
const nodeMajor = Number(process.versions.node.split('.')[0]);
checks.push({ name: 'Node.js', ok: nodeMajor >= 20, detail: `v${process.versions.node}${nodeMajor < 20 ? ' (need 20 or newer)' : ''}`, winget: 'OpenJS.NodeJS.LTS' });

let python = null;
for (const cand of WIN ? [['py', ['-3']], ['python', []]] : [['python3', []], ['python', []]]) {
  const v = version(cand[0], [...cand[1], '--version']);
  if (v && /Python 3\.(9|1\d)/.test(v)) { python = { cmd: cand[0], pre: cand[1], v }; break; }
}
checks.push({ name: 'Python 3.9+', ok: !!python, detail: python ? python.v : 'not found', winget: 'Python.Python.3.12' });
const ff = version('ffmpeg', ['-version']);
checks.push({ name: 'ffmpeg', ok: !!ff, detail: ff ? ff.replace(/ Copyright.*/, '') : 'not found', winget: 'Gyan.FFmpeg' });
const fp = version('ffprobe', ['-version']);
checks.push({ name: 'ffprobe', ok: !!fp, detail: fp ? 'found' : 'not found (comes with ffmpeg)', winget: 'Gyan.FFmpeg' });

const venvPy = WIN ? path.join(ROOT, '.venv', 'Scripts', 'python.exe') : path.join(ROOT, '.venv', 'bin', 'python');
const hasVenv = fs.existsSync(venvPy);
checks.push({ name: 'Python env (.venv)', ok: hasVenv, detail: hasVenv ? 'found' : 'missing: run "npm run setup"' });
const hasModules = fs.existsSync(path.join(ROOT, 'node_modules'));
checks.push({ name: 'Node packages', ok: hasModules, detail: hasModules ? 'installed' : 'missing: run "npm install"' });

console.log('\nEls Tricolors stream kit: system check\n');
for (const c of checks) console.log(`  ${c.ok ? '✓' : '✗'} ${c.name.padEnd(20)} ${c.detail}`);
const missing = checks.filter((c) => !c.ok && c.winget);
if (missing.length) {
  console.log('\nInstall what\'s missing (PowerShell), then open a NEW terminal so PATH updates:');
  for (const id of [...new Set(missing.map((c) => c.winget))]) console.log(`  winget install -e --id ${id}`);
}

if (setup) {
  if (!python) {
    console.error('\nCan\'t set up the Python environment until Python is installed.');
    process.exit(1);
  }
  if (!hasVenv) {
    console.log('\nCreating .venv …');
    const r = spawnSync(python.cmd, [...python.pre, '-m', 'venv', '.venv'], { stdio: 'inherit', cwd: ROOT, shell: WIN });
    if (r.status !== 0) process.exit(1);
  }
  console.log('Installing Python packages (OCR, screen capture) …');
  let r = spawnSync(venvPy, ['-m', 'pip', 'install', '--disable-pip-version-check', '-q', '-r', 'ocr/requirements.txt'], { stdio: 'inherit', cwd: ROOT });
  if (r.status !== 0) process.exit(1);
  if (!hasModules) {
    console.log('Installing Node packages …');
    r = spawnSync(WIN ? 'npm.cmd' : 'npm', ['install', '--no-fund', '--no-audit'], { stdio: 'inherit', cwd: ROOT, shell: WIN });
    if (r.status !== 0) process.exit(1);
  }
  console.log('\nSetup complete.');
} else if (checks.some((c) => !c.ok)) {
  process.exitCode = 1;
}
