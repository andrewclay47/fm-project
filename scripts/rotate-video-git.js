#!/usr/bin/env node
'use strict';
// Keep only the given video in ./videos as far as git is concerned: `git rm` every other tracked video,
// `git add` this one and commit. It does NOT push. Old videos still exist in git history (the repo grows
// about 50 MB per recording); purging history needs a rewrite, which this script never does.
// Usage: node scripts/rotate-video-git.js "videos/2026-12-19 05-12-21.mp4"

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const VIDEO = /\.(mp4|mkv|mov|webm|avi|flv)$/i;
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

const target = process.argv[2];
if (!target || !fs.existsSync(path.resolve(ROOT, target))) {
  console.error('Usage: node scripts/rotate-video-git.js <path to the video to keep>');
  process.exit(2);
}
const keep = path.relative(ROOT, path.resolve(ROOT, target)).split(path.sep).join('/');
const sizeMb = fs.statSync(path.resolve(ROOT, keep)).size / 1e6;
if (sizeMb > 100) {
  console.error(`${keep} is ${sizeMb.toFixed(0)} MB; GitHub rejects files over 100 MB. Not committing it.`);
  process.exit(1);
}
const tracked = git('ls-files', 'videos').split('\n').filter((f) => VIDEO.test(f) && f !== keep);
for (const f of tracked) {
  git('rm', '--cached', '--quiet', f);
  console.log(`Removed from git: ${f} (file left on disk)`);
}
git('add', keep);
const staged = git('diff', '--cached', '--name-only');
if (!staged) {
  console.log('Nothing to commit: the video is already the only tracked one.');
  process.exit(0);
}
git('commit', '--quiet', '-m', `Update walkthrough video: ${path.basename(keep)}`);
console.log(`Committed ${keep} (${sizeMb.toFixed(0)} MB). Not pushed: run "git push" when you're ready.`);
if (sizeMb > 50) console.log('Note: GitHub warns about files over 50 MB but accepts them.');
