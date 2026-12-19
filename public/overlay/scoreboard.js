// Always-on scoreboard (top-left by default). Hidden when no match is active.
(function () {
  'use strict';
  const { esc } = Overlay;
  const root = document.getElementById('scoreboard');
  if (!root) return;

  const PERIOD = { pre: 'KO', '1H': '1H', HT: 'HT', '2H': '2H', FT: 'FT', ET: 'ET', PENS: 'PENS' };
  const short = (s) => String(s || '').replace(/^(F\.?C\.?|C\.?D\.?|S\.?D\.?|U\.?D\.?|R\.?C\.?D\.?|C\.?F\.?)\s+/i, '');

  function render(m) {
    if (!m || !m.active) { root.innerHTML = ''; return; }
    const c = (Overlay.state.config && Overlay.state.config.club) || {};
    const us = c.nickname || short(c.name) || 'Andorra';
    const them = short(m.opponent) || 'Opponent';
    const home = m.venue === 'H' ? us : them;
    const away = m.venue === 'H' ? them : us;
    // A running minute only when one is known (OCR, Stage 5); otherwise the period from the panel.
    const clock = ['1H', '2H', 'ET'].includes(m.period) && m.clock ? `${m.clock}'` : (PERIOD[m.period] || '');
    const prev = root.querySelector('.sb');
    const prevScore = prev ? prev.dataset.score : null;
    const score = `${m.homeScore}-${m.awayScore}`;
    root.innerHTML = `<div class="sb ${prev ? '' : 'enter'}" data-score="${esc(score)}">
      <div class="sb-team ${m.venue === 'H' ? 'ours' : ''}">${esc(home)}</div>
      <div class="sb-score ${prevScore && prevScore !== score ? 'pop' : ''}">${esc(m.homeScore)}<span>–</span>${esc(m.awayScore)}</div>
      <div class="sb-team ${m.venue === 'A' ? 'ours' : ''}">${esc(away)}</div>
      <div class="sb-clock">${esc(clock)}</div>
    </div>`;
  }

  Overlay.on('hello', (m) => render(m.match));
  Overlay.on('match', (m) => render(m.match));
  Overlay.on('config', () => {});
})();
