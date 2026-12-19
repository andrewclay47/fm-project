// Calibration page: get a frame of FM's match screen, draw the boxes the OCR worker reads, save, test.
// Boxes are saved as fractions of the frame, so they keep working if the capture size changes.
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const BOXES = [
    { key: 'score', label: 'Score (both numbers)', help: 'Recommended: one box around "1 - 0"', color: '#FFD100' },
    { key: 'homeScore', label: 'Home score only', help: 'Use these two instead if the numbers are far apart', color: '#ff9f1c' },
    { key: 'awayScore', label: 'Away score only', help: '', color: '#ff6b6b' },
    { key: 'clock', label: 'Match clock', help: 'e.g. "34:12" or "45+2"', color: '#4cc9f0' },
    { key: 'anchor', label: 'Anchor', help: 'Something that never changes on the match screen (a header or logo), not the score or clock', color: '#2fbf71' },
    { key: 'table', label: 'League table area', help: 'For Scan table: open FM\'s league table and box the whole table, header row included', color: '#b388ff' },
  ];

  const S = { img: null, regions: {}, active: 'score', zoom: 'fit', drag: null, status: null, lastFrameAt: null, lastTestAt: null, dirty: false };
  const canvas = $('#canvas');
  const ctx = canvas.getContext('2d');

  let toastTimer;
  function toast(text, err = false) {
    const t = $('#toast');
    t.textContent = text;
    t.className = `toast show${err ? ' err' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'toast'; }, err ? 6000 : 2600);
  }

  async function api(method, path, body) {
    const res = await fetch(`/api${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
    return json;
  }

  // ---------------- boxes list ----------------
  function renderBoxes() {
    $('#boxes').innerHTML = BOXES.map((b) => `
      <div class="box ${S.active === b.key ? 'on' : ''}" data-key="${b.key}">
        <span class="sw" style="background:${b.color}"></span>
        <span><b>${esc(b.label)}</b><span class="muted">${esc(b.help)}</span></span>
        ${S.regions[b.key] ? `<span><span class="done">✓ drawn</span> <button type="button" data-clear="${b.key}">clear</button></span>` : '<span></span>'}
      </div>`).join('');
    document.querySelectorAll('.box').forEach((el) => { el.onclick = (e) => { if (e.target.dataset.clear) return; S.active = el.dataset.key; renderBoxes(); }; });
    document.querySelectorAll('[data-clear]').forEach((b) => { b.onclick = () => { delete S.regions[b.dataset.clear]; S.dirty = true; renderBoxes(); draw(); }; });
  }

  // ---------------- canvas ----------------
  function scale() {
    if (!S.img) return 1;
    if (S.zoom === 'fit') return Math.min(1, ($('#viewport').clientWidth - 2) / S.img.naturalWidth);
    return Number(S.zoom);
  }

  function draw() {
    if (!S.img) return;
    const k = scale();
    canvas.width = Math.round(S.img.naturalWidth * k);
    canvas.height = Math.round(S.img.naturalHeight * k);
    ctx.imageSmoothingEnabled = k < 1;
    ctx.drawImage(S.img, 0, 0, canvas.width, canvas.height);
    const all = { ...S.regions };
    if (S.drag && S.drag.box) all[S.active] = S.drag.box;
    for (const b of BOXES) {
      const r = all[b.key];
      if (!r) continue;
      const x = r.x * canvas.width; const y = r.y * canvas.height; const w = r.w * canvas.width; const h = r.h * canvas.height;
      ctx.lineWidth = b.key === S.active ? 3 : 2;
      ctx.strokeStyle = b.color;
      ctx.fillStyle = `${b.color}22`;
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      // Only the selected box gets a label, outside the box, so it never hides the digits.
      if (b.key !== S.active) continue;
      ctx.font = '600 13px system-ui, sans-serif';
      const label = b.label.split(' (')[0];
      const tw = ctx.measureText(label).width + 10;
      const ly = y >= 20 ? y - 20 : y + h + 2;
      ctx.fillStyle = b.color;
      ctx.fillRect(x, ly, tw, 18);
      ctx.fillStyle = '#0B1F4B';
      ctx.fillText(label, x + 5, ly + 13);
    }
  }

  function point(ev) {
    const rect = canvas.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)), y: Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)) };
  }
  canvas.addEventListener('pointerdown', (ev) => {
    if (!S.img) return;
    canvas.setPointerCapture(ev.pointerId);
    S.drag = { start: point(ev), box: null };
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!S.drag) return;
    const p = point(ev);
    const a = S.drag.start;
    S.drag.box = { x: Math.min(a.x, p.x), y: Math.min(a.y, p.y), w: Math.abs(p.x - a.x), h: Math.abs(p.y - a.y) };
    draw();
  });
  canvas.addEventListener('pointerup', () => {
    if (!S.drag) return;
    const box = S.drag.box;
    S.drag = null;
    if (box && box.w * S.img.naturalWidth >= 4 && box.h * S.img.naturalHeight >= 4) {
      S.regions[S.active] = box;
      S.dirty = true;
      // Move on to the next box that isn't drawn yet.
      const order = S.regions.score ? ['score', 'clock', 'anchor'] : ['score', 'homeScore', 'awayScore', 'clock', 'anchor'];
      const next = order.find((k) => !S.regions[k]);
      if (next && S.active !== 'table') S.active = next;
    }
    renderBoxes();
    draw();
  });
  document.querySelectorAll('[data-zoom]').forEach((b) => { b.onclick = () => { S.zoom = b.dataset.zoom; draw(); }; });
  window.addEventListener('resize', () => { if (S.zoom === 'fit') draw(); });

  function showImage(src, info) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        S.img = img;
        $('#empty').hidden = true;
        canvas.hidden = false;
        $('#frame-info').textContent = `${info} · ${img.naturalWidth}×${img.naturalHeight}`;
        draw();
        resolve(img);
      };
      img.onerror = () => reject(new Error('Could not show that image'));
      img.src = src;
    });
  }

  async function loadServerFrame(info) {
    await showImage(`/api/ocr/frame?t=${Date.now()}`, info);
  }

  // ---------------- actions ----------------
  $('#grab').onclick = async () => {
    try {
      const before = S.status && S.status.frame && S.status.frame.at;
      await api('POST', '/ocr/grab');
      toast('Grabbing a frame…');
      const end = Date.now() + 10000;
      while (Date.now() < end) {
        await new Promise((r) => setTimeout(r, 500));
        const st = await api('GET', '/ocr/status');
        S.status = st;
        renderStatus();
        if (st.frame && st.frame.at !== before && st.frame.source !== 'upload') {
          await loadServerFrame(`From ${st.worker.label || st.frame.source}`);
          toast('Frame grabbed');
          return;
        }
      }
      toast(`No frame arrived. ${S.status && S.status.worker.error ? S.status.worker.error : 'Is OBS open with the WebSocket server on?'}`, true);
    } catch (e) { toast(e.message, true); }
  };

  $('#file').onchange = async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    const url = await new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.readAsDataURL(file); });
    try {
      const img = await showImage(url, `Screenshot ${file.name}`);
      // Also send it to the server so "Test read" can run the real OCR on it.
      await api('POST', '/ocr/frame', { image: url, w: img.naturalWidth, h: img.naturalHeight, source: 'upload' });
    } catch (e) { toast(e.message, true); }
    ev.target.value = '';
  };

  function anchorImage() {
    const r = S.regions.anchor;
    if (!r || !S.img) return null;
    const w = Math.max(1, Math.round(r.w * S.img.naturalWidth));
    const h = Math.max(1, Math.round(r.h * S.img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(S.img, Math.round(r.x * S.img.naturalWidth), Math.round(r.y * S.img.naturalHeight), w, h, 0, 0, w, h);
    return c.toDataURL('image/png');
  }

  $('#save').onclick = async () => {
    if (!S.img) return toast('Get a frame first', true);
    try {
      await api('POST', '/ocr/calibration', { frame: { w: S.img.naturalWidth, h: S.img.naturalHeight }, regions: S.regions, anchor: anchorImage() });
      S.dirty = false;
      toast('Boxes saved. Try "Test read".');
    } catch (e) { toast(e.message, true); }
  };

  $('#test').onclick = async () => {
    try {
      if (S.dirty) await $('#save').onclick();
      const before = S.status && S.status.test && S.status.test.at;
      await api('POST', '/ocr/test');
      $('#result').innerHTML = '<p class="muted">Reading…</p>';
      const end = Date.now() + 15000;
      while (Date.now() < end) {
        await new Promise((r) => setTimeout(r, 500));
        const st = await api('GET', '/ocr/status');
        S.status = st;
        if (st.test && st.test.at !== before) { renderResult(st.test, st.settings); return; }
      }
      $('#result').innerHTML = '<p class="badtxt">No answer from the OCR worker.</p>';
    } catch (e) { toast(e.message, true); }
  };

  $('#enabled').onchange = async (ev) => {
    try { S.status = await api('POST', '/ocr/enabled', { enabled: ev.target.checked }); renderStatus(); } catch (e) { toast(e.message, true); }
  };

  function renderResult(t, settings) {
    if (t.error) { $('#result').innerHTML = `<p class="badtxt">${esc(t.error)}</p>`; return; }
    const minConf = settings.minConfidence;
    const rows = Object.entries(t.fields || {}).map(([k, f]) => {
      const parsed = t.parsed[k];
      const val = parsed == null ? '<span class="badtxt">not understood</span>'
        : k === 'clock' ? esc(parsed.display) : Array.isArray(parsed) ? `${parsed[0]}–${parsed[1]}` : esc(parsed);
      const confCls = f.conf >= minConf ? 'good' : 'warn';
      return `<tr><td>${esc(BOXES.find((b) => b.key === k)?.label.split(' (')[0] || k)}</td><td><code>${esc(f.text || '∅')}</code></td><td class="${confCls}">${Math.round(f.conf * 100)}%</td><td>${val}</td></tr>`;
    }).join('');
    const anc = t.anchor == null ? '<span class="muted">no anchor box</span>'
      : `<span class="${t.anchor >= settings.anchorThreshold ? 'good' : 'badtxt'}">${Math.round(t.anchor * 100)}% match</span> <span class="muted">(needs ${Math.round(settings.anchorThreshold * 100)}%)</span>`;
    $('#result').innerHTML = `<table><tr><th>Box</th><th>Read</th><th>Sure</th><th>Means</th></tr>${rows}</table>
      <p>Anchor: ${anc}</p>
      <p class="muted small">Readings below ${Math.round(minConf * 100)}% sure are ignored. During a match a score also has to be read the same way ${settings.confirmReads} times in a row.</p>`;
  }

  function renderStatus() {
    const st = S.status;
    const el = $('#status');
    if (!st) return;
    $('#enabled').checked = !!st.enabled;
    if (!st.worker.connected) { el.className = 'status bad'; el.textContent = 'OCR worker not running: start the server with start.bat'; return; }
    if (st.worker.error && st.worker.capture === 'none') { el.className = 'status bad'; el.textContent = `Worker running, no capture: ${st.worker.error}`; return; }
    el.className = 'status ok';
    el.textContent = st.worker.label ? `Worker running · ${st.worker.label}` : 'Worker running · capture starts when needed';
  }

  async function init() {
    renderBoxes();
    try {
      const [st, cal] = await Promise.all([api('GET', '/ocr/status'), api('GET', '/ocr/calibration')]);
      S.status = st;
      renderStatus();
      if (cal && cal.regions) S.regions = { ...cal.regions };
      renderBoxes();
      if (st.frame) await loadServerFrame(`Last frame (${st.frame.source})`);
    } catch (e) { toast(e.message, true); }
    setInterval(async () => { try { S.status = await api('GET', '/ocr/status'); renderStatus(); } catch (e) { /* server restarting */ } }, 3000);
  }
  init();
})();
