// Control panel for the phone: match + goal log, graphics, ticker facts, predicted XI, data review.
// Plain JS, no build step. Live state comes over the same websocket as the overlays (overlay.js).
(function () {
  'use strict';
  const { esc } = Overlay;

  const S = {
    tab: 'match',
    match: null, entry: null, fixtures: [], recent: [], squad: [], pickFixture: 0,
    rotation: null, types: [], graphic: null,
    facts: [], fact: null, ticker: null, settings: null, factFilter: { q: '', cat: 'all' },
    xi: null, xiDirty: false, presets: {}, slots: {}, xiProblems: [], hasVideoXi: false,
    review: null, data: null, reviewView: 'changes', fixView: 'squad', squadQ: '',
    table: null,
    chat: null, pollDraft: { question: '', options: ['', ''], durationSec: 0 }, testAs: 'viewer', testText: '', testResult: null,
  };

  const TYPE_LABELS = {
    player: ['Player card', 'Pick a player'], team: ['Team', 'Season summary'], topScorers: ['Top scorers', 'Club top 5'],
    topAssisters: ['Top assists', 'Club top 5'], form: ['Form', 'Last 5 results'], xi: ['Starting XI', 'Predicted line-up'],
    table: ['Table', 'Around us'], fact: ['Fun fact', 'Big card'], nextFixture: ['Next fixture', 'Who we play next'],
    tableUpdate: ['Table update', 'After full time'], poll: ['Poll', 'Chat is voting'],
  };
  const PERIOD_BTNS = ['1H', 'HT', '2H', 'ET', 'PENS'];

  // ---------------- helpers ----------------
  const $ = (sel, root = document) => root.querySelector(sel);
  const clubName = () => (Overlay.state.config && Overlay.state.config.club && (Overlay.state.config.club.nickname || Overlay.state.config.club.name)) || 'Andorra';

  async function api(method, path, body) {
    let res;
    try {
      res = await fetch(`/api${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    } catch (e) {
      const err = new Error('Server not reachable. Is it running?');
      toast(err.message, { error: true });
      throw err;
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(json.error || `Request failed (${res.status})`);
      err.problems = json.problems || [];
      err.status = res.status;
      throw err;
    }
    return json;
  }
  const get = (p) => api('GET', p);
  const post = (p, b = {}) => api('POST', p, b);
  const del = (p) => api('DELETE', p);

  /** Run an action; show its error as a toast (unless the caller handles problems itself). */
  async function act(fn, ok) {
    try {
      const r = await fn();
      if (ok) toast(typeof ok === 'function' ? ok(r) : ok);
      return r;
    } catch (e) {
      if (e.message !== 'Server not reachable. Is it running?') toast(e.message, { error: true });
      return null;
    }
  }

  let toastTimer = null;
  function toast(text, { error = false, action = null, ms = 2600 } = {}) {
    const t = $('#toast');
    t.className = `toast show${error ? ' err' : ''}`;
    t.innerHTML = `<span>${esc(text)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
    if (action) t.querySelector('button').onclick = () => { t.className = 'toast'; action.run(); };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'toast'; }, action ? 6000 : ms);
  }

  // ---------------- bottom sheet ----------------
  function openSheet(title, bodyHtml, bind) {
    const sh = $('#sheet');
    sh.innerHTML = `<div class="sheet-head"><h2>${esc(title)}</h2><button type="button" class="btn small ghost" data-close>Close</button></div>${bodyHtml}`;
    sh.classList.remove('hidden');
    $('#sheet-backdrop').classList.remove('hidden');
    sh.querySelector('[data-close]').onclick = closeSheet;
    sh.scrollTop = 0;
    if (bind) bind(sh);
  }
  function closeSheet() {
    $('#sheet').classList.add('hidden');
    $('#sheet-backdrop').classList.add('hidden');
    $('#sheet').innerHTML = '';
  }
  $('#sheet-backdrop').onclick = closeSheet;

  /** Player picker sheet. opts: { title, top: [{label, cls, value}], exclude:Set, mark:(p)=>string, onPick(p|value) } */
  function pickPlayer(opts) {
    const groups = [['xi', 'Starting XI'], ['bench', 'Bench'], ['squad', 'Rest of squad']];
    const list = S.squad.filter((p) => !(opts.exclude && opts.exclude.has(p.id)));
    const sorted = opts.sort ? [...list].sort(opts.sort) : list;
    const row = (p) => {
      const mark = opts.mark ? opts.mark(p) : '';
      return `<li class="tap ${p.group}${mark ? ' used' : ''}" data-id="${esc(p.id)}">
        <span class="num">${p.number != null ? esc(p.number) : '–'}</span>
        <span class="main"><b>${esc(p.name)}</b><span class="muted">${esc(p.position || '')}${p.goals ? ` · ${p.goals} G` : ''}${p.assists ? ` · ${p.assists} A` : ''}</span></span>
        ${mark ? `<span class="pill">${esc(mark)}</span>` : ''}
      </li>`;
    };
    const body = `
      ${opts.before || ''}
      ${(opts.top || []).map((b, i) => `<button type="button" class="btn block ${b.cls || ''}" data-top="${i}" style="margin-bottom:8px">${esc(b.label)}</button>`).join('')}
      <input type="search" placeholder="Search players" data-q style="margin:4px 0 6px">
      ${opts.sort ? `<ul class="list pick-list">${sorted.map(row).join('')}</ul>`
        : groups.map(([g, label]) => {
          const ps = list.filter((p) => p.group === g);
          return ps.length ? `<h3 class="muted small cond" style="margin:12px 0 2px;letter-spacing:.1em;text-transform:uppercase">${label}</h3><ul class="list pick-list">${ps.map(row).join('')}</ul>` : '';
        }).join('')}`;
    openSheet(opts.title, body, (sh) => {
      sh.querySelectorAll('[data-top]').forEach((b) => { b.onclick = () => opts.onPick(opts.top[+b.dataset.top].value); });
      sh.querySelectorAll('li[data-id]').forEach((li) => { li.onclick = () => opts.onPick(S.squad.find((p) => p.id === li.dataset.id)); });
      const q = sh.querySelector('[data-q]');
      q.oninput = () => {
        const t = q.value.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        sh.querySelectorAll('li[data-id]').forEach((li) => {
          const p = S.squad.find((x) => x.id === li.dataset.id);
          const n = p.name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
          li.classList.toggle('hidden', !!t && !n.includes(t));
        });
      };
      if (opts.bind) opts.bind(sh);
    });
  }

  // ---------------- header ----------------
  function renderHeader() {
    const m = S.match;
    const live = $('#live');
    if (m && m.active) {
      const us = clubName();
      const home = m.venue === 'A' ? m.opponent : us;
      const away = m.venue === 'A' ? us : m.opponent;
      live.innerHTML = `${esc(home)} ${esc(m.homeScore)}–${esc(m.awayScore)} ${esc(away)}<span class="pill ${m.period === 'FT' ? '' : 'y'}">${esc(m.period)}</span>`;
    } else if (S.rotation) {
      live.innerHTML = `<span class="muted">Rotation</span> <span class="pill ${S.rotation.settings.paused ? 'r' : 'g'}">${S.rotation.settings.paused ? 'Paused' : 'On'}</span>`;
    } else live.textContent = '';
    $('#brand-name').textContent = clubName().toUpperCase();
  }

  // ======================================================================
  // MATCH
  // ======================================================================
  function fixtureLabel(f) {
    return `${f.venue === 'A' ? '@ ' : 'v '}${f.opponent}`;
  }
  function fmtDate(d) {
    if (!d) return '';
    const dt = new Date(`${d}T12:00:00Z`);
    return Number.isNaN(+dt) ? d : dt.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  }

  function renderMatch() {
    const el = $('#tab-match');
    const m = S.match || {};
    if (!m.active) { el.innerHTML = preMatchHtml(); bindPreMatch(el); return; }
    const e = S.entry || { events: [] };
    const us = clubName();
    const home = m.venue === 'A' ? m.opponent : us;
    const away = m.venue === 'A' ? us : m.opponent;
    const ft = m.period === 'FT';
    const events = [...(e.events || [])].reverse();
    el.innerHTML = `
      <div class="card score-card">
        <div class="muted small">${esc(m.competition || 'Match')}${e.date ? ` · ${esc(fmtDate(e.date))}` : ''}</div>
        <div class="score-line">
          <div class="team ${m.venue !== 'A' ? 'ours' : ''}">${esc(home)}</div>
          <div class="nums">${esc(m.homeScore)}<span>–</span>${esc(m.awayScore)}</div>
          <div class="team ${m.venue === 'A' ? 'ours' : ''}">${esc(away)}</div>
        </div>
        <span class="pill ${ft ? 'r' : 'y'}">${ft ? 'Full time' : esc(m.period === 'pre' ? 'Pre-match' : m.period)}</span>
      </div>
      ${ft ? `
        <div class="card stack">
          <h2>Full time</h2>
          <p class="muted" style="margin:0">Saved to the match log. ${e.final ? `${us} ${e.final.us}–${e.final.them} ${esc(m.opponent)}.` : ''}</p>
          ${ftTableLine(e)}
          <button type="button" class="btn primary block" data-act="clear">Clear scoreboard</button>
          <button type="button" class="btn block" data-act="reopen">Re-open match (fix a mistake)</button>
        </div>
        ${tableCardHtml()}` : `
        <div class="grid2" style="margin-bottom:14px">
          <button type="button" class="btn big goal-us" data-act="goal-us">Goal<br>${esc(us)}</button>
          <button type="button" class="btn big goal-them" data-act="goal-them">Goal<br>${esc(m.opponent)}</button>
        </div>
        <div class="card">
          <h2>Period</h2>
          <div class="periods">${PERIOD_BTNS.map((p) => `<button type="button" class="btn ${m.period === p ? 'on' : ''}" data-period="${p}">${p}</button>`).join('')}</div>
          <button type="button" class="btn danger block" data-act="ft" style="margin-top:10px">Full time</button>
        </div>`}
      ${ocrCardHtml()}
      <div class="card">
        <h2>Goals</h2>
        ${events.length ? `<ul class="list">${events.map((ev) => `
          <li class="${ev.side === 'them' ? 'event-them' : ''}">
            <span class="event-min">${ev.minute ? `${esc(ev.minute)}'` : '–'}</span>
            <span class="main"><b>${ev.side === 'them' ? esc(m.opponent) : esc(ev.ownGoal ? (ev.scorer ? `${ev.scorer} (OG)` : 'Own goal') : (ev.scorer || us))}</b>
              <span class="muted">${[ev.side === 'them' ? (ev.scorer ? esc(ev.scorer) : 'Goal against') : ev.assister ? `Assist: ${esc(ev.assister)}` : ev.ownGoal ? 'Own goal' : '', ev.source === 'ocr' ? 'spotted by the score reader' : ''].filter(Boolean).join(' · ')}</span></span>
            ${ev.pending ? `<button type="button" class="btn small primary" data-name="${esc(ev.id)}">Who scored?</button>` : ''}
            <button type="button" class="btn small" data-undo="${esc(ev.id)}">Undo</button>
          </li>`).join('')}</ul>` : '<div class="empty">No goals yet.</div>'}
        ${e.adjust && (e.adjust.us || e.adjust.them) ? `<p class="muted small">Score includes a manual correction (${e.adjust.us >= 0 ? '+' : ''}${e.adjust.us} / ${e.adjust.them >= 0 ? '+' : ''}${e.adjust.them}).</p>` : ''}
      </div>
      <div class="card">
        <h2>Fix the score</h2>
        <div class="grid2">
          <div><div class="muted small">${esc(us)}</div>${stepper('fix-us', e.final ? e.final.us : (m.venue === 'A' ? m.awayScore : m.homeScore), 0, 30)}</div>
          <div><div class="muted small">${esc(m.opponent)}</div>${stepper('fix-them', m.venue === 'A' ? m.homeScore : m.awayScore, 0, 30)}</div>
        </div>
        <button type="button" class="btn block" data-act="fix" style="margin-top:10px">Set score (no celebration)</button>
      </div>
      <div class="card">
        <h2>Info banner</h2>
        <div class="row"><input type="text" class="grow" maxlength="90" placeholder="e.g. Red card for Akman" data-info><button type="button" class="btn" data-act="info">Show</button></div>
      </div>`;
    bindSteppers(el);
    el.querySelectorAll('[data-period]').forEach((b) => { b.onclick = () => act(() => post('/match/period', { period: b.dataset.period })); });
    el.querySelectorAll('[data-undo]').forEach((b) => { b.onclick = () => act(() => del(`/match/event/${b.dataset.undo}`), 'Goal removed'); });
    el.querySelectorAll('[data-name]').forEach((b) => { b.onclick = () => { const ev = (S.entry.events || []).find((x) => x.id === b.dataset.name); if (ev) goalPrompt(ev); }; });
    bindOcr(el);
    bindTable(el);
    const on = (a, fn) => { const b = el.querySelector(`[data-act="${a}"]`); if (b) b.onclick = fn; };
    on('goal-us', goalUs);
    on('goal-them', goalThem);
    on('ft', () => openSheet('Full time?', `<p>This saves ${esc(clubName())} ${esc(m.venue === 'A' ? m.awayScore : m.homeScore)}–${esc(m.venue === 'A' ? m.homeScore : m.awayScore)} ${esc(m.opponent)} to the match log.</p>
      <button type="button" class="btn danger block" data-yes>Yes, full time</button>`, (sh) => {
      sh.querySelector('[data-yes]').onclick = async () => { closeSheet(); await act(() => post('/match/end'), 'Full time saved'); };
    }));
    on('clear', () => act(() => post('/match/clear'), 'Scoreboard cleared'));
    on('reopen', () => act(() => post('/match/start', { opponent: S.entry.opponent, venue: S.entry.venue, competition: S.entry.competition, date: S.entry.date }), 'Match re-opened'));
    on('fix', () => act(() => post('/match/score', { us: +el.querySelector('[data-stepper="fix-us"] output').textContent, them: +el.querySelector('[data-stepper="fix-them"] output').textContent }), 'Score set'));
    on('info', () => {
      const input = el.querySelector('[data-info]');
      if (!input.value.trim()) return;
      act(() => post('/alert', { kind: 'info', label: 'Info', text: input.value.trim() }), 'Banner shown').then((r) => { if (r) input.value = ''; });
    });
  }

  function preMatchHtml() {
    const fx = S.fixtures;
    const recent = S.recent.slice(0, 5);
    return `
      <div class="card">
        <h2>Kick off</h2>
        ${fx.length ? `<ul class="list fixture-pick">${fx.slice(0, 6).map((f, i) => `
          <li class="tap ${S.pickFixture === i ? 'sel' : ''}" data-fx="${i}">
            <span class="main"><b>${esc(fixtureLabel(f))}</b><span class="muted">${esc(fmtDate(f.date))}${f.time ? ` · ${esc(f.time)}` : ''} · ${esc(f.competition || '')}</span></span>
            ${S.pickFixture === i ? '<span class="pill y">Picked</span>' : ''}
          </li>`).join('')}</ul>` : '<p class="muted">No fixtures in the data yet.</p>'}
        <h3>Or another opponent</h3>
        <div class="row"><input type="text" class="grow" maxlength="60" placeholder="Opponent name" data-opp>
          <div class="seg" style="flex:none;width:110px"><button type="button" class="on" data-venue="H">H</button><button type="button" data-venue="A">A</button></div></div>
        <button type="button" class="btn primary block big" style="margin-top:14px;min-height:64px" data-act="ko">Kick off</button>
        <p class="muted small" style="margin:8px 0 0">The scoreboard appears and the graphics switch to the match playlist.</p>
      </div>
      ${tableCardHtml()}
      ${ocrCardHtml()}
      ${recent.length ? `<div class="card"><h2>Recent matches</h2><ul class="list">${recent.map((r) => `
        <li><span class="main"><b>${r.venue === 'A' ? '@ ' : 'v '}${esc(r.opponent)}</b><span class="muted">${esc(fmtDate(r.date))} · ${r.events.length} goal${r.events.length === 1 ? '' : 's'} logged</span></span>
        ${r.final ? `<span class="pill ${r.final.us > r.final.them ? 'g' : r.final.us < r.final.them ? 'r' : ''}">${r.final.us}–${r.final.them}</span>` : '<span class="pill">Open</span>'}</li>`).join('')}</ul></div>` : ''}`;
  }

  function bindPreMatch(el) {
    bindOcr(el);
    bindTable(el);
    let venue = 'H';
    el.querySelectorAll('[data-fx]').forEach((li) => { li.onclick = () => { S.pickFixture = +li.dataset.fx; el.querySelector('[data-opp]').value = ''; renderMatch(); }; });
    el.querySelectorAll('[data-venue]').forEach((b) => {
      b.onclick = () => { venue = b.dataset.venue; el.querySelectorAll('[data-venue]').forEach((x) => x.classList.toggle('on', x === b)); };
    });
    el.querySelector('[data-act="ko"]').onclick = () => {
      const opp = el.querySelector('[data-opp]').value.trim();
      const body = opp ? { opponent: opp, venue } : { fixtureIndex: S.pickFixture };
      if (!opp && !S.fixtures.length) return toast('Type an opponent first', { error: true });
      act(() => post('/match/start', body), 'Kicked off');
    };
  }

  // ---------------- score reader (OCR) card ----------------
  function ocrSummary() {
    const o = S.ocr;
    if (!o) return { cls: '', text: 'Checking…' };
    if (!o.worker.connected) return { cls: 'r', text: 'Worker not running', detail: 'Start the server with start.bat so it launches the score reader.' };
    if (!o.calibration) return { cls: 'r', text: 'Not calibrated', detail: 'On the PC, open /calibrate and draw the score and clock boxes.' };
    if (!o.enabled) return { cls: '', text: 'Off', detail: 'Score and clock are updated by hand.' };
    if (o.worker.error && o.worker.capture === 'none') return { cls: 'r', text: 'No capture', detail: o.worker.error };
    const r = o.reading;
    if (!r || r.idle) return { cls: 'g', text: 'Ready', detail: r && r.reason === 'No match in progress' ? 'Starts reading at kick-off.' : (o.worker.label || '') };
    if (!r.onScreen) return { cls: 'y', text: 'Paused', detail: 'Match screen not visible (menus or tactics open).' };
    const sc = r.read && r.read.score ? `${r.read.score[0]}–${r.read.score[1]}` : '?';
    const ck = r.read && r.read.clock ? ` · ${r.read.clock.display}${r.read.clock.token ? '' : "'"}` : '';
    return { cls: 'g', text: 'Reading', detail: `Sees ${sc}${ck}${r.notes && r.notes.length ? ` · ${r.notes[0]}` : ''}` };
  }

  function ocrCardHtml() {
    const o = S.ocr;
    const sum = ocrSummary();
    return `<div class="card" id="ocr-card">
      <div class="toggle"><span><b>Score reader</b> <span class="pill ${sum.cls}">${esc(sum.text)}</span><br><span class="muted small">${esc(sum.detail || '')}</span></span>
      <button type="button" class="switch ${o && o.enabled ? 'on' : ''}" data-act="ocr" aria-label="Score reader on or off"></button></div>
    </div>`;
  }

  function bindOcr(root) {
    const b = root.querySelector('[data-act="ocr"]');
    if (b) b.onclick = () => act(() => post('/ocr/enabled', { enabled: !(S.ocr && S.ocr.enabled) })).then((r) => { if (r) { S.ocr = r; refreshOcrCard(); } });
  }

  function refreshOcrCard() {
    const card = $('#ocr-card');
    if (!card) return;
    card.outerHTML = ocrCardHtml();
    bindOcr($('#tab-match'));
  }


  // ---------------- league table: status, scan, review ----------------
  const ordinal = (n) => (n == null ? '?' : Overlay.ord ? Overlay.ord(n) : `${n}`);
  const moveText = (c) => (!c ? '' : c.from === c.to ? `still ${ordinal(c.to)}` : `${ordinal(c.from)} → ${ordinal(c.to)}`);
  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(+d) ? '' : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }

  function tableStatusText() {
    const t = S.table;
    if (!t) return { pill: '', text: 'Checking…' };
    const ts = t.tableStatus || {};
    const ours = t.ours ? `${ordinal(t.ours.pos)} · ${t.ours.pts} pts · ${t.ours.played} played` : '';
    if (ts.provisional) {
      const opp = ts.change && ts.change.opponent;
      return { pill: 'y', label: 'Provisional', text: `After full time${opp ? ` v ${opp}` : ''}. Other results this round aren't in yet: scan to confirm.`, ours };
    }
    if (ts.source === 'scan') return { pill: 'g', label: 'Scanned', text: `Confirmed by a scan at ${fmtTime(ts.updatedAt)}${ts.overridden ? ' (approved despite failed checks)' : ''}.`, ours };
    return { pill: 'g', label: 'From video', text: `From the video${t.inGameDate ? ` (${fmtDate(t.inGameDate)})` : ''}.`, ours };
  }

  function ftTableLine(e) {
    const ts = S.table && S.table.tableStatus;
    if (ts && ts.provisional && ts.matchId === e.matchId && ts.change) {
      return `<p style="margin:0"><span class="pill y">Table</span> Updated (provisional): ${esc(moveText(ts.change))}, ${esc(ts.change.pts)} pts.</p>`;
    }
    return '';
  }

  function tableCardHtml() {
    const t = S.table;
    const st = tableStatusText();
    const scan = t && t.scan;
    const busy = scan && (scan.status === 'capturing' || scan.status === 'reading');
    const review = scan && scan.status === 'review';
    const engine = t ? (t.claude ? 'Claude reads it' : 'read on this PC (no Claude key), then you check it') : '';
    return `<div class="card" id="table-card">
      <div class="row" style="justify-content:space-between"><h2 style="margin:0">League table</h2>${st.label ? `<span class="pill ${st.pill}">${esc(st.label)}</span>` : ''}</div>
      ${st.ours ? `<div class="table-ours cond">${esc(clubName())} ${esc(st.ours)}</div>` : ''}
      <p class="muted small" style="margin:4px 0 10px">${esc(st.text)}</p>
      ${review ? `<button type="button" class="btn primary block" data-act="table-review" style="margin-bottom:10px">Review the scan (${scan.problems && scan.problems.length ? `${scan.problems.length} problem${scan.problems.length === 1 ? '' : 's'}` : 'checks pass'})</button>` : ''}
      <div class="grid2">
        <button type="button" class="btn" data-act="table-scan" ${busy ? 'disabled' : ''}>${busy ? (scan.status === 'capturing' ? 'Grabbing…' : 'Reading…') : 'Scan table'}</button>
        <button type="button" class="btn" data-act="table-show">Show table</button>
      </div>
      ${t && !t.tableBox ? '<p class="muted small" style="margin:8px 0 0">To scan, draw the table box on /calibrate (on the PC) over FM\'s league table.</p>'
        : `<p class="muted small" style="margin:8px 0 0">Open FM's league table, then scan (or press ctrl+alt+t on the PC): ${esc(engine)}.</p>`}
    </div>`;
  }

  function bindTable(root) {
    const on = (a, fn) => { const b = root.querySelector(`[data-act="${a}"]`); if (b) b.onclick = fn; };
    on('table-scan', () => act(() => post('/table/scan', { trigger: 'panel' })).then((r) => { if (r) { S.table = { ...S.table, scan: r.scan }; refreshTableCard(); } }));
    on('table-show', () => act(() => post('/graphics/queue', { type: 'table' }), 'Table on screen'));
    on('table-review', () => { if (S.table && S.table.scan) openTableReview(S.table.scan); });
  }

  function refreshTableCard() {
    const card = $('#table-card');
    if (!card) return;
    card.outerHTML = tableCardHtml();
    bindTable($('#tab-match'));
  }

  const SCAN_COLS = [['pos', 'Pos'], ['team', 'Team'], ['played', 'P'], ['w', 'W'], ['d', 'D'], ['l', 'L'], ['gf', 'GF'], ['ga', 'GA'], ['gd', 'GD'], ['pts', 'Pts']];

  /** Approve / edit / reject a scanned table. Changed cells are yellow, failed ones red. */
  function openTableReview(scan) {
    let rows = scan.rows.map((r) => ({ ...r }));
    let problems = scan.problems || [];
    const current = new Map((scan.current || []).map((r) => [r.team, r]));
    const ourTeam = (scan.current || []).find((r) => r.ours)?.team;
    const engineLabel = scan.engine === 'claude' ? 'Claude' : 'the local reader';

    const probsFor = (r) => problems.filter((p) => p.team === r.team || (p.pos != null && p.pos === r.pos && p.team == null));
    const cellClass = (r, f) => {
      const cls = [];
      const cur = current.get(r.team);
      if (f !== 'team' && cur && cur[f] !== r[f]) cls.push('chg');
      if (f === 'team' && !cur) cls.push('chg');
      if (probsFor(r).some((p) => p.field === f || (f === 'team' && p.field === 'team'))) cls.push('bad');
      return cls.join(' ');
    };
    const rowHtml = (r, i) => `<tr data-i="${i}" class="${r.team === ourTeam ? 'ours' : ''}">${SCAN_COLS.map(([f]) => `<td>${f === 'team'
      ? `<input class="${cellClass(r, f)}" data-f="team" value="${esc(r.team)}" autocomplete="off">`
      : `<input class="${cellClass(r, f)}" data-f="${f}" value="${esc(r[f] ?? '')}" inputmode="numeric">`}</td>`).join('')}</tr>
      <tr class="msg" data-msg="${i}"><td colspan="10">${probsFor(r).map((p) => esc(p.message)).join(' · ')}</td></tr>`;
    const summary = () => {
      const blocking = problems.filter((p) => p.blocking);
      const changed = rows.filter((r) => { const c = current.get(r.team); return !c || SCAN_COLS.some(([f]) => f !== 'team' && c[f] !== r[f]); }).length;
      return `${problems.length ? `<ul class="problems">${problems.slice(0, 6).map((p) => `<li>${p.team ? `<b>${esc(p.team)}</b>: ` : ''}${esc(p.message)}</li>`).join('')}${problems.length > 6 ? `<li>…and ${problems.length - 6} more</li>` : ''}</ul>` : '<p class="ok-line">Every check passes.</p>'}
        <p class="muted small" style="margin:0 0 8px">${changed} team${changed === 1 ? '' : 's'} changed since the current table.${blocking.length ? ' Fix the red team names or unreadable numbers before approving.' : ''}</p>`;
    };

    const body = `
      ${scan.note ? `<p class="note">${esc(scan.note)}</p>` : ''}
      <p class="muted small" style="margin:0 0 8px">Read by ${esc(engineLabel)}. Tap a cell to fix it; the checks run again as you type.</p>
      <div data-summary>${summary()}</div>
      ${scan.hasImage ? `<img class="scan-img" src="/api/table/scan/image?t=${encodeURIComponent(scan.updatedAt || scan.id)}" alt="What was scanned" data-zoom>` : ''}
      <div class="scan-wrap"><table class="scan-grid"><thead><tr>${SCAN_COLS.map(([, l]) => `<th>${l}</th>`).join('')}</tr></thead>
        <tbody>${rows.map(rowHtml).join('')}</tbody></table></div>
      <div class="legend muted small"><span class="chg">changed</span> <span class="bad">fails a check</span></div>
      <div class="grid2" style="margin-top:12px">
        <button type="button" class="btn" data-reject>Reject</button>
        <button type="button" class="btn primary" data-approve>${problems.length ? 'Approve anyway' : 'Approve'}</button>
      </div>`;

    openSheet('Check the scanned table', body, (sh) => {
      const img = sh.querySelector('[data-zoom]');
      if (img) img.onclick = () => img.classList.toggle('zoom');
      let timer = null;
      const paint = () => {
        sh.querySelectorAll('tr[data-i]').forEach((tr) => {
          const r = rows[+tr.dataset.i];
          tr.querySelectorAll('input').forEach((inp) => { inp.className = cellClass(r, inp.dataset.f); });
          sh.querySelector(`[data-msg="${tr.dataset.i}"] td`).textContent = probsFor(r).map((p) => p.message).join(' · ');
        });
        sh.querySelector('[data-summary]').innerHTML = summary();
        sh.querySelector('[data-approve]').textContent = problems.length ? 'Approve anyway' : 'Approve';
      };
      const recheck = async () => {
        try {
          const res = await post(`/table/scan/${scan.id}/check`, { rows });
          // Keep what's being typed; take snapped team names only for inputs not in focus.
          res.rows.forEach((r, i) => {
            if (!rows[i]) return;
            const focused = document.activeElement && document.activeElement.closest(`tr[data-i="${i}"]`);
            if (!focused && r.team !== rows[i].team) {
              rows[i].team = r.team;
              const inp = sh.querySelector(`tr[data-i="${i}"] input[data-f="team"]`);
              if (inp) inp.value = r.team;
            }
          });
          problems = res.problems;
          paint();
        } catch (e) { toast(e.message, { error: true }); }
      };
      sh.querySelectorAll('tr[data-i] input').forEach((inp) => {
        inp.oninput = () => {
          const r = rows[+inp.closest('tr').dataset.i];
          const f = inp.dataset.f;
          r[f] = f === 'team' ? inp.value : (inp.value.trim() === '' ? null : Number(inp.value));
          clearTimeout(timer);
          timer = setTimeout(recheck, 400);
        };
      });
      sh.querySelector('[data-reject]').onclick = async () => {
        const r = await act(() => post(`/table/scan/${scan.id}/reject`), 'Scan rejected: table unchanged');
        if (r) closeSheet();
      };
      sh.querySelector('[data-approve]').onclick = async () => {
        clearTimeout(timer);
        try {
          const r = await post(`/table/scan/${scan.id}/approve`, { rows });
          closeSheet();
          toast(r.scan.change ? `Table updated: ${moveText(r.scan.change)}` : 'Table updated');
        } catch (e) {
          if (e.problems && e.problems.length) { problems = e.problems; paint(); }
          toast(e.message, { error: true, ms: 5000 });
        }
      };
    });
  }

  function onTableScan(scan) {
    const prev = S.table && S.table.scan;
    S.table = { ...(S.table || {}), scan };
    refreshTableCard();
    if (!scan || (prev && prev.id === scan.id && prev.status === scan.status)) return;
    if (scan.status === 'capturing') toast('Scanning the table…');
    else if (scan.status === 'reading') toast(scan.engine === 'claude' ? 'Claude is reading the table…' : 'Reading the table…');
    else if (scan.status === 'applied' && !(prev && prev.status === 'review')) toast(scan.change ? `Table updated: ${moveText(scan.change)}` : 'Table updated');
    else if (scan.status === 'error') toast(scan.error || 'The scan failed', { error: true, ms: 6000 });
    else if (scan.status === 'review') {
      if ($('#sheet').classList.contains('hidden')) openTableReview(scan);
      else toast('Table scan ready to check', { action: { label: 'Review', run: () => openTableReview(scan) } });
    }
  }

  /**
   * Scorer → assister picker. opts: { title, minute: initial minute or null (no minute box),
   * extraTop: [{label, value}], onDone(goal) } where goal = { playerId?, assistId?, ownGoal?, minute?, skip? }.
   */
  function pickScorer(opts) {
    const goal = {};
    const withMinute = opts.minute !== null;
    const minuteHtml = withMinute ? `<label class="field" style="margin-bottom:10px"><span>Minute (optional)</span><input type="text" inputmode="numeric" placeholder="e.g. 23 or 45+2" data-minute maxlength="6" value="${esc(opts.minute || '')}"></label>` : '';
    if (withMinute && opts.minute) goal.minute = opts.minute;
    pickPlayer({
      title: opts.title,
      before: (opts.note || '') + minuteHtml,
      top: [{ label: 'Skip: celebrate without names', value: 'skip', cls: 'primary' }, { label: 'Own goal (theirs)', value: 'og' }, ...(opts.extraTop || [])],
      bind: (sh) => { const i = sh.querySelector('[data-minute]'); if (i) i.oninput = () => { goal.minute = i.value.trim(); }; },
      onPick: (v) => {
        if (v === 'skip') { closeSheet(); return opts.onDone({ ...goal, skip: true }); }
        if (v === 'og') { closeSheet(); return opts.onDone({ ...goal, ownGoal: true }); }
        if (typeof v === 'string') { closeSheet(); return opts.onDone({ ...goal, action: v }); }
        goal.playerId = v.id;
        return pickPlayer({
          title: `${v.short || v.name}: assist?`,
          exclude: new Set([v.id]),
          top: [{ label: 'No assist: celebrate now', value: 'none', cls: 'primary' }],
          onPick: (a) => { closeSheet(); if (a !== 'none') goal.assistId = a.id; opts.onDone(goal); },
        });
      },
    });
  }

  const undoToast = (text, id) => toast(text, { action: { label: 'Undo', run: () => act(() => del(`/match/event/${id}`), 'Goal removed') } });

  function goalUs() {
    pickScorer({
      title: `Goal ${clubName()}: who scored?`,
      minute: '',
      onDone: async (g) => {
        const r = await act(() => post('/match/goal', { side: 'us', playerId: g.playerId, assistId: g.assistId, ownGoal: !!g.ownGoal, minute: g.minute }));
        if (r) undoToast(`Goal: ${r.event.scorer || clubName()}`, r.event.id);
      },
    });
  }

  /** OCR spotted one of our goals: ask who scored (the celebration waits for this, briefly). */
  let promptFor = null;
  function goalPrompt(event) {
    promptFor = event.id;
    pickScorer({
      title: `Goal detected: who scored?`,
      note: `<p class="muted small" style="margin:0 0 8px">The score reader saw ${esc(clubName())} score${event.minute ? ` (${esc(event.minute)}')` : ''}. Pick the scorer and the celebration plays with their name.</p>`,
      minute: null,
      extraTop: [{ label: 'Not a goal: undo it', value: 'undo' }],
      onDone: async (g) => {
        promptFor = null;
        if (g.action === 'undo') return act(() => del(`/match/event/${event.id}`), 'Goal removed');
        const body = g.skip ? {} : { playerId: g.playerId || null, assistId: g.assistId || null, ownGoal: !!g.ownGoal };
        const r = await act(() => post(`/match/event/${event.id}`, body));
        if (r) toast(`Goal: ${r.event.scorer || clubName()}`);
        return r;
      },
    });
  }

  async function goalThem() {
    const r = await act(() => post('/match/goal', { side: 'them' }));
    if (r) undoToast(`Goal ${S.match.opponent}`, r.event.id);
  }

  async function loadMatch() {
    const [cur, fx, lg, ocr, table] = await Promise.all([get('/match/current'), get('/match/fixtures'), get('/match/log'), get('/ocr/status'), get('/table/status')]);
    S.match = cur.match; S.entry = cur.entry; S.fixtures = fx.fixtures || []; S.recent = lg.matches || []; S.ocr = ocr; S.table = table;
    if (S.pickFixture >= S.fixtures.length) S.pickFixture = 0;
  }

  // ---------------- steppers ----------------
  function stepper(name, value, min, max) {
    return `<div class="stepper" data-stepper="${name}" data-min="${min}" data-max="${max}"><button type="button" data-d="-1">−</button><output>${esc(value ?? 0)}</output><button type="button" data-d="1">+</button></div>`;
  }
  function bindSteppers(root, onChange) {
    root.querySelectorAll('[data-stepper]').forEach((st) => {
      st.querySelectorAll('button').forEach((b) => {
        b.onclick = () => {
          const out = st.querySelector('output');
          const v = Math.max(+st.dataset.min, Math.min(+st.dataset.max, (+out.textContent || 0) + +b.dataset.d * (+st.dataset.step || 1)));
          out.textContent = v;
          if (onChange) onChange(st.dataset.stepper, v);
        };
      });
    });
  }

  // ======================================================================
  // GRAPHICS
  // ======================================================================
  function renderGraphics() {
    const el = $('#tab-graphics');
    const rot = S.rotation;
    if (!rot) { el.innerHTML = '<div class="empty">Connecting…</div>'; return; }
    const st = rot.settings;
    const g = S.graphic;
    const playlist = st.playlists[st.mode] || {};
    el.innerHTML = `
      <div class="card">
        <h2>On screen</h2>
        <div class="now">
          <div class="what">${g ? `<b>${esc(g.title || TYPE_LABELS[g.type]?.[0] || g.type)}</b><span class="muted small">${esc(TYPE_LABELS[g.type]?.[0] || g.type)}${g.subtitle ? ` · ${esc(g.subtitle)}` : ''}</span>`
            : `<b class="muted">Nothing</b><span class="muted small">${rot.phase === 'alert' ? 'Alert playing' : st.paused ? 'Rotation paused' : 'Next graphic soon'}</span>`}</div>
          <button type="button" class="btn" data-act="hide" ${g ? '' : 'disabled'}>Hide</button>
        </div>
        ${rot.queue.length ? `<p class="muted small" style="margin:8px 0 0">Up next: ${rot.queue.map((q) => esc(q.title || q.type)).join(', ')}</p>` : ''}
      </div>
      <div class="card">
        <h2>Show now</h2>
        <div class="type-grid">${S.types.map((t) => `<button type="button" class="btn" data-type="${t}">${esc(TYPE_LABELS[t]?.[0] || t)}<small>${esc(TYPE_LABELS[t]?.[1] || '')}</small></button>`).join('')}</div>
      </div>
      <div class="card stack">
        <h2>Rotation</h2>
        <div class="grid2">
          <button type="button" class="btn ${st.paused ? 'danger' : ''}" data-act="pause">${st.paused ? 'Resume rotation' : 'Pause rotation'}</button>
          <div class="seg"><button type="button" class="${st.mode === 'general' ? 'on' : ''}" data-mode="general">General</button><button type="button" class="${st.mode === 'match' ? 'on' : ''}" data-mode="match">Match</button></div>
        </div>
        <div class="grid2">
          <div><div class="muted small">Show each (sec)</div>${stepper('showSec', st.showSec, 4, 60)}</div>
          <div><div class="muted small">Gap between (sec)</div>${stepper('gapSec', st.gapSec, 0, 600)}</div>
        </div>
        <h3>${st.mode === 'match' ? 'Match' : 'General'} playlist: how often each shows</h3>
        <div class="weights">${S.types.filter((t) => t !== 'tableUpdate').map((t) => `<div><span>${esc(TYPE_LABELS[t]?.[0] || t)}</span>${stepper(`w:${t}`, playlist[t] || 0, 0, 5)}</div>`).join('')}</div>
        <p class="muted small" style="margin:0">0 = never picked automatically (you can still show it above).</p>
      </div>`;
    el.querySelector('[data-act="hide"]').onclick = () => act(() => post('/graphics/hide'));
    el.querySelectorAll('[data-type]').forEach((b) => {
      b.onclick = () => {
        const type = b.dataset.type;
        if (type === 'player') {
          return pickPlayer({
            title: 'Show a player card',
            onPick: (p) => { closeSheet(); act(() => post('/graphics/queue', { type: 'player', playerId: p.id }), `Showing ${p.short || p.name}`); },
          });
        }
        return act(() => post('/graphics/queue', { type }), `Showing ${TYPE_LABELS[type]?.[0] || type}`);
      };
    });
    el.querySelector('[data-act="pause"]').onclick = () => act(() => post('/rotation', { paused: !st.paused }));
    el.querySelectorAll('[data-mode]').forEach((b) => { b.onclick = () => act(() => post('/rotation', { mode: b.dataset.mode })); });
    el.querySelectorAll('[data-stepper="gapSec"]').forEach((s) => { s.dataset.step = 5; });
    bindSteppers(el, debounceRotation);
  }

  let rotTimer = null;
  const rotPatch = {};
  function debounceRotation(name, v) {
    if (name.startsWith('w:')) {
      const mode = S.rotation.settings.mode;
      rotPatch.playlists = rotPatch.playlists || {};
      rotPatch.playlists[mode] = { ...(rotPatch.playlists[mode] || {}), [name.slice(2)]: v };
    } else rotPatch[name] = v;
    clearTimeout(rotTimer);
    rotTimer = setTimeout(() => {
      const body = { ...rotPatch };
      for (const k of Object.keys(rotPatch)) delete rotPatch[k];
      rotTimer = null;
      act(() => post('/rotation', body), 'Saved');
    }, 600);
  }

  // ======================================================================
  // FACTS
  // ======================================================================
  let tickTimer = null;
  function renderFacts() {
    const el = $('#tab-facts');
    const set = S.settings || { flavour: true, tickerSec: 15 };
    const cats = ['all', ...new Set(S.facts.map((f) => f.badge || f.category))];
    const { q, cat } = S.factFilter;
    const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const shown = S.facts.filter((f) => (cat === 'all' || (f.badge || f.category) === cat) && (!q || norm(f.text).includes(norm(q))));
    el.innerHTML = `
      <div class="card">
        <h2>Ticker</h2>
        <div class="now"><div class="what">${S.fact ? `<span class="pill y">${esc(S.fact.badge || '')}</span> <span>${esc(S.fact.text)}</span>` : '<span class="muted">Nothing on the ticker right now</span>'}</div></div>
        <div class="grid2" style="margin-top:12px">
          <button type="button" class="btn ${S.ticker && S.ticker.paused ? 'danger' : ''}" data-act="tpause">${S.ticker && S.ticker.paused ? 'Resume ticker' : 'Pause ticker'}</button>
          <div><div class="muted small">Seconds per fact</div>${stepper('tickerSec', set.tickerSec, 4, 120)}</div>
        </div>
        <div class="toggle" style="margin-top:6px"><span>Claude's flavour lines<br><span class="muted small">Extra lines written when reading the video</span></span><button type="button" class="switch ${set.flavour ? 'on' : ''}" data-act="flavour" aria-label="Flavour lines"></button></div>
      </div>
      <div class="card">
        <h2>Send a fact now (${shown.length})</h2>
        <input type="search" placeholder="Search facts" value="${esc(q)}" data-fq style="margin-bottom:10px">
        <div class="chips">${cats.map((c) => `<button type="button" class="${c === cat ? 'on' : ''}" data-cat="${esc(c)}">${esc(c === 'all' ? 'All' : c)}</button>`).join('')}</div>
        ${shown.length ? `<ul class="list" style="margin-top:6px">${shown.map((f) => `<li class="tap" data-fact="${esc(f.id)}"><span class="fact-badge">${esc(f.badge || f.category)}</span><span class="main">${esc(f.text)}</span></li>`).join('')}</ul>` : '<div class="empty">No facts match.</div>'}
      </div>`;
    el.querySelector('[data-act="tpause"]').onclick = () => act(() => post('/ticker', { paused: !(S.ticker && S.ticker.paused) })).then((r) => { if (r) { S.ticker = r; renderFacts(); } });
    el.querySelector('[data-act="flavour"]').onclick = () => act(() => post('/settings', { flavour: !set.flavour })).then((r) => { if (r) { S.settings = r; loadFacts().then(renderFacts); } });
    bindSteppers(el, (n, v) => { clearTimeout(tickTimer); tickTimer = setTimeout(() => act(() => post('/settings', { tickerSec: v }), 'Saved').then((r) => { if (r) S.settings = r; }), 600); });
    const fq = el.querySelector('[data-fq]');
    fq.oninput = () => { S.factFilter.q = fq.value; const pos = fq.selectionStart; renderFacts(); const n = $('#tab-facts [data-fq]'); n.focus(); n.setSelectionRange(pos, pos); };
    el.querySelectorAll('[data-cat]').forEach((b) => { b.onclick = () => { S.factFilter.cat = b.dataset.cat; renderFacts(); }; });
    el.querySelectorAll('[data-fact]').forEach((li) => { li.onclick = () => act(() => post('/ticker/show', { factId: li.dataset.fact }), 'On the ticker now'); });
  }

  async function loadFacts() {
    const [f, st] = await Promise.all([get('/facts'), get('/state')]);
    S.facts = (f.facts || []).slice().sort((a, b) => (b.priority || 0) - (a.priority || 0));
    S.ticker = st.ticker; S.settings = st.settings; S.fact = st.ticker && st.ticker.current;
  }

  // ======================================================================
  // XI
  // ======================================================================
  const SLOT_ORDER = (slot) => { const c = S.slots[slot] || [0.5, 0.5]; return -c[1] * 10 + c[0]; };
  const posGroup = (pos) => {
    const p = String(pos || '').toUpperCase();
    if (/GK/.test(p)) return 0;
    if (/^D|WB/.test(p)) return 1;
    if (/DM|^M|M\/|\bM\b/.test(p)) return 2;
    if (/AM/.test(p)) return 3;
    if (/ST/.test(p)) return 4;
    return 5;
  };
  const slotGroup = (slot) => (slot === 'GK' ? 0 : /^(D|WB)/.test(slot) ? 1 : /^(DM|M)/.test(slot) ? 2 : /^AM/.test(slot) ? 3 : /^ST/.test(slot) ? 4 : 5);

  function renderXi() {
    const el = $('#tab-xi');
    const xi = S.xi;
    if (!xi) { el.innerHTML = '<div class="empty">No XI yet: read a video with a tactics screen, or pick a formation.</div>'; return; }
    const byId = new Map(S.squad.map((p) => [p.id, p]));
    const presetNames = Object.keys(S.presets);
    const isPreset = presetNames.includes(xi.formation);
    const usedSubs = new Set((xi.subs || []).map((s) => s.playerId));
    el.innerHTML = `
      <div class="card">
        <div class="row" style="margin-bottom:12px">
          <select class="grow" data-formation>${!isPreset ? `<option selected>${esc(xi.formation || 'Custom')} (from video)</option>` : ''}${presetNames.map((f) => `<option ${f === xi.formation ? 'selected' : ''}>${esc(f)}</option>`).join('')}</select>
          <span class="pill ${xi.source === 'edited' ? 'y' : ''}">${xi.source === 'edited' ? 'Edited' : 'From video'}</span>
        </div>
        <div class="pitch">${xi.xi.map((r, i) => {
          const c = S.slots[r.slot] || [0.5, 0.5];
          // Stretch the shape to fill the pitch so close lines (DM / CB / GK) don't overlap.
          const ys = xi.xi.map((x) => (S.slots[x.slot] || [0.5, 0.5])[1]);
          const minY = Math.min(...ys); const maxY = Math.max(...ys);
          const top = maxY > minY ? 7 + ((c[1] - minY) / (maxY - minY)) * 84 : 50;
          const p = byId.get(r.playerId);
          return `<button type="button" class="slot ${p ? '' : 'empty'}" data-slot="${i}" style="left:${8 + c[0] * 84}%;top:${top}%">
            <span class="disc">${p ? esc(p.number ?? (p.short || p.name).slice(0, 2)) : '+'}</span><span class="nm">${p ? esc(p.short || p.name) : esc(r.slot)}</span></button>`;
        }).join('')}</div>
        <h3>Bench (${(xi.subs || []).length}/12)</h3>
        <div class="bench">${(xi.subs || []).map((s, i) => `<span class="chip">${esc(byId.get(s.playerId)?.short || s.name || s.playerId)}<button type="button" data-unsub="${i}" aria-label="Remove">×</button></span>`).join('')}
          ${(xi.subs || []).length < 12 ? '<button type="button" class="btn small" data-act="addsub">+ Add sub</button>' : ''}</div>
      </div>
      ${S.xiProblems.length ? `<ul class="problems">${S.xiProblems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
      <div class="grid2" style="margin-bottom:10px">
        <button type="button" class="btn primary" data-act="save" ${S.xiProblems.length || !S.xiDirty ? 'disabled' : ''}>${S.xiDirty ? 'Save XI' : 'Saved'}</button>
        <button type="button" class="btn" data-act="show">Show on stream</button>
      </div>
      <button type="button" class="btn ghost block" data-act="reset" ${S.hasVideoXi ? '' : 'disabled'}>Reset XI to video</button>`;

    el.querySelector('[data-formation]').onchange = (ev) => {
      const f = ev.target.value;
      if (!S.presets[f]) return;
      act(() => post('/xi/formation', { formation: f, xi: S.xi })).then((r) => { if (r) { S.xi = r.xi; S.xiProblems = r.problems; S.xiDirty = true; renderXi(); } });
    };
    el.querySelectorAll('[data-slot]').forEach((b) => {
      b.onclick = () => {
        const i = +b.dataset.slot;
        const slot = S.xi.xi[i].slot;
        const where = (p) => {
          const at = S.xi.xi.findIndex((r) => r.playerId === p.id);
          if (at === i) return 'Here';
          if (at >= 0) return S.xi.xi[at].slot;
          return usedSubs.has(p.id) ? 'Bench' : '';
        };
        const sg = slotGroup(slot);
        pickPlayer({
          title: `${slot}: pick a player`,
          mark: where,
          sort: (a, c) => Math.abs(posGroup(a.position) - sg) - Math.abs(posGroup(c.position) - sg) || a.name.localeCompare(c.name),
          top: S.xi.xi[i].playerId ? [{ label: 'Leave empty', value: 'clear' }] : [],
          onPick: (p) => { closeSheet(); placePlayer(i, p === 'clear' ? null : p); },
        });
      };
    });
    el.querySelectorAll('[data-unsub]').forEach((b) => { b.onclick = () => { S.xi.subs.splice(+b.dataset.unsub, 1); xiChanged(); }; });
    const addsub = el.querySelector('[data-act="addsub"]');
    if (addsub) {
      addsub.onclick = () => {
        const used = new Set([...S.xi.xi.map((r) => r.playerId), ...S.xi.subs.map((s) => s.playerId)].filter(Boolean));
        pickPlayer({ title: 'Add a sub', exclude: used, onPick: (p) => { closeSheet(); S.xi.subs.push({ playerId: p.id, name: p.name }); xiChanged(); } });
      };
    }
    el.querySelector('[data-act="save"]').onclick = saveXi;
    el.querySelector('[data-act="show"]').onclick = async () => {
      if (S.xiDirty) { const ok = await saveXi(); if (!ok) return; }
      act(() => post('/graphics/queue', { type: 'xi' }), 'Showing the XI');
    };
    el.querySelector('[data-act="reset"]').onclick = () => openSheet('Reset XI to video?', '<p>Replaces your edited XI with the one read from the tactics screen.</p><button type="button" class="btn danger block" data-yes>Reset</button>', (sh) => {
      sh.querySelector('[data-yes]').onclick = async () => { closeSheet(); const r = await act(() => post('/xi/reset'), 'XI reset to the video'); if (r) { S.xi = r.xi; S.xiProblems = r.problems; S.xiDirty = false; renderXi(); } };
    });
  }

  function placePlayer(i, p) {
    const xi = S.xi;
    const target = xi.xi[i];
    if (p) {
      const from = xi.xi.findIndex((r) => r.playerId === p.id);
      if (from >= 0 && from !== i) { xi.xi[from] = { ...xi.xi[from], playerId: target.playerId, name: target.name }; }
      const subAt = xi.subs.findIndex((s) => s.playerId === p.id);
      if (subAt >= 0) {
        // Swap with the bench: whoever was in this slot takes the bench spot.
        if (target.playerId) xi.subs[subAt] = { playerId: target.playerId, name: target.name };
        else xi.subs.splice(subAt, 1);
      }
      xi.xi[i] = { ...target, playerId: p.id, name: p.name };
    } else xi.xi[i] = { ...target, playerId: null, name: null };
    xiChanged();
  }

  function xiChanged() {
    S.xiDirty = true;
    S.xiProblems = localXiProblems(S.xi);
    renderXi();
  }

  function localXiProblems(xi) {
    const out = [];
    const empty = xi.xi.filter((r) => !r.playerId).length;
    if (empty) out.push(`${empty} position${empty > 1 ? 's' : ''} still empty`);
    const ids = [...xi.xi.map((r) => r.playerId), ...xi.subs.map((s) => s.playerId)].filter(Boolean);
    if (new Set(ids).size !== ids.length) out.push('A player is picked twice');
    return out;
  }

  async function saveXi() {
    try {
      const r = await post('/xi', S.xi);
      S.xi = r.xi; S.xiProblems = []; S.xiDirty = false;
      renderXi();
      toast('XI saved');
      return true;
    } catch (e) {
      S.xiProblems = e.problems && e.problems.length ? e.problems : [e.message];
      renderXi();
      return false;
    }
  }

  async function loadXi(force) {
    if (S.xiDirty && !force) return;
    const r = await get('/xi');
    S.xi = r.xi; S.presets = r.presets; S.slots = r.slots; S.xiProblems = r.problems || []; S.hasVideoXi = r.hasVideoXi; S.xiDirty = false;
    if (S.xi) S.xi.xi = [...S.xi.xi].sort((a, b) => SLOT_ORDER(a.slot) - SLOT_ORDER(b.slot));
  }

  // ======================================================================
  // REVIEW
  // ======================================================================
  function md(text) {
    const inline = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/_([^_]+)_/g, '<i>$1</i>');
    const out = [];
    let list = false;
    for (const line of String(text || '').split('\n')) {
      const m = line.match(/^(#{1,3})\s+(.*)$/);
      if (/^\s*[-*]\s+/.test(line)) {
        if (!list) { out.push('<ul>'); list = true; }
        out.push(`<li>${inline(line.replace(/^\s*[-*]\s+/, ''))}</li>`);
        continue;
      }
      if (list) { out.push('</ul>'); list = false; }
      if (m) out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`);
      else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
    }
    if (list) out.push('</ul>');
    return out.join('');
  }

  // Edit forms: field → [label, input type]
  const FORMS = {
    club: { pos: ['Position', 'int'], played: ['Played', 'int'], w: ['Won', 'int'], d: ['Drawn', 'int'], l: ['Lost', 'int'], gf: ['Goals for', 'int'], ga: ['Goals against', 'int'], pts: ['Points', 'int'], form: ['Form (e.g. WDLWW)', 'text'] },
    table: { pos: ['Position', 'int'], team: ['Team', 'text'], played: ['Played', 'int'], w: ['Won', 'int'], d: ['Drawn', 'int'], l: ['Lost', 'int'], gf: ['Goals for', 'int'], ga: ['Goals against', 'int'], pts: ['Points', 'int'] },
    fixtures: { date: ['Date', 'date'], time: ['Time', 'text'], opponent: ['Opponent', 'text'], venue: ['Venue', 'venue'], competition: ['Competition', 'text'] },
    results: { date: ['Date', 'date'], opponent: ['Opponent', 'text'], venue: ['Venue', 'venue'], competition: ['Competition', 'text'], us: [`Our goals`, 'int'], them: ['Their goals', 'int'], note: ['Note', 'text'] },
    squad: {
      name: ['Name', 'text'], position: ['Position', 'text'], age: ['Age', 'int'], nationality: ['Nationality', 'text'], shirt: ['Shirt number', 'int'],
      apps: ['Starts', 'int'], subApps: ['Sub apps', 'int'], goals: ['Goals', 'int'], assists: ['Assists', 'int'], avgRating: ['Avg rating', 'num'],
      cleanSheets: ['Clean sheets', 'int'], mins: ['Minutes', 'int'], pom: ['Player of the match', 'int'], value: ['Value (e.g. $1M - $2M)', 'text'],
      salary: ['Salary (e.g. $141K p/a)', 'text'], contractEnd: ['Contract ends', 'date'],
    },
  };

  function fieldValue(section, row, k) {
    if (section === 'results' && (k === 'us' || k === 'them')) return row.score ? row.score[k] : '';
    const v = row[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) return v.raw || '';
    if (Array.isArray(v)) return v.join('');
    return v == null ? '' : v;
  }

  function editForm(section, key, row, title) {
    const spec = FORMS[section];
    const fieldHtml = Object.entries(spec).map(([k, [label, type]]) => {
      const v = fieldValue(section, row || {}, k);
      const wide = ['name', 'team', 'opponent', 'competition', 'note', 'value', 'salary', 'form'].includes(k) ? ' wide' : '';
      if (type === 'venue') {
        return `<label class="field${wide}"><span>${label}</span><select data-k="${k}">${['H', 'A', 'N'].map((o) => `<option ${o === (v || 'H') ? 'selected' : ''}>${o}</option>`).join('')}</select></label>`;
      }
      const t = type === 'int' || type === 'num' ? 'text" inputmode="decimal' : type === 'date' ? 'date' : 'text';
      return `<label class="field${wide}"><span>${label}</span><input type="${t}" data-k="${k}" value="${esc(v)}"></label>`;
    }).join('');
    const canRemove = (section === 'fixtures' || section === 'results') && key !== 'new';
    openSheet(title, `<div data-problems></div><div class="form-grid">${fieldHtml}</div>
      <button type="button" class="btn primary block" data-save style="margin-top:14px">Save change</button>
      ${canRemove ? '<button type="button" class="btn ghost block" data-remove style="margin-top:8px">Remove this row</button>' : ''}
      <p class="muted small">Saving re-checks the data (points, goal difference, positions…) and refreshes the facts.</p>`, (sh) => {
      const showProblems = (e) => {
        const list = e.problems && e.problems.length ? e.problems : [e.message];
        sh.querySelector('[data-problems]').innerHTML = `<ul class="problems">${list.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`;
        sh.scrollTop = 0;
      };
      sh.querySelector('[data-save]').onclick = async () => {
        const changes = {};
        sh.querySelectorAll('[data-k]').forEach((i) => {
          const k = i.dataset.k;
          const before = String(fieldValue(section, row || {}, k));
          if (key === 'new' || i.value !== before) changes[k] = i.value;
        });
        if (!Object.keys(changes).length) { closeSheet(); return; }
        try {
          const r = await post('/data/edit', { section, key, changes });
          closeSheet();
          toast(`Saved: ${r.summary}`);
          await loadReview();
          renderReview();
        } catch (e) { showProblems(e); }
      };
      const rm = sh.querySelector('[data-remove]');
      if (rm) {
        rm.onclick = async () => {
          try {
            await post('/data/edit', { section, key, remove: true });
            closeSheet(); toast('Row removed'); await loadReview(); renderReview();
          } catch (e) { showProblems(e); }
        };
      }
    });
  }

  function renderReview() {
    const el = $('#tab-review');
    const r = S.review;
    if (!r) { el.innerHTML = '<div class="empty">Loading…</div>'; return; }
    const views = [['changes', 'Changes'], ['flags', `Flags${r.flags.error.length + r.flags.warn.length ? ` (${r.flags.error.length + r.flags.warn.length})` : ''}`], ['fix', 'Fix data'], ['log', 'Edit log']];
    const meta = r.meta || {};
    let body = '';
    if (S.reviewView === 'changes') body = `<div class="card md">${r.changes ? md(r.changes) : '<div class="empty">No changes file yet: run /update-from-video.</div>'}</div>`;
    if (S.reviewView === 'flags') {
      const grp = (name, label, list) => (list.length ? `<h3>${label} (${list.length})</h3>${list.map((f) => `<div class="flag"><code>${esc(f.path)}</code><div>${esc(f.reason)}</div>${f.value != null ? `<div class="muted small">Read as: ${esc(typeof f.value === 'object' ? JSON.stringify(f.value) : f.value)}</div>` : ''}</div>`).join('')}` : '');
      body = `<div class="card">${grp('error', 'Errors', r.flags.error)}${grp('warn', 'Warnings', r.flags.warn)}${grp('info', 'Notes', r.flags.info)}
        ${!r.flags.error.length && !r.flags.warn.length && !r.flags.info.length ? '<div class="empty">Nothing flagged.</div>' : ''}
        <p class="muted small">${r.traceCount} low-level reader remarks (clipped rows, open menus) are only in data/flags.json.</p></div>`;
    }
    if (S.reviewView === 'fix') body = fixHtml();
    if (S.reviewView === 'log') {
      body = `<div class="card"><h2>Your fixes</h2>${r.edits.length ? `<ul class="list">${r.edits.map((e) => `<li><span class="main"><b>${esc(e.summary)}</b><span class="muted">${esc(new Date(e.at).toLocaleString())}</span></span></li>`).join('')}</ul>` : '<div class="empty">No fixes yet.</div>'}
        <button type="button" class="btn block" data-act="revert" ${r.canRevert ? '' : 'disabled'} style="margin-top:10px">Revert last fix</button></div>`;
    }
    el.innerHTML = `
      <p class="muted small" style="margin:0 0 10px">Data from <b>${esc(meta.videoFile || 'no video yet')}</b>${meta.inGameDate ? ` · in-game ${esc(fmtDate(meta.inGameDate))}` : ''}</p>
      <div class="seg" style="margin-bottom:14px">${views.map(([k, l]) => `<button type="button" class="${S.reviewView === k ? 'on' : ''}" data-view="${k}">${esc(l)}</button>`).join('')}</div>
      ${body}`;
    el.querySelectorAll('[data-view]').forEach((b) => { b.onclick = () => { S.reviewView = b.dataset.view; renderReview(); }; });
    const rv = el.querySelector('[data-act="revert"]');
    if (rv) rv.onclick = () => act(() => post('/data/revert'), 'Last fix reverted').then(async (x) => { if (x) { await loadReview(); renderReview(); } });
    if (S.reviewView === 'fix') bindFix(el);
  }

  function fixHtml() {
    const d = S.data;
    if (!d) return '<div class="empty">No data yet: run /update-from-video.</div>';
    const views = [['squad', 'Squad'], ['table', 'Table'], ['fixtures', 'Fixtures'], ['results', 'Results'], ['club', 'Club']];
    const tabs = `<div class="chips" style="margin-bottom:10px">${views.map(([k, l]) => `<button type="button" class="${S.fixView === k ? 'on' : ''}" data-fix="${k}">${l}</button>`).join('')}</div>`;
    let inner = '';
    if (S.fixView === 'squad') {
      const q = S.squadQ.toLowerCase();
      const ps = (d.squad || []).filter((p) => !q || p.name.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name));
      inner = `<input type="search" placeholder="Search squad" data-sq value="${esc(S.squadQ)}" style="margin-bottom:6px">
        <ul class="list">${ps.map((p) => `<li class="tap" data-edit-squad="${esc(p.id)}"><span class="main"><b>${esc(p.name)}</b><span class="muted">${esc(p.position || '')} · ${p.apps ?? '–'}${p.subApps ? ` (${p.subApps})` : ''} apps · ${p.goals ?? '–'} G · ${p.assists ?? '–'} A</span></span><span class="muted">Edit ›</span></li>`).join('')}</ul>`;
    }
    if (S.fixView === 'table') {
      inner = `<table class="tbl"><tr><th class="l">#</th><th class="l">Team</th><th>P</th><th>GD</th><th>Pts</th></tr>
        ${(d.table || []).map((t) => `<tr class="tap ${t.ours ? 'ours' : ''}" data-edit-table="${esc(t.team)}"><td class="l">${t.pos}</td><td class="l">${esc(t.team)}</td><td>${t.played}</td><td>${t.gd > 0 ? '+' : ''}${t.gd}</td><td>${t.pts}</td></tr>`).join('')}</table>`;
    }
    if (S.fixView === 'fixtures' || S.fixView === 'results') {
      const list = d[S.fixView] || [];
      inner = `<button type="button" class="btn block small" data-add style="margin-bottom:6px">+ Add a ${S.fixView === 'fixtures' ? 'fixture' : 'result'}</button>
        <ul class="list">${list.map((f, i) => `<li class="tap" data-edit-row="${i}"><span class="main"><b>${f.venue === 'A' ? '@ ' : 'v '}${esc(f.opponent)}${f.score ? ` ${f.score.us}–${f.score.them}` : ''}</b><span class="muted">${esc(fmtDate(f.date))} · ${esc(f.competition || '')}</span></span><span class="muted">Edit ›</span></li>`).join('')}</ul>`;
    }
    if (S.fixView === 'club') {
      const c = d.club || {};
      inner = `<ul class="list"><li class="tap" data-edit-club><span class="main"><b>${esc(c.name || 'Club')}: ${c.pos ?? '–'}${c.pos ? '' : ''} · ${c.pts ?? '–'} pts</b><span class="muted">P${c.played ?? '–'} W${c.w ?? '–'} D${c.d ?? '–'} L${c.l ?? '–'} · ${c.gf ?? '–'}–${c.ga ?? '–'} · form ${(c.form || []).join('')}</span></span><span class="muted">Edit ›</span></li></ul>
        <p class="muted small">Changes here also update our row in the table.</p>`;
    }
    return `<div class="card">${tabs}${inner}</div>`;
  }

  function bindFix(el) {
    const d = S.data;
    el.querySelectorAll('[data-fix]').forEach((b) => { b.onclick = () => { S.fixView = b.dataset.fix; renderReview(); }; });
    const sq = el.querySelector('[data-sq]');
    if (sq) sq.oninput = () => { S.squadQ = sq.value; const pos = sq.selectionStart; renderReview(); const n = $('#tab-review [data-sq]'); n.focus(); n.setSelectionRange(pos, pos); };
    el.querySelectorAll('[data-edit-squad]').forEach((li) => { li.onclick = () => { const p = d.squad.find((x) => x.id === li.dataset.editSquad); editForm('squad', p.id, p, p.name); }; });
    el.querySelectorAll('[data-edit-table]').forEach((tr) => { tr.onclick = () => { const t = d.table.find((x) => x.team === tr.dataset.editTable); editForm('table', t.team, t, t.team); }; });
    el.querySelectorAll('[data-edit-row]').forEach((li) => {
      li.onclick = () => { const i = +li.dataset.editRow; const row = d[S.fixView][i]; editForm(S.fixView, i, row, `${row.venue === 'A' ? '@ ' : 'v '}${row.opponent}`); };
    });
    const add = el.querySelector('[data-add]');
    if (add) add.onclick = () => editForm(S.fixView, 'new', { venue: 'H', competition: (d.meta && d.meta.competition) || '' }, S.fixView === 'fixtures' ? 'New fixture' : 'New result');
    const club = el.querySelector('[data-edit-club]');
    if (club) club.onclick = () => editForm('club', null, d.club || {}, 'Club summary');
  }

  async function loadReview() {
    const [r, d] = await Promise.all([get('/review'), get('/data').catch(() => null)]);
    S.review = r; S.data = d;
  }

  // ======================================================================
  // CHAT (Twitch commands + polls)
  // ======================================================================
  const POLL_LENGTHS = [[0, 'No limit'], [60, '1 min'], [120, '2 min'], [300, '5 min']];
  const CHAT_SWITCHES = [
    ['chatChants', 'Chants', '!<player> pops up their chant'],
    ['chatStats', '!stats', 'Player card for anyone in chat'],
    ['chatModCommands', 'Mod commands', '!goal, !card and !fact for you and your mods'],
    ['chatPolls', 'Poll votes', '!1 to !4 while a poll runs'],
  ];
  const OUTCOME = { ran: 'Done', cooldown: 'Cooldown', ignored: 'Ignored', vote: 'Vote', none: 'Nothing' };
  let pollTick = null;

  function chatStatusHtml() {
    const st = (S.chat && S.chat.status) || { state: 'off' };
    const head = st.state === 'connected' ? `Reading #${st.channel}`
      : st.channel ? (st.state === 'connecting' ? 'Connecting to Twitch…' : 'Not connected')
        : 'Chat is off';
    const detail = !st.channel ? 'Add your channel name to config.json (twitch → channel), then save the file.'
      : st.state === 'connected' ? '' : (st.detail || '');
    const replies = st.replies ? `Replies in chat as <b>${esc(st.bot)}</b>.`
      : st.authFailed ? 'The bot login was refused: check twitchBotOauth in secrets.json. Replies show on the overlay instead.'
        : 'No bot account: replies (like !hub) show on the overlay instead.';
    return `<div class="chat-state ${esc(st.state)}"><span class="big-dot"></span><b>${esc(head)}</b></div>
      ${detail ? `<p class="muted small" style="margin:8px 0 0">${esc(detail)}</p>` : ''}
      ${st.channel ? `<p class="muted small" style="margin:8px 0 0">${replies}</p>` : ''}`;
  }

  function pollBars(p) {
    return p.options.map((o) => `<div class="poll-opt ${o.winner ? 'win' : ''}"><div class="fill" style="width:${o.pct}%"></div>
      <div class="txt"><span><span class="n">!${o.n}</span>${esc(o.label)}</span><span>${o.pct}% · ${o.votes}</span></div></div>`).join('');
  }
  const timeLeft = (p) => {
    if (!p || !p.endsAt || p.status !== 'open') return '';
    const s = Math.max(0, Math.round((Date.parse(p.endsAt) - Date.now()) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} left`;
  };

  function pollCardHtml() {
    const p = S.chat && S.chat.poll;
    if (p && p.status === 'open') {
      return `<h2>Poll <span class="pill r" style="margin-left:6px">Live</span></h2>
        <div class="poll-q">${esc(p.question)}</div>${pollBars(p)}
        <p class="muted small" style="margin:4px 0 12px"><span data-total>${p.total} vote${p.total === 1 ? '' : 's'}</span> <span data-left>${timeLeft(p) ? `· ${timeLeft(p)}` : ''}</span></p>
        <div class="grid2"><button type="button" class="btn primary" data-poll="stop">End poll</button><button type="button" class="btn" data-poll="cancel">Cancel</button></div>
        <p class="muted small" style="margin:10px 0 0">On the stage now; the graphics wait until it ends.</p>`;
    }
    if (p) {
      return `<h2>Poll result</h2><div class="poll-q">${esc(p.question)}</div>${pollBars(p)}
        <p class="muted small">${p.total} vote${p.total === 1 ? '' : 's'}${p.tie ? ' · a tie' : ''}. On screen for a few seconds.</p>
        <button type="button" class="btn block" data-poll="cancel">Take it off now</button>`;
    }
    const d = S.pollDraft;
    const last = S.chat && S.chat.last;
    return `<h2>Poll</h2>
      <input type="text" maxlength="120" placeholder="Question, e.g. Who scores first?" value="${esc(d.question)}" data-pq style="margin-bottom:10px">
      ${d.options.map((o, i) => `<div class="opt-row"><span class="n">!${i + 1}</span><input type="text" maxlength="40" placeholder="Option ${i + 1}" value="${esc(o)}" data-po="${i}">${d.options.length > 2 ? `<button type="button" class="btn small ghost" data-rm="${i}" aria-label="Remove option">✕</button>` : ''}</div>`).join('')}
      ${d.options.length < 4 ? '<button type="button" class="btn small ghost" data-add style="margin-bottom:10px">+ Add option</button>' : ''}
      <div class="chips" style="margin-bottom:12px">${POLL_LENGTHS.map(([v, l]) => `<button type="button" class="${d.durationSec === v ? 'on' : ''}" data-len="${v}">${l}</button>`).join('')}</div>
      <button type="button" class="btn primary block" data-poll="start">Start poll</button>
      ${last ? `<h3>Last poll</h3><div class="muted small" style="margin-bottom:6px">${esc(last.question)} · ${last.total} vote${last.total === 1 ? '' : 's'}</div>${pollBars(last)}` : ''}`;
  }

  function recentHtml() {
    const rows = (S.chat && S.chat.recent) || [];
    if (!rows.length) return '<div class="empty">No chat commands yet.</div>';
    return `<ul class="list recent">${rows.slice(0, 25).map((r) => `<li><span class="who">${esc(r.user)}${r.test ? '<span class="test-tag">test</span>' : ''}</span>
      <span class="what">${esc(r.text)}${r.note ? `<br><span class="muted small">${esc(r.note)}</span>` : ''}</span>
      <span class="out ${esc(r.outcome)}">${esc(OUTCOME[r.outcome] || r.outcome)}</span></li>`).join('')}</ul>`;
  }

  function renderChat() {
    const el = $('#tab-chat');
    if (!S.chat) { el.innerHTML = '<div class="card"><div class="empty">Loading…</div></div>'; loadChat().then(() => { if (S.tab === 'chat') renderChat(); }); return; }
    const set = S.chat.settings || {};
    const cd = S.chat.cooldowns || {};
    const tr = S.testResult;
    el.innerHTML = `
      <div class="card"><h2>Twitch chat</h2>${chatStatusHtml()}</div>
      <div class="card" id="poll-card">${pollCardHtml()}</div>
      <div class="card">
        <h2>Try a command</h2>
        <p class="muted small" style="margin:0 0 10px">Runs exactly like chat would, without going live. Try <b>!lima</b>, <b>!stats sibo</b> or, as a mod, <b>!card akman</b>.</p>
        <input type="text" placeholder="!stats lima" value="${esc(S.testText)}" data-tt style="margin-bottom:10px" autocapitalize="off" autocomplete="off">
        <div class="row"><div class="seg grow">${[['viewer', 'As a viewer'], ['mod', 'As a mod']].map(([v, l]) => `<button type="button" class="${S.testAs === v ? 'on' : ''}" data-as="${v}">${l}</button>`).join('')}</div>
        <button type="button" class="btn primary" data-act="test">Send</button></div>
        ${tr ? `<p class="small" style="margin:10px 0 0"><b>${esc(OUTCOME[tr.outcome] || tr.outcome)}</b>${tr.note ? ` · ${esc(tr.note)}` : ''}${tr.option ? ` · vote for !${tr.option}` : ''}</p>` : ''}
      </div>
      <div class="card">
        <h2>Chat features</h2>
        ${CHAT_SWITCHES.map(([k, l, d]) => `<div class="toggle"><span>${esc(l)}<br><span class="muted small">${esc(d)}</span></span><button type="button" class="switch ${set[k] !== false ? 'on' : ''}" data-sw="${k}" aria-label="${esc(l)}"></button></div>`).join('')}
        <p class="muted small" style="margin:10px 0 0">Cooldowns for viewers (config.json): chants ${cd.chantGlobalSec ?? 20}s, same player ${cd.chantPerPlayerSec ?? 90}s, !stats ${cd.statsSec ?? 30}s, !hub ${cd.hubSec ?? 60}s. You and your mods skip them.${S.chat.hubUrl ? '' : ' !hub needs hub.publicUrl in config.json.'}</p>
      </div>
      <div class="card"><h2>Recent commands</h2><div id="chat-recent">${recentHtml()}</div></div>`;
    bindChat(el);
    armPollTick();
  }

  function bindChat(el) {
    const d = S.pollDraft;
    const pq = el.querySelector('[data-pq]');
    if (pq) pq.oninput = () => { d.question = pq.value; };
    el.querySelectorAll('[data-po]').forEach((i) => { i.oninput = () => { d.options[+i.dataset.po] = i.value; }; });
    el.querySelectorAll('[data-rm]').forEach((b) => { b.onclick = () => { d.options.splice(+b.dataset.rm, 1); renderChat(); }; });
    const add = el.querySelector('[data-add]');
    if (add) add.onclick = () => { d.options.push(''); renderChat(); el.querySelector(`[data-po="${d.options.length - 1}"]`)?.focus(); };
    el.querySelectorAll('[data-len]').forEach((b) => { b.onclick = () => { d.durationSec = +b.dataset.len; renderChat(); }; });
    el.querySelectorAll('[data-poll]').forEach((b) => {
      b.onclick = async () => {
        const what = b.dataset.poll;
        if (what === 'start') {
          const r = await act(() => post('/twitch/poll', { question: d.question, options: d.options, durationSec: d.durationSec }), 'Poll started: it is on the stage');
          if (r) { S.pollDraft = { question: '', options: ['', ''], durationSec: d.durationSec }; S.chat.poll = r.poll; renderChat(); }
        } else if (what === 'stop') {
          const r = await act(() => post('/twitch/poll/stop'), 'Poll ended');
          if (r) { S.chat.last = r.last; renderChat(); }
        } else {
          await act(() => post('/twitch/poll/cancel'));
        }
      };
    });
    el.querySelectorAll('[data-sw]').forEach((b) => {
      b.onclick = () => act(() => post('/settings', { [b.dataset.sw]: !(S.chat.settings[b.dataset.sw] !== false) })).then((r) => { if (r) { S.chat.settings = r; S.settings = r; renderChat(); } });
    });
    const tt = el.querySelector('[data-tt]');
    tt.oninput = () => { S.testText = tt.value; };
    const send = async () => {
      const r = await act(() => post('/twitch/test', { text: S.testText, as: S.testAs }));
      if (r) { S.testResult = r.result; S.chat.recent = r.recent; renderChat(); }
    };
    tt.onkeydown = (e) => { if (e.key === 'Enter') send(); };
    el.querySelector('[data-act="test"]').onclick = send;
    el.querySelectorAll('[data-as]').forEach((b) => { b.onclick = () => { S.testAs = b.dataset.as; renderChat(); }; });
  }

  function armPollTick() {
    clearInterval(pollTick);
    const p = S.chat && S.chat.poll;
    if (!p || p.status !== 'open' || !p.endsAt) return;
    pollTick = setInterval(() => {
      const n = document.querySelector('#poll-card [data-left]');
      if (!n || S.tab !== 'chat') { clearInterval(pollTick); return; }
      n.textContent = `· ${timeLeft(S.chat.poll)}`;
    }, 1000);
  }

  async function loadChat() {
    S.chat = await get('/twitch/status');
  }

  // Live poll bars without re-rendering inputs elsewhere on the tab.
  function refreshPollCard() {
    if (S.tab !== 'chat') return;
    const card = $('#poll-card');
    if (!card) return;
    const typing = card.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
    if (typing && !(S.chat.poll)) return;
    card.innerHTML = pollCardHtml();
    bindChat($('#tab-chat'));
    armPollTick();
  }

  // ======================================================================
  // wiring
  // ======================================================================
  const RENDER = { match: renderMatch, graphics: renderGraphics, facts: renderFacts, xi: renderXi, review: renderReview, chat: renderChat };
  function render(tab) {
    renderHeader();
    if (!tab || tab === S.tab) RENDER[S.tab]();
  }

  function showTab(tab) {
    S.tab = tab;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${tab}`));
    document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    if (history.replaceState) history.replaceState(null, '', `#${tab}`);
    window.scrollTo(0, 0);
    RENDER[tab]();
  }
  document.querySelectorAll('.tabs button').forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });

  async function loadAll() {
    const [squad, types] = await Promise.all([get('/squad'), get('/graphics/types')]);
    S.squad = squad.players; S.types = types.types;
    await Promise.all([loadMatch(), loadFacts(), loadXi(true), loadReview(), loadChat().catch(() => {})]);
  }

  // live updates
  Overlay.on('hello', async (m) => {
    document.body.classList.remove('offline');
    S.match = m.match; S.rotation = m.rotation; S.graphic = m.graphic; S.fact = m.fact; S.settings = m.settings || S.settings;
    try { await loadAll(); } catch (e) { /* toast already shown */ }
    render();
  });
  Overlay.on('match', async (m) => {
    S.match = m.match;
    const cur = await get('/match/current').catch(() => null);
    if (cur) S.entry = cur.entry;
    if (!m.match.active) { const lg = await get('/match/log').catch(() => null); if (lg) S.recent = lg.matches; }
    if (S.tab === 'match' && $('#sheet').classList.contains('hidden')) renderMatch();
    renderHeader();
  });
  Overlay.on('rotation', (m) => { S.rotation = m.state; if (S.tab === 'graphics' && !rotTimer) renderGraphics(); renderHeader(); });
  Overlay.on('graphic', (m) => { S.graphic = m.action === 'show' ? m.graphic : null; if (S.tab === 'graphics') renderGraphics(); });
  Overlay.on('ticker', (m) => { S.fact = m.action === 'show' ? m.fact : null; if (S.tab === 'facts' && document.activeElement?.dataset?.fq === undefined) renderFacts(); });
  Overlay.on('settings', (m) => { S.settings = m.settings; });
  Overlay.on('ocr', (m) => { S.ocr = m.status; refreshOcrCard(); });
  Overlay.on('goalPrompt', (m) => {
    if (m.resolved) {
      if (promptFor === m.event.id) { promptFor = null; closeSheet(); }
      return;
    }
    if (m.event && m.event.side === 'us' && m.event.pending) goalPrompt(m.event);
  });
  Overlay.on('tableScan', (m) => onTableScan(m.scan));
  Overlay.on('twitch', (m) => {
    if (!S.chat) return;
    S.chat.status = m.status;
    if (S.tab === 'chat') { const c = $('#tab-chat .card'); if (c) c.innerHTML = `<h2>Twitch chat</h2>${chatStatusHtml()}`; }
  });
  Overlay.on('poll', (m) => {
    if (!S.chat) return;
    S.chat.poll = m.poll; S.chat.last = m.last;
    refreshPollCard();
  });
  Overlay.on('chat', (m) => {
    if (!S.chat) return;
    S.chat.recent = [m.entry, ...(S.chat.recent || [])].slice(0, 40);
    if (S.tab === 'chat') { const r = $('#chat-recent'); if (r) r.innerHTML = recentHtml(); }
  });
  Overlay.on('table', (m) => { S.table = { ...(S.table || {}), ...m.status }; refreshTableCard(); });
  Overlay.on('ocrFullTime', () => {
    toast('Full time detected', { action: { label: 'Save full time', run: () => act(() => post('/match/end'), 'Full time saved') } });
  });
  Overlay.on('data', async (m) => {
    const ch = m.changed || [];
    try {
      if (ch.includes('snapshot') || ch.includes('xi')) { S.squad = (await get('/squad')).players; }
      if (ch.includes('xi') || ch.includes('snapshot')) await loadXi();
      if (ch.includes('facts') || ch.includes('settings') || ch.includes('config')) await loadFacts();
      if (ch.includes('snapshot')) { await loadReview(); const fx = await get('/match/fixtures'); S.fixtures = fx.fixtures; S.table = { ...(S.table || {}), ...(await get('/table/status')) }; }
    } catch (e) { /* ignore */ }
    if ($('#sheet').classList.contains('hidden')) render();
  });

  // Header dot: green while the websocket is up, red while reconnecting.
  setInterval(() => document.body.classList.toggle('offline', !Overlay.state.connected), 1000);
  const initial = (location.hash || '').slice(1);
  if (RENDER[initial]) showTab(initial);
  else render();
  Overlay.start();
})();
