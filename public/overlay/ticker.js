// Fact ticker: one badge at a time in the bottom-right corner.
(function () {
  'use strict';
  const { esc, fit } = Overlay;
  const root = document.getElementById('ticker');
  if (!root) return;

  let current = null;

  function show(fact) {
    const el = document.createElement('div');
    el.className = `badge enter cat-${esc(fact.category || 'fact')}`;
    el.innerHTML = `<div class="badge-label">${esc(fact.badge || 'Fact')}</div><div class="badge-text"><span>${esc(fact.text)}</span></div>`;
    leave();
    root.appendChild(el);
    current = el;
    requestAnimationFrame(() => fit(el.querySelector('.badge-text'), { min: 17, max: 26 }));
  }

  function leave() {
    if (!current) return;
    const el = current;
    current = null;
    el.classList.remove('enter');
    el.classList.add('leave');
    setTimeout(() => el.remove(), 400);
  }

  Overlay.on('hello', (m) => (m.fact ? show(m.fact) : leave()));
  Overlay.on('ticker', (m) => (m.action === 'show' ? show(m.fact) : leave()));
})();
