'use strict';
// Scan table: read FM's league table off the screen and replace ours.
//
// 1. POST /api/table/scan (phone button, Stream Deck, or the worker's ctrl+alt+t hotkey).
// 2. The OCR worker grabs a frame from OBS, crops the calibrated "table" box, reads it with the
//    local reader and posts the crop + rows to /api/table/scan/:id/frame. (A screenshot can also be
//    posted straight to /api/table/scan as { image }; the worker then reads that.)
// 3. Claude reads the crop when secrets.json has anthropicApiKey; otherwise the local rows are used.
// 4. Team names are snapped to the ones we know, then validateTable runs.
//    Claude + every check passing → applied. Anything else → review on the phone (approve, edit,
//    reject). A scan waiting for review is kept in data/state/table-scan.json.

const express = require('express');
const { validateTable } = require('../validate/table');
const { matchTeam } = require('../lib/fuzzy');
const { readTableLog } = require('./log');
const { claudeFromSecrets } = require('./claude');

const CAPTURE_TIMEOUT_MS = 25000;
const NUM_FIELDS = ['pos', 'played', 'w', 'd', 'l', 'gf', 'ga', 'gd', 'pts'];
const BLOCKING = new Set(['team']); // can't be approved until fixed (plus unreadable numbers)

function toInt(v) {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[^\d+-]/g, ''));
  return Number.isInteger(n) ? n : null;
}

function createTableScan({ store, ocr, tableOps, broadcast, log = console, claude, timers = { setTimeout, clearTimeout }, now = () => new Date() }) {
  let scan = store.readState('table-scan', null); // only a scan waiting for review survives a restart
  let image = scan?.image || null; // data URL of the crop
  let timer = null;

  const size = () => Number(store.config.league?.size) || 22;
  const knownTeams = () => (store.snapshot?.table || []).map((t) => t.team);
  const getClaude = () => (claude !== undefined ? claude : claudeFromSecrets(store.root, store.config));
  const busy = () => scan && ['capturing', 'reading'].includes(scan.status);

  /** The table P/Pts may not drop below: the last confirmed one (scan or video), else the current. */
  function confirmedTable() {
    const entries = readTableLog(store.path());
    for (let i = entries.length - 1; i >= 0; i--) if (!entries[i].provisional) return entries[i].table;
    return store.snapshot?.tableStatus?.provisional ? null : store.snapshot?.table || null;
  }

  /** Clean numbers, snap team names, sort by position. Unmatched names keep what was read. */
  function normaliseRows(rows) {
    const known = knownTeams();
    return (rows || []).map((r, i) => {
      const row = { team: String(r?.team ?? '').trim().slice(0, 60) };
      for (const f of NUM_FIELDS) row[f] = toInt(r?.[f]);
      if (row.pos == null) row.pos = i + 1;
      const m = row.team ? matchTeam(row.team, known) : null;
      if (m && m.team !== row.team) row.read = row.team;
      if (m) row.team = m.team;
      if (row.gd == null && row.gf != null && row.ga != null) row.gd = row.gf - row.ga;
      return row;
    }).sort((a, b) => (a.pos ?? 99) - (b.pos ?? 99));
  }

  function check(rows) {
    const problems = validateTable(rows, { size: size(), strict: true, knownTeams: knownTeams(), previous: confirmedTable() })
      .filter((p) => p.severity === 'error')
      .map((p) => ({ ...p, blocking: BLOCKING.has(p.field) || /could not be read|Expected \d+ teams|Missing from|twice/.test(p.message) }));
    return problems;
  }

  const publicScan = () => (scan ? { ...scan, image: undefined, hasImage: !!image } : null);
  function update(patch, { persist = false } = {}) {
    scan = { ...scan, ...patch, updatedAt: now().toISOString() };
    if (persist) store.saveState('table-scan', { ...scan, image });
    broadcast('tableScan', { scan: publicScan() });
    return scan;
  }
  function done(patch) {
    timers.clearTimeout(timer);
    timer = null;
    update(patch);
    store.saveState('table-scan', null);
  }
  function fail(message) {
    log.warn?.(`[table] scan failed: ${message}`);
    done({ status: 'error', error: message });
  }

  function armTimeout(id, what) {
    timers.clearTimeout(timer);
    timer = timers.setTimeout(() => {
      if (scan?.id === id && busy()) fail(`The OCR worker did not ${what} in time. Is OBS running, and is the worker window free of errors?`);
    }, CAPTURE_TIMEOUT_MS);
  }

  function start({ trigger = 'panel', image: upload = null } = {}) {
    if (!store.snapshot?.table?.length) throw Object.assign(new Error('No table yet: run /update-from-video first'), { status: 409 });
    if (busy() && now() - new Date(scan.at) < CAPTURE_TIMEOUT_MS + 5000) throw Object.assign(new Error('A scan is already running'), { status: 409 });
    const id = `scan-${now().getTime()}`;
    const engineWanted = getClaude() ? 'claude' : 'local';
    if (upload) {
      if (!/^data:image\/(png|jpeg|webp);base64,/.test(upload)) throw Object.assign(new Error('Send the screenshot as a PNG or JPEG data URL'), { status: 400 });
      image = upload;
      scan = { id, at: now().toISOString(), trigger, status: 'reading', engine: engineWanted, wantLocal: engineWanted === 'local' };
      update({});
      if (engineWanted === 'claude') readWithClaude(id, null);
      else if (ocr.workerConnected()) armTimeout(id, 'read the screenshot');
      else fail('No Claude API key in secrets.json and the OCR worker is not running, so nothing can read the screenshot');
      return publicScan();
    }
    if (!ocr.calibration()?.regions?.table) throw Object.assign(new Error('Draw the table box on /calibrate first'), { status: 409 });
    if (!ocr.workerConnected()) throw Object.assign(new Error('The OCR worker is not running. Start the server with start.bat (or npm start) so it launches the worker.'), { status: 503 });
    image = null;
    scan = { id, at: now().toISOString(), trigger, status: 'capturing', engine: engineWanted };
    update({});
    armTimeout(id, 'send the table');
    return publicScan();
  }

  async function readWithClaude(id, local) {
    const reader = getClaude();
    if (!reader) return decide(id, local, 'local');
    update({ status: 'reading', engine: 'claude' });
    const m = String(image).match(/^data:(image\/\w+);base64,(.*)$/);
    try {
      const res = await reader({ image: m[2], mediaType: m[1], teams: knownTeams() });
      if (scan?.id !== id) return null;
      return decide(id, res.rows, 'claude', res.complete ? null : 'Claude says part of the table is cut off');
    } catch (e) {
      if (scan?.id !== id) return null;
      const note = `Claude could not read it (${e.message}), so this is the local reader's version`;
      if (local) return decide(id, local, 'local', note);
      if (ocr.workerConnected()) {
        update({ status: 'reading', engine: 'local', wantLocal: true, note });
        armTimeout(id, 'read the screenshot');
        return null;
      }
      return fail(`Claude could not read the table: ${e.message}`);
    }
  }

  function decide(id, rawRows, engine, note = null) {
    if (scan?.id !== id) return null;
    timers.clearTimeout(timer);
    const rows = normaliseRows(rawRows);
    if (!rows.length) return fail(note ? `${note}, and no rows were read` : 'No table rows were read from the screenshot: check the table box on /calibrate');
    const problems = check(rows);
    const notes = [scan.note, note].filter(Boolean);
    if (engine === 'claude' && !problems.length && !notes.length) {
      try {
        const { change, summary } = tableOps.applyScan(rows, { engine });
        done({ status: 'applied', engine, rows, problems: [], change, summary, wantLocal: false });
        return scan;
      } catch (e) { return fail(e.message); }
    }
    const current = (store.snapshot?.table || []).map(({ pos, team, played, w, d, l, gf, ga, gd, pts, ours }) => ({ pos, team, played, w, d, l, gf, ga, gd, pts, ours: !!ours }));
    update({ status: 'review', engine, rows, problems, current, note: notes.join('. ') || null, wantLocal: false }, { persist: true });
    return scan;
  }

  /** Worker result: { image?, local: { rows }, error? }. */
  function onFrame(id, body) {
    if (!scan || scan.id !== id) throw Object.assign(new Error('That scan is no longer running'), { status: 410 });
    if (!busy()) throw Object.assign(new Error('That scan has finished'), { status: 409 });
    if (body.error) return fail(String(body.error));
    if (body.image) {
      if (!/^data:image\/(png|jpeg);base64,/.test(body.image)) return fail('The worker sent an image the server could not read');
      image = body.image;
    }
    if (!image) return fail('The worker sent no image');
    const local = Array.isArray(body.local?.rows) ? body.local.rows : null;
    if (scan.engine === 'claude' && !scan.wantLocal) {
      readWithClaude(id, local);
      return publicScan();
    }
    decide(id, local || [], 'local', body.local?.error ? `Local reader: ${body.local.error}` : null);
    return publicScan();
  }

  function needReview(id) {
    if (!scan || scan.id !== id || scan.status !== 'review') throw Object.assign(new Error('There is no scan waiting for review'), { status: 404 });
  }

  function approve(id, rows) {
    needReview(id);
    const finalRows = normaliseRows(rows || scan.rows);
    const problems = check(finalRows);
    const blocking = problems.filter((p) => p.blocking);
    if (blocking.length) {
      throw Object.assign(new Error(`Fix these first: ${blocking.map((p) => (p.team ? `${p.team}: ${p.message}` : p.message)).join('; ')}`), { status: 422, problems });
    }
    const { change, summary } = tableOps.applyScan(finalRows, { engine: scan.engine, overridden: problems.length > 0 });
    done({ status: 'applied', rows: finalRows, problems, change, summary, overridden: problems.length > 0 });
    return publicScan();
  }

  function reject(id) {
    needReview(id);
    done({ status: 'rejected' });
    return publicScan();
  }

  // ------------------------------------------------------------------ routes
  const r = express.Router();
  const run = (fn) => (req, res) => {
    try { return res.json(fn(req) ?? { ok: true }); } catch (e) {
      return res.status(e.status || 400).json({ error: e.message, ...(e.problems ? { problems: e.problems } : {}) });
    }
  };

  r.get('/table/status', run(() => ({ ...tableOps.status(), scan: publicScan(), claude: !!getClaude(), tableBox: !!ocr.calibration()?.regions?.table })));
  r.get('/table/scan', run(() => ({ scan: publicScan() })));
  r.get('/table/scan/image', (req, res) => {
    const m = String(image || '').match(/^data:(image\/\w+);base64,(.*)$/);
    if (!m) return res.status(404).json({ error: 'No scan image' });
    return res.set('cache-control', 'no-store').type(m[1]).send(Buffer.from(m[2], 'base64'));
  });
  r.post('/table/scan', run((req) => ({ scan: start({ trigger: String(req.body?.trigger || 'panel').slice(0, 20), image: req.body?.image || null }) })));
  r.post('/table/scan/:id/frame', run((req) => { ocr.markSeen(); return { scan: onFrame(req.params.id, req.body || {}) }; }));
  r.post('/table/scan/:id/check', run((req) => {
    needReview(req.params.id);
    const rows = normaliseRows(req.body?.rows || scan.rows);
    return { rows, problems: check(rows) };
  }));
  r.post('/table/scan/:id/approve', run((req) => ({ scan: approve(req.params.id, req.body?.rows || null) })));
  r.post('/table/scan/:id/reject', run((req) => ({ scan: reject(req.params.id) })));

  // The worker learns about a scan through its regular job poll.
  ocr.extendJob(() => {
    if (!busy()) return {};
    if (scan.status === 'capturing') return { tableScan: { id: scan.id, mode: 'capture' } };
    if (scan.wantLocal) return { tableScan: { id: scan.id, mode: 'read' } };
    return {};
  });

  return {
    routes: r, start, onFrame, approve, reject, check, normaliseRows,
    current: publicScan,
    stop() { timers.clearTimeout(timer); },
  };
}

module.exports = { createTableScan };
