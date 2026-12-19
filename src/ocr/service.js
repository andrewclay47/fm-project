'use strict';
// OCR on the server side: talks to the Python worker (ocr/worker.py), stores the calibration from
// /calibrate, and turns confirmed readings into scoreboard updates through the shared match ops.
//
// The worker polls GET /api/ocr/worker for what to do, posts readings to /api/ocr/reading and a
// heartbeat to /api/ocr/status. Frames for the calibration page go through /api/ocr/frame.

const express = require('express');
const { ScoreReader } = require('./scoreState');
const { parseScore, parseScorePair, parseClock } = require('./parse');

const REGION_NAMES = ['score', 'homeScore', 'awayScore', 'clock', 'anchor', 'table'];
const WORKER_TIMEOUT_MS = 6000;

function cleanRegions(regions = {}) {
  const out = {};
  for (const [k, r] of Object.entries(regions || {})) {
    if (!REGION_NAMES.includes(k) || !r) continue;
    const n = (v) => Math.max(0, Math.min(1, Number(v)));
    const box = { x: n(r.x), y: n(r.y), w: n(r.w), h: n(r.h) };
    if (![box.x, box.y, box.w, box.h].every(Number.isFinite) || box.w < 0.002 || box.h < 0.002) throw new Error(`The ${k} box is too small`);
    if (box.x + box.w > 1.0001 || box.y + box.h > 1.0001) throw new Error(`The ${k} box goes off the frame`);
    out[k] = box;
  }
  return out;
}

function createOcr({ store, getMatch, matchOps, broadcast, clock = { now: () => Date.now() }, log = console }) {
  const cfg = () => store.config.ocr || {};
  const reader = new ScoreReader();
  let readerMatch = null;
  let frame = null; // { buf, mime, w, h, source, at }
  let wantFrame = false;
  let testFrame = false;
  let worker = { capture: 'none', label: null, error: null, lastSeen: 0 };
  let last = null;
  let lastTest = null;
  let lastBroadcast = 0;
  let lastKey = '';
  let ftPrompted = null;
  const jobExtras = []; // other features that need the worker (table scans) add to its job

  const enabled = () => {
    const st = store.readState('ocr', null);
    return st && 'enabled' in st ? !!st.enabled : cfg().enabled !== false;
  };
  const calibration = () => store.readState('calibration', null);
  const calibratedFields = () => Object.keys(calibration()?.regions || {});
  const workerConnected = () => clock.now() - worker.lastSeen < WORKER_TIMEOUT_MS;
  const matchLive = (m) => m.active && m.period !== 'FT';

  function status() {
    const cal = calibration();
    return {
      enabled: enabled(),
      worker: { connected: workerConnected(), capture: worker.capture, label: worker.label, error: worker.error },
      calibration: cal ? { fields: Object.keys(cal.regions || {}), savedAt: cal.savedAt, frame: cal.frame } : null,
      reading: last,
      test: lastTest,
      frame: frame ? { at: frame.at, w: frame.w, h: frame.h, source: frame.source } : null,
      settings: { confirmReads: reader.opts.confirmReads, minConfidence: reader.opts.minConfidence, anchorThreshold: reader.opts.anchorThreshold },
    };
  }

  function push(force = false) {
    const s = status();
    const key = JSON.stringify([s.enabled, s.worker, s.calibration, s.reading?.onScreen, s.reading?.read, s.reading?.notes, s.test?.at, s.frame?.at]);
    if (!force && key === lastKey && clock.now() - lastBroadcast < 5000) return;
    lastKey = key;
    lastBroadcast = clock.now();
    broadcast('ocr', { status: s });
  }

  function applyConfig() {
    const c = cfg();
    Object.assign(reader.opts, {
      confirmReads: Math.max(1, Number(c.confirmReads) || 2),
      minConfidence: Number.isFinite(+c.minConfidence) ? +c.minConfidence : 0.4,
      anchorThreshold: Number.isFinite(+c.anchorThreshold) ? +c.anchorThreshold : 0.7,
    });
  }
  applyConfig();

  /** One reading from the worker → maybe goals, a clock update or a period change. */
  function handleReading(reading) {
    const m = getMatch();
    const at = new Date(clock.now()).toISOString();
    if (!enabled() || !matchLive(m) || !m.matchId) {
      last = { at, idle: true, reason: !enabled() ? 'OCR is off' : 'No match in progress' };
      return push();
    }
    if (m.matchId !== readerMatch) {
      reader.reset({ home: m.homeScore, away: m.awayScore });
      readerMatch = m.matchId;
      ftPrompted = null;
    }
    reader.setFloor(m.homeScore, m.awayScore); // goals logged by hand are never "detected" again
    const res = reader.push(reading);
    const minute = res.clock && !res.clock.token ? res.clock.display : null;

    const sides = [['home', m.venue === 'A' ? 'them' : 'us'], ['away', m.venue === 'A' ? 'us' : 'them']];
    for (const [k, side] of sides) {
      for (let i = 0; i < (res.goals[k] || 0); i++) {
        try { matchOps.goal({ side, source: 'ocr', minute }); } catch (e) { log.warn(`[ocr] could not log a goal: ${e.message}`); }
      }
    }

    if (res.clockChanged && res.clock) {
      const now = getMatch();
      if (res.clock.token === 'HT' && now.period !== 'HT') matchOps.period('HT');
      else if (res.clock.token === 'FT') {
        if (ftPrompted !== now.matchId) { ftPrompted = now.matchId; broadcast('ocrFullTime', { matchId: now.matchId }); }
      } else if (!res.clock.token) {
        if (now.period === 'HT' && res.clock.minute >= 45) matchOps.period('2H');
        else if (now.period === 'pre') matchOps.period('1H');
        matchOps.clock(res.clock.display);
      }
    }
    last = { at, onScreen: res.onScreen, reason: res.reason || null, read: res.read, notes: res.notes, confirmed: res.score, ms: reading.ms ?? null };
    return push();
  }

  /** What a test read would produce, without touching the match. */
  function preview(reading) {
    const f = reading.fields || {};
    const out = {};
    if (f.score) out.score = parseScorePair(f.score.text);
    if (f.homeScore) out.homeScore = parseScore(f.homeScore.text);
    if (f.awayScore) out.awayScore = parseScore(f.awayScore.text);
    if (f.clock) out.clock = parseClock(f.clock.text);
    return out;
  }

  // ---------------------------------------------------------------- routes
  const r = express.Router();
  const big = express.json({ limit: '25mb' });
  const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

  r.get('/ocr/status', (req, res) => res.json(status()));

  r.post('/ocr/enabled', (req, res) => {
    store.saveState('ocr', { enabled: !!req.body?.enabled });
    push(true);
    res.json(status());
  });

  // ---- worker side ----
  r.get('/ocr/worker', (req, res) => {
    worker.lastSeen = clock.now();
    const cal = calibration();
    const m = getMatch();
    const job = {
      enabled: enabled() && matchLive(m) && !!cal?.regions,
      intervalMs: Math.max(250, Number(cfg().intervalMs) || 1000),
      calibration: cal ? { frame: cal.frame, regions: cal.regions } : null,
      anchorVersion: cal?.anchor ? cal.savedAt : null,
      wantFrame,
      testFrame: testFrame && !!frame,
    };
    for (const fn of jobExtras) Object.assign(job, fn() || {});
    testFrame = false;
    res.json(job);
  });

  r.get('/ocr/anchor.png', (req, res) => {
    const a = calibration()?.anchor;
    if (!a) return bad(res, 'No anchor saved yet', 404);
    const m = String(a).match(/^data:(image\/\w+);base64,(.*)$/);
    if (!m) return bad(res, 'Anchor image is damaged: recalibrate', 500);
    res.type(m[1]).send(Buffer.from(m[2], 'base64'));
  });

  r.post('/ocr/status', (req, res) => {
    const b = req.body || {};
    worker = { capture: String(b.capture || 'none'), label: b.label || null, error: b.error || null, lastSeen: clock.now() };
    push();
    res.json({ ok: true });
  });

  r.post('/ocr/reading', (req, res) => {
    const reading = req.body || {};
    worker.lastSeen = clock.now();
    if (reading.test) {
      lastTest = { at: new Date(clock.now()).toISOString(), fields: reading.fields || {}, anchor: reading.anchor ?? null, error: reading.error || null, parsed: preview(reading) };
      push(true);
      return res.json({ ok: true });
    }
    handleReading(reading);
    return res.json({ ok: true });
  });

  // ---- frames for calibration (from the worker, or a screenshot file you upload) ----
  r.post('/ocr/frame', big, (req, res) => {
    const b = req.body || {};
    let data = String(b.image || '');
    let mime = 'image/jpeg';
    const m = data.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,(.*)$/);
    if (m) { mime = m[1] === 'image/jpg' ? 'image/jpeg' : m[1]; data = m[2]; }
    const buf = Buffer.from(data, 'base64');
    if (buf.length < 100) return bad(res, 'No image received');
    frame = { buf, mime, w: Number(b.w) || null, h: Number(b.h) || null, source: String(b.source || 'upload').slice(0, 20), at: new Date(clock.now()).toISOString() };
    wantFrame = false;
    push(true);
    return res.json({ ok: true, frame: { at: frame.at, w: frame.w, h: frame.h, source: frame.source } });
  });

  r.get('/ocr/frame', (req, res) => {
    if (!frame) return bad(res, 'No frame yet', 404);
    res.set('cache-control', 'no-store').type(frame.mime).send(frame.buf);
  });

  r.post('/ocr/grab', (req, res) => {
    if (!workerConnected()) return bad(res, 'The OCR worker is not running. Start the server with start.bat (or npm start) so it launches the worker, and check its window for errors.', 503);
    wantFrame = true;
    res.json({ ok: true });
  });

  r.post('/ocr/test', (req, res) => {
    if (!frame) return bad(res, 'Grab or load a frame first');
    if (!calibration()?.regions) return bad(res, 'Save the boxes first');
    if (!workerConnected()) return bad(res, 'The OCR worker is not running, so nothing can read the frame', 503);
    testFrame = true;
    res.json({ ok: true });
  });

  r.post('/ocr/calibration', big, (req, res) => {
    const b = req.body || {};
    let regions;
    try { regions = cleanRegions(b.regions); } catch (e) { return bad(res, e.message); }
    if (!regions.score && !(regions.homeScore && regions.awayScore) && !regions.clock && !regions.table) return bad(res, 'Draw at least the score box (or both score boxes), the clock or the table');
    if (b.anchor && !/^data:image\/(png|jpeg);base64,/.test(b.anchor)) return bad(res, 'Anchor image must be a PNG or JPEG data URL');
    const w = Number(b.frame?.w);
    const h = Number(b.frame?.h);
    if (!(w > 0 && h > 0)) return bad(res, 'Frame size missing');
    const cal = { frame: { w, h }, regions, anchor: regions.anchor ? (b.anchor || null) : null, savedAt: new Date(clock.now()).toISOString() };
    if (regions.anchor && !cal.anchor) return bad(res, 'The anchor box needs its image: draw it on a frame');
    store.saveState('calibration', cal);
    readerMatch = null; // re-seed on the next reading
    push(true);
    return res.json({ ok: true, calibration: { frame: cal.frame, regions, savedAt: cal.savedAt } });
  });

  r.get('/ocr/calibration', (req, res) => {
    const cal = calibration();
    res.json(cal ? { frame: cal.frame, regions: cal.regions, savedAt: cal.savedAt, hasAnchor: !!cal.anchor } : null);
  });

  return {
    routes: r, status, handleReading, applyConfig, calibratedFields, calibration, workerConnected,
    extendJob: (fn) => jobExtras.push(fn),
    markSeen: () => { worker.lastSeen = clock.now(); },
  };
}

module.exports = { createOcr, cleanRegions, REGION_NAMES };
