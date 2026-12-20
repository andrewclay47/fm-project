// Alerts: full-screen goal celebration, a quieter banner for goals against, chant pop-ups.
(function () {
  'use strict';
  const { esc, fit } = Overlay;
  const root = document.getElementById('alerts');
  if (!root) return;

  let timer = null;

  function clubName() {
    const c = (Overlay.state.config && Overlay.state.config.club) || {};
    return c.nickname || c.name || 'Andorra';
  }

  function render(a) {
    if (a.kind === 'goal' && a.side !== 'them') {
      const score = a.score ? `${esc(a.score.home)}–${esc(a.score.away)}` : '';
      const teams = a.score ? `${esc(a.score.homeName || '')} ${score} ${esc(a.score.awayName || '')}` : '';
      return `<div class="goal-us">
        <div class="sweep s1"></div><div class="sweep s2"></div><div class="sweep s3"></div>
        <div class="goal-word">GOAL!</div>
        <div class="goal-who">${a.scorer ? esc(a.scorer) : esc(clubName())}</div>
        ${a.tally ? `<div class="goal-tally">${esc(a.tally)}</div>` : ''}
        ${a.assister ? `<div class="goal-assist">Assist: ${esc(a.assister)}</div>` : ''}
        ${a.chant ? `<div class="goal-chant">♪ ${esc(a.chant)} ♪</div>` : ''}
        ${teams.trim() ? `<div class="goal-score">${teams}${a.minute ? ` <span>${esc(a.minute)}'</span>` : ''}</div>` : ''}
      </div>`;
    }
    if (a.kind === 'goal') {
      const score = a.score ? ` · ${esc(a.score.homeName || '')} ${esc(a.score.home)}–${esc(a.score.away)} ${esc(a.score.awayName || '')}` : '';
      return `<div class="banner against"><div class="banner-label">Goal</div><div class="banner-text">${esc(a.team || 'Opposition')}${score}</div></div>`;
    }
    if (a.kind === 'chant') {
      return `<div class="banner chant"><div class="banner-label">${esc(a.player || 'Chant')}</div><div class="banner-text">${esc(a.text || '')}</div>${a.by ? `<div class="banner-by">from ${esc(a.by)}</div>` : ''}</div>`;
    }
    return `<div class="banner info"><div class="banner-label">${esc(a.label || 'Info')}</div><div class="banner-text">${esc(a.text || '')}</div></div>`;
  }

  function play(a) {
    clearTimeout(timer);
    const live = a.replaces && root.querySelector(`.alert[data-id="${a.replaces}"]:not(.leave)`);
    if (live) {
      // The scorer was picked while the generic celebration is still showing: swap the names in.
      // Only the text changes, so the sweep animation doesn't restart.
      live.dataset.id = a.id;
      const fresh = document.createElement('div');
      fresh.innerHTML = render(a);
      const box = live.querySelector('.goal-us');
      if (box && fresh.querySelector('.goal-us')) {
        // Swap each line in place; a line that's new goes after the one before it in the template.
        const order = ['.goal-who', '.goal-tally', '.goal-assist', '.goal-chant', '.goal-score'];
        for (const sel of order) {
          const now = fresh.querySelector(sel);
          const old = box.querySelector(sel);
          if (old && now) old.replaceWith(now);
          else if (old) old.remove();
          else if (now) {
            const before = order.slice(0, order.indexOf(sel)).reverse().map((x) => box.querySelector(x)).find(Boolean);
            if (before) before.after(now); else box.appendChild(now);
          }
        }
      } else live.innerHTML = fresh.innerHTML;
    } else {
      root.innerHTML = `<div class="alert enter" data-id="${esc(a.id)}">${render(a)}</div>`;
    }
    const t = root.querySelector('.banner-text');
    if (t) fit(t, { min: 20 });
    timer = setTimeout(() => {
      const el = root.querySelector('.alert');
      if (el) { el.classList.add('leave'); setTimeout(() => { if (root.contains(el)) el.remove(); }, 500); }
    }, Math.max(1500, (a.durationMs || 6000) - 500));
  }

  Overlay.on('alert', (m) => play(m.alert));
})();
